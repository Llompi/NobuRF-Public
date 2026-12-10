/**
 * The Line view's 2D finite-element cross-section: the mode solver
 * (fem/line_section.ts) on the section of the project cut halfway between its
 * two ends (fem/project_section.ts), for eps_eff, Z0 and loss to set beside
 * the FDTD line fit, a mesh error bar from one refinement
 * (fem/mode_report.ts), and a picture of |E_t| of the mode over the section.
 * The solve runs in cross_section_worker.ts; this file holds what it computes
 * and the pure helpers the view formats with.
 */
import { lowestFrequencyHz, fieldInTriangle, solvePortModes } from '../fem/port_modes';
import { meshSection, signalConductors, solveLineSection, type LineMode, type LineSection, type LineSolution, type Rect } from '../fem/line_section';
import { meshChanges, meshErrorBar, pairImpedances, type FigureErrorBar } from '../fem/mode_report';
import { crossSectionOfProject } from '../fem/project_section';
import type { ResolvedPort, Vec2 } from '../project/resolve';
import type { DifferentialPairDef, Project } from '../project/schema';

export type CutChoice = { ok: true; at: Vec2; along: 'x' | 'y'; kind: 'line' | 'pair' } | { ok: false; reason: string };

type Point = { xMm: number; yMm: number };

/** The cut for a line between two ends: through their midpoint, across the direction they lie along. Same rule as the field fit (line_analysis.ts). */
export function cutBetweenPorts(ends: readonly [Point, Point]): { ok: true; at: Vec2; along: 'x' | 'y' } | { ok: false; reason: string } {
  const [p1, p2] = ends;
  const [dx, dy] = [p2.xMm - p1.xMm, p2.yMm - p1.yMm];
  if (Math.hypot(dx, dy) < 1e-6) return { ok: false, reason: 'the two ends sit at the same point' };
  const alongY = Math.abs(dy) >= Math.abs(dx);
  if (Math.abs(alongY ? dx : dy) > 1e-6) return { ok: false, reason: 'the two ends must sit on a line parallel to x or y' };
  return { ok: true, at: [(p1.xMm + p2.xMm) / 2, (p1.yMm + p2.yMm) / 2], along: alongY ? 'y' : 'x' };
}

/**
 * Where to cut a project's line: between the two ports of a line, or, for a
 * pair paired at both ends, between the midpoints of the two ends' pairs.
 */
export function lineCut(ports: readonly Pick<ResolvedPort, 'id' | 'xMm' | 'yMm'>[], pairs: readonly DifferentialPairDef[] | undefined): CutChoice {
  if (ports.length === 2) {
    const cut = cutBetweenPorts([ports[0], ports[1]]);
    return cut.ok ? { ...cut, kind: 'line' } : { ok: false, reason: `The cross-section needs the two ports on a straight line: ${cut.reason}.` };
  }
  if (ports.length === 4) {
    if (pairs?.length !== 2) return { ok: false, reason: 'The cross-section of a pair needs its four ports paired at both ends: pair them in the Differential tab.' };
    const byId = new Map(ports.map((p) => [p.id, p]));
    const [a, b] = pairs.map((pair) => {
      const [p, n] = [byId.get(pair.positive)!, byId.get(pair.negative)!];
      return { xMm: (p.xMm + n.xMm) / 2, yMm: (p.yMm + n.yMm) / 2 };
    });
    const cut = cutBetweenPorts([a, b]);
    return cut.ok ? { ...cut, kind: 'pair' } : { ok: false, reason: `The cross-section needs the pair's two ends on a straight line: ${cut.reason}.` };
  }
  return { ok: false, reason: 'The cross-section needs a line between two ports, or a pair with four.' };
}

/** Where the cross-section is solved: the FDTD fit's frequencies (outputs.zin_at_ghz), so the two sit row by row; without them the band's ends and middle. */
export function crossSectionFrequencies(project: Pick<Project, 'analysis' | 'outputs'>): number[] {
  const { f_min_ghz: fMin, f_max_ghz: fMax } = project.analysis;
  const listed = [...new Set(project.outputs.zin_at_ghz)].filter((f) => f >= fMin && f <= fMax && f > 0).sort((a, b) => a - b);
  return listed.length ? listed : [fMin, (fMin + fMax) / 2, fMax].filter((f) => f > 0);
}

