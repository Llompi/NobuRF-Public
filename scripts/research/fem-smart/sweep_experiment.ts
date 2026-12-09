/**
 * E-SWEEP (docs/research/fem-smart/PREREGISTRATION.md): on one adapted mesh,
 * sweep the band three ways and check each against fresh direct solves.
 *
 *   baseline  today's reuse: GMRES from zero, tolerance 1e-10, 40 iterations
 *   control   tolerance 1e-6, 80 iterations, still from zero
 *   recycled  control plus a starting guess from up to 24 earlier solutions
 *
 * Adaptation uses baseline B's options and the pre-registered sizing rule (sizingFromLadder).
 * Writes <out>/sweep_experiment.json.
 *
 *   npx tsx scripts/research/fem-smart/sweep_experiment.ts <project.json> --out <dir> [--threads 8] [--memory-gb 12] [--max-unknowns 650000]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { join } from 'node:path';
import { parseProject, type Project } from '../../../src/project/schema';
import { resolveProject } from '../../../src/project/resolve';
import type { Csc } from '../../../src/fem/sparse';
import { SupernodalLdl } from '../../../src/fem/supernodal';
import { NodeUpdatePool } from '../../../src/node/update_pool';
import { buildFemModel, defaultSizing, meshOptionsFor, solveProjectFem, sweepFemModel, type FemSizing } from '../../../src/fem/project_driven';
import type { ReuseOptions } from '../../../src/fem/krylov';
import { evaluate, interpolant, type Complex } from '../../../src/fem/sweep';

const ARMS: Array<{ name: string; reuse: ReuseOptions }> = [
  { name: 'baseline', reuse: {} },
  { name: 'control', reuse: { tolerance: 1e-6, maxIterations: 80 } },
  { name: 'recycled', reuse: { tolerance: 1e-6, maxIterations: 80, recycledSolutions: 24 } },
];

/**
 * The pre-registered sizing rule (PREREGISTRATION.md section 1): the first of 4, 3, 2.5 edges
 * per wavelength whose pass-0 mesh has at most half the unknowns cap, so one refinement fits.
 * Throws when none does: the case is out of reach and no arm runs it.
 */
const SIZING_LADDER = [4, 3, 2.5];

function sizingFromLadder(project: Project, maxUnknowns: number, log: (message: string) => void): { sizing: FemSizing; pass0Unknowns: number } {
  const resolved = resolveProject(project);
  for (const edgesPerWavelength of SIZING_LADDER) {
    const sizing = { ...defaultSizing(2), edgesPerWavelength };
    const pass0Unknowns = buildFemModel(project, meshOptionsFor(project, resolved, sizing), 2).system.unknowns;
    log(`sizing: ${edgesPerWavelength} edges per wavelength -> ${pass0Unknowns} pass-0 unknowns`);
    if (pass0Unknowns <= maxUnknowns / 2) return { sizing, pass0Unknowns };
  }
  throw new Error(`out of reach: no sizing in ${SIZING_LADDER.join(', ')} edges per wavelength gives a pass-0 mesh of at most ${maxUnknowns / 2} unknowns`);
}

