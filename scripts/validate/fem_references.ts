/**
 * Reference values for the 2D finite-element port-mode solver
 * (src/fem/line_section.ts), computed independently of it: closed forms,
 * exact transcendental equations solved by bracketing, and an independent
 * finite-difference Laplace solve (wheeler_strip2d.ts) for the quasi-static
 * microstrip. Nothing here imports src/fem.
 *
 * Units: lengths in mm, frequencies in GHz, beta in rad/mm.
 */
import { kirschningJansenEpsEff, hammerstadJensenStatic } from './closed_forms';
import { stripCapacitance } from './wheeler_strip2d';

export const C0_MM_PER_NS = 299.792458;
export const ETA0_OHM = 376.730313668;

/** Free-space wavenumber, rad/mm. */
export const k0PerMm = (fGHz: number) => (2 * Math.PI * fGHz) / C0_MM_PER_NS;

// ---------------------------------------------------------------------------
// (a) Empty rectangular waveguide
// ---------------------------------------------------------------------------

/**
 * Hollow rectangular waveguide a x b, TE_mn or TM_mn (same dispersion):
 *   kc^2 = (m pi / a)^2 + (n pi / b)^2,   beta = sqrt(k0^2 eps_r mu_r - kc^2)
 * Pozar, "Microwave Engineering", 4th ed., sec. 3.3, eqs. (3.84) and (3.85)
 * (TE) and (3.107) (TM). Exact. Returns beta (rad/mm), or NaN below cutoff.
 * TM needs m, n >= 1; TE needs m + n >= 1.
 */
export function rectWaveguideBeta(aMm: number, bMm: number, m: number, n: number, fGHz: number, epsR = 1, muR = 1): number {
  const kc2 = (m * Math.PI / aMm) ** 2 + (n * Math.PI / bMm) ** 2;
  const k2 = k0PerMm(fGHz) ** 2 * epsR * muR;
  return k2 > kc2 ? Math.sqrt(k2 - kc2) : NaN;
}

/** Cutoff frequency of TE/TM_mn, GHz (Pozar eq. 3.85). */
export function rectWaveguideCutoffGHz(aMm: number, bMm: number, m: number, n: number): number {
  return (C0_MM_PER_NS / 2) * Math.sqrt((m / aMm) ** 2 + (n / bMm) ** 2);
}

export interface WaveguideModeRef { name: string; kind: 'TE' | 'TM'; m: number; n: number; betaPerMm: number; cutoffGHz: number }

/** Every propagating TE/TM mode of the hollow guide at fGHz, largest beta first (ties: TE before TM). */
export function rectWaveguideSpectrum(aMm: number, bMm: number, fGHz: number, maxIndex = 8): WaveguideModeRef[] {
  const out: WaveguideModeRef[] = [];
  for (let m = 0; m <= maxIndex; m++) for (let n = 0; n <= maxIndex; n++) {
    if (m + n === 0) continue;
    const beta = rectWaveguideBeta(aMm, bMm, m, n, fGHz);
    if (!Number.isFinite(beta)) continue;
    const cutoffGHz = rectWaveguideCutoffGHz(aMm, bMm, m, n);
    out.push({ name: `TE${m}${n}`, kind: 'TE', m, n, betaPerMm: beta, cutoffGHz });
    if (m >= 1 && n >= 1) out.push({ name: `TM${m}${n}`, kind: 'TM', m, n, betaPerMm: beta, cutoffGHz });
  }
  return out.sort((p, q) => q.betaPerMm - p.betaPerMm || (p.kind === 'TE' ? -1 : 1));
}

// ---------------------------------------------------------------------------
// (b) Slab-loaded rectangular waveguide, TE_m0 (LSE^x-type, E along y only)
// ---------------------------------------------------------------------------