/** Three significant figures, rounded up: a frequency at or above `ghz`. */
export function roundUpGHz(ghz: number): number {
  const step = 10 ** (Math.floor(Math.log10(ghz)) - 2);
  // The nearest three-figure value if it is not below ghz (ghz / step can land a hair off a whole step either way), else the next one up.
  for (const steps of [Math.round(ghz / step), Math.ceil(ghz / step), Math.ceil(ghz / step) + 1]) {
    const value = Number((steps * step).toPrecision(3));
    if (value >= ghz) return value;
  }
  throw new Error(`cannot round ${ghz} GHz up`);
}

/**
 * The frequencies the mesh can solve: those at or above its lowest one
 * (port_modes.ts lowestFrequencyHz, BelowLowestFrequencyError), the lowest
 * itself in place of any below it.
 */
export function solvableFrequencies(frequenciesGHz: number[], lowestGHz: number): { frequenciesGHz: number[]; startsAtGHz: number | null } {
  const kept = frequenciesGHz.filter((f) => f >= lowestGHz);
  if (kept.length === frequenciesGHz.length) return { frequenciesGHz, startsAtGHz: null };
  const start = roundUpGHz(lowestGHz);
  return { frequenciesGHz: [...new Set([start, ...kept])].sort((a, b) => a - b), startsAtGHz: start };
}

export interface CrossSectionRow {
  fGHz: number;
  /** null for a single line; for a pair, which of its two modes. */
  parity: 'even' | 'odd' | null;
  epsEff: number;
  /**
   * Z0 per line, ohm (real part): for a line Z_VI, V from the strip's center
   * straight down to ground over I on the strip, as the FDTD line fit reads it;
   * for a pair's modes Z_PI = 2P / |I|^2, as Zdiff and Zcomm are.
   */
  z0Ohm: number;
  /** Z_PI = 2P / |I|^2, ohm (real part), beside Z_VI: on a quasi-TEM line they differ. */
  zPiOhm: number;
  /** Dielectric loss alone, dB/mm. */
  dielectricLossDbPerMm: number;
  /** Conductor loss, dB/mm, where it is finite; null for zero-thickness copper or none with a conductivity. */
  conductorLossDbPerMm: number | null;
}

export interface CrossSectionErrorBar {
  epsEff: FigureErrorBar;
  /** Z0 of a single line; for a pair, Zdiff and Zcomm. */
  z0Ohm: FigureErrorBar | null;
  zDiffOhm: FigureErrorBar | null;
  zCommOhm: FigureErrorBar | null;
  checkedAtGHz: number[];
}

export interface CrossSectionReport {
  kind: 'line' | 'pair';
  rows: CrossSectionRow[];
  /** A pair's Zdiff = 2 Z_odd and Zcomm = Z_even / 2 (Z_PI). */
  pairs: Array<{ fGHz: number; zDiffOhm: number; zCommOhm: number }>;
  errorBar: CrossSectionErrorBar | null;
  /** Whether the rows hold a conductor loss: 'singular' for zero-thickness copper with a conductivity, 'lossless' for copper without one. */
  conductorLoss: 'finite' | 'singular' | 'lossless';
  /** Why there is no error bar, when there is none. */
  errorBarProblem: string | null;
  /** What the section leaves out or changed, as sentences. */
  notes: string[];
  /** The error-bar mesh is null when it was not solved (its lowest frequency is above the band). */
  mesh: { cells: { x: number; y: number }; unknowns: number; finerCells: { x: number; y: number } | null; finerUnknowns: number | null };
}

const scaled = (bar: FigureErrorBar | null, factor: number): FigureErrorBar | null => (bar ? { absolute: bar.absolute * factor, relative: bar.relative } : null);

