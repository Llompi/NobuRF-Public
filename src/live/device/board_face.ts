/**
 * The top of the board as a board house makes it, painted once for each layout into one picture that the board's
 * material reads (board_material.ts): red where there is copper (half red for a pour), green where the solder mask is open, blue where there
 * is silkscreen, and clear where a hole is drilled. Metal, mask, bare board and ink, and the colors of the view on
 * show, are worked out from those four on the graphics chip, so this picture never has to be painted again for them.
 */
import type { Device } from './device';
import { PAD_SIDE, type BoardArt } from './formats/board_design';
import { INK_PAD_NUMBERS, STROKE_NUMBERS, type InkRun } from './formats/board_ink';
import { partShapes } from './part_solids';
import { tracePath } from './traces';

/** Sharpest the face is painted, px per mm: a 0.15 mm trace is about 5 px wide. */
const MOST_PX_PER_MM = 32;
/** Most pixels in the face, which a big board spreads over more millimeters: 4 bytes each, and a third more for the smaller copies. */
const FACE_BUDGET_PX = { phone: 3_000_000, desktop: 6_000_000 };
/** The longest side every phone's graphics chip takes. */
const LONGEST_SIDE_PX = 4096;

export function facePxPerMm(board: { lengthMm: number; widthMm: number }, phone: boolean): number {
  const budgetPx = phone ? FACE_BUDGET_PX.phone : FACE_BUDGET_PX.desktop;
  return Math.min(MOST_PX_PER_MM, Math.sqrt(budgetPx / (board.lengthMm * board.widthMm)), LONGEST_SIDE_PX / Math.max(board.lengthMm, board.widthMm));
}

/** A pour is half red and a trace or pad full red, so routing can be told from the copper round it; either cut takes both. */
const COPPER = { add: '#f00', cut: '#0ff' }, POUR = { add: '#800000', cut: '#0ff' }, MASK_OPENING = { add: '#0f0', cut: '#f0f' }, SILK = { add: '#00f', cut: '#ff0' };
type Channel = typeof COPPER;

/** Shapes drawn in one path, at most: a path of tens of thousands takes a canvas far longer than its parts. */
const SHAPES_A_PATH = 400;
/** How far the mask is held back from a pad when the board file doesn't say, mm. */
const MASK_MARGIN_MM = 0.05;
/** The gap a pour keeps from a trace or pad where the bench draws the pour itself, mm. */
const POUR_CLEARANCE_MM = 0.25;

/** Draws shapes in board mm (y up) into one channel of the face, leaving the other channels as they are. */
class FacePainter {
  constructor(private readonly ctx: CanvasRenderingContext2D, private readonly pxPerMm: number, private readonly boardWidthMm: number) {}
  private x(mm: number) { return mm * this.pxPerMm; }
  private y(mm: number) { return (this.boardWidthMm - mm) * this.pxPerMm; }

  /** A line on the path under way. A canvas can leave out a line of no length, round ends and all, so a dot is given a hair of one. */
  private line(x0: number, y0: number, x1: number, y1: number) {
    const DOT_PX = 0.01, isDot = x0 === x1 && y0 === y1;
    this.ctx.moveTo(this.x(x0), this.y(y0));
    this.ctx.lineTo(this.x(x1) + (isDot ? DOT_PX : 0), this.y(y1));
  }

  private into(channel: Channel, cut: boolean) {
    this.ctx.globalCompositeOperation = cut ? 'multiply' : channel === POUR ? 'lighten' : 'lighter';
    this.ctx.fillStyle = this.ctx.strokeStyle = cut ? channel.cut : channel.add;
    this.ctx.lineCap = this.ctx.lineJoin = 'round';
  }

  /** x0 y0 x1 y1 widthMm in every group of stride numbers, those keep turns down left out; growMm on every side. */
  strokes(channel: Channel, numbers: ArrayLike<number>, stride: number, { cut = false, growMm = 0, keep = (_first: number): boolean => true } = {}) {
    this.into(channel, cut);
    const byWidth = new Map<number, number[]>();
    for (let i = 0; i < numbers.length; i += stride) if (keep(i)) (byWidth.get(numbers[i + 4]) ?? byWidth.set(numbers[i + 4], []).get(numbers[i + 4])!).push(i);
    for (const [widthMm, firsts] of byWidth) {
      this.ctx.lineWidth = (widthMm + 2 * growMm) * this.pxPerMm;
      for (let from = 0; from < firsts.length; from += SHAPES_A_PATH) {
        this.ctx.beginPath();
        for (const i of firsts.slice(from, from + SHAPES_A_PATH)) this.line(numbers[i], numbers[i + 1], numbers[i + 2], numbers[i + 3]);
        this.ctx.stroke();
      }
    }
  }

