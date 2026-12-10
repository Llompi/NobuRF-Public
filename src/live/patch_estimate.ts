/**
 * NobuRF Live: a closed-form estimate of what a rectangular probe-fed patch
 * does, fast enough to redraw while a dimension is being dragged. Nothing here
 * solves Maxwell's equations on a mesh. It is the textbook cavity model:
 *
 * - The patch and the ground form a cavity with magnetic side walls, grown by
 *   the fringing length extension (Hammerstad, as in Balanis, Antenna Theory,
 *   4th ed., eq. 14-2) and filled with the Hammerstad-Jensen effective
 *   permittivity with Kirschning-Jansen dispersion, taken at the TM10
 *   resonance by fixed-point iteration (src/shared/microstrip.ts). So the TM10
 *   resonance equals the transmission-line model's by construction.
 * - Fields are the modal sum of the cavity's TMmn modes driven by the probe
 *   (Richards, Lo and Harrison, IEEE T-AP 29(1), 1981; Balanis 14.3).
 * - Losses enter as one effective loss tangent 1/Q, with Q from radiation
 *   (Jackson and Alexopoulos, IEEE T-AP 39(3), 1991), copper and dielectric.
 * - The far field radiates from the magnetic currents on the cavity walls over
 *   an infinite ground plane (equivalence principle with the ground image).
 *
 * How far it lands from measurement is not stated here: it is computed by
 * scripts/live/estimate_vs_measured.ts and checked by tests/live_estimate.test.ts.
 */
import { hammerstadJensenStatic, kirschningJansenEpsEff } from '../shared/microstrip';

const C0 = 299_792_458; // m/s
const MU0 = 4e-7 * Math.PI;
const COPPER_S_PER_M = 5.8e7;

export interface PatchGeometry {
  /** Patch length along x, the resonant (TM10) direction, mm. */
  lMm: number;
  /** Patch width along y, mm. */
  wMm: number;
  /** Substrate thickness, mm. */
  hMm: number;
  epsR: number;
  tanDelta: number;
  /** Probe position: distance from the x = 0 radiating edge, mm. */
  feedXMm: number;
  /** Probe position: offset from the centerline along y, mm. */
  feedYMm: number;
}

export interface PatchModel {
  geometry: PatchGeometry;
  epsEff: number;
  /** Fringing length extension on each side, mm: along x and along y. */
  dLxMm: number;
  dLyMm: number;
  /** Effective cavity size, mm. */
  leMm: number;
  weMm: number;
  /** TM10 and TM01 resonances of the effective cavity, GHz. */
  f10GHz: number;
  f01GHz: number;
  /** Quality factors at f10: radiation, copper, dielectric and total. */
  qRad: number;
  qCopper: number;
  qDielectric: number;
  qTotal: number;
}

/** Hammerstad's fringing length extension (Balanis eq. 14-2), mm. */
function lengthExtensionMm(widthMm: number, hMm: number, epsEff: number): number {
  const u = widthMm / hMm;
  return (0.412 * hMm * (epsEff + 0.3) * (u + 0.264)) / ((epsEff - 0.258) * (u + 0.8));
}

/**
 * Radiation Q of a rectangular patch, Jackson and Alexopoulos 1991, eqs. 4-7:
 * Q_R = 3 eps_r L / (16 p c1 h W) * lambda0, with the pattern factor p as a
 * series in k0 W and k0 L.
 */
function radiationQ(g: PatchGeometry, fHz: number): number {
  const k0 = (2 * Math.PI * fHz) / C0;
  const kw = k0 * g.wMm * 1e-3;
  const kl = k0 * g.lMm * 1e-3;
  // a2 = -0.16605, a4 = 0.00761, c2 = -0.0914153 (Jackson and Alexopoulos 1991, eq. 6).
  const p = 1 + (-0.16605 / 20) * kw ** 2 + ((0.00761 * 3) / 560) * kw ** 4 + (-0.0914153 / 10) * kl ** 2;
  const n2 = g.epsR;
  const c1 = 1 - 1 / n2 + 2 / (5 * n2 * n2);
  const lambda0Mm = (C0 / fHz) * 1e3;
  return (3 * g.epsR * g.lMm * lambda0Mm) / (16 * p * c1 * g.hMm * g.wMm);
}