/** The report from the solve and its one-finer check. Pure: tests build `solved` and `finer` by hand. */
export function crossSectionReport(kind: 'line' | 'pair', solved: LineSolution, finer: LineSolution | null, notes: string[], finerProblem = 'the finer mesh found fewer modes, so there is nothing to compare'): CrossSectionReport {
  const rows = solved.modes.map((m: LineMode): CrossSectionRow => {
    if (!m.zPiOhm || !m.zViOhm) throw new Error(`the mode at ${m.frequencyGHz} GHz has no signal conductor to give Z0`);
    return {
      fGHz: m.frequencyGHz, parity: m.parity, epsEff: m.epsEff, z0Ohm: kind === 'line' ? m.zViOhm[0] : m.zPiOhm[0], zPiOhm: m.zPiOhm[0], dielectricLossDbPerMm: m.attenuationDbPerMm,
      conductorLossDbPerMm: m.conductorLossSingular ? null : m.conductorLossDbPerMm,
    };
  });
  const pairs = pairImpedances(solved.modes).map((p) => ({ fGHz: p.frequencyGHz, zDiffOhm: p.zDiffPiOhm, zCommOhm: p.zCommPiOhm }));
  if (kind === 'pair' && !pairs.length) throw new Error('the 2D solve found no frequency with both the even and the odd mode of the pair');
  const changes = finer ? meshChanges(solved.modes, finer.modes) : [];
  // meshErrorBar needs at least one checked mode; none (or none of a parity) means no bar, not a failure.
  const barOf = (list: typeof changes) => (list.length ? meshErrorBar(list) : { ok: false as const });
  const all = barOf(changes);
  let errorBar: CrossSectionErrorBar | null = null;
  if (all.ok) {
    const ofParity = (parity: 'even' | 'odd') => {
      const bar = barOf(changes.filter((c) => c.parity === parity));
      return bar.ok ? bar.zPiOhm : null;
    };
    errorBar = kind === 'line'
      ? { epsEff: all.epsEff, z0Ohm: all.zViOhm, zDiffOhm: null, zCommOhm: null, checkedAtGHz: all.checkedAtGHz }
      : { epsEff: all.epsEff, z0Ohm: null, zDiffOhm: scaled(ofParity('odd'), 2), zCommOhm: scaled(ofParity('even'), 0.5), checkedAtGHz: all.checkedAtGHz };
  }
  const conductorLoss = solved.modes.some((m) => m.conductorLossSingular) ? 'singular' : solved.modes.some((m) => m.conductorLossDbPerMm !== null) ? 'finite' : 'lossless';
  return {
    kind, rows, pairs, errorBar, conductorLoss,
    errorBarProblem: errorBar ? null : finerProblem,
    notes: notes.map(sentence),
    mesh: { cells: solved.cells, unknowns: solved.unknowns, finerCells: finer?.cells ?? null, finerUnknowns: finer?.unknowns ?? null },
  };
}

export type CrossSectionStep = 'mesh' | 'solve' | 'check' | 'picture';

/**
 * The whole cross-section job: cut, solve at each frequency on the default
 * mesh, again one refinement finer at the highest frequency for the error
 * bar, and the picture. Seconds to a minute; run it in a worker.
 */
export function solveCrossSection(project: Project, cut: Extract<CutChoice, { ok: true }>, pictureWidthPx: number, onStep: (step: CrossSectionStep) => void = () => undefined): { report: CrossSectionReport; picture: SectionPicture } {
  onStep('mesh');
  const { section, notes } = crossSectionOfProject(project, { at: cut.at, along: cut.along });
  const signals = signalConductors(section).length;
  const wanted = cut.kind === 'line' ? 1 : 2;
  if (signals !== wanted) {
    throw new Error(`The cut halfway between the ${cut.kind === 'line' ? 'ports' : 'pair\'s ends'} crosses ${signals} trace${signals === 1 ? '' : 's'}; a ${cut.kind} needs ${wanted}.`);
  }
  const requested = crossSectionFrequencies(project);
  // The mesh is sized for the highest frequency asked for; a raised start can only move it up.
  const lowestGHz = lowestFrequencyHz(meshSection(section, Math.max(...requested)).mesh) / 1e9;
  const { frequenciesGHz, startsAtGHz } = solvableFrequencies(requested, lowestGHz);
  const fTop = Math.max(...frequenciesGHz);
  if (startsAtGHz !== null) {
    notes.unshift(`the 2D solve starts at ${startsAtGHz} GHz, the lowest frequency its mesh can solve; the frequencies below it are left out`);
  }
  onStep('solve');
  const solved = solveLineSection(section, { frequenciesGHz, count: wanted, mesh: { refine: 0 } });
  // The finer mesh costs about four times as much, so it checks the highest frequency only, where the mesh is coarsest against the wavelength.
  onStep('check');
  // Halving every cell doubles the lowest frequency, so the check mesh can be out of reach where the solve was not.
  const finerLowestGHz = lowestFrequencyHz(meshSection(section, fTop, { refine: 1 }).mesh) / 1e9;
  const finer = fTop >= finerLowestGHz ? solveLineSection(section, { frequenciesGHz: [fTop], count: wanted, mesh: { refine: 1 } }) : null;
  const report = crossSectionReport(cut.kind, solved, finer, notes,
    finer ? undefined : `the finer check mesh solves only from ${roundUpGHz(finerLowestGHz)} GHz, above ${fTop} GHz`);
  onStep('picture');
  return { report, picture: sectionPicture(section, fTop, pictureWidthPx) };
}

