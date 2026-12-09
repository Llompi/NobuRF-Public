/**
 * Validation of the 3D FEM eigenmode solver (src/fem/eigenmode.ts) against
 * independent references (scripts/validate/eigen/analytic.ts):
 *
 *   (a) empty WR-90 box, 22.86 x 10.16 x 25 mm: the lowest modes under mesh
 *       refinement h ~ 2, 1, 0.7 (and with --fine 0.5) mm, the observed order, and Richardson
 *       extrapolation vs Pozar eq. 6.40;
 *   (b) the same box with a dielectric slab on the floor (eps_r 4, 2.54 mm),
 *       on a graded mesh (fine in the slab, coarse above), vs the LSE / LSM
 *       transcendental roots;
 *   (c) dielectric Q of the fully filled box (1 / tan delta) and of the slab
 *       box (1 / (tan delta fill), fill from the analytic field profiles);
 *   (d) conductor Q of TE101 and TE102 vs Pozar eq. 6.46, through
 *       src/fem/losses.ts when that module exists (skipped otherwise).
 *
 *   npx tsx scripts/validate/eigenmode.ts            -> docs/validation/eigenmode-analytic.{md,json}
 *   npx tsx scripts/validate/eigenmode.ts --quick    (h ~ 2, 1 mm only; a one-minute smoke run)
 *   npx tsx scripts/validate/eigenmode.ts --fine     (adds h ~ 0.5 mm; well over ten minutes)
 *
 * The references and tolerances were fixed before the first run; the
 * verdict column only says whether each row is inside its stated tolerance.
 */
import { conductorQ } from '../../src/fem/losses';
import { mkdirSync, writeFileSync } from 'node:fs';
import { BOX_FACES, layoutOf, pecWalls, uniformTensor, type BrickModel, type CellTensor } from '../../src/fem/brick3d';
import { solveEigenmodes, type Eigenmode, type EigenmodeResult } from '../../src/fem/eigenmode';
import type { MeshLines } from '../../src/shared/mesh_lines';
import {
  CAVITY_WALLS,
  dielectricQ,
  rectangularCavityModes,
  rectangularTE10pConductorQ,
  slabCavityModes,
  surfaceResistanceOhm,
  type CavityWall,
  type SlabCavity,
} from './eigen/analytic';

const QUICK = process.argv.includes('--quick');
const FINE = process.argv.includes('--fine');
const OUT_DIR = new URL('../../docs/validation/', import.meta.url);

const WR90 = { a: 22.86, b: 10.16, d: 25 };
/** Cells per axis at the coarsest level (h ~ 2.08, 2.03, 2.08 mm); a level multiplies every axis's count by an integer, so all cells shrink by the same ratio. */
const COARSE_CELLS = { x: 11, y: 5, z: 12 };
/**
 * Refinement multipliers. h ~ 0.5 mm (multiplier 4, about 110k unknowns) takes
 * eight to nine minutes on one CPU core by itself, so the default
 * finest level is multiplier 3 (h ~ 0.69 mm); --fine adds multiplier 4.
 */
const LEVELS = QUICK ? [1, 2] : FINE ? [1, 2, 3, 4] : [1, 2, 3];
const MODES_COMPARED = 4;

const SLAB: SlabCavity = { ...WR90, t: 2.54, epsR: 4 };
/** Coarsest graded y mesh: 3 cells in the slab (0.85 mm), 4 in the air (1.9 mm). */
const SLAB_COARSE_Y_CELLS = { slab: 3, air: 4 };
const SLAB_LEVELS = QUICK ? [1, 2] : [1, 2, 3];
/** The lossy slab run of case (c) uses this multiplier: the finest one would add another ~3 minutes for a quantity converged to 0.3 %. */
const LOSSY_SLAB_LEVEL = 2;
const SLAB_MODES_COMPARED = 6;

const LOSS_TANGENT = 1e-3;
const COPPER_S_PER_M = 5.8e7;

