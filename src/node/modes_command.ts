/**
 * `noburf modes`: the guided modes of a project's line, from the 2D cross
 * section cut across it (fem/project_section.ts) and the finite-element mode
 * solver (fem/line_section.ts): eps_eff, loss and Z0, and for a pair the
 * even and odd modes with Zdiff and Zcomm, in seconds instead of a 3D solve.
 *   noburf modes board.json --at 0,5 --along y [--ghz 1,5,10] [--count 2] [--refine 0|1|2] [--thickness sheet|real] [--json modes.json]
 * Every run also solves one mesh finer, at the highest frequency, and prints
 * how far the figures moved: a mesh error bar, as the 3D solve's mesh check
 * gives one.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { solveLineSection, type LineMode, type LineSection, type LineSolution } from '../fem/line_section';
import { BelowLowestFrequencyError } from '../fem/port_modes';
import { MESH_ERROR_PER_CHANGE, MODES_SCOPE, meshChanges, meshErrorBar, pairImpedances, type MeshChange } from '../fem/mode_report';
import { crossSectionOfProject, type ProjectCrossSection } from '../fem/project_section';
import { parseProject } from '../project/schema';

export { MESH_ERROR_PER_CHANGE, MODES_SCOPE, meshChanges, pairImpedances };

export const MODES_USAGE = 'usage: noburf modes <project.json> --at <x>,<y> --along x|y [--ghz <f1>,<f2>,...] [--count <N>] [--refine 0|1|2] [--thickness sheet|real] [--json <out.json>]';

interface ModesArgs {
  projectPath: string;
  at: [number, number];
  along: 'x' | 'y';
  frequenciesGHz: number[] | null;
  count: number | undefined;
  refine: number;
  thickness: 'sheet' | 'real';
  jsonPath: string | null;
}

function parseModesArgs(argv: string[]): ModesArgs {
  const [projectPath, ...rest] = argv;
  if (!projectPath || projectPath.startsWith('--')) throw new Error(MODES_USAGE);
  let at: [number, number] | null = null;
  let along: 'x' | 'y' | null = null;
  let frequenciesGHz: number[] | null = null;
  let count: number | undefined;
  let refine = 0;
  let thickness: 'sheet' | 'real' = 'sheet';
  let jsonPath: string | null = null;
  for (let n = 0; n < rest.length; n++) {
    const [flag, value] = [rest[n], rest[n + 1]];
    if (flag === '--at') {
      const numbers = (value ?? '').split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
      if (numbers.length !== 2 || !numbers.every(Number.isFinite)) throw new Error(`--at needs a point in mm as x,y; got ${value ?? 'nothing'}`);
      at = [numbers[0], numbers[1]];
    } else if (flag === '--along') {
      if (value !== 'x' && value !== 'y') throw new Error(`--along needs x or y, the direction the line runs; got ${value ?? 'nothing'}`);
      along = value;
    } else if (flag === '--ghz') {
      const numbers = (value ?? '').split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
      if (!numbers.length || !numbers.every((f) => f > 0 && Number.isFinite(f))) throw new Error(`--ghz needs frequencies above 0 in GHz, as f1,f2,...; got ${value ?? 'nothing'}`);
      frequenciesGHz = numbers;
    } else if (flag === '--count') {
      const x = Number(value);
      if (!(Number.isInteger(x) && x >= 1)) throw new Error(`--count needs a whole number of modes, 1 or more; got ${value ?? 'nothing'}`);
      count = x;
    } else if (flag === '--refine') {
      if (!['0', '1', '2'].includes(value)) throw new Error(`--refine needs 0, 1 or 2; got ${value ?? 'nothing'}`);
      refine = Number(value);
    } else if (flag === '--thickness') {
      if (value !== 'sheet' && value !== 'real') throw new Error(`--thickness needs sheet (zero-thickness copper, as the 3D solve draws it) or real (the foil's thickness); got ${value ?? 'nothing'}`);
      thickness = value;
    } else if (flag === '--json' && value) jsonPath = value;
    else throw new Error(MODES_USAGE);
    n++;
  }
  if (!at || !along) throw new Error(`${MODES_USAGE}\nname the cut with --at and --along: a board has many lines`);
  return { projectPath, at, along, frequenciesGHz, count, refine, thickness, jsonPath };
}


/** The one-line mesh error bar: the largest change of each figure over every frequency and mode, times MESH_ERROR_PER_CHANGE. */
/** The error-bar solve, one refinement finer at the highest frequency; it names itself when that frequency is below its mesh's floor (halving the cells doubles it). */
function solveFinerForErrorBar(section: LineSection, fTopGHz: number, args: Pick<ModesArgs, 'count' | 'refine'>): LineSolution {
  try {
    return solveLineSection(section, { frequenciesGHz: [fTopGHz], count: args.count, mesh: { refine: args.refine + 1 } });
  } catch (e) {
    if (!(e instanceof BelowLowestFrequencyError)) throw e;
    throw new Error(`the mesh error bar solves the highest frequency again on a mesh twice as fine, and ${fTopGHz} GHz is below its lowest, ${(e.lowestFrequencyHz / 1e9).toPrecision(3)} GHz: list a higher frequency with --ghz`);
  }
}

