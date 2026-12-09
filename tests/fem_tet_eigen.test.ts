import { describe, expect, it } from 'vitest';
import { boxMesh, cylinderMesh, sphereMesh } from '../src/fem/cavity_mesh';
import { isotropic } from '../src/fem/nedelec_tet';
import { assembleTetEigen, axisShare, conductorQTet } from '../src/fem/tet_eigen';
import { windowedModes } from '../scripts/fem/eigen_windows';
import { C0_MM_PER_S } from '../src/fem/eigenmode';

const MU0 = 4e-7 * Math.PI;

function lowest(mesh: ReturnType<typeof boxMesh>, order: 1 | 2, want: number, fLowGHz: number) {
  const sys = assembleTetEigen({ nodes: mesh.nodes, tets: mesh.tets, order, epsOf: () => isotropic(1), memoryLimitBytes: 1024 ** 3 });
  const r = windowedModes({ k: sys.k, m: sys.m, x: sys.x, y: sys.y, z: sys.z, deflate: sys.deflate, ordering: sys.ordering, factorize: sys.factorize, fieldOf: (x) => x }, want, fLowGHz);
  return { sys, r };
}

/** Distance of every node of a wall face from the true wall, as the largest |f(p)|. */
function wallNodeDeviation(mesh: ReturnType<typeof boxMesh>, f: (p: number[]) => number, onWall: (p: number[]) => boolean): number {
  let worst = 0;
  for (let v = 0; v < mesh.nodes.length / 3; v++) {
    const p = [mesh.nodes[3 * v], mesh.nodes[3 * v + 1], mesh.nodes[3 * v + 2]];
    if (onWall(p)) worst = Math.max(worst, Math.abs(f(p)));
  }
  return worst;
}

describe('tet eigen solver on wall-fitted cavity meshes', () => {
  it('puts the outer nodes of the cylinder and sphere meshes on the true wall', () => {
    const cyl = cylinderMesh(10, 20, 4, 8);
    expect(wallNodeDeviation(cyl, (p) => Math.hypot(p[0], p[1]) - 10, (p) => Math.hypot(p[0], p[1]) > 9.9)).toBeLessThan(1e-12);
    const sph = sphereMesh(10, 6);
    // Nodes of the cube surface (|p|_inf = 1 before the map) are the ones at radius R.
    const radii = Array.from({ length: sph.nodes.length / 3 }, (_, v) => Math.hypot(sph.nodes[3 * v], sph.nodes[3 * v + 1], sph.nodes[3 * v + 2]));
    expect(radii.filter((r) => Math.abs(r - 10) < 1e-9).length).toBe(7 ** 3 - 5 ** 3);
  });

  it('maps no sphere tetrahedron flat: positive volumes, and none with all four nodes on the wall (cavity_mesh.ts)', () => {
    for (const cells of [2, 3, 6]) {
      const { nodes, tets } = sphereMesh(10, cells);
      const P = (v: number) => [nodes[3 * v], nodes[3 * v + 1], nodes[3 * v + 2]];
      let smallest = Infinity;
      for (let t = 0; t < tets.length / 4; t++) {
        const [a, b, c, d] = [0, 1, 2, 3].map((i) => P(tets[4 * t + i]));
        const u = [0, 1, 2].map((k) => b[k] - a[k]), v = [0, 1, 2].map((k) => c[k] - a[k]), w = [0, 1, 2].map((k) => d[k] - a[k]);
        const volume = Math.abs(u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])) / 6;
        smallest = Math.min(smallest, volume / (20 / cells) ** 3);
        expect([a, b, c, d].every((p) => Math.abs(Math.hypot(p[0], p[1], p[2]) - 10) < 1e-9)).toBe(false);
      }
      expect(smallest).toBeGreaterThan(0.01);
    }
  });

  it('reproduces the PEC box resonances at order 1 and 2 with no gradient leaking into the spectrum', () => {
    const exact = [8.243877215534543, 11.95231259796799, 14.03387976592729];
    for (const order of [1, 2] as const) {
      const { r } = lowest(boxMesh([22.86, 10.16, 30], order === 1 ? [9, 6, 12] : [6, 3, 6]), order, 5, 7);
      expect(r.zeros.length).toBe(0);
      exact.forEach((f, i) => expect(Math.abs(r.modes[i].fGHz - f) / f).toBeLessThan(order === 1 ? 0.01 : 0.002));
    }
  });

  it('gives the copper box TE101 Q within 1 % at order 1', () => {
    const mesh = boxMesh([22.86, 10.16, 30], [12, 6, 12]);
    const { sys, r } = lowest(mesh, 1, 3, 7);
    const te101 = r.modes[0];
    expect(axisShare(sys, te101.field, 1)).toBeGreaterThan(0.99);
    const f = (Math.sqrt(te101.lambda[0]) * C0_MM_PER_S) / (2 * Math.PI);
    const rs = Math.sqrt((Math.PI * f * MU0) / 5.8e7);
    expect(Math.abs(conductorQTet(sys, te101.field, te101.lambda[0], rs) / 7707.135372789849 - 1)).toBeLessThan(0.01);
  });
});

