/**
 * A KiCad board (.kicad_pcb, KiCad 5 and later) read into the bench's Device: the
 * board outline from Edge.Cuts, thickness and copper layer count, every
 * footprint as a part sized from its pads (or courtyard), mounting holes as
 * screws, and the patch kept on the board. Parts' power is a guess from the
 * reference and value; the screen says so and lets the person change it.
 */
import { isGroundNet } from '../feed_parts';
import { MAX_FEED_PARTS, namesInWords, type CopperSide, type Device } from './device';
import {
  buildDevice, classify, emptyBox, emptyDesign, growBox, okBox, placeBox, reportLines,
  type ArtBuilder, type BoardDesign, type DesignAntenna, type DesignFeedPart, type DesignPad, type ImportReport, type SizeFrom,
} from './formats/board_design';
import { isPinOne, InkBuilder, ROUND, ShapeBudget, STROKE_NUMBERS, type FaceBuilder } from './formats/board_ink';
import { drawLettering, MAX_LETTERS } from './formats/stroke_letters';

export { boardArt, classify, MAX_BOARD_AREA_MM2, MAX_BOARD_MM, registerBoardArt, type BoardArt } from './formats/board_design';

type SExpr = string | SExpr[];

/** Parse KiCad's s-expression text. Strings keep their quotes off. */
export function parseSExpr(text: string): SExpr {
  let i = 0;
  const stack: SExpr[][] = [[]];
  while (i < text.length) {
    const c = text[i];
    if (c === '(') { const l: SExpr[] = []; stack[stack.length - 1].push(l); stack.push(l); i++; }
    else if (c === ')') { stack.pop(); if (!stack.length) throw new Error('kicad: unbalanced parentheses'); i++; }
    else if (c === '"') {
      let j = i + 1, s = '';
      while (j < text.length && text[j] !== '"') { if (text[j] === '\\') { j++; s += text[j] === 'n' ? '\n' : text[j]; } else s += text[j]; j++; }
      stack[stack.length - 1].push(s);
      i = j + 1;
    } else if (/\s/.test(c)) i++;
    else {
      let j = i;
      while (j < text.length && !/[\s()]/.test(text[j])) j++;
      stack[stack.length - 1].push(text.slice(i, j));
      i = j;
    }
  }
  if (stack.length !== 1) throw new Error('kicad: unbalanced parentheses');
  const top = stack[0][0];
  if (!Array.isArray(top)) throw new Error('kicad: not an s-expression');
  return top;
}

const isList = (x: SExpr): x is SExpr[] => Array.isArray(x);
const head = (x: SExpr) => (isList(x) && typeof x[0] === 'string' ? x[0] : '');
const kids = (x: SExpr, name: string) => (isList(x) ? x.filter((k) => head(k) === name) as SExpr[][] : []);
const kid = (x: SExpr, name: string) => kids(x, name)[0];
const num = (x: SExpr | undefined) => (typeof x === 'string' ? Number(x) : NaN);

/** The reference (R1, U3) and value of a footprint, from KiCad 8+ properties or KiCad 6/7 fp_text. */
function refValue(fp: SExpr[]): { ref: string; value: string } {
  let ref = '', value = '';
  for (const p of kids(fp, 'property')) { if (p[1] === 'Reference') ref = String(p[2]); if (p[1] === 'Value') value = String(p[2]); }
  for (const t of kids(fp, 'fp_text')) { if (t[1] === 'reference') ref ||= String(t[2]); if (t[1] === 'value') value ||= String(t[2]); }
  return { ref, value };
}

/**
 * Points on a KiCad arc (gr_arc, fp_arc), in the file's coordinates. KiCad 6 and later write the arc's start, middle and
 * end; corner arcs on a rounded outline or courtyard stay within a hair of those three. KiCad 5 wrote the center as
 * start, the arc's first point as end, and the sweep in degrees (positive turns clockwise on the page, y down), so the
 * arc is walked in steps: a half-round end of a board bulges a whole radius past its two ends.
 */
function arcPoints(g: SExpr[]): Array<[number, number]> {
  const start = kid(g, 'start'), mid = kid(g, 'mid'), end = kid(g, 'end'), angle = kid(g, 'angle');
  if (!start || !end) return [];
  if (mid || !angle) return [start, ...(mid ? [mid] : []), end].map((p) => [num(p[1]), num(p[2])]);
  const cx = num(start[1]), cy = num(start[2]), dx = num(end[1]) - cx, dy = num(end[2]) - cy;
  const sweep = (num(angle[1]) * Math.PI) / 180, steps = 36;
  return Array.from({ length: steps + 1 }, (_, k) => {
    const c = Math.cos((sweep * k) / steps), s = Math.sin((sweep * k) / steps);
    return [cx + dx * c - dy * s, cy + dx * s + dy * c];
  });
}

export interface KicadImport { device: Device; notes: string[]; report: ImportReport }

/** KiCad's page has y running down; the design's runs up. */
const up = (x: number, y: number) => ({ x, y: -y });

