/**
 * The adaptive pass loop of the driven FEM, apart from the FEM itself:
 * which frequencies each pass solves, when the mesh counts as converged, and
 * which frequencies join the checks (project_driven.ts supplies the meshes,
 * solves and refinement).
 *
 * The checks start at one frequency (the band center by default). Each pass
 * solves every check frequency on a new mesh. When S has moved less than
 * delta S since the previous mesh at every check frequency, the band is swept
 * on the new mesh, and the frequencies where S changes fastest
 * (sensitiveFrequencies) are checked too: each one not already within
 * CHECK_FREQUENCY_SPAN of a check frequency is solved on this mesh and the
 * one before. If S moved more than delta S at any of them, they join the
 * checks and refinement goes on.
 *
 * Why: a check at one frequency can pass while a resonance elsewhere in the
 * band is still moving. On the edge-fed patch, adapting at 6 GHz stopped
 * with S settled there while the resonance near 4.7 GHz read 1 to 2.5 % low
 * (docs/fem-driven.md; audit F1, Dec 4 2026).
 */
import type { SweepResult } from './sweep';

export type SMatrix = Array<Array<[number, number] | null>>;

/** Largest |S_ij| change between two S matrices, over the entries both have. */
export function maxChange(a: SMatrix, b: SMatrix): number {
  let worst = 0;
  a.forEach((row, j) => row.forEach((v, i) => { const w = b[j][i]; if (v && w) worst = Math.max(worst, Math.hypot(v[0] - w[0], v[1] - w[1])); }));
  return worst;
}

/**
 * Where in the band S is most sensitive to frequency: the local maxima of
 * max_m |dS_m/df| over the sweep grid that reach at least half the largest
 * one, steepest first, at most `count`. A mesh error that shifts a feature by
 * a fraction delta of its frequency moves S there by about f delta |dS/df|,
 * so these are the frequencies where S moves most between meshes.
 */
export function sensitiveFrequencies(sweep: Pick<SweepResult, 'grid' | 'gridValues'>, count = 3): number[] {
  const { grid, gridValues } = sweep;
  const rate = Float64Array.from({ length: grid.length - 1 }, (_, g) => {
    let worst = 0;
    gridValues[g].forEach((v, m) => { const w = gridValues[g + 1][m]; worst = Math.max(worst, Math.hypot(w[0] - v[0], w[1] - v[1])); });
    return worst / (grid[g + 1] - grid[g]);
  });
  const peak = Math.max(0, ...rate);
  if (!(peak > 0)) return [];
  const maxima: number[] = [];
  for (let g = 0; g < rate.length; g++) {
    const left = g === 0 ? -Infinity : rate[g - 1];
    const right = g === rate.length - 1 ? -Infinity : rate[g + 1];
    if (rate[g] >= left && rate[g] > right && rate[g] >= peak / 2) maxima.push(g);
  }
  return maxima.sort((p, q) => rate[q] - rate[p]).slice(0, count).map((g) => (grid[g] + grid[g + 1]) / 2);
}

/** A frequency counts as checked when a check frequency lies within this fraction of it. */
export const CHECK_FREQUENCY_SPAN = 0.01;

/** The change of S at one check frequency between the last two meshes; null where only one mesh solved it. */
export interface FrequencyCheck { fHz: number; deltaS: number | null }

/** One accepted pass. */
export interface CheckedPass<Stats> {
  pass: number;
  stats: Stats;
  /** Largest change over the check frequencies (null on the first pass). */
  deltaS: number | null;
  checks: FrequencyCheck[];
  /** S at the first check frequency. */
  s: SMatrix;
  ms: number;
}

/** The FEM side of the loop. */
export interface AdaptiveProblem<Model, Result extends { s: SMatrix }, Stats, Sweep extends SweepResult = SweepResult> {
  /**
   * Build pass `pass`'s mesh and solve it at every check frequency; null when
   * the mesh would exceed a size or memory limit (refinement stops there).
   */
  solvePass(pass: number, checks: readonly number[]): { model: Model; solved: Map<number, Result>; stats: Stats } | null;
  /** One more frequency on a mesh already built. */
  solveAt(model: Model, fHz: number): Result;
  /** Set the next pass's mesh from this one's solves. */
  refine(model: Model, solved: Map<number, Result>): void;
  sweep(model: Model, solved: Map<number, Result>): Promise<Sweep>;
}

