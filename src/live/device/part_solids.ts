/**
 * The solid things the bench draws on a board, in board mm: each part's body with its leads or end caps, the screw
 * heads on top and the standoffs under it. The 3D scene builds its meshes from these, and a test checks that no two of
 * them run into each other.
 *
 * A part's footprint box (Part) is what the physics reads, and on a board read from its file it takes in the pads,
 * which reach past the body. So the body is drawn from the pads the part sat on where the file put it (its
 * importedFootprint): between the two rows of a leaded part, between the two pads of a two-ended one, over the pads of a
 * leadless one. Leads and caps stay on their pads, inside the footprint. That look moves with the part when it is
 * dragged, since the copper stays where it is; a part swapped, resized or added from the library has no pads of its own
 * and is drawn in its footprint. A USB receptacle is drawn at its real size with its mouth at the board's edge, never
 * past its footprint and that edge, and a screw head no wider than the room round its hole. A screw the import only
 * guessed (the board has no mounting holes) gets no head and no ring: nothing goes through the board there, so its
 * standoff has a clip that grips the board's nearest edge instead.
 */
import { PAD_SIDE, type BoardArt } from './formats/board_design';
import type { Device, Part } from './device';
import { smallPartRect } from './small_parts';

/** A rectangle on the board, mm from its lower-left corner. */
export interface Rect { x0: number; y0: number; x1: number; y1: number }
/** A box on the board: a rectangle and its height above the board's face (below it, for the underside). */
export interface Lead extends Rect { heightMm: number }
type PartLook = 'leaded' | 'two_ended' | 'leadless' | 'connector' | 'battery' | 'mesh';
export interface PartShape {
  look: PartLook;
  /** The body: a part's package, a connector's shell. */
  body: Rect;
  heightMm: number;
  /** Gull-wing leads (out of the body's side, down to their pads) or a two-ended part's metal end caps (full height, at its ends). */
  leads: Lead[];
}

/** A bent lead on a body h tall: how thick its metal is, and how high up the body the middle of it comes out, mm. */
export const leadThickMm = (h: number) => Math.min(0.16, 0.2 * h);
export const leadOutMm = (h: number) => 0.5 * h;
/** How tall a drawn lead stands off the board, mm: to its top where it leaves the body. */
const leadHeightMm = (h: number) => leadOutMm(h) + leadThickMm(h) / 2;
/** How far a leaded body reaches over its pads' inner edges, mm (a gull-wing's shoulder sits just inside the pads). */
const BODY_OVER_PADS_MM = 0.1;
/** How far a leadless body (QFN, DFN) stands in from the edge of its pads, mm: its pads run out past the package. */
const LEADLESS_INSET_MM = 0.25;
/** A pad lies in a row when its center is within this of the row's, mm. */
const ROW_MM = 0.3;
/** A two-ended part's metal cap, as a share of its length at each end. */
const CAP_SHARE = 0.18;
/** A two-ended part's body across, as a share of its footprint across (an 0603 LED is 0.8 mm across 1 mm pads). */
const TWO_ENDED_ACROSS = 0.8;
/** With no pads to go by, pins along a part's two long sides take this much of each side, mm; narrower parts get none. */
const PIN_STRIP_MM = 0.9;
const PINS_NEED_MM = 3;

/**
 * USB receptacles drawn at their real size: across the mouth, deep into the board and tall, mm. The physics keeps the
 * import's connector height (3.2 mm); either stands in the air layer (BLOCKS_AIR_MM), so no reading differs.
 */
const USB_RECEPTACLES: Array<{ name: RegExp; acrossMm: number; deepMm: number; heightMm: number }> = [
  // Micro-B, the usual top-mount kind: 7.5 x 5.0 x 2.5 mm.
  { name: /micro.?usb|usb.?(?:b.?)?micro/i, acrossMm: 7.5, deepMm: 5.0, heightMm: 2.5 },
  // Type-C, top-mount: 8.94 x 7.35 x 3.2 mm. The C ends a word or a KiCad name part ("USB_C_Receptacle"): \b would
  // not fire before the _, which is a word character.
  { name: /usb.?(?:type.?)?c(?![a-z0-9])|type.?c(?![a-z0-9])/i, acrossMm: 8.94, deepMm: 7.35, heightMm: 3.2 },
];
/** A USB receptacle's mouth stands this far past the board's edge, mm, as SparkFun's micro-B footprint draws its body. */
const USB_PAST_EDGE_MM = 0.2;
/** A connector this close to an edge, mm, has its mouth at that edge. */
const AT_EDGE_MM = 2;