/** A .kicad_pcb as a BoardDesign: outline, thickness, layers, footprints sized from courtyard or pads, copper. */
export function kicadDesign(text: string): BoardDesign {
  const pcb = parseSExpr(text);
  if (head(pcb) !== 'kicad_pcb') throw new Error('This is not a KiCad board file (.kicad_pcb)');
  const design = emptyDesign('KiCad board');
  const t = num(kid(kid(pcb, 'general') ?? [], 'thickness')?.[1]);
  design.thicknessMm = Number.isFinite(t) && t > 0 ? t : null;
  const copper = (kid(pcb, 'layers') ?? []).filter((l) => isList(l) && /\.Cu$/.test(String(l[1]))).length;
  design.copperLayers = copper || null;
  if (design.thicknessMm !== null && copper) design.read.push(`Stackup: ${design.thicknessMm} mm thick, ${copper} copper layers.`);

  // Outline: every Edge.Cuts line, rect, arc and polygon point.
  const edge = emptyBox();
  const grow = (x: number, y: number) => { const p = up(x, y); growBox(edge, p.x, p.y); };
  for (const g of (pcb as SExpr[]).filter(isList)) {
    if (!/^gr_(line|rect|arc|poly|circle)$/.test(head(g)) || kid(g, 'layer')?.[1] !== 'Edge.Cuts') continue;
    if (head(g) === 'gr_arc') for (const [x, y] of arcPoints(g)) grow(x, y);
    else for (const k of ['start', 'end']) { const p = kid(g, k); if (p) grow(num(p[1]), num(p[2])); }
    for (const xy of kids(kid(g, 'pts') ?? [], 'xy')) grow(num(xy[1]), num(xy[2]));
    if (head(g) === 'gr_circle') { const c = kid(g, 'center'), e = kid(g, 'end'); if (c && e) { const r = Math.hypot(num(e[1]) - num(c[1]), num(e[2]) - num(c[2])); grow(num(c[1]) - r, num(c[2]) - r); grow(num(c[1]) + r, num(c[2]) + r); } }
  }
  if (okBox(edge)) { design.outline = edge; design.read.push('Board outline: from Edge.Cuts.'); }

  const footprints = kids(pcb, 'footprint').concat(kids(pcb, 'module'));
  let unsized = 0;
  for (const fp of footprints) {
    const lib = String(fp[1] ?? '');
    const { ref, value } = refValue(fp);
    const at = kid(fp, 'at');
    const ax = num(at?.[1]), ay = num(at?.[2]), rot = num(at?.[3]) || 0;
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
    const c = classify(ref, value, lib);
    const center = up(ax, ay);
    if (c.kind === 'hole') { design.mounts.push(center); continue; }
    if (c.kind === 'antenna') { design.antennas.push(antennaFootprint(fp, ref, value, lib)); continue; }
    // Size from the courtyard if drawn, else from the pads (centers plus half their size), in the footprint's frame.
    const local = emptyBox();
    for (const g of (fp as SExpr[]).filter(isList)) {
      if (!/^fp_(line|rect|poly|arc|circle)$/.test(head(g)) || !/CrtYd/.test(String(kid(g, 'layer')?.[1] ?? ''))) continue;
      if (head(g) === 'fp_circle') {
        const c = kid(g, 'center'), e = kid(g, 'end');
        if (c && e) { const r = Math.hypot(num(e[1]) - num(c[1]), num(e[2]) - num(c[2])); growBox(local, num(c[1]) - r, -num(c[2]) - r); growBox(local, num(c[1]) + r, -num(c[2]) + r); }
        continue;
      }
      if (head(g) === 'fp_arc') { for (const [x, y] of arcPoints(g)) growBox(local, x, -y); continue; }
      for (const k of ['start', 'end']) { const p = kid(g, k); if (p) growBox(local, num(p[1]), -num(p[2])); }
      for (const xy of kids(kid(g, 'pts') ?? [], 'xy')) growBox(local, num(xy[1]), -num(xy[2]));
    }
    let sizeFrom: SizeFrom = 'courtyard';
    if (!okBox(local)) {
      sizeFrom = 'pads';
      for (const pad of kids(fp, 'pad')) {
        const pa = kid(pad, 'at'), sz = kid(pad, 'size');
        if (!pa || !sz) continue;
        const hx = num(sz[1]) / 2, hy = num(sz[2]) / 2;
        growBox(local, num(pa[1]) - hx, -num(pa[2]) - hy); growBox(local, num(pa[1]) + hx, -num(pa[2]) + hy);
      }
    }
    if (!okBox(local)) { if (c.kind !== 'skip') unsized++; continue; }
    // KiCad turns footprints counterclockwise on screen; with y up that is an ordinary counterclockwise turn.
    design.parts.push({ ref, value, pkg: lib, box: placeBox(local, center.x, center.y, rot), sizeFrom, bottom: /^B\./.test(String(kid(fp, 'layer')?.[1] ?? '')), ...((kid(fp, 'attr') ?? []).includes('dnp') ? { notFitted: true as const } : {}) });
  }
  for (const antenna of design.antennas) antenna.feedParts = feedPartsOf(antenna, footprints);
  if (unsized) design.skipped.push(`${unsized} footprint${unsized === 1 ? '' : 's'} with neither courtyard nor pads, so nothing to size ${unsized === 1 ? 'it' : 'them'} by.`);
  const depths = innerCopperDepths(pcb, design.thicknessMm ?? 1.6);
  copperArt(pcb, footprints, design.art, depths);
  if (!design.art.empty) design.read.push('Copper: tracks, vias, pads and filled zones, drawn on the board.');
  const { noLetterFor, textBoxes, isCutShort } = faceArt(pcb, footprints, design.art.face);
  if (isCutShort) design.skipped.push('Lettering: more on this board than Live draws (100,000 characters), so some of it is left out.');
  if (textBoxes) design.skipped.push(`Text boxes printed on the board: ${textBoxes}, left out.`);
  if (noLetterFor.length) design.skipped.push(`Characters printed on the board with no letter here: ${noLetterFor.join(' ')}, left as gaps.`);
  const innerLayers = [...new Set(design.art.innerPours.map((p) => p.layer))];
  if (innerLayers.length) {
    const at = innerLayers.map((l) => `${l} ${depths.get(l)!.depthMm.toFixed(2)} mm`).join(', ');
    if (depths.get(innerLayers[0])!.guessed) design.guessed.push(`Inner copper depth: the file has no stackup, so its inner layers are taken as spread evenly through the board (${at} under the front copper). The antenna's solve uses an inner ground at that depth.`);
    else design.read.push(`Inner copper: filled zones on ${namesInWords(innerLayers)}, at the stackup's depths (${at} under the front copper), kept for the antenna's solve.`);
  }
  design.title = String(kid(kid(pcb, 'title_block') ?? [], 'title')?.[1] ?? '').trim() || undefined;
  return design;
}