export function patchModel(g: PatchGeometry): PatchModel {
  for (const [k, v] of Object.entries(g)) {
    if (!Number.isFinite(v)) throw new Error(`patchModel: ${k} is not a number`);
  }
  if (!(g.lMm > 0 && g.wMm > 0 && g.hMm > 0)) throw new Error('patchModel: L, W and h must be positive');
  if (!(g.epsR >= 1)) throw new Error('patchModel: eps_r must be at least 1');
  if (!(g.tanDelta >= 0)) throw new Error('patchModel: tan delta must not be negative');
  if (!(g.feedXMm >= 0 && g.feedXMm <= g.lMm && Math.abs(g.feedYMm) <= g.wMm / 2)) {
    throw new Error('patchModel: the probe must sit on the patch');
  }
  const u = g.wMm / g.hMm;
  const staticEpsEff = hammerstadJensenStatic(u, g.epsR).epsEff;
  const cavity = (epsEff: number) => {
    const dLxMm = lengthExtensionMm(g.wMm, g.hMm, epsEff);
    const dLyMm = lengthExtensionMm(g.lMm, g.hMm, epsEff);
    const leMm = g.lMm + 2 * dLxMm;
    const weMm = g.wMm + 2 * dLyMm;
    const vMmPerNs = (C0 * 1e-6) / Math.sqrt(epsEff);
    return { epsEff, dLxMm, dLyMm, leMm, weMm, f10GHz: vMmPerNs / (2 * leMm), f01GHz: vMmPerNs / (2 * weMm) };
  };
  // eps_eff(f) rises with f and f10 falls with eps_eff, so the iteration settles in a few steps.
  let cav = cavity(staticEpsEff);
  for (let i = 0; i < 20; i++) {
    const next = cavity(kirschningJansenEpsEff(u, g.epsR, staticEpsEff, cav.f10GHz, g.hMm));
    const settled = Math.abs(next.f10GHz - cav.f10GHz) < 1e-9 * cav.f10GHz;
    cav = next;
    if (settled) break;
  }
  const { epsEff, dLxMm, dLyMm, leMm, weMm, f10GHz, f01GHz } = cav;
  const f10Hz = f10GHz * 1e9;
  const qRad = radiationQ(g, f10Hz);
  const qCopper = g.hMm * 1e-3 * Math.sqrt(Math.PI * f10Hz * MU0 * COPPER_S_PER_M);
  const qDielectric = g.tanDelta > 0 ? 1 / g.tanDelta : Infinity;
  const qTotal = 1 / (1 / qRad + 1 / qCopper + 1 / qDielectric);
  return { geometry: g, epsEff, dLxMm, dLyMm, leMm, weMm, f10GHz, f01GHz, qRad, qCopper, qDielectric, qTotal };
}

/** Modes kept in the sums: enough for the probe's near field to settle at a patch's sizes. */
const MODES = 12;
/** Probe width used to smooth the modal sum, mm (a 0.05 in SMA pin is about 1.3 mm). */
const PROBE_WIDTH_MM = 1.3;

interface Complex { re: number; im: number }

/** sin(x)/x with its limit at 0. */
const sinc = (x: number) => (Math.abs(x) < 1e-9 ? 1 : Math.sin(x) / x);

/**
 * The cavity's modal coefficients at f: the TMmn amplitude the probe drives,
 * c_mn = chi_m chi_n cos(m pi xf / Le) cos(n pi yf / We) G_mn / (k_mn^2 - k^2),
 * with k^2 = k0^2 eps_eff (1 - j / Q). Coordinates inside the effective cavity.
 */
