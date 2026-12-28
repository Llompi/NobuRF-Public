/**
 * Where the opening view's part labels go: near their pins but never over a part (the one named or its neighbors), a
 * pin, another label or the page's own boxes, each joined to its pin by a short leader drawn whole. A label with no such
 * place is left out, pin and all, so the labels shown stay readable on a phone. Kept apart from the scene so a check outside
 * the browser can lay labels out from the same rules (tests/live_first_view.test.ts).
 */
import type { Part } from './device';
import type { ScreenBox } from './view_framing';

/** A label to place: its pin, px, its size, px, and whether it is required (it may reach further for a clear spot). */
export interface TagWant { x: number; y: number; w: number; h: number; required?: boolean }
/** A placed label: its box, px, the same frame as the pins. */
export type TagPlace = ScreenBox;
/** Where a label stands from its pin: the way, degrees clockwise from straight right, its leader's length, px, and the
 *  tier it was found at (placeTags). Kept from one layout to the next, so a label keeps its spot as the view settles or
 *  its text's size does. */
export interface TagSpot { deg: number; len: number; tier: 0 | 1 | 2 | 3 }

/** The part that draws the most power (the main chip on a dev board): its label is required. */
export function mainPartId(parts: Part[]): string | undefined {
  return parts.filter((p) => p.kind !== 'mesh').reduce<Part | undefined>((top, p) => (!top || p.watts > top.watts ? p : top), undefined)?.id;
}

/** A screen whose short side is below this, px, is a phone's (upright or sideways): only the required labels show there,
 *  so the labels don't cover the board, and the other parts show no pin either. */
export const FEW_LABELS_BELOW_SHORT_SIDE_PX = 600;
export const onlyRequiredLabels = (viewW: number, viewH: number) => Math.min(viewW, viewH) < FEW_LABELS_BELOW_SHORT_SIDE_PX;

/** How far a label's near edge may stand from its pin, px, nearest first. */
const LEADER_LENGTHS_PX = [18, 30, 46, 66, 90, 120, 160, 210, 260];
/** A label that isn't required shows only with a leader this short or shorter, px (or OPTIONAL_LEADER_SHARE of the
 *  screen's short side, where that is longer, since the board is drawn larger there): where it fits cleanly by its pin. */
const OPTIONAL_LEADER_PX = 46;
const OPTIONAL_LEADER_SHARE = 0.06;
/** A required label's leader reaches at most this share of the screen's short side (but never less than
 *  REQUIRED_LEADER_FLOOR_PX), unless no spot at all is left nearer: a long leader across the board reads as a scratch. */
const REQUIRED_LEADER_SHARE = 0.2;
const REQUIRED_LEADER_FLOOR_PX = 80;
/** The ways a label may stand from its pin, degrees clockwise from straight right: up and to the right first. */
const DIRECTIONS_DEG = [-40, -140, 40, 140, -90, 90, 0, 180, -65, -115, 65, 115];
/** Room kept between a label and anything it must stay off, px. */
const TAG_CLEARANCE_PX = 3;
/** More room a new spot takes, px, so a label's spot isn't lost to a px of jitter or its text settling a few px wider. */
const NEW_SPOT_EXTRA_PX = 3;
/** What a label keeping its spot is worth in a layout's score, px of leader, so a new layout has to be clearly better. */
const KEPT_SPOT_WORTH_PX = 40;

/**
 * How freely a spot was found, the strictest first: 0, off the board's top and every part with a short leader over no
 * other part; 1 (required labels), over the board's top but off its parts; 2, a leader over other parts; 3, a leader
 * past the length cap. A label keeps its spot while the spot stays clear at its tier.
 */
type Tier = 0 | 1 | 2 | 3;
/** What a spot found at each tier costs in a layout's score, px of leader: a tighter tier is worth a longer leader. */
const TIER_COST_PX = [0, 120, 240, 400];
/** What leaving out a label costs in a layout's score, px of leader. */
const DROPPED_COST_PX = { required: 10_000, optional: 200 };

