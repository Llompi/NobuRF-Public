import { describe, expect, it } from 'vitest';
import { boxMesh, facesWhere, lines } from '../src/fem/box_mesh';
import { C0_MM_PER_S, DrivenSystem, ETA0_OHM } from '../src/fem/driven';
import { PML_TARGET_REFLECTION, stretchAt, stretchedMedium, type Box } from '../src/fem/pml';

/**
 * A WR-90 guide driven by a TE10 wave port at z = 0 and ended by a PML on
 * z, backed by a conductor. TE10 is two plane waves at an angle theta to the
 * guide axis, cos theta = beta / k, so its reflection from the layer is what
 * a plane wave at that angle of incidence sees (audit F6, Dec 4 2026).
 */
function guideIntoPml(fHz: number, order: 1 | 2, cellsPerLayer: number, layers: number, pmlMm: number) {
  const a = 22.86, b = 10.16, len = 20;
  const zs = [...lines(0, len, Math.round(len / 2.5)), ...Array.from(lines(len, len + pmlMm, layers * cellsPerLayer)).slice(1)];
  const mesh = boxMesh(lines(0, a, 8), lines(0, b, 4), zs);
  const tol = 1e-9;
  const walls = Int32Array.from([
    ...[0, 1].flatMap((axis) => [0, axis === 0 ? a : b].flatMap((v) => [...facesWhere(mesh, (...p) => Math.abs(p[axis] - v) < tol)])),
    ...facesWhere(mesh, (_x, _y, z) => Math.abs(z - (len + pmlMm)) < tol),
  ]);
  const inner: Box = { min: [-1, -1, -1], max: [a + 1, b + 1, len] };
  const outer: Box = { min: [-1, -1, -1], max: [a + 1, b + 1, len + pmlMm] };
  const tetCount = mesh.tets.length / 4;
  const k0 = (2 * Math.PI * fHz) / C0_MM_PER_S;
  const eps = new Float64Array(6 * tetCount), nu = new Float64Array(6 * tetCount);
  const s = new Float64Array(6), e = new Float64Array(6), n = new Float64Array(6);
  for (let t = 0; t < tetCount; t++) {
    const c: [number, number, number] = [0, 0, 0];
    for (let v = 0; v < 4; v++) for (let q = 0; q < 3; q++) c[q] += mesh.nodes[3 * mesh.tets[4 * t + v] + q] / 4;
    stretchAt(c, inner, outer, k0, s);
    stretchedMedium([1, 0], [1, 0], s, e, n);
    eps.set(e, 6 * t);
    nu.set(n, 6 * t);
  }
  const mode = (f: number) => {
    const k = (2 * Math.PI * f) / C0_MM_PER_S;
    const beta = Math.sqrt(k * k - (Math.PI / a) ** 2);
    return { beta, muR: 1, waveOhm: (k * ETA0_OHM) / beta };
  };
  const system = new DrivenSystem({
    mesh, order, pec: { faces: walls }, materials: () => ({ eps, nu }), surfaces: [], ports: [],
    wavePorts: [{ id: 'in', faces: facesWhere(mesh, (_x, _y, z) => Math.abs(z) < tol), mode, profile: (x: number): [number, number, number] => [0, Math.sin((Math.PI * x) / a), 0] }],
  });
  const s11 = system.solve(fHz).s[0][0]!;
  const k = (2 * Math.PI * fHz) / C0_MM_PER_S;
  return { reflection: Math.hypot(...s11), cosTheta: mode(fHz).beta / k };
}

describe('tetrahedral PML (pml.ts) at oblique incidence', () => {
  it('reflects R0^cos(theta), not R0 at every angle: near grazing it barely absorbs', () => {
    // A 30 mm layer in 20 cells, so the discretization adds little; theta 24 and 70 degrees.
    const rows = [16e9, 7e9].map((f) => ({ f, ...guideIntoPml(f, 2, 2, 10, 30) }));
    for (const r of rows) {
      const theory = PML_TARGET_REFLECTION ** r.cosTheta;
      console.log(`PML: f ${r.f / 1e9} GHz, cos theta ${r.cosTheta.toFixed(3)}: |S11| ${r.reflection.toExponential(2)}, R0^cos theta ${theory.toExponential(2)}`);
    }
    // At 70 degrees the layer reflects R0^0.35 = 8e-3, as the stretch predicts: 8000 times its normal-incidence target.
    const [steep, grazing] = rows;
    expect(grazing.reflection / PML_TARGET_REFLECTION ** grazing.cosTheta).toBeGreaterThan(0.8);
    expect(grazing.reflection / PML_TARGET_REFLECTION ** grazing.cosTheta).toBeLessThan(1.25);
    // Near normal incidence the target is below what the mesh resolves: the discretization sets the floor.
    expect(steep.reflection).toBeLessThan(1e-4);
  });

  it('with the driven solver\'s default layer (a sixth of a wavelength, 3 layers, order 2) reflects under 1 % from 0 to 45 degrees', () => {
    for (const f of [16e9, 10e9]) {
      const lambda = C0_MM_PER_S / f;
      const r = guideIntoPml(f, 2, 1, 3, lambda / 6);
      console.log(`PML default: f ${f / 1e9} GHz, cos theta ${r.cosTheta.toFixed(3)}: |S11| ${r.reflection.toExponential(2)}`);
      expect(r.cosTheta).toBeGreaterThan(Math.SQRT1_2);
      expect(r.reflection).toBeLessThan(0.01);
    }
  });
});
