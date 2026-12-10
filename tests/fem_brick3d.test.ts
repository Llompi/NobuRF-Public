import { describe, expect, it } from 'vitest';
import { assemble, edgeAt, layoutOf, pecWalls, uniformTensor, BOX_FACES, type BrickModel } from '../src/fem/brick3d';
import { solveEigenmodes, C0_MM_PER_S } from '../src/fem/eigenmode';
import { cvec, multiply, norm } from '../src/fem/sparse';
import { applyPml } from '../src/fem/brick_pml';
import { modeEnergy } from '../src/fem/losses';
import { uniformLines, type MeshLines } from '../src/shared/mesh_lines';

function box(a: number, b: number, d: number, h: number): MeshLines {
  return { x: uniformLines(Math.round(a / h) + 1, 0, a / Math.round(a / h)), y: uniformLines(Math.round(b / h) + 1, 0, b / Math.round(b / h)), z: uniformLines(Math.round(d / h) + 1, 0, d / Math.round(d / h)) };
}

function cavity(mesh: MeshLines, epsRe = 1, epsIm = 0): BrickModel {
  const l = layoutOf(mesh);
  return { mesh, eps: uniformTensor(l.cells, epsRe, epsIm), nu: uniformTensor(l.cells, 1), pec: pecWalls(l, new Uint8Array(l.edges), BOX_FACES) };
}

/** Exact resonances (GHz) of an a x b x d mm PEC box filled with eps_r, sorted, with multiplicity. */
function rectangularModes(a: number, b: number, d: number, epsR = 1, upTo = 40): number[] {
  const out: number[] = [];
  for (let m = 0; m < 6; m++) for (let n = 0; n < 6; n++) for (let p = 0; p < 6; p++) {
    const zeros = [m, n, p].filter((v) => v === 0).length;
    if (zeros >= 2) continue;
    const f = (C0_MM_PER_S / (2 * Math.sqrt(epsR))) * Math.hypot(m / a, n / b, p / d) / 1e9;
    if (f > upTo) continue;
    // One TE and one TM per (m, n, p) with all three nonzero; one mode when one index is zero.
    out.push(f);
    if (zeros === 0) out.push(f);
  }
  return out.sort((u, v) => u - v);
}

describe('brick edge elements', () => {
  it('keep every discrete gradient in the null space of the curl-curl matrix, on a graded mesh', () => {
    const mesh: MeshLines = { x: Float64Array.from([0, 1, 2.5, 3, 4.2]), y: Float64Array.from([0, 0.7, 2, 2.4]), z: Float64Array.from([0, 1.1, 1.5, 3]) };
    const l = layoutOf(mesh);
    const model: BrickModel = { mesh, eps: uniformTensor(l.cells, 2.2, -0.1), nu: uniformTensor(l.cells, 1, 0.05), pec: new Uint8Array(l.edges) };
    const asm = assemble(model);
    const phi = (i: number, j: number, k: number) => Math.sin(1.7 * i + 0.3) + Math.cos(2.1 * j - 0.4 * k) + 0.3 * k * i;
    const g = cvec(asm.k.n);
    for (let d = 0; d < asm.k.n; d++) {
      const { axis, i, j, k } = edgeAt(l, asm.edgeOfDof[d]);
      const [di, dj, dk] = [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0];
      const len = axis === 0 ? mesh.x[i + 1] - mesh.x[i] : axis === 1 ? mesh.y[j + 1] - mesh.y[j] : mesh.z[k + 1] - mesh.z[k];
      g.re[d] = (phi(i + di, j + dj, k + dk) - phi(i, j, k)) / len;
    }
    const kg = multiply(asm.k, g);
    const mg = multiply(asm.m, g);
    expect(norm(kg) / norm(mg)).toBeLessThan(1e-12);
  });

  it('are symmetric (not Hermitian) for complex materials', () => {
    const mesh = box(3, 2, 2, 1);
    const l = layoutOf(mesh);
    const asm = assemble({ mesh, eps: uniformTensor(l.cells, 4, -0.2), nu: uniformTensor(l.cells, 0.9, 0.1), pec: new Uint8Array(l.edges) });
    for (const a of [asm.k, asm.m]) {
      const at = new Map<string, [number, number]>();
      for (let j = 0; j < a.n; j++) for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) at.set(`${a.row[p]},${j}`, [a.re[p], a.im[p]]);
      for (const [key, v] of at) {
        const [r, c] = key.split(',');
        const w = at.get(`${c},${r}`)!;
        expect(w[0]).toBeCloseTo(v[0], 14);
        expect(w[1]).toBeCloseTo(v[1], 14);
      }
    }
  });
});