const overlaps = (a: ScreenBox, b: ScreenBox, pad: number) => a[0] - pad < b[2] && b[0] - pad < a[2] && a[1] - pad < b[3] && b[1] - pad < a[3];

/** The box of a label w x h whose near edge stands len px from its pin at (x, y), the way deg points. */
function boxAt(t: TagWant, deg: number, len: number): ScreenBox {
  const ux = Math.cos((deg * Math.PI) / 180), uy = Math.sin((deg * Math.PI) / 180);
  // From the pin to the box's middle: the leader's length, then half the box along that way.
  const reach = len + Math.abs(ux) * (t.w / 2) + Math.abs(uy) * (t.h / 2);
  const cx = t.x + ux * reach, cy = t.y + uy * reach;
  return [cx - t.w / 2, cy - t.h / 2, cx + t.w / 2, cy + t.h / 2];
}

/** Whether the segment from (x0, y0) to (x1, y1) passes through box, grown by pad px (clipped to the box's edges). */
export function segmentCrosses(x0: number, y0: number, x1: number, y1: number, box: ScreenBox, pad: number): boolean {
  let enter = 0, leave = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - (box[0] - pad)], [dx, box[2] + pad - x0], [-dy, y0 - (box[1] - pad)], [dy, box[3] + pad - y0]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) enter = Math.max(enter, t); else leave = Math.min(leave, t);
    if (enter > leave) return false;
  }
  return true;
}

/** Whether two segments cross (touching ends don't count). */
function segmentsCross(a: [number, number, number, number], b: [number, number, number, number]): boolean {
  const side = (x0: number, y0: number, x1: number, y1: number, px: number, py: number) => (x1 - x0) * (py - y0) - (y1 - y0) * (px - x0);
  const d1 = side(b[0], b[1], b[2], b[3], a[0], a[1]), d2 = side(b[0], b[1], b[2], b[3], a[2], a[3]);
  const d3 = side(a[0], a[1], a[2], a[3], b[0], b[1]), d4 = side(a[0], a[1], a[2], a[3], b[2], b[3]);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** What labels must keep off, px in the view: the board's top (boxes, cells of it, so its turned outline's empty corners
 *  stay free), the parts (keepOff and leaderKeepOff: a leader runs over none of them but its own), the page's boxes
 *  (keepOff), shapes no label or leader may cross (solids: the fan as drawn, its convex outline, since its box would
 *  take in pins beside it), and the part of the screen labels may use (area). */
export interface TagRoom { boardTop: ScreenBox[]; keepOff: ScreenBox[]; leaderKeepOff: ScreenBox[]; solids?: Array<Array<[number, number]>>; area: ScreenBox }

/** Whether a box (grown by pad) and a convex outline overlap (separating axes: the box's two and each outline edge's). */
function boxOverOutline(b: ScreenBox, poly: Array<[number, number]>, pad: number): boolean {
  const [x0, y0, x1, y1] = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
  if (poly.every((p) => p[0] <= x0) || poly.every((p) => p[0] >= x1) || poly.every((p) => p[1] <= y0) || poly.every((p) => p[1] >= y1)) return false;
  const corners: Array<[number, number]> = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return !poly.some((a, k) => {
    const c = poly[(k + 1) % poly.length], nx = c[1] - a[1], ny = a[0] - c[0];
    const side = (p: [number, number]) => (p[0] - a[0]) * nx + (p[1] - a[1]) * ny;
    const cornersSide = corners.map(side), polySide = poly.map(side);
    return (Math.min(...cornersSide) >= Math.max(...polySide)) || (Math.max(...cornersSide) <= Math.min(...polySide));
  });
}

