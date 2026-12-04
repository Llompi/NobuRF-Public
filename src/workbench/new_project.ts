/**
 * Starting points for a new project, from a few numbers an RF engineer
 * already has: a frequency, a laminate and its thickness. The patch reuses
 * the design agent's textbook template (design/patch_template.ts); the line
 * is a 50 ohm microstrip between two ports, the usual first check of a
 * laminate and a mesh; the pair is two such lines side by side, paired at
 * both ends, for differential results.
 */
import { timestepSec } from '../engine/config';
import { TIMING_ENERGY_DECAY_DB } from '../engine/differential';
import { LOW_DRIVE_STOP_DB, sourceEndStep, sourceParams } from '../engine/source';
import { PATCH_BOARD_MIN_MM, insetDepthMm, microstripWidthMm, patchDesign, patchEdgeResistanceOhm, patchEstimateMm } from '../design/patch_template';
import { applyProjectEdit } from '../project/edits';
import { rasterise } from '../project/rasterise';
import { resolveProject } from '../project/resolve';
import { BUILTIN_MATERIALS, parseProject, type Project } from '../project/schema';
import { isConductor, libraryMaterial, projectMaterial } from './material_library';

/** mm GHz: the speed of light in mm per ns. */
const C_MM_GHZ = 299.792458;

export type Template = 'patch' | 'line' | 'pair' | 'blank';

export interface NewProjectSpec {
  template: Template;
  name: string;
  frequencyGHz: number;
  /** A built-in or library dielectric. */
  substrate: string;
  thicknessMm: number;
  /** Board size; absent: sized from the design. */
  boardWMm?: number;
  boardLMm?: number;
}

/** εr of a built-in or library dielectric. */
export function substrateEpsR(name: string): number {
  const builtin = Object.hasOwn(BUILTIN_MATERIALS, name) ? BUILTIN_MATERIALS[name] : undefined;
  if (builtin?.kind === 'dielectric') return builtin.eps_r;
  const entry = libraryMaterial(name);
  if (entry && !isConductor(entry)) return entry.eps_r;
  throw new Error(`"${name}" is not a dielectric in the built-in materials or the library`);
}

/** Board size the template picks when none is given: room around the patch, or a line a few wavelengths long. */
export function defaultBoardMm(spec: Omit<NewProjectSpec, 'boardWMm' | 'boardLMm' | 'name'>): { w: number; l: number } {
  const epsR = substrateEpsR(spec.substrate);
  if (spec.template === 'patch') {
    const est = patchEstimateMm(spec.frequencyGHz, epsR, spec.thicknessMm);
    // At least the board the patch template needs for a patch and its feed (patch_template.ts, patchDesign's room
    // check), which a mmWave patch is smaller than.
    return { w: Math.max(PATCH_BOARD_MIN_MM.w, Math.ceil(1.5 * est.w)), l: Math.max(PATCH_BOARD_MIN_MM.l, Math.ceil(1.5 * est.l + 6)) };
  }
  if (spec.template === 'blank') {
    // Half a free-space wavelength square, at least 20 mm: room for a patch, a filter or a short line.
    const side = Math.max(20, Math.ceil(C_MM_GHZ / spec.frequencyGHz / 2));
    return { w: side, l: side };
  }
  const width = microstripWidthMm(50, epsR, spec.thicknessMm);
  // The pair adds a second strip and a gap of twice the width.
  const span = spec.template === 'pair' ? (1 + PAIR_GAP_WIDTHS + 1) * width : width;
  // Half a guided wavelength at the design frequency, at least 20 mm. Across: the strip plus six substrate
  // heights of ground on each side, where a microstrip's fringing field has died away.
  const guided = C_MM_GHZ / spec.frequencyGHz / Math.sqrt((epsR + 1) / 2);
  return { w: Math.max(10, Math.ceil(span + 12 * spec.thicknessMm)), l: Math.max(20, Math.ceil(guided / 2)) };
}

