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
      while (j < text.length && text[j] !== '"') { if (text[j] === '\\') j++; s += text[j]; j++; }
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
    design.parts.push({ ref, value, pkg: lib, box: placeBox(local, center.x, center.y, rot), sizeFrom, bottom: /^B\./.test(String(kid(fp, 'layer')?.[1] ?? '')) });
  }
  for (const antenna of design.antennas) antenna.feedParts = feedPartsOf(antenna, footprints);
  if (unsized) design.skipped.push(`${unsized} footprint${unsized === 1 ? '' : 's'} with neither courtyard nor pads, so nothing to size ${unsized === 1 ? 'it' : 'them'} by.`);
  const depths = innerCopperDepths(pcb, design.thicknessMm ?? 1.6);
  copperArt(pcb, footprints, design.art, depths);
  if (!design.art.empty) design.read.push('Copper: tracks, vias, pads and filled zones, drawn on the board.');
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
    const pa = kid(pad, 'at')!, w = placed.wMm, h = placed.hMm;
    for (const [dx, dy] of [[-w / 2, -h / 2], [w / 2, h / 2]]) grow(num(pa[1]) + dx, num(pa[2]) + dy);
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
  const p = up(...onPage(num(pa[1]), num(pa[2])));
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
      const p = up(cx, cy);
      // KiCad writes a pad's angle on the page, footprint turn included, counterclockwise; with y up it stays counterclockwise.
      const shape = String(pad[3] ?? '');
      out.pad(p.x, p.y, num(sz[1]), num(sz[2]), (padDeg * Math.PI) / 180, shape === 'circle' || shape === 'oval', side);
      // A custom pad's shape is its primitives, drawn round the pad's anchor and turned with the pad.
      const onPad = (x: number, y: number) => { const [tx, ty] = turnOnPage(x, y, padDeg); return up(cx + tx, cy + ty); };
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
