/**
 * `noburf eigen`: resonant frequencies and Q of a project by the 3D
 * finite-element eigenmode solver (src/fem/), with no port and no time run.
 *   noburf eigen <project.json> [--near <GHz>] [--modes <N>] [--refine <r>] [--mesh-check [2|3]] [--out <file.json>]
 * --near defaults to the middle of the project's band, --modes to 3.
 * --refine divides the eigenmode mesh sizes (2 halves the cells); it must give
 * whole cells of air and PML (1, 1.5, 2, 3 ...), so every refinement solves the same box.
 * --mesh-check solves again at --refine x 1.5 (and, with --mesh-check 3, at
 * --refine x 2) and gives each frequency an error band by the grid
 * convergence index of src/verify/convergence.ts: two levels assume order 1
 * with safety factor 3 (staircased copper and sheet edges converge at order 1
 * to 1.6, not the elements' formal 2); three levels measure the order.
 * JSON goes to stdout (or --out); a summary to stderr.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseProject } from '../project/schema';
import { solveProjectEigenmodes, type ProjectEigenReport, type ProjectMode } from '../fem/from_project';
import { gciThreeMesh, gciTwoMesh } from '../verify/convergence';

export const EIGEN_USAGE = 'usage: noburf eigen <project.json> [--near <GHz>] [--modes <N>] [--refine <r>] [--mesh-check [2|3]] [--out <file.json>]\n'
  + '  --near defaults to the middle of the project band (analysis.f_min_ghz to f_max_ghz), --modes to 3, --refine to 1';

/** Refinement factors of the --mesh-check solves over the first (whole cells of air and PML at each). */
const MESH_CHECK_RATIOS = [1.5, 2];

export interface EigenCommandOptions {
  nearGHz: number | null;
  count: number;
  refine: number;
  /** Mesh levels of the check, the first included: 0 (no check), 2 or 3. */
  meshCheck: 0 | 2 | 3;
  out: string | null;
}

export function parseEigenArgs(argv: string[]): { projectPath: string; options: EigenCommandOptions } {
  const [projectPath, ...rest] = argv;
  if (!projectPath || projectPath.startsWith('--')) throw new Error(EIGEN_USAGE);
  const options: EigenCommandOptions = { nearGHz: null, count: 3, refine: 1, meshCheck: 0, out: null };
  const positive = (flag: string, value: string | undefined) => {
    const x = Number(value);
    if (!(x > 0)) throw new Error(`${flag} needs a number above 0, got ${value ?? 'nothing'}`);
    return x;
  };
  for (let n = 0; n < rest.length; n++) {
    const [flag, value] = [rest[n], rest[n + 1]];
    if (flag === '--mesh-check') {
      if (value === '2' || value === '3') { options.meshCheck = Number(value) as 2 | 3; n++; } else options.meshCheck = 2;
      continue;
    }
    if (flag === '--near') options.nearGHz = positive(flag, value);
    else if (flag === '--modes') {
      options.count = positive(flag, value);
      if (!Number.isInteger(options.count)) throw new Error(`--modes needs a whole number, got ${value}`);
    } else if (flag === '--refine') options.refine = positive(flag, value);
    else if (flag === '--out') {
      if (!value || value.startsWith('--')) throw new Error(`--out needs a file name, got ${value ?? 'nothing'}`);
      options.out = value;
    } else throw new Error(EIGEN_USAGE);
    n++;
  }
  return { projectPath, options };
}

/** x rounded to `digits` significant digits, as a number for the JSON. */
const significant = (x: number, digits: number) => Number(x.toPrecision(digits));

/** A Q for the JSON: null for a lossless (infinite) one, which JSON cannot hold. */
const finite = (q: number) => (Number.isFinite(q) ? significant(q, 5) : null);

function modeJson(m: ProjectMode) {
  return {
    f_ghz: significant(m.fGHz, 8),
    q: finite(m.q),
    q_dielectric: finite(m.qDielectric),
    q_conductor: finite(m.qConductor),
    q_radiation: finite(m.qRadiation),
    pml_fraction: Number(m.pmlFraction.toFixed(3)),
    residual: Number(m.residual.toExponential(2)),
  };
}