/** The board a project is built on: the given size where there is one, the template's own otherwise. */
function boardFor(spec: Omit<NewProjectSpec, 'name'>): { w: number; l: number } {
  return { ...defaultBoardMm(spec), ...(spec.boardWMm ? { w: spec.boardWMm } : {}), ...(spec.boardLMm ? { l: spec.boardLMm } : {}) };
}

export function newProject(spec: NewProjectSpec): Project {
  const board = boardFor(spec);
  const project = spec.template === 'patch' ? patchProject(spec, board)
    : spec.template === 'line' ? lineProject(spec, board)
    : spec.template === 'pair' ? pairProject(spec, board)
    : blankProject(spec, board);
  project.name = spec.name;
  const entry = libraryMaterial(spec.substrate);
  if (entry) project.materials[spec.substrate] = projectMaterial(entry);
  // A blank board has no port yet, so it cannot pass validation: it opens with that as the one problem to fix.
  if (spec.template === 'blank') return project;
  const parsed = parseProject(withoutUnusedVariables(project));
  try {
    resolveProject(parsed);
  } catch (error) {
    throw new Error(`The template does not fit these numbers: ${(error as Error).message}.`);
  }
  parsed.analysis.stop.max_steps = stepLimit(parsed, spec.frequencyGHz);
  return parsed;
}

/**
 * A step limit with room for the pulse and 200 periods of ring-down at the
 * design frequency; the energy stop normally ends the run well before it.
 * The time step follows the finest cell, so a fixed limit would cut short a
 * low-frequency design on a thin laminate.
 */
function stepLimit(project: Project, frequencyGHz: number): number {
  const a = project.analysis;
  const dtSec = timestepSec(rasterise(project).model.grid);
  const pulse = sourceEndStep(sourceParams({ fMinGHz: a.f_min_ghz, fMaxGHz: a.f_max_ghz, nFreq: a.n_freq, z0: 50 }), dtSec);
  const ringDown = 200 / (frequencyGHz * 1e9) / dtSec;
  return Math.max(20000, Math.ceil((pulse + ringDown) / 1000) * 1000);
}

/** Gap on each side of the feed in an inset, as in the design agent's template, and the least its bounds allow. */
const INSET_GAP_MM = 1;
/** The narrowest copper or gap New draws: 0.15 mm (6 mil), a common minimum for a standard PCB etch. */
const ETCH_MIN_MM = 0.15;
/** The least patch size New offers the tuner, unless the patch starts smaller. */
const PATCH_MIN_MM = 1;
/** How far the board may shrink the patch before the note says the board, not the formulas, sets the resonance. */
const CLAMP_TOLERANCE = 0.01;

/**
 * How New sizes a patch, in the closed forms a textbook uses, so a student can
 * check the numbers: W and L from the transmission-line model, the edge
 * resistance with mutual coupling, and the inset depth for 50 Ω.
 */
export function patchSizing(spec: Pick<NewProjectSpec, 'frequencyGHz' | 'substrate' | 'thicknessMm'>, board: { w: number; l: number }) {
  const epsR = substrateEpsR(spec.substrate);
  const est = patchEstimateMm(spec.frequencyGHz, epsR, spec.thicknessMm);
  const patchW = Math.min(est.w, board.w - 2);
  const patchL = Math.min(est.l, board.l - 6);
  const feedW = microstripWidthMm(50, epsR, spec.thicknessMm);
  const edgeOhm = patchEdgeResistanceOhm(spec.frequencyGHz, patchW, patchL);
  // The notch beside the feed shrinks with a small patch, keeping the proportion a 1 mm gap has on a patch 6 mm
  // wider than its feed: two gaps of copper beside each notch, so the radiating edge stays mostly copper. Below an
  // etchable gap, on a patch under about 1.8 mm with its feed at half the width, there is no room for an inset.
  const insetGapMm = Math.min(INSET_GAP_MM, (patchW - feedW) / 6);
  const insetMm = insetGapMm >= ETCH_MIN_MM ? insetDepthMm(edgeOhm, patchL, 50) : null;
  const clampedW = patchW < est.w * (1 - CLAMP_TOLERANCE);
  const clampedL = patchL < est.l * (1 - CLAMP_TOLERANCE);
  return { epsR, est, patchW, patchL, feedW, edgeOhm, insetGapMm, insetMm, clampedW, clampedL };
}