function modalCoefficients(m: PatchModel, fGHz: number): { c: Complex[]; k2: Complex } {
  const le = m.leMm * 1e-3;
  const we = m.weMm * 1e-3;
  const xf = (m.dLxMm + m.geometry.feedXMm) * 1e-3;
  const yf = (m.weMm / 2 + m.geometry.feedYMm) * 1e-3;
  const k0 = (2 * Math.PI * fGHz * 1e9) / C0;
  const k2 = { re: k0 * k0 * m.epsEff, im: -(k0 * k0 * m.epsEff) / m.qTotal };
  const d = PROBE_WIDTH_MM * 1e-3;
  const c: Complex[] = [];
  for (let a = 0; a < MODES; a++) {
    for (let b = 0; b < MODES; b++) {
      const chi = (a ? Math.SQRT2 : 1) * (b ? Math.SQRT2 : 1);
      const kmn2 = (a * Math.PI / le) ** 2 + (b * Math.PI / we) ** 2;
      const g = sinc((a * Math.PI * d) / (2 * le)) * sinc((b * Math.PI * d) / (2 * we));
      const drive = chi * Math.cos((a * Math.PI * xf) / le) * Math.cos((b * Math.PI * yf) / we) * g;
      // drive / (kmn2 - k2), k2 complex.
      const dr = kmn2 - k2.re;
      const di = -k2.im;
      const den = dr * dr + di * di;
      c.push({ re: (drive * dr) / den, im: (-drive * di) / den });
    }
  }
  return { c, k2 };
}

/**
 * Input impedance at the probe, ohm: Z = j omega mu0 h / (Le We) * sum chi^2 psi^2 G^2 / (k_mn^2 - k^2).
 * Leaves out the probe's own inductance, so thick boards read high (see the measured comparison).
 */
export function inputImpedance(m: PatchModel, fGHz: number): Complex {
  const { c } = modalCoefficients(m, fGHz);
  const le = m.leMm * 1e-3;
  const we = m.weMm * 1e-3;
  const xf = (m.dLxMm + m.geometry.feedXMm) * 1e-3;
  const yf = (m.weMm / 2 + m.geometry.feedYMm) * 1e-3;
  const d = PROBE_WIDTH_MM * 1e-3;
  let re = 0;
  let im = 0;
  for (let a = 0; a < MODES; a++) {
    for (let b = 0; b < MODES; b++) {
      const chi = (a ? Math.SQRT2 : 1) * (b ? Math.SQRT2 : 1);
      const g = sinc((a * Math.PI * d) / (2 * le)) * sinc((b * Math.PI * d) / (2 * we));
      const psi = chi * Math.cos((a * Math.PI * xf) / le) * Math.cos((b * Math.PI * yf) / we) * g;
      const cc = c[a * MODES + b];
      re += psi * cc.re;
      im += psi * cc.im;
    }
  }
  const scale = (2 * Math.PI * fGHz * 1e9 * MU0 * m.geometry.hMm * 1e-3) / (le * we);
  // j * scale * (re + j im) = -scale im + j scale re
  return { re: -scale * im, im: scale * re };
}

export interface Sweep {
  fGHz: Float64Array;
  zRe: Float64Array;
  zIm: Float64Array;
  s11Db: Float64Array;
}

export function sweep(m: PatchModel, fMinGHz: number, fMaxGHz: number, n: number, z0 = 50): Sweep {
  const out: Sweep = { fGHz: new Float64Array(n), zRe: new Float64Array(n), zIm: new Float64Array(n), s11Db: new Float64Array(n) };
  for (let i = 0; i < n; i++) {
    const f = fMinGHz + ((fMaxGHz - fMinGHz) * i) / Math.max(1, n - 1);
    const z = inputImpedance(m, f);
    const nr = z.re - z0, ni = z.im, dr = z.re + z0, di = z.im;
    const gamma2 = (nr * nr + ni * ni) / (dr * dr + di * di);
    out.fGHz[i] = f;
    out.zRe[i] = z.re;
    out.zIm[i] = z.im;
    out.s11Db[i] = 10 * Math.log10(Math.max(gamma2, 1e-12));
  }
  return out;
}