export function meshErrorBarLine(changes: MeshChange[], refine: number): string {
  const bar = changes.length ? meshErrorBar(changes) : { ok: false as const };
  if (!bar.ok) return `mesh error bar: none (the mesh at refine ${refine + 1} found fewer modes; ask for fewer with --count)`;
  const parts = [`eps_eff ${bar.epsEff.absolute.toFixed(4)} (${(100 * bar.epsEff.relative).toFixed(2)} %)`];
  for (const [z, label] of [[bar.zPiOhm, 'Z_PI'], [bar.zPvOhm, 'Z_PV'], [bar.zViOhm, 'Z_VI']] as const) {
    if (z) parts.push(`${label} ${z.absolute.toFixed(2)} ohm (${(100 * z.relative).toFixed(2)} %)`);
  }
  return `mesh error bar (${MODES_SCOPE}): ${parts.join(', ')} at most, twice what refine ${refine} to ${refine + 1} moves them, checked at ${bar.checkedAtGHz.join(', ')} GHz`;
}

const fixed = (x: number | null | undefined, digits: number) => (x === null || x === undefined ? '-' : x.toFixed(digits));

/** The console report: the section, the mesh, a row per frequency and mode, pair impedances, the error bar and the notes. */
export function modesSummaryLines(cut: ProjectCrossSection, args: Pick<ModesArgs, 'at' | 'along' | 'refine'>, solved: LineSolution, finer: LineSolution): string[] {
  const { section } = cut;
  const describe = section.conductors.map((c) => (c.ground ? `${c.name} (ground)` : `${c.name} (${+(c.x1 - c.x0).toFixed(4)} mm wide at z ${+c.y0.toFixed(4)} mm)`));
  const lines = [
    `section: cut through (${args.at[0]}, ${args.at[1]}) mm across a line along ${args.along}, box ${+section.widthMm.toFixed(4)} x ${+section.heightMm.toFixed(4)} mm; conductors ${describe.join(', ')}`,
    `mesh: ${solved.cells.x} x ${solved.cells.y} cells, ${solved.unknowns} unknowns (refine ${args.refine}); error-bar mesh ${finer.cells.x} x ${finer.cells.y} cells, ${finer.unknowns} unknowns (refine ${args.refine + 1})`,
  ];
  const pair = solved.modes.some((m) => m.parity !== null);
  // Conductor loss only where it is finite: a zero-thickness strip's edge current is singular (the notes say so).
  const copperLoss = solved.modes.some((m) => m.conductorLossDbPerMm !== null && !m.conductorLossSingular);
  lines.push(`   f GHz  mode${pair ? '  parity' : ''}  eps_eff  loss dB/mm${copperLoss ? '  copper dB/mm' : ''}  Z_PI ohm  Z_PV ohm  Z_VI ohm`);
  let previous: number | null = null;
  let mode = 0;
  for (const m of solved.modes) {
    mode = m.frequencyGHz === previous ? mode + 1 : 1;
    previous = m.frequencyGHz;
    lines.push(`${m.frequencyGHz.toFixed(3).padStart(8)}  ${String(mode).padStart(4)}${pair ? (m.parity ?? '-').padStart(8) : ''}  ${m.epsEff.toFixed(4).padStart(7)}  ` +
      `${m.attenuationDbPerMm.toFixed(6).padStart(10)}${copperLoss ? `  ${fixed(m.conductorLossDbPerMm ?? undefined, 6).padStart(12)}` : ''}  ${fixed(m.zPiOhm?.[0], 2).padStart(8)}  ${fixed(m.zPvOhm?.[0], 2).padStart(8)}  ${fixed(m.zViOhm?.[0], 2).padStart(8)}`);
  }
  for (const p of pairImpedances(solved.modes)) {
    lines.push(`pair at ${p.frequencyGHz} GHz: Zdiff = 2 Z_odd = ${p.zDiffPiOhm.toFixed(2)} ohm, Zcomm = Z_even / 2 = ${p.zCommPiOhm.toFixed(2)} ohm (Z_PI; Z_PV gives ${p.zDiffPvOhm.toFixed(2)} and ${p.zCommPvOhm.toFixed(2)} ohm)`);
  }
  if (pair && !pairImpedances(solved.modes).length) lines.push('pair: no frequency has both an even and an odd mode; ask for --count 2 or more');
  lines.push(meshErrorBarLine(meshChanges(solved.modes, finer.modes), args.refine));
  for (const note of cut.notes) lines.push(`note: ${note}`);
  return lines;
}

