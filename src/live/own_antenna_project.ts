/**
 * The NobuRF project file for an imported board's own antenna, so the real
 * solver can solve the person's antenna in their browser. It takes the board's
 * two outer copper layers (tracks, pads, pours and vias) in a window around
 * the antenna footprint, on an FR-4 core of the board's thickness, and feeds
 * the antenna with a 50 ohm port from the back copper up to the feed line, at
 * the first mesh node next to the feed pad that copper spans on both layers. Where
 * no back copper lies under the feed line, the nearest inner ground fill under
 * it (a four-layer board's In1.Cu) is put in at its depth and fed from
 * instead. Where a part is fitted in series on the antenna's feed (a DC block,
 * a matching part), the port goes by the same rule from that part's
 * antenna-side pad instead, so the copper from the antenna to it is solved in
 * series as on the board, and the parts from there to the chip go on after the
 * solve (feed_parts.ts). The window is the whole board wherever its mesh fits
 * Live's cell limit, since all of the ground is part of a printed antenna.
 * Other inner layers and parts' bodies are left out, and the notes say so.
 */
import type { BoardArt } from './device/formats/board_design';
import { PAD_SIDE } from './device/formats/board_design';
import type { Device, OwnAntenna } from './device/device';
import { namesInWords } from './device/device';
import { pointInPolygon, signedPolygonArea } from '../import/geometry';
import { clipPolygonToRect, type SectionRect } from '../import/section';
import { planGrid } from '../project/rasterise';
import { parseProject } from '../project/schema';
import { isGroundNet, walkFeed, type ChainPart, type ChipReference, type FeedWalk } from './feed_parts';

/** Why an imported board's antenna can't be solved, said to the person. */
export class OwnAntennaUnsolvable extends Error {}

type Point = [number, number];
/** An axis-aligned box in board mm. */
type Window = SectionRect;

const C_MM_GHZ = 299.792458;
/** The mesh cell at most; the core is cut into whole cells no bigger than this. */
const MAX_CELL_MM = 0.3;
/** Most cells Live asks of a visitor's GPU: past this a solve takes minutes even on a fast card. */
export const OWN_ANTENNA_MAX_CELLS = 12_000_000;
/**
 * The least copper round the antenna footprint worth solving with it. The ground is half of a printed antenna, all of
 * it: cut 16 mm out, a 52 mm board that reads 2.48 GHz whole read 2.63 GHz (docs/research/live-enclosure/LOW-READINGS.md).
 */
const LEAST_WINDOW_MARGIN_MM = 16;
/** Absorbing layers on every side of the solve, in cells. */
const PML_CELLS = 8;
/** How far from the feed pad, along its feed line, the port may sit to find copper on the back under it. */
const FEED_SEARCH_MM = 6;
const ROUND_SIDES = 16;
/** A length as the project writes it: millimeters to four decimals, which is what the solver meshes. */
const writtenMm = (x: number) => Number(x.toFixed(4));
const mm = (x: number) => `${writtenMm(x)} mm`;

export { isGroundNet };

/** The middle of the 2.4 GHz band (2.400 to 2.4835 GHz), where a footprint that says 2.4 GHz is meant to work. */
const MIDDLE_OF_2G4_GHZ = 2.44;

/** The band the antenna is meant to cover: the 2.4 GHz band, or 1.5 % either side of another named frequency. */
function intendedBandGHz(centerGHz: number): [number, number] {
  return centerGHz === MIDDLE_OF_2G4_GHZ ? [2.4, 2.4835] : [centerGHz * 0.985, centerGHz * 1.015];
}

/**
 * The frequency an antenna footprint is meant for: a number with its unit (2.4 GHz, 868 MHz) or the 2.4 GHz band's
 * usual names (2G4, SWRA117, Wi-Fi, BLE). A name with no unit (LTE_4G) or with several bands (2.4/5 GHz) is not taken
 * as one: the solve then looks round 2.4 GHz and says so.
 */
export function antennaBand(own: Pick<OwnAntenna, 'footprint' | 'label'>): { centerGHz: number; named: boolean } {
  const text = `${own.footprint} ${own.label}`;
  if (/\d\s*\/\s*\d+(?:[.,]\d+)?\s*[GM]HZ/i.test(text)) return { centerGHz: MIDDLE_OF_2G4_GHZ, named: false };
  // A range with one unit (2.4-2.5GHz, 2400-2500 MHz) names its middle.
  const range = /(\d+(?:[.,]\d+)?)\s*[-–]\s*(\d+(?:[.,]\d+)?)\s*([GM])HZ(?![A-Z0-9])/i.exec(text);
  if (range) {
    const scale = range[3].toUpperCase() === 'M' ? 1000 : 1;
    const middle = (Number(range[1].replace(',', '.')) + Number(range[2].replace(',', '.'))) / 2 / scale;
    return { centerGHz: middle >= 2.4 && middle <= 2.5 ? MIDDLE_OF_2G4_GHZ : middle, named: true };
  }
  const named = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*([GM])HZ(?![A-Z0-9])/gi)].map((m) => Number(m[1].replace(',', '.')) / (m[2].toUpperCase() === 'M' ? 1000 : 1));
  const distinct = [...new Set(named.map((ghz) => (Math.abs(ghz - 2.4) < 0.05 ? MIDDLE_OF_2G4_GHZ : ghz)))];
  if (distinct.length === 1) return { centerGHz: distinct[0], named: true };
  if (distinct.length === 0 && /(?<![A-Z0-9])2G4(?![A-Z0-9])|SWRA117|2450|(?<![A-Z])(?:WIFI|BLE|BLUETOOTH)(?![A-Z])/i.test(text)) return { centerGHz: MIDDLE_OF_2G4_GHZ, named: true };
  return { centerGHz: MIDDLE_OF_2G4_GHZ, named: false };
}

