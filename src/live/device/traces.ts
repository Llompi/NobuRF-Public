/**
 * The board's named power and RF traces, as data the physics reads. A trace
 * runs from one part (or the antenna's feed) to another through bend points
 * the person can drag. Its copper conducts heat along its path on top of the
 * board's average copper (the heat solve gets it as extra sheet conductance),
 * and the bend solve reports the strain along it (where a trace would crack).
 * Moving a part drags the trace ends with it.
 */
import type { Device } from './device';
import { K_COPPER } from '../physics/thermal';

export interface Trace {
  id: string;
  label: string;
  /** Part ids at each end; 'antenna' means the patch's feed point. */
  from: string;
  to: string;
  /** Bend points between the ends, mm from the board's lower-left corner. */
  bends: Array<[number, number]>;
  /** Width, mm. */
  wMm: number;
  /** Copper thickness, mm (0.035 = 1 oz). */
  cuMm: number;
}

/** The demo board's power and RF traces. */
export function demoTraces(): Trace[] {
  return [
    { id: 'bat-reg', label: 'Battery to regulator', from: 'bat', to: 'reg', bends: [[63, 31]], wMm: 1.2, cuMm: 0.035 },
    { id: 'usb-reg', label: 'USB power in', from: 'usb', to: 'reg', bends: [], wMm: 1.0, cuMm: 0.035 },
    { id: 'reg-mcu', label: '3.3 V to the radio chip', from: 'reg', to: 'mcu', bends: [[56, 36.5]], wMm: 0.8, cuMm: 0.035 },
    { id: 'feed', label: 'RF feed', from: 'mcu', to: 'antenna', bends: [[35, 26.5]], wMm: 0.6, cuMm: 0.035 },
  ];
}

/** Where a trace end sits: a part's center, or the antenna's feed point. */
export function endPoint(d: Device, id: string): [number, number] | null {
  if (id === 'antenna') {
    if (d.hasAntenna === false) return null;
    const a = d.antenna;
    return [a.xMm + a.feedXMm, a.yMm + a.wMm / 2 + a.feedYMm];
  }
  const p = d.parts.find((x) => x.id === id);
  return p ? [p.xMm + p.wMm / 2, p.yMm + p.dMm / 2] : null;
}

/** The trace's polyline, mm, or null when an end is missing (its part was removed). */
export function controlPath(d: Device, t: Trace): Array<[number, number]> | null {
  const a = endPoint(d, t.from), b = endPoint(d, t.to);
  if (!a || !b) return null;
  // The RF feed enters the patch from its edge, then runs in to the feed point (an inset feed).
  const path: Array<[number, number]> = t.to === 'antenna' ? [a, ...t.bends, [d.antenna.xMm + d.antenna.lMm, b[1]], b] : [a, ...t.bends, b];
  // A trace lands on the edge of a part's footprint (its pads), not under the part.
  path[0] = toEdge(d, t.from, path[0], path[1]);
  if (t.to !== 'antenna') path[path.length - 1] = toEdge(d, t.to, path[path.length - 1], path[path.length - 2]);
  return path;
}

/**
 * One leg between two control points, routed the way a board is drawn: a
 * straight run and a 45° run (no other angles). A leg already straight or
 * at 45° stays one segment. The 45° piece comes last by default, or first
 * with diagFirst, so the joint at a shared bend point can stay open.
 */
export function routeLeg(a: [number, number], b: [number, number], diagFirst = false): Array<[number, number]> {
  const dx = b[0] - a[0], dy = b[1] - a[1], ax = Math.abs(dx), ay = Math.abs(dy);
  const diag = Math.min(ax, ay);
  if (diag < 0.05 || Math.abs(ax - ay) < 0.05) return [a, b];
  const sx = Math.sign(dx), sy = Math.sign(dy);
  const knee: [number, number] = diagFirst
    ? ax > ay ? [a[0] + sx * diag, b[1]] : [b[0], a[1] + sy * diag]
    : ax > ay ? [b[0] - sx * diag, a[1]] : [a[0], b[1] - sy * diag];
  return [a, knee, b];
}

/** How far a path turns at a joint, degrees (0 straight on, 180 a full reversal). */
function turnDeg(p: [number, number], q: [number, number], r: [number, number]): number {
  const ux = q[0] - p[0], uy = q[1] - p[1], vx = r[0] - q[0], vy = r[1] - q[1];
  const m = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (m < 1e-9) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / m))) * 180) / Math.PI;
}

/**
 * Every leg of a control path, each with its 45° piece first or last so that
 * no joint turns sharper than 90° (an interior angle under 90° is a hairpin
 * that etches badly) where the control points allow it. Picked by dynamic
 * programming over the two choices per leg, least sharpness first, then least turning.
 */
