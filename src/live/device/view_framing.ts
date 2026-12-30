/**
 * Where the camera frames the device, kept apart from the scene so a layout check outside the browser can work out
 * where the device is drawn (tests/live_notes_layout.test.ts, tests/live_first_view.test.ts) from the same numbers the
 * scene uses.
 *
 * The device is drawn as large as its outline fits clear of the page's boxes (the top bar and heading, the tools, any
 * panel) at every pose the opening move passes through, its empty corners free to sit beside a box, and placed in the
 * middle of the space it has. It is worked out directly from the page's boxes and the camera, so the first frame is
 * already right and the opening turn never runs it behind text or buttons. Once the person takes the camera, it keeps
 * their distance and turn and is only re-centered in the largest clear rectangle when the page's boxes change.
 */
import { BENCH_FLOOR_BELOW_BOARD_MM, caseBottomBelowBoardMm, caseOutsideMm, ownCaseFanSpot, surroundingsOf, tallestPartMm, type Device } from './device';

/** The camera's vertical field of view, degrees. */
export const CAMERA_FOV_DEG = 32;
/** The point the camera looks at, mm above the board's middle. */
export const CAMERA_TARGET_Y_MM = 2;
/** A camera pose round the point it looks at: angles round and down from straight above, and the distance, mm. */
export interface Pose { az: number; polar: number; dist: number }
/** The resting view, where the opening move ends: a three-quarter view from the left front, round far enough that a fan
 *  on the case's left wall shows its face and blades, and high enough that the board's top and its parts read. */
export const REST_VIEW: Pose = { az: -0.75, polar: 0.84, dist: 250 };
/** Where the opening move starts: round toward the board's end, higher and further back, so the turn brings the fan's
 *  face round into view. */
const OPENING_START: Pose = { az: REST_VIEW.az + 0.85, polar: 0.62, dist: REST_VIEW.dist * 1.55 };
/** The opening move's pose at u (0 at the start, 1 at rest, already eased). */
export const openingPose = (u: number): Pose => ({
  az: OPENING_START.az + (REST_VIEW.az - OPENING_START.az) * u,
  polar: OPENING_START.polar + (REST_VIEW.polar - OPENING_START.polar) * u,
  dist: OPENING_START.dist + (REST_VIEW.dist - OPENING_START.dist) * u,
});
/** Poses along the opening move, for one framing that holds the device in its room the whole way. */
export const OPENING_POSES: Pose[] = [0, 0.25, 0.5, 0.75, 1].map(openingPose);

/** The 0.3.0 demo's case (102 x 68 mm), which the orbit limits and the shadow box were set for. */
const DEMO_CASE_DIAGONAL_MM = Math.hypot(102, 68);
/** How big this board's case is, as a share of the 0.3.0 demo case: for the orbit limits and the shadow box. */
export const caseSizeShare = (device: Device) => Math.min(4, Math.max(0.5, Math.hypot(device.board.lengthMm + 2 * device.caseMarginMm, device.board.widthMm + 2 * device.caseMarginMm) / DEMO_CASE_DIAGONAL_MM));

/** How deep the bench draws a fan's frame, mm (a 30 x 30 x 7 mm fan; every size is drawn this deep). */
export const FAN_FRAME_DEPTH_MM = 7;
/** A fan in open air stands on the bench this far off the board's edge it blows from, mm (to its frame's near face). */
export const OPEN_AIR_FAN_OFF_MM = 8.5;
/** How far a fan on a case wall reaches out past the wall's outside face, mm (its frame's near face stands a little off
 *  the wall). */
const FAN_PAST_WALL_MM = FAN_FRAME_DEPTH_MM + 1;

export type Point3 = [number, number, number];

/** Where a fan outside the starter box stands, scene mm: the middle of its frame's face toward the board (nearFace), its
 *  middle height (yc), the axis it faces along (normal), the way out to the room along it (outSign) and its drawn size. */
