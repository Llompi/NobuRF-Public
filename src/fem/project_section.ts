/**
 * The 2D cross section of a project's board, cut across its lines, as a
 * LineSection for the mode solver (line_section.ts): eps_eff, loss and Z0 of
 * a trace or pair as drawn, without a 3D solve.
 *
 * The cut plane is perpendicular to the direction the line runs (`along`)
 * through the point `at`. The section's horizontal coordinate is the board's
 * transverse one (y when the line runs along x, x when along y), shifted so
 * the box starts at 0; its vertical coordinate is z up through the stackup.
 *
 * Copper is found exactly, not sampled: every polygon edge of a layer is
 * intersected with the cut line, and paint() decides each piece between two
 * breakpoints at its midpoint. A bottom (or top) copper layer that covers the
 * whole window becomes the box's floor (or ceiling); otherwise there is air
 * below (or above) the stack, so the box wall sits away from the field.
 *
 * What the section leaves out, it says in `notes`: conductor loss (copper is
 * a perfect conductor here), magnetic materials' frequency models, vias on the
 * cut, and a board that ends inside the window (air beyond it, as in 3D).
 */
import { locateInPolygon, paint } from '../project/rasterise';
import { dielectricAt } from '../project/materials';
import { resolveProject, type ResolvedLayer, type ResolvedShape, type Vec2 } from '../project/resolve';
import type { DielectricMaterial, Project } from '../project/schema';
import type { Conductor, Dielectric, LineSection } from './line_section';

type ResolvedDielectricLayer = Extract<ResolvedLayer, { type: 'dielectric' }>;

export class CrossSectionError extends Error {}

export interface SectionCut {
  /** A point on the board, mm; the cut plane passes through it. */
  at: Vec2;
  /** The direction the line runs (propagation); the cut is perpendicular to it. */
  along: 'x' | 'y';
  /**
   * Half the window's width, mm, each side of `at`. Default: the farthest
   * trace edge near `at` plus 20 substrate thicknesses or 10 widths of the
   * widest trace, whichever is more, and at least 2 mm. Past the board's
   * edge the window holds air.
   */
  halfWidthMm?: number;
  /** Air above the top copper (and below the bottom one when it is not a full ground), mm. Default: 20 stack heights, at least 3 mm. */
  airAboveMm?: number;
  /**
   * 'sheet' (default): copper as the 3D solve draws it, zero thickness except
   * a solid outer layer. 'real': every layer at its foil thickness.
   */
  thickness?: 'sheet' | 'real';
}

export interface ProjectCrossSection {
  section: LineSection;
  /** What the section leaves out or changed, one sentence each. */
  notes: string[];
  /** Board coordinate (y when along x, x when along y) of the section's x = 0. */
  offsetMm: number;
  /** Section height of each copper layer's lower face, mm, by layer name. */
  layerZMm: Record<string, number>;
}

/**
 * Window half-width beyond the farthest trace: this many substrate thicknesses
 * or strip widths, whichever is more; at least this many mm in all. The walls
 * are PEC, so they must stand where the field has died away: on a 1.6 mm FR-4
 * microstrip, walls 5 substrates out and a lid 6 stacks up read eps_eff 1 to
 * 2 % low against an open box (docs/fem.md section 5).
 */
const DEFAULT_WINDOW_SUBSTRATES = 20;
const DEFAULT_WINDOW_STRIPS = 10;
const DEFAULT_WINDOW_MIN_MM = 2;
/** Copper wholly inside this many substrate thicknesses of the cut point is a trace; copper running past it is a plane or a pour. */
const TRACE_SEARCH_SUBSTRATES = 5;
/** Air above the stack (and below it, without a full ground): this many stack heights, or this many mm, whichever is larger. */
const DEFAULT_AIR_STACKS = 20;
const DEFAULT_AIR_MIN_MM = 3;
/** Breakpoints closer than this are one. */
const MERGE_MM = 1e-9;

interface Interval { from: number; to: number }