export function routeLegs(c0: Array<[number, number]>): Array<Array<[number, number]>> {
  return routeLegsMapped(c0).legs;
}

/**
 * routeLegs, plus for each routed leg the index of the control leg it came
 * from. Where the control points themselves reverse at a bend (so no choice
 * of 45° pieces can open the joint), a short stub is added after the bend
 * that turns the copper through 90° first, then onward.
 */
export function routeLegsMapped(c0: Array<[number, number]>): { legs: Array<Array<[number, number]>>; origin: number[] } {
  const c = c0.slice();
  const origin = c.slice(0, -1).map((_, i) => i);
  for (let guard = 0; guard < 8; guard++) {
    const legs = routeOnce(c);
    let bad = -1;
    for (let i = 0; i + 1 < legs.length && bad < 0; i++) {
      const x = legs[i], y = legs[i + 1];
      if (turnDeg(x[x.length - 2], x[x.length - 1], y[1]) > 90.5) bad = i;
    }
    if (bad < 0 || guard === 7) return { legs, origin: origin.slice() };
    const x = legs[bad], q = c[bad + 1], nx = c[bad + 2];
    const ux = q[0] - x[x.length - 2][0], uy = q[1] - x[x.length - 2][1];
    const gx = nx[0] - q[0], gy = nx[1] - q[1], dist = Math.hypot(gx, gy);
    let best: [number, number] | null = null, bestAng = Infinity;
    for (let k = 0; k < 8; k++) {
      const wx = Math.cos((k * Math.PI) / 4), wy = Math.sin((k * Math.PI) / 4);
      if (turnDeg([0, 0], [ux, uy], [ux + wx, uy + wy]) > 90.5 || Math.abs(ux * wy - uy * wx) < 1e-9 && ux * wx + uy * wy < 0) continue;
      const ang = turnDeg([0, 0], [wx, wy], [gx, gy]);
      if (ang < bestAng) { bestAng = ang; best = [wx, wy]; }
    }
    const len = Math.min(4, 0.4 * dist);
    if (!best || len < 0.5) return { legs, origin: origin.slice() };
    c.splice(bad + 2, 0, [q[0] + best[0] * len, q[1] + best[1] * len]);
    origin.splice(bad + 1, 0, origin[bad + 1]);
  }
  return { legs: routeOnce(c), origin };
}

function routeOnce(c: Array<[number, number]>): Array<Array<[number, number]>> {
  const n = c.length - 1;
  if (n < 1) return [];
  const opts = (i: number) => [routeLeg(c[i], c[i + 1], false), routeLeg(c[i], c[i + 1], true)];
  const joint = (x: Array<[number, number]>, y: Array<[number, number]>) => {
    const t = turnDeg(x[x.length - 2], x[x.length - 1], y[1]);
    return (t > 90.5 ? 1e4 + t : 0) + t;
  };
  const all = Array.from({ length: n }, (_, i) => opts(i));
  // cost[i][k]: best total up to leg i ending with option k.
  const cost: number[][] = [[0, 0]], from: number[][] = [[0, 0]];
  for (let i = 1; i < n; i++) {
    cost.push([0, 0]); from.push([0, 0]);
    for (let k = 0; k < 2; k++) {
      let best = Infinity, arg = 0;
      for (let j = 0; j < 2; j++) {
        const v = cost[i - 1][j] + joint(all[i - 1][j], all[i][k]);
        if (v < best - 1e-9) { best = v; arg = j; }
      }
      cost[i][k] = best; from[i][k] = arg;
    }
  }
  let k = cost[n - 1][0] <= cost[n - 1][1] ? 0 : 1;
  const out: Array<Array<[number, number]>> = new Array(n);
  for (let i = n - 1; i >= 0; i--) { out[i] = all[i][k]; k = from[i][k]; }
  return out;
}

/** The copper as drawn and solved: the control points joined by straight and 45° runs. */
export function tracePath(d: Device, t: Trace): Array<[number, number]> | null {
  const c = controlPath(d, t);
  if (!c) return null;
  const out: Array<[number, number]> = [c[0]];
  for (const leg of routeLegs(c)) for (const q of leg.slice(1)) if (Math.hypot(q[0] - out[out.length - 1][0], q[1] - out[out.length - 1][1]) > 1e-6) out.push(q);
  return out;
}