function modeJson(m: LineMode) {
  return {
    f_ghz: m.frequencyGHz, parity: m.parity, eps_eff: m.epsEff, loss_db_per_mm: m.attenuationDbPerMm,
    copper_loss_db_per_mm: m.conductorLossSingular ? null : m.conductorLossDbPerMm,
    z_pi_ohm: m.zPiOhm, z_pv_ohm: m.zPvOhm, z_vi_ohm: m.zViOhm,
    conductors: m.conductors.map((c) => ({ name: c.name, volts: c.volts, amps: c.amps })),
  };
}

export async function runModesCommand(argv: string[]): Promise<void> {
  const args = parseModesArgs(argv);
  const text = readFileSync(args.projectPath, 'utf8');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`${args.projectPath} is not valid JSON: ${(e as Error).message}`);
  }
  const project = parseProject(json);
  const cut = crossSectionOfProject(project, { at: args.at, along: args.along, thickness: args.thickness });
  const { f_min_ghz: fMin, f_max_ghz: fMax } = project.analysis;
  const frequenciesGHz = args.frequenciesGHz ?? [fMin, (fMin + fMax) / 2, fMax];
  const solved = solveLineSection(cut.section, { frequenciesGHz, count: args.count, mesh: { refine: args.refine } });
  // The finer mesh costs about four times as much, so it checks the highest frequency only, where the mesh is coarsest against the wavelength.
  const finer = solveFinerForErrorBar(cut.section, Math.max(...frequenciesGHz), args);
  for (const line of modesSummaryLines(cut, args, solved, finer)) console.log(line);
  if (!args.jsonPath) return;
  const changes = meshChanges(solved.modes, finer.modes);
  writeFileSync(args.jsonPath, JSON.stringify({
    project: project.name,
    cut: { at_mm: args.at, along: args.along, offset_mm: cut.offsetMm },
    section: cut.section,
    layer_z_mm: cut.layerZMm,
    notes: cut.notes,
    mesh: { refine: args.refine, cells: solved.cells, unknowns: solved.unknowns },
    modes: solved.modes.map(modeJson),
    pairs: pairImpedances(solved.modes).map((p) => ({
      f_ghz: p.frequencyGHz, z_diff_pi_ohm: p.zDiffPiOhm, z_comm_pi_ohm: p.zCommPiOhm, z_diff_pv_ohm: p.zDiffPvOhm, z_comm_pv_ohm: p.zCommPvOhm,
    })),
    mesh_error_bar: {
      scope: MODES_SCOPE,
      finer_mesh: { refine: args.refine + 1, cells: finer.cells, unknowns: finer.unknowns },
      // The bar is this factor times the largest change.
      error_per_change: MESH_ERROR_PER_CHANGE,
      // Finer minus this mesh, per mode in the order of `modes`.
      changes: changes.map((c) => ({ f_ghz: c.frequencyGHz, parity: c.parity, eps_eff: c.epsEff, z_pi_ohm: c.zPiOhm, z_pv_ohm: c.zPvOhm, z_vi_ohm: c.zViOhm })),
    },
  }, null, 2) + '\n');
  console.log(`wrote ${args.jsonPath}`);
}