/**
 * An antenna footprint: its pads as the file names and wires them, and the box round its pads and its own copper
 * (a printed antenna's meander is footprint copper, not a pad).
 */
function antennaFootprint(fp: SExpr[], ref: string, value: string, lib: string): DesignAntenna {
  const onPage = footprintOnPage(fp)!;
  const box = emptyBox();
  const grow = (lx: number, ly: number) => { const p = up(...onPage(lx, ly)); growBox(box, p.x, p.y); };
  const pads: DesignPad[] = [];
  for (const pad of kids(fp, 'pad')) {
    const placed = designPad(pad, onPage);
    if (!placed) continue;
    const pa = kid(pad, 'at')!, w = placed.wMm, h = placed.hMm, hole = up(...onPage(num(pa[1]), num(pa[2])));
    for (const [dx, dy] of [[-w / 2, -h / 2], [w / 2, h / 2]]) { const p = up(...onPage(num(pa[1]) + dx, num(pa[2]) + dy)); growBox(box, p.x + placed.x - hole.x, p.y + placed.y - hole.y); }
    pads.push(placed);
  }
  // Printed copper: a custom pad's shapes, footprint copper drawings, or copper pads with no number, which is how some
  // footprints lay a meander out (Electronut Labs' Bluey draws TI's SWRA117D so). A chip antenna's or a connector's
  // copper pads are all numbered.
  let drawsCopper = kids(fp, 'pad').some((pad) => (kid(pad, 'primitives') ?? []).length > 1 || (String(pad[1] ?? '') === '' && padSide(pad) !== null));
  for (const g of (fp as SExpr[]).filter(isList)) {
    if (!/^fp_/.test(head(g)) || !outerSide(kid(g, 'layer')?.[1])) continue;
    drawsCopper = true;
    for (const [x, y] of copperShape(g)?.outline ?? []) grow(x, y);
    for (const k of ['start', 'end']) { const q = kid(g, k); if (q) grow(num(q[1]), num(q[2])); }
  }
  if (!okBox(box)) { const p = up(...onPage(0, 0)); growBox(box, p.x - 0.5, p.y - 0.5); growBox(box, p.x + 0.5, p.y + 0.5); }
  return { ref, value, pkg: lib, box, pads, drawsCopper };
}

/** A footprint's pad as the file names and wires it, placed on the board (mm, y up), or null for a pad with no copper. */
function designPad(pad: SExpr[], onPage: (lx: number, ly: number) => [number, number]): DesignPad | null {
  const pa = kid(pad, 'at'), sz = kid(pad, 'size'), side = padSide(pad);
  if (!pa || !sz || !side) return null;
  const net = kid(pad, 'net');
  const [cx, cy] = onPage(num(pa[1]), num(pa[2])), [ox, oy] = turnOnPage(...shapeOffset(pad), num(pa[3]) || 0), p = up(cx + ox, cy + oy);
  return { name: String(pad[1] ?? ''), net: net ? String(net[net.length - 1]) : '', x: p.x, y: p.y, wMm: num(sz[1]), hMm: num(sz[2]), angleRad: ((num(pa[3]) || 0) * Math.PI) / 180, round: /^(circle|oval)$/.test(String(pad[3] ?? '')), side };
}

/** Nets the walk along an antenna's feed reads at most: the antenna, a jumper or two, the parts, the chip's pin. */
const MAX_FEED_NETS = 8;

/**
 * The parts on an antenna's feed: from the feed pad's net, every footprint with a pad on a net reached so far. A
 * two-pad part on two nets leads on to its other net unless that is ground (a shunt part); a bigger part (the radio
 * chip, a connector) ends the walk there and keeps only its pads on the feed's nets. Values and not-fitted marks are
 * kept as the file writes them; what they mean is for the solve to read (feed_parts.ts).
 */
function feedPartsOf(antenna: DesignAntenna, footprints: SExpr[][]): DesignFeedPart[] {
  const feedNets = (antenna.pads ?? []).map((p) => p.net).filter((n) => n.trim() && !isGroundNet(n));
  if (feedNets.length !== 1) return [];
  const placedPads = (fp: SExpr[]) => { const onPage = footprintOnPage(fp); return onPage ? kids(fp, 'pad').map((pad) => designPad(pad, onPage)).filter((p): p is DesignPad => p !== null) : []; };
  const padsOf = new Map<SExpr[], DesignPad[]>();
  const nets = [feedNets[0]], found: DesignFeedPart[] = [], seen = new Set<SExpr[]>();
  for (let k = 0; k < nets.length && k < MAX_FEED_NETS && found.length < MAX_FEED_PARTS; k++) {
    const net = nets[k];
    for (const fp of footprints) {
      const { ref, value } = refValue(fp);
      if (seen.has(fp) || ref === antenna.ref) continue;
      if (!padsOf.has(fp)) padsOf.set(fp, placedPads(fp));
      const pads = padsOf.get(fp)!;
      if (!pads.some((p) => p.net === net)) continue;
      seen.add(fp);
      const onNets = [...new Set(pads.map((p) => p.net).filter((n) => n.trim()))];
      const twoPad = pads.length === 2 && onNets.length === 2;
      const attr = (kid(fp, 'attr') ?? []).slice(1).map(String);
      found.push({ ref, value, pkg: String(fp[1] ?? ''), dnp: attr.includes('dnp'), padCount: pads.length, pads: twoPad ? pads : pads.filter((p) => p.net === net) });
      if (twoPad) for (const n of onNets) if (!nets.includes(n) && !isGroundNet(n)) nets.push(n);
      if (found.length >= MAX_FEED_PARTS) break;
    }
  }
  return found;
}