/** The feed pad: the one antenna pad on a net that isn't ground. */
export function feedPad(own: OwnAntenna): OwnAntenna['pads'][number] {
  const signal = own.pads.filter((p) => p.net.trim() && !isGroundNet(p.net));
  if (signal.length === 1) return signal[0];
  const named = own.pads.filter((p) => /^(1|A|ANT|FEED|RF|RF_?IN|SIG)$/i.test(p.name));
  if (signal.length === 0 && named.length === 1) return named[0];
  if (signal.length > 1) throw new OwnAntennaUnsolvable(`${own.ref} has ${signal.length} pads on signal nets (${signal.map((p) => `${p.name} on ${p.net}`).join(', ')}), so the solve can't tell which one feeds it.`);
  throw new OwnAntennaUnsolvable(`None of ${own.ref}'s pads is wired to a signal net, so the solve can't tell which one feeds it.`);
}

// ---------------------------------------------------------------- geometry

/** Corners of a pad: a turned rectangle, or a polygon round an oval or circle. */
function padOutline(x: number, y: number, w: number, h: number, angle: number, round: boolean): Point[] {
  const c = Math.cos(angle), s = Math.sin(angle);
  const local: Point[] = round
    ? Array.from({ length: ROUND_SIDES }, (_, k): Point => [(w / 2) * Math.cos((2 * Math.PI * k) / ROUND_SIDES), (h / 2) * Math.sin((2 * Math.PI * k) / ROUND_SIDES)])
    : [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  return local.map(([lx, ly]): Point => [x + lx * c - ly * s, y + lx * s + ly * c]);
}

/** A track from (x0, y0) to (x1, y1), width w, as a closed outline with round ends. */
function trackOutline(x0: number, y0: number, x1: number, y1: number, w: number): Point[] {
  const len = Math.hypot(x1 - x0, y1 - y0), r = w / 2;
  if (len < 1e-6) return padOutline(x0, y0, w, w, 0, true);
  const ux = (x1 - x0) / len, uy = (y1 - y0) / len, a = Math.atan2(uy, ux), half = ROUND_SIDES / 2;
  const cap = (cx: number, cy: number, from: number): Point[] => Array.from({ length: half + 1 }, (_, k): Point => {
    const t = from + (Math.PI * k) / half;
    return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
  });
  return [...cap(x1, y1, a - Math.PI / 2), ...cap(x0, y0, a + Math.PI / 2)];
}

const flatToPoints = (pts: ArrayLike<number>): Point[] => Array.from({ length: pts.length / 2 }, (_, k): Point => [pts[2 * k], pts[2 * k + 1]]);

/** An inner layer's ground fill: its outlines, and how far under the front copper it sits (middle to middle). */
export interface InnerGround { layer: string; depthMm: number; depthGuessed: boolean; pours: Point[][] }

/**
 * The board's outer copper as outlines per side, the back's pours (its ground planes), the vias, and the ground fills
 * on inner layers, nearest the front first.
 */
export interface OuterCopper { front: Point[][]; back: Point[][]; backPours: Point[][]; vias: Array<{ x: number; y: number; drill: number; dia: number }>; innerGround: InnerGround[] }

/** The box round a shape. */
const boxOf = (shape: Point[]): Window => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of shape) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
};
const boxesMeet = (a: Window, b: Window, slackMm = 0) => a.x1 + slackMm >= b.x0 && b.x1 + slackMm >= a.x0 && a.y1 + slackMm >= b.y0 && b.y1 + slackMm >= a.y0;
/** Whether a shape's box meets the window. */
const meets = (shape: Point[], w: Window) => boxesMeet(boxOf(shape), w);

/** The outer copper that meets the window; nothing farther off is outlined, so a big board stays quick. */
export function outerCopper(art: BoardArt, within: Window): OuterCopper {
  if (!art.padSides) throw new OwnAntennaUnsolvable('This board file doesn\'t say which copper layers its pads are on, so the solve can\'t build the antenna\'s copper.');
  const out: OuterCopper = { front: [], back: [], backPours: [], vias: [], innerGround: [] };
  const near = (x: number, y: number, reach: number) => x + reach >= within.x0 && x - reach <= within.x1 && y + reach >= within.y0 && y - reach <= within.y1;
  const t = art.traces;
  for (let i = 0; i < t.length; i += 6) {
    const reach = t[i + 4] / 2;
    if (!near(t[i], t[i + 1], reach) && !near(t[i + 2], t[i + 3], reach) && !meets([[t[i], t[i + 1]], [t[i + 2], t[i + 3]]], within)) continue;
    (t[i + 5] ? out.back : out.front).push(trackOutline(t[i], t[i + 1], t[i + 2], t[i + 3], t[i + 4]));
  }
  const p = art.pads;
  for (let i = 0, k = 0; i < p.length; i += 6, k++) {
    if (!near(p[i], p[i + 1], Math.max(p[i + 2], p[i + 3]))) continue;
    const outline = padOutline(p[i], p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5] === 1);
    const side = art.padSides[k];
    if (side !== PAD_SIDE.back) out.front.push(outline);
    if (side !== PAD_SIDE.front) out.back.push(outline);
    // A pad on both sides is plated through: it joins the layers (a printed antenna's short to ground is one). The
    // file's drill isn't kept, so the barrel is taken as half the pad's smaller side.
    if (side === PAD_SIDE.both) out.vias.push({ x: p[i], y: p[i + 1], dia: Math.min(p[i + 2], p[i + 3]), drill: Math.min(p[i + 2], p[i + 3]) / 2 });
  }
  for (const pour of art.pours) {
    const outline = flatToPoints(pour.pts);
    if (!meets(outline, within)) continue;
    if (pour.back) { out.back.push(outline); out.backPours.push(outline); } else out.front.push(outline);
  }
  for (const pour of art.innerPours ?? []) {
    const outline = flatToPoints(pour.pts);
    if (!isGroundNet(pour.net) || !meets(outline, within)) continue;
    let layer = out.innerGround.find((g) => g.layer === pour.layer);
    if (!layer) out.innerGround.push(layer = { layer: pour.layer, depthMm: pour.depthMm, depthGuessed: pour.depthGuessed, pours: [] });
    layer.pours.push(outline);
  }
  out.innerGround.sort((a, b) => a.depthMm - b.depthMm);
  const v = art.vias;
  for (let i = 0; i < v.length; i += 4) {
    if (!near(v[i], v[i + 1], v[i + 2])) continue;
    out.vias.push({ x: v[i], y: v[i + 1], dia: v[i + 2], drill: v[i + 3] });
    const ring = padOutline(v[i], v[i + 1], v[i + 2], v[i + 2], 0, true);
    out.front.push(ring);
    out.back.push(ring);
  }
  return out;
}