/** A pad of the board's copper as a rectangle (its turn taken into its extent), and its center. */
interface PadRect extends Rect { cx: number; cy: number }

/** The pads on one side of the board (padSides says which; pads through the board count on both). */
function padRects(art: BoardArt | undefined, underside: boolean): PadRect[] {
  if (!art) return [];
  const out: PadRect[] = [], want = underside ? PAD_SIDE.back : PAD_SIDE.front;
  for (let i = 0, k = 0; i < art.pads.length; i += 6, k++) {
    const side = art.padSides?.[k];
    if (side !== undefined && side !== want && side !== PAD_SIDE.both) continue;
    const cx = art.pads[i], cy = art.pads[i + 1], w = art.pads[i + 2], h = art.pads[i + 3], a = art.pads[i + 4];
    const ex = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) / 2, ey = (Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * h) / 2;
    out.push({ cx, cy, x0: cx - ex, x1: cx + ex, y0: cy - ey, y1: cy + ey });
  }
  return out;
}

const footprint = (p: Part): Rect => ({ x0: p.xMm, y0: p.yMm, x1: p.xMm + p.wMm, y1: p.yMm + p.dMm });
const clipTo = (r: Rect, to: Rect): Rect => ({ x0: Math.max(r.x0, to.x0), y0: Math.max(r.y0, to.y0), x1: Math.min(r.x1, to.x1), y1: Math.min(r.y1, to.y1) });

/** The two rows a set of pads sits in along an axis (every pad near the least or the most center), or null. */
function twoRows(pads: PadRect[], axis: 'x' | 'y'): { low: PadRect[]; high: PadRect[] } | null {
  const c = (p: PadRect) => (axis === 'x' ? p.cx : p.cy);
  const lo = Math.min(...pads.map(c)), hi = Math.max(...pads.map(c));
  if (hi - lo < 2 * ROW_MM) return null;
  const low = pads.filter((p) => c(p) - lo < ROW_MM), high = pads.filter((p) => hi - c(p) < ROW_MM);
  return low.length + high.length === pads.length ? { low, high } : null;
}

/** A rectangle from spans across and along an axis: across x (along y), or across y (along x). */
const spans = (acrossX: boolean, across: [number, number], along: [number, number]): Rect =>
  (acrossX ? { x0: across[0], x1: across[1], y0: along[0], y1: along[1] } : { x0: along[0], x1: along[1], y0: across[0], y1: across[1] });

