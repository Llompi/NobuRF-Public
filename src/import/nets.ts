/**
 * Nets read from the copper itself. A project file has no net names (Gerbers
 * carry them only as optional attributes, and the importers drop them), so a
 * net here is a piece of connected metal. What is left of an "add" shape is
 * its polygon less the cuts painted after it (a pour less the clearances cut
 * around the traces drawn after them); two shapes join where those leftovers
 * overlap or touch, and a via joins the leftover copper its barrel touches on
 * every layer it passes through (on its two end layers only when it has an
 * antipad, which clears the layers in between).
 *
 * Series parts (a DC block, a resistor footprint) end a net: their pads are
 * separate copper, and a component in the project file is not followed, since
 * a shunt one would join a trace to ground.
 */
import { locateInPolygon, paint } from '../project/rasterise';
import type { ResolvedShape, Vec2 } from '../project/resolve';
import type { Project } from '../project/schema';
import { lengthReader } from './section';

type Box = [minX: number, minY: number, maxX: number, maxY: number];

export interface NetShape {
  layer: string;
  /** Index in doc.geometry[layer]. */
  index: number;
  polygon: Vec2[];
}

export interface CopperNets {
  /** Number of nets; nets are 0 .. count - 1. */
  count: number;
  /** The net of each shape by layer and index in doc.geometry[layer]; -1 for a cut. */
  shapeNet: Record<string, number[]>;
  /** Each entry of doc.vias: the nets it touches (a fence: any of its vias), in no order, and where its barrels are. */
  vias: Array<{ nets: number[]; points: Vec2[]; radiusMm: number }>;
  /** The add shapes of each net. */
  shapes: NetShape[][];
  /** The net of the copper at a point on a layer, or null where that layer has none. */
  netAt(layer: string, at: Vec2): number | null;
}

/** [minX, minY, maxX, maxY] of the points (a loop: a pour can have more points than a call takes arguments). */
export function boxOf(polygon: Vec2[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of polygon) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

const boxesOverlap = (a: Box, b: Box) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const inBox = ([x, y]: Vec2, b: Box) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];

/** Boxes in a coarse grid of buckets, so a query tests the shapes near it rather than all of a board's thousands. */
class BoxIndex {
  private readonly buckets = new Map<number, number[]>();
  private readonly origin: Vec2;
  private readonly cell: number;

  constructor(private readonly boxes: Box[]) {
    const all = boxes.length ? boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]) : [0, 0, 1, 1];
    this.origin = [all[0], all[1]];
    // About 64 buckets along the longer side.
    this.cell = Math.max(all[2] - all[0], all[3] - all[1], 1e-3) / 64;
    boxes.forEach((b, n) => this.cells(b, (key) => {
      const list = this.buckets.get(key);
      if (list) list.push(n);
      else this.buckets.set(key, [n]);
    }));
  }

  private cells(b: Box, visit: (key: number) => void): void {
    const i0 = Math.max(0, Math.floor((b[0] - this.origin[0]) / this.cell));
    const j0 = Math.max(0, Math.floor((b[1] - this.origin[1]) / this.cell));
    const i1 = Math.min(64, Math.floor((b[2] - this.origin[0]) / this.cell));
    const j1 = Math.min(64, Math.floor((b[3] - this.origin[1]) / this.cell));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) visit(i * 65 + j);
  }

  /** Indices whose box overlaps `b`, each once, in increasing order. */
  query(b: Box): number[] {
    const found = new Set<number>();
    this.cells(b, (key) => {
      for (const n of this.buckets.get(key) ?? []) if (boxesOverlap(this.boxes[n], b)) found.add(n);
    });
    return [...found].sort((x, y) => x - y);
  }
}

class UnionFind {
  private readonly parent: number[];
  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, n) => n);
  }
  find(n: number): number {
    while (this.parent[n] !== n) n = this.parent[n] = this.parent[this.parent[n]];
    return n;
  }
  join(a: number, b: number): void {
    this.parent[this.find(a)] = this.find(b);
  }
}

/** Where segments ab and cd meet (touching included), or null. */
function segmentsMeet(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const denominator = rx * sy - ry * sx;
  // Parallel edges that overlap also put a vertex of one on the other, which the vertex test finds.
  if (denominator === 0) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denominator;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + t * rx, a[1] + t * ry] : null;
}

/** A polygon's edges, by box; built once per polygon, and only for long ones (a pour has thousands of edges). */
const edgeIndexes = new WeakMap<Vec2[], BoxIndex>();

