import { describe, expect, it } from 'vitest';
import { boxMesh, facesWhere, lines } from '../src/fem/box_mesh';
import { C0_MM_PER_S, DrivenSystem, ETA0_OHM, defaultFactorize, type PortDef } from '../src/fem/driven';
import { reusingFactorize } from '../src/fem/krylov';
import { errorIndicators } from '../src/fem/fields';
import { isotropic, tetEdges, tetMatrices, triangleTangentialMass } from '../src/fem/nedelec_tet';

/**
 * A parallel-plate line between two perfect conductors (z = 0 and z = h),
 * width w, with the natural boundary (a magnetic wall) on its sides: the TEM
 * mode is exact, Z0 = eta0 h / (w sqrt(eps_r)), beta = k0 sqrt(eps_r). Sheet
 * ports across the ends drive and load it.
 */
const W = 4, H = 1, L = 20;
const tol = 1e-9;

function plateLine(n: number, eps: [number, number], loadEnd: boolean, order: 1 | 2 = 1) {
  const mesh = boxMesh(lines(0, W, 2 * n), lines(0, L, 20 * n), lines(0, H, n));
  const plates = Int32Array.from([...facesWhere(mesh, (_x, _y, z) => Math.abs(z) < tol), ...facesWhere(mesh, (_x, _y, z) => Math.abs(z - H) < tol)]);
  const tetCount = mesh.tets.length / 4;
  const epsAll = new Float64Array(6 * tetCount);
  const nuAll = new Float64Array(6 * tetCount);
  for (let t = 0; t < tetCount; t++) { epsAll.set(isotropic(eps[0], eps[1]), 6 * t); nuAll.set(isotropic(1), 6 * t); }
  const z0 = (ETA0_OHM * H) / W / Math.sqrt(eps[0]);
  const sheet = (y: number, id: string): PortDef => ({ kind: 'sheet', id, referenceOhm: z0, faces: facesWhere(mesh, (_x, yy) => Math.abs(yy - y) < tol), direction: [0, 0, 1], widthMm: W });
  const ports = loadEnd ? [sheet(0, 'in'), sheet(L, 'out')] : [sheet(0, 'in')];
  return { system: new DrivenSystem({ mesh, order, pec: { faces: plates }, materials: () => ({ eps: epsAll, nu: nuAll }), surfaces: [], ports }), z0 };
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

describe('driven FEM on a parallel-plate line (exact TEM answers)', () => {
  const fHz = 3e9;
  const epsR = 2.2;
  const beta = ((2 * Math.PI * fHz) / C0_MM_PER_S) * Math.sqrt(epsR);

  it('a line loaded by its own impedance is matched and delays by beta L, converging at second order', () => {
    const phaseError: number[] = [];
    for (const n of [1, 2]) {
      const { system } = plateLine(n, [epsR, 0], true);
      const r = system.solve(fHz, [0]);
      const s11 = Math.hypot(...r.s[0][0]!);
      const [s21r, s21i] = r.s[1][0]!;
      expect(s11).toBeLessThan(1e-3);
      expect(Math.hypot(s21r, s21i)).toBeCloseTo(1, 4);
      phaseError.push(Math.abs(wrap(Math.atan2(s21i, s21r) + beta * L)));
      // Reciprocity of the full matrix.
      const both = system.solve(fHz);
      expect(Math.hypot(both.s[0][1]![0] - both.s[1][0]![0], both.s[0][1]![1] - both.s[1][0]![1])).toBeLessThan(1e-9);
    }
    expect(phaseError[0] / phaseError[1]).toBeGreaterThan(3.5); // h^2: about 4 per halving
  });

  it('second-order elements are matched and converge in phase at fourth order', () => {
    const phaseError: number[] = [];
    for (const n of [1, 2]) {
      const { system } = plateLine(n, [epsR, 0], true, 2);
      const r = system.solve(fHz, [0]);
      expect(Math.hypot(...r.s[0][0]!)).toBeLessThan(1e-3);
      const [s21r, s21i] = r.s[1][0]!;
      expect(Math.hypot(s21r, s21i)).toBeCloseTo(1, 4);
      phaseError.push(Math.abs(wrap(Math.atan2(s21i, s21r) + beta * L)));
    }
    console.log('order 2 phase error (rad) at n = 1, 2:', phaseError);
    const first = plateLine(2, [epsR, 0], true).system.solve(fHz, [0]).s[1][0]!;
    console.log('order 1 phase error at n = 2:', Math.abs(wrap(Math.atan2(first[1], first[0]) + beta * L)));
    expect(phaseError[0] / phaseError[1]).toBeGreaterThan(12); // h^4: about 16 per halving
  });

  it('the error indicator falls as h^2 (order 1) and h^4 (order 2) in eta^2', () => {
    const total = (order: 1 | 2, n: number) => {
      const { system } = plateLine(n, [epsR, 0], true, order);
      const field = system.solve(fHz, [0]).fields.get(0)!;
      const { eps, nu } = system.setup.materials(fHz);
      return errorIndicators(system, field, { eps, nu }, (2 * Math.PI * fHz) / C0_MM_PER_S).reduce((a, b) => a + b, 0);
    };
    expect(total(1, 1) / total(1, 2)).toBeGreaterThan(3); // about 4
    expect(total(2, 1) / total(2, 2)).toBeGreaterThan(12); // about 16
    expect(total(2, 1)).toBeLessThan(total(1, 2) / 100);
  });

  it('a factorization reused at nearby frequencies (GMRES) gives the fresh answers', () => {
    const { system } = plateLine(1, [epsR, -0.01], true, 2);
    const reuse = reusingFactorize(defaultFactorize);
    for (const f of [fHz, fHz * 1.03, fHz * 0.97, fHz * 1.06]) {
      const fresh = system.solve(f).s;
      const reused = system.solve(f, undefined, reuse).s;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) expect(Math.hypot(fresh[j][i]![0] - reused[j][i]![0], fresh[j][i]![1] - reused[j][i]![1])).toBeLessThan(1e-8);
    }
    expect(reuse.stats.factorizations).toBe(1);
    expect(reuse.stats.reusedSolves).toBe(6);
  });

  it('an open line has the input reactance -j Z0 cot(beta L)', () => {
    const { system, z0 } = plateLine(2, [epsR, 0], false);
    const [gr, gi] = system.solve(fHz).s[0][0]!;
    const den = (1 - gr) ** 2 + gi * gi;
    const zRe = (z0 * (1 - gr * gr - gi * gi)) / den;
    const zIm = (z0 * 2 * gi) / den;
    expect(Math.abs(zRe)).toBeLessThan(1e-6);
    expect(zIm / (-z0 / Math.tan(beta * L))).toBeCloseTo(1, 3);
  });

  it('a lossy dielectric attenuates as exp(-Im(gamma) L) with the complex line impedance', () => {
    const tanDelta = 0.02;
    const { system, z0 } = plateLine(2, [epsR, -epsR * tanDelta], true);
    const r = system.solve(fHz, [0]);
    // Exact: line of propagation constant k0 sqrt(eps) and impedance Z0 / sqrt(1 - j tan d) between Z0 terminations.
    const k0 = (2 * Math.PI * fHz) / C0_MM_PER_S;
    const root = csqrt([1, -tanDelta]);
    const g: C = [-(k0 * Math.sqrt(epsR)) * root[1], k0 * Math.sqrt(epsR) * root[0]]; // gamma = j k = j k0 sqrt(eps)
    const zc = cdiv([z0, 0], root);
    // ABCD of the line, S21 = 2 / (A + B / Z0 + C Z0 + D)
    const ch = ccosh(cscale(g, L)), sh = csinh(cscale(g, L));
    const sum = cadd(cadd(ch, ch), cadd(cdiv(cmul(zc, sh), [z0, 0]), cdiv(cmul([z0, 0], sh), zc)));
    const s21 = cdiv([2, 0], sum);
    const [mr, mi] = r.s[1][0]!;
    expect(Math.hypot(mr, mi) / Math.hypot(...s21)).toBeCloseTo(1, 3);
  });
});