/**
 * Error band of each mode of the first solve, from the same modes on finer
 * meshes (levels[k] solved at refine factors[k], factors increasing). Each
 * mode is paired with the nearest mode of every finer level. The band is the
 * grid convergence index on the finest level (src/verify/convergence.ts):
 * order 1 with safety factor 3 from two levels, the observed order from
 * three. `error_of_first_percent` is the first level's distance from the
 * extrapolated value, when there is one.
 */
export function meshCheckRows(levels: ProjectMode[][], factors: number[]) {
  if (levels.length < 2 || levels.length !== factors.length) throw new Error('mesh check: needs two or three solved levels, one refine factor each');
  for (let k = 1; k < levels.length; k++) if (levels[k].length === 0) throw new Error('mesh check: the refined solve found no modes to compare with');
  return levels[0].map((c) => {
    const f = levels.map((modes) => modes.reduce((best, m) => (Math.abs(m.fGHz - c.fGHz) < Math.abs(best.fGHz - c.fGHz) ? m : best), modes[0]).fGHz);
    // Finest first, with h = 1 / refine factor.
    const h = factors.map((r) => 1 / r).reverse();
    const phi = [...f].reverse();
    const band = levels.length === 2 ? gciTwoMesh(h as [number, number], phi as [number, number]) : gciThreeMesh(h as [number, number, number], phi as [number, number, number]);
    if (!band) throw new Error('mesh check: a solved frequency is not finite');
    return {
      f_ghz: f.map((v) => significant(v, 8)),
      f_extrapolated_ghz: band.extrapolated === null ? null : significant(band.extrapolated, 8),
      order: band.order,
      observed_order: band.observedOrder === null ? null : significant(band.observedOrder, 3),
      behaviour: band.behaviour,
      /** The band of the finest level's frequency (f_ghz's last), not of the first level's: that one is error_of_first_percent. */
      uncertainty_of_finest_percent: significant((100 * band.uncertainty) / band.value, 2),
      error_of_first_percent: band.extrapolated === null ? null : significant((100 * Math.abs(f[0] - band.extrapolated)) / band.extrapolated, 2),
    };
  });
}

export async function runEigenCommand(argv: string[]): Promise<void> {
  const { projectPath, options } = parseEigenArgs(argv);
  const project = parseProject(JSON.parse(readFileSync(projectPath, 'utf8')));
  const nearGHz = options.nearGHz ?? (project.analysis.f_min_ghz + project.analysis.f_max_ghz) / 2;
  const solve = (refine: number): ProjectEigenReport => solveProjectEigenmodes(project, { nearGHz, count: options.count, refine });
  const report = solve(options.refine);
  const factors = [1, ...MESH_CHECK_RATIOS.slice(0, Math.max(0, options.meshCheck - 1))].map((r) => options.refine * r);
  const checks = options.meshCheck ? factors.slice(1).map(solve) : [];
  const json = {
    project: projectPath,
    near_ghz: nearGHz,
    method: 'finite-element eigenmode, lowest-order Nedelec brick elements, shift-invert Arnoldi',
    mesh: { ...options.refine !== 1 ? { refine: options.refine } : {}, max_cell_mm: report.mesh.maxCellMm, edge_cell_mm: report.mesh.edgeCellMm, unknowns: report.unknowns },
    modes: report.modes.map(modeJson),
    ...(checks.length > 0 ? { mesh_check: { refine: factors, unknowns: [report, ...checks].map((r) => r.unknowns), modes: meshCheckRows([report, ...checks].map((r) => r.modes), factors) } } : {}),
    seconds: Number([report, ...checks].reduce((sum, r) => sum + r.seconds, 0).toFixed(2)),
    warnings: report.warnings,
  };
  const text = JSON.stringify(json, null, 2) + '\n';
  if (options.out) writeFileSync(options.out, text);
  else await new Promise((done) => process.stdout.write(text, done));
  console.error(`${report.modes.length} mode(s) near ${nearGHz} GHz, ${report.unknowns} unknowns, ${json.seconds} s`);
  for (const m of report.modes) {
    console.error(`  ${m.fGHz.toFixed(4)} GHz  Q ${Number.isFinite(m.q) ? m.q.toPrecision(4) : 'lossless'}`);
  }
  for (const w of report.warnings) console.error(`warning: ${w}`);
}
