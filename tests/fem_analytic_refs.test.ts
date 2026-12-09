import { describe, expect, it } from 'vitest';
import {
  BESSEL_J0_FIRST_ZERO,
  BESSEL_J1_PRIME_FIRST_ZERO,
  CAVITY_WALLS,
  FREE_SPACE_IMPEDANCE_OHM,
  besselJ,
  circularTE111GHz,
  circularTM010ConductorQ,
  circularTM010GHz,
  combinedQ,
  dielectricQ,
  freeSpaceWavenumberPerMm,
  pozarEquation646ConductorQ,
  rectangularCavityModes,
  rectangularTE10pConductorQ,
  rectangularTE10pGHz,
  slabCavityModes,
  surfaceResistanceOhm,
  type SlabCavity,
} from '../scripts/validate/eigen/analytic';

const relative = (value: number, reference: number) => Math.abs(value - reference) / Math.abs(reference);

describe('rectangular cavity modes (Pozar eq. 6.40)', () => {
  it('lists TE and TM separately, so (m, n, p) all nonzero appears twice', () => {
    const modes = rectangularCavityModes(22.86, 10.16, 25, 1, 20);
    expect(modes[0]).toMatchObject({ family: 'TE', m: 1, n: 0, p: 1 });
    expect(modes[0].fGHz).toBeCloseTo(rectangularTE10pGHz(22.86, 25, 1, 1), 12);
    const at111 = modes.filter((mode) => mode.m === 1 && mode.n === 1 && mode.p === 1);
    expect(at111.map((mode) => mode.family).sort()).toEqual(['TE', 'TM']);
    // TM_110 exists (p = 0); TE_110 does not.
    expect(modes.filter((mode) => mode.m === 1 && mode.n === 1 && mode.p === 0).map((mode) => mode.family)).toEqual(['TM']);
  });

  it('scales as 1 / sqrt(eps_r)', () => {
    const empty = rectangularCavityModes(22.86, 10.16, 25, 1, 30);
    const filled = rectangularCavityModes(22.86, 10.16, 25, 4, 15);
    expect(filled.length).toBe(empty.filter((mode) => mode.fGHz <= 30).length);
    filled.forEach((mode, i) => expect(mode.fGHz).toBeCloseTo(empty[i].fGHz / 2, 12));
  });
});

describe('Pozar Example 6.3: copper WR-187 cavity, polyethylene filled, 5 GHz', () => {
  // As printed: a = 4.755 cm, b = 2.215 cm, eps_r 2.25, tan delta 0.0004, sigma 5.813e7 S/m.
  const [a, b, epsR, lossTangent] = [47.55, 22.15, 2.25, 0.0004];
  const rs = surfaceResistanceOhm(5.813e7, 5);
  const lengthFor = (p: number) => (p * Math.PI) / Math.sqrt((Math.sqrt(epsR) * freeSpaceWavenumberPerMm(5)) ** 2 - (Math.PI / a) ** 2);

  it('recomputes the book R_s = 1.84e-2 ohm and eta = 251.3 ohm', () => {
    expect(relative(rs, 1.84e-2)).toBeLessThan(0.003);
    expect(relative(FREE_SPACE_IMPEDANCE_OHM / Math.sqrt(epsR), 251.3)).toBeLessThan(0.001);
  });

  for (const [p, bookLengthMm, bookQc, bookQ] of [[1, 22.0, 8403, 1927], [2, 44.0, 11898, 2065]] as const) {
    it(`TE10${p}: d = ${bookLengthMm} mm, Q_c = ${bookQc}, Q = ${bookQ} (book values, rounded in print)`, () => {
      const d = lengthFor(p);
      expect(relative(d, bookLengthMm)).toBeLessThan(0.003);
      expect(rectangularTE10pGHz(a, d, p, epsR)).toBeCloseTo(5, 10);
      const qc = pozarEquation646ConductorQ(a, b, d, p, epsR, rs);
      expect(relative(qc, bookQc)).toBeLessThan(0.002);
      expect(dielectricQ(lossTangent)).toBe(2500);
      expect(relative(combinedQ(qc, dielectricQ(lossTangent)), bookQ)).toBeLessThan(0.002);
    });
  }

  it('per-wall loss summed over six equal walls is eq. 6.46 exactly; three walls, one of each pair, give twice the Q', () => {
    for (const p of [1, 2, 3]) {
      const d = lengthFor(1) * 1.3;
      const allWalls = Object.fromEntries(CAVITY_WALLS.map((wall) => [wall, rs]));
      const perWall = rectangularTE10pConductorQ(a, b, d, p, epsR, allWalls);
      expect(relative(perWall, pozarEquation646ConductorQ(a, b, d, p, epsR, rs))).toBeLessThan(1e-13);
      const lowWalls = rectangularTE10pConductorQ(a, b, d, p, epsR, { x_min: rs, y_min: rs, z_min: rs });
      expect(relative(lowWalls, 2 * perWall)).toBeLessThan(1e-13);
    }
  });
});