/** sin(k s) / k and cos(k s) as entire functions of k^2 (k^2 < 0 gives sinh/q and cosh). */
function sinOverK(k2: number, s: number): number {
  if (k2 > 0) { const k = Math.sqrt(k2); return Math.sin(k * s) / k; }
  if (k2 < 0) { const q = Math.sqrt(-k2); return Math.sinh(q * s) / q; }
  return s;
}
function cosK(k2: number, s: number): number {
  if (k2 > 0) return Math.cos(Math.sqrt(k2) * s);
  if (k2 < 0) return Math.cosh(Math.sqrt(-k2) * s);
  return 1;
}

/**
 * Largest root beta^2 in (lo, hi) of a smooth function g(beta^2), by a dense
 * scan from hi downwards and bisection of the first sign change.
 */
function largestRoot(g: (beta2: number) => number, lo: number, hi: number, samples = 20000): number {
  let prevX = hi * (1 - 1e-12);
  let prev = g(prevX);
  for (let s = 1; s <= samples; s++) {
    const x = hi - ((hi - lo) * s) / samples;
    const v = g(x);
    if (prev === 0) return prevX;
    if (Math.sign(v) !== Math.sign(prev)) {
      let [a, b, ga] = [x, prevX, v];
      for (let it = 0; it < 200; it++) {
        const mid = (a + b) / 2;
        const gm = g(mid);
        if (Math.sign(gm) === Math.sign(ga)) { a = mid; ga = gm; } else b = mid;
        if (b - a < 1e-15 * Math.max(1, Math.abs(b))) break;
      }
      return (a + b) / 2;
    }
    prevX = x;
    prev = v;
  }
  return NaN;
}

/**
 * Rectangular guide a x b with a dielectric slab of eps_r filling 0 <= x <= d
 * over the full height (against the side wall x = 0), air in d < x < a.
 * TE_m0 modes (E = y E_y(x), no y variation; LSE to x): E_y = sin(kx1 x) in
 * the slab, sin(kx2 (a - x)) in the air, and continuity of E_y and H_z ~ dE_y/dx
 * at x = d gives
 *   kx1 cot(kx1 d) = -kx2 cot(kx2 (a - d)),
 *   kx1^2 = eps_r k0^2 - beta^2,   kx2^2 = k0^2 - beta^2
 * (kx2 imaginary, kx2 = j q, turns cot into coth: q coth(q (a - d))).
 * Pozar, "Microwave Engineering", 4th ed., sec. 3.3, "TE_m0 modes of a
 * partially loaded waveguide" (eqs. 3.111-3.115); Harrington, "Time-Harmonic
 * Electromagnetic Fields" (1961), sec. 4-6 (partially filled guide, modes TE
 * to x). Exact. Solved here in the pole-free form, the equation divided
 * through by kx1 kx2 sin(kx1 d) sin(kx2 (a-d)) inverted:
 *   cos(kx1 d) sin(kx2 s)/kx2 + sin(kx1 d)/kx1 cos(kx2 s) = 0,   s = a - d,
 * which is entire in beta^2. Returns the dominant (largest) beta, rad/mm.
 * The answer does not depend on b.
 */
export function slabLoadedGuideBeta(aMm: number, dMm: number, epsR: number, fGHz: number): number {
  const k02 = k0PerMm(fGHz) ** 2;
  const s = aMm - dMm;
  const g = (beta2: number) => {
    const k1 = epsR * k02 - beta2;
    const k2 = k02 - beta2;
    return cosK(k1, dMm) * sinOverK(k2, s) + sinOverK(k1, dMm) * cosK(k2, s);
  };
  return Math.sqrt(largestRoot(g, 0, epsR * k02));
}

/**
 * Symmetric variant: slab of width d centred in the guide, (a-d)/2 <= x <= (a+d)/2,
 * full height. Dominant (TE_10-like, even about x = a/2) mode: E_y =
 * sin(kx2 x) in the left air gap, cos(kx1 (x - a/2)) in the slab; matching at
 * x = (a - d)/2 gives
 *   kx2 cot(kx2 (a - d)/2) = kx1 tan(kx1 d / 2),
 * pole-free: cos(kx2 s) cos(kx1 d/2) - kx1^2 [sin(kx1 d/2)/kx1] [sin(kx2 s)/kx2] = 0,
 * s = (a - d)/2. Same references as slabLoadedGuideBeta (Harrington sec. 4-6
 * treats the general layered guide; this is the symmetric three-layer case).
 * Exact. Returns beta, rad/mm.
 */