/**
 * Read a .kicad_pcb into a Device built on `base` (whose patch antenna, vents,
 * case and air settings are kept). Small passives (R, C) are skipped; they
 * neither heat nor block the air at this scale.
 */
export function importKicad(text: string, base: Device): KicadImport {
  const { device, report } = buildDevice(kicadDesign(text), base);
  return { device, notes: reportLines(report), report };
}

/** An inner copper layer's name (In1.Cu ... In30.Cu) and its place from the top (1 for In1.Cu), or null for any other. */
const innerLayerIndex = (layer: SExpr | undefined) => { const m = typeof layer === 'string' ? /^In(\d+)\.Cu$/.exec(layer) : null; return m ? Number(m[1]) : null; };

/**
 * How far each inner copper layer sits under the front copper, middle to middle, mm: from the file's (stackup), which
 * KiCad 6 and later write; a KiCad 5 file has none, so its inner layers are taken as spread evenly through the board,
 * and said to be guessed.
 */
function innerCopperDepths(pcb: SExpr, boardMm: number): Map<string, { depthMm: number; guessed: boolean }> {
  const copper = (kid(pcb, 'layers') ?? []).filter((l) => isList(l) && /\.Cu$/.test(String(l[1]))).map((l) => String((l as SExpr[])[1]));
  const inner = copper.filter((l) => innerLayerIndex(l) !== null);
  const depths = new Map<string, { depthMm: number; guessed: boolean }>();
  const stack = kids(kid(kid(pcb, 'setup') ?? [], 'stackup') ?? [], 'layer');
  // Each stackup layer's thickness from the top; copper's middle is where its sheet sits.
  let fromTop = 0, front: number | null = null;
  const middles = new Map<string, number>();
  for (const layer of stack) {
    // A dielectric with sublayers (addsublayer) writes one (thickness) per sublayer.
    const thick = kids(layer, 'thickness').reduce((sum, t) => sum + num(t[1]), 0) || NaN, type = String(kid(layer, 'type')?.[1] ?? '');
    if (!Number.isFinite(thick)) { if (type === 'copper' || /core|prepreg/.test(type)) { middles.clear(); break; } continue; }
    if (type === 'copper') { middles.set(String(layer[1]), fromTop + thick / 2); if (layer[1] === 'F.Cu') front = fromTop + thick / 2; }
    fromTop += thick;
  }
  const fromStack = front !== null && inner.every((l) => middles.has(l));
  inner.forEach((l) => depths.set(l, fromStack
    ? { depthMm: middles.get(l)! - front!, guessed: false }
    : { depthMm: (boardMm * innerLayerIndex(l)!) / Math.max(1, copper.length - 1), guessed: true }));
  return depths;
}

/** Which outer copper a KiCad layer name is: F.Cu front, B.Cu back; inner layers (In1.Cu) and the rest are neither. */
function outerSide(layer: SExpr | undefined): 'front' | 'back' | null {
  return layer === 'F.Cu' ? 'front' : layer === 'B.Cu' ? 'back' : null;
}

/** A pad's outer copper from its layer list: "*.Cu" and "F&B.Cu" are both sides. A bare hole (np_thru_hole) has none. */
function padSide(pad: SExpr[]): CopperSide | null {
  if (pad[2] === 'np_thru_hole') return null;
  const layers = (kid(pad, 'layers') ?? []).slice(1).map(String);
  const front = layers.some((l) => l === 'F.Cu' || l === '*.Cu' || l === 'F&B.Cu');
  const back = layers.some((l) => l === 'B.Cu' || l === '*.Cu' || l === 'F&B.Cu');
  return front && back ? 'both' : front ? 'front' : back ? 'back' : null;
}

/** Where a pad's copper sits from its hole, in the pad's own turn: KiCad keeps it with the drill, (drill 0.8 (offset 0 0.4)). */
function shapeOffset(pad: SExpr[]): [number, number] {
  const offset = kid(kid(pad, 'drill') ?? [], 'offset');
  return [num(offset?.[1]) || 0, num(offset?.[2]) || 0];
}

/** A drawn line's copper width: KiCad 5 and 6 write (width w), KiCad 7 and later (stroke (width w) ...); fallbackMm when the file gives none or zero. */
const drawnWidth = (g: SExpr[], fallbackMm = 0.1) => num(kid(g, 'width')?.[1] ?? kid(kid(g, 'stroke') ?? [], 'width')?.[1]) || fallbackMm;

/** Turn (x, y) by deg the way KiCad turns footprints and pads on its page (counterclockwise on screen, y down). */
function turnOnPage(x: number, y: number, deg: number): [number, number] {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [x * c + y * s, -x * s + y * c];
}

/** A footprint's local coordinates on KiCad's page (y down), or null when the footprint has no place. */
function footprintOnPage(fp: SExpr[]): ((lx: number, ly: number) => [number, number]) | null {
  const at = kid(fp, 'at');
  const ax = num(at?.[1]), ay = num(at?.[2]), rot = num(at?.[3]) || 0;
  if (!Number.isFinite(ax) || !Number.isFinite(ay)) return null;
  return (lx, ly) => { const [tx, ty] = turnOnPage(lx, ly, rot); return [ax + tx, ay + ty]; };
}