const onCopper = (layer: Point[][], q: Point) => layer.some((poly) => pointInPolygon(poly, q));

/** How close the port may come to a via: two cells, so the port's column and the via's barrel never share a cell. */
const PORT_CLEAR_OF_VIA_MM = 0.65;

/** How finely a line is checked for a break in its copper: a track leaving a pad at a slant can leave a notch under 0.01 mm. */
const COPPER_CHECK_MM = 0.002;

/** Whether copper covers all of the straight line between two points. */
function copperAllAlong(layer: Point[][], from: Point, to: Point): boolean {
  const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / COPPER_CHECK_MM));
  for (let k = 0; k <= steps; k++) if (!onCopper(layer, [from[0] + ((to[0] - from[0]) * k) / steps, from[1] + ((to[1] - from[1]) * k) / steps])) return false;
  return true;
}

/**
 * Where the port goes: the first point, from the feed pad's center along the front tracks that leave it (within
 * FEED_SEARCH_MM along them), whose nearest mesh node the solver takes as a port: the front copper is joined to that
 * point, it and the ground both run a cell either way from the node, in x or in y (copperSpansNode in
 * src/project/rasterise.ts), and no via is within PORT_CLEAR_OF_VIA_MM. The port is put on the node itself. The ground is a back pour (the ground plane); where none lies under the feed line, the nearest inner
 * ground fill that does (inner is then that layer). Tracks wholly inside the antenna footprint are the antenna's own
 * arms and are not walked, nor are the stubs to `stubPads` (see stubTracks).
 */
export function feedPoint(feed: OwnAntenna['pads'][number], footprint: Window, art: BoardArt, copper: OuterCopper, mesh: { x0: number; y0: number; cellMm: number }, stubPads: Point[][] = []): { at: Point; inner: InnerGround | null } {
  // Only copper within the walk's reach can hold the port, so the point-in-polygon tests skip the rest of the window.
  const reach = FEED_SEARCH_MM + Math.max(feed.wMm, feed.hMm);
  const walkBox: Window = { x0: feed.xMm - reach, y0: feed.yMm - reach, x1: feed.xMm + reach, y1: feed.yMm + reach };
  const front = copper.front.filter((poly) => meets(poly, walkBox));
  const clearOfVias = ([x, y]: Point) => copper.vias.every((v) => Math.hypot(v.x - x, v.y - y) > PORT_CLEAR_OF_VIA_MM + v.dia / 2);
  const padPoly = padOutline(feed.xMm, feed.yMm, feed.wMm, feed.hMm, feed.angleRad, feed.round);
  const inFootprint = ([x, y]: Point) => x >= footprint.x0 && x <= footprint.x1 && y >= footprint.y0 && y <= footprint.y1;
  const segments: Array<{ ends: [Point, Point]; w: number }> = [];
  const t = art.traces;
  for (let i = 0; i < t.length; i += 6) {
    const ends: [Point, Point] = [[t[i], t[i + 1]], [t[i + 2], t[i + 3]]];
    if (!t[i + 5] && !(inFootprint(ends[0]) && inFootprint(ends[1]))) segments.push({ ends, w: t[i + 4] });
  }
  const stubs = stubTracks(segments, stubPads, padPoly);
  let groundUnderFeedLine = false;
  /** The first mesh node of the walk with this ground under it, or null. */
  const walkOver = (groundPours: Point[][]): Point | null => {
    const ground = groundPours.filter((poly) => meets(poly, walkBox));
    const { x0, y0, cellMm } = mesh;
    const spansNode = (layer: Point[][], [x, y]: Point) => [[cellMm, 0], [0, cellMm]].some(([dx, dy]) => copperAllAlong(layer, [x - dx, y - dy], [x + dx, y + dy]));
    const portNodeAt = (q: Point): Point | null => {
      if (!onCopper(ground, q) || !onCopper(front, q)) return null;
      groundUnderFeedLine = true;
      const node: Point = [x0 + Math.round((q[0] - x0) / cellMm) * cellMm, y0 + Math.round((q[1] - y0) / cellMm) * cellMm];
      return clearOfVias(node) && copperAllAlong(front, q, node) && spansNode(front, node) && spansNode(ground, node) ? node : null;
    };
    const atPad = portNodeAt([feed.xMm, feed.yMm]);
    if (atPad) return atPad;
    const used = new Set<number>(stubs);
    // Each step of the walk: the point reached and how far along the tracks it is (0: still on the pad).
    let frontier: Array<{ at: Point; walkedMm: number }> = [{ at: [feed.xMm, feed.yMm], walkedMm: 0 }];
    while (frontier.length) {
      const next: typeof frontier = [];
      for (const { at, walkedMm } of frontier) {
        for (let k = 0; k < segments.length; k++) {
          if (used.has(k)) continue;
          const { ends, w } = segments[k];
          const joins = (p: Point) => (walkedMm === 0 ? pointInPolygon(padPoly, p) : Math.hypot(p[0] - at[0], p[1] - at[1]) < w / 2);
          const [from, to] = joins(ends[0]) ? ends : joins(ends[1]) ? [ends[1], ends[0]] : [null, null];
          if (!from || !to) continue;
          used.add(k);
          const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
          for (let d = 0; d <= len && walkedMm + d <= FEED_SEARCH_MM; d += 0.05) {
            const q: Point = [from[0] + ((to[0] - from[0]) * d) / Math.max(len, 1e-9), from[1] + ((to[1] - from[1]) * d) / Math.max(len, 1e-9)];
            const node = portNodeAt(q);
            if (node) return node;
          }
          if (walkedMm + len < FEED_SEARCH_MM) next.push({ at: to, walkedMm: walkedMm + Math.max(len, 1e-6) });
        }
      }
      frontier = next;
    }
    return null;
  };
  const overBack = walkOver(copper.backPours);
  if (overBack) return { at: overBack, inner: null };
  for (const inner of copper.innerGround) {
    const at = walkOver(inner.pours);
    if (at) return { at, inner };
  }
  const near = `within ${FEED_SEARCH_MM} mm of ${feed.name ? `pad ${feed.name}` : 'the feed pad'}`;
  if (groundUnderFeedLine) throw new OwnAntennaUnsolvable(`The feed line has ground under it, but ${near} it has no place clear of vias where it is as wide as the solve's ${mesh.cellMm.toFixed(2)} mm mesh needs, so there is nowhere to feed the antenna.`);
  const where = copper.innerGround.length ? `on the back or on ${namesInWords(copper.innerGround.map((g) => g.layer))}` : 'on the back or on an inner layer';
  throw new OwnAntennaUnsolvable(`No ground plane under the feed line, ${where}, ${near}, so there is nowhere for the solve to feed the antenna against ground.`);
}