/** Indices n of the edges (polygon[n], polygon[n + 1]) whose box overlaps `box`. */
function edgesNear(polygon: Vec2[], box: Box): number[] {
  const edgeBox = (n: number): Box => {
    const v = polygon[n];
    const w = polygon[(n + 1) % polygon.length];
    return [Math.min(v[0], w[0]), Math.min(v[1], w[1]), Math.max(v[0], w[0]), Math.max(v[1], w[1])];
  };
  if (polygon.length <= 32) return polygon.flatMap((_, n) => (boxesOverlap(edgeBox(n), box) ? [n] : []));
  let index = edgeIndexes.get(polygon);
  if (!index) edgeIndexes.set(polygon, (index = new BoxIndex(polygon.map((_, n) => edgeBox(n)))));
  return index.query(box);
}

/** Points where an edge of `a` meets an edge of `b`, inside `box`. */
function* crossings(a: Vec2[], b: Vec2[], box: Box): Generator<Vec2> {
  const edgesB = edgesNear(b, box);
  for (const n of edgesNear(a, box)) {
    for (const m of edgesB) {
      const at = segmentsMeet(a[n], a[(n + 1) % a.length], b[m], b[(m + 1) % b.length]);
      if (at) yield at;
    }
  }
}

/** The overlap of two boxes, or null. */
const boxOverlap = (a: Box, b: Box): Box | null => (boxesOverlap(a, b) ? [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])] : null);

/**
 * Candidate points two polygons share: vertices of one inside or on the
 * other, points where their edges cross, and points where their edges cross
 * the rims of `cuts`. Where two polygons overlap or touch, one of these lies
 * on the rim of every piece of what they share that the cuts leave (the
 * caller checks each against the cuts).
 */
function* sharedPoints(a: Vec2[], b: Vec2[], both: Box, cuts: Vec2[][]): Generator<Vec2> {
  for (const [p, other] of [[a, b], [b, a]] as const) {
    for (const n of edgesNear(p, both)) {
      const v = p[n];
      if (inBox(v, both) && locateInPolygon(other, v[0], v[1]) !== 'outside') yield v;
    }
  }
  yield* crossings(a, b, both);
  for (const cut of cuts) {
    for (const [p, other] of [[a, b], [b, a]] as const) {
      for (const at of crossings(p, cut, both)) if (locateInPolygon(other, at[0], at[1]) !== 'outside') yield at;
    }
  }
}

function distanceToPolygon(polygon: Vec2[], [x, y]: Vec2): { distance: number; nearest: Vec2 } {
  let best = { distance: Infinity, nearest: polygon[0] };
  polygon.forEach((a, n) => {
    const b = polygon[(n + 1) % polygon.length];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const length2 = ux * ux + uy * uy;
    const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * ux + (y - a[1]) * uy) / length2));
    const nearest: Vec2 = [a[0] + t * ux, a[1] + t * uy];
    const distance = Math.hypot(x - nearest[0], y - nearest[1]);
    if (distance < best.distance) best = { distance, nearest };
  });
  return best;
}