/**
 * A drawn copper shape (fp_poly, fp_rect, fp_circle, or a custom pad's gr_poly, gr_rect, gr_circle) as a closed outline
 * in local page coordinates, and whether it is filled: KiCad 6 and later say so ((fill solid), (fill yes), (fill none));
 * KiCad 5 filled every polygon and left rectangles and circles as outlines.
 */
function copperShape(g: SExpr[]): { outline: Array<[number, number]>; filled: boolean } | null {
  const h = head(g).replace(/^(fp|gr)_/, '');
  const fill = kid(g, 'fill')?.[1];
  const filled = fill === undefined ? h === 'poly' : fill === 'solid' || fill === 'yes';
  if (h === 'poly') { const pts = kids(kid(g, 'pts') ?? [], 'xy').map((xy): [number, number] => [num(xy[1]), num(xy[2])]); return pts.length >= 3 ? { outline: pts, filled } : null; }
  if (h === 'rect') { const a = kid(g, 'start'), b = kid(g, 'end'); if (!a || !b) return null; const [x0, y0, x1, y1] = [num(a[1]), num(a[2]), num(b[1]), num(b[2])]; return { outline: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], filled }; }
  if (h === 'circle') {
    const c = kid(g, 'center'), e = kid(g, 'end');
    if (!c || !e) return null;
    const cx = num(c[1]), cy = num(c[2]), r = Math.hypot(num(e[1]) - cx, num(e[2]) - cy);
    return { outline: Array.from({ length: 24 }, (_, k): [number, number] => [cx + r * Math.cos((k * Math.PI) / 12), cy + r * Math.sin((k * Math.PI) / 12)]), filled };
  }
  return null;
}

/** A copper shape into the board's copper: a filled one as a pour, an outline as tracks of its stroke width. */
function drawCopperShape(g: SExpr[], out: ArtBuilder, back: boolean, place: (x: number, y: number) => { x: number; y: number }): void {
  const shape = copperShape(g);
  if (!shape) return;
  const pts = shape.outline.map(([x, y]) => place(x, y));
  if (shape.filled) { out.pour(pts.flatMap((q) => [q.x, q.y]), back); return; }
  const w = drawnWidth(g);
  for (let k = 0; k < pts.length; k++) { const a = pts[k], b = pts[(k + 1) % pts.length]; out.trace(a.x, a.y, b.x, b.y, w, back); }
}

/**
 * The copper a person would see on the board's two outer layers, in bench mm: tracks, vias, pads (with their sides),
 * filled zones, and the copper a footprint draws itself (a printed antenna's meander, a custom pad's shape). Of the
 * inner layers only filled zones are kept, with their net and depth (an inner ground under a printed antenna's feed is
 * what it is fed against); their tracks and pads are left out.
 */
function copperArt(pcb: SExpr, footprints: SExpr[][], out: ArtBuilder, depths: Map<string, { depthMm: number; guessed: boolean }>): void {
  const track = (a: SExpr[] | undefined, b: SExpr[] | undefined, w: number, back: boolean, place: (x: number, y: number) => { x: number; y: number } = up) => {
    if (!a || !b) return;
    const p = place(num(a[1]), num(a[2])), q = place(num(b[1]), num(b[2]));
    out.trace(p.x, p.y, q.x, q.y, w, back);
  };
  for (const g of (pcb as SExpr[]).filter(isList)) {
    const h = head(g), side = outerSide(kid(g, 'layer')?.[1]), w = drawnWidth(g, 0.25);
    if (h === 'segment' && side) track(kid(g, 'start'), kid(g, 'end'), w, side === 'back');
    else if (h === 'arc' && side) { track(kid(g, 'start'), kid(g, 'mid'), w, side === 'back'); track(kid(g, 'mid'), kid(g, 'end'), w, side === 'back'); }
    else if (h === 'via') {
      const at = kid(g, 'at');
      if (!at) continue;
      const p = up(num(at[1]), num(at[2]));
      const dia = num(kid(g, 'size')?.[1]) || 0.8, drill = num(kid(g, 'drill')?.[1]) || dia / 2;
      out.via(p.x, p.y, dia, drill);
    }
  }
  for (const fp of footprints) {
    const onPage = footprintOnPage(fp);
    if (!onPage) continue;
    const place = (lx: number, ly: number) => up(...onPage(lx, ly));
    for (const pad of kids(fp, 'pad')) {
      const pa = kid(pad, 'at'), sz = kid(pad, 'size'), side = padSide(pad);
      if (!pa || !sz || !side) continue;
      const padDeg = num(pa[3]) || 0;
      const [cx, cy] = onPage(num(pa[1]), num(pa[2]));
      // A custom pad's shape is its primitives, drawn round the pad's anchor and turned with the pad.
      const [ox, oy] = shapeOffset(pad);
      const onPad = (x: number, y: number) => { const [tx, ty] = turnOnPage(ox + x, oy + y, padDeg); return up(cx + tx, cy + ty); };
      const p = onPad(0, 0);
      // KiCad writes a pad's angle on the page, footprint turn included, counterclockwise; with y up it stays counterclockwise.
      const shape = String(pad[3] ?? '');
      out.pad(p.x, p.y, num(sz[1]), num(sz[2]), (padDeg * Math.PI) / 180, shape === 'circle' || shape === 'oval', side);
      for (const g of kid(pad, 'primitives')?.filter(isList) ?? []) {
        for (const copperSide of side === 'both' ? ['front', 'back'] as const : [side]) {
          if (head(g) === 'gr_line') track(kid(g, 'start'), kid(g, 'end'), drawnWidth(g), copperSide === 'back', onPad);
          drawCopperShape(g, out, copperSide === 'back', onPad);
        }
      }
    }
    for (const g of (fp as SExpr[]).filter(isList)) {
      const side = outerSide(kid(g, 'layer')?.[1]);
      if (!side || !/^fp_/.test(head(g))) continue;
      if (head(g) === 'fp_line') { track(kid(g, 'start'), kid(g, 'end'), drawnWidth(g), side === 'back', place); continue; }
      if (head(g) === 'fp_arc') { const pts = arcPoints(g); for (let k = 1; k < pts.length; k++) { const a = place(...pts[k - 1]), b = place(...pts[k]); out.trace(a.x, a.y, b.x, b.y, drawnWidth(g), side === 'back'); } continue; }
      drawCopperShape(g, out, side === 'back', place);
    }
  }
  for (const z of kids(pcb, 'zone')) {
    // KiCad 5 to 9 write the net's name as (net_name "GND"); a zone on no net has "".
    const net = String(kid(z, 'net_name')?.[1] ?? '');
    for (const fill of kids(z, 'filled_polygon')) {
      // KiCad 6 and later name each fill's layer; KiCad 5 writes one layer on the zone.
      const layer = (kid(fill, 'layer') ?? kid(z, 'layer'))?.[1];
      const side = outerSide(layer), depth = typeof layer === 'string' ? depths.get(layer) : undefined;
      if (!side && !depth) continue;
      const pts: number[] = [];
      for (const xy of kids(kid(fill, 'pts') ?? [], 'xy')) { const p = up(num(xy[1]), num(xy[2])); pts.push(p.x, p.y); }
      if (side) out.pour(pts, side === 'back');
      else out.innerPour({ pts, layer: String(layer), depthMm: depth!.depthMm, net, depthGuessed: depth!.guessed });
    }
  }
}

