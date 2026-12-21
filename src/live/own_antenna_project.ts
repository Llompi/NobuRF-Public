/**
 * The NobuRF project file for an imported board's own antenna, so the real
 * solver can solve the person's antenna in their browser. It takes the board's
 * two outer copper layers (tracks, pads, pours and vias) in a window around
 * the antenna footprint, on an FR-4 core of the board's thickness, and feeds
 * the antenna with a 50 ohm port from the back copper up to the feed line, at
 * the first point next to the feed pad that has copper on both layers. The
 * window is the board itself when the board is small. Inner layers, parts'
 * bodies and the parts between the radio chip and the antenna are left out,
 * and the notes say so.
 */
import type { BoardArt } from './device/formats/board_design';
import { PAD_SIDE } from './device/formats/board_design';
import type { Device, OwnAntenna } from './device/device';
import { pointInPolygon, signedPolygonArea } from '../import/geometry';
import { clipPolygonToRect, type SectionRect } from '../import/section';
import { planGrid } from '../project/rasterise';
import { parseProject } from '../project/schema';

/** Why an imported board's antenna can't be solved, said to the person. */
export class OwnAntennaUnsolvable extends Error {}

type Point = [number, number];
/** An axis-aligned box in board mm. */
type Window = SectionRect;

const C_MM_GHZ = 299.792458;
/** The mesh cell at most; the core is cut into whole cells no bigger than this. */
const MAX_CELL_MM = 0.3;
/** Copper this far round the antenna footprint is solved with it: the ground under and beside a printed antenna is half the antenna. */
const WINDOW_MARGIN_MM = 16;
/** How far from the feed pad, along its feed line, the port may sit to find copper on the back under it. */
const FEED_SEARCH_MM = 6;
const ROUND_SIDES = 16;
/** A length as the project writes it: millimeters to four decimals, which is what the solver meshes. */
const writtenMm = (x: number) => Number(x.toFixed(4));
const mm = (x: number) => `${writtenMm(x)} mm`;

/** A net that is ground by its name, the way boards name it. */
export const isGroundNet = (net: string) => /^(GND|AGND|DGND|PGND|RFGND|GROUND|VSS|0)$|GND$|^GND/i.test(net.trim());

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

/** The board's outer copper as outlines per side, the back's pours (its ground planes), and the vias. */
export interface OuterCopper { front: Point[][]; back: Point[][]; backPours: Point[][]; vias: Array<{ x: number; y: number; drill: number; dia: number }> }

/** Whether a shape's box meets the window. */
function meets(shape: Point[], w: Window): boolean {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of shape) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return x1 >= w.x0 && x0 <= w.x1 && y1 >= w.y0 && y0 <= w.y1;
}

