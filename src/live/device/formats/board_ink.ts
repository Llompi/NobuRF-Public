/**
 * What a board house prints and opens on the top of a board, beyond its copper: the silkscreen, the openings in the
 * solder mask and the drilled holes, kept as drawn shapes in mm (y up) beside the copper in BoardArt. The bench draws
 * the board's face from it (board_face.ts); no solve reads it.
 */
import type { SmallPart } from '../small_parts';

/** A rounded rectangle's corner that rounds its short side whole: a circle, or a slot's end. */
export const ROUND = Infinity;

/**
 * Shapes laid down in turn, as a Gerber file draws them: a clear run cuts what the runs before it drew.
 *  strokes: x0 y0 x1 y1 widthMm, round-ended; pads: x y wMm hMm angleRad cornerMm; polygons: closed outlines as flat x y lists.
 *  arePads: the polygons are pads of a shape that is no rounded rectangle, not poured copper.
 *  inside: a closed outline the run shows within, whatever it lays down or cuts; without one it shows everywhere.
 */
export interface InkRun<Numbers = Float32Array> { clear: boolean; strokes: Numbers; pads: Numbers; polygons: Numbers[]; arePads?: boolean; inside?: Numbers }

/** null: the board file doesn't have it (its silkscreen or mask layer isn't there), which is not the same as an empty layer. */
export interface BoardFace<Numbers = Float32Array> {
  silk: InkRun<Numbers>[] | null;
  maskOpenings: InkRun<Numbers>[] | null;
  /** The top copper where the BoardArt lists can't say it (cut-outs, clearances in a pour); null when they do. */
  copper: InkRun<Numbers>[] | null;
  /** Top copper to draw besides the BoardArt lists, which the solves read: what the board itself draws or letters in copper (KiCad); null when there is none. */
  moreCopper: InkRun<Numbers>[] | null;
  /** Each of the BoardArt's pads' corner radius, mm, in its order; null when the file doesn't say, for square corners. */
  padCornersMm: Numbers | null;
  /** x0 y0 x1 y1 diameterMm per drilled hole; a slot runs from one point to the other. */
  holes: Numbers;
  /** Where pin 1 of each part on its top is, x y; absent when the reader can't say. */
  pinOnes?: Numbers;
  /** The small parts soldered on its top, in board mm once the board is built; they are drawn and nothing more. */
  smallParts?: SmallPart[];
}

/** Whether a pad's name is the one that counts as a part's first pin: 1, or A1 under a ball grid. */
export const isPinOne = (padName: string) => /^(1|A1)$/i.test(padName.trim());

export const STROKE_NUMBERS = 5;
export const INK_PAD_NUMBERS = 6;

/** Whether every number is one the bench can keep: its lists are of 32-bit numbers, where one past all sense is no number. */
export const allFinite = (numbers: number[]) => numbers.every((n) => Number.isFinite(Math.fround(n)));

/** Shapes a layer may copy from others (a macro's, a symbol's, a repeated step's), at most: a file of a few kilobytes can ask for any number. */
const MAX_COPIED_SHAPES = 1_000_000;
/** Counts copied shapes down, for one layer or for several that share it. */
export class ShapeBudget {
  constructor(private left = MAX_COPIED_SHAPES) {}
  isSpent = false;
  take(count: number): boolean {
    if (count > this.left) this.isSpent = true;
    if (this.isSpent) return false;
    this.left -= count;
    return true;
  }
}
export const shapesIn = (runs: InkRun<number[]>[]) => runs.reduce((sum, run) => sum + run.strokes.length / STROKE_NUMBERS + run.pads.length / INK_PAD_NUMBERS + run.polygons.reduce((points, polygon) => points + polygon.length / 2, 0), 0);