const isFrontSilk = (layer: SExpr | undefined) => layer === 'F.SilkS' || layer === 'F.Silkscreen';
/** KiCad's own pen width for lettering whose file gives none. */
const DEFAULT_PEN_MM = 0.15;

/** Whether an item is hidden: a bare `hide` (KiCad 7 and earlier) or (hide yes), on it or in its effects. */
function isHidden(item: SExpr[]): boolean {
  return [item, kid(item, 'effects') ?? []].some((l) => l.includes('hide') || (kid(l, 'hide') !== undefined && kid(l, 'hide')[1] !== 'no'));
}

/** A place in a footprint's or the board's own coordinates to KiCad's page (y down). */
type OnPage = (lx: number, ly: number) => [number, number];

/** A text item's letters into a layer, unless it is hidden. Returns the characters with no letter here. */
function lettering(ink: InkBuilder, item: SExpr[], text: string, onPage: OnPage, uprightInFootprint: boolean): string[] {
  const at = kid(item, 'at'), effects = kid(item, 'effects') ?? [], font = kid(effects, 'font') ?? [];
  if (!at || isHidden(item) || !text.trim()) return [];
  const size = kid(font, 'size'), justify = (kid(effects, 'justify') ?? []).map(String);
  // A footprint's text keeps the angle it has on the page, and KiCad turns it to read from below or the right.
  let degrees = (Number.isFinite(num(at[3])) ? num(at[3]) : 0) % 360;
  if (uprightInFootprint) { degrees %= 180; if (degrees > 90) degrees -= 180; else if (degrees <= -90) degrees += 180; }
  const p = up(...onPage(num(at[1]), num(at[2]))), heightMm = num(size?.[1]) || 1;
  const penMm = num(kid(font, 'thickness')?.[1]) || DEFAULT_PEN_MM, angleRad = (degrees * Math.PI) / 180, words = new InkBuilder();
  const noLetterFor = drawLettering(words, {
    text, x: 0, y: 0, angleRad: 0, heightMm, widthMm: num(size?.[2]) || heightMm, penMm,
    alongLine: justify.includes('left') ? 0 : justify.includes('right') ? 1 : 0.5, upLines: justify.includes('bottom') ? 0 : justify.includes('top') ? 1 : 0.5,
    mirrored: justify.includes('mirror'),
  });
  // Knockout text is cut out of a bar of ink that reaches a little past the letters.
  const isKnockout = kid(item, 'layer')?.includes('knockout') ?? false;
  if (isKnockout) {
    const box = emptyBox(), reachMm = penMm + heightMm / 5;
    for (const { strokes: s } of words.runs) for (let i = 0; i < s.length; i += STROKE_NUMBERS) { growBox(box, s[i], s[i + 1]); growBox(box, s[i + 2], s[i + 3]); }
    if (words.runs.length) { const [x, y] = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2], cos = Math.cos(angleRad), sin = Math.sin(angleRad); ink.pad(p.x + x * cos - y * sin, p.y + x * sin + y * cos, box.x1 - box.x0 + 2 * reachMm, box.y1 - box.y0 + 2 * reachMm, angleRad, 0); }
  }
  ink.place(words.runs, p.x, p.y, angleRad, false, isKnockout);
  return noLetterFor;
}
const isFootprintText = (g: SExpr[]) => head(g) === 'fp_text' || head(g) === 'property';
const isKeptUpright = (g: SExpr[]) => !g.includes('unlocked') && kid(g, 'unlocked')?.[1] !== 'yes';
type WordsFor = (name: string) => string | undefined;
/** Fills in ${NAME}; a name the file gives no words for stays as written, as KiCad prints it. null for more than a board's letters. */
function filledIn(text: string, wordsFor: WordsFor): string | null {
  let added = 0;
  const filled = text.replace(/\$\{([^{}]{1,100})\}/g, (asWritten, name: string) => { const by = wordsFor(name.toUpperCase()) ?? asWritten; added += by.length; return added > MAX_LETTERS ? '' : by; });
  return added > MAX_LETTERS ? null : filled;
}
/** What KiCad's text variables stand for on this board: its title block's lines, and the project's own, which newer files keep. */
function boardWords(pcb: SExpr): Map<string, string> {
  const words = new Map<string, string>(), title = kid(pcb, 'title_block') ?? [];
  for (const [name, item] of [['TITLE', 'title'], ['ISSUE_DATE', 'date'], ['REVISION', 'rev'], ['COMPANY', 'company']]) words.set(name, String(kid(title, item)?.[1] ?? ''));
  for (let k = 1; k <= 9; k++) words.set(`COMMENT${k}`, '');
  for (const comment of kids(title, 'comment')) words.set(`COMMENT${String(comment[1])}`, String(comment[2] ?? ''));
  for (const p of kids(pcb, 'property')) words.set(String(p[1]).toUpperCase(), String(p[2] ?? ''));
  return words;
}
/** The same on a footprint, whose reference, value and own fields come first. */
function footprintWords(fp: SExpr[], board: WordsFor): WordsFor {
  const { ref, value } = refValue(fp), words = new Map<string, string>();
  for (const p of kids(fp, 'property')) words.set(String(p[1]).toUpperCase(), String(p[2] ?? ''));
  words.set('REFERENCE', ref).set('VALUE', value);
  const own: WordsFor = (name) => words.get(name) ?? board(name);
  // KiCad 5's %R and %V, whose words may have names to fill in of their own.
  for (const [short, by] of [['%R', ref], ['%V', value]]) words.set(short, filledIn(by, own) ?? '');
  return own;
}

