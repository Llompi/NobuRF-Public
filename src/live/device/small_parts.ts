/**
 * The small parts soldered on a board (resistors, capacitors, crystals, buttons, LEDs): what each looks like and where it
 * sits, from the board file's own part list and pads. They are for the eye only. They neither heat nor block the air at
 * this scale, so they are kept with the board's face and never reach Device.parts, which the solves read.
 *
 * A part is drawn only where the file puts one: not where it is marked not fitted, not for a jumper, test point or
 * fiducial, which are bare copper on a real board, and not where its pads are drilled through, since only
 * surface-mounted looks are built.
 */
import { partState, readPartValue } from '../feed_parts';
import { PAD_SIDE, type BoardArt, type Box, type DesignPart } from './formats/board_design';
import { STROKE_NUMBERS } from './formats/board_ink';

export const SMALL_LOOKS = ['resistor', 'capacitor', 'can', 'inductor', 'led', 'crystal', 'button', 'fuse'] as const;
export type SmallLook = typeof SMALL_LOOKS[number];
export interface SmallPart {
  ref: string;
  look: SmallLook;
  /** What is printed on its top, or ''; an LED's is the name of its color. */
  marking: string;
  /** Its middle on the board, mm, its length along angleRad (from end to end), its width across that, and its height. */
  xMm: number; yMm: number; lengthMm: number; widthMm: number; heightMm: number; angleRad: number;
}
export const MAX_SMALL_PARTS = 5000;
/** More pads than any small part has, and than any board has with small parts worth drawing. */
const MAX_OWN_PADS = 64, MAX_BOARD_PADS = 500_000;
export const MAX_MARKING = 40;

/** Chip sizes by their inch code: length, width and usual height, mm. */
const CHIP_SIZES: Record<string, [number, number, number]> = {
  '0201': [0.6, 0.3, 0.26], '0402': [1.0, 0.5, 0.4], '0603': [1.6, 0.8, 0.55], '0805': [2.0, 1.25, 0.7], '1206': [3.2, 1.6, 0.8],
  '1210': [3.2, 2.5, 1.1], '1812': [4.5, 3.2, 1.3], '2010': [5.0, 2.5, 0.6], '2512': [6.3, 3.2, 0.6],
};
/** A chip size the name gives is believed when its two ends land on the pads: the pads' middles this far apart, in lengths. */
const ENDS_ON_PADS = { least: 0.55, most: 1.6 };
/** With no size in the name: how far past its pads' middles a two-ended part reaches, and how wide it is, as shares of a pad. */
const PAST_MIDDLE = 0.35, ACROSS_PAD = 0.8;
export const LEAST_SIDE_MM = 0.25, MOST_SIDE_MM = 30;
/** A hole narrower than this takes no part's lead: it is a via in the pad. */
const LEAST_LEAD_HOLE_MM = 0.55;
const HEIGHT_MM: Record<SmallLook, number> = { resistor: 0.5, capacitor: 0.8, can: 5.4, inductor: 1, led: 0.7, crystal: 0.8, button: 1.6, fuse: 0.8 };
/** A pad in more of a part than this is left to the part's own box, not searched for a pair, so the search stays short. */
const MOST_PADS_SEARCHED = 12;