  pad(channel: Channel, xMm: number, yMm: number, wMm: number, hMm: number, angleRad: number, cornerMm: number, cut = false) {
    if (!(wMm > 0 && hMm > 0)) return;
    this.into(channel, cut);
    const { ctx, pxPerMm } = this, w = wMm * pxPerMm, h = hMm * pxPerMm;
    ctx.save();
    ctx.translate(this.x(xMm), this.y(yMm));
    ctx.rotate(-angleRad);
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, Math.max(0, Math.min(cornerMm * pxPerMm, w / 2, h / 2)));
    ctx.fill();
    ctx.restore();
  }

  /** The mask's opening over a pad when the file doesn't give one. */
  openMask(xMm: number, yMm: number, wMm: number, hMm: number, angleRad: number, cornerMm: number) {
    this.pad(MASK_OPENING, xMm, yMm, wMm + 2 * MASK_MARGIN_MM, hMm + 2 * MASK_MARGIN_MM, angleRad, cornerMm);
  }

  polygon(channel: Channel, points: ArrayLike<number>, cut = false) {
    this.into(channel, cut);
    this.outline(points);
    this.ctx.fill();
  }

  private outline(points: ArrayLike<number>) {
    this.ctx.beginPath();
    for (let i = 0; i < points.length; i += 2) this.ctx.lineTo(this.x(points[i]), this.y(points[i + 1]));
    this.ctx.closePath();
  }

  path(channel: Channel, points: Array<readonly [number, number]>, widthMm: number, cut = false) {
    this.into(channel, cut);
    this.ctx.lineWidth = widthMm * this.pxPerMm;
    this.ctx.beginPath();
    for (const [x, y] of points) this.ctx.lineTo(this.x(x), this.y(y));
    this.ctx.stroke();
  }

  ink(channel: Channel, runs: InkRun[]) {
    for (const { clear: cut, strokes, pads, polygons, arePads, inside } of runs) {
      if (inside) { this.ctx.save(); this.outline(inside); this.ctx.clip(); }
      for (const points of polygons) this.polygon(channel === COPPER && !arePads ? POUR : channel, points, cut);
      this.strokes(channel, strokes, STROKE_NUMBERS, { cut });
      for (let i = 0; i < pads.length; i += INK_PAD_NUMBERS) this.pad(channel, pads[i], pads[i + 1], pads[i + 2], pads[i + 3], pads[i + 4], pads[i + 5], cut);
      if (inside) this.ctx.restore();
    }
  }

  lettering(text: string, xMm: number, yMm: number, heightMm: number, align: 'left' | 'right') {
    this.into(SILK, false);
    this.ctx.font = `600 ${heightMm * this.pxPerMm}px ui-monospace, "IBM Plex Mono", Menlo, monospace`;
    this.ctx.textAlign = align;
    this.ctx.fillText(text, this.x(xMm), this.y(yMm));
  }

  /** x0 y0 x1 y1 diameterMm per hole: clear through every channel. */
  holes(numbers: ArrayLike<number>) {
    const { ctx } = this;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = '#000';
    ctx.lineCap = 'round';
    for (let i = 0; i < numbers.length; i += STROKE_NUMBERS) {
      ctx.lineWidth = numbers[i + 4] * this.pxPerMm;
      ctx.beginPath();
      this.line(numbers[i], numbers[i + 1], numbers[i + 2], numbers[i + 3]);
      ctx.stroke();
    }
  }
}

/** The BoardArt's pads that show on top, as [x, y, w, h, angle, corner] each. */
function topPads(art: BoardArt): Array<[number, number, number, number, number, number]> {
  const out: Array<[number, number, number, number, number, number]> = [];
  for (let i = 0, pad = 0; i < art.pads.length; i += 6, pad++) {
    if (art.padSides?.[pad] === PAD_SIDE.back) continue;
    const corner = art.pads[i + 5] ? Infinity : art.face?.padCornersMm?.[pad] ?? 0;
    out.push([art.pads[i], art.pads[i + 1], art.pads[i + 2], art.pads[i + 3], art.pads[i + 4], corner]);
  }
  return out;
}