export function centredSlabGuideBeta(aMm: number, dMm: number, epsR: number, fGHz: number): number {
  const k02 = k0PerMm(fGHz) ** 2;
  const s = (aMm - dMm) / 2;
  const g = (beta2: number) => {
    const k1 = epsR * k02 - beta2;
    const k2 = k02 - beta2;
    return cosK(k2, s) * cosK(k1, dMm / 2) - k1 * sinOverK(k1, dMm / 2) * sinOverK(k2, s);
  };
  return Math.sqrt(largestRoot(g, 0, epsR * k02));
}

// ---------------------------------------------------------------------------
// (c) Centred zero-thickness stripline
// ---------------------------------------------------------------------------

/**
 * Complete elliptic integral of the first kind K(k) (modulus k) by the
 * arithmetic-geometric mean: K(k) = pi / (2 AGM(1, sqrt(1 - k^2))).
 * Abramowitz and Stegun, "Handbook of Mathematical Functions", 17.6.
 */
export function ellipticK(k: number): number {
  let a = 1;
  let b = Math.sqrt(1 - k * k);
  for (let i = 0; i < 60 && Math.abs(a - b) > 1e-16 * a; i++) [a, b] = [(a + b) / 2, Math.sqrt(a * b)];
  return Math.PI / (2 * a);
}

/**
 * Centred zero-thickness strip of width W between infinite ground planes b
 * apart, homogeneous eps_r (TEM, eps_eff = eps_r exactly):
 *   Z0 = eta0 / (4 sqrt(eps_r)) K(k) / K(k'),  k = sech(pi W / (2 b)),  k' = tanh(pi W / (2 b))
 * Cohn, "Characteristic impedance of the shielded-strip transmission line,"
 * IRE Trans. MTT 2(2), 1954, pp. 52-57, eq. (1) (conformal mapping; exact for
 * zero thickness). Also Pozar 4th ed. sec. 3.7.
 */
export function cohnStriplineZ0(widthMm: number, groundSpacingMm: number, epsR: number): number {
  const x = (Math.PI * widthMm) / (2 * groundSpacingMm);
  const k = 1 / Math.cosh(x);
  const kp = Math.tanh(x);
  return (ETA0_OHM / (4 * Math.sqrt(epsR))) * (ellipticK(k) / ellipticK(kp));
}

/**
 * Attenuation of any TEM mode in a homogeneous dielectric eps_r (1 - j tan_delta),
 * perfect conductors: beta - j alpha = k0 sqrt(eps_r (1 - j tan_delta)) exactly,
 * so alpha = k0 sqrt(eps_r) Im(-sqrt(1 - j tan_delta)) ~ k0 sqrt(eps_r) tan_delta / 2
 * (Pozar 4th ed. eq. 3.30 / 2.37, the low-loss form). Exact form returned, dB/mm.
 */
export function temDielectricAttenuationDbPerMm(epsR: number, tanDelta: number, fGHz: number): { exact: number; lowLoss: number } {
  // sqrt(1 - j t): principal root, imaginary part negative.
  const t = tanDelta;
  const mod = Math.sqrt(1 + t * t);
  const im = -Math.sqrt((mod - 1) / 2);
  const k = k0PerMm(fGHz) * Math.sqrt(epsR);
  const toDb = 20 / Math.LN10;
  return { exact: -k * im * toDb, lowLoss: (k * t / 2) * toDb };
}

// ---------------------------------------------------------------------------
// (f) Boxed microstrip: quasi-static by an independent FD Laplace solve
// ---------------------------------------------------------------------------

export interface BoxedMicrostrip {
  widthMm: number;
  substrateMm: number;
  epsR: number;
  boxWidthMm: number;
  boxHeightMm: number;
  /** An edge-coupled pair of identical strips this far apart (edge to edge). */
  gapMm?: number;
}