/** The frequency of maximum input resistance in a band, as Chang et al. 1986 read f_r; golden-section refined. */
/** Frequency of the deepest |S11| within ±20 % of f10, to 0.05 % of f10. */
export function bestMatchGHz(m: PatchModel, z0 = 50): number {
  const sw = sweep(m, m.f10GHz * 0.8, m.f10GHz * 1.2, 801, z0);
  let best = 0;
  for (let i = 1; i < sw.s11Db.length; i++) if (sw.s11Db[i] < sw.s11Db[best]) best = i;
  return sw.fGHz[best];
}

export function resistancePeakGHz(m: PatchModel, fMinGHz: number, fMaxGHz: number): number {
  const n = 400;
  let best = fMinGHz;
  let bestR = -Infinity;
  for (let i = 0; i <= n; i++) {
    const f = fMinGHz + ((fMaxGHz - fMinGHz) * i) / n;
    const r = inputImpedance(m, f).re;
    if (r > bestR) { bestR = r; best = f; }
  }
  const step = (fMaxGHz - fMinGHz) / n;
  let lo = Math.max(fMinGHz, best - step);
  let hi = Math.min(fMaxGHz, best + step);
  const phi = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 60; i++) {
    const a = hi - phi * (hi - lo);
    const b = lo + phi * (hi - lo);
    if (inputImpedance(m, a).re > inputImpedance(m, b).re) hi = b; else lo = a;
  }
  return (lo + hi) / 2;
}

export interface FieldMap {
  /** Samples along x (length) and y (width), row-major [iy * nx + ix], over the effective cavity. */
  nx: number;
  ny: number;
  /** Extent of the map in patch coordinates, mm: x from -dLx to L + dLx, y from -We/2 to We/2. */
  x0Mm: number;
  x1Mm: number;
  y0Mm: number;
  y1Mm: number;
  /** |Ez| under the patch (near field), normalized to its peak. */
  ez: Float32Array;
  /** Re Ez at phase 0, normalized to the |Ez| peak: shows which edges are in phase. */
  ezSigned: Float32Array;
  /** |J| on the patch, normalized to its peak, and the direction of Re J at phase 0. */
  j: Float32Array;
  jx: Float32Array;
  jy: Float32Array;
}

/**
 * Near field and surface current over the effective cavity. The current on the
 * patch follows the tangential H, which is z x grad Ez up to a constant, so
 * |J| is proportional to |grad Ez| and J points along grad Ez.
 */