/** The outer copper that meets the window; nothing farther off is outlined, so a big board stays quick. */
export function outerCopper(art: BoardArt, within: Window): OuterCopper {
  if (!art.padSides) throw new OwnAntennaUnsolvable('This board file doesn\'t say which copper layers its pads are on, so the solve can\'t build the antenna\'s copper.');
  const out: OuterCopper = { front: [], back: [], backPours: [], vias: [] };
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

/**
 * Where the port goes: the first point, from the feed pad's center along the front tracks that leave it (within
 * FEED_SEARCH_MM along them), that has front copper on it, a back pour (the ground plane) under it, and no via within
 * PORT_CLEAR_OF_VIA_MM. Tracks wholly inside the antenna footprint are the antenna's own arms and are not walked.
 */
export function feedPoint(feed: OwnAntenna['pads'][number], footprint: Window, art: BoardArt, copper: OuterCopper): Point {
  // Only copper within the walk's reach can hold the port, so the point-in-polygon tests skip the rest of the window.
  const reach = FEED_SEARCH_MM + Math.max(feed.wMm, feed.hMm);
  const walkBox: Window = { x0: feed.xMm - reach, y0: feed.yMm - reach, x1: feed.xMm + reach, y1: feed.yMm + reach };
  const backPours = copper.backPours.filter((poly) => meets(poly, walkBox)), front = copper.front.filter((poly) => meets(poly, walkBox));
  const clearOfVias = ([x, y]: Point) => copper.vias.every((v) => Math.hypot(v.x - x, v.y - y) > PORT_CLEAR_OF_VIA_MM + v.dia / 2);
  const grounded = (q: Point) => onCopper(backPours, q) && onCopper(front, q) && clearOfVias(q);
  if (grounded([feed.xMm, feed.yMm])) return [feed.xMm, feed.yMm];
  const padPoly = padOutline(feed.xMm, feed.yMm, feed.wMm, feed.hMm, feed.angleRad, feed.round);
  const inFootprint = ([x, y]: Point) => x >= footprint.x0 && x <= footprint.x1 && y >= footprint.y0 && y <= footprint.y1;
  const segments: Array<{ ends: [Point, Point]; w: number }> = [];
  const t = art.traces;
  for (let i = 0; i < t.length; i += 6) {
    const ends: [Point, Point] = [[t[i], t[i + 1]], [t[i + 2], t[i + 3]]];
    if (!t[i + 5] && !(inFootprint(ends[0]) && inFootprint(ends[1]))) segments.push({ ends, w: t[i + 4] });
  }
  const used = new Set<number>();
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
          if (grounded(q)) return q;
        }
        if (walkedMm + len < FEED_SEARCH_MM) next.push({ at: to, walkedMm: walkedMm + Math.max(len, 1e-6) });
      }
    }
    frontier = next;
  }
  throw new OwnAntennaUnsolvable(`No ground plane on the back under the feed line within ${FEED_SEARCH_MM} mm of ${feed.name ? `pad ${feed.name}` : 'the feed pad'}, away from vias, so there is nowhere for the solve to feed the antenna against ground.`);
}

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
  /** Why the result is rough before it runs: what the window leaves out of the board. */
  roughBecause: string[];
  /** The solver's cell count, window, air and absorbing layers together, known before the solve starts. */
  cells: number;
}