export interface LaplaceResult {
  epsEff: number;
  z0Ohm: number;
  /** Per level of `fines`: [fine, epsEff, z0]. */
  levels: Array<[number, number, number]>;
  /** |extrapolated - finest|: the reference's own discretisation uncertainty. */
  epsEffUncertainty: number;
  z0Uncertainty: number;
  observedOrder: number;
}

/**
 * Quasi-static eps_eff and Z0 of a zero-thickness strip (or a pair's even or
 * odd mode, per line) in the PEC box [0, boxW] x [0, boxH], substrate
 * [0, boxW] x [0, h], from an independent finite-difference Laplace solve
 * (stripCapacitance in wheeler_strip2d.ts, 5-point stencil, PCG):
 *   eps_eff = C / C_air,   Z0 = 1 / (c sqrt(C C_air)) = eta0 / sqrt(q q_air),  q = C / eps0
 * (Pozar 4th ed. sec. 3.8 for the quasi-TEM definitions; Wheeler 1965 for
 * the C/C_air construction). The FD solve converges about first order in its
 * edge cell (the strip-edge singularity), so it is run at three edge sizes and
 * Richardson-extrapolated with the observed order.
 */
export function boxedMicrostripLaplace(s: BoxedMicrostrip, mode: 'single' | 'even' | 'odd' = 'single', fines = [0.01, 0.005, 0.0025]): LaplaceResult {
  const strip = {
    widthMm: s.widthMm, thicknessMm: 0, heightMm: s.substrateMm, boxWidthMm: s.boxWidthMm, boxHeightMm: s.boxHeightMm,
    pair: mode === 'single' ? undefined : { gapMm: s.gapMm ?? 0, odd: mode === 'odd' },
  };
  const levels = fines.map((fine): [number, number, number] => {
    const q = stripCapacitance(strip, s.epsR, fine);
    const qAir = stripCapacitance(strip, 1, fine);
    return [fine, q / qAir, ETA0_OHM / Math.sqrt(q * qAir)];
  });
  const extrapolate = (k: 1 | 2) => {
    const [f0, f1, f2] = levels.map((l) => l[k]);
    const r = fines[0] / fines[1];
    const d1 = f1 - f0;
    const d2 = f2 - f1;
    // Observed order from three levels (constant ratio assumed); fall back to first order.
    let p = d1 !== 0 && d2 / d1 > 0 ? Math.log(d1 / d2) / Math.log(r) : 1;
    if (!(p > 0.3 && p < 4)) p = 1;
    return { value: f2 + d2 / (r ** p - 1), p };
  };
  const e = extrapolate(1);
  const z = extrapolate(2);
  const finest = levels[levels.length - 1];
  return {
    epsEff: e.value, z0Ohm: z.value, levels,
    epsEffUncertainty: Math.abs(e.value - finest[1]), z0Uncertainty: Math.abs(z.value - finest[2]),
    observedOrder: z.p,
  };
}

/**
 * Kirschning-Jansen eps_eff(f) (closed_forms.ts; Electronics Letters 18(6),
 * 1982), a fit to full-wave data for OPEN microstrip with a quoted accuracy of
 * about 0.6 % for 0.1 <= W/h <= 100, 1 <= eps_r <= 20, f h <= 13 GHz mm. The
 * static value it disperses from is passed in: the boxed Laplace value here,
 * so that the comparison isolates dispersion rather than the box (it is still
 * an open-line formula applied to a boxed line, so it is a comparison, not an
 * exact reference). Also returns the purely closed-form value with the
 * Hammerstad-Jensen static eps_eff, for information.
 */
export function microstripDispersion(widthMm: number, substrateMm: number, epsR: number, staticEpsEff: number, fGHz: number): { kjFromStatic: number; kjFromHammerstad: number } {
  const u = widthMm / substrateMm;
  const hj = hammerstadJensenStatic(u, epsR).epsEff;
  return {
    kjFromStatic: kirschningJansenEpsEff(u, epsR, staticEpsEff, fGHz, substrateMm),
    kjFromHammerstad: kirschningJansenEpsEff(u, epsR, hj, fGHz, substrateMm),
  };
}

export { hammerstadJensenStatic };
