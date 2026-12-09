/**
 * Closed-form and semi-analytic references for the 3D FEM eigenmode solver
 * (src/fem/eigenmode.ts). Pure functions with no solver imports, so a
 * reference cannot inherit a solver bug.
 *
 * Units: lengths in mm, frequencies in GHz, surface resistance in ohm.
 * Rectangular boxes span 0 <= x <= a, 0 <= y <= b, 0 <= z <= d; cylinders
 * have radius a and length d.
 *
 * Sources:
 *   Pozar, "Microwave Engineering", 4th ed., ch. 6: sec. 6.3 (rectangular
 *   cavity, eqs. 6.40-6.48 and Example 6.3) and sec. 6.4 (circular cavity).
 *   Harrington, "Time-Harmonic Electromagnetic Fields", ch. 4: modes TE and
 *   TM to y (LSE and LSM) of a partially filled waveguide; closing the guide
 *   with two short circuits at z = 0, d gives the cavity used here.
 *   Balanis, "Advanced Engineering Electromagnetics", ch. 9: circular
 *   waveguide and cavity, TM010 fields and quality factor.
 */

/** Speed of light in vacuum, m/s. */
export const SPEED_OF_LIGHT_M_PER_S = 299_792_458;
const MU0_H_PER_M = 4e-7 * Math.PI;
/** Free-space impedance mu0 c, ohm. */
export const FREE_SPACE_IMPEDANCE_OHM = MU0_H_PER_M * SPEED_OF_LIGHT_M_PER_S;

/** Vacuum wavenumber (1/mm) at f GHz. */
export const freeSpaceWavenumberPerMm = (fGHz: number) => (2 * Math.PI * fGHz * 1e9) / (SPEED_OF_LIGHT_M_PER_S * 1e3);
/** Frequency (GHz) of a vacuum wavenumber k0 in 1/mm. */
export const frequencyGHzOfWavenumber = (k0PerMm: number) => (k0PerMm * SPEED_OF_LIGHT_M_PER_S * 1e3) / (2 * Math.PI * 1e9);

/** Surface resistance sqrt(pi f mu0 / sigma) of a good conductor, ohm (Pozar eq. 1.131). */
export function surfaceResistanceOhm(conductivitySPerM: number, fGHz: number): number {
  return Math.sqrt((Math.PI * fGHz * 1e9 * MU0_H_PER_M) / conductivitySPerM);
}

/** 1 / sum(1 / Q_i): independent loss mechanisms add as powers (Pozar eq. 6.48). */
export function combinedQ(...qualityFactors: number[]): number {
  return 1 / qualityFactors.reduce((sum, q) => sum + 1 / q, 0);
}

/**
 * Dielectric Q when a fraction `electricFill` of the stored electric energy
 * sits in a dielectric of loss tangent tan delta: 1 / (tan delta fill), to
 * first order in tan delta. fill = 1 is Pozar eq. 6.47, Q_d = 1 / tan delta.
 */
export const dielectricQ = (lossTangent: number, electricFill = 1) => 1 / (lossTangent * electricFill);

/* ------------------------------------------------------- empty or filled rectangular box */

export interface RectangularMode {
  /** Transverse electric or magnetic with respect to z, Pozar's convention for the cavity. */
  family: 'TE' | 'TM';
  m: number;
  n: number;
  p: number;
  fGHz: number;
}

/**
 * Resonances of an a x b x d PEC box filled with eps_r (Pozar eq. 6.40):
 * f = c / (2 pi sqrt(eps_r)) sqrt((m pi / a)^2 + (n pi / b)^2 + (p pi / d)^2).
 * TE_mnp needs (m, n) not both zero and p >= 1; TM_mnp needs m, n >= 1 and
 * p >= 0. So every (m, n, p) with all three nonzero appears twice, once TE
 * and once TM: the multiplicity a solver must reproduce. Sorted, up to maxGHz.
 */