describe('Nedelec element matrices', () => {
  it('the stiffness matrix annihilates gradients and the mass matrix is positive', () => {
    const mesh = boxMesh(lines(0, 1, 1), lines(0, 2, 1), lines(0, 0.5, 1));
    const { tetEdge, tetEdgeSign, edges } = tetEdges(mesh.nodes.length / 3, mesh.tets);
    const sRe = new Float64Array(36), sIm = new Float64Array(36), tRe = new Float64Array(36), tIm = new Float64Array(36);
    const phi = (n: number) => Math.sin(mesh.nodes[3 * n] * 3) + mesh.nodes[3 * n + 1] ** 2 - mesh.nodes[3 * n + 2];
    for (let t = 0; t < mesh.tets.length / 4; t++) {
      tetMatrices(mesh.nodes, mesh.tets, t, isotropic(1), isotropic(2.5), sRe, sIm, tRe, tIm, new Float64Array(12));
      // Edge voltages of grad phi: phi(head) - phi(tail) in the global direction.
      const e = Array.from({ length: 6 }, (_, k) => {
        const edge = tetEdge[6 * t + k];
        return tetEdgeSign[6 * t + k] * (phi(edges[2 * edge + 1]) - phi(edges[2 * edge]));
      });
      for (let p = 0; p < 6; p++) {
        let acc = 0;
        for (let q = 0; q < 6; q++) acc += sRe[6 * p + q] * e[q];
        expect(Math.abs(acc)).toBeLessThan(1e-12);
      }
      let energy = 0;
      for (let p = 0; p < 6; p++) for (let q = 0; q < 6; q++) energy += e[p] * tRe[6 * p + q] * e[q];
      expect(energy).toBeGreaterThan(0);
    }
  });

  it('the tangential face matrix integrates a constant field exactly', () => {
    // E = (1, 2, 0) on the triangle (0,0,0), (2,0,0), (0,1,0): edge voltages are E . (head - tail).
    const nodes = Float64Array.of(0, 0, 0, 2, 0, 0, 0, 1, 0);
    const b = new Float64Array(9);
    const area = triangleTangentialMass(nodes, 0, 1, 2, b);
    const v = [1 * 2, 2 * 1, -2 + 2]; // edges (0,1), (0,2), (1,2)
    let energy = 0;
    for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) energy += v[p] * b[3 * p + q] * v[q];
    expect(energy).toBeCloseTo(area * 5, 12);
  });
});

