import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProject } from '../src/project/schema';
import { DEFAULT_SIZING, solveProjectFem } from '../src/fem/project_driven';

/**
 * The adaptive check frequencies (adaptive_checks.ts, audit F1) on the real
 * driven solver: a gap-coupled half-wave resonator (Pozar 6.3) shrunk to run
 * in seconds (PEC box, thin air margins, a coarse start). delta S is set
 * loose (0.2) so the band center settles within a few passes and the sweep
 * then checks where S changes fastest, which is the path a default run
 * takes once its center settles.
 */
function smallResonator() {
  const json = JSON.parse(readFileSync('examples/textbook/pozar-6.3-halfwave-resonator.json', 'utf8'));
  for (const side of Object.keys(json.boundaries)) json.boundaries[side] = { type: 'pec' };
  json.mesh.air_margin_cells = { xy: 2, below: 1, above: 4 };
  json.mesh.graded.edge_cell = '0.6000 mm';
  // Center 5.2 GHz, off the resonance near 4.4 GHz.
  json.analysis.f_min_ghz = 4.2;
  json.analysis.f_max_ghz = 6.2;
  json.analysis.n_freq = 41;
  return parseProject(json);
}

describe('check frequencies on the driven FEM of a project (audit F1)', () => {
  it('adds the steepest frequencies of the sweep once the center settles, and reports converged only if S holds there too', async () => {
    const deltaS = 0.2;
    const result = await solveProjectFem(smallResonator(), {
      sizing: { ...DEFAULT_SIZING, edgesPerWavelength: 6 },
      adaptive: { deltaS, maxUnknowns: 60_000, maxPasses: 6 },
    });
    const center = 5.2e9;
    expect(result.checks[0].fHz).toBeCloseTo(center, -3);
    // The center settled, so the band was checked: more frequencies joined, all in the band.
    expect(result.checks.length).toBeGreaterThan(1);
    for (const c of result.checks) {
      expect(c.fHz).toBeGreaterThanOrEqual(4.2e9);
      expect(c.fHz).toBeLessThanOrEqual(6.2e9);
      expect(c.deltaS).not.toBeNull();
    }
    expect(result.converged).toBe(result.checks.every((c) => c.deltaS! < deltaS));
    expect(result.notes.some((n) => n.startsWith('not converged'))).toBe(!result.converged);
  }, 300_000);
});