/**
 * The board's front face beyond its copper: the silkscreen (drawings and lettering of the board and its footprints),
 * the solder mask's openings, and every drilled hole. The board's own drawings and
 * lettering in copper go with it. Returns the characters the lettering has no letter for.
 */
function faceArt(pcb: SExpr, footprints: SExpr[][], face: FaceBuilder): { noLetterFor: string[]; textBoxes: number; isCutShort: boolean } {
  const silk = face.silk = new InkBuilder(), mask = face.maskOpenings = new InkBuilder(), copper = new InkBuilder(), corners: number[] = face.padCornersMm = [];
  face.hasEveryHole = true;
  const noLetterFor = new Set<string>(), letters = new ShapeBudget(MAX_LETTERS), boardsOwn = boardWords(pcb), onBoard: WordsFor = (name) => boardsOwn.get(name);
  let textBoxes = 0;
  const boardMaskMarginMm = num(kid(kid(pcb, 'setup') ?? [], 'pad_to_mask_clearance')?.[1]) || 0;
  const flat = (points: Array<[number, number]>, onPage: OnPage) => points.flatMap(([x, y]) => { const p = up(...onPage(x, y)); return [p.x, p.y]; });

  /** What is drawn on one of the front's layers. A footprint's own copper is in the BoardArt already (copperArt). */
  const inkOf = (g: SExpr[]) => { const layer = kid(g, 'layer')?.[1]; return isFrontSilk(layer) ? silk : layer === 'F.Mask' ? mask : layer === 'F.Cu' && !/^fp_(?!text)/.test(head(g)) ? copper : null; };
  /** A drawn line, arc or shape into the layer it is on. */
  const drawing = (g: SExpr[], onPage: OnPage) => {
    const ink = inkOf(g);
    if (!ink) return;
    const kind = head(g).replace(/^(fp|gr)_/, ''), penMm = drawnWidth(g);
    if (kind === 'line') { const a = kid(g, 'start'), b = kid(g, 'end'); if (a && b) ink.path(flat([[num(a[1]), num(a[2])], [num(b[1]), num(b[2])]], onPage), penMm); return; }
    if (kind === 'curve') { ink.path(flat(curvePoints(kids(kid(g, 'pts') ?? [], 'xy').map((xy): [number, number] => [num(xy[1]), num(xy[2])])), onPage), penMm); return; }
    if (kind === 'text_box') { textBoxes++; return; }
    if (kind === 'arc') { ink.path(flat(smoothArc(arcPoints(g)), onPage), penMm); return; }
    const shape = copperShape(g);
    if (!shape) return;
    const outline = flat(shape.outline, onPage);
    if (shape.filled) ink.polygon(outline);
    // A filled shape's own line, when it has one, widens it by half the pen.
    ink.path([...outline, outline[0], outline[1]], shape.filled ? drawnWidth(g, 0) : penMm);
  };
  const asIs: OnPage = (x, y) => [x, y];
  const printed = (g: SExpr[], asWritten: string, words: WordsFor, onPage: OnPage, upright: boolean) => {
    const ink = inkOf(g);
    if (!ink || isHidden(g) || letters.isSpent) return;
    const text = filledIn(asWritten, words);
    if (text !== null && letters.take(text.length)) for (const c of lettering(ink, g, text, onPage, upright)) noLetterFor.add(c);
    else letters.take(Infinity);
  };
  for (const g of (pcb as SExpr[]).filter(isList)) {
    if (head(g) === 'gr_text') printed(g, String(g[1]), onBoard, asIs, false);
    else if (/^gr_/.test(head(g))) drawing(g, asIs);
    else if (head(g) === 'via') { const at = kid(g, 'at'); if (at && (kid(g, 'layers')?.includes('F.Cu') ?? true)) { const p = up(num(at[1]), num(at[2])); face.hole(p.x, p.y, num(kid(g, 'drill')?.[1]) || (num(kid(g, 'size')?.[1]) || 0.8) / 2); } }
  }
  for (const fp of footprints) {
    const onPage = footprintOnPage(fp);
    if (!onPage) continue;
    const isOnTop = kid(fp, 'layer')?.[1] !== 'B.Cu', words = footprintWords(fp, onBoard);
    for (const g of (fp as SExpr[]).filter(isList)) {
      if (isFootprintText(g)) printed(g, String(g[2]).replace(/%[RV]/g, (short) => `\${${short}}`), words, onPage, isKeptUpright(g));
      else if (/^fp_/.test(head(g))) drawing(g, onPage);
    }
    const footprintMarginMm = num(kid(fp, 'solder_mask_margin')?.[1]);
    for (const pad of kids(fp, 'pad')) {
      const pa = kid(pad, 'at'), sz = kid(pad, 'size');
      if (!pa || !sz) continue;
      const [cx, cy] = onPage(num(pa[1]), num(pa[2])), padDeg = num(pa[3]) || 0;
      const onPad: OnPage = (x, y) => { const [tx, ty] = turnOnPage(x, y, padDeg); return [cx + tx, cy + ty]; };
      const wMm = num(sz[1]), hMm = num(sz[2]), shape = String(pad[3] ?? ''), [ox, oy] = shapeOffset(pad), center = up(...onPad(ox, oy));
      const cornerMm = shape === 'circle' || shape === 'oval' ? ROUND : shape === 'roundrect' ? (num(kid(pad, 'roundrect_rratio')?.[1]) || 0) * Math.min(wMm, hMm) : 0;
      // One corner for each pad copperArt draws, in its order.
      if (padSide(pad) && [center.x, center.y, wMm, hMm, padDeg].every(Number.isFinite)) corners.push(Math.max(0, Math.min(cornerMm, wMm / 2, hMm / 2)));
      if (isOnTop && isPinOne(String(pad[1] ?? '')) && [center.x, center.y].every(Number.isFinite)) face.pinOnes.push(center.x, center.y);
      const maskOpen = (kid(pad, 'layers') ?? []).some((l) => l === 'F.Mask' || l === '*.Mask' || l === 'F&B.Mask');
      if (maskOpen) {
        const ownMarginMm = num(kid(pad, 'solder_mask_margin')?.[1]);
        const marginMm = Number.isFinite(ownMarginMm) ? ownMarginMm : Number.isFinite(footprintMarginMm) ? footprintMarginMm : boardMaskMarginMm;
        mask.pad(center.x, center.y, wMm + 2 * marginMm, hMm + 2 * marginMm, (padDeg * Math.PI) / 180, Math.max(0, cornerMm + (cornerMm > 0 ? marginMm : 0)));
        for (const g of kid(pad, 'primitives')?.filter(isList) ?? []) { const s = copperShape(g); if (s?.filled) mask.polygon(flat(s.outline, (x, y) => onPad(ox + x, oy + y))); }
      }
      const drill = kid(pad, 'drill');
      if (!drill) continue;
      // (drill 0.8), (drill oval 0.6 1.2): at the pad's own place, whatever its copper is moved by.
      const oval = drill[1] === 'oval', d1 = num(drill[oval ? 2 : 1]), d2 = oval ? num(drill[3]) || d1 : d1;
      const reach = Math.abs(d1 - d2) / 2, ends = flat(d1 >= d2 ? [[-reach, 0], [reach, 0]] : [[0, -reach], [0, reach]], onPad);
      face.slot(ends[0], ends[1], ends[2], ends[3], Math.min(d1, d2));
    }
  }
  if (copper.runs.length) face.moreCopper = copper;
  return { noLetterFor: [...noLetterFor], textBoxes, isCutShort: letters.isSpent || [silk, mask, copper].some((ink) => ink.budget.isSpent) };
}

