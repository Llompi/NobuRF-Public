/**
 * A real board's ground pours near its antenna: where the front-layer copper
 * zones (kicad.ts BoardArt.pours) sit around the bench's patch, side by side,
 * so the radio estimate sees the board's own copper (physics/pour.ts).
 */
import type { BoardArt } from './kicad';
import type { Device, PourSides } from './device';

/** How far out from each patch edge the zones are looked for, and the step of the look, mm. */
const LOOK_MM = 20, STEP_MM = 0.05;
/** Sample lines across each edge (spread over its middle 80 %). */
const LINES = 9;

function inside(pts: Float32Array, x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/**
 * Per side of the patch: the gap to the nearest front copper (median over lines across the edge) and how far that
 * copper runs outwards, or null where fewer than half the lines meet copper within LOOK_MM. null when no side has any.
 */
export function poursAroundPatch(antenna: Device['antenna'], art: BoardArt): PourSides | null {
  const front = art.pours.filter((p) => !p.back).map((p) => p.pts);
  if (!front.length) return null;
  const a = antenna;
  const copperAt = (x: number, y: number) => front.some((pts) => inside(pts, x, y));
  // Each side: the edge's start, its direction along the edge and its outward normal.
  const sides: Record<keyof PourSides, { x: number; y: number; ux: number; uy: number; nx: number; ny: number; len: number }> = {
    left: { x: a.xMm, y: a.yMm, ux: 0, uy: 1, nx: -1, ny: 0, len: a.wMm },
    right: { x: a.xMm + a.lMm, y: a.yMm, ux: 0, uy: 1, nx: 1, ny: 0, len: a.wMm },
    bottom: { x: a.xMm, y: a.yMm, ux: 1, uy: 0, nx: 0, ny: -1, len: a.lMm },
    top: { x: a.xMm, y: a.yMm + a.wMm, ux: 1, uy: 0, nx: 0, ny: 1, len: a.lMm },
  };
  const out = {} as PourSides;
  let any = false;
  for (const [k, s] of Object.entries(sides) as Array<[keyof PourSides, (typeof sides)['left']]>) {
    const gaps: number[] = [], reaches: number[] = [];
    for (let m = 0; m < LINES; m++) {
      const t = s.len * (0.1 + (0.8 * m) / (LINES - 1));
      const x0 = s.x + s.ux * t, y0 = s.y + s.uy * t;
      let gap = -1, reach = 0;
      for (let d = STEP_MM / 2; d < LOOK_MM; d += STEP_MM) {
        const on = copperAt(x0 + s.nx * d, y0 + s.ny * d);
        if (gap < 0 && on) gap = d - STEP_MM / 2;
        else if (gap >= 0 && !on) break;
        if (gap >= 0) reach = d - gap;
      }
      if (gap >= 0) { gaps.push(gap); reaches.push(reach); }
    }
    out[k] = gaps.length * 2 >= LINES ? { gapMm: median(gaps), reachMm: median(reaches) } : null;
    any ||= out[k] !== null;
  }
  return any ? out : null;
}