/** What New tells the student about a patch it built: where the numbers come from, and what to expect. */
export function patchNote(spec: Omit<NewProjectSpec, 'name'>): string {
  const s = patchSizing(spec, boardFor(spec));
  const mm = (x: number) => `${x.toFixed(2)} mm`;
  const f = `${spec.frequencyGHz} GHz`;
  const sizes = `Patch ${mm(s.patchW)} × ${mm(s.patchL)} from the transmission-line model (Balanis 14.2.1), edge resistance ${s.edgeOhm.toFixed(0)} Ω`;
  const feed = s.insetMm !== null
    ? `${sizes}, so a ${mm(s.insetMm)} inset for 50 Ω (Balanis eq. 14-20a).`
    : s.insetGapMm >= ETCH_MIN_MM
      ? `${sizes}, at or below 50 Ω already, so the feed meets the edge directly.`
      : `${sizes}. The ${mm(s.patchW)} patch leaves no room for notches of at least ${mm(ETCH_MIN_MM)}, the usual etch limit, ` +
        `beside the ${mm(s.feedW)} feed, so it meets the edge directly and is not matched.`;
  // A board too small for the patch shrinks it, which moves the resonance more than the formulas' usual error,
  // and the edge resistance and inset above are then for a patch the formulas did not size.
  if (s.clampedL || s.clampedW) {
    const edgeFed = s.insetMm === null;
    const resonance = s.clampedL && edgeFed ? `The shorter patch pushes the resonance above ${f} and the edge feed pulls it down, so solve to see where it lands. `
      : s.clampedL ? `Expect the resonance above ${f}. `
      : '';
    return `${feed} The board holds the patch below the ${mm(s.est.w)} × ${mm(s.est.l)} the formulas ask for, so these numbers are only rough. ` +
      `${resonance}Use a larger board, or solve and adjust from there.`;
  }
  if (s.insetMm !== null) {
    return `${feed} These formulas ignore the feed line and the finite ground, so treat both as starting points: ` +
      `the resonance lands a few percent off ${f} and the inset depth usually needs adjusting. Solve, then adjust patch_l and inset_d.`;
  }
  return `${feed} An edge feed also pulls the resonance below ${f}, the more so the wider it is. Solve, then adjust patch_l.`;
}