/** From a part's center toward a point outside it, where the line leaves the footprint. */
function toEdge(d: Device, id: string, c: [number, number], toward: [number, number]): [number, number] {
  const p = d.parts.find((x) => x.id === id);
  if (!p) return c;
  const dx = toward[0] - c[0], dy = toward[1] - c[1];
  const sx = dx ? p.wMm / 2 / Math.abs(dx) : Infinity, sy = dy ? p.dMm / 2 / Math.abs(dy) : Infinity, u = Math.min(sx, sy, 1);
  return [c[0] + dx * u, c[1] + dy * u];
}

/** Walk a polyline in steps of at most stepMm, calling at(x, y) at each sample (ends included). */
function walk(path: Array<[number, number]>, stepMm: number, at: (x: number, y: number) => void): void {
  for (let i = 0; i + 1 < path.length; i++) {
    const [x0, y0] = path[i], [x1, y1] = path[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / stepMm));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) at(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
  }
}

/**
 * Extra sheet conductance per board cell from the traces, W/K: a trace of
 * width w and copper thickness t carries k·t·w/d between neighbouring cells of
 * size d along its path (the same k·t·(width/length) as the board's own sheet).
 * A cell two traces cross takes the larger.
 */
export function traceConductance(d: Device, nx: number, ny: number, dMm: number): Float32Array | undefined {
  if (!d.traces?.length) return undefined;
  const out = new Float32Array(nx * ny);
  for (const t of d.traces) {
    const path = tracePath(d, t);
    if (!path) continue;
    const g = K_COPPER * t.cuMm * 1e-3 * (Math.min(t.wMm, dMm) / dMm);
    // A trace wider than a cell covers more than one cell across.
    const across = Math.max(0, Math.floor(t.wMm / dMm / 2));
    walk(path, dMm / 2, (x, y) => {
      const i0 = Math.floor(x / dMm), j0 = Math.floor(y / dMm);
      for (let dj = -across; dj <= across; dj++) for (let di = -across; di <= across; di++) {
        const i = i0 + di, j = j0 + dj;
        if (i >= 0 && j >= 0 && i < nx && j < ny) out[j * nx + i] = Math.max(out[j * nx + i], g);
      }
    });
  }
  return out;
}

/** Peak strain along each trace, µε (from the bend solve's strain on the board grid). */
export function traceStrain(d: Device, strain: Float32Array, nx: number, ny: number, dMm: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of d.traces ?? []) {
    const path = tracePath(d, t);
    if (!path) continue;
    let peak = 0;
    walk(path, dMm / 2, (x, y) => {
      const i = Math.floor(x / dMm), j = Math.floor(y / dMm);
      if (i >= 0 && j >= 0 && i < nx && j < ny) peak = Math.max(peak, strain[j * nx + i]);
    });
    out[t.id] = peak;
  }
  return out;
}

/** The trace nearest a board point within tolMm, with the segment the point is on. */
export function nearestTrace(d: Device, x: number, y: number, tolMm: number): { id: string; seg: number; distMm: number } | null {
  let best: { id: string; seg: number; distMm: number } | null = null;
  for (const t of d.traces ?? []) {
    const path = controlPath(d, t);
    if (!path) continue;
    // seg counts control legs (so a grab lands between the right bends); distance is to the copper as drawn.
    const { legs, origin } = routeLegsMapped(path);
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      for (let k = 0; k + 1 < leg.length; k++) {
        const dist = segDist(x, y, leg[k], leg[k + 1]);
        if (dist <= tolMm + t.wMm / 2 && (!best || dist < best.distMm)) best = { id: t.id, seg: origin[i], distMm: dist };
      }
    }
  }
  return best;
}

function segDist(x: number, y: number, [x0, y0]: [number, number], [x1, y1]: [number, number]): number {
  const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy;
  const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / len2)) : 0;
  return Math.hypot(x - (x0 + u * dx), y - (y0 + u * dy));
}

/**
 * Grab a trace on segment seg (from nearestTrace): returns the bend index to
 * drag. Grabbing next to an existing bend takes that bend; anywhere else adds
 * one there. The trace is changed in place.
 */
export function grabBend(d: Device, id: string, seg: number, x: number, y: number): number {
  const t = d.traces?.find((q) => q.id === id);
  if (!t) return -1;
  // Path point i + 1 is bend i (point 0 is the start).
  for (let b = 0; b < t.bends.length; b++) if (Math.hypot(t.bends[b][0] - x, t.bends[b][1] - y) < 2.5) return b;
  const at = Math.min(seg, t.bends.length);
  t.bends.splice(at, 0, [x, y]);
  return at;
}

/** How long a trace is, mm. */
export function traceLengthMm(d: Device, t: Trace): number {
  const path = tracePath(d, t);
  if (!path) return 0;
  let len = 0;
  for (let i = 0; i + 1 < path.length; i++) len += Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]);
  return len;
}