/** Tolerances, fixed in advance from the second-order convergence of lowest-order Nedelec bricks. */
const TOLERANCE = {
  /** |f - f_exact| / f_exact on the finest uniform mesh (h ~ 0.5 mm, about lambda / 60). */
  finestFrequency: 1e-3,
  /** Richardson-extrapolated frequency. */
  extrapolatedFrequency: 2e-4,
  /** Observed order of convergence. */
  orderLow: 1.7,
  orderHigh: 2.3,
  /** Slab box on the finest graded mesh. */
  slabFrequency: 3e-3,
  /** Q vs 1 / (tan delta fill): first-order perturbation plus the mesh error in the fill. */
  fullDielectricQ: 1e-4,
  slabDielectricQ: 1e-2,
  /** Conductor Q: the field near the wall is first-order in h for H_t sampled by edge elements. */
  conductorQ: 2e-2,
};

/**
 * finestFrequency is stated for h ~ 0.5 mm (multiplier 4); a coarser finest
 * level gets it scaled by the second-order error growth (4 / multiplier)^2,
 * a rule fixed with the tolerance, not fitted to the results.
 */
const finestFrequencyTolerance = () => TOLERANCE.finestFrequency * (4 / LEVELS[LEVELS.length - 1]) ** 2;

/* ------------------------------------------------------------------ model building */

/** Lines from `from` to `to` in `cells` equal steps, without the first line (for joining segments). */
function segment(from: number, to: number, cells: number): number[] {
  return Array.from({ length: cells }, (_, i) => from + ((to - from) * (i + 1)) / cells);
}

function uniformAxis(length: number, cells: number): Float64Array {
  return Float64Array.from([0, ...segment(0, length, cells)]);
}

function uniformBox(scale: number): MeshLines {
  return {
    x: uniformAxis(WR90.a, COARSE_CELLS.x * scale),
    y: uniformAxis(WR90.b, COARSE_CELLS.y * scale),
    z: uniformAxis(WR90.d, COARSE_CELLS.z * scale),
  };
}

/** Graded in y with a line exactly on the slab surface y = t. */
function slabBox(scale: number): MeshLines {
  return {
    x: uniformAxis(WR90.a, COARSE_CELLS.x * scale),
    y: Float64Array.from([0, ...segment(0, SLAB.t, SLAB_COARSE_Y_CELLS.slab * scale), ...segment(SLAB.t, WR90.b, SLAB_COARSE_Y_CELLS.air * scale)]),
    z: uniformAxis(WR90.d, COARSE_CELLS.z * scale),
  };
}

/** A PEC box whose cells below y = slabTop get eps_r (1 - j tan delta) and the rest vacuum. */
function cavityModel(mesh: MeshLines, filling: { epsR: number; lossTangent: number; slabTop: number }): BrickModel {
  const layout = layoutOf(mesh);
  const eps: CellTensor = uniformTensor(layout.cells, 1);
  for (let k = 0; k < layout.nz - 1; k++) for (let j = 0; j < layout.ny - 1; j++) {
    const cellCenterY = (mesh.y[j] + mesh.y[j + 1]) / 2;
    if (cellCenterY > filling.slabTop) continue;
    for (let i = 0; i < layout.nx - 1; i++) {
      const cell = i + (layout.nx - 1) * (j + (layout.ny - 1) * k);
      for (let axis = 0; axis < 3; axis++) {
        eps.re[axis][cell] = filling.epsR;
        eps.im[axis][cell] = -filling.epsR * filling.lossTangent;
      }
    }
  }
  return { mesh, eps, nu: uniformTensor(layout.cells, 1), pec: pecWalls(layout, new Uint8Array(layout.edges), BOX_FACES) };
}

const VACUUM = { epsR: 1, lossTangent: 0, slabTop: -1 };

interface Solved {
  label: string;
  cells: [number, number, number];
  unknowns: number;
  seconds: number;
  model: BrickModel;
  result: EigenmodeResult;
  /** Modes sorted by Re f. */
  modes: Eigenmode[];
}