/** A part with its own pads: rows of leads, two ends, or a leadless package over them. */
function shapeFromPads(p: Part, box: Rect, pads: PadRect[]): PartShape {
  const h = p.heightMm;
  const [a, b] = pads;
  // Two pads a row apart lie along a two-ended part; two on top of each other fall through to the leadless package.
  if (pads.length === 2 && Math.hypot(a.cx - b.cx, a.cy - b.cy) >= ROW_MM) {
    // The body between their middles, a metal cap at each end.
    const alongX = Math.abs(a.cx - b.cx) >= Math.abs(a.cy - b.cy);
    const [lo, hi] = alongX ? [Math.min(a.cx, b.cx), Math.max(a.cx, b.cx)] : [Math.min(a.cy, b.cy), Math.max(a.cy, b.cy)];
    const [c0, c1] = alongX ? [box.y0, box.y1] : [box.x0, box.x1], shrink = ((c1 - c0) * (1 - TWO_ENDED_ACROSS)) / 2, cap = (hi - lo) * CAP_SHARE;
    const piece = (s0: number, s1: number) => spans(!alongX, [c0 + shrink, c1 - shrink], [s0, s1]);
    return { look: 'two_ended', body: piece(lo + cap, hi - cap), heightMm: h, leads: [{ ...piece(lo, lo + cap), heightMm: h }, { ...piece(hi - cap, hi), heightMm: h }] };
  }
  const xRows = twoRows(pads, 'x'), yRows = twoRows(pads, 'y');
  if (!xRows === !yRows) {
    // Pads on all four sides or under it (QFN, crystals): the package covers them, a little inside their edge.
    const r = pads.reduce<Rect>((m, q) => ({ x0: Math.min(m.x0, q.x0), y0: Math.min(m.y0, q.y0), x1: Math.max(m.x1, q.x1), y1: Math.max(m.y1, q.y1) }), pads[0]);
    // Never so far in that pads smaller than the inset leave no package.
    const inset = Math.min(LEADLESS_INSET_MM, (r.x1 - r.x0) / 4, (r.y1 - r.y0) / 4);
    return { look: 'leadless', body: clipTo({ x0: r.x0 + inset, y0: r.y0 + inset, x1: r.x1 - inset, y1: r.y1 - inset }, box), heightMm: h, leads: [] };
  }
  const acrossX = !!xRows, { low, high } = (xRows ?? yRows)!;
  const across = (q: Rect): [number, number] => (acrossX ? [q.x0, q.x1] : [q.y0, q.y1]);
  const along = (q: Rect): [number, number] => (acrossX ? [q.y0, q.y1] : [q.x0, q.x1]);
  // The body stands between the rows, reaching just over the pads' inner edges, as long as the rows (in the footprint).
  const body = clipTo(spans(acrossX,
    [Math.max(...low.map((q) => across(q)[1])) - BODY_OVER_PADS_MM, Math.min(...high.map((q) => across(q)[0])) + BODY_OVER_PADS_MM],
    [Math.min(...pads.map((q) => along(q)[0])), Math.max(...pads.map((q) => along(q)[1]))]), box);
  const [b0, b1] = across(body);
  // Each lead runs from the body's edge out three quarters of the way across its pad, three quarters of the pad wide.
  const lead = (q: PadRect, outward: boolean): Lead => {
    const [c0, c1] = across(q), [s0, s1] = along(q), mid = (s0 + s1) / 2, half = ((s1 - s0) * 0.75) / 2;
    const foot = outward ? c0 + (c1 - c0) * 0.75 : c1 - (c1 - c0) * 0.75;
    return { ...clipTo(spans(acrossX, outward ? [b1, foot] : [foot, b0], [mid - half, mid + half]), box), heightMm: leadHeightMm(h) };
  };
  return { look: 'leaded', body, heightMm: h, leads: [...low.map((q) => lead(q, false)), ...high.map((q) => lead(q, true))] };
}

/** Which edge of the board a rectangle is nearest, and how far. */
function nearestEdge(r: Rect, d: Pick<Device, 'board'>): { edge: 'xMin' | 'xMax' | 'yMin' | 'yMax'; mm: number } {
  const L = d.board.lengthMm, W = d.board.widthMm;
  const all = [['xMin', r.x0], ['xMax', L - r.x1], ['yMin', r.y0], ['yMax', W - r.y1]] as const;
  const [edge, mm] = all.reduce((a, b) => (b[1] < a[1] ? b : a));
  return { edge, mm };
}

/** Where a connector's mouth faces: the board's edge nearest its body. */
export const mouthEdge = (body: Rect, d: Pick<Device, 'board'>) => nearestEdge(body, d).edge;

/**
 * A connector's shell: a USB receptacle at its real size, mouth at the edge, cut to its footprint reached out to that
 * edge (a library USB-C swapped onto a smaller footprint is drawn no bigger than it); any other connector fills its
 * footprint.
 */