export function rectangularCavityModes(a: number, b: number, d: number, epsR: number, maxGHz: number): RectangularMode[] {
  const wavenumberLimit = freeSpaceWavenumberPerMm(maxGHz) * Math.sqrt(epsR);
  const largestIndex = (length: number) => Math.floor((wavenumberLimit * length) / Math.PI);
  const modes: RectangularMode[] = [];
  for (let m = 0; m <= largestIndex(a); m++) for (let n = 0; n <= largestIndex(b); n++) for (let p = 0; p <= largestIndex(d); p++) {
    const fGHz = frequencyGHzOfWavenumber(Math.hypot((m * Math.PI) / a, (n * Math.PI) / b, (p * Math.PI) / d) / Math.sqrt(epsR));
    if (fGHz > maxGHz) continue;
    if ((m > 0 || n > 0) && p >= 1) modes.push({ family: 'TE', m, n, p, fGHz });
    if (m >= 1 && n >= 1) modes.push({ family: 'TM', m, n, p, fGHz });
  }
  return modes.sort((u, v) => u.fGHz - v.fGHz);
}

/** TE10p resonance (GHz) of an a x b x d box filled with eps_r; independent of b (Pozar eq. 6.40 with m = 1, n = 0). */
export function rectangularTE10pGHz(a: number, d: number, p: number, epsR: number): number {
  return frequencyGHzOfWavenumber(Math.hypot(Math.PI / a, (p * Math.PI) / d) / Math.sqrt(epsR));
}

/* ------------------------------------------------------------ TE10p wall loss (Pozar 6.3) */

export type CavityWall = 'x_min' | 'x_max' | 'y_min' | 'y_max' | 'z_min' | 'z_max';
export const CAVITY_WALLS: readonly CavityWall[] = ['x_min', 'x_max', 'y_min', 'y_max', 'z_min', 'z_max'];

/**
 * Conductor Q of the TE10p mode of an a x b x d box filled with a lossless
 * eps_r, given a surface resistance per wall (walls left out are perfect).
 *
 * Pozar sec. 6.3 integrates |H_t|^2 over the walls:
 *   P_c = (R_s E0^2 lambda^2 / 8 eta^2) [p^2 a b / d^2 + b d / a^2 + p^2 a / 2d + d / 2a],
 * the terms being the z walls (front and back), the x walls (sides) and the
 * y walls (top and bottom, from H_x and H_z). Opposite walls carry the same
 * |H_t|^2, so each wall takes half of its pair's term. With the stored energy
 * W = eps a b d E0^2 / 8 and Q = w W / P_c, the E0 cancels and
 *   Q = k a b d eta / (lambda^2 sum_w R_w T_w),
 * k, lambda and eta being those of the filling. One R_s on all six walls gives
 * Pozar eq. 6.46 (pozarEquation646ConductorQ).
 */
export function rectangularTE10pConductorQ(
  a: number,
  b: number,
  d: number,
  p: number,
  epsR: number,
  surfaceResistanceByWall: Partial<Record<CavityWall, number>>,
): number {
  const rs = (wall: CavityWall) => surfaceResistanceByWall[wall] ?? 0;
  const zWallTerm = (p * p * a * b) / (d * d) / 2;
  const xWallTerm = (b * d) / (a * a) / 2;
  const yWallTerm = ((p * p * a) / (2 * d) + d / (2 * a)) / 2;
  const weightedLoss =
    (rs('z_min') + rs('z_max')) * zWallTerm + (rs('x_min') + rs('x_max')) * xWallTerm + (rs('y_min') + rs('y_max')) * yWallTerm;
  const k = Math.hypot(Math.PI / a, (p * Math.PI) / d);
  const lambda = (2 * Math.PI) / k;
  const eta = FREE_SPACE_IMPEDANCE_OHM / Math.sqrt(epsR);
  return (k * a * b * d * eta) / (lambda * lambda * weightedLoss);
}

/**
 * Pozar eq. 6.46 as printed, one R_s on all six walls:
 *   Q_c = (k a d)^3 b eta / (2 pi^2 R_s) / (2 p^2 a^3 b + 2 b d^3 + p^2 a^3 d + a d^3).
 * Kept literal so the per-wall form above is checked against the book.
 */
export function pozarEquation646ConductorQ(a: number, b: number, d: number, p: number, epsR: number, surfaceResistance: number): number {
  const k = Math.hypot(Math.PI / a, (p * Math.PI) / d);
  const eta = FREE_SPACE_IMPEDANCE_OHM / Math.sqrt(epsR);
  return ((k * a * d) ** 3 * b * eta) / (2 * Math.PI ** 2 * surfaceResistance) /
    (2 * p * p * a ** 3 * b + 2 * b * d ** 3 + p * p * a ** 3 * d + a * d ** 3);
}