export interface OutsideFanPlace { nearFace: { x: number; z: number }; yc: number; normal: 'x' | 'z'; outSign: number; sizeMm: number }

/**
 * Where the fan stands outside the starter box (null where there is none): on your case's opening, its near face just
 * off the case's outside face there (ownCaseFanSpot, read from the slice), at the case's middle height, no taller than
 * the case; or, in open air, standing on the bench, its near face OPEN_AIR_FAN_OFF_MM off the board's edge it blows from.
 */
export function outsideFanPlace(d: Device): OutsideFanPlace | null {
  const fan = d.fan, surroundings = surroundingsOf(d);
  if (!fan) return null;
  const L = d.board.lengthMm, W = d.board.widthMm;
  const facing = (wall: 'xMin' | 'xMax' | 'yMin' | 'yMax', x: number, z: number, off: number) => ({
    nearFace: { x: x + (wall === 'xMin' ? -off : wall === 'xMax' ? off : 0), z: z + (wall === 'yMin' ? off : wall === 'yMax' ? -off : 0) },
    normal: wall === 'xMin' || wall === 'xMax' ? 'x' as const : 'z' as const,
    outSign: wall === 'xMin' || wall === 'yMax' ? -1 : 1,
  });
  if (surroundings === 'own_case' && d.enclosure) {
    // Board mm to scene mm: x = board x - L/2, z = -(board y - W/2); the board's y grows toward -z.
    const spot = ownCaseFanSpot(d), sizeMm = Math.min(fan.sizeMm, d.enclosure.heightMm - 1);
    return { ...facing(spot.wall, spot.xMm - L / 2, -(spot.yMm - W / 2), 0.5), yc: -caseBottomBelowBoardMm(d) + d.enclosure.heightMm / 2, sizeMm };
  }
  if (surroundings !== 'open_air') return null;
  const side = fan.fromSide!;
  const edge = { xMin: [-L / 2, 0], xMax: [L / 2, 0], yMin: [0, W / 2], yMax: [0, -W / 2] }[side];
  return { ...facing(side, edge[0], edge[1], OPEN_AIR_FAN_OFF_MM), yc: -BENCH_FLOOR_BELOW_BOARD_MM + fan.sizeMm / 2, sizeMm: fan.sizeMm };
}

/** The corners of an outside fan's frame, scene mm: its size across and FAN_FRAME_DEPTH_MM out from its near face. */
export function fanCornersMm(place: OutsideFanPlace): Point3[] {
  const half = place.sizeMm / 2, { x, z } = place.nearFace, out = place.outSign * FAN_FRAME_DEPTH_MM;
  const [xs, zs] = place.normal === 'x' ? [[x, x + out], [z - half, z + half]] : [[x - half, x + half], [z, z + out]];
  const corners: Point3[] = [];
  for (const cx of xs) for (const cy of [place.yc - half, place.yc + half]) for (const cz of zs) corners.push([cx, cy, cz]);
  return corners;
}
/** A box on the screen, px from the view's top left: left, top, right, bottom. */
export type ScreenBox = [number, number, number, number];

/** Whether a convex outline on the screen and a box share any of it: they don't when a line along a side of either parts them. */
export function outlineMeetsBox(outline: Array<[number, number]>, [x0, y0, x1, y1]: ScreenBox): boolean {
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const across: Array<[number, number]> = [[1, 0], [0, 1], ...outline.map(([x, y], i): [number, number] => { const [nx, ny] = outline[(i + 1) % outline.length]; return [ny - y, x - nx]; })];
  return across.every(([ax, ay]) => {
    const a = outline.map(([x, y]) => x * ax + y * ay), b = corners.map(([x, y]) => x * ax + y * ay);
    return Math.max(...a) >= Math.min(...b) && Math.max(...b) >= Math.min(...a);
  });
}