function patchProject(spec: NewProjectSpec, board: { w: number; l: number }): Project {
  if (board.w < PATCH_BOARD_MIN_MM.w || board.l < PATCH_BOARD_MIN_MM.l) {
    throw new Error(`A ${board.w} × ${board.l} mm board leaves no room for a patch and its feed. ` +
      `The patch needs at least ${PATCH_BOARD_MIN_MM.w} × ${PATCH_BOARD_MIN_MM.l} mm.`);
  }
  const sizing = patchSizing(spec, board);
  const design = patchDesign({
    goal: { target_ghz: spec.frequencyGHz, s11_max_db: -10, f_tolerance_pct: 1 },
    boardWMm: board.w,
    boardLMm: board.l,
    substrate: { material: spec.substrate, epsR: sizing.epsR, thicknessMm: spec.thicknessMm },
  });
  // The design agent keeps the feed under a third of the patch so an inset fits beside it. Textbook designs on
  // thick, low-εr laminates need more: Balanis Example 14.1 (10 GHz, εr 2.2, 1.588 mm) has a 4.9 mm feed on an
  // 11.9 mm patch, which still leaves room for a 1 mm gap each side.
  if (sizing.feedW < ETCH_MIN_MM) {
    throw new Error(`A 50 Ω feed on ${spec.thicknessMm} mm ${spec.substrate} is ${sizing.feedW.toFixed(3)} mm wide, under the ` +
      `${ETCH_MIN_MM} mm a standard etch holds. Use a thicker substrate.`);
  }
  if (sizing.feedW > sizing.patchW / 2) {
    const boardLimited = board.w - 2 < patchEstimateMm(spec.frequencyGHz, sizing.epsR, spec.thicknessMm).w;
    throw new Error(`A 50 Ω feed on ${spec.thicknessMm} mm ${spec.substrate} is ${sizing.feedW.toFixed(2)} mm wide, more than half ` +
      `the ${sizing.patchW.toFixed(1)} mm patch. Use a thinner substrate${boardLimited ? ' or a wider board' : ''}.`);
  }
  // The design agent starts the feed at most a third of the patch wide; the plain patch takes the full 50 Ω width.
  design.project.variables.feed_w = { ...design.project.variables.feed_w, value: mm(sizing.feedW), min: mm(ETCH_MIN_MM), max: 'patch_w / 2' };
  // The agent's bounds keep its search to sizes a hand-etched board can hold. A new project starts the patch at 1 mm,
  // and below that (a high-εr patch at 40 GHz) at the etch limit; the inset at the agent's 0.5 mm, and below that
  // (the same patches) at 0, a plain edge feed. Set before the edits below, which check every bound.
  const v = design.project.variables;
  v.patch_w.min = mm(sizing.patchW < PATCH_MIN_MM ? ETCH_MIN_MM : PATCH_MIN_MM);
  v.patch_l.min = mm(sizing.patchL < PATCH_MIN_MM ? ETCH_MIN_MM : PATCH_MIN_MM);
  if (sizing.insetMm !== null && sizing.insetMm < Number.parseFloat(v.inset_d.min ?? '0')) v.inset_d.min = '0 mm';
  const entry = libraryMaterial(spec.substrate);
  if (entry) design.project.materials[spec.substrate] = projectMaterial(entry);
  let project = design.project;
  if (sizing.insetMm !== null) {
    project.variables.inset_d = { ...project.variables.inset_d, value: `${Number(sizing.insetMm.toFixed(3))} mm` };
    project.variables.inset_gap = { ...project.variables.inset_gap, value: mm(sizing.insetGapMm), min: mm(ETCH_MIN_MM) };
  }
  // The design agent's optional features removed, except the inset when it fits: the textbook 50 Ω match.
  const removed = Object.entries(design.features).filter(([name]) => !(name === 'inset' && sizing.insetMm !== null));
  // The removed features' variables are dropped later as unused; until then their agent bounds (some tied to
  // feed_w, which New may widen past the agent's) must not refuse the project on a narrow board.
  for (const [, feature] of removed) {
    for (const v of feature.variables) {
      const { min: _min, max: _max, ...free } = project.variables[v];
      project.variables[v] = free;
    }
  }
  for (const [, feature] of removed) {
    for (const id of feature.shapes) project = applyProjectEdit(project, { op: 'remove_polygon', id }).project;
  }
  project = structuredClone(project);
  // An eighth of a wavelength of air past the board edge, so the absorbing boundary is clear of the radiating ground edge.
  const cell = Number.parseFloat(project.mesh.cell);
  project.mesh.air_margin_cells.xy = Math.max(4, Math.ceil(C_MM_GHZ / spec.frequencyGHz / 8 / cell));
  return project;
}

const DIELECTRIC_CELLS = 4;
const mm = (x: number) => `${Number(x.toFixed(3))} mm`;
const cellMm = (x: number) => Math.max(0.05, Math.floor(x / 0.05) * 0.05);