/** Opens the mask over the pads a layer of the file's own shapes lays down, but not over the rings of its vias. */
function openOverInkPads(painter: FacePainter, runs: InkRun[], vias: Float32Array): void {
  const spot = (x: number, y: number) => `${Math.round(x * 20)},${Math.round(y * 20)}`, ringMm = new Map<string, number>();
  for (let i = 0; i < vias.length; i += 4) ringMm.set(spot(vias[i], vias[i + 1]), vias[i + 2]);
  // A chip's ground pad has a via at its middle too, and is far larger than that via's ring.
  const isRing = (x: number, y: number, sizeMm: number) => sizeMm <= 1.1 * (ringMm.get(spot(x, y)) ?? 0);
  for (const { clear, pads, polygons, arePads } of runs) {
    if (clear) continue;
    for (let i = 0; i < pads.length; i += INK_PAD_NUMBERS) if (!isRing(pads[i], pads[i + 1], Math.max(pads[i + 2], pads[i + 3]))) painter.openMask(pads[i], pads[i + 1], pads[i + 2], pads[i + 3], pads[i + 4], pads[i + 5]);
    if (arePads) for (const points of polygons) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < points.length; i += 2) { x0 = Math.min(x0, points[i]); x1 = Math.max(x1, points[i]); y0 = Math.min(y0, points[i + 1]); y1 = Math.max(y1, points[i + 1]); }
      if (!isRing((x0 + x1) / 2, (y0 + y1) / 2, Math.max(x1 - x0, y1 - y0))) painter.polygon(MASK_OPENING, points);
    }
  }
}

/** The vias whose hole comes through the top: the file's holes leave out those between inner layers or to the bottom only. */
function viasOnTop(vias: Float32Array, holes: ArrayLike<number>): Float32Array {
  const spot = (x: number, y: number) => `${Math.round(x * 100)},${Math.round(y * 100)}`, drilled = new Set<string>();
  for (let i = 0; i < holes.length; i += STROKE_NUMBERS) drilled.add(spot(holes[i], holes[i + 1]));
  return vias.filter((_, i) => { const at = i - (i % 4); return drilled.has(spot(vias[at], vias[at + 1])); });
}

const viasAsStrokes = (vias: Float32Array, at: 2 | 3): number[] => {
  const out: number[] = [];
  for (let i = 0; i < vias.length; i += 4) out.push(vias[i], vias[i + 1], vias[i], vias[i + 1], vias[i + at]);
  return out;
};

/** Everything that goes on the face of the device's board, painted afresh. screwHeads: screwHeadsMm's. */
export function paintBoardFace(ctx: CanvasRenderingContext2D, d: Device, imported: BoardArt | undefined, screwHeads: Array<number | null>, pxPerMm: number): void {
  const L = d.board.lengthMm, W = d.board.widthMm, art = imported ?? demoArt(d), face = art.face;
  const painter = new FacePainter(ctx, pxPerMm, W);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'copy';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  const pads = topPads(art), vias = viasAsStrokes(face ? viasOnTop(art.vias, face.holes) : art.vias, 2), onTop = (i: number) => art.traces[i + 5] === 0;
  if (face?.copper) painter.ink(COPPER, face.copper);
  else {
    for (const pour of art.pours) if (!pour.back) painter.polygon(POUR, pour.pts);
    if (!imported) {
      // The bench's own board has no poured copper of its own: a ground over its top, held back from what it draws there.
      painter.polygon(POUR, [1.2, 1.2, L - 1.2, 1.2, L - 1.2, W - 1.2, 1.2, W - 1.2]);
      painter.strokes(COPPER, art.traces, 6, { cut: true, growMm: POUR_CLEARANCE_MM, keep: onTop });
      for (const [x, y, w, h, angle, corner] of pads) painter.pad(COPPER, x, y, w + 2 * POUR_CLEARANCE_MM, h + 2 * POUR_CLEARANCE_MM, angle, corner, true);
    }
    painter.strokes(COPPER, art.traces, 6, { keep: onTop });
    for (const pad of pads) painter.pad(COPPER, ...pad);
  }
  if (face?.moreCopper) painter.ink(COPPER, face.moreCopper);
  painter.strokes(COPPER, vias, STROKE_NUMBERS);

  // Vias stay under the mask, as board houses make them unless asked.
  if (face?.maskOpenings) painter.ink(MASK_OPENING, face.maskOpenings);
  else if (face?.copper) openOverInkPads(painter, face.copper, art.vias);
  else for (const pad of pads) painter.openMask(...pad);

  if (face?.silk) painter.ink(SILK, face.silk);
  else paintStandInSilk(painter, d, !imported);

  paintDeviceCopper(painter, d, !imported && d.hasAntenna !== false);
  // The plated ring of a hole the file has no drawing of shows just past its screw's head.
  if (!face) d.screws.forEach((screw, i) => {
    const head = screwHeads[i];
    if (head === null) return;
    for (const channel of [COPPER, MASK_OPENING]) painter.pad(channel, screw.xMm, screw.yMm, 2 * head + 2.3, 2 * head + 2.3, 0, Infinity);
  });
  painter.holes(face ? face.holes : viasAsStrokes(art.vias, 3));
}