/** Whether a point lies inside a convex outline (or on its edge). */
function insideOutline(poly: Array<[number, number]>, x: number, y: number): boolean {
  let sign = 0;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k], c = poly[(k + 1) % poly.length], s = Math.sign((c[0] - a[0]) * (y - a[1]) - (c[1] - a[1]) * (x - a[0]));
    if (s !== 0 && sign !== 0 && s !== sign) return false;
    if (s !== 0) sign = s;
  }
  return true;
}

/** Whether a segment passes through a convex outline: an end inside it, or the segment crossing one of its edges. */
function segmentOverOutline(seg: [number, number, number, number], poly: Array<[number, number]>): boolean {
  if (insideOutline(poly, seg[0], seg[1]) || insideOutline(poly, seg[2], seg[3])) return true;
  return poly.some((a, k) => { const c = poly[(k + 1) % poly.length]; return segmentsCross(seg, [a[0], a[1], c[0], c[1]]); });
}

type Placed = { box: ScreenBox; pin: TagWant; leader: [number, number, number, number] };
const leaderOf = (pin: TagWant, box: ScreenBox): [number, number, number, number] => { const [ex, ey] = leaderEnd(pin, box); return [pin.x, pin.y, ex, ey]; };

/** Places wants in the order given (indexes into wants), each at its last spot while that stays clear at its tier, else
 *  at the nearest clear spot of the strictest tier it can have. Returns the places and the layout's score. */
function placeInOrder(wants: TagWant[], order: number[], room: TagRoom, last: Array<TagSpot | null>): { places: Array<{ box: TagPlace; spot: TagSpot } | null>; score: number } {
  const pins = wants.map((t): ScreenBox => [t.x - 6, t.y - 6, t.x + 6, t.y + 6]);
  const placed: Placed[] = [], solids = room.solids ?? [];
  const short = Math.min(room.area[2] - room.area[0], room.area[3] - room.area[1]);
  const requiredCap = Math.max(REQUIRED_LEADER_FLOOR_PX, REQUIRED_LEADER_SHARE * short), optionalCap = Math.max(OPTIONAL_LEADER_PX, OPTIONAL_LEADER_SHARE * short);
  const crosses = (leader: [number, number, number, number], box: ScreenBox, pad: number) => segmentCrosses(leader[0], leader[1], leader[2], leader[3], box, pad);
  /** Whether a spot is clear at a tier, its leader no longer than cap; a new spot (fresh) keeps NEW_SPOT_EXTRA_PX more room. */
  const clear = (box: ScreenBox, pin: TagWant, tier: Tier, cap: number, fresh: boolean) => {
    const pad = TAG_CLEARANCE_PX + (fresh ? NEW_SPOT_EXTRA_PX : 0), a = room.area;
    if (box[0] < a[0] || box[1] < a[1] || box[2] > a[2] || box[3] > a[3]) return false;
    const [ex, ey] = leaderEnd(pin, box);
    if (Math.hypot(ex - pin.x, ey - pin.y) > cap) return false;
    if (room.keepOff.some((q) => overlaps(box, q, pad)) || pins.some((q) => overlaps(box, q, pad)) || placed.some((p) => overlaps(box, p.box, pad))) return false;
    if (solids.some((poly) => boxOverOutline(box, poly, pad))) return false;
    if (tier === 0 && room.boardTop.some((q) => overlaps(box, q, pad))) return false;
    const leader = leaderOf(pin, box);
    // A pin the fan covers (a part behind it) can't keep its leader off the fan; its label still keeps off.
    if (solids.some((poly) => !insideOutline(poly, pin.x, pin.y) && segmentOverOutline(leader, poly))) return false;
    if (tier < 2 && room.leaderKeepOff.some((q) => !(pin.x >= q[0] && pin.x <= q[2] && pin.y >= q[1] && pin.y <= q[3]) && crosses(leader, q, 0))) return false;
    return !placed.some((p) => crosses(leader, p.box, pad) || crosses(p.leader, box, pad) || segmentsCross(leader, p.leader));
  };
  const places: Array<{ box: TagPlace; spot: TagSpot } | null> = wants.map(() => null);
  let score = 0;
  for (const i of order) {
    const t = wants[i], was = last[i];
    const tiers: Tier[] = t.required ? [0, 1, 2, 3] : [0];
    const capOf = (tier: Tier) => (!t.required ? optionalCap : tier === 3 ? Infinity : requiredCap);
    let found: { box: TagPlace; spot: TagSpot } | null = null;
    if (was) { const box = boxAt(t, was.deg, was.len); if (clear(box, t, was.tier, capOf(was.tier), false)) found = { box, spot: was }; }
    // The way it stood first, then every way, nearest first, at the strictest tier that has a spot.
    const ways = was ? [was.deg, ...DIRECTIONS_DEG.filter((deg) => deg !== was.deg)] : DIRECTIONS_DEG;
    for (const tier of tiers) {
      for (const len of LEADER_LENGTHS_PX) {
        if (found || len > capOf(tier)) break;
        for (const deg of ways) { const box = boxAt(t, deg, len); if (clear(box, t, tier, capOf(tier), true)) { found = { box, spot: { deg, len, tier } }; break; } }
      }
      if (found) break;
    }
    places[i] = found;
    if (found) {
      const leader = leaderOf(t, found.box);
      placed.push({ box: found.box, pin: t, leader });
      score += Math.hypot(leader[2] - leader[0], leader[3] - leader[1]) + TIER_COST_PX[found.spot.tier] - (found.spot === was ? KEPT_SPOT_WORTH_PX : 0);
    }
    else score += t.required ? DROPPED_COST_PX.required : DROPPED_COST_PX.optional;
  }
  return { places, score };
}