/** Collects one layer's shapes in the file's frame, in the order they are drawn. */
export class InkBuilder {
  constructor(readonly budget = new ShapeBudget()) {}
  readonly runs: InkRun<number[]>[] = [];
  private run(clear: boolean, arePads = false, inside?: number[]): InkRun<number[]> {
    const last = this.runs[this.runs.length - 1];
    if (last?.clear === clear && !!last.arePads === arePads && last.inside === inside) return last;
    const next: InkRun<number[]> = { clear, strokes: [], pads: [], polygons: [], ...(arePads ? { arePads } : {}), ...(inside ? { inside } : {}) };
    this.runs.push(next);
    return next;
  }
  stroke(x0: number, y0: number, x1: number, y1: number, widthMm: number, clear = false) {
    if (widthMm > 0 && allFinite([x0, y0, x1, y1, widthMm])) this.run(clear).strokes.push(x0, y0, x1, y1, widthMm);
  }
  /** Strokes from point to point along a flat x y list. */
  path(points: number[], widthMm: number, clear = false) {
    for (let i = 2; i < points.length; i += 2) this.stroke(points[i - 2], points[i - 1], points[i], points[i + 1], widthMm, clear);
  }
  pad(x: number, y: number, wMm: number, hMm: number, angleRad: number, cornerMm: number, clear = false) {
    if (wMm > 0 && hMm > 0 && allFinite([x, y, wMm, hMm, angleRad])) this.run(clear).pads.push(x, y, wMm, hMm, angleRad, Math.max(0, Math.min(cornerMm, wMm / 2, hMm / 2)));
  }
  polygon(points: number[], clear = false, isPad = false) {
    if (points.length >= 6 && allFinite(points)) this.run(clear, isPad).polygons.push(points);
  }
  /** Runs drawn in this same frame, laid down as they are but for showing only inside the outline. */
  placeInside(runs: InkRun<number[]>[], outline: number[]) {
    for (const { clear, arePads, strokes, pads, polygons } of runs) {
      const into = this.run(clear, arePads, outline);
      for (const n of strokes) into.strokes.push(n);
      for (const n of pads) into.pads.push(n);
      for (const points of polygons) into.polygons.push(points);
    }
  }
  /**
   * Shapes drawn about their own origin (a package, a symbol, a macro), put down at x y: mirrored left to right first when
   * mirrored, then turned counterclockwise. clear: laid down as a cut, where a shape's own cuts have nothing to do.
   * arePads: the shape is a pad's. Past the budget nothing more is copied, and the budget says so.
   */
  place(runs: InkRun<number[]>[], x: number, y: number, angleRad = 0, mirrored = false, clear = false, arePads = false) {
    if (this.budget.isSpent || !this.budget.take(shapesIn(runs))) return;
    const cos = Math.cos(angleRad), sin = Math.sin(angleRad), flip = mirrored ? -1 : 1;
    const at = (px: number, py: number): [number, number] => [x + flip * px * cos - py * sin, y + flip * px * sin + py * cos];
    for (const run of runs) {
      if (clear && run.clear) continue;
      const cut = clear || run.clear, { strokes, pads } = run;
      for (const points of run.polygons) { const moved: number[] = []; for (let i = 0; i < points.length; i += 2) moved.push(...at(points[i], points[i + 1])); this.polygon(moved, cut, !cut && (arePads || run.arePads)); }
      for (let i = 0; i < strokes.length; i += STROKE_NUMBERS) this.stroke(...at(strokes[i], strokes[i + 1]), ...at(strokes[i + 2], strokes[i + 3]), strokes[i + 4], cut);
      for (let i = 0; i < pads.length; i += INK_PAD_NUMBERS) this.pad(...at(pads[i], pads[i + 1]), pads[i + 2], pads[i + 3], angleRad + flip * pads[i + 4], pads[i + 5], cut);
    }
  }
}

/** Twice a closed outline's area, positive when it runs counterclockwise. */
const twiceArea = (points: number[]) => {
  let sum = 0;
  for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) sum += points[j] * points[i + 1] - points[i] * points[j + 1];
  return sum;
};

/** Most turned per straight piece of a drawn arc. */
const ARC_STEP_RAD = (10 * Math.PI) / 180;
/** Points along an arc from (xs, ys) about (xc, yc), its end in, its start left out. */
export function arcTo(xs: number, ys: number, xe: number, ye: number, xc: number, yc: number, cw: boolean): number[] {
  const r = Math.hypot(xs - xc, ys - yc), a0 = Math.atan2(ys - yc, xs - xc), out: number[] = [];
  let sweep = Math.atan2(ye - yc, xe - xc) - a0;
  if (cw) { if (sweep >= 0) sweep -= 2 * Math.PI; } else if (sweep <= 0) sweep += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / ARC_STEP_RAD));
  for (let k = 1; k < n; k++) out.push(xc + r * Math.cos(a0 + (sweep * k) / n), yc + r * Math.sin(a0 + (sweep * k) / n));
  out.push(xe, ye);
  return out;
}

/** A closed outline moved out by mm all round. It may cross itself, so a point is inside it where it winds round at all. */
export function grownOutline(points: number[], mm: number): number[] {
  const out: number[] = [], outward = twiceArea(points) > 0 ? mm : -mm;
  const corners: Array<[number, number]> = [];
  for (let i = 0; i < points.length; i += 2) { const last = corners[corners.length - 1]; if (!last || last[0] !== points[i] || last[1] !== points[i + 1]) corners.push([points[i], points[i + 1]]); }
  while (corners.length > 1 && corners[0][0] === corners[corners.length - 1][0] && corners[0][1] === corners[corners.length - 1][1]) corners.pop();
  if (corners.length < 3) return points;
  for (let i = 0; i < corners.length; i++) {
    const [px, py] = corners[(i + corners.length - 1) % corners.length], [x, y] = corners[i], [nx, ny] = corners[(i + 1) % corners.length];
    const before = Math.hypot(x - px, y - py), after = Math.hypot(nx - x, ny - y);
    const ax = (outward * (y - py)) / before, ay = (-outward * (x - px)) / before, bx = (outward * (ny - y)) / after, by = (-outward * (nx - x)) / after;
    out.push(x + ax, y + ay);
    // Round an outer corner in one step; at an inner one go by the corner itself, so that every side is moved whole.
    const across = Math.hypot(ax + bx, ay + by), isOuter = ((x - px) * (ny - y) - (y - py) * (nx - x)) * outward > 0;
    if (!isOuter || across < 1e-9) out.push(x, y); else out.push(x + (mm * (ax + bx)) / across, y + (mm * (ay + by)) / across);
    out.push(x + bx, y + by);
  }
  return out;
}