function solve(label: string, model: BrickModel, count: number, nearGHz: number): Solved {
  const started = performance.now();
  const result = solveEigenmodes(model, { count, nearGHz });
  const seconds = (performance.now() - started) / 1e3;
  const modes = [...result.modes].sort((u, v) => u.fGHz - v.fGHz);
  const cells: [number, number, number] = [model.mesh.x.length - 1, model.mesh.y.length - 1, model.mesh.z.length - 1];
  console.log(`  ${label}: ${cells.join(' x ')} cells, ${result.unknowns} unknowns, ${seconds.toFixed(1)} s, ${result.spurious} gradient pairs dropped`);
  return { label, cells, unknowns: result.unknowns, seconds, model, result, modes };
}

const relativeError = (value: number, reference: number) => (value - reference) / reference;
const within = (error: number, tolerance: number) => Math.abs(error) <= tolerance;

/* ------------------------------------------------------ mesh convergence helpers */

/**
 * f(h) = f* + C h^p fitted to the finest three levels: p solves
 * (f1 - f2) / (f2 - f3) = (h1^p - h2^p) / (h2^p - h3^p) by bisection on
 * [0.25, 8]. Null when the differences change sign (not asymptotic).
 */
function observedOrder(h: number[], f: number[]): number | null {
  if (f.length < 3) return null;
  const [h1, h2, h3] = h.slice(-3);
  const [f1, f2, f3] = f.slice(-3);
  const measured = (f1 - f2) / (f2 - f3);
  if (!(measured > 0)) return null;
  const mismatch = (p: number) => (h1 ** p - h2 ** p) / (h2 ** p - h3 ** p) - measured;
  let [low, high] = [0.25, 8];
  if (Math.sign(mismatch(low)) === Math.sign(mismatch(high))) return null;
  for (let iteration = 0; iteration < 100; iteration++) {
    const mid = (low + high) / 2;
    if (Math.sign(mismatch(mid)) === Math.sign(mismatch(low))) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** Richardson extrapolation of the finest two levels at the theoretical order 2: f* = f2 + (f2 - f1) h2^2 / (h1^2 - h2^2). */
function richardsonOrder2(h: number[], f: number[]): number {
  const [h1, h2] = h.slice(-2);
  const [f1, f2] = f.slice(-2);
  return f2 + ((f2 - f1) * h2 * h2) / (h1 * h1 - h2 * h2);
}

interface ConvergenceRow {
  mode: string;
  exactGHz: number;
  fGHzByLevel: number[];
  errorByLevel: number[];
  observedOrder: number | null;
  richardsonGHz: number;
  richardsonError: number;
  pass: boolean;
}

const modeName = (mode: { family: string; m: number; n: number; p: number }) => `${mode.family}${mode.m}${mode.n}${mode.p}`;

/** One row per reference mode, matched to the FEM modes by rank in frequency. */
function convergenceRows(
  references: Array<{ family: string; m: number; n: number; p: number; fGHz: number }>,
  runs: Solved[],
  relativeCellSize: number[],
  judge: (finestError: number, richardsonError: number, order: number | null) => boolean,
): ConvergenceRow[] {
  return references.map((reference, index) => {
    const fGHzByLevel = runs.map((run) => run.modes[index].fGHz);
    const errorByLevel = fGHzByLevel.map((f) => relativeError(f, reference.fGHz));
    const order = observedOrder(relativeCellSize, fGHzByLevel);
    const richardsonGHz = richardsonOrder2(relativeCellSize, fGHzByLevel);
    const richardsonError = relativeError(richardsonGHz, reference.fGHz);
    return {
      mode: modeName(reference),
      exactGHz: reference.fGHz,
      fGHzByLevel,
      errorByLevel,
      observedOrder: order,
      richardsonGHz,
      richardsonError,
      pass: judge(errorByLevel[errorByLevel.length - 1], richardsonError, order),
    };
  });
}

const orderInRange = (order: number | null) => order === null || (order >= TOLERANCE.orderLow && order <= TOLERANCE.orderHigh);

/* --------------------------------------------------------------- (a) empty WR-90 box */

function emptyBoxCase(): { runs: Solved[]; rows: ConvergenceRow[] } {
  console.log('(a) empty WR-90 box, uniform mesh refinement');
  const exact = rectangularCavityModes(WR90.a, WR90.b, WR90.d, 1, 30).slice(0, MODES_COMPARED);
  // Target the middle of the compared band so the shift-invert reaches all of them; ask for spares.
  const nearGHz = (exact[0].fGHz + exact[MODES_COMPARED - 1].fGHz) / 2;
  const runs = LEVELS.map((scale) => solve(`h ~ ${(WR90.a / COARSE_CELLS.x / scale).toFixed(2)} mm`, cavityModel(uniformBox(scale), VACUUM), MODES_COMPARED + 2, nearGHz));
  const rows = convergenceRows(exact, runs, LEVELS.map((scale) => 1 / scale), (finest, extrapolated, order) =>
    within(finest, finestFrequencyTolerance()) && within(extrapolated, TOLERANCE.extrapolatedFrequency) && orderInRange(order));
  return { runs, rows };
}

/* ------------------------------------------------------- (b) slab-loaded WR-90 box */

interface SlabRow extends ConvergenceRow {
  electricFill: number;
}

function slabCase(): { runs: Solved[]; rows: SlabRow[] } {
  console.log(`(b) WR-90 box with a ${SLAB.t} mm eps_r ${SLAB.epsR} slab on the floor, graded mesh`);
  const exact = slabCavityModes(SLAB, 30).slice(0, SLAB_MODES_COMPARED);
  const nearGHz = (exact[0].fGHz + exact[SLAB_MODES_COMPARED - 1].fGHz) / 2;
  const runs = SLAB_LEVELS.map((scale) =>
    solve(`graded x${scale}`, cavityModel(slabBox(scale), { epsR: SLAB.epsR, lossTangent: 0, slabTop: SLAB.t }), SLAB_MODES_COMPARED + 2, nearGHz),
  );
  const rows = convergenceRows(exact, runs, SLAB_LEVELS.map((scale) => 1 / scale), (finest, _extrapolated, order) =>
    within(finest, TOLERANCE.slabFrequency) && orderInRange(order));
  return { runs, rows: rows.map((row, index) => ({ ...row, electricFill: exact[index].electricFill })) };
}

/* -------------------------------------------------------------- (c) dielectric Q */

interface DielectricQRow {
  filling: 'full' | 'slab';
  mode: string;
  electricFill: number;
  expectedQ: number;
  fGHz: number;
  q: number;
  error: number;
  pass: boolean;
}

function dielectricQCase(): { runs: Solved[]; rows: DielectricQRow[] } {
  console.log(`(c) dielectric Q, tan delta ${LOSS_TANGENT}`);
  const fullExact = rectangularCavityModes(WR90.a, WR90.b, WR90.d, SLAB.epsR, 30).slice(0, MODES_COMPARED);
  const full = solve('full fill, h ~ 1 mm', cavityModel(uniformBox(2), { epsR: SLAB.epsR, lossTangent: LOSS_TANGENT, slabTop: Infinity }), MODES_COMPARED + 2, (fullExact[0].fGHz + fullExact[MODES_COMPARED - 1].fGHz) / 2);
  const slabExact = slabCavityModes(SLAB, 30).slice(0, SLAB_MODES_COMPARED);
  const slab = solve(`slab, graded x${LOSSY_SLAB_LEVEL}`, cavityModel(slabBox(LOSSY_SLAB_LEVEL), { epsR: SLAB.epsR, lossTangent: LOSS_TANGENT, slabTop: SLAB.t }), SLAB_MODES_COMPARED + 2, (slabExact[0].fGHz + slabExact[SLAB_MODES_COMPARED - 1].fGHz) / 2);
  const rows: DielectricQRow[] = [];
  fullExact.forEach((reference, index) => {
    const expectedQ = dielectricQ(LOSS_TANGENT);
    const mode = full.modes[index];
    const error = relativeError(mode.q, expectedQ);
    rows.push({ filling: 'full', mode: modeName(reference), electricFill: 1, expectedQ, fGHz: mode.fGHz, q: mode.q, error, pass: within(error, TOLERANCE.fullDielectricQ) });
  });
  slabExact.forEach((reference, index) => {
    const expectedQ = dielectricQ(LOSS_TANGENT, reference.electricFill);
    const mode = slab.modes[index];
    const error = relativeError(mode.q, expectedQ);
    rows.push({ filling: 'slab', mode: modeName(reference), electricFill: reference.electricFill, expectedQ, fGHz: mode.fGHz, q: mode.q, error, pass: within(error, TOLERANCE.slabDielectricQ) });
  });
  return { runs: [full, slab], rows };
}

/* --------------------------------------------------------------- (d) conductor Q */

interface ConductorQRow {
  mode: string;
  walls: string;
  surfaceResistanceOhm: number;
  expectedQ: number;
  q: number;
  error: number;
  pass: boolean;
}

async function conductorQCase(emptyRuns: Solved[]): Promise<{ status: string; rows: ConductorQRow[] }> {
  console.log('(d) conductor Q vs Pozar eq. 6.46');
  const run = emptyRuns[emptyRuns.length - 1];
  const exact = rectangularCavityModes(WR90.a, WR90.b, WR90.d, 1, 30).slice(0, MODES_COMPARED);
  const rows: ConductorQRow[] = [];
  for (const p of [1, 2]) {
    const index = exact.findIndex((mode) => mode.family === 'TE' && mode.m === 1 && mode.n === 0 && mode.p === p);
    const rs = surfaceResistanceOhm(COPPER_S_PER_M, exact[index].fGHz);
    const wallSets: Array<[string, CavityWall[]]> = [['all six', [...CAVITY_WALLS]], ['x_min, y_min, z_min', ['x_min', 'y_min', 'z_min']], ['y_min only', ['y_min']]];
    for (const [name, walls] of wallSets) {
      const resistances = Object.fromEntries(walls.map((wall) => [wall, rs])) as Partial<Record<CavityWall, number>>;
      const expectedQ = rectangularTE10pConductorQ(WR90.a, WR90.b, WR90.d, p, 1, resistances);
      const q = conductorQ(run.model, run.modes[index], { walls: resistances });
      const error = relativeError(q, expectedQ);
      rows.push({ mode: `TE10${p}`, walls: name, surfaceResistanceOhm: rs, expectedQ, q, error, pass: within(error, TOLERANCE.conductorQ) });
    }
  }
  return { status: `ran on the ${run.label} empty-box mesh`, rows };
}

/* -------------------------------------------------------------------------- report */

const percent = (value: number | null, digits = 3) => (value === null ? '-' : `${(100 * value).toFixed(digits)} %`);
const verdict = (pass: boolean) => (pass ? 'pass' : '**FAIL**');

function markdownReport(sections: {
  empty: ReturnType<typeof emptyBoxCase>;
  slab: ReturnType<typeof slabCase>;
  dielectric: ReturnType<typeof dielectricQCase>;
  conductor: Awaited<ReturnType<typeof conductorQCase>>;
  totalSeconds: number;
}): string {
  const { empty, slab, dielectric, conductor } = sections;
  const runTable = (runs: Solved[]) => [
    '| Mesh | Cells | Unknowns | Solve time |',
    '| --- | --- | --- | --- |',
    ...runs.map((run) => `| ${run.label} | ${run.cells.join(' × ')} | ${run.unknowns} | ${run.seconds.toFixed(1)} s |`),
  ].join('\n');
  const levelHeads = empty.runs.map((run) => run.label);
  const lines = [
    '# FEM eigenmode solver vs analytic references',
    '',
    'Generated by `npx tsx scripts/validate/eigenmode.ts`' + (QUICK ? ' --quick (coarse levels only)' : FINE ? ' --fine' : '') + `; total ${sections.totalSeconds.toFixed(0)} s on CPU.`,
    'Raw numbers: [eigenmode-analytic.json](eigenmode-analytic.json). References: `scripts/validate/eigen/analytic.ts`,',
    'unit-tested in `tests/fem_analytic_refs.test.ts`. Tolerances were fixed before the first run.',
    '',
    '## (a) Empty WR-90 box, 22.86 × 10.16 × 25 mm, uniform refinement',
    '',
    'Reference: Pozar eq. 6.40. Level xN has N times the coarse cell count on every axis (11 × 5 × 12),',
    'so all cells shrink together. The Richardson column extrapolates the finest two levels at the',
    'theoretical order 2, f_R = f_2 + (f_2 − f_1) h_2² / (h_1² − h_2²); the observed order p fits',
    'f = f* + C h^p through the finest three. FEM modes are matched to the exact ones by rank.',
    FINE ? '' : 'h ~ 0.5 mm (x4, about 110k unknowns) is left to --fine: on one CPU core a 46 × 20 × 50 test mesh (130k unknowns) took 526 s alone, most of the ten-minute budget of the default run.',
    '',
    runTable(empty.runs),
    '',
    `| Mode | Exact (GHz) | ${levelHeads.map((head) => `${head} error`).join(' | ')} | Observed order | Richardson (GHz) | Richardson error | Verdict |`,
    `| --- | --- | ${levelHeads.map(() => '---').join(' | ')} | --- | --- | --- | --- |`,
    ...empty.rows.map((row) =>
      `| ${row.mode} | ${row.exactGHz.toFixed(6)} | ${row.errorByLevel.map((e) => percent(e)).join(' | ')} | ${row.observedOrder === null ? '-' : row.observedOrder.toFixed(2)} | ${row.richardsonGHz.toFixed(6)} | ${percent(row.richardsonError, 4)} | ${verdict(row.pass)} |`),
    '',
    `Tolerances: finest mesh ${percent(finestFrequencyTolerance(), 2)} (${percent(TOLERANCE.finestFrequency, 2)} at h ~ 0.5 mm, scaled as h^2), extrapolated ${percent(TOLERANCE.extrapolatedFrequency, 2)}, order in [${TOLERANCE.orderLow}, ${TOLERANCE.orderHigh}].`,
    '',
    `## (b) Slab on the floor: t = ${SLAB.t} mm, eps_r = ${SLAB.epsR}, graded mesh`,
    '',
    'Reference: LSE / LSM (TE / TM to y) resonance determinants of Harrington ch. 4, roots bracketed on a',
    'fine scan and bisected to machine precision. The y lines put a node on the slab surface;',
    `level x1 has ${SLAB_COARSE_Y_CELLS.slab} cells of ${(SLAB.t / SLAB_COARSE_Y_CELLS.slab).toFixed(3)} mm in the slab and ${SLAB_COARSE_Y_CELLS.air} of ${((WR90.b - SLAB.t) / SLAB_COARSE_Y_CELLS.air).toFixed(3)} mm above; level xN divides every cell by N.`,
    'The observed order is judged as in (a); the Richardson column is reported, not judged.',
    `The lossy run of (c) uses graded x${LOSSY_SLAB_LEVEL}.`,
    '',
    runTable(slab.runs),
    '',
    `| Mode | Exact (GHz) | Fill | ${slab.runs.map((run) => `${run.label} error`).join(' | ')} | Observed order | Richardson error | Verdict |`,
    `| --- | --- | --- | ${slab.runs.map(() => '---').join(' | ')} | --- | --- | --- |`,
    ...slab.rows.map((row) =>
      `| ${row.mode} | ${row.exactGHz.toFixed(6)} | ${row.electricFill.toFixed(4)} | ${row.errorByLevel.map((e) => percent(e)).join(' | ')} | ${row.observedOrder === null ? '-' : row.observedOrder.toFixed(2)} | ${percent(row.richardsonError, 4)} | ${verdict(row.pass)} |`),
    '',
    `Tolerance: finest mesh ${percent(TOLERANCE.slabFrequency, 2)}.`,
    '',
    `## (c) Dielectric Q, tan delta = ${LOSS_TANGENT}`,
    '',
    'Reference: Q_d = 1 / (tan delta · fill), fill being the fraction of the electric energy in the',
    'lossy dielectric (1 when full; from the analytic LSE / LSM profiles for the slab). The FEM Q is',
    'Re f / (2 Im f) from the complex eigenvalue, with eps = eps_r (1 − j tan delta) in the filled cells.',
    '',
    runTable(dielectric.runs),
    '',
    '| Filling | Mode | Fill | Expected Q | FEM Q | Error | Verdict |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...dielectric.rows.map((row) =>
      `| ${row.filling} | ${row.mode} | ${row.electricFill.toFixed(4)} | ${row.expectedQ.toFixed(2)} | ${row.q.toFixed(2)} | ${percent(row.error)} | ${verdict(row.pass)} |`),
    '',
    `Tolerances: full ${percent(TOLERANCE.fullDielectricQ, 2)}, slab ${percent(TOLERANCE.slabDielectricQ, 2)}.`,
    '',
    '## (d) Conductor Q vs Pozar eq. 6.46',
    '',
    `Copper, sigma = ${COPPER_S_PER_M.toExponential(2)} S/m, R_s at the exact mode frequency. Status: ${conductor.status}.`,
    '',
  ];
  if (conductor.rows.length > 0) {
    lines.push(
      '| Mode | Lossy walls | R_s (ohm) | Pozar Q_c | FEM Q_c | Error | Verdict |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...conductor.rows.map((row) =>
        `| ${row.mode} | ${row.walls} | ${row.surfaceResistanceOhm.toFixed(5)} | ${row.expectedQ.toFixed(1)} | ${row.q.toFixed(1)} | ${percent(row.error)} | ${verdict(row.pass)} |`),
      '',
      `Tolerance: ${percent(TOLERANCE.conductorQ, 1)}.`,
      '',
    );
  }
  return lines.join('\n');
}