describe('eigenmodes of a rectangular PEC cavity', () => {
  const [a, b, d] = [22.86, 10.16, 30];

  it('finds the exact modes with their multiplicity, converging at second order', () => {
    const exact = rectangularModes(a, b, d).slice(0, 6);
    const errors: number[] = [];
    for (const h of [2, 1]) {
      const result = solveEigenmodes(cavity(box(a, b, d, h)), { count: 6, nearGHz: exact[0] });
      const found = result.modes.map((m) => m.fGHz).sort((u, v) => u - v);
      expect(found.length).toBe(6);
      for (let n = 0; n < 6; n++) {
        expect(Math.abs(found[n] - exact[n]) / exact[n]).toBeLessThan(h === 2 ? 0.02 : 0.005);
        // Consistent mass reads high on a uniform mesh.
        expect(found[n]).toBeGreaterThan(exact[n]);
      }
      errors.push((found[0] - exact[0]) / exact[0]);
      for (const m of result.modes) expect(m.q).toBe(Infinity);
    }
    expect(errors[0] / errors[1]).toBeGreaterThan(3.5);
    expect(errors[0] / errors[1]).toBeLessThan(4.5);
  });

  it('gives Q = 1 / tan delta for a box filled with a lossy dielectric', () => {
    const tanDelta = 0.002;
    const epsR = 2.2;
    const result = solveEigenmodes(cavity(box(a, b, d, 2), epsR, -epsR * tanDelta), { count: 2, nearGHz: 5 });
    for (const m of result.modes) {
      // Q = Re f / 2 Im f equals 1 / tan delta to O(tan delta^2).
      expect(Math.abs(m.q * tanDelta - 1)).toBeLessThan(1e-5);
      expect(m.fImGHz).toBeGreaterThan(0);
    }
  });
});

describe('eigenmodes with a PML', () => {
  it('give the exact complex resonance of a dielectric slab in free space (Fabry-Perot leaky modes)', () => {
    // TEM between PEC plates normal to x, natural (PMC) walls normal to y: a plane wave along z.
    // A slab of index n and thickness t resonates at k0 = pi m / (n t) with Q = pi m / (2 ln((n + 1) / (n - 1))).
    const [epsR, t, air, pmlMm, h] = [10, 10, 10, 10, 0.5];
    const nz = Math.round((2 * (air + pmlMm) + t) / h);
    const mesh: MeshLines = { x: uniformLines(3, 0, 1), y: uniformLines(3, 0, 1), z: uniformLines(nz + 1, 0, h) };
    const l = layoutOf(mesh);
    const eps = uniformTensor(l.cells, 1);
    const slab0 = air + pmlMm;
    for (let k = 0; k < nz; k++) {
      const zc = (k + 0.5) * h;
      if (zc > slab0 && zc < slab0 + t) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) for (let ax = 0; ax < 3; ax++) eps.re[ax][i + 2 * (j + 2 * k)] = epsR;
    }
    const model: BrickModel = { mesh, eps, nu: uniformTensor(l.cells, 1), pec: pecWalls(l, new Uint8Array(l.edges), ['x_min', 'x_max']) };
    applyPml(model, { cells: { z_min: pmlMm / h, z_max: pmlMm / h }, lowestGHz: 4 });
    const n = Math.sqrt(epsR);
    const exactGHz = C0_MM_PER_S / (2 * n * t) / 1e9;
    const exactQ = Math.PI / (2 * Math.log((n + 1) / (n - 1)));
    const result = solveEigenmodes(model, { count: 4, nearGHz: exactGHz });
    const physical = result.modes.filter((m) => modeEnergy(model, m.field).pmlFraction < 0.5);
    const best = physical.reduce((p, q) => (Math.abs(q.fGHz - exactGHz) < Math.abs(p.fGHz - exactGHz) ? q : p));
    expect(Math.abs(best.fGHz - exactGHz) / exactGHz).toBeLessThan(0.01);
    expect(Math.abs(best.q - exactQ) / exactQ).toBeLessThan(0.03);
  });
});