/** The nets of the project's copper; see the file comment for what joins two pieces. */
export function findNets(doc: Project): CopperNets {
  const mm = lengthReader(doc);
  const copperLayers = doc.stackup.filter((l) => l.type === 'copper').map((l) => l.name);
  const layers = Object.keys(doc.geometry);
  const resolved: Record<string, ResolvedShape[]> = {};
  const boxes: Record<string, Box[]> = {};
  const index: Record<string, BoxIndex> = {};
  // Node numbers: one per shape, in layer order, cuts included (they stay alone).
  const first: Record<string, number> = {};
  let nodes = 0;
  for (const layer of layers) {
    resolved[layer] = doc.geometry[layer].map((s, n) => ({
      id: s.id,
      op: s.op,
      polygon: s.polygon.map((p, k): Vec2 => [mm(p[0], `$.geometry.${layer}[${n}].polygon[${k}][0]`), mm(p[1], `$.geometry.${layer}[${n}].polygon[${k}][1]`)]),
    }));
    boxes[layer] = resolved[layer].map((s) => boxOf(s.polygon));
    index[layer] = new BoxIndex(boxes[layer]);
    first[layer] = nodes;
    nodes += resolved[layer].length;
  }
  const sets = new UnionFind(nodes);
  /** The shapes whose box holds a point, in painting order. */
  const near = (layer: string, [x, y]: Vec2) => index[layer].query([x - 1e-9, y - 1e-9, x + 1e-9, y + 1e-9]);
  /** Whether shape n's copper is still at a point it covers: no cut painted after it has the point inside. */
  const survives = (layer: string, n: number, at: Vec2) => near(layer, at)
    .every((m) => m <= n || resolved[layer][m].op !== 'cut' || locateInPolygon(resolved[layer][m].polygon, at[0], at[1]) !== 'inside');

  for (const layer of layers) {
    const shapes = resolved[layer];
    shapes.forEach((a, n) => {
      if (a.op !== 'add') return;
      for (const m of index[layer].query(boxes[layer][n])) {
        if (m <= n || shapes[m].op !== 'add') continue;
        if (sets.find(first[layer] + n) === sets.find(first[layer] + m)) continue;
        const both = boxOverlap(boxes[layer][n], boxes[layer][m])!;
        // Only cuts painted after the earlier shape can take away what the two share.
        const cuts = index[layer].query(both).filter((c) => c > n && shapes[c].op === 'cut').map((c) => shapes[c].polygon);
        for (const at of sharedPoints(a.polygon, shapes[m].polygon, both, cuts)) {
          if (survives(layer, n, at)) {
            sets.join(first[layer] + n, first[layer] + m);
            break;
          }
        }
      }
    });
  }

  /** Add shapes on `layer` that a barrel of `radius` at `at` touches. */
  const touchedBy = (layer: string, at: Vec2, radius: number): number[] => index[layer]
    .query([at[0] - radius, at[1] - radius, at[0] + radius, at[1] + radius])
    .filter((n) => {
      const shape = resolved[layer][n];
      if (shape.op !== 'add') return false;
      if (locateInPolygon(shape.polygon, at[0], at[1]) !== 'outside') return survives(layer, n, at);
      const { distance, nearest } = distanceToPolygon(shape.polygon, at);
      return distance <= radius && survives(layer, n, nearest);
    });

  const viaNodes = (doc.vias ?? []).map((v, n) => {
    const path = `$.vias[${n}]`;
    const start: Vec2 = [mm(v.x, `${path}.x`), mm(v.y, `${path}.y`)];
    let points = [start];
    if (v.to) {
      const end: Vec2 = [mm(v.to[0], `${path}.to[0]`), mm(v.to[1], `${path}.to[1]`)];
      const pitch = mm(v.pitch!, `${path}.pitch`);
      const span = Math.hypot(end[0] - start[0], end[1] - start[1]);
      const count = Math.floor(span / pitch + 1e-9) + 1;
      points = Array.from({ length: count }, (_, m): Vec2 => [start[0] + ((end[0] - start[0]) * m * pitch) / span, start[1] + ((end[1] - start[1]) * m * pitch) / span]);
    }
    const radius = mm(v.drill, `${path}.drill`) / 2;
    const [lo, hi] = v.between.map((name) => copperLayers.indexOf(name)).sort((a, b) => a - b);
    const spanned = copperLayers.slice(lo, hi + 1).filter((name, k) => doc.geometry[name] && (v.antipad === undefined || k === 0 || k === hi - lo));
    const touched: number[] = [];
    for (const at of points) {
      const here = spanned.flatMap((layer) => touchedBy(layer, at, radius).map((m) => first[layer] + m));
      // One barrel joins everything it touches; a fence's vias are separate barrels.
      for (const node of here.slice(1)) sets.join(here[0], node);
      touched.push(...here);
    }
    return { touched, points, radiusMm: radius };
  });

  // Number the nets in order of first appearance.
  const numbers = new Map<number, number>();
  const netOf = (node: number) => {
    const root = sets.find(node);
    if (!numbers.has(root)) numbers.set(root, numbers.size);
    return numbers.get(root)!;
  };
  const shapeNet: Record<string, number[]> = {};
  const shapes: NetShape[][] = [];
  for (const layer of layers) {
    shapeNet[layer] = resolved[layer].map((s, n) => {
      if (s.op !== 'add') return -1;
      const net = netOf(first[layer] + n);
      (shapes[net] ??= []).push({ layer, index: n, polygon: s.polygon });
      return net;
    });
  }
  const vias = viaNodes.map(({ touched, points, radiusMm }) => ({ nets: [...new Set(touched.map(netOf))], points, radiusMm }));

  const netAt = (layer: string, at: Vec2): number | null => {
    if (!resolved[layer] || !paint(near(layer, at).map((n) => resolved[layer][n]), at[0], at[1])) return null;
    // The last add shape covering the point painted it.
    const covering = near(layer, at).filter((n) => resolved[layer][n].op === 'add' && locateInPolygon(resolved[layer][n].polygon, at[0], at[1]) !== 'outside');
    return covering.length ? shapeNet[layer][covering[covering.length - 1]] : null;
  };

  return { count: shapes.length, shapeNet, vias, shapes, netAt };
}