/**
 * The corners of what the view frames, scene mm (x along the board's length from its middle, y up from the board's
 * middle, z = -(board y - width / 2)): the case and a fan on it while the board sits in one (shown or hidden, so the
 * Case button doesn't move the view), else the board with its parts and a fan beside it.
 */
export function framedCornersMm(d: Device): Point3[] {
  const L = d.board.lengthMm, W = d.board.widthMm, surroundings = surroundingsOf(d);
  let x0: number, x1: number, y0: number, y1: number, z0: number, z1: number;
  if (surroundings === 'open_air') {
    const below = Math.max(0, ...d.parts.filter((p) => p.underside).map((p) => p.heightMm));
    [x0, x1, z0, z1] = [-L / 2, L / 2, -W / 2, W / 2];
    y0 = -d.board.thicknessMm / 2 - below; y1 = d.board.thicknessMm / 2 + tallestPartMm(d);
    const fan = d.fan;
    if (fan?.fromSide) {
      // The fan stands on the bench (its foot at the case floor's height), its frame across the side it blows from.
      const half = fan.sizeMm / 2, off = OPEN_AIR_FAN_OFF_MM + FAN_FRAME_DEPTH_MM;
      y0 = Math.min(y0, -BENCH_FLOOR_BELOW_BOARD_MM); y1 = Math.max(y1, -BENCH_FLOOR_BELOW_BOARD_MM + fan.sizeMm);
      if (fan.fromSide === 'xMin') x0 = -L / 2 - off;
      else if (fan.fromSide === 'xMax') x1 = L / 2 + off;
      else if (fan.fromSide === 'yMin') z1 = W / 2 + off;
      else z0 = -W / 2 - off;
      if (fan.fromSide === 'xMin' || fan.fromSide === 'xMax') { z0 = Math.min(z0, -half); z1 = Math.max(z1, half); }
      else { x0 = Math.min(x0, -half); x1 = Math.max(x1, half); }
    }
  } else {
    const c = caseOutsideMm(d);
    [x0, x1, z0, z1] = [-c.lengthMm / 2, c.lengthMm / 2, -c.widthMm / 2, c.widthMm / 2];
    y0 = -caseBottomBelowBoardMm(d); y1 = y0 + c.heightMm;
    if (d.fan && surroundings === 'own_case') {
      const wall = ownCaseFanSpot(d).wall;
      if (wall === 'xMin') x0 -= FAN_PAST_WALL_MM; else if (wall === 'xMax') x1 += FAN_PAST_WALL_MM;
      else if (wall === 'yMin') z1 += FAN_PAST_WALL_MM; else z0 -= FAN_PAST_WALL_MM;
    } else if (d.fan) { x0 -= FAN_PAST_WALL_MM; x1 += FAN_PAST_WALL_MM; }
  }
  const corners: Point3[] = [];
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) corners.push([x, y, z]);
  return corners;
}

/** The room kept between the device and the page's boxes and edges, px. */
export const FRAME_GAP_PX = 12;

/** A pose's camera axes, as three.js lookAt makes them with +y up: right, up and back toward the camera. */
function axes({ az, polar }: Pose) {
  const back: Point3 = [Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az)];
  const right: Point3 = [Math.cos(az), 0, -Math.sin(az)];
  const up: Point3 = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]];
  return { right, up, back };
}
const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Where points (scene mm, from the point the camera looks at) land, px from the view's middle with no view offset (y
 * down), across the poses with each pose's distance times scale; null when a point is behind the camera.
 */
function projected(points: Point3[], poses: Pose[], scale: number, viewH: number): Array<[number, number]> | null {
  const focal = viewH / 2 / Math.tan((CAMERA_FOV_DEG * Math.PI) / 360);
  const out: Array<[number, number]> = [];
  for (const pose of poses) {
    const { right, up, back } = axes(pose);
    for (const p of points) {
      const depth = pose.dist * scale - dot(p, back);
      if (depth < 1) return null;
      out.push([(dot(p, right) * focal) / depth, (-dot(p, up) * focal) / depth]);
    }
  }
  return out;
}