/** NA, alone or before the package it would have (Olimex's NA/R0402): their mark for not fitted, besides the words partState knows. */
const isLeftOut = (value: string) => /^N\.?\/?A\.?($|[\s/(_-])/i.test(value.trim());
/** Whether a part's value says it isn't on the board. */
export const isNotFitted = (ref: string, value: string) => isLeftOut(value) || partState({ ref, value, footprint: '', dnp: false }).is === 'not fitted';

/** Which small part a reference, a package name and a value mean, or null for anything not drawn as one. */
export function smallLookOf(ref: string, pkg: string, value = ''): SmallLook | null {
  const letters = /^[A-Za-z]+(?=\d)/.exec(ref)?.[0].toUpperCase() ?? '';
  if (letters === 'R' || letters === 'RN') return 'resistor';
  if (letters === 'C') return /CP_?Elec|electrolytic|panasonic|\bcan\b/i.test(pkg) ? 'can' : 'capacitor';
  if (letters === 'FB' || letters === 'L') return 'inductor';
  if (letters === 'LED') return 'led';
  if (letters === 'Y' || letters === 'XTAL') return 'crystal';
  // X is a crystal to some makers and a connector to others, so its name has to say.
  if (letters === 'X') return /crystal|xtal|resonator|oscillator|\d\s*[kM]?Hz\b/i.test(`${pkg} ${value}`) ? 'crystal' : null;
  if (letters === 'S' || letters === 'SW' || letters === 'BTN') return 'button';
  return letters === 'F' ? 'fuse' : null;
}

/** A resistor's marking: figures and how many zeros follow (103 is 10 k, 4991 is 4.99 k), or R for the point under 100
 *  ohms (4R7); '' for a value no such code says exactly. */
export function resistorCode(ohms: number): string {
  if (!(ohms >= 0) || !Number.isFinite(ohms)) return '';
  if (ohms === 0) return '0';
  const says = (value: number) => Math.abs(value - ohms) <= 1e-6 * ohms;
  for (const figures of [2, 3]) {
    const zeros = Math.floor(Math.log10(ohms) + 1e-9) - figures + 1, first = Math.round(ohms / 10 ** zeros);
    if (zeros >= 0 && zeros <= 9 && says(first * 10 ** zeros)) return `${first}${zeros}`;
  }
  for (const places of [1, 2, 3]) {
    const written = ohms.toFixed(places);
    if (ohms < 100 && says(Number(written))) return written.replace(/^0/, '').replace('.', 'R');
  }
  return '';
}

/** What is printed on it. Chip capacitors, inductors and resistors under 0603 carry nothing. */
function markingOf(look: SmallLook, ref: string, value: string, lengthMm: number): string {
  if (look === 'resistor' && lengthMm >= 1.5) { const read = readPartValue(ref, value); return read?.kind === 'R' ? resistorCode(read.si) : ''; }
  return look === 'crystal' || look === 'led' || look === 'can' ? value.slice(0, MAX_MARKING) : '';
}

interface BoardSize { lengthMm: number; widthMm: number }
interface Pad { x: number; y: number; wMm: number; hMm: number; angleRad: number }
/** How far a pad reaches from its middle along a direction, mm. */
const reach = (p: Pad, dx: number, dy: number) => (Math.abs(dx * Math.cos(p.angleRad) + dy * Math.sin(p.angleRad)) * p.wMm + Math.abs(-dx * Math.sin(p.angleRad) + dy * Math.cos(p.angleRad)) * p.hMm) / 2;

/** The two pads a two-ended part sits on: the pair whose middle is nearest the part's, among those its box takes in; null
 *  when another pair is centered there too, as on a part with pads at its corners. */
function endPads(pads: Pad[], box: Box): [Pad, Pad] | null {
  if (pads.length < 2 || pads.length > MOST_PADS_SEARCHED) return null;
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  let best: [Pad, Pad] | null = null, off = Infinity, next = Infinity;
  for (const [i, a] of pads.entries()) for (const b of pads.slice(i + 1)) {
    if (Math.hypot(a.x - b.x, a.y - b.y) < 0.2) continue;
    const d = Math.hypot((a.x + b.x) / 2 - cx, (a.y + b.y) / 2 - cy);
    if (d < off - 1e-6) { best = [a, b]; next = off; off = d; } else next = Math.min(next, d);
  }
  return next - off < 0.1 ? null : best;
}

/** A size written in a package name, "3.2x2.5mm": the longer side first. */
function sizeInName(pkg: string): [number, number] | null {
  const m = /(\d{1,2}(?:\.\d+)?)\s*x\s*(\d{1,2}(?:\.\d+)?)/i.exec(pkg);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a > 0.3 && b > 0.3 ? [Math.max(a, b), Math.min(a, b)] : null;
}

function placed(look: SmallLook, part: DesignPart, pads: Pad[], board: BoardSize, ox: number, oy: number): SmallPart | null {
  const box = { x0: part.box.x0 - ox, y0: part.box.y0 - oy, x1: part.box.x1 - ox, y1: part.box.y1 - oy };
  const twoEnded = look !== 'crystal' && look !== 'button';
  const base = (x: number, y: number, lengthMm: number, widthMm: number, heightMm: number, angleRad: number): SmallPart | null => (
    // On the board, and of a size there are small parts of.
    x >= 0 && y >= 0 && x <= board.lengthMm && y <= board.widthMm && Math.min(lengthMm, widthMm) >= LEAST_SIDE_MM && Math.max(lengthMm, widthMm) <= MOST_SIDE_MM
      ? { ref: part.ref.slice(0, MAX_MARKING), look, marking: markingOf(look, part.ref, part.value, lengthMm), xMm: x, yMm: y, lengthMm, widthMm, heightMm, angleRad } : null);
  const ends = twoEnded || pads.length === 2 ? endPads(pads, box) : null;
  if (ends) {
    const [a, b] = ends, apart = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / apart, uy = (b.y - a.y) / apart;
    const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, turn = Math.atan2(uy, ux);
    const named = CHIP_SIZES[/(?<!\d)(0201|0402|0603|0805|1206|1210|1812|2010|2512)(?!\d)/.exec(part.pkg)?.[1] ?? ''];
    if (twoEnded && named && apart >= named[0] * ENDS_ON_PADS.least && apart <= named[0] * ENDS_ON_PADS.most) {
      return base(x, y, named[0], named[1], look === 'capacitor' ? Math.min(named[1], named[2] * 1.35) : named[2], turn);
    }
    const lengthMm = apart + 2 * PAST_MIDDLE * (reach(a, ux, uy) + reach(b, ux, uy)), widthMm = 2 * ACROSS_PAD * Math.min(reach(a, -uy, ux), reach(b, -uy, ux));
    const inName = sizeInName(part.pkg);
    if (look === 'can') { const across = Math.min(apart + reach(a, ux, uy), 12.5); return base(x, y, across, across, Math.max(4, Math.min(10, across * 0.95)), turn); }
    if (inName && inName[0] >= apart * 0.6 && inName[0] <= lengthMm * 1.5) return base(x, y, inName[0], inName[1], HEIGHT_MM[look], turn);
    return base(x, y, lengthMm, widthMm, Math.min(HEIGHT_MM[look], widthMm), turn);
  }
  // An inductor or a capacitor on more than two pads has a shape of its own that no look here is.
  if (pads.length < 3 || look === 'inductor' || look === 'capacitor' || look === 'can' || look === 'fuse') return null;
  // Pads at the corners or along two sides: the body lies over them, turned as they are, a little inside their edge.
  const turned = pads[0].angleRad - (Math.PI / 2) * Math.round(pads[0].angleRad / (Math.PI / 2)), c = Math.cos(turned), s = Math.sin(turned);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const p of pads) { const u = p.x * c + p.y * s, v = p.y * c - p.x * s, ru = reach(p, c, s), rv = reach(p, -s, c); u0 = Math.min(u0, u - ru); u1 = Math.max(u1, u + ru); v0 = Math.min(v0, v - rv); v1 = Math.max(v1, v + rv); }
  const alongU = u1 - u0 >= v1 - v0, long = Math.max(u1 - u0, v1 - v0), short = Math.min(u1 - u0, v1 - v0), inName = sizeInName(part.pkg);
  const fits = inName && inName[0] <= long + 0.6 && inName[1] <= short + 0.8 && inName[0] >= long * 0.5;
  const [longMm, shortMm] = fits ? inName : [long * 0.9, short * 0.9], u = (u0 + u1) / 2, v = (v0 + v1) / 2, x = u * c - v * s, y = u * s + v * c, turn = turned + (alongU ? 0 : Math.PI / 2);
  // A row of resistors in one body has its metal along its two long sides.
  return look === 'resistor' ? base(x, y, shortMm, longMm, HEIGHT_MM[look], turn + Math.PI / 2) : base(x, y, longMm, shortMm, HEIGHT_MM[look], turn);
}