function connectorShape(p: Part, box: Rect, d: Pick<Device, 'board'>): PartShape {
  const real = USB_RECEPTACLES.find((u) => u.name.test(`${p.pkg ?? ''} ${p.label}`));
  const near = nearestEdge(box, d);
  if (!real || near.mm > AT_EDGE_MM) return { look: 'connector', body: box, heightMm: p.heightMm, leads: [] };
  const L = d.board.lengthMm, W = d.board.widthMm, half = real.acrossMm / 2;
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2, past = USB_PAST_EDGE_MM;
  const [atRealSize, footprintToEdge] = ({
    xMin: [{ x0: -past, x1: real.deepMm - past, y0: cy - half, y1: cy + half }, { ...box, x0: -past }],
    xMax: [{ x0: L + past - real.deepMm, x1: L + past, y0: cy - half, y1: cy + half }, { ...box, x1: L + past }],
    yMin: [{ x0: cx - half, x1: cx + half, y0: -past, y1: real.deepMm - past }, { ...box, y0: -past }],
    yMax: [{ x0: cx - half, x1: cx + half, y0: W + past - real.deepMm, y1: W + past }, { ...box, y1: W + past }],
  } satisfies Record<typeof near.edge, [Rect, Rect]>)[near.edge];
  return { look: 'connector', body: clipTo(atRealSize, footprintToEdge), heightMm: real.heightMm, leads: [] };
}

/** A part with no pads of its own (a made-up board, a library part, one resized): pins along its two long sides, in its footprint. */
function shapeWithoutPads(p: Part, box: Rect): PartShape {
  const h = p.heightMm;
  if (p.wMm < PINS_NEED_MM) return { look: 'leadless', body: box, heightMm: h, leads: [] };
  const body = { ...box, x0: box.x0 + PIN_STRIP_MM, x1: box.x1 - PIN_STRIP_MM };
  const n = Math.max(3, Math.round(p.dMm / 1.3)), leads: Lead[] = [];
  for (let i = 0; i < n; i++) {
    const y = p.yMm + ((i + 0.5) * p.dMm) / n;
    for (const [x0, x1] of [[box.x0, body.x0], [body.x1, box.x1]]) leads.push({ x0, x1, y0: y - 0.25, y1: y + 0.25, heightMm: leadHeightMm(h) });
  }
  return { look: 'leaded', body, heightMm: h, leads };
}

/** The pads whose centers are in a rectangle; sidePads run in order of cx. */
function padsIn(r: Rect, sidePads: PadRect[]): PadRect[] {
  const own: PadRect[] = [];
  let lo = 0, hi = sidePads.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sidePads[mid].cx < r.x0 - 1e-6) lo = mid + 1; else hi = mid; }
  for (let i = lo; i < sidePads.length && sidePads[i].cx <= r.x1 + 1e-6; i++) if (sidePads[i].cy >= r.y0 - 1e-6 && sidePads[i].cy <= r.y1 + 1e-6) own.push(sidePads[i]);
  return own;
}

const shifted = <R extends Rect>(r: R, dx: number, dy: number): R => ({ ...r, x0: r.x0 + dx, x1: r.x1 + dx, y0: r.y0 + dy, y1: r.y1 + dy });

/**
 * What the bench draws for a part. A part read from its board file, at the file's size, is drawn from the pads it sat on
 * where the file put it, moved along with it; any other is drawn in its footprint.
 */
function partShape(p: Part, d: Pick<Device, 'board'>, sidePads: PadRect[]): PartShape {
  const box = footprint(p);
  if (p.kind === 'battery' || p.kind === 'mesh') return { look: p.kind, body: box, heightMm: p.heightMm, leads: [] };
  if (p.kind === 'connector') return connectorShape(p, box, d);
  const at = p.importedFootprint;
  // A library swap drops the record (swapPart); a size other than the file's no longer fits those pads.
  if (!at || at.wMm !== p.wMm || at.dMm !== p.dMm) return shapeWithoutPads(p, box);
  const atImport: Rect = { x0: at.xMm, y0: at.yMm, x1: at.xMm + at.wMm, y1: at.yMm + at.dMm };
  const own = padsIn(atImport, sidePads);
  if (own.length < 2) return shapeWithoutPads(p, box);
  const shape = shapeFromPads(p, atImport, own), dx = p.xMm - at.xMm, dy = p.yMm - at.yMm;
  return { ...shape, body: shifted(shape.body, dx, dy), leads: shape.leads.map((l) => shifted(l, dx, dy)) };
}