describe('box partially filled with a dielectric slab (Harrington ch. 4, LSE / LSM)', () => {
  const box = { a: 22.86, b: 10.16, d: 25 };
  const frequencies = (modes: { fGHz: number }[]) => modes.map((mode) => mode.fGHz);

  it('t = 0 reproduces the empty box and t = b the full one, mode for mode', () => {
    const maxGHz = 25;
    const empty = slabCavityModes({ ...box, t: 0, epsR: 4 }, maxGHz);
    const full = slabCavityModes({ ...box, t: box.b, epsR: 4 }, maxGHz);
    const emptyReference = frequencies(rectangularCavityModes(box.a, box.b, box.d, 1, maxGHz));
    const fullReference = frequencies(rectangularCavityModes(box.a, box.b, box.d, 4, maxGHz));
    expect(empty.length).toBe(emptyReference.length);
    expect(full.length).toBe(fullReference.length);
    empty.forEach((mode, i) => expect(relative(mode.fGHz, emptyReference[i])).toBeLessThan(1e-12));
    full.forEach((mode, i) => expect(relative(mode.fGHz, fullReference[i])).toBeLessThan(1e-12));
    for (const mode of empty) expect(mode.electricFill).toBe(0);
    for (const mode of full) expect(mode.electricFill).toBeCloseTo(1, 12);
    // TE101 has E along y only: it is LSM_101.
    expect(empty[0]).toMatchObject({ family: 'LSM', m: 1, n: 0, p: 1 });
  });

  it('is continuous as t leaves 0 and approaches b', () => {
    const near = (t: number) => frequencies(slabCavityModes({ ...box, t, epsR: 4 }, 14));
    const [atZero, nearZero] = [near(0), near(1e-6)];
    expect(nearZero.length).toBe(atZero.length);
    nearZero.forEach((f, i) => expect(relative(f, atZero[i])).toBeLessThan(1e-5));
    const [atTop, nearTop] = [near(box.b), near(box.b - 1e-6)];
    expect(nearTop.length).toBe(atTop.length);
    nearTop.forEach((f, i) => expect(relative(f, atTop[i])).toBeLessThan(1e-5));
  });

  it('lowers every frequency monotonically as the slab thickens', () => {
    const lowest = (t: number) => slabCavityModes({ ...box, t, epsR: 4 }, 12)[0].fGHz;
    let previous = Infinity;
    for (let t = 0; t <= box.b; t += box.b / 10) {
      const f = lowest(t);
      expect(f).toBeLessThan(previous);
      previous = f;
    }
  });

  it('electric fill equals -2 (eps_r / f) df/deps_r, the perturbation result, for LSE and LSM modes', () => {
    const cavity: SlabCavity = { ...box, t: 2.54, epsR: 4 };
    const step = 1e-5;
    const modes = slabCavityModes(cavity, 16);
    const below = slabCavityModes({ ...cavity, epsR: cavity.epsR - step }, 16.5);
    const above = slabCavityModes({ ...cavity, epsR: cavity.epsR + step }, 16.5);
    const key = (mode: { family: string; m: number; n: number; p: number }) => `${mode.family}${mode.m}${mode.n}${mode.p}`;
    const families = new Set<string>();
    for (const mode of modes) {
      const fBelow = below.find((other) => key(other) === key(mode))!.fGHz;
      const fAbove = above.find((other) => key(other) === key(mode))!.fGHz;
      const fromDerivative = (-2 * cavity.epsR * (fAbove - fBelow)) / (2 * step) / mode.fGHz;
      expect(Math.abs(mode.electricFill - fromDerivative)).toBeLessThan(1e-6);
      families.add(mode.family);
    }
    expect([...families].sort()).toEqual(['LSE', 'LSM']);
  });
});

describe('circular cavity (Pozar sec. 6.4, Balanis ch. 9)', () => {
  it('finds the Bessel zeros p01 = 2.404825557695773 and p\'11 = 1.841183781340659 (Abramowitz and Stegun table 9.5)', () => {
    expect(BESSEL_J0_FIRST_ZERO).toBeCloseTo(2.404825557695773, 12);
    expect(BESSEL_J1_PRIME_FIRST_ZERO).toBeCloseTo(1.841183781340659, 12);
    // J0(1) = 0.7651976865579666, J1(1) = 0.4400505857449335 (A&S table 9.1).
    expect(besselJ(0, 1)).toBeCloseTo(0.7651976865579666, 13);
    expect(besselJ(1, 1)).toBeCloseTo(0.4400505857449335, 13);
  });

  it('gives TM010 independent of length and TE111 below TM010 for a long cylinder', () => {
    const [radius, epsR] = [10, 1];
    expect(circularTM010GHz(radius, epsR)).toBeCloseTo((2.404825557695773 * 299.792458) / (2 * Math.PI * radius), 9);
    expect(circularTE111GHz(radius, 40, epsR)).toBeLessThan(circularTM010GHz(radius, epsR));
    expect(circularTE111GHz(radius, 10, epsR)).toBeGreaterThan(circularTM010GHz(radius, epsR));
  });

  it('TM010 conductor Q matches w W / P from numerically integrated Bessel fields', () => {
    const [radius, length, epsR, rs] = [12, 20, 2.1, 0.02];
    const k = BESSEL_J0_FIRST_ZERO / radius;
    const eta = FREE_SPACE_IMPEDANCE_OHM / Math.sqrt(epsR);
    const radialIntegral = (f: (r: number) => number) => {
      const steps = 4000;
      let sum = 0;
      for (let i = 0; i < steps; i++) {
        const r = ((i + 0.5) * radius) / steps;
        sum += f(r) * r * (radius / steps);
      }
      return sum;
    };
    // E0 = 1: W = eps * storedOverEps and w eps = k / eta, so Q = (k / eta) storedOverEps / P.
    const storedOverEps = 0.5 * length * 2 * Math.PI * radialIntegral((r) => besselJ(0, k * r) ** 2);
    const hWall = besselJ(1, BESSEL_J0_FIRST_ZERO) / eta;
    const capLoss = 2 * (rs / 2) * 2 * Math.PI * radialIntegral((r) => (besselJ(1, k * r) / eta) ** 2);
    const sideLoss = (rs / 2) * hWall ** 2 * 2 * Math.PI * radius * length;
    const q = ((k / eta) * storedOverEps) / (capLoss + sideLoss);
    expect(relative(circularTM010ConductorQ(radius, length, epsR, rs), q)).toBeLessThan(1e-5);
  });
});