/** Every order of a short list. */
const orders = (list: number[]): number[][] => (list.length <= 1 ? [list] : list.flatMap((first, k) => orders([...list.slice(0, k), ...list.slice(k + 1)]).map((rest) => [first, ...rest])));

/**
 * Places labels: each joined to its pin by a leader drawn whole, its box off the parts, the fan (solids), the pins, the page's
 * boxes and the labels placed before it, by TAG_CLEARANCE_PX; its leader crosses no label and no other leader. A label
 * keeps its last spot (last: the way, leader length and tier from its pin) while it stays clear at its tier, so labels
 * don't hop while nothing changes. When some label can't keep its spot, the required labels are laid out in every order
 * and the layout with the shortest leaders (TIER_COST_PX added for a looser spot) is taken, so one label's spot doesn't
 * push another's leader across the board. A required label prefers a spot off the board's top with a leader up to
 * REQUIRED_LEADER_SHARE of the screen's short side; failing that a spot over the board's top, then a leader over parts,
 * then any length. A label that isn't required shows only off the board with a short leader (OPTIONAL_LEADER_PX, or
 * OPTIONAL_LEADER_SHARE of the short side; null where it doesn't fit), after the required ones.
 */
export function placeTags(wants: TagWant[], room: TagRoom, last: Array<TagSpot | null> = []): Array<{ box: TagPlace; spot: TagSpot } | null> {
  const required = wants.flatMap((t, i) => (t.required ? [i] : [])), optional = wants.flatMap((t, i) => (t.required ? [] : [i]));
  const asGiven = placeInOrder(wants, [...required, ...optional], room, last);
  const kept = wants.every((_, i) => !last[i] || asGiven.places[i]?.spot === last[i]);
  if (kept && last.some(Boolean)) return asGiven.places;
  let best = asGiven;
  for (const order of orders(required).slice(1)) {
    const tried = placeInOrder(wants, [...order, ...optional], room, last);
    if (tried.score < best.score - 0.5) best = tried;
  }
  return best.places;
}

/** Where a label's leader ends: the point of its box nearest the pin, px. */
export const leaderEnd = (t: Pick<TagWant, 'x' | 'y'>, box: ScreenBox): [number, number] => [Math.min(Math.max(t.x, box[0]), box[2]), Math.min(Math.max(t.y, box[1]), box[3])];