/**
 * The tracks of each stub that ends on one of `stubPads` and nowhere else (a part to ground off the feed): from that pad
 * back along the tracks to where they meet another track or reach the start pad. A pad the line runs on through is no
 * stub's end. A track joins another where its end lies within half its width of the other's end, as the walk joins them.
 */
function stubTracks(segments: Array<{ ends: [Point, Point]; w: number }>, stubPads: Point[][], startPad: Point[]): Set<number> {
  const stub = new Set<number>();
  for (const stubPad of stubPads) {
    const onPad = segments.flatMap((seg, k) => seg.ends.flatMap((end, e) => (pointInPolygon(stubPad, end) ? [{ k, far: seg.ends[1 - e] }] : [])));
    if (onPad.length !== 1) continue;
    let { k, far } = onPad[0];
    for (;;) {
      stub.add(k);
      if (pointInPolygon(startPad, far)) break;
      const joined = segments.flatMap((seg, j) => (stub.has(j) ? [] : seg.ends.flatMap((end, e) => (Math.hypot(end[0] - far[0], end[1] - far[1]) < seg.w / 2 ? [{ k: j, far: seg.ends[1 - e] }] : []))));
      if (joined.length !== 1) break;
      ({ k, far } = joined[0]);
    }
  }
  return stub;
}

/**
 * The port on the first part fitted in series on the feed: placed by feedPoint's rule (the nearest mesh node that
 * front copper joined to it and ground each span by a cell either way, no via too close, walking FEED_SEARCH_MM along
 * the tracks) from the part's antenna-side pad, toward the antenna rather than out along a stub to a part to ground,
 * with the closed jumpers on the way bridged in copper, as solder closes them. Null when the pad is on the back, or no
 * such node lies inside the solve's window a cell clear of its edge: the port then stays at the antenna's own pad.
 */
function portOnPart(walk: FeedWalk, footprint: Window, art: BoardArt, copper: OuterCopper, window: Window, mesh: { x0: number; y0: number; cellMm: number }): { at: Point; inner: InnerGround | null; bridges: Point[][] } | null {
  const pad = walk.port!.pad;
  if (pad.side === 'back') return null;
  const bridges = walk.bridged.filter((jumper) => jumper.pads.every((q) => q.side !== 'back')).map((jumper) => bridgeOutline(jumper.pads));
  let placed: { at: Point; inner: InnerGround | null };
  const shuntPads = walk.shuntsBeforePort.filter(({ pad: q }) => q.side !== 'back').map(({ pad: q }) => padOutline(q.xMm, q.yMm, q.wMm, q.hMm, q.angleRad, q.round));
  try { placed = feedPoint(pad, footprint, art, { ...copper, front: [...copper.front, ...bridges] }, mesh, shuntPads); }
  catch (e) { if (e instanceof OwnAntennaUnsolvable) return null; throw e; }
  const [x, y] = placed.at;
  const inside = x > window.x0 + mesh.cellMm && x < window.x1 - mesh.cellMm && y > window.y0 + mesh.cellMm && y < window.y1 - mesh.cellMm;
  return inside ? { ...placed, bridges } : null;
}

/** The outline round a closed jumper's two pads: the solder that closes it, as copper. */
function bridgeOutline(pads: Array<{ xMm: number; yMm: number; wMm: number; hMm: number; angleRad: number; round: boolean }>): Point[] {
  const pts = pads.flatMap((q) => padOutline(q.xMm, q.yMm, q.wMm, q.hMm, q.angleRad, q.round)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Point[]) => {
    const h: Point[] = [];
    for (const p of list) { while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop(); h.push(p); }
    return h.slice(0, -1);
  };
  return [...half(pts), ...half([...pts].reverse())];
}