export function ownAntennaProject(device: Device, art: BoardArt): OwnAntennaPlan {
  const own = device.ownAntenna;
  if (!own) throw new OwnAntennaUnsolvable('This board has no antenna footprint, so there is no antenna of its own to solve.');
  if (own.unsolvableBecause) throw new OwnAntennaUnsolvable(own.unsolvableBecause);
  const { lengthMm: L, widthMm: W, thicknessMm: h } = device.board;
  const window: Window = {
    x0: Math.max(0, own.x0Mm - WINDOW_MARGIN_MM), y0: Math.max(0, own.y0Mm - WINDOW_MARGIN_MM),
    x1: Math.min(L, own.x1Mm + WINDOW_MARGIN_MM), y1: Math.min(W, own.y1Mm + WINDOW_MARGIN_MM),
  };
  const copper = outerCopper(art, window);
  const pad = feedPad(own);
  const at = feedPoint(pad, { x0: own.x0Mm, y0: own.y0Mm, x1: own.x1Mm, y1: own.y1Mm }, art, copper);
  const clipped = (layer: Point[][]) => layer.flatMap((p) => clipPolygonToRect(p, window)).filter((p) => p.length >= 3 && Math.abs(signedPolygonArea(p)) > 1e-6);
  const front = clipped(copper.front), back = clipped(copper.back);
  if (!back.length) throw new OwnAntennaUnsolvable('The board has no copper on its back near the antenna, so there is no ground for the solve to feed it against.');
  // The project's frame puts the window's corner at 0, 0, so its numbers stay short.
  const shift = (p: Point[]) => p.map(([x, y]): [string, string] => [mm(x - window.x0), mm(y - window.y0)]);
  const shapes = (layer: Point[][], name: string) => layer.map((p, k) => ({ id: `${name}-${k + 1}`, op: 'add', polygon: shift(p) }));

  const band = antennaBand(own);
  const fMin = band.centerGHz * 0.6, fMax = band.centerGHz * 1.4;
  // A uniform mesh: a graded one puts a line on every copper edge, and a real board's thousands of pads and pour
  // corners take minutes to grade. The core is a whole number of cells of at most MAX_CELL_MM, so the board keeps its
  // thickness; a 0.5 mm meander is then under two cells wide. Air a tenth of a wavelength deep at the band's middle
  // round the board, inside the absorbing layers. Conformal copper, so a slanted or curved meander keeps its length:
  // as stairs on a 0.3 mm mesh it reads longer, and a test board's match landed 9 % low.
  const cell = h / Math.ceil(h / MAX_CELL_MM);
  const airCells = Math.ceil(C_MM_GHZ / band.centerGHz / 10 / cell);
  const pmlCells = 8;
  const pml = { type: 'pml', cells: pmlCells };
  const across = (mmWide: number) => Math.ceil(mmWide / cell) + 2 * (airCells + pmlCells);
  const cells = across(window.x1 - window.x0) * across(window.y1 - window.y0) * across(h);
  const outlineOfWindow = shift([[window.x0, window.y0], [window.x1, window.y0], [window.x1, window.y1], [window.x0, window.y1]]);
  const project = {
    noburf_project: 1,
    name: `noburf-live-${own.ref.toLowerCase()}`,
    variables: {},
    materials: {},
    stackup: [
      { type: 'copper', name: 'bottom', material: 'pec' },
      { type: 'dielectric', name: 'core', material: 'FR-4', thickness: mm(h) },
      { type: 'copper', name: 'top', material: 'pec' },
    ],
    board: { outline: outlineOfWindow },
    geometry: { bottom: shapes(back, 'bottom'), top: shapes(front, 'top') },
    ports: [{ id: 'feed', x: mm(at[0] - window.x0), y: mm(at[1] - window.y0), between: ['bottom', 'top'], reference_impedance_ohm: 50 }],
    boundaries: { x_min: pml, x_max: pml, y_min: pml, y_max: pml, z_min: pml, z_max: pml },
    mesh: { cell: mm(cell), air_margin_cells: { xy: airCells, below: airCells, above: airCells }, conformal: true },
    analysis: { f_min_ghz: Number(fMin.toFixed(3)), f_max_ghz: Number(fMax.toFixed(3)), n_freq: 201, loss_reference_ghz: band.centerGHz, stop: { energy_decay_db: 40, max_steps: 30000 } },
    outputs: { zin_at_ghz: [band.centerGHz] },
  };

  // Vias go in on the mesh the solver builds for this project (a uniform mesh has no lines of their own).
  const { mesh } = planGrid(parseProject(project));
  const vias = viasOnTheirOwnNodes(copper.vias.filter((v) => v.x > window.x0 && v.x < window.x1 && v.y > window.y0 && v.y < window.y1), window, mesh)
    .map((v, k) => ({ id: `via-${k + 1}`, x: mm(v.x - window.x0), y: mm(v.y - window.y0), drill: mm(v.drill), between: ['bottom', 'top'] }));
  const withVias = vias.length ? { ...project, vias } : project;

  const notes = [
    `In the solve: ${own.label}'s copper and the board's front and back copper within ${WINDOW_MARGIN_MM} mm of it (${(window.x1 - window.x0).toFixed(0)} × ${(window.y1 - window.y0).toFixed(0)} mm), on FR-4 ${h.toFixed(2)} mm thick, in ${cell.toFixed(2)} mm cells.`,
    `Fed at ${pad.name ? `pad ${pad.name}` : 'the feed pad'}${pad.net ? ` (${pad.net})` : ''} with a 50 Ω port from the back copper.`,
    'Left out: the parts between the radio chip and the antenna (a matching network tunes this result), inner copper layers, parts\' bodies and the case.',
  ];
  if (!band.named) notes.push('Band: the footprint names none, so the solve looks round 2.4 GHz.');
  // A printed antenna's ground plane is part of it, so ground cut off at the window's edge moves the result.
  const groundCut = window.x0 > 0 || window.y0 > 0 || window.x1 < L || window.y1 < W;
  const roughBecause = groundCut ? [`The board goes on past ${WINDOW_MARGIN_MM} mm from the antenna, and that copper is left out; a printed antenna's ground is part of it, so the whole board can shift this result.`] : [];
  return { project: withVias, window, feed: { xMm: at[0], yMm: at[1], pad: pad.name }, centerGHz: band.centerGHz, bandGHz: intendedBandGHz(band.centerGHz), notes, roughBecause, cells };
}