/** Where each polygon edge of `polygons` crosses the cut line, as transverse coordinates. */
function crossings(polygons: Vec2[][], cutAxis: 0 | 1, cutAt: number): number[] {
  // cutAxis is the board axis held fixed on the cut line; the other one is transverse.
  const across = 1 - cutAxis;
  const out: number[] = [];
  for (const polygon of polygons) {
    for (let n = 0; n < polygon.length; n++) {
      const a = polygon[n];
      const b = polygon[(n + 1) % polygon.length];
      const [da, db] = [a[cutAxis] - cutAt, b[cutAxis] - cutAt];
      if (da === 0 && db === 0) out.push(a[across], b[across]); // the edge lies on the cut
      else if (da * db <= 0) out.push(a[across] + ((b[across] - a[across]) * da) / (da - db));
    }
  }
  return out;
}

/** The point on the cut line at transverse coordinate u, as board (x, y). */
const pointOnCut = (cutAxis: 0 | 1, cutAt: number, u: number): Vec2 => (cutAxis === 0 ? [cutAt, u] : [u, cutAt]);

/** Covered pieces of [from, to] on the cut line, merged, by testing `covered` between consecutive breakpoints. */
function coveredIntervals(breaks: number[], window: Interval, covered: (u: number) => boolean): Interval[] {
  const points = [window.from, window.to, ...breaks.filter((u) => u > window.from && u < window.to)].sort((p, q) => p - q);
  const out: Interval[] = [];
  for (let n = 1; n < points.length; n++) {
    const [from, to] = [points[n - 1], points[n]];
    if (to - from <= MERGE_MM || !covered((from + to) / 2)) continue;
    const last = out.at(-1);
    if (last && from - last.to <= MERGE_MM) last.to = to;
    else out.push({ from, to });
  }
  return out;
}

/** The copper of one layer along the cut within the window. */
function copperIntervals(shapes: ResolvedShape[], cutAxis: 0 | 1, cutAt: number, window: Interval): Interval[] {
  const breaks = crossings(shapes.map((s) => s.polygon), cutAxis, cutAt);
  return coveredIntervals(breaks, window, (u) => paint(shapes, ...pointOnCut(cutAxis, cutAt, u)));
}

const fmt = (mm: number) => `${+mm.toFixed(4)} mm`;
/** "-11.5 to 11.5 mm": a stretch of the cut line, to two decimals. */
const span = ({ from, to }: { from: number; to: number }) => `${+from.toFixed(2)} to ${+to.toFixed(2)} mm`;