/* ------------------------------------------------ rectangular box with a dielectric slab */

/**
 * The y-dependence of a field in one layer, as entire functions of
 * q = k_y^2 so that one formula covers propagating (q > 0) and evanescent
 * (q < 0) layers and the determinants below have no poles:
 *   cosine(q, L) = cos(k_y L), sineOverK(q, L) = sin(k_y L) / k_y,
 *   kTimesSine(q, L) = k_y sin(k_y L).
 */
function cosine(q: number, length: number): number {
  return q >= 0 ? Math.cos(Math.sqrt(q) * length) : Math.cosh(Math.sqrt(-q) * length);
}
function sineOverK(q: number, length: number): number {
  if (q > 0) return Math.sin(Math.sqrt(q) * length) / Math.sqrt(q);
  if (q < 0) return Math.sinh(Math.sqrt(-q) * length) / Math.sqrt(-q);
  return length;
}
const kTimesSine = (q: number, length: number) => q * sineOverK(q, length);

export interface SlabCavity {
  /** Box width (x), height (y) and length (z), mm. */
  a: number;
  b: number;
  d: number;
  /** Slab thickness (mm): it fills 0 <= y <= t over the full width and length. */
  t: number;
  /** Slab relative permittivity (lossless part). */
  epsR: number;
}

export interface SlabCavityMode {
  /**
   * LSE: transverse electric to y (E_y = 0), the TE^y modes of Harrington;
   * LSM: transverse magnetic to y (H_y = 0), TM^y. The empty-box TE10p mode
   * has E along y only, so it is the LSM_{1 0 p} mode.
   */
  family: 'LSE' | 'LSM';
  /** Half-wave count along x and z; n counts the roots in y (LSE from 1, LSM from 0). */
  m: number;
  n: number;
  p: number;
  fGHz: number;
  /** Fraction of the stored electric energy inside the slab. */
  electricFill: number;
}

interface LayerWavenumbers {
  slab: number;
  air: number;
  transverse: number;
}

function layerWavenumbers(cavity: SlabCavity, m: number, p: number, k0: number): LayerWavenumbers {
  const transverse = ((m * Math.PI) / cavity.a) ** 2 + ((p * Math.PI) / cavity.d) ** 2;
  return { slab: cavity.epsR * k0 * k0 - transverse, air: k0 * k0 - transverse, transverse };
}

/**
 * Resonance determinants (zero at a mode) for the potential psi(y) of the
 * mode, with x and z dependence cos/sin(m pi x / a), cos/sin(p pi z / d).
 * PEC at y = 0 and y = b; s = b - t is the air gap.
 *
 * LSE (E_y = 0, electric vector potential along y): E_t = 0 at the plates
 * needs psi = 0 there, so psi = sin(k1 y) in the slab and sin(k2 (b - y)) in
 * the air; continuity of E_t and H_t at y = t needs psi and psi' continuous:
 *   k1 cot(k1 t) + k2 cot(k2 s) = 0,
 * multiplied by sin(k1 t) sin(k2 s) / (k1 k2) to remove the poles.
 *
 * LSM (H_y = 0, magnetic vector potential along y): E_t ~ (1/eps) d psi/dy
 * must vanish at the plates, so psi = cos(k1 y) and cos(k2 (b - y));
 * continuity of H_t and E_t needs psi and psi' / eps continuous:
 *   (k1 / eps_r) tan(k1 t) + k2 tan(k2 s) = 0,
 * multiplied by cos(k1 t) cos(k2 s).
 */
function slabDeterminant(cavity: SlabCavity, family: 'LSE' | 'LSM', m: number, p: number, k0: number): number {
  const { slab, air } = layerWavenumbers(cavity, m, p, k0);
  const gap = cavity.b - cavity.t;
  if (family === 'LSE') return cosine(slab, cavity.t) * sineOverK(air, gap) + sineOverK(slab, cavity.t) * cosine(air, gap);
  return (kTimesSine(slab, cavity.t) / cavity.epsR) * cosine(air, gap) + kTimesSine(air, gap) * cosine(slab, cavity.t);
}