/** The copper the device itself carries, bare of mask: the bench's patch antenna, the pour set round it, and the named
 *  power and signal traces, which are things to grab. On a board from a file the patch only stands in for the antenna
 *  the file already draws, so it has no metal here; the Radio view outlines it. */
function paintDeviceCopper(painter: FacePainter, d: Device, hasPatch: boolean): void {
  const a = d.antenna;
  const rect = (channel: Channel, growMm: number, cut = false) => painter.pad(channel, a.xMm + a.lMm / 2, a.yMm + a.wMm / 2, a.lMm + 2 * growMm, a.wMm + 2 * growMm, 0, 0, cut);
  if (hasPatch) {
    const gapMm = d.antennaPour ? Math.max(0, d.antennaPour.gapMm) : null;
    if (gapMm !== null) { rect(POUR, gapMm + POUR_REACH_MM); rect(MASK_OPENING, gapMm + POUR_REACH_MM); }
    rect(COPPER, gapMm ?? PATCH_KEEP_OUT_MM, true);
    rect(MASK_OPENING, gapMm ?? PATCH_KEEP_OUT_MM, true);
  }
  for (const trace of d.traces ?? []) {
    const points = tracePath(d, trace);
    if (!points) continue;
    painter.path(COPPER, points, trace.wMm + 2 * POUR_CLEARANCE_MM, true);
    for (const channel of [COPPER, MASK_OPENING]) painter.path(channel, points, trace.wMm);
  }
  if (hasPatch) for (const channel of [COPPER, MASK_OPENING]) rect(channel, 0);
}
/** How far the pour by the patch reaches past its gap, and how far the bench's own copper keeps from a patch with none, mm. */
export const POUR_REACH_MM = 7;
const PATCH_KEEP_OUT_MM = 2.5;

/** The lettering a board gets when its file has no silkscreen: each part's corners and reference, and on the bench's
 *  own board the names of its antenna and itself. */
const DESIGNATOR: Record<string, string> = { chip: 'U', regulator: 'U', battery: 'BT', connector: 'J' };
const REFERENCE = /^(U|IC|J|P|CN|USB|D|Q|L|BT|FAN|SW|Y|M|LED)\d+_*$/i;
function paintStandInSilk(painter: FacePainter, d: Device, benchsOwn: boolean): void {
  const count: Record<string, number> = {};
  for (const p of d.parts) {
    if (p.underside) continue;
    const letter = DESIGNATOR[p.kind] ?? 'U';
    count[letter] = (count[letter] ?? 0) + 1;
    // Full size round a 6 mm part, smaller round a smaller one, so a crowd of small parts keeps its lettering apart.
    const scale = Math.min(1, Math.max(0.35, Math.min(p.wMm, p.dMm) / 6)), PEN_MM = 0.2 * Math.max(0.6, scale), OUT_MM = 0.9 * scale, TICK_MM = 1.2 * scale;
    const x0 = p.xMm - OUT_MM, x1 = p.xMm + p.wMm + OUT_MM, y0 = p.yMm - OUT_MM, y1 = p.yMm + p.dMm + OUT_MM;
    if (p.kind === 'battery') painter.path(SILK, Array.from({ length: 65 }, (_, k) => [(x0 + x1) / 2 + (p.wMm / 2 + 2.2) * Math.cos((k * Math.PI) / 32), (y0 + y1) / 2 + (p.wMm / 2 + 2.2) * Math.sin((k * Math.PI) / 32)] as const), PEN_MM);
    else for (const [x, y, inX, inY] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) painter.path(SILK, [[x + inX * TICK_MM, y], [x, y], [x, y + inY * TICK_MM]], PEN_MM);
    // An imported part keeps the reference its board file gave it; the demo's parts are numbered by kind.
    painter.lettering(REFERENCE.test(p.id) ? p.id.replace(/_+$/, '').toUpperCase() : `${letter}${count[letter]}`, x0, y1 + 0.4 * scale, 1.9 * scale, 'left');
  }
  if (!benchsOwn) return;
  if (d.hasAntenna !== false) painter.lettering('ANT1  2.4 GHz', d.antenna.xMm, d.antenna.yMm + d.antenna.wMm + 0.9, 1.9, 'left');
  painter.lettering(d.name ?? 'NobuRF  SENSOR-1  REV A', d.board.lengthMm - 8, 2.2, 2.3, 'right');
}