export interface PictureWindow { x0: number; x1: number; y0: number; y1: number }

/**
 * The part of the section worth drawing: the strips and the field around
 * them, not the air box. Across: the strips plus 2 stack heights each side,
 * where a microstrip's fringing field has mostly died away. Up: from the floor (or
 * half a stack below the lowest dielectric) to 1.5 stack heights above the
 * top copper.
 */
export function pictureWindow(section: LineSection): PictureWindow {
  const strips = signalConductors(section);
  if (!strips.length) throw new Error('the section has no strip to draw');
  const left = Math.min(...strips.map((c) => c.x0));
  const right = Math.max(...strips.map((c) => c.x1));
  const centre = (left + right) / 2;
  const bottom = Math.min(...section.dielectrics.map((d) => d.y0), ...strips.map((c) => c.y0));
  const top = Math.max(...section.dielectrics.map((d) => d.y1), ...strips.map((c) => c.y1));
  const stack = top - bottom;
  const half = (right - left) / 2 + 2 * stack;
  return {
    x0: Math.max(0, centre - half), x1: Math.min(section.widthMm, centre + half),
    y0: Math.max(0, bottom - 0.5 * stack), y1: Math.min(section.heightMm, top + 1.5 * stack),
  };
}

/** The picture mesh's largest cell, as a fraction of the picture's width. */
const PICTURE_CELLS_ACROSS = 60;

export interface SectionPicture {
  frequencyGHz: number;
  /** Which mode is drawn: null for a single line, 'odd' (differential) for a pair. */
  parity: 'odd' | null;
  window: PictureWindow;
  widthPx: number;
  heightPx: number;
  /** |E_t| per pixel, rows from the top, scaled to 1 at the 99th percentile (values above stay above 1); NaN inside metal. */
  magnitude: Float32Array;
  dielectrics: Rect[];
  conductors: Rect[];
}

/** Index of the interval of sorted `lines` that holds v, clamped to the ends. */
export function intervalOf(lines: ArrayLike<number>, v: number): number {
  let [lo, hi] = [0, lines.length - 2];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid] <= v) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

/** The value at quantile q of the finite entries, or 0 when there are none. */
export function quantile(values: ArrayLike<number>, q: number): number {
  const finite = Array.from(values).filter(Number.isFinite).sort((a, b) => a - b);
  if (!finite.length) return 0;
  return finite[Math.min(finite.length - 1, Math.floor(q * (finite.length - 1)))];
}

/**
 * The section boxed in closer for the picture: the picture's window plus half
 * its width each side and its height again above. The numbers' box runs far
 * past what the picture shows (project_section.ts), and the cells out there
 * cost as much as those in view; a wall half a window away moves the drawn
 * field a little, not the numbers, which come from the full section.
 */