/** Distance from a point to the segment a to b. */
function toSegment([px, py]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** An outline with its box, so shapes far apart are passed over without looking at their corners. */
interface Boxed { pts: Point[]; box: Window }
const boxed = (pts: Point[]): Boxed => ({ pts, box: boxOf(pts) });

/** Whether two outlines share copper: one holds a corner of the other, or their edges cross. */
function outlinesTouch(a: Boxed, b: Boxed): boolean {
  if (!boxesMeet(a.box, b.box)) return false;
  if (a.pts.some((q) => pointInPolygon(b.pts, q)) || b.pts.some((q) => pointInPolygon(a.pts, q))) return true;
  const cross = (o: Point, p: Point, q: Point) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  for (let i = 0; i < a.pts.length; i++) {
    const a0 = a.pts[i], a1 = a.pts[(i + 1) % a.pts.length];
    for (let j = 0; j < b.pts.length; j++) {
      const b0 = b.pts[j], b1 = b.pts[(j + 1) % b.pts.length];
      if (cross(a0, a1, b0) * cross(a0, a1, b1) <= 0 && cross(b0, b1, a0) * cross(b0, b1, a1) <= 0) return true;
    }
  }
  return false;
}

/** How finely the feed's edge is walked for its gap to the copper beside it. */
const FEED_GAP_STEP_MM = 0.02;
/** How far past the feed's edge other copper is looked for. */
const FEED_GAP_REACH_MM = 1;
/**
 * How much of the feed's edge has to run closer than a cell to the copper beside it before the reading is called rough:
 * a pad's corner or a short pinch moves the line's capacitance little, a run along the line moves it a lot.
 */
const NARROW_FEED_LEAST_MM = 1;

/**
 * The gap from the feed's copper, between the port and the antenna, to the other front copper beside it: at each point
 * along the feed's edge, FEED_GAP_STEP_MM apart, the distance to the nearest front copper not joined to the feed, where
 * that is within FEED_GAP_REACH_MM. The feed's copper is the antenna's feed pad, then the front tracks joined to it
 * outside the antenna's footprint (inside it they are the antenna's own arms) and `joinable` (the pads of parts on the
 * feed's nets, the solder over closed jumpers), followed from the feed pad shape by touching shape and ending at the
 * copper the port sits on. Points of the feed's edge inside copper joined to it are inside the feed, not beside it.
 */
function feedGapsMm(feed: OwnAntenna['pads'][number], joinable: Point[][], footprint: Window, art: BoardArt, front: Point[][], port: Point): number[] {
  const inFootprint = ([x, y]: Point) => x >= footprint.x0 && x <= footprint.x1 && y >= footprint.y0 && y <= footprint.y1;
  const candidates = joinable.map(boxed);
  const t = art.traces;
  for (let i = 0; i < t.length; i += 6) {
    if (!t[i + 5] && !(inFootprint([t[i], t[i + 1]]) && inFootprint([t[i + 2], t[i + 3]]))) candidates.push(boxed(trackOutline(t[i], t[i + 1], t[i + 2], t[i + 3], t[i + 4])));
  }
  const feedShapes = [boxed(padOutline(feed.xMm, feed.yMm, feed.wMm, feed.hMm, feed.angleRad, feed.round))];
  const taken = new Set<Boxed>();
  for (let k = 0; k < feedShapes.length; k++) {
    if (pointInPolygon(feedShapes[k].pts, port)) continue;
    for (const shape of candidates) if (!taken.has(shape) && outlinesTouch(feedShapes[k], shape)) { taken.add(shape); feedShapes.push(shape); }
  }
  const feedBox = feedShapes.map((f) => f.box).reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }));
  const near = front.map(boxed).filter((shape) => boxesMeet(shape.box, feedBox, FEED_GAP_REACH_MM));
  const joined = near.filter((shape) => feedShapes.some((f) => outlinesTouch(f, shape)));
  const edges = near.filter((shape) => !joined.includes(shape))
    .flatMap(({ pts }) => pts.map((p, k): [Point, Point] => [p, pts[(k + 1) % pts.length]]))
    .filter((edge) => boxesMeet(boxOf(edge), feedBox, FEED_GAP_REACH_MM));
  const gaps: number[] = [];
  for (const shape of feedShapes) {
    const others = [...feedShapes, ...joined].filter((other) => other !== shape);
    const pts = shape.pts;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], b = pts[(k + 1) % pts.length], steps = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / FEED_GAP_STEP_MM));
      for (let s = 0; s < steps; s++) {
        const q: Point = [a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps];
        if (others.some((o) => q[0] >= o.box.x0 && q[0] <= o.box.x1 && q[1] >= o.box.y0 && q[1] <= o.box.y1 && pointInPolygon(o.pts, q))) continue;
        let gap = Infinity;
        for (const [e0, e1] of edges) gap = Math.min(gap, toSegment(q, e0, e1));
        if (gap <= FEED_GAP_REACH_MM) gaps.push(gap);
      }
    }
  }
  return gaps;
}

/** The narrowest gap beside the feed, mm, when NARROW_FEED_LEAST_MM or more of its edge runs closer than a cell; else null. */
function narrowFeedGapMm(feed: OwnAntenna['pads'][number], joinable: Point[][], footprint: Window, art: BoardArt, front: Point[][], port: Point, cellMm: number): number | null {
  const underACell = feedGapsMm(feed, joinable, footprint, art, front, port).filter((gap) => gap < cellMm);
  return underACell.length * FEED_GAP_STEP_MM >= NARROW_FEED_LEAST_MM ? Math.min(...underACell) : null;
}

/** The parts on the feed as the plan reports them. Live's reading leaves them out; the validation scripts
 *  (validation/live/board-search/match_network.ts) put the chain on the solved impedance. */
export interface FeedMatching {
  /** The part whose antenna-side pad holds the port, or null when the port stays at the antenna's feed pad. */
  port: { part: string; pad: string; net: string } | null;
  /** From the antenna side to the chip: the parts past the port (empty when the port didn't move). */
  chain: ChainPart[];
  /** Whether the chain is whole, from the port to the chip, and if not, why. */
  applied: boolean;
  whyNot: string | null;
  notFitted: string[];
  unread: string[];
  chip: { ref: string; value: string } | null;
  /** The chip maker's RF impedance, for the validation scripts; null: Live has none for this chip. */
  reference: ChipReference | null;
}

/** Why the port can't sit on the first fitted part's pad: it is on the back, or this. */
const NO_GROUND_AT_PART = `has no mesh node within ${FEED_SEARCH_MM} mm of it along the feed with ground under it, clear of vias, inside the solve's window`;
const listWords = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** The solver's slack for a mesh line on a via's rim or the board's edge (EDGE_TOLERANCE_MM in src/project/rasterise.ts). */
const SOLVER_EDGE_TOLERANCE_MM = 1e-9;

/** The mesh line nearest a point, a tie going to the later line, as the solver's nearestLine does. */
function nearestMeshLine(lines: ArrayLike<number>, at: number): number {
  let best = 0;
  for (let i = 1; i < lines.length; i++) if (Math.abs(lines[i] - at) <= Math.abs(lines[best] - at)) best = i;
  return best;
}

/**
 * The vias the solver takes: no two on a mesh node, and none reaching a node off the board. Nodes are picked as the
 * solver picks them (rasterise.ts, the via section), on the solver's own mesh lines (planGrid) and the via's written
 * position and drill: the nodes inside its drill, or the nearest one when it holds none. Wider drills go first, so
 * where two meet the bigger barrel stands for both; two vias that close join the same layers at one place on this mesh.
 */