export interface AdaptiveRun<Model, Result, Stats, Sweep extends SweepResult = SweepResult> {
  model: Model;
  solved: Map<number, Result>;
  passes: CheckedPass<Stats>[];
  /** S moved less than delta S between the last two meshes at every check frequency, the band's most sensitive included. */
  converged: boolean;
  checks: FrequencyCheck[];
  sweep: Sweep;
}

export async function adaptAtChecks<Model, Result extends { s: SMatrix }, Stats, Sweep extends SweepResult = SweepResult>(
  problem: AdaptiveProblem<Model, Result, Stats, Sweep>,
  options: { firstCheckHz: number; deltaS: number; maxPasses: number; log?: (message: string) => void },
): Promise<AdaptiveRun<Model, Result, Stats, Sweep>> {
  const log = options.log ?? (() => {});
  const ghz = (fHz: number) => `${(fHz / 1e9).toFixed(4)} GHz`;
  const checks: number[] = [options.firstCheckHz];
  const passes: CheckedPass<Stats>[] = [];
  let current: { model: Model; solved: Map<number, Result> } | null = null;
  let previous: { model: Model; solved: Map<number, Result> } | null = null;
  let lastChecks: FrequencyCheck[] = [];
  let converged = false;
  let sweep: Sweep | null = null;
  const settled = () => lastChecks.every((c) => c.deltaS !== null && c.deltaS < options.deltaS);
  for (let pass = 0; pass < options.maxPasses; pass++) {
    const t0 = performance.now();
    const done = problem.solvePass(pass, checks);
    if (!done) {
      if (pass === 0) throw new Error('FEM: the first mesh could not be solved');
      break;
    }
    previous = current;
    current = { model: done.model, solved: done.solved };
    sweep = null;
    lastChecks = checks.map((fHz) => {
      const before = previous?.solved.get(fHz);
      return { fHz, deltaS: before ? maxChange(done.solved.get(fHz)!.s, before.s) : null };
    });
    const record: CheckedPass<Stats> = { pass, stats: done.stats, deltaS: null, checks: lastChecks, s: done.solved.get(checks[0])!.s, ms: 0 };
    passes.push(record);
    if (settled()) {
      // Settled where it was checked: now check where S changes fastest across the band.
      sweep = await problem.sweep(done.model, done.solved);
      const missing = sensitiveFrequencies(sweep).filter((f) => !checks.some((c) => Math.abs(c - f) <= CHECK_FREQUENCY_SPAN * f));
      for (const fHz of missing) {
        const now = problem.solveAt(done.model, fHz);
        const before = problem.solveAt(previous!.model, fHz);
        done.solved.set(fHz, now);
        previous!.solved.set(fHz, before);
        checks.push(fHz);
        lastChecks.push({ fHz, deltaS: maxChange(now.s, before.s) });
      }
      if (missing.length > 0) log(`pass ${pass}: S changes fastest at ${missing.map(ghz).join(', ')}; delta S there ${lastChecks.slice(-missing.length).map((c) => c.deltaS!.toFixed(4)).join(', ')}`);
      if (settled()) converged = true;
    }
    record.deltaS = lastChecks.every((c) => c.deltaS === null) ? null : Math.max(...lastChecks.map((c) => c.deltaS ?? 0));
    record.ms = performance.now() - t0;
    log(`pass ${pass}: ${lastChecks.map((c) => `delta S ${c.deltaS === null ? '-' : c.deltaS.toFixed(4)} at ${ghz(c.fHz)}`).join(', ')}`);
    if (converged || pass + 1 === options.maxPasses) break;
    problem.refine(done.model, done.solved);
  }
  const final = current!;
  return { model: final.model, solved: final.solved, passes, converged, checks: lastChecks, sweep: sweep ?? await problem.sweep(final.model, final.solved) };
}
