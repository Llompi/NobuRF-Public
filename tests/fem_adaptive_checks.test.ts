import { describe, expect, it } from 'vitest';
import { adaptAtChecks, maxChange, sensitiveFrequencies, type AdaptiveProblem, type SMatrix } from '../src/fem/adaptive_checks';
import { adaptiveSweep } from '../src/fem/sweep';

/**
 * A stand-in for a mesh sequence: a one-port parallel RLC resonator whose
 * resonance reads low on coarse meshes and converges geometrically, as the
 * patch's does (docs/fem-driven.md): f_r(pass) = F_R (1 - SHIFT RATE^pass).
 * Far from the resonance S hardly depends on the mesh.
 */
const F_R = 5e9, SHIFT = 0.04, RATE = 0.6, Q = 20, R_OHM = 200, Z0 = 50;
const resonance = (pass: number) => F_R * (1 - SHIFT * RATE ** pass);
function s11(fHz: number, fr: number): SMatrix {
  // Z = R / (1 + j Q (f/fr - fr/f)); S = (Z - Z0) / (Z + Z0).
  const x = Q * (fHz / fr - fr / fHz);
  const d = 1 + x * x;
  const [zr, zi] = [R_OHM / d, (-R_OHM * x) / d];
  const den = (zr + Z0) ** 2 + zi ** 2;
  return [[[((zr - Z0) * (zr + Z0) + zi * zi) / den, (zi * (zr + Z0) - (zr - Z0) * zi) / den]]];
}

const BAND = { fMinHz: 4e9, fMaxHz: 8e9 };

function resonatorProblem(): AdaptiveProblem<{ pass: number }, { s: SMatrix }, { pass: number }> & { solves: number[] } {
  const solves: number[] = [];
  let next = 0;
  const solveAt = (model: { pass: number }, fHz: number) => { solves.push(fHz); return { s: s11(fHz, resonance(model.pass)) }; };
  return {
    solves,
    solvePass(pass, checks) {
      expect(pass).toBe(next);
      const model = { pass };
      return { model, solved: new Map(checks.map((f) => [f, solveAt(model, f)])), stats: { pass } };
    },
    solveAt,
    refine() { next++; },
    sweep: (model) => adaptiveSweep((f) => s11(f, resonance(model.pass))[0].map((v) => v!), { ...BAND, gridPoints: 201 }),
  };
}

describe('adaptive passes checked at several frequencies (audit F1)', () => {
  it('a check at the band center alone passes while the resonance is still moving', () => {
    // The trap the old loop fell into: S at 6 GHz settles two passes before S at the resonance.
    const center = 6e9;
    const firstSettled = (f: number) => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find((p) => maxChange(s11(f, resonance(p)), s11(f, resonance(p - 1))) < 0.02)!;
    expect(firstSettled(center)).toBeLessThan(firstSettled(F_R));
    const pass = firstSettled(center);
    expect(maxChange(s11(F_R, resonance(pass)), s11(F_R, resonance(pass - 1)))).toBeGreaterThan(2 * 0.02);
  });

  it('is converged only once S holds still at the resonance too, and its S there is then within 2 delta S of the limit', async () => {
    const problem = resonatorProblem();
    const run = await adaptAtChecks(problem, { firstCheckHz: 6e9, deltaS: 0.02, maxPasses: 20 });
    expect(run.converged).toBe(true);
    // A frequency on the resonance (within its half-power bandwidth) joined the checks.
    expect(run.checks.some((c) => Math.abs(c.fHz - F_R) < F_R / (2 * Q))).toBe(true);
    for (const c of run.checks) expect(c.deltaS!).toBeLessThan(0.02);
    const limit = s11(F_R, F_R)[0][0]!;
    const final = s11(F_R, resonance(run.model.pass))[0][0]!;
    expect(Math.hypot(final[0] - limit[0], final[1] - limit[1])).toBeLessThan(0.04);
    // The center check alone would have stopped earlier.
    const centerOnly = run.passes.findIndex((p) => p.checks[0].deltaS !== null && p.checks[0].deltaS < 0.02);
    expect(centerOnly).toBeLessThan(run.passes.length - 1);
  });

  it('reports not converged, with the frequencies still moving, when passes run out', async () => {
    const run = await adaptAtChecks(resonatorProblem(), { firstCheckHz: 6e9, deltaS: 0.02, maxPasses: 4 });
    expect(run.converged).toBe(false);
    expect(run.passes.length).toBe(4);
  });

  it('finds the steepest parts of S across the band, and none where S is flat', () => {
    const grid = Array.from({ length: 401 }, (_, k) => 4e9 + k * 1e7);
    const two = { grid, gridValues: grid.map((f) => [s11(f, 5e9)[0][0]!, s11(f, 7e9)[0][0]!]) };
    const found = sensitiveFrequencies(two);
    expect(found.some((f) => Math.abs(f - 5e9) < 0.01 * 5e9)).toBe(true);
    expect(found.some((f) => Math.abs(f - 7e9) < 0.01 * 7e9)).toBe(true);
    expect(sensitiveFrequencies({ grid, gridValues: grid.map(() => [[0.5, 0] as [number, number]]) })).toEqual([]);
  });
});