/** Every part's shape on a board, by id. */
export function partShapes(d: Device, art: BoardArt | undefined): Map<string, PartShape> {
  const [top, under] = [false, true].map((underside) => padRects(art, underside).sort((a, b) => a.cx - b.cx));
  return new Map(d.parts.map((p) => [p.id, partShape(p, d, p.underside ? under : top)]));
}

/** A screw head's drawn radius at its widest (an M2.5/M3 pan head), its top a little narrower, and its height, mm. */
export const SCREW_HEAD = { radiusMm: 2.3, topShare: 0.87, heightMm: 1.2 };
/** A standoff's radius at its foot and at its top, mm. */
export const STANDOFF = { footMm: 1.9, topMm: 1.6 };
/** The least gap a drawn head or standoff keeps from a part, and the smallest radius drawn (an M1.6's head), mm. */
export const CLEAR_MM = 0.2;
const LEAST_RADIUS_MM = 1.0;

/** How far a point is from the nearest of these rectangles, mm (0 inside one). */
function roomAround(x: number, y: number, rects: Rect[]): number {
  return Math.min(Infinity, ...rects.map((r) => Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.y0 - y, 0, y - r.y1))));
}

/** Everything a part puts on one side of the board, as rectangles. */
const footprintsOn = (d: Device, shapes: Map<string, PartShape>, underside: boolean): Rect[] =>
  d.parts.filter((p) => !!p.underside === underside).flatMap((p) => { const s = shapes.get(p.id)!; return [s.body, ...s.leads]; });

/**
 * Each screw's drawn head radius, mm, or null for none: no wider than the room round it to the nearest part on top;
 * none where there is no room even for an M1.6's head, and none for a screw the import guessed (no hole there).
 */
export function screwHeadsMm(d: Device, shapes: Map<string, PartShape>): Array<number | null> {
  const top = footprintsOn(d, shapes, false);
  return d.screws.map((s) => {
    const r = Math.min(SCREW_HEAD.radiusMm, roomAround(s.xMm, s.yMm, top) - CLEAR_MM);
    return s.guessed || r < LEAST_RADIUS_MM ? null : r;
  });
}

/** Each standoff's foot radius, mm: no wider than the room round it to the nearest part under the board. */
export function standoffsMm(d: Device, shapes: Map<string, PartShape>): number[] {
  const under = footprintsOn(d, shapes, true);
  return d.screws.map((s) => Math.max(LEAST_RADIUS_MM, Math.min(STANDOFF.footMm, roomAround(s.xMm, s.yMm, under) - CLEAR_MM)));
}

/** A clip on a guessed screw's standoff: an arm under the board out to its edge, a wall up past it, and a hook over it. */
export interface Clip {
  edge: 'xMin' | 'xMax' | 'yMin' | 'yMax';
  /** Its middle along that edge, and how far in from the edge its standoff stands, mm. */
  alongMm: number; inMm: number;
  /** How thick its wall outside the board and its arm under it are, mm. */
  wallMm: number; armMm: number;
}
/** A clip's width along the edge, how far its hook reaches over the board and stands over it, and the slit it leaves at the edge, mm. */
export const CLIP = { widthMm: 3, reachMm: 0.9, riseMm: 1.3, slitMm: 0.08 };
/** The walls a clip may have, the sturdiest first, and its arm's thickness, mm. */
const CLIP_WALLS_MM = [1.2, 0.9, 0.6], CLIP_ARM_MM = { most: 1.2, least: 0.4 };
/** A standoff further in from an edge than this is not one at that edge, mm. */
const CLIP_FARTHEST_IN_MM = 8;
/** How far along the edge a clip may stand from its standoff's middle, mm, the least first: its arm still lies on the standoff. */
const CLIP_ASIDE_MM = [0, 0.5, -0.5, 1, -1, 1.5, -1.5];
/** The room a clip leaves beside a socket for the plug, which is wider than it, mm. */
const PLUG_ROOM_MM = 2.5;