/** Composite Simpson rule of f over [from, to] with an even number of intervals. */
function simpson(f: (y: number) => number, from: number, to: number, intervals = 2000): number {
  if (to <= from) return 0;
  const h = (to - from) / intervals;
  let sum = f(from) + f(to);
  for (let i = 1; i < intervals; i++) sum += (i % 2 === 1 ? 4 : 2) * f(from + i * h);
  return (sum * h) / 3;
}

/**
 * Fraction of the electric energy inside the slab at a resonance k0.
 *
 * Both families share their x-z factor between the layers, so only the y
 * profiles matter. Each profile is fixed up to scale by one of the two
 * interface conditions; at a root both hold, and the better conditioned pair
 * of coefficients is used.
 *   LSE: E = (d psi/dz, 0, -d psi/dx), energy density eps |psi|^2.
 *   LSM: E ~ (1/eps) (d2 psi/dx dy, beta^2 psi, d2 psi/dz dy), with
 *        beta^2 = k_x^2 + k_z^2; after the x-z integrals the energy density is
 *        (1/eps) (psi'^2 + beta^2 psi^2).
 */
function slabElectricFill(cavity: SlabCavity, family: 'LSE' | 'LSM', m: number, p: number, k0: number): number {
  const { slab, air, transverse } = layerWavenumbers(cavity, m, p, k0);
  const { t, b, epsR } = cavity;
  const gap = b - t;
  const pickLarger = (u: [number, number], v: [number, number]) => (Math.hypot(...u) >= Math.hypot(...v) ? u : v);
  if (family === 'LSE') {
    const [inSlab, inAir] = pickLarger([sineOverK(air, gap), sineOverK(slab, t)], [cosine(air, gap), -cosine(slab, t)]);
    const slabEnergy = epsR * simpson((y) => (inSlab * sineOverK(slab, y)) ** 2, 0, t);
    const airEnergy = simpson((y) => (inAir * sineOverK(air, b - y)) ** 2, t, b);
    return slabEnergy / (slabEnergy + airEnergy);
  }
  const [inSlab, inAir] = pickLarger([cosine(air, gap), cosine(slab, t)], [kTimesSine(air, gap), -kTimesSine(slab, t) / epsR]);
  // psi = c1 cos(k1 y): psi' = -c1 k1 sin(k1 y). psi = c2 cos(k2 (b - y)): psi' = c2 k2 sin(k2 (b - y)).
  const slabEnergy = simpson((y) => (inSlab ** 2 * (kTimesSine(slab, y) ** 2 + transverse * cosine(slab, y) ** 2)) / epsR, 0, t);
  const airEnergy = simpson((y) => inAir ** 2 * (kTimesSine(air, b - y) ** 2 + transverse * cosine(air, b - y) ** 2), t, b);
  return slabEnergy / (slabEnergy + airEnergy);
}

/** Bisection to machine precision on a bracket [low, high] where f changes sign. */
function bisect(f: (x: number) => number, low: number, high: number): number {
  let fLow = f(low);
  for (let iteration = 0; iteration < 200 && high - low > 1e-15 * high; iteration++) {
    const mid = (low + high) / 2;
    const fMid = f(mid);
    if (fMid === 0) return mid;
    if (Math.sign(fMid) === Math.sign(fLow)) [low, fLow] = [mid, fMid];
    else high = mid;
  }
  return (low + high) / 2;
}

/**
 * Resonances of the box partially filled with the slab, up to maxGHz, by
 * bracketing sign changes of the determinants on a fine k0 scan and bisecting
 * each bracket. The determinants are entire in k0 with simple roots, so a
 * sign change brackets exactly one mode; the scan step (scanSteps over the
 * range) is far below the spacing of roots in one (family, m, p) series for
 * the boxes used here. Sorted by frequency.
 */