export function viasOnTheirOwnNodes<V extends { x: number; y: number; drill: number }>(vias: V[], window: Window, mesh: { x: ArrayLike<number>; y: ArrayLike<number> }): V[] {
  const width = writtenMm(window.x1 - window.x0), height = writtenMm(window.y1 - window.y0), tol = SOLVER_EDGE_TOLERANCE_MM;
  const taken = new Set<string>();
  const kept: V[] = [];
  for (const v of [...vias].sort((a, b) => b.drill - a.drill)) {
    const x = writtenMm(v.x - window.x0), y = writtenMm(v.y - window.y0), r = writtenMm(v.drill) / 2;
    const span = (lines: ArrayLike<number>, at: number, node: number): [number, number] => {
      let lo = node, hi = node;
      while (lo > 1 && lines[lo - 1] >= at - r - tol) lo--;
      while (hi < lines.length - 2 && lines[hi + 1] <= at + r + tol) hi++;
      return [lo, hi];
    };
    const ci = nearestMeshLine(mesh.x, x), cj = nearestMeshLine(mesh.y, y);
    const [i0, i1] = span(mesh.x, x, ci), [j0, j1] = span(mesh.y, y, cj);
    const nodes: Array<[number, number]> = [];
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (Math.hypot(mesh.x[i] - x, mesh.y[j] - y) <= r + tol) nodes.push([i, j]);
    if (!nodes.length) nodes.push([ci, cj]);
    const offBoard = nodes.some(([i, j]) => mesh.x[i] < -tol || mesh.x[i] > width + tol || mesh.y[j] < -tol || mesh.y[j] > height + tol);
    const keys = nodes.map(([i, j]) => `${i},${j}`);
    if (offBoard || keys.some((k) => taken.has(k))) continue;
    for (const k of keys) taken.add(k);
    kept.push(v);
  }
  return kept;
}

/** The solver project for the antenna on an imported board, with what it left out. */
export interface OwnAntennaPlan {
  project: Record<string, unknown>;
  window: Window;
  feed: { xMm: number; yMm: number; pad: string };
  centerGHz: number;
  /** The band it is meant to cover, for the result to be judged against. */
  bandGHz: [number, number];
  notes: string[];
  /** Why the result is rough before it runs: what the window leaves out of the board, or a feed drawn finer than the mesh. */
  roughBecause: string[];
  /** The solver's cell count, window, air and absorbing layers together, known before the solve starts. */
  cells: number;
  /** The parts on the antenna's feed, read from the board file; null when the file doesn't tie pads to parts. */
  matching: FeedMatching | null;
}

/**
 * The solver project for this board's own antenna, in at most `maxCells` mesh cells where the least window allows it.
 * `coreCells` cuts the core into that many cells instead of the fewest no bigger than MAX_CELL_MM, for mesh convergence
 * checks run from scripts; Live always takes the default.
 */