/** A clip's place in plan from one distance outside its edge to another (negative over the board), as a rectangle on the board. */
function clipRect({ edge, alongMm }: Pick<Clip, 'edge' | 'alongMm'>, board: Device['board'], fromMm: number, toMm: number): Rect {
  const a0 = alongMm - CLIP.widthMm / 2, a1 = alongMm + CLIP.widthMm / 2;
  if (edge === 'xMin') return { x0: -toMm, x1: -fromMm, y0: a0, y1: a1 };
  if (edge === 'xMax') return { x0: board.lengthMm + fromMm, x1: board.lengthMm + toMm, y0: a0, y1: a1 };
  return edge === 'yMin' ? { x0: a0, x1: a1, y0: -toMm, y1: -fromMm } : { x0: a0, x1: a1, y0: board.widthMm + fromMm, y1: board.widthMm + toMm };
}

/** A clip's three boxes, z up from the board's middle plane: its arm under the board, its wall past the edge, its hook over it. */
export function clipSolids(clip: Clip, board: Device['board']): Array<Rect & { z0: number; z1: number }> {
  const t = board.thicknessMm / 2;
  return [
    { ...clipRect(clip, board, -clip.inMm, clip.wallMm), z0: -t - clip.armMm, z1: -t },
    { ...clipRect(clip, board, CLIP.slitMm, clip.wallMm), z0: -t, z1: t },
    { ...clipRect(clip, board, -CLIP.reachMm, clip.wallMm), z0: t, z1: t + CLIP.riseMm },
  ];
}

/** Whether something outside the board, its case, is in a clip's way. */
export type ClipBlocked = (clip: Clip) => boolean;

/**
 * Each standoff's clip, or null for none: only a guessed screw's, whose board would otherwise lie loose on it. It takes
 * the nearest edge where, there or a little to a side, it meets no part, screw, socket's plug, other clip or case.
 */
export function clipsMm(d: Device, shapes: Map<string, PartShape>, art: BoardArt | undefined, postHeightMm: number, blocked: ClipBlocked = () => false): Array<Clip | null> {
  const { lengthMm: L, widthMm: W } = d.board, armMm = Math.min(CLIP_ARM_MM.most, postHeightMm);
  const disk = (i: number, r: number): Rect => ({ x0: d.screws[i].xMm - r, x1: d.screws[i].xMm + r, y0: d.screws[i].yMm - r, y1: d.screws[i].yMm + r });
  const heads = screwHeadsMm(d, shapes).flatMap((r, i) => (r === null ? [] : [disk(i, r)])), posts = standoffsMm(d, shapes).map((r, i) => disk(i, r));
  const over = [...footprintsOn(d, shapes, false), ...(art?.face?.smallParts ?? []).map(smallPartRect), ...heads], under = footprintsOn(d, shapes, true);
  const sockets = d.parts.filter((p) => p.kind === 'connector').map((p) => shapes.get(p.id)!.body);
  const plugsAt = (edge: Clip['edge']) => sockets.filter((body) => mouthEdge(body, d) === edge);
  const meets = (r: Rect, others: Rect[], roomMm: number) => others.some((o) => o.x0 < r.x1 + roomMm && o.x1 > r.x0 - roomMm && o.y0 < r.y1 + roomMm && o.y1 > r.y0 - roomMm);
  const taken: Rect[] = [];
  return d.screws.map((s, i) => {
    if (!s.guessed || armMm < CLIP_ARM_MM.least) return null;
    const otherPosts = posts.filter((_, j) => j !== i);
    const edges: Array<Pick<Clip, 'edge' | 'alongMm' | 'inMm'>> = [
      { edge: 'yMin', alongMm: s.xMm, inMm: s.yMm }, { edge: 'yMax', alongMm: s.xMm, inMm: W - s.yMm },
      { edge: 'xMin', alongMm: s.yMm, inMm: s.xMm }, { edge: 'xMax', alongMm: s.yMm, inMm: L - s.xMm },
    ];
    const nearestFirst = edges.filter((e) => e.inMm >= CLIP.reachMm && e.inMm <= CLIP_FARTHEST_IN_MM).sort((a, b) => (Math.abs(a.inMm - b.inMm) < 0.01 ? 0 : a.inMm - b.inMm));
    for (const at of nearestFirst.flatMap((e) => CLIP_ASIDE_MM.map((asideMm) => ({ ...e, alongMm: e.alongMm + asideMm })))) {
      const side = at.edge === 'yMin' || at.edge === 'yMax' ? L : W;
      if (at.alongMm < CLIP.widthMm / 2 || at.alongMm > side - CLIP.widthMm / 2) continue;
      for (const wallMm of CLIP_WALLS_MM) {
        const clip = { ...at, wallMm, armMm }, [arm, wall, hook] = clipSolids(clip, d.board);
        if (meets(hook, over, CLEAR_MM) || meets(arm, [...under, ...otherPosts, ...taken], CLEAR_MM) || meets(wall, plugsAt(at.edge), PLUG_ROOM_MM) || blocked(clip)) continue;
        taken.push(arm);
        return clip;
      }
    }
    return null;
  });
}