/**
 * The small parts among a design's parts (those buildDevice leaves out of the solves), on the board's top, in board mm:
 * the art is already moved to the board's corner, the parts by (ox, oy) from it. leftOff counts the ones the file has
 * that no look is drawn for.
 */
export function smallPartsOn(parts: DesignPart[], art: BoardArt, board: BoardSize, ox: number, oy: number): { drawn: SmallPart[]; leftOff: number } {
  if (art.pads.length / 6 > MAX_BOARD_PADS) return { drawn: [], leftOff: parts.length };
  const pads: Pad[] = [];
  for (let i = 0, k = 0; i < art.pads.length; i += 6, k++) {
    if (art.padSides?.[k] === PAD_SIDE.back) continue;
    pads.push({ x: art.pads[i], y: art.pads[i + 1], wMm: art.pads[i + 2], hMm: art.pads[i + 3], angleRad: art.pads[i + 4] });
  }
  pads.sort((a, b) => a.x - b.x);
  // Holes by the millimeter they are in, to tell a drilled pad.
  const holes = new Map<string, Array<[number, number]>>(), cell = (x: number, y: number) => `${Math.floor(x)},${Math.floor(y)}`;
  const h = art.face?.holes ?? new Float32Array(0);
  for (let i = 0; i < h.length; i += STROKE_NUMBERS) { if (h[i + 4] < LEAST_LEAD_HOLE_MM) continue; const x = (h[i] + h[i + 2]) / 2, y = (h[i + 1] + h[i + 3]) / 2, at = cell(x, y); const there = holes.get(at); if (there) there.push([x, y]); else holes.set(at, [[x, y]]); }
  const isDrilled = (p: Pad) => {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (holes.get(cell(p.x + i, p.y + j))?.some(([x, y]) => Math.hypot(x - p.x, y - p.y) < 0.15)) return true;
    return false;
  };
  const drawn: SmallPart[] = [];
  let leftOff = 0;
  for (const part of parts) {
    const look = smallLookOf(part.ref, part.pkg, part.value);
    if (!look) { leftOff++; continue; }
    if (part.bottom || part.notFitted || isNotFitted(part.ref, part.value)) { leftOff++; continue; }
    const x0 = part.box.x0 - ox, x1 = part.box.x1 - ox, y0 = part.box.y0 - oy, y1 = part.box.y1 - oy, own: Pad[] = [];
    let lo = 0, hi = pads.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pads[mid].x < x0) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < pads.length && pads[i].x <= x1 && own.length <= MAX_OWN_PADS; i++) if (pads[i].y >= y0 && pads[i].y <= y1) own.push(pads[i]);
    const small = own.length > MAX_OWN_PADS || drawn.length >= MAX_SMALL_PARTS || own.some(isDrilled) ? null : placed(look, part, own, board, ox, oy);
    if (small) drawn.push(small); else leftOff++;
  }
  return { drawn, leftOff };
}

/** The room a small part takes on the board, squared to it. */
export function smallPartRect(p: SmallPart): { x0: number; y0: number; x1: number; y1: number } {
  const c = Math.abs(Math.cos(p.angleRad)), s = Math.abs(Math.sin(p.angleRad)), ex = (c * p.lengthMm + s * p.widthMm) / 2, ey = (s * p.lengthMm + c * p.widthMm) / 2;
  return { x0: p.xMm - ex, x1: p.xMm + ex, y0: p.yMm - ey, y1: p.yMm + ey };
}

/** An LED's color as its value or package names it, or a warm white. */
export function ledColor(words: string): number {
  const named: Array<[RegExp, number]> = [[/blue/i, 0x2f6bff], [/green|grn/i, 0x25c04a], [/yellow|amber|ylw/i, 0xffc21a], [/orange/i, 0xff8a1a], [/\bred\b|red$/i, 0xff2a22]];
  return named.find(([name]) => name.test(words))?.[1] ?? 0xfff3d0;
}