/** Points along a drawn curve (a cubic Bezier through its first and last of four). */
function curvePoints(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length !== 4) return points;
  const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = points, STEPS = 24;
  return Array.from({ length: STEPS + 1 }, (_, k): [number, number] => { const t = k / STEPS, s = 1 - t; return [s ** 3 * ax + 3 * s * s * t * bx + 3 * s * t * t * cx + t ** 3 * dx, s ** 3 * ay + 3 * s * s * t * by + 3 * s * t * t * cy + t ** 3 * dy]; });
}

/** Points round the circle through an arc's start, middle and end (arcPoints gives those three for KiCad 6 and later), so
 *  it is drawn round; a KiCad 5 arc is already walked in steps, and three points in a line are kept as they are. */
function smoothArc(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length !== 3) return points;
  const [[ax, ay], [bx, by], [cx, cy]] = points;
  const twiceArea = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(twiceArea) < 1e-9) return points;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ox = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / twiceArea, oy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / twiceArea;
  const r = Math.hypot(ax - ox, ay - oy), from = Math.atan2(ay - oy, ax - ox), turn = 2 * Math.PI;
  const past = (angle: number) => (((angle - from) % turn) + turn) % turn;
  const toMiddle = past(Math.atan2(by - oy, bx - ox)), toEnd = past(Math.atan2(cy - oy, cx - ox));
  const sweep = toMiddle <= toEnd ? toEnd : toEnd - turn, steps = Math.max(2, Math.ceil(Math.abs(sweep) / ((10 * Math.PI) / 180)));
  return Array.from({ length: steps + 1 }, (_, k): [number, number] => [ox + r * Math.cos(from + (sweep * k) / steps), oy + r * Math.sin(from + (sweep * k) / steps)]);
}
