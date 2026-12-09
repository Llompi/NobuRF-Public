import { describe, expect, it } from 'vitest';
import { C0 } from '../src/engine/config';
import { uniformLines } from '../src/shared/mesh_lines';
import { buildFdtdCavity, ringDownCavity } from '../src/verify/cavity_ringdown';

const C0_MM_PER_S = C0 * 1e3;
const [a, b, d] = [22.86, 10.16, 30];
const cells = [11, 5, 15];
const mesh = { x: uniformLines(cells[0] + 1, 0, a / cells[0]), y: uniformLines(cells[1] + 1, 0, b / cells[1]), z: uniformLines(cells[2] + 1, 0, d / cells[2]) };

/** Resonance of mode (m, n, p) on the Yee lattice of `mesh`, from the lattice dispersion relation with time step dt. */
function yeeGHz(indices: number[], dtSec: number): number {
  const widths = [a / cells[0], b / cells[1], d / cells[2]];
  const spatial = indices.reduce((s, index, axis) => s + (2 / widths[axis]) ** 2 * Math.sin((index * Math.PI) / (2 * cells[axis])) ** 2, 0);
  return ((2 / dtSec) * Math.asin(((C0_MM_PER_S * dtSec) / 2) * Math.sqrt(spatial))) / (2 * Math.PI) / 1e9;
}

describe('FDTD cavity ring-down', () => {
  it('rings at the Yee lattice resonances of the empty box, not the continuum ones', () => {
    const ring = ringDownCavity({ mesh, relativePermittivity: () => 1 }, { durationSec: 20e-9, passHz: 18e9, stopHz: 21e9 });
    const strongest = Math.max(...ring.pencil.modes.map((m) => m.rmsAmplitude));
    const seen = ring.pencil.modes.filter((m) => m.rmsAmplitude > 1e-3 * strongest);
    for (const indices of [[1, 0, 1], [1, 0, 2], [2, 0, 1], [0, 1, 1], [1, 1, 0], [1, 1, 1]]) {
      const lattice = yeeGHz(indices, ring.dtSec);
      const continuum = (C0_MM_PER_S / 2) * Math.hypot(indices[0] / a, indices[1] / b, indices[2] / d) / 1e9;
      const found = seen.reduce((best, m) => (Math.abs(m.frequencyHz / 1e9 - lattice) < Math.abs(best.frequencyHz / 1e9 - lattice) ? m : best));
      // float32 fields bound the agreement to well under 1 ppm; the lattice sits 1000 to 10000 ppm below the continuum here.
      expect(Math.abs(found.frequencyHz / 1e9 / lattice - 1)).toBeLessThan(1e-6);
      expect(lattice).toBeLessThan(continuum * (1 - 1e-3));
      // Closed, lossless and passive: no measurable decay.
      expect(found.q).toBeGreaterThan(1e7);
    }
  });

  it('gives each edge the area-weighted mean permittivity of its cells', () => {
    const boardTop = b / cells[1];
    const model = buildFdtdCavity({ mesh, relativePermittivity: (_x, y) => (y < boardTop ? 3 : 1) });
    const { nx, ny, courant } = model.grid;
    const N = nx * ny * model.grid.nz;
    const at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
    // Ex on the board's top face (node j = 1): half its cross-section in the board, so eps_r (3 + 1) / 2.
    expect(model.eCurl[at(3, 1, 4)]).toBeCloseTo(courant / 2, 6);
    // Ey across the board (cell j = 0) is wholly inside it; the next one up wholly in air.
    expect(model.eCurl[N + at(3, 0, 4)]).toBeCloseTo(courant / 3, 6);
    expect(model.eCurl[N + at(3, 1, 4)]).toBeCloseTo(courant, 6);
    // The walls stay PEC.
    expect(model.eCurl[at(3, 0, 4)]).toBe(0);
  });

  it('refuses node lines whose last two cells differ, which the engine cannot represent', () => {
    const uneven = { ...mesh, z: Float64Array.from([0, 10, 20, 30.5]) };
    expect(() => buildFdtdCavity({ mesh: uneven, relativePermittivity: () => 1 })).toThrow(/last two cells/);
  });
});