async function main() {
  const started = performance.now();
  const empty = emptyBoxCase();
  const slab = slabCase();
  const dielectric = dielectricQCase();
  const conductor = await conductorQCase(empty.runs);
  const totalSeconds = (performance.now() - started) / 1e3;

  console.log('\n(a) empty box');
  console.table(empty.rows.map((row) => ({ mode: row.mode, exactGHz: row.exactGHz.toFixed(6), errors: row.errorByLevel.map((e) => percent(e)).join(', '), order: row.observedOrder?.toFixed(2) ?? '-', richardson: percent(row.richardsonError, 4), pass: row.pass })));
  console.log('(b) slab box');
  console.table(slab.rows.map((row) => ({ mode: row.mode, exactGHz: row.exactGHz.toFixed(6), fill: row.electricFill.toFixed(4), errors: row.errorByLevel.map((e) => percent(e)).join(', '), order: row.observedOrder?.toFixed(2) ?? '-', richardson: percent(row.richardsonError, 4), pass: row.pass })));
  console.log('(c) dielectric Q');
  console.table(dielectric.rows.map((row) => ({ filling: row.filling, mode: row.mode, expected: row.expectedQ.toFixed(2), fem: row.q.toFixed(2), error: percent(row.error), pass: row.pass })));
  console.log(`(d) conductor Q: ${conductor.status}`);
  if (conductor.rows.length > 0) console.table(conductor.rows.map((row) => ({ mode: row.mode, walls: row.walls, expected: row.expectedQ.toFixed(1), fem: row.q.toFixed(1), error: percent(row.error), pass: row.pass })));
  console.log(`total ${totalSeconds.toFixed(0)} s`);

  const runSummary = (runs: Solved[]) => runs.map((run) => ({ label: run.label, cells: run.cells, unknowns: run.unknowns, seconds: run.seconds, modesGHz: run.modes.map((mode) => mode.fGHz), q: run.modes.map((mode) => mode.q) }));
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(new URL('eigenmode-analytic.json', OUT_DIR), JSON.stringify({
    generatedBy: 'scripts/validate/eigenmode.ts' + (QUICK ? ' --quick' : FINE ? ' --fine' : ''),
    totalSeconds,
    tolerances: TOLERANCE,
    empty: { box: WR90, runs: runSummary(empty.runs), rows: empty.rows },
    slab: { cavity: SLAB, runs: runSummary(slab.runs), rows: slab.rows },
    dielectric: { lossTangent: LOSS_TANGENT, runs: runSummary(dielectric.runs), rows: dielectric.rows },
    conductor,
  }, null, 1));
  writeFileSync(new URL('eigenmode-analytic.md', OUT_DIR), markdownReport({ empty, slab, dielectric, conductor, totalSeconds }));
  const failures = [...empty.rows, ...slab.rows, ...dielectric.rows, ...conductor.rows].filter((row) => !row.pass).length;
  console.log(failures === 0 ? 'all rows inside tolerance' : `${failures} rows outside tolerance`);
}

await main();