/** A solid as the test reads it: a box in board mm, z up from the board's middle plane, round in plan when radiusMm is set. */
export interface Solid { owner: string; what: 'body' | 'lead' | 'head' | 'standoff' | 'clip'; x0: number; y0: number; x1: number; y1: number; z0: number; z1: number; radiusMm?: number }

/** Every solid the bench draws on and under a board (standoffs postHeightMm tall). */
export function boardSolids(d: Device, art: BoardArt | undefined, postHeightMm: number, blocked?: ClipBlocked): Solid[] {
  const shapes = partShapes(d, art), t = d.board.thicknessMm / 2, out: Solid[] = [];
  const zs = (p: Part, hMm: number) => (p.underside ? { z0: -t - hMm, z1: -t } : { z0: t, z1: t + hMm });
  for (const p of d.parts) {
    const s = shapes.get(p.id)!;
    out.push({ owner: p.id, what: 'body', ...s.body, ...zs(p, s.heightMm) });
    for (const l of s.leads) out.push({ owner: p.id, what: 'lead', x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1, ...zs(p, l.heightMm) });
  }
  const heads = screwHeadsMm(d, shapes), posts = standoffsMm(d, shapes), clips = clipsMm(d, shapes, art, postHeightMm, blocked);
  d.screws.forEach((sc, i) => {
    const owner = `screw at ${sc.xMm.toFixed(1)}, ${sc.yMm.toFixed(1)}`, r = heads[i];
    if (r !== null) out.push({ owner, what: 'head', x0: sc.xMm - r, y0: sc.yMm - r, x1: sc.xMm + r, y1: sc.yMm + r, z0: t, z1: t + SCREW_HEAD.heightMm, radiusMm: r });
    const pr = posts[i];
    out.push({ owner, what: 'standoff', x0: sc.xMm - pr, y0: sc.yMm - pr, x1: sc.xMm + pr, y1: sc.yMm + pr, z0: -t - postHeightMm, z1: -t, radiusMm: pr });
    const clip = clips[i];
    if (!clip) return;
    for (const box of clipSolids(clip, d.board)) out.push({ owner, what: 'clip', ...box });
  });
  return out;
}

/** How far two solids run into each other, mm (0 or less: apart or touching). Round solids are read as disks in plan. */
export function overlapMm(a: Solid, b: Solid): number {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0), oz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0);
  if (ox <= 0 || oy <= 0 || oz <= 0) return Math.min(ox, oy, oz);
  const round = a.radiusMm !== undefined ? a : b.radiusMm !== undefined ? b : null;
  if (!round) return Math.min(ox, oy);
  const other = round === a ? b : a, cx = (round.x0 + round.x1) / 2, cy = (round.y0 + round.y1) / 2;
  const gap = other.radiusMm !== undefined
    ? Math.hypot(cx - (other.x0 + other.x1) / 2, cy - (other.y0 + other.y1) / 2) - other.radiusMm
    : Math.hypot(Math.max(other.x0 - cx, 0, cx - other.x1), Math.max(other.y0 - cy, 0, cy - other.y1));
  return round.radiusMm! - gap;
}