/** The cross section of `project` through `cut.at`, perpendicular to `cut.along`. */
export function crossSectionOfProject(project: Project, cut: SectionCut): ProjectCrossSection {
  const resolved = resolveProject(project);
  const notes: string[] = [];
  const cutAxis: 0 | 1 = cut.along === 'x' ? 0 : 1;
  const cutAt = cut.at[cutAxis];
  const u = cut.at[1 - cutAxis];
  const where = `(${fmt(cut.at[0])}, ${fmt(cut.at[1])})`;
  if (!Number.isFinite(cut.at[0]) || !Number.isFinite(cut.at[1])) throw new CrossSectionError(`the cut point ${where} is not a finite point`);
  if (cut.halfWidthMm !== undefined && !(cut.halfWidthMm > 0)) throw new CrossSectionError(`the window half-width must be positive, got ${cut.halfWidthMm} mm`);
  if (cut.airAboveMm !== undefined && !(cut.airAboveMm > 0)) throw new CrossSectionError(`the air above the board must be positive, got ${cut.airAboveMm} mm`);
  if (locateInPolygon(resolved.boardOutline, cut.at[0], cut.at[1]) === 'outside') throw new CrossSectionError(`the cut point ${where} is off the board`);

  // The board's extent along the cut line, around `at` (an outline with a notch crosses the line more than twice).
  const board = coveredIntervals(crossings([resolved.boardOutline], cutAxis, cutAt), { from: -Infinity, to: Infinity },
    (v) => locateInPolygon(resolved.boardOutline, ...pointOnCut(cutAxis, cutAt, v)) !== 'outside')
    .find((piece) => piece.from <= u + MERGE_MM && piece.to >= u - MERGE_MM);
  if (!board) throw new CrossSectionError(`the cut point ${where} is off the board`);

  const dielectricLayers = resolved.stackup.filter((l) => l.type === 'dielectric');
  const thickestSubstrateMm = Math.max(...dielectricLayers.map((l) => l.thicknessMm));
  const copperLayers = resolved.stackup.filter((l) => l.type === 'copper');
  const clip = (halfWidth: number): Interval => ({ from: Math.max(board.from, u - halfWidth), to: Math.min(board.to, u + halfWidth) });

  let halfWidthMm = cut.halfWidthMm;
  if (halfWidthMm === undefined) {
    // Strips wholly inside a narrower first window are traces; copper running past it is a plane or a pour.
    const searchWindow = clip(Math.max(TRACE_SEARCH_SUBSTRATES * thickestSubstrateMm, DEFAULT_WINDOW_MIN_MM));
    const strips = copperLayers.flatMap((l) => copperIntervals(resolved.copper[l.name], cutAxis, cutAt, searchWindow))
      .filter((s) => s.from > searchWindow.from + MERGE_MM && s.to < searchWindow.to - MERGE_MM);
    const widestStripMm = Math.max(0, ...strips.map((s) => s.to - s.from));
    // Measured from the farthest trace edge, so the walls clear the outer strip of a pair as they clear a lone one.
    const reachMm = Math.max(0, ...strips.map((s) => Math.max(Math.abs(s.from - u), Math.abs(s.to - u))));
    halfWidthMm = Math.max(reachMm + Math.max(DEFAULT_WINDOW_SUBSTRATES * thickestSubstrateMm, DEFAULT_WINDOW_STRIPS * widestStripMm), DEFAULT_WINDOW_MIN_MM);
  }
  // The window runs past the board's edge into air, as the 3D solve has open air there.
  const window: Interval = { from: u - halfWidthMm, to: u + halfWidthMm };
  const onBoard: Interval = { from: Math.max(board.from, window.from), to: Math.min(board.to, window.to) };
  if (onBoard.from > window.from + MERGE_MM || onBoard.to < window.to - MERGE_MM) {
    notes.push(`the board ends inside the window: it spans ${span(onBoard)} of the ${span(window)} window, with air beyond its edge`);
  }
  const widthMm = window.to - window.from;
  const x = (v: number) => v - window.from;

  const intervalsByLayer = new Map(copperLayers.map((l) => [l.name, copperIntervals(resolved.copper[l.name], cutAxis, cutAt, window)]));
  const spans = (name: string, span: Interval) => {
    const pieces = intervalsByLayer.get(name)!;
    return pieces.length === 1 && pieces[0].from <= span.from + MERGE_MM && pieces[0].to >= span.to - MERGE_MM;
  };
  const totalCopper = [...intervalsByLayer.values()].reduce((n, pieces) => n + pieces.length, 0);
  if (totalCopper === 0) throw new CrossSectionError(`no copper crosses the cut through ${where} along ${cut.along}`);

  // z from the bottom of the stack up. A full bottom ground is the floor; a full top ground the ceiling.
  const stack = resolved.stackup;
  const first = stack[0];
  const last = stack[stack.length - 1];
  // A plane across the whole window is the floor (or ceiling). One that ends with the board inside the window stands
  // in the box as a conductor of its real width, air beyond and below it, as the 3D solve has it; but two such planes
  // (a stripline) would carry a parallel-plate mode as fast as the line's own, so those become floor and ceiling,
  // carried on to the walls.
  const fullBottom = first.type === 'copper' && spans(first.name, onBoard);
  const fullTop = last.type === 'copper' && last !== first && spans(last.name, onBoard);
  const floorGround = fullBottom && (spans(first.name, window) || fullTop);
  const ceilingGround = fullTop && (spans(last.name, window) || fullBottom);
  if ((floorGround && !spans(first.name, window)) || (ceilingGround && !spans(last.name, window))) {
    notes.push('the ground planes above and below end with the board inside the window; the section carries them on to the walls as floor and ceiling');
  }
  const realThickness = cut.thickness === 'real';
  const copperThicknessMm = (n: number) => {
    const layer = stack[n];
    if (layer.type !== 'copper' || (n === 0 && floorGround) || (n === stack.length - 1 && ceilingGround)) return 0;
    return realThickness || layer.solid !== null ? layer.thicknessMm : 0;
  };
  const stackHeightMm = stack.reduce((h, l, n) => h + (l.type === 'dielectric' ? l.thicknessMm : copperThicknessMm(n)), 0);
  const airMm = cut.airAboveMm ?? Math.max(DEFAULT_AIR_STACKS * stackHeightMm, DEFAULT_AIR_MIN_MM);

  const dielectrics: Dielectric[] = [];
  const conductors: Conductor[] = [];
  const layerZMm: Record<string, number> = {};
  const materialNotes = new Set<string>();
  // As much air under a ground plane that ends with the board as above: 3 stacks there instead read eps_eff 0.2 % low.
  let z = floorGround ? 0 : airMm;
  stack.forEach((layer, n) => {
    if (layer.type === 'dielectric') {
      dielectrics.push({ x0: x(onBoard.from), x1: x(onBoard.to), y0: z, y1: z + layer.thicknessMm, ...dielectricOf(project, layer, materialNotes) });
      z += layer.thicknessMm;
      return;
    }
    const thick = copperThicknessMm(n);
    // An inner foil is pressed into the dielectric above it; an outer one stands in air.
    const above = stack[n + 1];
    if (thick > 0 && above?.type === 'dielectric' && n > 0) {
      dielectrics.push({ x0: x(onBoard.from), x1: x(onBoard.to), y0: z, y1: z + thick, ...dielectricOf(project, above, materialNotes) });
    }
    layerZMm[layer.name] = z;
    intervalsByLayer.get(layer.name)!.forEach((piece, m) => {
      const [x0, x1] = [x(piece.from), x(piece.to)];
      // A plane: copper to a wall, or across the whole board where it ends inside the window.
      const spansBoard = piece.from <= onBoard.from + MERGE_MM && piece.to >= onBoard.to - MERGE_MM;
      const ground = (n === 0 && floorGround) || (n === stack.length - 1 && ceilingGround) || x0 <= MERGE_MM || x1 >= widthMm - MERGE_MM || spansBoard;
      conductors.push({
        name: `${layer.name}:${m + 1}`, x0, x1, y0: z, y1: z + thick, ...(ground ? { ground: true } : {}),
        ...(layer.conductivitySPerM !== null ? { conductivitySPerM: layer.conductivitySPerM } : {}),
      });
    });
    z += thick;
  });
  const heightMm = ceilingGround ? z : z + airMm;

  if (!conductors.some((c) => !c.ground)) {
    throw new CrossSectionError(`no trace crosses the cut through ${where} along ${cut.along}: only copper that runs to the window's edge (a plane or a pour) is there`);
  }
  if (copperLayers.some((l) => l.conductivitySPerM !== null && l.roughness !== null)) notes.push('conductor loss is for smooth copper: the foil roughness is left out');
  if (conductors.some((c) => c.conductivitySPerM && !c.ground && c.y1 === c.y0)) {
    notes.push('conductor loss is not reported for zero-thickness strips, whose edge current is singular: cut with the real copper thickness for it');
  }
  notes.push(...materialNotes);
  const viasOnCut = resolved.vias.filter((v) => Math.abs((cutAxis === 0 ? v.xMm : v.yMm) - cutAt) < v.radiusMm
    && (cutAxis === 0 ? v.yMm : v.xMm) > window.from && (cutAxis === 0 ? v.yMm : v.xMm) < window.to);
  if (viasOnCut.length) notes.push(`the cut passes through ${viasOnCut.length === 1 ? 'via' : 'vias'} ${viasOnCut.map((v) => `"${v.id}"`).join(', ')}, which the section leaves out`);

  return { section: { widthMm, heightMm, dielectrics, conductors }, notes, offsetMm: window.from, layerZMm };
}

/**
 * A stackup layer's material for the section: eps_r and tan_delta at each
 * frequency as the 3D solve models them (materials.ts dielectricAt), so the
 * two solvers see the same medium. Only magnetic loss and dispersion are left
 * out, and noted.
 */
function dielectricOf(project: Project, layer: ResolvedDielectricLayer, notes: Set<string>): Pick<Dielectric, 'epsR' | 'tanDelta' | 'muR' | 'materialAtGHz'> {
  const name = layer.name;
  const materialName = project.stackup.find((l) => l.name === name)!.material;
  const material = Object.hasOwn(project.materials, materialName) ? project.materials[materialName] as DielectricMaterial : null;
  if (material?.mu_tan_delta || material?.mu_dispersion) notes.add(`material "${materialName}": its magnetic loss and permeability model are ignored; the section holds mu_r ${material.mu_r ?? 1}`);
  const lossReferenceHz = project.analysis.loss_reference_ghz * 1e9;
  return {
    epsR: layer.epsR, tanDelta: layer.tanDelta,
    materialAtGHz: (fGHz) => dielectricAt(layer, lossReferenceHz, fGHz * 1e9),
    ...(material?.mu_r !== undefined ? { muR: material.mu_r } : {}),
  };
}