function flagValue(args: string[], flag: string, fallback: number): number {
  const at = args.indexOf(flag);
  if (at < 0) return fallback;
  const value = Number(args[at + 1]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${flag} needs a positive number`);
  return value;
}

function largestDifference(a: Complex[], b: Complex[]): number {
  if (a.length !== b.length) throw new Error('largestDifference: different lengths');
  return Math.max(...a.map((x, m) => Math.hypot(x[0] - b[m][0], x[1] - b[m][1])));
}

async function main(): Promise<void> {
  const [projectPath, ...args] = process.argv.slice(2);
  const outAt = args.indexOf('--out');
  if (!projectPath || outAt < 0) throw new Error('usage: sweep_experiment.ts <project.json> --out <dir> [--threads n] [--memory-gb n] [--max-unknowns n]');
  const outDir = args[outAt + 1];
  const threads = flagValue(args, '--threads', availableParallelism());
  const memoryGb = flagValue(args, '--memory-gb', 12);
  const maxUnknowns = flagValue(args, '--max-unknowns', 650_000);
  const project = parseProject(JSON.parse(readFileSync(projectPath, 'utf8')));
  const pool = threads > 1 ? await NodeUpdatePool.start(threads) : undefined;
  const factorize = (a: Csc, perm: Int32Array) => new SupernodalLdl(a, perm, { memoryLimitBytes: memoryGb * 1024 ** 3, parallel: pool, float32Factor: true });
  const log = (message: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);
  try {
    const started = performance.now();
    const ladder = sizingFromLadder(project, maxUnknowns, log);
    const adapted = await solveProjectFem(project, { order: 2, sizing: ladder.sizing, adaptive: { maxUnknowns }, factorize, onProgress: log });
    const model = adapted.model;
    const fMin = project.analysis.f_min_ghz * 1e9, fMax = project.analysis.f_max_ghz * 1e9;
    const arms: Array<{ name: string; reuse: ReuseOptions; sweep: Awaited<ReturnType<typeof sweepFemModel>> }> = [];
    for (const arm of ARMS) {
      log(`arm ${arm.name}`);
      // The baseline arm re-sweeps too, so all three arms are timed alike (the sweep inside solveProjectFem is not counted).
      const sweep = await sweepFemModel(model, adapted.excite, fMin, fMax, project.analysis.n_freq, { factorize, sweepReuse: arm.reuse, log });
      arms.push({ name: arm.name, reuse: arm.reuse, sweep });
    }
    const checks: Array<{ fHz: number; direct: Complex[]; byArm: Record<string, number> }> = [];
    for (const fHz of [fMin + (fMax - fMin) / 3, fMin + 2 * (fMax - fMin) / 3]) {
      log(`direct check at ${(fHz / 1e9).toFixed(4)} GHz`);
      const r = model.system.solve(fHz, adapted.excite, factorize);
      const direct: Complex[] = [];
      for (let j = 0; j < model.system.portIds.length; j++) for (const i of adapted.excite) direct.push(r.s[j][i]!);
      checks.push({ fHz, direct, byArm: Object.fromEntries(arms.map((a) => [a.name, largestDifference(evaluate(interpolant(a.sweep.samples), fHz), direct)])) });
    }
    const baselineGrid = arms[0].sweep.gridValues;
    const summary = arms.map((a) => ({
      name: a.name,
      reuse: a.reuse,
      seconds: a.sweep.seconds,
      solves: a.sweep.samples.length,
      factorizations: a.sweep.reuse.factorizations,
      reused_solves: a.sweep.reuse.reusedSolves,
      gmres_iterations: a.sweep.reuse.iterations,
      sweep_converged: a.sweep.converged,
      max_grid_difference_from_baseline: Math.max(...a.sweep.gridValues.map((row, g) => largestDifference(row, baselineGrid[g]))),
      max_difference_from_direct: Math.max(...checks.map((c) => c.byArm[a.name])),
      time_ratio_to_baseline: a.sweep.seconds / arms[0].sweep.seconds,
    }));
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'sweep_experiment.json'), JSON.stringify({
      project: project.name,
      machine: { threads, cores: availableParallelism(), memory_gb: totalmem() / 1024 ** 3, node: process.version },
      sizing: { edges_per_wavelength: ladder.sizing.edgesPerWavelength, pass0_unknowns: ladder.pass0Unknowns },
      adapted: { passes: adapted.passes.map(({ pass, unknowns, deltaS, ms }) => ({ pass, unknowns, delta_s: deltaS, seconds: ms / 1000 })), mesh: adapted.mesh, sweep_seconds_inside_solve: adapted.sweep.seconds },
      arms: summary,
      checks: checks.map((c) => ({ ghz: c.fHz / 1e9, direct: c.direct, difference_by_arm: c.byArm })),
      grid_ghz: adapted.sweep.grid.map((f) => f / 1e9),
      grid_values_by_arm: Object.fromEntries(arms.map((a) => [a.name, a.sweep.gridValues])),
      seconds: (performance.now() - started) / 1000,
    }, null, 1) + '\n');
    for (const s of summary) log(`${s.name}: ${s.seconds.toFixed(0)} s, ${s.factorizations} factorizations, ratio ${s.time_ratio_to_baseline.toFixed(2)}, |dS| vs baseline ${s.max_grid_difference_from_baseline.toExponential(1)}, vs direct ${s.max_difference_from_direct.toExponential(1)}`);
  } finally {
    await pool?.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