export function slabCavityModes(cavity: SlabCavity, maxGHz: number, scanSteps = 20000): SlabCavityMode[] {
  const k0Max = freeSpaceWavenumberPerMm(maxGHz);
  const largestIndex = (length: number) => Math.floor((k0Max * Math.sqrt(cavity.epsR) * length) / Math.PI);
  const modes: SlabCavityMode[] = [];
  for (const family of ['LSE', 'LSM'] as const) {
    for (let m = 0; m <= largestIndex(cavity.a); m++) for (let p = 0; p <= largestIndex(cavity.d); p++) {
      if (family === 'LSE' && m === 0 && p === 0) continue;
      if (family === 'LSM' && (m === 0 || p === 0)) continue;
      const determinant = (k0: number) => slabDeterminant(cavity, family, m, p, k0);
      let n = family === 'LSE' ? 1 : 0;
      let previousK0 = k0Max * 1e-6;
      let previousValue = determinant(previousK0);
      for (let step = 1; step <= scanSteps; step++) {
        const k0 = (k0Max * step) / scanSteps;
        const value = determinant(k0);
        if (value === 0 || Math.sign(value) !== Math.sign(previousValue)) {
          const root = value === 0 ? k0 : bisect(determinant, previousK0, k0);
          modes.push({ family, m, n: n++, p, fGHz: frequencyGHzOfWavenumber(root), electricFill: slabElectricFill(cavity, family, m, p, root) });
        }
        [previousK0, previousValue] = [k0, value];
      }
    }
  }
  return modes.sort((u, v) => u.fGHz - v.fGHz);
}

/* --------------------------------------------------------------------- circular cavity */

/** Bessel J_n(x) from its integral (1/pi) int_0^pi cos(n tau - x sin tau) d tau; the trapezoid rule on a periodic integrand converges geometrically. */
export function besselJ(n: number, x: number): number {
  const points = 200;
  let sum = 0;
  for (let i = 0; i <= points; i++) {
    const tau = (Math.PI * i) / points;
    const weight = i === 0 || i === points ? 0.5 : 1;
    sum += weight * Math.cos(n * tau - x * Math.sin(tau));
  }
  return sum / points;
}

/** First zero of J0, p01 (Pozar Table 3.4 lists 2.405), computed by bisection on [2, 3]. */
export const BESSEL_J0_FIRST_ZERO = bisect((x) => besselJ(0, x), 2, 3);
/** First zero of J1', p'11 (Pozar Table 3.3 lists 1.841), with J1' = (J0 - J2) / 2, computed by bisection on [1.5, 2.2]. */
export const BESSEL_J1_PRIME_FIRST_ZERO = bisect((x) => besselJ(0, x) - besselJ(2, x), 1.5, 2.2);

/** TM010 resonance (GHz) of a circular cavity of radius a (mm) filled with eps_r: c p01 / (2 pi a sqrt(eps_r)) (Pozar sec. 6.4). */
export function circularTM010GHz(radius: number, epsR: number): number {
  return frequencyGHzOfWavenumber(BESSEL_J0_FIRST_ZERO / radius / Math.sqrt(epsR));
}

/** TE111 resonance (GHz): c / (2 pi sqrt(eps_r)) sqrt((p'11 / a)^2 + (pi / d)^2) (Pozar sec. 6.4, TE_nml with n = m = l = 1). */
export function circularTE111GHz(radius: number, length: number, epsR: number): number {
  return frequencyGHzOfWavenumber(Math.hypot(BESSEL_J1_PRIME_FIRST_ZERO / radius, Math.PI / length) / Math.sqrt(epsR));
}

/**
 * Conductor Q of the TM010 mode, one R_s on the side wall and both end caps:
 *   Q_c = eta p01 / (2 R_s (1 + a / d))   (Balanis ch. 9).
 * Derivation, for checking: E_z = E0 J0(k r), H_phi = -j (E0 / eta) J1(k r),
 * W = (eps / 2) E0^2 d pi a^2 J1(p01)^2; the side wall loses
 * (R_s / 2)(E0 / eta)^2 J1^2 2 pi a d and the caps (R_s / 2)(E0 / eta)^2 J1^2 2 pi a^2,
 * using int_0^a J1(k r)^2 r dr = a^2 J1(p01)^2 / 2; Q = w W / P_c.
 */
export function circularTM010ConductorQ(radius: number, length: number, epsR: number, surfaceResistance: number): number {
  const eta = FREE_SPACE_IMPEDANCE_OHM / Math.sqrt(epsR);
  return (eta * BESSEL_J0_FIRST_ZERO) / (2 * surfaceResistance * (1 + radius / length));
}