function lineProject(spec: NewProjectSpec, board: { w: number; l: number }): Project {
  const f = spec.frequencyGHz;
  const lineW = microstripWidthMm(50, substrateEpsR(spec.substrate), spec.thicknessMm);
  if (lineW < ETCH_MIN_MM) throw new Error(`A 50 Ω line on ${spec.thicknessMm} mm ${spec.substrate} is ${lineW.toFixed(3)} mm wide, under the ${ETCH_MIN_MM} mm a standard etch holds. Use a thicker substrate.`);
  if (board.l < 6) throw new Error('The line needs a board at least 6 mm long: the ports sit 1 mm in from each end.');
  if (board.w < 2 * lineW) throw new Error(`The board must be at least twice as wide as the ${lineW.toFixed(2)} mm line, ${Math.ceil(2 * lineW)} mm.`);
  const fMax = 2 * f;
  const cell = cellMm(C_MM_GHZ / fMax / 40);
  const rect = (x0: string, y0: string, x1: string, y1: string): Array<[string, string]> => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const pml = { type: 'pml' as const, cells: 8 };
  return {
    noburf_project: 1,
    name: spec.name,
    variables: {
      board_w: { value: mm(board.w), locked: true },
      board_l: { value: mm(board.l), locked: true },
      line_w: { value: mm(lineW), min: mm(ETCH_MIN_MM), max: 'board_w / 2' },
      port_y: { value: 'board_l / 2 - 1 mm', locked: true },
    },
    materials: {},
    stackup: [
      { type: 'copper', name: 'gnd', material: 'copper' },
      { type: 'dielectric', name: 'core', material: spec.substrate, thickness: mm(spec.thicknessMm) },
      { type: 'copper', name: 'top', material: 'copper' },
    ],
    board: { outline: rect('-board_w / 2', '-board_l / 2', 'board_w / 2', 'board_l / 2') },
    geometry: {
      gnd: [{ id: 'ground', op: 'add', polygon: rect('-board_w / 2', '-board_l / 2', 'board_w / 2', 'board_l / 2') }],
      top: [{ id: 'line', op: 'add', polygon: rect('-line_w / 2', '-port_y', 'line_w / 2', 'port_y') }],
    },
    ports: [
      { id: 'p1', x: '0 mm', y: '-port_y', between: ['gnd', 'top'], reference_impedance_ohm: 50 },
      { id: 'p2', x: '0 mm', y: 'port_y', between: ['gnd', 'top'], reference_impedance_ohm: 50 },
    ],
    boundaries: { x_min: pml, x_max: pml, y_min: pml, y_max: pml, z_min: pml, z_max: pml },
    mesh: {
      cell: mm(cell),
      air_margin_cells: { xy: 2, below: 2, above: Math.ceil(C_MM_GHZ / f / 8 / cell) },
      graded: { edge_cell: mm(Math.min(cellMm(cell / 4), spec.thicknessMm / DIELECTRIC_CELLS)), dielectric_cells: DIELECTRIC_CELLS, max_growth: 1.3 },
    },
    analysis: {
      // Down to one frequency step above DC, so the TDR's DC level needs no long extrapolation.
      f_min_ghz: Number((fMax / 200).toFixed(4)),
      f_max_ghz: fMax,
      n_freq: 201,
      loss_reference_ghz: f,
      // 60 dB: f_min gets 39 dB less drive than the band's peak, and 40 dB left its S21 phase 3 degrees off (tests/source.test.ts).
      stop: { energy_decay_db: LOW_DRIVE_STOP_DB, max_steps: 20000 }, // max_steps set from the time step in newProject
    },
    // Three frequencies, so the line view has Z0 and eps_eff from the fields at each (see line_analysis.ts).
    outputs: { zin_at_ghz: [f / 2, f, (3 * f) / 2].map((x) => Number(x.toFixed(3))) },
  };
}