export function fieldMap(m: PatchModel, fGHz: number, nx = 96, ny = 96): FieldMap {
  const { c } = modalCoefficients(m, fGHz);
  const le = m.leMm;
  const we = m.weMm;
  const ezRe = new Float64Array(nx * ny), ezIm = new Float64Array(nx * ny);
  const jxRe = new Float64Array(nx * ny), jxIm = new Float64Array(nx * ny);
  const jyRe = new Float64Array(nx * ny), jyIm = new Float64Array(nx * ny);
  const cosX = new Float64Array(MODES), sinX = new Float64Array(MODES);
  const cosY = new Float64Array(MODES * ny), sinY = new Float64Array(MODES * ny);
  for (let iy = 0; iy < ny; iy++) {
    const y = ((iy + 0.5) / ny) * we;
    for (let b = 0; b < MODES; b++) {
      cosY[iy * MODES + b] = Math.cos((b * Math.PI * y) / we);
      sinY[iy * MODES + b] = Math.sin((b * Math.PI * y) / we);
    }
  }
  for (let ix = 0; ix < nx; ix++) {
    const x = ((ix + 0.5) / nx) * le;
    for (let a = 0; a < MODES; a++) {
      cosX[a] = Math.cos((a * Math.PI * x) / le);
      sinX[a] = Math.sin((a * Math.PI * x) / le);
    }
    for (let iy = 0; iy < ny; iy++) {
      let er = 0, ei = 0, xr = 0, xi = 0, yr = 0, yi = 0;
      for (let a = 0; a < MODES; a++) {
        for (let b = 0; b < MODES; b++) {
          const cc = c[a * MODES + b];
          const chi = (a ? Math.SQRT2 : 1) * (b ? Math.SQRT2 : 1);
          const cy = cosY[iy * MODES + b], sy = sinY[iy * MODES + b];
          const psi = chi * cosX[a] * cy;
          const dx = -chi * ((a * Math.PI) / le) * sinX[a] * cy;
          const dy = -chi * ((b * Math.PI) / we) * cosX[a] * sy;
          er += cc.re * psi; ei += cc.im * psi;
          xr += cc.re * dx; xi += cc.im * dx;
          yr += cc.re * dy; yi += cc.im * dy;
        }
      }
      const k = iy * nx + ix;
      ezRe[k] = er; ezIm[k] = ei; jxRe[k] = xr; jxIm[k] = xi; jyRe[k] = yr; jyIm[k] = yi;
    }
  }
  const ez = new Float32Array(nx * ny), ezSigned = new Float32Array(nx * ny);
  const j = new Float32Array(nx * ny), jx = new Float32Array(nx * ny), jy = new Float32Array(nx * ny);
  let ezMax = 0, jMax = 0;
  for (let k = 0; k < nx * ny; k++) {
    ezMax = Math.max(ezMax, Math.hypot(ezRe[k], ezIm[k]));
    jMax = Math.max(jMax, Math.hypot(jxRe[k], jxIm[k], jyRe[k], jyIm[k]));
  }
  // Phase reference: the phase of Ez where |Ez| peaks, so Re Ez shows the standing pattern.
  let kPeak = 0;
  for (let k = 0; k < nx * ny; k++) if (Math.hypot(ezRe[k], ezIm[k]) === ezMax) { kPeak = k; break; }
  const ph = Math.atan2(ezIm[kPeak], ezRe[kPeak]);
  const cr = Math.cos(-ph), ci = Math.sin(-ph);
  for (let k = 0; k < nx * ny; k++) {
    ez[k] = Math.hypot(ezRe[k], ezIm[k]) / (ezMax || 1);
    ezSigned[k] = (ezRe[k] * cr - ezIm[k] * ci) / (ezMax || 1);
    j[k] = Math.hypot(jxRe[k], jxIm[k], jyRe[k], jyIm[k]) / (jMax || 1);
    jx[k] = (jxRe[k] * cr - jxIm[k] * ci) / (jMax || 1);
    jy[k] = (jyRe[k] * cr - jyIm[k] * ci) / (jMax || 1);
  }
  return { nx, ny, x0Mm: -m.dLxMm, x1Mm: m.geometry.lMm + m.dLxMm, y0Mm: -we / 2, y1Mm: we / 2, ez, ezSigned, j, jx, jy };
}

export interface FarField {
  /** theta from 0 (broadside) to 90 deg, phi from 0 to 360 deg; [ip * nTheta + it]. */
  nTheta: number;
  nPhi: number;
  /** Directivity in dBi, upper half space over an infinite ground. */
  dBi: Float32Array;
  peakDbi: number;
  peakThetaDeg: number;
  peakPhiDeg: number;
}

/** Wall samples per side for the far-field integral. */
const WALL_SAMPLES = 48;

/**
 * Far field from the cavity's wall magnetic currents, doubled by the ground
 * image: K = 2 h Ez (n x z) on each wall, radiation vector L = sum K e^{j k0 r.r'} dl,
 * E_theta ~ -L_phi, E_phi ~ L_theta. Directivity = 4 pi U / P over the upper half space.
 */