function mulberry(seed: number) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Copper for the built-in demo board: buses between its parts (front), a few return paths (back), pads and stitching vias. */
function demoArt(d: Device): BoardArt {
  const traces: number[] = [], vias: number[] = [], pads: number[] = [];
  const byId = (id: string) => d.parts.find((p) => p.id === id);
  const mid = (p: Device['parts'][number]) => [p.xMm + p.wMm / 2, p.yMm + p.dMm / 2];
  // A bus of n tracks from part p to part q: out, a 45° jog, in; the jog's ends get a via on back-layer runs.
  const bus = (pid: string, qid: string, n: number, pitch: number, w: number, back: 0 | 1) => {
    const p = byId(pid), q = byId(qid);
    if (!p || !q) return;
    const [x0, y0] = mid(p), [x1, y1] = mid(q);
    for (let k = 0; k < n; k++) {
      const off = (k - (n - 1) / 2) * pitch;
      const dx = x1 - x0, dy = y1 - y0, diag = Math.min(Math.abs(dx), Math.abs(dy)) * 0.6;
      const mx = x0 + Math.sign(dx) * (Math.abs(dx) - diag) * 0.5;
      const pts = [[x0, y0 + off], [mx, y0 + off], [mx + Math.sign(dx) * diag, y0 + off + Math.sign(dy) * diag], [x1, y1 + off * 0.6]];
      for (let i = 0; i + 1 < pts.length; i++) traces.push(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, back);
      if (back) for (const [x, y] of [pts[0], pts[pts.length - 1]]) vias.push(x, y, 0.7, 0.3);
    }
  };
  // Signal buses are drawing only; the power and RF traces are the device's own (traces.ts), which the physics reads.
  bus('mcu', 'usb', 4, 0.7, 0.25, 0);
  bus('mcu', 'bat', 2, 1.1, 0.3, 1);
  bus('usb', 'bat', 2, 1.6, 0.4, 1);
  // Short fan-out stubs with vias around the chip.
  const mcu = byId('mcu');
  if (mcu) for (let k = 0; k < 6; k++) {
    const up = k % 2 === 0, x = mcu.xMm + 1 + (k * (mcu.wMm - 2)) / 5, y0 = up ? mcu.yMm + mcu.dMm + 0.6 : mcu.yMm - 0.6, y1 = up ? y0 + 2.6 : y0 - 2.6;
    traces.push(x, y0, x + (up ? 1.2 : -1.2), y1, 0.25, 0);
    vias.push(x + (up ? 1.2 : -1.2), y1, 0.6, 0.25);
  }
  // A pad under each of a chip's pins, in its footprint (part_solids.ts draws the pins there).
  for (const shape of partShapes(d, undefined).values()) for (const l of shape.leads) pads.push((l.x0 + l.x1) / 2, (l.y0 + l.y1) / 2, l.x1 - l.x0, l.y1 - l.y0 + 0.14, 0, 0);
  // Stitching vias over the ground pour, off the patch and the parts.
  const a = d.antenna, L = d.board.lengthMm, W = d.board.widthMm;
  const rnd = mulberry(11);
  for (let k = 0; k < 120 && vias.length < 4 * 90; k++) {
    const x = 2 + rnd() * (L - 4), y = 2 + rnd() * (W - 4);
    if (d.hasAntenna !== false && x > a.xMm - 3 && x < a.xMm + a.lMm + 3 && y > a.yMm - 3 && y < a.yMm + a.wMm + 3) continue;
    if (d.parts.some((p) => x > p.xMm - 1.5 && x < p.xMm + p.wMm + 1.5 && y > p.yMm - 1.5 && y < p.yMm + p.dMm + 1.5)) continue;
    vias.push(x, y, 0.72, 0.3);
  }
  return { traces: new Float32Array(traces), vias: new Float32Array(vias), pads: new Float32Array(pads), pours: [] };
}