/** Gap between the pair's strips, in strip widths: loosely coupled, so each line stays near 50 ohm and the pair a little under 100 ohm. */
const PAIR_GAP_WIDTHS = 2;

/**
 * Two of the template's 50 ohm lines side by side, a gap of two widths apart,
 * with ports p1, n1 at one end and p2, n2 at the other, already paired as D1
 * and D2. The gap is a variable, so the pair can be tightened toward a
 * differential impedance target.
 */
function pairProject(spec: NewProjectSpec, board: { w: number; l: number }): Project {
  const project = lineProject(spec, board);
  const lineW = Number.parseFloat(project.variables.line_w.value);
  if (board.w < (2 + PAIR_GAP_WIDTHS) * lineW + 2) throw new Error(`The board must be at least ${Math.ceil((2 + PAIR_GAP_WIDTHS) * lineW + 2)} mm wide for the pair.`);
  project.variables.gap = { value: mm(PAIR_GAP_WIDTHS * lineW), min: '0.05 mm', max: 'board_w / 2' };
  const rect = (x0: string, x1: string): Array<[string, string]> => [[x0, '-port_y'], [x1, '-port_y'], [x1, 'port_y'], [x0, 'port_y']];
  project.geometry.top = [
    { id: 'line_p', op: 'add', polygon: rect('-gap / 2 - line_w', '-gap / 2') },
    { id: 'line_n', op: 'add', polygon: rect('gap / 2', 'gap / 2 + line_w') },
  ];
  const port = (id: string, x: string, y: string) => ({ id, x, y, between: ['gnd', 'top'] as [string, string], reference_impedance_ohm: 50 });
  project.ports = [
    port('p1', '-(gap + line_w) / 2', '-port_y'), port('n1', '(gap + line_w) / 2', '-port_y'),
    port('p2', '-(gap + line_w) / 2', 'port_y'), port('n2', '(gap + line_w) / 2', 'port_y'),
  ];
  project.outputs.differential_pairs = [{ id: 'D1', positive: 'p1', negative: 'n1' }, { id: 'D2', positive: 'p2', negative: 'n2' }];
  project.analysis.stop.energy_decay_db = TIMING_ENERGY_DECAY_DB;
  return project;
}

/**
 * The empty board, like a new design in a full-wave tool: ground, the
 * laminate and an empty top copper layer, ready for drawn or imported copper
 * and ports. Mesh and band as for the line; more air above, as whatever is
 * drawn may radiate.
 */
function blankProject(spec: NewProjectSpec, board: { w: number; l: number }): Project {
  if (board.w < 10 || board.l < 10) throw new Error('A blank board must be at least 10 mm on each side.');
  const project = lineProject(spec, board);
  const f = spec.frequencyGHz;
  const cell = Number.parseFloat(project.mesh.cell);
  delete project.variables.line_w;
  delete project.variables.port_y;
  project.geometry.top = [];
  project.ports = [];
  project.mesh.air_margin_cells = { xy: Math.ceil(C_MM_GHZ / f / 8 / cell), below: 2, above: Math.ceil(C_MM_GHZ / f / 4 / cell) };
  project.analysis.f_min_ghz = Number((f / 4).toFixed(3));
  // With no port to measure, the step limit cannot come from the mesh yet; this covers a 50 mm board at 1 GHz.
  project.analysis.stop.max_steps = 40000;
  project.outputs = { zin_at_ghz: [f] };
  return project;
}

/** Drops variables no expression uses (the template's switched-off features), repeating until none is left. */
export function withoutUnusedVariables(project: Project): Project {
  const next = structuredClone(project);
  for (let changed = true; changed;) {
    changed = false;
    for (const name of Object.keys(next.variables)) {
      const others = { ...next.variables };
      delete others[name];
      const rest = JSON.stringify({ ...next, variables: others });
      if (!new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(rest)) {
        delete next.variables[name];
        changed = true;
      }
    }
  }
  return next;
}