export function farField(m: PatchModel, fGHz: number, nTheta = 46, nPhi = 72): FarField {
  const { c } = modalCoefficients(m, fGHz);
  const le = m.leMm, we = m.weMm;
  const ezAt = (x: number, y: number): Complex => {
    let re = 0, im = 0;
    for (let a = 0; a < MODES; a++) {
      const cx = Math.cos((a * Math.PI * x) / le);
      for (let b = 0; b < MODES; b++) {
        const psi = (a ? Math.SQRT2 : 1) * (b ? Math.SQRT2 : 1) * cx * Math.cos((b * Math.PI * y) / we);
        re += c[a * MODES + b].re * psi;
        im += c[a * MODES + b].im * psi;
      }
    }
    return { re, im };
  };
  // Wall samples: position (centered, m), current direction (unit), weight (Ez * length).
  type Seg = { x: number; y: number; ux: number; uy: number; kr: number; ki: number };
  const segs: Seg[] = [];
  const add = (x: number, y: number, nx: number, ny: number, dl: number) => {
    const e = ezAt(x, y);
    // n x z for outward normal n: (ny, -nx).
    segs.push({ x: (x - le / 2) * 1e-3, y: (y - we / 2) * 1e-3, ux: ny, uy: -nx, kr: e.re * dl, ki: e.im * dl });
  };
  for (let i = 0; i < WALL_SAMPLES; i++) {
    const t = (i + 0.5) / WALL_SAMPLES;
    add(0, t * we, -1, 0, we / WALL_SAMPLES);
    add(le, t * we, 1, 0, we / WALL_SAMPLES);
    add(t * le, 0, 0, -1, le / WALL_SAMPLES);
    add(t * le, we, 0, 1, le / WALL_SAMPLES);
  }
  const k0 = (2 * Math.PI * fGHz * 1e9) / C0;
  const u = new Float64Array(nTheta * nPhi);
  let power = 0;
  for (let ip = 0; ip < nPhi; ip++) {
    const phi = (2 * Math.PI * ip) / nPhi;
    const cp = Math.cos(phi), sp = Math.sin(phi);
    for (let it = 0; it < nTheta; it++) {
      const theta = ((Math.PI / 2) * it) / (nTheta - 1);
      const st = Math.sin(theta), ct = Math.cos(theta);
      let lxr = 0, lxi = 0, lyr = 0, lyi = 0;
      for (const s of segs) {
        const arg = k0 * st * (s.x * cp + s.y * sp);
        const ca = Math.cos(arg), sa = Math.sin(arg);
        const wr = s.kr * ca - s.ki * sa;
        const wi = s.kr * sa + s.ki * ca;
        lxr += s.ux * wr; lxi += s.ux * wi;
        lyr += s.uy * wr; lyi += s.uy * wi;
      }
      const ltr = (lxr * cp + lyr * sp) * ct, lti = (lxi * cp + lyi * sp) * ct;
      const lpr = -lxr * sp + lyr * cp, lpi = -lxi * sp + lyi * cp;
      const value = ltr * ltr + lti * lti + lpr * lpr + lpi * lpi;
      u[ip * nTheta + it] = value;
      // Trapezoid in theta (half weight at the ends), uniform in phi.
      const wTheta = it === 0 || it === nTheta - 1 ? 0.5 : 1;
      power += value * st * wTheta;
    }
  }
  const dTheta = Math.PI / 2 / (nTheta - 1);
  const dPhi = (2 * Math.PI) / nPhi;
  power *= dTheta * dPhi;
  const dBi = new Float32Array(nTheta * nPhi);
  let peak = -Infinity, pk = 0;
  for (let k = 0; k < u.length; k++) {
    const d = 10 * Math.log10(Math.max((4 * Math.PI * u[k]) / power, 1e-6));
    dBi[k] = d;
    if (d > peak) { peak = d; pk = k; }
  }
  return {
    nTheta, nPhi, dBi, peakDbi: peak,
    peakThetaDeg: (90 * (pk % nTheta)) / (nTheta - 1),
    peakPhiDeg: (360 * Math.floor(pk / nTheta)) / nPhi,
  };
}