/** The outline of a rounded rectangle about the origin; ROUND for the corner rounds its short side whole. */
export function roundedOutline(wMm: number, hMm: number, cornerMm: number): number[] {
  const corner = Math.min(cornerMm, wMm / 2, hMm / 2), x = wMm / 2 - corner, y = hMm / 2 - corner, STEPS = 9;
  return [[x, y], [-x, y], [-x, -y], [x, -y]].flatMap(([cx, cy], quarter) => Array.from({ length: corner ? STEPS + 1 : 1 }, (_, k) => { const a = (quarter + k / STEPS) * (Math.PI / 2); return [cx + corner * Math.cos(a), cy + corner * Math.sin(a)]; }).flat());
}

/** An outline with holes as one outline that runs out to each hole and back, so what was drawn earlier inside a hole stays. */
export function withHoles(outline: number[], holes: number[][]): number[] {
  const out = [...outline], outward = twiceArea(outline) > 0;
  for (const hole of holes) {
    if (hole.length < 6) continue;
    const against: number[] = [];
    if (twiceArea(hole) > 0 !== outward) for (const n of hole) against.push(n);
    else for (let i = hole.length - 2; i >= 0; i -= 2) against.push(hole[i], hole[i + 1]);
    out.push(outline[0], outline[1]);
    for (const n of against) out.push(n);
    out.push(against[0], against[1]);
  }
  if (out.length > outline.length) out.push(outline[0], outline[1]);
  return out;
}

/** The face as a reader collects it: a layer stays null until the reader finds it in the file. */
export class FaceBuilder {
  silk: InkBuilder | null = null;
  maskOpenings: InkBuilder | null = null;
  copper: InkBuilder | null = null;
  moreCopper: InkBuilder | null = null;
  padCornersMm: number[] | null = null;
  readonly holes: number[] = [];
  readonly pinOnes: number[] = [];
  /** Set by a reader that has put every hole here itself; otherwise the design's holes are added to these. */
  hasEveryHole = false;
  hole(x: number, y: number, diameterMm: number) { this.slot(x, y, x, y, diameterMm); }
  slot(x0: number, y0: number, x1: number, y1: number, diameterMm: number) {
    if (diameterMm > 0 && allFinite([x0, y0, x1, y1, diameterMm])) this.holes.push(x0, y0, x1, y1, diameterMm);
  }
  built(): BoardFace<number[]> {
    return { silk: this.silk && this.silk.runs, maskOpenings: this.maskOpenings && this.maskOpenings.runs, copper: this.copper && this.copper.runs, moreCopper: this.moreCopper && this.moreCopper.runs, padCornersMm: this.padCornersMm, holes: this.holes, ...(this.pinOnes.length && allFinite(this.pinOnes) ? { pinOnes: this.pinOnes } : {}) };
  }
}

/** Every number list of a layer's runs through a function of its own, the shapes otherwise as they are. */
export function mapInk<From, To>(runs: InkRun<From>[], each: (numbers: From, stride: number, pointsAt: number[]) => To): InkRun<To>[] {
  return runs.map((run) => ({
    clear: run.clear,
    strokes: each(run.strokes, STROKE_NUMBERS, [0, 2]),
    pads: each(run.pads, INK_PAD_NUMBERS, [0]),
    polygons: run.polygons.map((points) => each(points, 2, [0])),
    ...(run.arePads ? { arePads: true } : {}),
    ...(run.inside ? { inside: each(run.inside, 2, [0]) } : {}),
  }));
}

/** The same for a whole face. pointsAt: where the x y pairs start in each group of stride numbers. */
export function mapFace<From, To>(face: BoardFace<From>, each: (numbers: From, stride: number, pointsAt: number[]) => To): BoardFace<To> {
  const layer = (runs: InkRun<From>[] | null) => runs && mapInk(runs, each);
  return { silk: layer(face.silk), maskOpenings: layer(face.maskOpenings), copper: layer(face.copper), moreCopper: layer(face.moreCopper), padCornersMm: face.padCornersMm && each(face.padCornersMm, 1, []), holes: each(face.holes, STROKE_NUMBERS, [0, 2]),
    ...(face.pinOnes ? { pinOnes: each(face.pinOnes, 2, [0]) } : {}), ...(face.smallParts ? { smallParts: face.smallParts } : {}) };
}
