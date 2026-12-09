import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultFactorize } from '../src/fem/driven';
import { solveProjectFem, sweepFemModel } from '../src/fem/project_driven';
import { parseProject } from '../src/project/schema';

const PATCH = parseProject(JSON.parse(readFileSync(new URL('../examples/patch-5g8-graded.json', import.meta.url), 'utf8')));
// A coarse order-1 start: pass 0 is about 23k unknowns.
const SIZING = { edgesPerWavelength: 3, pmlClearanceWavelengths: 1 / 8, pmlThicknessWavelengths: 1 / 6, pmlLayers: 2 };

describe('final sweep reuse (FINAL_SWEEP_REUSE)', () => {
  it('matches a sweep with the strict reuse settings to the E-SWEEP |dS| limit, with no more factorizations', async () => {
    const result = await solveProjectFem(PATCH, { order: 1, sizing: SIZING, adaptive: { maxUnknowns: 40_000, maxPasses: 1 } });
    const strict = await sweepFemModel(result.model, result.excite, result.sweep.grid[0], result.sweep.grid[result.sweep.grid.length - 1], result.sweep.grid.length, {
      factorize: defaultFactorize, sweepReuse: { tolerance: 1e-10, maxIterations: 40, recycledSolutions: 0 }, log: () => {},
    });
    expect(result.sweep.reuse.factorizations).toBeLessThanOrEqual(strict.reuse.factorizations);
    let largest = 0;
    result.sweep.gridValues.forEach((row, g) => row.forEach((v, m) => { largest = Math.max(largest, Math.hypot(v[0] - strict.gridValues[g][m][0], v[1] - strict.gridValues[g][m][1])); }));
    expect(largest).toBeLessThanOrEqual(2e-3);
  }, 600_000);
});