const boxAround = (pts: Array<[number, number]>): ScreenBox => {
  const box: ScreenBox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
  return box;
};

/** The bounding box of projected, or null when a point is behind the camera. */
function extent(points: Point3[], poses: Pose[], scale: number, viewH: number): ScreenBox | null {
  const pts = projected(points, poses, scale, viewH);
  return pts && boxAround(pts);
}

/** The convex outline round points, counterclockwise as drawn with y down (Andrew's monotone chain). */
export function convexOutline(pts: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Array<[number, number]>) => {
    const out: Array<[number, number]> = [];
    for (const p of list) { while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop(); out.push(p); }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** A convex outline (convexOutline's turn) made ready for strictlyInside: each edge's start and its direction, unit length. */
type ReadyOutline = Array<{ ax: number; ay: number; ux: number; uy: number }>;
function readyOutline(poly: Array<[number, number]>): ReadyOutline {
  return poly.flatMap((a, k) => {
    const b = poly[(k + 1) % poly.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return len > 0 ? [{ ax: a[0], ay: a[1], ux: (b[0] - a[0]) / len, uy: (b[1] - a[1]) / len }] : [];
  });
}

/** Whether point t lies strictly inside a convex outline, by more than 0.5 px. */
function strictlyInside(edges: ReadyOutline, t: [number, number]): boolean {
  for (const e of edges) if (e.ux * (t[1] - e.ay) - e.uy * (t[0] - e.ax) <= 0.5) return false;
  return true;
}

/** How far point t lies from a convex outline's edges, px. */
function distanceTo(poly: Array<[number, number]>, t: [number, number]): number {
  let best = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k], b = poly[(k + 1) % poly.length], dx = b[0] - a[0], dy = b[1] - a[1];
    const u = Math.max(0, Math.min(1, ((t[0] - a[0]) * dx + (t[1] - a[1]) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(t[0] - a[0] - u * dx, t[1] - a[1] - u * dy));
  }
  return best;
}

/**
 * The clear room for the device in a view w x h px: of the rectangles that touch no page box (each kept FRAME_GAP_PX
 * away), the one the device's drawn shape (its width over its height, contentAspect) fits largest in, the biggest of
 * those that tie. When the page's boxes leave no such rectangle at all, the whole view (wholeView): the device is drawn
 * under the boxes rather than nowhere.
 */
export function clearRoom(viewW: number, viewH: number, boxes: ScreenBox[], contentAspect: number): ScreenBox {
  const g = FRAME_GAP_PX;
  const lefts = [g, ...boxes.map((b) => b[2] + g)], rights = [viewW - g, ...boxes.map((b) => b[0] - g)];
  const tops = [g, ...boxes.map((b) => b[3] + g)], bottoms = [viewH - g, ...boxes.map((b) => b[1] - g)];
  const touches = (r: ScreenBox) => boxes.some((b) => b[0] - g < r[2] - 0.5 && b[2] + g > r[0] + 0.5 && b[1] - g < r[3] - 0.5 && b[3] + g > r[1] + 0.5);
  let best: ScreenBox | null = null, bestFit = -Infinity, bestArea = -Infinity;
  for (const l of lefts) for (const r of rights) for (const t of tops) for (const b of bottoms) {
    if (r - l < 1 || b - t < 1 || l < g || r > viewW - g || t < g || b > viewH - g) continue;
    const room: ScreenBox = [l, t, r, b];
    if (touches(room)) continue;
    // How large the device can be drawn in it: its width limits it in a tall room, its height in a wide one. Of rooms it
    // fits as large in, the biggest, so it sits in the open middle rather than a corner beside a button.
    const fit = Math.min(r - l, (b - t) * contentAspect), area = (r - l) * (b - t);
    if (fit > bestFit + 0.5 || (fit > bestFit - 0.5 && area > bestArea)) { best = room; bestFit = Math.max(fit, bestFit); bestArea = area; }
  }
  return best ?? wholeView(viewW, viewH);
}

/** The whole view less the gap at its edges: the room when the page's boxes leave no clear one. */
export const wholeView = (viewW: number, viewH: number): ScreenBox => [FRAME_GAP_PX, FRAME_GAP_PX, viewW - FRAME_GAP_PX, viewH - FRAME_GAP_PX];

/** How the camera frames the device: the share of each pose's distance it stands at, and its view offset, px. */
export interface Framing { scale: number; offsetX: number; offsetY: number }

/** The view offset that takes a drawn extent's middle (px from the view's middle, no offset) to the room's middle. */
function centeredIn(viewW: number, viewH: number, room: ScreenBox, e: ScreenBox): Pick<Framing, 'offsetX' | 'offsetY'> {
  // A view offset moves the picture up and left by that many px.
  return { offsetX: viewW / 2 + (e[0] + e[2]) / 2 - (room[0] + room[2]) / 2, offsetY: viewH / 2 + (e[1] + e[3]) / 2 - (room[1] + room[3]) / 2 };
}

const aspectOf = (e: ScreenBox) => (e[2] - e[0]) / Math.max(1, e[3] - e[1]);

/** The room kept between the device and the screen's edges, px: a little more on a larger screen, so the device never
 *  hugs an edge. */
export const edgeRoomPx = (viewW: number, viewH: number) => Math.max(FRAME_GAP_PX, 0.03 * Math.min(viewW, viewH));
/** On a wide screen the device is drawn this much smaller than the largest that fits, so it has room to sit in the middle
 *  of its space; a phone keeps every pixel for it. */
const WIDE_SIZE_SHARE_OF_LARGEST = 0.96;
/** A screen at least this wide, px, is a wide one (a desktop or a laptop). */
const WIDE_SCREEN_PX = 1000;
/** Places tried for the device across the screen, per side: the framing works out where it may sit on this grid. */
const PLACE_GRID = 48;

/**
 * The places the drawn device may be moved to (t, px: where its projected origin lands on the screen) for one scale:
 * its outline across every pose (convexOutline) stays inside the screen less edgeRoomPx, and off each page box grown by
 * FRAME_GAP_PX. The device's outline, not its bounding box, so its empty corners may tuck in beside a box (the case
 * below and beside the heading on a wide screen). Each place comes with its clearance: how far the device stands from
 * the nearest box or edge room, px. firstOnly: stop at the first place (whether there is one), its clearance not worked out.
 */
function placesFor(viewW: number, viewH: number, boxes: ScreenBox[], outline: Array<[number, number]>, firstOnly = false): Array<{ t: [number, number]; clearance: number }> {
  const room = edgeRoomPx(viewW, viewH), g = FRAME_GAP_PX, [x0, y0, x1, y1] = boxAround(outline);
  const tx: [number, number] = [room - x0, viewW - room - x1], ty: [number, number] = [room - y0, viewH - room - y1];
  if (tx[0] > tx[1] || ty[0] > ty[1]) return [];
  // Where the device's origin may not go for each box: the box, grown by the gap, swept by the device's outline turned
  // round (a Minkowski sum), so a place outside every one keeps the device off every box.
  const keepOut = boxes.map((b) => {
    const poly = convexOutline([[b[0] - g, b[1] - g], [b[2] + g, b[1] - g], [b[2] + g, b[3] + g], [b[0] - g, b[3] + g]].flatMap(([bx, by]) => outline.map(([hx, hy]): [number, number] => [bx - hx, by - hy])));
    return { poly, edges: readyOutline(poly), bounds: boxAround(poly) };
  });
  const inKeepOut = (t: [number, number]) => keepOut.some(({ edges, bounds }) => t[0] > bounds[0] && t[0] < bounds[2] && t[1] > bounds[1] && t[1] < bounds[3] && strictlyInside(edges, t));
  const places: Array<{ t: [number, number]; clearance: number }> = [];
  for (let i = 0; i <= PLACE_GRID; i++) for (let j = 0; j <= PLACE_GRID; j++) {
    const t: [number, number] = [tx[0] + ((tx[1] - tx[0]) * i) / PLACE_GRID, ty[0] + ((ty[1] - ty[0]) * j) / PLACE_GRID];
    if (inKeepOut(t)) continue;
    if (firstOnly) return [{ t, clearance: 0 }];
    const clearance = Math.min(t[0] - tx[0], tx[1] - t[0], t[1] - ty[0], ty[1] - t[1], ...keepOut.map((k) => distanceTo(k.poly, t)));
    places.push({ t, clearance });
  }
  return places;
}

/**
 * Of the places, the one in the middle of those that keep the device furthest from the boxes and edges (within a px):
 * where its space is tight one way and loose the other, it sits halfway along the loose way. Null with no place (the
 * page's boxes cover the screen); the device then sits in the middle of the whole view, under the boxes.
 */
function middlePlace(places: Array<{ t: [number, number]; clearance: number }>): [number, number] | null {
  if (!places.length) return null;
  const most = Math.max(...places.map((p) => p.clearance)), best = places.filter((p) => p.clearance >= most - 1);
  const mx = best.reduce((sum, p) => sum + p.t[0], 0) / best.length, my = best.reduce((sum, p) => sum + p.t[1], 0) / best.length;
  return best.reduce((near, p) => (Math.hypot(p.t[0] - mx, p.t[1] - my) < Math.hypot(near.t[0] - mx, near.t[1] - my) ? p : near)).t;
}

/**
 * The framing that draws points (scene mm, from the point the camera looks at) as large as they fit clear of the page
 * boxes in a w x h view, at every one of poses (the camera's own, before the person takes it), a little smaller on a
 * wide screen (WIDE_SIZE_SHARE_OF_LARGEST), at the place that keeps it furthest from the boxes and the screen's edges
 * (middlePlace). With no place at all, the device is drawn in the middle of the whole view.
 */
export function frameDevice(viewW: number, viewH: number, boxes: ScreenBox[], points: Point3[], poses: Pose[]): Framing {
  const outlineAt = (scale: number) => { const pts = projected(points, poses, scale, viewH); return pts && convexOutline(pts); };
  // The drawn size shrinks as the camera stands back: halve the range until it just fits somewhere. far always has every
  // point in front of the camera (it starts far enough back and only takes a scale that does).
  const reachMm = Math.max(...points.map((p) => Math.hypot(...p)));
  let near = 0.01, far = Math.max(100, (reachMm + 1) / Math.min(...poses.map((p) => p.dist)));
  for (let k = 0; k < 24; k++) {
    const mid = (near + far) / 2, outline = outlineAt(mid);
    if (outline && placesFor(viewW, viewH, boxes, outline, true).length) far = mid; else near = mid;
  }
  const scale = viewW >= WIDE_SCREEN_PX ? far / WIDE_SIZE_SHARE_OF_LARGEST : far, outline = outlineAt(scale)!;
  const t = middlePlace(placesFor(viewW, viewH, boxes, outline)) ?? [viewW / 2, viewH / 2];
  return { scale, offsetX: viewW / 2 - t[0], offsetY: viewH / 2 - t[1] };
}

/** The drawn device's outline on the screen, px, at one pose and framing: for checks of what the scene draws. */
export function projectedOutline(viewW: number, viewH: number, points: Point3[], pose: Pose, framing: Pick<Framing, 'scale' | 'offsetX' | 'offsetY'>): Array<[number, number]> {
  const pts = projected(points, [pose], framing.scale, viewH);
  if (!pts) throw new Error('A point is behind the camera');
  return convexOutline(pts.map(([x, y]): [number, number] => [viewW / 2 + x - framing.offsetX, viewH / 2 + y - framing.offsetY]));
}

/**
 * Once the person has taken the camera it keeps their distance: the offset alone that centers points in the clear room
 * at the camera's pose (its distance as it stands). Null when a point is behind the camera (the person zoomed in that
 * close): the view then stays where it is.
 */
export function centerInRoom(viewW: number, viewH: number, boxes: ScreenBox[], points: Point3[], pose: Pose): Omit<Framing, 'scale'> | null {
  const e = extent(points, [pose], 1, viewH);
  if (!e) return null;
  return centeredIn(viewW, viewH, clearRoom(viewW, viewH, boxes, aspectOf(e)), e);
}

/** On a touch screen, how far a pinch may take the camera, as shares of the distance the framing stands it at: from
 *  1 / 1.5 of it (the device drawn 1.5 times as large, so a pinch never runs it far behind the heading) to 1 / 0.6 of it
 *  (0.6 times as large). */
export const TOUCH_ZOOM = { closest: 1 / 1.5, farthest: 1 / 0.6 };
/** What a framing was worked out from: the view's size, the page's boxes and, while the camera is the scene's own, what
 *  is framed (scene; null once the person has the camera). */
export interface FramingInputs { viewW: number; viewH: number; boxes: ScreenBox[]; scene: string | null }
/** A page box has to move this far, px, from where it stood at the last framing for the device to be framed anew: a box
 *  easing in, or a px of jitter, frames nothing anew. */
export const FRAMING_MOVE_PX = 8;
/**
 * Whether the framing has to be worked out again: the view's size or what is framed changed, a page box came or went,
 * or one moved FRAMING_MOVE_PX or more from where it stood at the last framing (was; null: never framed). The scene
 * takes the inputs when the person takes the camera, so their first touch frames nothing anew.
 */
export function framingMoved(was: FramingInputs | null, now: FramingInputs): boolean {
  if (!was || was.viewW !== now.viewW || was.viewH !== now.viewH || was.scene !== now.scene || was.boxes.length !== now.boxes.length) return true;
  return was.boxes.some((box, i) => box.some((v, k) => Math.abs(v - now.boxes[i][k]) >= FRAMING_MOVE_PX));
}

/** The orbit limits on a touch screen for a framing that stands the camera framedDistMm from the point it looks at. */
export const touchOrbitLimits = (framedDistMm: number) => ({ minDistance: framedDistMm * TOUCH_ZOOM.closest, maxDistance: framedDistMm * TOUCH_ZOOM.farthest });

/**
 * The point the camera looks at, kept within the board's box (scene mm: along its length and width, from its underside
 * to its tallest part), so a two-finger drag on a touch screen can't take the board off the screen.
 */
export function lookPointOnBoard([x, y, z]: Point3, d: Device): Point3 {
  const L = d.board.lengthMm, W = d.board.widthMm, half = d.board.thicknessMm / 2;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  return [clamp(x, -L / 2, L / 2), clamp(y, -half, half + tallestPartMm(d)), clamp(z, -W / 2, W / 2)];
}

/** Where points land on the screen, px, at one pose and framing: for checks of what the scene draws. */
export function projectedBox(viewW: number, viewH: number, points: Point3[], pose: Pose, framing: Pick<Framing, 'scale' | 'offsetX' | 'offsetY'>): ScreenBox {
  const e = extent(points, [pose], framing.scale, viewH);
  if (!e) throw new Error('A point is behind the camera');
  return [viewW / 2 + e[0] - framing.offsetX, viewH / 2 + e[1] - framing.offsetY, viewW / 2 + e[2] - framing.offsetX, viewH / 2 + e[3] - framing.offsetY];
}