export function ownAntennaProject(device: Device, art: BoardArt, maxCells = OWN_ANTENNA_MAX_CELLS, coreCells?: number): OwnAntennaPlan {
  if (coreCells !== undefined && !(Number.isInteger(coreCells) && coreCells >= 1)) throw new Error(`coreCells must be a whole number of cells, at least 1, got ${coreCells}`);
  const own = device.ownAntenna;
  if (!own) throw new OwnAntennaUnsolvable('This board has no antenna footprint, so there is no antenna of its own to solve.');
  if (own.unsolvableBecause) throw new OwnAntennaUnsolvable(own.unsolvableBecause);
  const { lengthMm: L, widthMm: W, thicknessMm: h } = device.board;
  const board: Window = { x0: 0, y0: 0, x1: L, y1: W };
  const band = antennaBand(own);
  // A uniform mesh: a graded one puts a line on every copper edge, and a real board's thousands of pads and pour
  // corners take minutes to grade. The core is a whole number of cells of at most MAX_CELL_MM, so the board keeps its
  // thickness; a 0.5 mm meander is then under two cells wide. Air a tenth of a wavelength deep at the band's middle
  // round the board, inside the absorbing layers. Conformal copper, so a slanted or curved meander keeps its length:
  // as stairs on a 0.3 mm mesh it reads longer, and a test board's match landed 9 % low.
  const boardCells = coreCells ?? Math.ceil(h / MAX_CELL_MM), cell = h / boardCells;
  const airCells = Math.ceil(C_MM_GHZ / band.centerGHz / 10 / cell);
  // Counted as the solver counts them (uniform mesh in src/project/rasterise.ts), on the cell as the project writes it.
  const cellsAcross = (mmWide: number) => Math.ceil(writtenMm(mmWide) / writtenMm(cell) - 1e-9) + 2 * (airCells + PML_CELLS);
  const cellsIn = (w: Window) => cellsAcross(w.x1 - w.x0) * cellsAcross(w.y1 - w.y0) * (boardCells + 2 * (airCells + PML_CELLS));
  const windowWithin = (marginMm: number): Window => ({
    x0: Math.max(board.x0, own.x0Mm - marginMm), y0: Math.max(board.y0, own.y0Mm - marginMm),
    x1: Math.min(board.x1, own.x1Mm + marginMm), y1: Math.min(board.y1, own.y1Mm + marginMm),
  });
  // The whole board where it fits, else as much of it round the antenna as does.
  let marginMm = Math.max(LEAST_WINDOW_MARGIN_MM, Math.ceil(Math.max(own.x0Mm - board.x0, own.y0Mm - board.y0, board.x1 - own.x1Mm, board.y1 - own.y1Mm)));
  while (marginMm > LEAST_WINDOW_MARGIN_MM && cellsIn(windowWithin(marginMm)) > maxCells) marginMm--;
  const window = windowWithin(marginMm);
  const cells = cellsIn(window);
  const copper = outerCopper(art, window);
  const pad = feedPad(own);
  const footprint: Window = { x0: own.x0Mm, y0: own.y0Mm, x1: own.x1Mm, y1: own.y1Mm };
  const feedMesh = { x0: window.x0, y0: window.y0, cellMm: writtenMm(cell) };
  // The first part fitted in series on the feed takes the port, placed from its antenna-side pad by the same rule as
  // the antenna's own pad. A board file that doesn't tie pads to parts (another format, an older scene) has no feed
  // parts: the port stays.
  const walk = own.feedParts ? walkFeed(own, pad.net) : null;
  const onPart = walk?.port ? portOnPart(walk, footprint, art, copper, window, feedMesh) : null;
  if (onPart) copper.front.push(...onPart.bridges);
  const { at, inner } = onPart ?? feedPoint(pad, footprint, art, copper, feedMesh);
  if (inner && boardCells < 2) throw new OwnAntennaUnsolvable(`The board is ${h.toFixed(2)} mm thick, one cell of the solve's mesh, so its inner ground on ${inner.layer} has no cell of its own to sit on.`);
  const clipped = (layer: Point[][]) => layer.flatMap((p) => clipPolygonToRect(p, window)).filter((p) => p.length >= 3 && Math.abs(signedPolygonArea(p)) > 1e-6);
  const front = clipped(copper.front), back = clipped(copper.back), innerGround = inner ? clipped(inner.pours) : [];
  if (!back.length && !innerGround.length) throw new OwnAntennaUnsolvable('The board has no copper on its back or an inner ground near the antenna, so there is no ground for the solve to feed it against.');
  // The project's frame puts the window's corner at 0, 0, so its numbers stay short.
  const shift = (p: Point[]) => p.map(([x, y]): [string, string] => [mm(x - window.x0), mm(y - window.y0)]);
  const shapes = (layer: Point[][], name: string) => layer.map((p, k) => ({ id: `${name}-${k + 1}`, op: 'add', polygon: shift(p) }));
  const outline: Point[] = [[window.x0, window.y0], [window.x1, window.y0], [window.x1, window.y1], [window.x0, window.y1]];

  const fMin = band.centerGHz * 0.6, fMax = band.centerGHz * 1.4;
  // An inner ground sits on the nearest whole cell under the front, and never on the front or the back.
  const innerDepthMm = inner ? Math.min(boardCells - 1, Math.max(1, Math.round(inner.depthMm / cell))) * cell : 0;
  const pml = { type: 'pml', cells: PML_CELLS };
  const project = {
    noburf_project: 1,
    name: `noburf-live-${own.ref.toLowerCase()}`,
    variables: {},
    materials: {},
    stackup: inner ? [
      { type: 'copper', name: 'bottom', material: 'pec' },
      { type: 'dielectric', name: 'core', material: 'FR-4', thickness: mm(h - innerDepthMm) },
      { type: 'copper', name: 'inner_ground', material: 'pec' },
      { type: 'dielectric', name: 'over_ground', material: 'FR-4', thickness: mm(innerDepthMm) },
      { type: 'copper', name: 'top', material: 'pec' },
    ] : [
      { type: 'copper', name: 'bottom', material: 'pec' },
      { type: 'dielectric', name: 'core', material: 'FR-4', thickness: mm(h) },
      { type: 'copper', name: 'top', material: 'pec' },
    ],
    board: { outline: shift(outline) },
    geometry: inner
      ? { bottom: shapes(back, 'bottom'), inner_ground: shapes(innerGround, 'inner-ground'), top: shapes(front, 'top') }
      : { bottom: shapes(back, 'bottom'), top: shapes(front, 'top') },
    ports: [{ id: 'feed', x: mm(at[0] - window.x0), y: mm(at[1] - window.y0), between: [inner ? 'inner_ground' : 'bottom', 'top'], reference_impedance_ohm: 50 }],
    boundaries: { x_min: pml, x_max: pml, y_min: pml, y_max: pml, z_min: pml, z_max: pml },
    mesh: { cell: mm(cell), air_margin_cells: { xy: airCells, below: airCells, above: airCells }, conformal: true },
    analysis: { f_min_ghz: Number(fMin.toFixed(3)), f_max_ghz: Number(fMax.toFixed(3)), n_freq: 201, loss_reference_ghz: band.centerGHz, stop: { energy_decay_db: 40, max_steps: 30000 } },
    outputs: { zin_at_ghz: [band.centerGHz] },
  };

  // Vias go in on the mesh the solver builds for this project (a uniform mesh has no lines of their own).
  // Its lines don't depend on the copper, and working out how much of each cell the copper covers takes many seconds.
  const { mesh } = planGrid(parseProject({ ...project, geometry: Object.fromEntries(Object.keys(project.geometry).map((layer) => [layer, []])) }));
  const vias = viasOnTheirOwnNodes(copper.vias.filter((v) => v.x > window.x0 && v.x < window.x1 && v.y > window.y0 && v.y < window.y1), window, mesh)
    .map((v, k) => ({ id: `via-${k + 1}`, x: mm(v.x - window.x0), y: mm(v.y - window.y0), drill: mm(v.drill), between: ['bottom', 'top'] }));
  const withVias = vias.length ? { ...project, vias } : project;

  // A printed antenna's ground plane is part of it, so ground cut off at the window's edge moves the result.
  const groundCut = window.x0 > board.x0 || window.y0 > board.y0 || window.x1 < board.x1 || window.y1 < board.y1;
  const inWindow = `${groundCut ? `within ${marginMm} mm of it` : 'over the whole board'} (${(window.x1 - window.x0).toFixed(0)} × ${(window.y1 - window.y0).toFixed(0)} mm), on FR-4 ${h.toFixed(2)} mm thick, in ${cell.toFixed(2)} mm cells`;
  const innerDepthWords = inner ? `${inner.depthMm.toFixed(3)} mm under the front copper${inner.depthGuessed ? ' (a guess: the file gives no stackup)' : ''}` : '';
  const innerLeftOut = device.board.copperLayers - 2 - (inner ? 1 : 0);
  const groundWords = (under: string) => (inner ? `the ground on ${inner.layer}, ${innerDepthWords}, since no back copper lies under ${under}` : 'the back copper');
  const portPart = onPart ? walk!.port! : null;
  const partPadWhyNot = walk?.port?.pad.side === 'back' ? 'is on the back of the board' : NO_GROUND_AT_PART;
  const applied = !!portPart && !walk!.chainWhyNot;
  const matching: FeedMatching | null = walk ? {
    port: portPart ? { part: portPart.part.ref, pad: portPart.pad.name, net: portPart.net } : null,
    chain: portPart ? walk.chain : [], applied, whyNot: portPart ? walk.chainWhyNot : walk.portStaysBecause ?? (walk.port ? `${walk.port.part.ref}'s pad ${partPadWhyNot}` : 'no part is fitted in series on the feed'),
    notFitted: walk.notFitted.map((p) => p.ref), unread: walk.unread.map((p) => p.ref),
    chip: walk.chip ? { ref: walk.chip.part.ref, value: walk.chip.part.value } : null,
    reference: walk.chip?.reference ?? null,
  } : null;
  const fedAtPad = `Fed at ${pad.name ? `pad ${pad.name}` : 'the feed pad'}${pad.net ? ` (${pad.net})` : ''} with a 50 Ω port from ${groundWords('the feed line')}.`;
  const feedNotes = (): string[] => {
    if (!walk) return [fedAtPad];
    const w = walk;
    const notFitted = w.notFitted.length ? [`Not fitted, so left out: ${listWords(w.notFitted.map((p) => p.ref))}.`] : [];
    // Parts with no value the reason above doesn't already name.
    const unreadUnsaid = (said: string | null) => w.unread.map((p) => p.ref).filter((ref) => !(said ?? '').split(/[^A-Za-z0-9_]+/).includes(ref));
    if (!portPart) {
      const why = w.port ? `${w.port.part.ref}'s pad, the first part fitted in series on the feed, ${partPadWhyNot}` : w.portStaysBecause;
      return [
        fedAtPad,
        ...(why ? [`The port stays at the antenna's pad: ${why}.`] : []),
        ...(unreadUnsaid(why).length ? [`No value in the file for ${listWords(unreadUnsaid(why))}, so left out.`] : []),
        ...notFitted,
      ];
    }
    const { part, net } = portPart;
    const jumpers = w.bridged.map((p) => p.ref);
    const portPad = portPart.pad, offPadMm = Math.hypot(at[0] - portPad.xMm, at[1] - portPad.yMm);
    const offPad = !pointInPolygon(padOutline(portPad.xMm, portPad.yMm, portPad.wMm, portPad.hMm, portPad.angleRad, portPad.round), at);
    return [
      `Fed at ${part.ref}'s pad on ${net}, the antenna side of ${part.ref} (${part.value.trim()}), the first part fitted in series on the antenna's feed, with a 50 Ω port from ${groundWords('it')}: the copper from ${pad.name ? `pad ${pad.name}` : 'the feed pad'} to ${part.ref} is solved in series, as on the board. Live shows the antenna there, against 50 Ω.`,
      ...(offPad ? [`${part.ref}'s pad holds no mesh node the solver takes as a port (front copper and ground across a cell, clear of vias), so the port sits on the nearest one along the line, ${offPadMm.toFixed(1)} mm from the pad toward the antenna: the line from there to ${part.ref} hangs off the port.`] : []),
      ...(jumpers.length ? [`${listWords(jumpers)}, ${jumpers.length === 1 ? 'a closed solder jumper' : 'closed solder jumpers'} on the way, ${jumpers.length === 1 ? 'is' : 'are'} bridged with copper, as solder closes ${jumpers.length === 1 ? 'it' : 'them'}.`] : []),
      ...notFitted,
    ];
  };
  /** The parts on the feed Live's reading leaves out, named when the walk reached the chip. */
  const feedPartsLeftOut = (): string => {
    if (!portPart) return 'the parts between the radio chip and the antenna (a matching network tunes this result), ';
    const chipName = walk!.chip ? walk!.chip.part.ref : 'the radio chip';
    const named = applied ? listWords(walk!.chain.map((c) => `${c.part} ${c.value} ${c.place === 'series' ? 'in series' : 'to ground'}`)) : `not all read: ${walk!.chainWhyNot}`;
    return `the parts from ${portPart.part.ref} to ${chipName} (${named}), `;
  };
  const notes = [
    `In the solve: ${own.label}'s copper and the board's front and back copper${inner ? `, with the ground fill on ${inner.layer} between them,` : ''} ${inWindow}.`,
    ...feedNotes(),
    ...(inner && Math.abs(innerDepthMm - inner.depthMm) > 1e-4 ? [`${inner.layer} is put ${innerDepthMm.toFixed(2)} mm under the front copper, the nearest whole cell of the ${cell.toFixed(2)} mm mesh, so the feed line sits ${innerDepthMm < inner.depthMm ? 'closer to' : 'farther from'} its ground than on the board.`] : []),
    `Left out: ${feedPartsLeftOut()}${inner ? (innerLeftOut > 0 ? `the other inner copper layer${innerLeftOut === 1 ? '' : 's'}, ` : '') : 'inner copper layers, '}parts' bodies and the case.`,
  ];
  if (!band.named) notes.push('Band: the footprint names none, so the solve looks round 2.4 GHz.');
  // A feed line that runs closer to the copper beside it than a cell: the mesh can't see the gap, so it may read the
  // line's capacitance wrong, and the match moves with the mesh (one board's evidence so far: BOARD-SEARCH.md).
  const feedNets = new Set([pad.net, ...(onPart ? walk!.bridged.flatMap((p) => p.pads.map((q) => q.net)) : [])]);
  const feedPartPads = (own.feedParts ?? []).flatMap((p) => p.pads).filter((q) => q.side !== 'back' && feedNets.has(q.net)).map((q) => padOutline(q.xMm, q.yMm, q.wMm, q.hMm, q.angleRad, q.round));
  const narrowFeedMm = narrowFeedGapMm(pad, [...feedPartPads, ...(onPart?.bridges ?? [])], footprint, art, copper.front, at, writtenMm(cell));
  const roughBecause = [
    ...(device.board.copperLayers > 2 && !inner ? [`The board has ${device.board.copperLayers} copper layers and the solve only its outer two, so an inner ground plane is missing.`] : []),
    ...(inner?.depthGuessed ? [`${inner.layer}'s depth under the front copper isn't in the file, so it is a guess, and how high the feed line sits over its ground moves the match.`] : []),
    ...(narrowFeedMm !== null ? [`The feed line from the port to the antenna runs ${narrowFeedMm.toFixed(2)} mm from the copper beside it, closer than one ${cell.toFixed(2)} mm cell of Live's mesh, so Live may read its match high in frequency; a finer solve gives a closer number.`] : []),
    ...(groundCut ? [`The board goes on past ${marginMm} mm from the antenna, and that copper is left out; a printed antenna's ground is part of it, so the whole board can shift this result.`] : []),
  ];
  return { project: withVias, window, feed: { xMm: at[0], yMm: at[1], pad: pad.name }, centerGHz: band.centerGHz, bandGHz: intendedBandGHz(band.centerGHz), notes, roughBecause, cells, matching };
}