/**
 * Curved walls (audit F5): TM010 of a copper cylinder (R = H = 10 mm) and
 * TM101 of a copper sphere (R = 10 mm), frequency and Q_conductor against
 * the closed forms, on two meshes per element order. The straight-sided
 * tetrahedra miss the curved wall by a sag of about h^2 / (8 R)
 * (cavity_mesh.ts), so the errors should fall at an order near 2 at either
 * element order.
 */
describe('curved cavity walls: frequency and Q_conductor converge at order 2', () => {
  const ETA0 = 376.730313668;
  const R = 10;
  const P01 = 2.404825557695773;
  // Sphere TM101: d/dr [r j1(k r)] = 0 at r = R.
  const j1 = (x: number) => Math.sin(x) / (x * x) - Math.cos(x) / x;
  const sphereKa = (() => {
    // r j1(r) = sin r / r - cos r, whose derivative is cos r / r - sin r / r^2 + sin r.
    const g = (x: number) => Math.cos(x) / x - Math.sin(x) / (x * x) + Math.sin(x);
    let [lo, hi] = [2.5, 3];
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (g(lo) * g(mid) <= 0) hi = mid; else lo = mid; }
    return (lo + hi) / 2;
  })();
  // TM modes: H = H_phi only, Q_c = w mu0 int |H|^2 dV / (Rs oint |H|^2 dS); with w mu0 = k eta0:
  // cylinder Q_c Rs = eta0 p01 / (2 (1 + R / H)); sphere Q_c Rs = k eta0 int_0^R j1(k r)^2 r^2 dr / (R^2 j1(k R)^2).
  const cylinderQRs = (ETA0 * P01) / (2 * (1 + R / R));
  const sphereQRs = (() => {
    const k = sphereKa / R;
    let integral = 0;
    const steps = 20000;
    for (let i = 0; i < steps; i++) { const r = (R * (i + 0.5)) / steps; integral += j1(k * r) ** 2 * r * r * (R / steps); }
    return (k * ETA0 * integral) / (R * R * j1(sphereKa) ** 2);
  })();

  function errors(mesh: ReturnType<typeof boxMesh>, order: 1 | 2, kExact: number, qRs: number) {
    const fExactGHz = (kExact * C0_MM_PER_S) / (2 * Math.PI) / 1e9;
    const { sys, r } = lowest(mesh, order, 4, 0.8 * fExactGHz);
    const mode = r.modes.reduce((best, m) => (Math.abs(m.fGHz - fExactGHz) < Math.abs(best.fGHz - fExactGHz) ? m : best));
    const rs = Math.sqrt((Math.PI * fExactGHz * 1e9 * MU0) / 5.8e7);
    return { h: mesh.hMm, f: mode.fGHz / fExactGHz - 1, q: conductorQTet(sys, mode.field, mode.lambda[0], rs) / (qRs / rs) - 1 };
  }
  const order = (coarse: { h: number; f: number; q: number }, fine: typeof coarse, key: 'f' | 'q') => Math.log(Math.abs(coarse[key] / fine[key])) / Math.log(coarse.h / fine.h);

  const cases = [
    { name: 'cylinder TM010', order: 1 as const, meshes: () => [cylinderMesh(R, R, 6, 6), cylinderMesh(R, R, 9, 9)], k: P01 / R, qRs: cylinderQRs, qTol: 0.01, fTol: 0.002 },
    { name: 'cylinder TM010', order: 2 as const, meshes: () => [cylinderMesh(R, R, 3, 3), cylinderMesh(R, R, 4, 4)], k: P01 / R, qRs: cylinderQRs, qTol: 0.012, fTol: 0.012 },
    { name: 'sphere TM101', order: 1 as const, meshes: () => [sphereMesh(R, 8), sphereMesh(R, 12)], k: sphereKa / R, qRs: sphereQRs, qTol: 0.01, fTol: 0.004 },
    { name: 'sphere TM101', order: 2 as const, meshes: () => [sphereMesh(R, 6), sphereMesh(R, 8)], k: sphereKa / R, qRs: sphereQRs, qTol: 0.03, fTol: 0.012 },
  ];
  for (const c of cases) {
    it(`${c.name} at order ${c.order}`, () => {
      const [coarse, fine] = c.meshes().map((mesh) => errors(mesh, c.order, c.k, c.qRs));
      expect(Math.abs(coarse.q)).toBeLessThan(c.qTol);
      expect(Math.abs(coarse.f)).toBeLessThan(c.fTol);
      expect(Math.abs(fine.q)).toBeLessThan(Math.abs(coarse.q));
      // Order 2 from the wall's sag, at either element order (order 1 elements also have their own h^2).
      expect(order(coarse, fine, 'q')).toBeGreaterThan(1.6);
      expect(order(coarse, fine, 'q')).toBeLessThan(3);
      expect(order(coarse, fine, 'f')).toBeGreaterThan(1.6);
      expect(order(coarse, fine, 'f')).toBeLessThan(3);
    }, 120_000);
  }
});