type C = [number, number];
function cadd(a: C, b: C): C { return [a[0] + b[0], a[1] + b[1]]; }
function cmul(a: C, b: C): C { return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]; }
function cdiv(a: C, b: C): C { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; }
function cscale(a: C, s: number): C { return [a[0] * s, a[1] * s]; }
function csqrt(a: C): C { const r = Math.hypot(...a); return [Math.sqrt((r + a[0]) / 2), Math.sign(a[1] || 1) * Math.sqrt((r - a[0]) / 2)]; }
function ccosh(a: C): C { return [Math.cosh(a[0]) * Math.cos(a[1]), Math.sinh(a[0]) * Math.sin(a[1])]; }
function csinh(a: C): C { return [Math.sinh(a[0]) * Math.cos(a[1]), Math.cosh(a[0]) * Math.sin(a[1])]; }

describe('driven FEM with TE10 wave ports (WR-90, exact answers)', () => {
  for (const order of [1, 2] as const) it(`an empty guide is matched, unitary and reciprocal, and delays by beta L (order ${order})`, async () => {
    const { C0_MM_PER_S: c0 } = await import('../src/fem/driven');
    const a = 22.86, b = 10.16, len = 30;
    const mesh = boxMesh(lines(0, a, 8), lines(0, b, 4), lines(0, len, 12));
    const walls = Int32Array.from([0, 1].flatMap((axis) => [0, axis === 0 ? a : b].flatMap((v) => [...facesWhere(mesh, (...p) => Math.abs(p[axis] - v) < tol)])));
    const tetCount = mesh.tets.length / 4;
    const eps = new Float64Array(6 * tetCount), nu = new Float64Array(6 * tetCount);
    for (let t = 0; t < tetCount; t++) { eps.set(isotropic(1), 6 * t); nu.set(isotropic(1), 6 * t); }
    const mode = (fHz: number) => {
      const k = (2 * Math.PI * fHz) / c0;
      const beta = Math.sqrt(k * k - (Math.PI / a) ** 2);
      return { beta, muR: 1, waveOhm: (k * ETA0_OHM) / beta };
    };
    const profile = (x: number): [number, number, number] => [0, Math.sin((Math.PI * x) / a), 0];
    const system = new DrivenSystem({
      mesh, order, pec: { faces: walls }, materials: () => ({ eps, nu }), surfaces: [], ports: [],
      wavePorts: [0, len].map((z, k) => ({ id: `p${k + 1}`, faces: facesWhere(mesh, (_x, _y, zz) => Math.abs(zz - z) < tol), mode, profile })),
    });
    const r = system.solve(10e9);
    const [s11, s21, s12] = [r.s[0][0]!, r.s[1][0]!, r.s[0][1]!];
    const phase = Math.abs(wrap(Math.atan2(s21[1], s21[0]) + mode(10e9).beta * len));
    console.log(`WR-90 order ${order}: |S11| ${Math.hypot(...s11).toExponential(2)}, phase error ${(phase * 180 / Math.PI).toExponential(2)} deg, ${system.unknowns} unknowns`);
    expect(Math.hypot(...s11)).toBeLessThan(1e-2); // -40 dB on this coarse mesh: the projected port mode is not the discrete one
    expect(Math.hypot(...s11) ** 2 + Math.hypot(...s21) ** 2).toBeCloseTo(1, 3);
    expect(Math.hypot(s21[0] - s12[0], s21[1] - s12[1])).toBeLessThan(1e-9);
    expect(Math.abs(wrap(Math.atan2(s21[1], s21[0]) + mode(10e9).beta * len))).toBeLessThan((0.5 * Math.PI) / 180);
  });
});