export function pictureSection(section: LineSection): LineSection {
  const window = pictureWindow(section);
  const margin = (window.x1 - window.x0) / 2;
  const [x0, x1] = [Math.max(0, window.x0 - margin), Math.min(section.widthMm, window.x1 + margin)];
  const heightMm = Math.min(section.heightMm, window.y1 + (window.y1 - window.y0));
  const shifted = <T extends Rect>(r: T): T => ({ ...r, x0: Math.max(0, r.x0 - x0), x1: Math.min(x1 - x0, r.x1 - x0), y1: Math.min(heightMm, r.y1) });
  return {
    ...section, widthMm: x1 - x0, heightMm,
    dielectrics: section.dielectrics.filter((d) => d.x1 > x0 && d.x0 < x1 && d.y0 < heightMm).map(shifted),
    conductors: section.conductors.filter((c) => c.x1 > x0 && c.x0 < x1 && c.y0 <= heightMm).map(shifted),
  };
}

/**
 * |E_t| of the section's mode at one frequency, sampled on a widthPx-wide
 * raster over pictureWindow; for a pair, the odd (differential) mode. The mesh
 * is coarser at the strip edges than the numbers' mesh: a picture does not
 * need the edge singularity resolved.
 */
export function sectionPicture(full: LineSection, frequencyGHz: number, widthPx: number): SectionPicture {
  const section = pictureSection(full);
  const window = pictureWindow(section);
  const heightPx = Math.max(1, Math.round((widthPx * (window.y1 - window.y0)) / (window.x1 - window.x0)));
  const strips = signalConductors(section);
  const smallest = Math.min(...strips.map((c) => c.x1 - c.x0), ...section.dielectrics.map((d) => d.y1 - d.y0));
  // Cells no larger than a 60th of the picture, so the air above the strip does not show the mesh's facets.
  const grid = meshSection(section, frequencyGHz, { fineMm: smallest / 40, maxMm: (window.x1 - window.x0) / PICTURE_CELLS_ACROSS });
  const { mesh } = grid;
  const solved = solvePortModes(mesh, { frequencyHz: frequencyGHz * 1e9, count: strips.length });
  const nx = grid.xLines.length - 1;
  // Triangles by the grid cell that holds their centroid.
  const byCell = new Map<number, number[]>();
  for (let t = 0; t < mesh.triangles.length / 3; t++) {
    const [a, b, c] = [mesh.triangles[3 * t], mesh.triangles[3 * t + 1], mesh.triangles[3 * t + 2]];
    const cell = intervalOf(grid.yLines, (mesh.yMm[a] + mesh.yMm[b] + mesh.yMm[c]) / 3) * nx + intervalOf(grid.xLines, (mesh.xMm[a] + mesh.xMm[b] + mesh.xMm[c]) / 3);
    const list = byCell.get(cell);
    if (list) list.push(t);
    else byCell.set(cell, [t]);
  }
  type Field = [[number, number], [number, number]];
  const fieldAt = (mode: (typeof solved.modes)[number], x: number, y: number): Field | null => {
    const triangles = byCell.get(intervalOf(grid.yLines, y) * nx + intervalOf(grid.xLines, x));
    for (const t of triangles ?? []) {
      const bary = barycentric(mesh.xMm, mesh.yMm, mesh.triangles, t, x, y);
      if (Math.min(...bary) < -1e-9) continue;
      return fieldInTriangle(mesh, solved.topology, mode, t, bary).etPlusGradU;
    }
    return null; // inside a thick conductor
  };
  // A pair's odd mode: E_y just below the two strips has opposite signs.
  const below = (c: Rect): [number, number] => [(c.x0 + c.x1) / 2, c.y0 - 0.25 * smallest];
  const isOdd = (mode: (typeof solved.modes)[number]) => {
    const [f1, f2] = strips.map((c) => fieldAt(mode, ...below(c)));
    return !!f1 && !!f2 && f1[1][0] * f2[1][0] + f1[1][1] * f2[1][1] < 0;
  };
  const mode = strips.length === 2 ? solved.modes.find(isOdd) : solved.modes[0];
  if (!mode) throw new Error(`no ${strips.length === 2 ? 'odd ' : ''}guided mode was found at ${frequencyGHz} GHz for the picture`);
  const magnitude = new Float32Array(widthPx * heightPx).fill(NaN);
  for (let py = 0; py < heightPx; py++) {
    const y = window.y1 - ((py + 0.5) / heightPx) * (window.y1 - window.y0);
    for (let px = 0; px < widthPx; px++) {
      const field = fieldAt(mode, window.x0 + ((px + 0.5) / widthPx) * (window.x1 - window.x0), y);
      if (!field) continue;
      const [ex, ey] = field;
      magnitude[py * widthPx + px] = Math.sqrt(ex[0] ** 2 + ex[1] ** 2 + ey[0] ** 2 + ey[1] ** 2);
    }
  }
  // The strip edges are singular: scale to a high percentile, so they do not wash the rest of the picture to the bottom colour.
  const top = quantile(magnitude, 0.99) || 1;
  for (let n = 0; n < magnitude.length; n++) magnitude[n] /= top;
  const rect = ({ x0, x1, y0, y1 }: Rect): Rect => ({ x0, x1, y0, y1 });
  return {
    frequencyGHz, parity: strips.length === 2 ? 'odd' : null, window, widthPx, heightPx, magnitude,
    dielectrics: section.dielectrics.map(rect), conductors: section.conductors.map(rect),
  };
}

function barycentric(xs: Float64Array, ys: Float64Array, tri: Int32Array, t: number, x: number, y: number): [number, number, number] {
  const [a, b, c] = [tri[3 * t], tri[3 * t + 1], tri[3 * t + 2]];
  const d = (ys[b] - ys[c]) * (xs[a] - xs[c]) + (xs[c] - xs[b]) * (ys[a] - ys[c]);
  const l0 = ((ys[b] - ys[c]) * (x - xs[c]) + (xs[c] - xs[b]) * (y - ys[c])) / d;
  const l1 = ((ys[c] - ys[a]) * (x - xs[c]) + (xs[a] - xs[c]) * (y - ys[c])) / d;
  return [l0, l1, 1 - l0 - l1];
}

/** FDTD relative to the cross-section solve, in percent: (fdtd - fem) / fem. */
export const percentDifference = (fdtd: number, fem: number): number => (100 * (fdtd - fem)) / fem;

/** A signed percentage with a true minus sign, e.g. "+1.2 %", "−0.4 %". */
export function formatPercent(p: number): string {
  const rounded = Math.abs(p) < 0.05 ? 0 : p;
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded).toFixed(1)} %`;
}

/** Loss in dB/mm with enough digits to read on a short line: three significant figures. */
export function formatLoss(dbPerMm: number): string {
  if (dbPerMm === 0) return '0';
  const digits = Math.max(0, 2 - Math.floor(Math.log10(Math.abs(dbPerMm))));
  return dbPerMm.toFixed(digits).replace('-', '−');
}

/** An error bar as "±0.0012 (0.04 %)", the percent sign held to its number, with `digits` decimals on the absolute part. */
export function formatErrorBar(bar: FigureErrorBar, digits: number, unit = ''): string {
  return `±${bar.absolute.toFixed(digits)}${unit} (${(100 * bar.relative).toFixed(2)}\u00a0%)`;
}

/** The row of `rows` at `fGHz`, within a part in a million, or undefined. */
export function rowAt<T extends { fGHz: number }>(rows: readonly T[], fGHz: number): T | undefined {
  return rows.find((r) => Math.abs(r.fGHz - fGHz) <= 1e-6 * Math.max(1, Math.abs(fGHz)));
}

/** Sentence case for the section's notes, which project_section.ts writes as lower-case clauses. */
export const sentence = (note: string): string => `${note.charAt(0).toUpperCase()}${note.slice(1)}${/[.!?]$/.test(note) ? '' : '.'}`;

/** How Z_PI sits against the Z0 (Z_VI) column, in words. */
export function zPiComparison(rows: Array<{ z0Ohm: number; zPiOhm: number }>): string {
  const below = rows.map((r) => (100 * (r.z0Ohm - r.zPiOhm)) / r.z0Ohm);
  const range = (v: number[]) => {
    const [lo, hi] = [Math.min(...v), Math.max(...v)].map((x) => x.toFixed(1));
    return lo === hi ? lo : `${lo} to ${hi}`;
  };
  if (below.every((v) => v >= 0)) return `reads ${range(below)} % lower here`;
  if (below.every((v) => v <= 0)) return `reads ${range(below.map((v) => -v))} % higher here`;
  return `differs from it by up to ${Math.max(...below.map(Math.abs)).toFixed(1)} % here`;
}
