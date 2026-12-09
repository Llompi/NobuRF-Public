/**
 * 2D constrained Delaunay triangulation (CDT) with Ruppert-style quality
 * refinement, for the finite-element meshers: the layered tetrahedral mesh
 * of a board (tet_mesh.ts) and port cross-sections.
 *
 * Pipeline:
 *   1. Pre-pass (prepareInput): points closer than the merge tolerance become
 *      one; segments are split where they cross, where a point lies on them
 *      (T-junctions, collinear overlaps), and duplicates are dropped. After it
 *      no two segments cross and no point lies inside a segment.
 *   2. Delaunay triangulation of the points by incremental insertion (Lawson
 *      flips) in Hilbert order inside a super-triangle, located by a
 *      stochastic visibility walk.
 *   3. Every segment, and every edge of the points' convex hull, inserted by
 *      Sloan's edge flipping (S. W. Sloan, "A fast algorithm for generating
 *      constrained Delaunay triangulations", Computers & Structures 47, 1993);
 *      then the super-triangle is removed. The result covers the convex hull.
 *   4. Refinement (J. Ruppert, "A Delaunay refinement algorithm for quality
 *      2-dimensional mesh generation", J. Algorithms 18, 1995, as described in
 *      J. R. Shewchuk, "Delaunay refinement algorithms for triangular mesh
 *      generation", Comput. Geom. 22, 2002): subsegments encroached (a vertex
 *      inside their diametral circle) are split first; then the worst
 *      triangle (too small an angle, or an edge longer than sizeAt) gets a
 *      vertex at its circumcenter, unless that circumcenter encroaches a
 *      subsegment or lies beyond one, in which case those subsegments are
 *      split instead. Subsegments with one input-vertex end are split on
 *      concentric shells (powers of two from that vertex), so segments meeting
 *      at a small angle are split at matching radii. Triangles whose small
 *      angle is an input angle are not refined for quality (two rules, after
 *      Triangle's testtriangle: the angle lies between two constrained edges;
 *      or the shortest edge joins two shell vertices on two segments sharing
 *      an endpoint, equally far from it). Size refinement always proceeds.
 *
 * Geometric predicates are exact (a floating-point filter with Shewchuk's
 * error bounds, then exact expansion arithmetic, after J. R. Shewchuk,
 * "Adaptive precision floating-point arithmetic and fast robust geometric
 * predicates", Discrete Comput. Geom. 18, 1997; written here from the
 * paper's algorithms, without its adaptive intermediate stages).
 */

/* ------------------------------------------------------------------------ */
/* Exact predicates                                                          */
/* ------------------------------------------------------------------------ */

/** Half an ulp of 1: the relative rounding error of one operation. */
const EPSILON = 2 ** -53;
/** 2^27 + 1, Dekker's splitter for doubles. */
const SPLITTER = 134217729;
/** Shewchuk's ccwerrboundA and iccerrboundA. */
const ORIENT_ERROR_BOUND = (3 + 16 * EPSILON) * EPSILON;
const INCIRCLE_ERROR_BOUND = (10 + 96 * EPSILON) * EPSILON;

type Expansion = number[];

/** a + b as a two-component expansion [low, high]. */
function twoSum(a: number, b: number): Expansion {
  const x = a + b;
  const bVirtual = x - a;
  const aVirtual = x - bVirtual;
  return [(a - aVirtual) + (b - bVirtual), x];
}

function twoProduct(a: number, b: number): Expansion {
  const x = a * b;
  let c = SPLITTER * a;
  const aHigh = c - (c - a);
  const aLow = a - aHigh;
  c = SPLITTER * b;
  const bHigh = c - (c - b);
  const bLow = b - bHigh;
  const err = aLow * bLow - (((x - aHigh * bHigh) - aLow * bHigh) - aHigh * bLow);
  return [err, x];
}

/** e + b, zero components dropped (Shewchuk's GROW-EXPANSION). */
function growExpansion(e: Expansion, b: number): Expansion {
  const h: Expansion = [];
  let q = b;
  for (const component of e) {
    const sum = q + component;
    const bVirtual = sum - q;
    const aVirtual = sum - bVirtual;
    const low = (q - aVirtual) + (component - bVirtual);
    if (low !== 0) h.push(low);
    q = sum;
  }
  if (q !== 0 || h.length === 0) h.push(q);
  return h;
}

function sumExpansions(e: Expansion, f: Expansion): Expansion {
  let h = e;
  for (const component of f) h = growExpansion(h, component);
  return h;
}

/** e * b (Shewchuk's SCALE-EXPANSION, with two-sums throughout). */
function scaleExpansion(e: Expansion, b: number): Expansion {
  let h: Expansion = [0];
  for (const component of e) h = sumExpansions(h, twoProduct(component, b));
  return h;
}

function multiplyExpansions(e: Expansion, f: Expansion): Expansion {
  let h: Expansion = [0];
  for (const component of f) h = sumExpansions(h, scaleExpansion(e, component));
  return h;
}

/** Sign of an expansion: that of its most significant nonzero component. */
function expansionSign(e: Expansion): number {
  for (let n = e.length - 1; n >= 0; n--) if (e[n] !== 0) return Math.sign(e[n]);
  return 0;
}

function orient2dExact(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  // (ax - cx)(by - cy) - (ay - cy)(bx - cx), expanded; the cx*cy terms cancel.
  let det = twoProduct(ax, by);
  det = sumExpansions(det, twoProduct(-ax, cy));
  det = sumExpansions(det, twoProduct(-cx, by));
  det = sumExpansions(det, twoProduct(-ay, bx));
  det = sumExpansions(det, twoProduct(ay, cx));
  det = sumExpansions(det, twoProduct(cy, bx));
  return expansionSign(det);
}

/**
 * Positive when a, b, c turn counterclockwise, negative clockwise, zero
 * exactly when collinear. The magnitude is meaningful only on the fast path.
 */
export function orient2d(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const left = (ax - cx) * (by - cy);
  const right = (ay - cy) * (bx - cx);
  const det = left - right;
  const bound = ORIENT_ERROR_BOUND * (Math.abs(left) + Math.abs(right));
  if (det > bound || -det > bound) return det;
  return orient2dExact(ax, ay, bx, by, cx, cy);
}

function incircleExact(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  const adx = twoSum(ax, -dx);
  const ady = twoSum(ay, -dy);
  const bdx = twoSum(bx, -dx);
  const bdy = twoSum(by, -dy);
  const cdx = twoSum(cx, -dx);
  const cdy = twoSum(cy, -dy);
  const lift = (u: Expansion, v: Expansion) => sumExpansions(multiplyExpansions(u, u), multiplyExpansions(v, v));
  const cross = (u1: Expansion, v1: Expansion, u2: Expansion, v2: Expansion) =>
    sumExpansions(multiplyExpansions(u1, v2), multiplyExpansions(u2, v1).map((c) => -c));
  const det = sumExpansions(
    sumExpansions(multiplyExpansions(lift(adx, ady), cross(bdx, bdy, cdx, cdy)), multiplyExpansions(lift(bdx, bdy), cross(cdx, cdy, adx, ady))),
    multiplyExpansions(lift(cdx, cdy), cross(adx, ady, bdx, bdy)),
  );
  return expansionSign(det);
}

/**
 * Positive when d lies strictly inside the circle through a, b, c
 * (counterclockwise), negative outside, zero exactly on it.
 */
export function incircle(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  const adx = ax - dx;
  const ady = ay - dy;
  const bdx = bx - dx;
  const bdy = by - dy;
  const cdx = cx - dx;
  const cdy = cy - dy;
  const bc = bdx * cdy - cdx * bdy;
  const ca = cdx * ady - adx * cdy;
  const ab = adx * bdy - bdx * ady;
  const aLift = adx * adx + ady * ady;
  const bLift = bdx * bdx + bdy * bdy;
  const cLift = cdx * cdx + cdy * cdy;
  const det = aLift * bc + bLift * ca + cLift * ab;
  const permanent = (Math.abs(bdx * cdy) + Math.abs(cdx * bdy)) * aLift + (Math.abs(cdx * ady) + Math.abs(adx * cdy)) * bLift +
    (Math.abs(adx * bdy) + Math.abs(bdx * ady)) * cLift;
  const bound = INCIRCLE_ERROR_BOUND * permanent;
  if (det > bound || -det > bound) return det;
  return incircleExact(ax, ay, bx, by, cx, cy, dx, dy);
}

/* ------------------------------------------------------------------------ */
/* Public interface                                                          */
/* ------------------------------------------------------------------------ */

export interface TriangulateInput {
  /** x, y pairs. */
  points: Float64Array;
  /** Index pairs into points: edges that must appear in the mesh (as chains of edges). */
  segments?: Int32Array;
  /** Longest edge wanted near (x, y), in the points' units. Must be positive and finite. Absent: no size limit. */
  sizeAt?: (x: number, y: number) => number;
  /**
   * Smallest angle refinement aims for, in degrees, except at small input
   * angles. Default DEFAULT_MIN_ANGLE_DEG; 0 turns quality refinement off.
   * At most MAX_MIN_ANGLE_DEG, beyond which Ruppert's method may not end.
   */
  minAngleDeg?: number;
  /** Most vertices refinement may add; past it refinement stops and steinerLimitReached is set. Default DEFAULT_MAX_STEINER_POINTS. */
  maxSteinerPoints?: number;
  /**
   * Per input segment, 1 for a soft segment: it constrains the mesh like any
   * segment, but a vertex encroaches it only when it sees the segment at an
   * angle above 180 - 2 minAngleDeg (the largest angle of a triangle that
   * meets the angle bound) rather than above 90 (its diametral circle). For
   * the edges of an existing quality mesh nested into a finer one: under the
   * diametral rule every edge facing an obtuse angle would be split, while
   * this region still keeps new vertices from crowding the segment. Default all 0.
   */
  softSegments?: Uint8Array;
  /** Points closer than this are merged. Default max(MERGE_TOLERANCE_RELATIVE * bounding-box diagonal, MERGE_TOLERANCE_ABSOLUTE). */
  mergeTolerance?: number;
}

export interface Triangulation2D {
  /** x, y pairs: the merged input points first (in input order of their first occurrence), then the added ones. */
  points: Float64Array;
  /** Three point indices per triangle, counterclockwise. */
  triangles: Int32Array;
  /** Two point indices per final subsegment of an input segment. */
  segmentEdges: Int32Array;
  /**
   * Input segment index of each subsegment. A subsegment that several input
   * segments overlap is tagged with the lowest of their indices.
   */
  segmentOfSubsegment: Int32Array;
  /** Output point index of each input point (merged duplicates share one). */
  inputPointToNode: Int32Array;
  /** true when refinement stopped at maxSteinerPoints: the mesh is valid and conforming but may miss the size and angle targets. */
  steinerLimitReached: boolean;
}

export const DEFAULT_MIN_ANGLE_DEG = 25;
/** Ruppert's method with diametral circles is observed to end up to about 33.8 degrees (Shewchuk 2002). */
export const MAX_MIN_ANGLE_DEG = 33.8;
/** Guard against an unbounded size field; about 1 GB of mesh. */
export const DEFAULT_MAX_STEINER_POINTS = 10_000_000;
export const MERGE_TOLERANCE_RELATIVE = 1e-9;
/** In the input's units; mm for NobuRF. */
export const MERGE_TOLERANCE_ABSOLUTE = 1e-7;
/**
 * Two shell vertices count as equally far from the apex of their segments
 * within this relative difference (Triangle's testtriangle uses 0.1%).
 */
const SHELL_DISTANCE_RELATIVE_TOLERANCE = 1e-3;

/* ------------------------------------------------------------------------ */
/* Pre-pass: merge points, split crossing and touching segments              */
/* ------------------------------------------------------------------------ */

export interface PreparedInput {
  x: Float64Array;
  y: Float64Array;
  /** Prepared point of each input point. */
  inputPointToPrepared: Int32Array;
  /** Pairs of prepared point indices; no two cross and no point lies inside one. */
  segments: Int32Array;
  /** Input segment index of each prepared segment (lowest among overlapping ones). */
  segmentInput: Int32Array;
}

/** Union-find root with path halving. */
function findRoot(parent: Int32Array, n: number): number {
  while (parent[n] !== n) {
    parent[n] = parent[parent[n]];
    n = parent[n];
  }
  return n;
}

/**
 * Merge points within `tolerance` (transitively). Each group takes the
 * position of its lowest-index point. Returns the merged index of every point.
 */
function mergeClosePoints(xs: number[], ys: number[], tolerance: number): { remap: Int32Array; x: number[]; y: number[] } {
  const count = xs.length;
  const parent = new Int32Array(count);
  for (let n = 0; n < count; n++) parent[n] = n;
  const cells = new Map<string, number[]>();
  const tolerance2 = tolerance * tolerance;
  for (let n = 0; n < count; n++) {
    const cx = Math.floor(xs[n] / tolerance);
    const cy = Math.floor(ys[n] / tolerance);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        const bucket = cells.get(`${i},${j}`);
        if (!bucket) continue;
        for (const m of bucket) {
          const dx = xs[n] - xs[m];
          const dy = ys[n] - ys[m];
          if (dx * dx + dy * dy > tolerance2) continue;
          const [rn, rm] = [findRoot(parent, n), findRoot(parent, m)];
          if (rn < rm) parent[rm] = rn;
          else if (rm < rn) parent[rn] = rm;
        }
      }
    }
    const key = `${cx},${cy}`;
    const bucket = cells.get(key);
    if (bucket) bucket.push(n);
    else cells.set(key, [n]);
  }
  const remap = new Int32Array(count).fill(-1);
  const x: number[] = [];
  const y: number[] = [];
  for (let n = 0; n < count; n++) {
    const root = findRoot(parent, n);
    if (remap[root] < 0) {
      remap[root] = x.length;
      x.push(xs[root]);
      y.push(ys[root]);
    }
    remap[n] = remap[root];
  }
  return { remap, x, y };
}

/** Most pre-pass rounds: each round's splits can expose new near-coincidences only at a shrinking scale. */
const MAX_PREPASS_ROUNDS = 16;

/**
 * Merge near-duplicate points and split segments where they cross or touch
 * (see the module comment). Throws if the splitting does not settle.
 */
export function prepareInput(points: Float64Array, segments: Int32Array, tolerance: number): PreparedInput {
  const pointCount = points.length / 2;
  let xs: number[] = [];
  let ys: number[] = [];
  for (let n = 0; n < pointCount; n++) {
    xs.push(points[2 * n]);
    ys.push(points[2 * n + 1]);
  }
  // Segments as [a, b, inputIndex]; a, b index the current point arrays.
  let segs: number[] = [];
  for (let s = 0; s < segments.length / 2; s++) segs.push(segments[2 * s], segments[2 * s + 1], s);
  let inputToCurrent = new Int32Array(pointCount);
  for (let n = 0; n < pointCount; n++) inputToCurrent[n] = n;

  for (let round = 0; ; round++) {
    if (round >= MAX_PREPASS_ROUNDS) {
      throw new Error(`cdt2d: splitting crossing segments did not settle after ${MAX_PREPASS_ROUNDS} rounds (merge tolerance ${tolerance}); the input has segments crossing at a scale near the tolerance`);
    }
    const merged = mergeClosePoints(xs, ys, tolerance);
    xs = merged.x;
    ys = merged.y;
    inputToCurrent = inputToCurrent.map((n) => merged.remap[n]);
    // Remap, drop zero-length and duplicate segments (keeping the lowest input index).
    const byPair = new Map<number, number>();
    const kept: number[] = [];
    const pointsNow = xs.length;
    for (let s = 0; s < segs.length; s += 3) {
      const a = merged.remap[segs[s]];
      const b = merged.remap[segs[s + 1]];
      if (a === b) continue;
      const key = Math.min(a, b) * pointsNow + Math.max(a, b);
      const at = byPair.get(key);
      if (at === undefined) {
        byPair.set(key, kept.length);
        kept.push(a, b, segs[s + 2]);
      } else if (segs[s + 2] < kept[at + 2]) {
        kept[at + 2] = segs[s + 2];
      }
    }
    segs = kept;
    const splits = findSplits(xs, ys, segs, tolerance);
    if (splits.size === 0) break;
    const next: number[] = [];
    for (let s = 0, k = 0; s < segs.length; s += 3, k++) {
      const extra = splits.get(k);
      const a = segs[s];
      const b = segs[s + 1];
      if (!extra) {
        next.push(a, b, segs[s + 2]);
        continue;
      }
      const ux = xs[b] - xs[a];
      const uy = ys[b] - ys[a];
      const along = (p: number) => (xs[p] - xs[a]) * ux + (ys[p] - ys[a]) * uy;
      const chain = [...new Set(extra)].filter((p) => p !== a && p !== b).sort((p, q) => along(p) - along(q));
      let previous = a;
      for (const p of [...chain, b]) {
        next.push(previous, p, segs[s + 2]);
        previous = p;
      }
    }
    segs = next;
  }

  const segmentCount = segs.length / 3;
  const outSegments = new Int32Array(2 * segmentCount);
  const segmentInput = new Int32Array(segmentCount);
  for (let s = 0; s < segmentCount; s++) {
    outSegments[2 * s] = segs[3 * s];
    outSegments[2 * s + 1] = segs[3 * s + 1];
    segmentInput[s] = segs[3 * s + 2];
  }
  return { x: Float64Array.from(xs), y: Float64Array.from(ys), inputPointToPrepared: inputToCurrent, segments: outSegments, segmentInput };
}

/**
 * For each segment (by index into segs / 3) the points to split it at: the
 * points within `tolerance` of its interior, and its crossings with other
 * segments (new points are appended to xs, ys). Found with a uniform grid.
 */
function findSplits(xs: number[], ys: number[], segs: number[], tolerance: number): Map<number, number[]> {
  const segmentCount = segs.length / 3;
  const used = new Uint8Array(xs.length);
  for (let s = 0; s < segs.length; s += 3) used[segs[s]] = used[segs[s + 1]] = 1;
  const isolated: number[] = [];
  for (let n = 0; n < xs.length; n++) if (!used[n]) isolated.push(n);
  const splits = new Map<number, number[]>();
  if (segmentCount === 0) return splits;
  const addSplit = (s: number, p: number) => {
    const list = splits.get(s);
    if (list) list.push(p);
    else splits.set(s, [p]);
  };

  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let n = 0; n < xs.length; n++) {
    minX = Math.min(minX, xs[n]);
    maxX = Math.max(maxX, xs[n]);
    minY = Math.min(minY, ys[n]);
    maxY = Math.max(maxY, ys[n]);
  }
  const itemCount = segmentCount + isolated.length;
  const gridSide = Math.max(1, Math.min(2048, Math.ceil(Math.sqrt(itemCount))));
  const cellW = Math.max((maxX - minX) / gridSide, tolerance);
  const cellH = Math.max((maxY - minY) / gridSide, tolerance);
  const nx = Math.max(1, Math.ceil((maxX - minX) / cellW));
  const ny = Math.max(1, Math.ceil((maxY - minY) / cellH));
  const column = (x: number) => Math.min(nx - 1, Math.max(0, Math.floor((x - minX) / cellW)));
  const row = (y: number) => Math.min(ny - 1, Math.max(0, Math.floor((y - minY) / cellH)));
  const cells: number[][] = Array.from({ length: nx * ny }, () => []);
  // Each segment goes in every cell its path (grown by the tolerance) passes through, row by row.
  for (let k = 0; k < segmentCount; k++) {
    const a = segs[3 * k];
    const b = segs[3 * k + 1];
    const [x0, y0, x1, y1] = [xs[a], ys[a], xs[b], ys[b]];
    const r0 = row(Math.min(y0, y1) - tolerance);
    const r1 = row(Math.max(y0, y1) + tolerance);
    for (let r = r0; r <= r1; r++) {
      const yLow = Math.max(Math.min(y0, y1), minY + r * cellH) - tolerance;
      const yHigh = Math.min(Math.max(y0, y1), minY + (r + 1) * cellH) + tolerance;
      let xLow: number;
      let xHigh: number;
      if (y1 === y0) {
        xLow = Math.min(x0, x1);
        xHigh = Math.max(x0, x1);
      } else {
        const xAt = (y: number) => x0 + ((Math.min(Math.max(y, Math.min(y0, y1)), Math.max(y0, y1)) - y0) * (x1 - x0)) / (y1 - y0);
        xLow = Math.min(xAt(yLow), xAt(yHigh));
        xHigh = Math.max(xAt(yLow), xAt(yHigh));
      }
      for (let c = column(xLow - tolerance); c <= column(xHigh + tolerance); c++) cells[r * nx + c].push(k);
    }
  }
  isolated.forEach((p, m) => cells[row(ys[p]) * nx + column(xs[p])].push(segmentCount + m));

  const tolerance2 = tolerance * tolerance;
  /** Point p within the tolerance of segment k's interior (not at an end). */
  const touches = (k: number, p: number) => {
    const a = segs[3 * k];
    const b = segs[3 * k + 1];
    if (p === a || p === b) return false;
    const ux = xs[b] - xs[a];
    const uy = ys[b] - ys[a];
    const t = ((xs[p] - xs[a]) * ux + (ys[p] - ys[a]) * uy) / (ux * ux + uy * uy);
    if (!(t > 0 && t < 1)) return false;
    const dx = xs[a] + t * ux - xs[p];
    const dy = ys[a] + t * uy - ys[p];
    return dx * dx + dy * dy <= tolerance2 || orient2d(xs[a], ys[a], xs[b], ys[b], xs[p], ys[p]) === 0;
  };
  const seen = new Set<number>();
  for (const cell of cells) {
    for (let i = 0; i < cell.length; i++) {
      for (let j = i + 1; j < cell.length; j++) {
        const [k, m] = cell[i] < cell[j] ? [cell[i], cell[j]] : [cell[j], cell[i]];
        if (k >= segmentCount) continue; // two isolated points: merging handled them
        const key = k * itemCount + m;
        if (seen.has(key)) continue;
        seen.add(key);
        if (m >= segmentCount) {
          const p = isolated[m - segmentCount];
          if (touches(k, p)) addSplit(k, p);
          continue;
        }
        const [a, b, c, d] = [segs[3 * k], segs[3 * k + 1], segs[3 * m], segs[3 * m + 1]];
        let touched = false;
        for (const p of [c, d]) if (touches(k, p)) { addSplit(k, p); touched = true; }
        for (const p of [a, b]) if (touches(m, p)) { addSplit(m, p); touched = true; }
        if (touched || a === c || a === d || b === c || b === d) continue;
        const oa = orient2d(xs[c], ys[c], xs[d], ys[d], xs[a], ys[a]);
        const ob = orient2d(xs[c], ys[c], xs[d], ys[d], xs[b], ys[b]);
        if (!((oa > 0 && ob < 0) || (oa < 0 && ob > 0))) continue;
        const oc = orient2d(xs[a], ys[a], xs[b], ys[b], xs[c], ys[c]);
        const od = orient2d(xs[a], ys[a], xs[b], ys[b], xs[d], ys[d]);
        if (!((oc > 0 && od < 0) || (oc < 0 && od > 0))) continue;
        // Proper crossing: the intersection, or an end within the tolerance of it.
        const ux = xs[b] - xs[a];
        const uy = ys[b] - ys[a];
        const vx = xs[d] - xs[c];
        const vy = ys[d] - ys[c];
        const t = ((xs[c] - xs[a]) * vy - (ys[c] - ys[a]) * vx) / (ux * vy - uy * vx);
        const px = xs[a] + t * ux;
        const py = ys[a] + t * uy;
        let p = -1;
        for (const q of [a, b, c, d]) if ((xs[q] - px) ** 2 + (ys[q] - py) ** 2 <= tolerance2) p = q;
        if (p < 0) {
          p = xs.length;
          xs.push(px);
          ys.push(py);
        }
        if (p !== a && p !== b) addSplit(k, p);
        if (p !== c && p !== d) addSplit(m, p);
      }
    }
  }
  return splits;
}

/* ------------------------------------------------------------------------ */
/* Triangulation data structure                                              */
/* ------------------------------------------------------------------------ */

const NO_CONSTRAINT = -1;
const VERTEX_INPUT = 0;
const VERTEX_ON_SEGMENT = 1;
const VERTEX_FREE = 2;
/** Vertices 0..2 are the super-triangle's. */
const SUPER_VERTICES = 3;

function grownInt32(a: Int32Array<ArrayBuffer>, size: number): Int32Array<ArrayBuffer> {
  if (size <= a.length) return a;
  const b = new Int32Array(Math.max(size, 2 * a.length));
  b.set(a);
  return b;
}

function grownFloat64(a: Float64Array<ArrayBuffer>, size: number): Float64Array<ArrayBuffer> {
  if (size <= a.length) return a;
  const b = new Float64Array(Math.max(size, 2 * a.length));
  b.set(a);
  return b;
}

function grownUint8(a: Uint8Array<ArrayBuffer>, size: number): Uint8Array<ArrayBuffer> {
  if (size <= a.length) return a;
  const b = new Uint8Array(Math.max(size, 2 * a.length));
  b.set(a);
  return b;
}

const next3 = (i: number) => (i === 2 ? 0 : i + 1);
const prev3 = (i: number) => (i === 0 ? 2 : i - 1);

/** Max-heap of triangles (by their three vertices) keyed by badness. */
class BadTriangleHeap {
  private keys = new Float64Array(1024);
  private vertices = new Int32Array(3 * 1024);
  size = 0;

  push(key: number, a: number, b: number, c: number): void {
    this.keys = grownFloat64(this.keys, this.size + 1);
    this.vertices = grownInt32(this.vertices, 3 * (this.size + 1));
    let n = this.size++;
    while (n > 0) {
      const parent = (n - 1) >> 1;
      if (this.keys[parent] >= key) break;
      this.move(parent, n);
      n = parent;
    }
    this.keys[n] = key;
    this.vertices[3 * n] = a;
    this.vertices[3 * n + 1] = b;
    this.vertices[3 * n + 2] = c;
  }

  /** Pops the worst; writes its vertices to out[0..2] and returns its key. */
  pop(out: Int32Array): number {
    const top = this.keys[0];
    out[0] = this.vertices[0];
    out[1] = this.vertices[1];
    out[2] = this.vertices[2];
    const last = --this.size;
    const key = this.keys[last];
    const [a, b, c] = [this.vertices[3 * last], this.vertices[3 * last + 1], this.vertices[3 * last + 2]];
    let n = 0;
    for (;;) {
      let child = 2 * n + 1;
      if (child >= last) break;
      if (child + 1 < last && this.keys[child + 1] > this.keys[child]) child++;
      if (this.keys[child] <= key) break;
      this.move(child, n);
      n = child;
    }
    this.keys[n] = key;
    this.vertices[3 * n] = a;
    this.vertices[3 * n + 1] = b;
    this.vertices[3 * n + 2] = c;
    return top;
  }

  private move(from: number, to: number): void {
    this.keys[to] = this.keys[from];
    this.vertices[3 * to] = this.vertices[3 * from];
    this.vertices[3 * to + 1] = this.vertices[3 * from + 1];
    this.vertices[3 * to + 2] = this.vertices[3 * from + 2];
  }
}

/**
 * Triangles in typed arrays: corner vertices tv[3t + i] counterclockwise;
 * tn[3t + i] the neighbor across the edge opposite corner i (-1 on the
 * boundary); tc[3t + i] that edge's constraint (a prepared segment index) or
 * NO_CONSTRAINT.
 */
class Mesh {
  x: Float64Array<ArrayBuffer>;
  y: Float64Array<ArrayBuffer>;
  vertexTriangle: Int32Array<ArrayBuffer>;
  vertexKind: Uint8Array<ArrayBuffer>;
  /** The prepared segment a VERTEX_ON_SEGMENT vertex lies on; -1 otherwise. */
  vertexSegment: Int32Array<ArrayBuffer>;
  vertexCount = 0;
  tv: Int32Array<ArrayBuffer>;
  tn: Int32Array<ArrayBuffer>;
  tc: Int32Array<ArrayBuffer>;
  triangleCount = 0;
  /** Ends of each prepared segment (vertex indices) and its input segment (-1 for a convex-hull edge). */
  segmentA: number[] = [];
  segmentB: number[] = [];
  segmentInput: number[] = [];
  /** 1 for a soft prepared segment (TriangulateInput.softSegments). */
  segmentSoft: number[] = [];
  private random = 0x9e3779b9;
  private readonly star: number[] = [];

  constructor(vertexCapacity: number) {
    this.x = new Float64Array(vertexCapacity);
    this.y = new Float64Array(vertexCapacity);
    this.vertexTriangle = new Int32Array(vertexCapacity).fill(-1);
    this.vertexKind = new Uint8Array(vertexCapacity);
    this.vertexSegment = new Int32Array(vertexCapacity).fill(-1);
    this.tv = new Int32Array(6 * vertexCapacity);
    this.tn = new Int32Array(6 * vertexCapacity);
    this.tc = new Int32Array(6 * vertexCapacity);
  }

  addVertex(x: number, y: number, kind: number, segment: number): number {
    const v = this.vertexCount++;
    if (v >= this.x.length) {
      const size = v + 1;
      this.x = grownFloat64(this.x, size);
      this.y = grownFloat64(this.y, size);
      const old = this.vertexTriangle.length;
      this.vertexTriangle = grownInt32(this.vertexTriangle, size);
      this.vertexTriangle.fill(-1, old);
      this.vertexKind = grownUint8(this.vertexKind, size);
      this.vertexSegment = grownInt32(this.vertexSegment, size);
    }
    this.x[v] = x;
    this.y[v] = y;
    this.vertexKind[v] = kind;
    this.vertexSegment[v] = segment;
    return v;
  }

  newTriangle(): number {
    const t = this.triangleCount++;
    if (3 * t + 3 > this.tv.length) {
      const size = 3 * t + 3;
      this.tv = grownInt32(this.tv, size);
      this.tn = grownInt32(this.tn, size);
      this.tc = grownInt32(this.tc, size);
    }
    return t;
  }

  setTriangle(t: number, a: number, b: number, c: number, na: number, nb: number, nc: number, ca: number, cb: number, cc: number): void {
    const T = 3 * t;
    this.tv[T] = a;
    this.tv[T + 1] = b;
    this.tv[T + 2] = c;
    this.tn[T] = na;
    this.tn[T + 1] = nb;
    this.tn[T + 2] = nc;
    this.tc[T] = ca;
    this.tc[T + 1] = cb;
    this.tc[T + 2] = cc;
    this.vertexTriangle[a] = t;
    this.vertexTriangle[b] = t;
    this.vertexTriangle[c] = t;
  }

  replaceNeighbor(t: number, from: number, to: number): void {
    if (t < 0) return;
    const T = 3 * t;
    if (this.tn[T] === from) this.tn[T] = to;
    else if (this.tn[T + 1] === from) this.tn[T + 1] = to;
    else if (this.tn[T + 2] === from) this.tn[T + 2] = to;
    else throw new Error('cdt2d: internal error, broken neighbor link');
  }

  sideOfNeighbor(t: number, neighbor: number): number {
    const T = 3 * t;
    if (this.tn[T] === neighbor) return 0;
    if (this.tn[T + 1] === neighbor) return 1;
    if (this.tn[T + 2] === neighbor) return 2;
    throw new Error('cdt2d: internal error, broken neighbor link');
  }

  cornerOf(t: number, v: number): number {
    const T = 3 * t;
    if (this.tv[T] === v) return 0;
    if (this.tv[T + 1] === v) return 1;
    if (this.tv[T + 2] === v) return 2;
    throw new Error('cdt2d: internal error, vertex not in its triangle');
  }

  orient(a: number, b: number, c: number): number {
    return orient2d(this.x[a], this.y[a], this.x[b], this.y[b], this.x[c], this.y[c]);
  }

  /** Flip the edge opposite corner `side` of t (see the module comment for the layout). */
  flip(t: number, side: number): void {
    const { tv, tn, tc } = this;
    const T = 3 * t;
    const s1 = next3(side);
    const s2 = prev3(side);
    const p = tv[T + side];
    const q = tv[T + s1];
    const r = tv[T + s2];
    const u = tn[T + side];
    const j = this.sideOfNeighbor(u, t);
    const U = 3 * u;
    const s = tv[U + j];
    const nRP = tn[T + s1];
    const cRP = tc[T + s1];
    const nPQ = tn[T + s2];
    const cPQ = tc[T + s2];
    const nQS = tn[U + next3(j)];
    const cQS = tc[U + next3(j)];
    const nSR = tn[U + prev3(j)];
    const cSR = tc[U + prev3(j)];
    this.setTriangle(t, p, q, s, nQS, u, nPQ, cQS, NO_CONSTRAINT, cPQ);
    this.setTriangle(u, p, s, r, nSR, nRP, t, cSR, cRP, NO_CONSTRAINT);
    this.replaceNeighbor(nQS, u, t);
    this.replaceNeighbor(nRP, t, u);
    this.vertexTriangle[q] = t;
  }

  /** Make the triangles around p (newly inserted, its star in `stack`) Delaunay by Lawson flips. */
  legalizeAround(p: number, stack: number[]): void {
    const { tv, tn, tc, x, y } = this;
    while (stack.length > 0) {
      const t = stack.pop()!;
      const i = this.cornerOf(t, p);
      const T = 3 * t;
      if (tc[T + i] !== NO_CONSTRAINT) continue;
      const u = tn[T + i];
      if (u < 0) continue;
      const s = tv[3 * u + this.sideOfNeighbor(u, t)];
      const q = tv[T + next3(i)];
      const r = tv[T + prev3(i)];
      if (incircle(x[p], y[p], x[q], y[q], x[r], y[r], x[s], y[s]) > 0) {
        this.flip(t, i);
        stack.push(t, u);
      }
    }
  }

  /** Insert vertex p strictly inside triangle t; returns its star. */
  insertInTriangle(t: number, p: number): number[] {
    const { tv, tn, tc } = this;
    const T = 3 * t;
    const [a, b, c] = [tv[T], tv[T + 1], tv[T + 2]];
    const [nBC, nCA, nAB] = [tn[T], tn[T + 1], tn[T + 2]];
    const [cBC, cCA, cAB] = [tc[T], tc[T + 1], tc[T + 2]];
    const t1 = this.newTriangle();
    const t2 = this.newTriangle();
    this.setTriangle(t, a, b, p, t1, t2, nAB, NO_CONSTRAINT, NO_CONSTRAINT, cAB);
    this.setTriangle(t1, b, c, p, t2, t, nBC, NO_CONSTRAINT, NO_CONSTRAINT, cBC);
    this.setTriangle(t2, c, a, p, t, t1, nCA, NO_CONSTRAINT, NO_CONSTRAINT, cCA);
    this.replaceNeighbor(nBC, t, t1);
    this.replaceNeighbor(nCA, t, t2);
    const stack = [t, t1, t2];
    this.legalizeAround(p, stack);
    return [t, t1, t2];
  }

  /** Insert vertex p on the edge opposite corner `side` of t; the halves keep the edge's constraint. */
  insertOnEdge(t: number, side: number, p: number): void {
    const { tv, tn, tc } = this;
    const T = 3 * t;
    const a = tv[T + side];
    const q = tv[T + next3(side)];
    const r = tv[T + prev3(side)];
    const tag = tc[T + side];
    const nRA = tn[T + next3(side)];
    const cRA = tc[T + next3(side)];
    const nAQ = tn[T + prev3(side)];
    const cAQ = tc[T + prev3(side)];
    const u = tn[T + side];
    const t1 = this.newTriangle();
    if (u < 0) {
      this.setTriangle(t, a, q, p, -1, t1, nAQ, tag, NO_CONSTRAINT, cAQ);
      this.setTriangle(t1, a, p, r, -1, nRA, t, tag, cRA, NO_CONSTRAINT);
      this.replaceNeighbor(nRA, t, t1);
      this.legalizeAround(p, [t, t1]);
      return;
    }
    const U = 3 * u;
    const j = this.sideOfNeighbor(u, t);
    const s = tv[U + j];
    const nQS = tn[U + next3(j)];
    const cQS = tc[U + next3(j)];
    const nSR = tn[U + prev3(j)];
    const cSR = tc[U + prev3(j)];
    const u1 = this.newTriangle();
    this.setTriangle(t, a, q, p, u1, t1, nAQ, tag, NO_CONSTRAINT, cAQ);
    this.setTriangle(t1, a, p, r, u, nRA, t, tag, cRA, NO_CONSTRAINT);
    this.setTriangle(u, s, r, p, t1, u1, nSR, tag, NO_CONSTRAINT, cSR);
    this.setTriangle(u1, s, p, q, t, nQS, u, tag, cQS, NO_CONSTRAINT);
    this.replaceNeighbor(nRA, t, t1);
    this.replaceNeighbor(nQS, u, u1);
    this.legalizeAround(p, [t, t1, u, u1]);
  }

  private nextRandom(): number {
    let r = this.random;
    r ^= r << 13;
    r ^= r >>> 17;
    r ^= r << 5;
    this.random = r >>> 0;
    return this.random;
  }

  /**
   * Locate (px, py) by a stochastic visibility walk from triangle `start`.
   * Returns the triangle, and in `located` the side whose edge holds the
   * point (or -1), and whether it coincides with a corner.
   */
  readonly located = { side: -1, corner: -1 };

  locate(px: number, py: number, start: number): number {
    const { tv, tn, x, y } = this;
    let t = start;
    const orients = [0, 0, 0];
    for (let steps = 0; ; steps++) {
      if (steps > 4 * this.triangleCount + 16) throw new Error('cdt2d: internal error, point location did not end');
      const k = this.nextRandom() % 3;
      const T = 3 * t;
      let moved = false;
      for (let m = 0; m < 3; m++) {
        const i = (k + m) % 3;
        const q = tv[T + next3(i)];
        const r = tv[T + prev3(i)];
        const o = orient2d(x[q], y[q], x[r], y[r], px, py);
        orients[i] = o;
        if (o < 0) {
          const n = tn[T + i];
          if (n < 0) throw new Error(`cdt2d: point (${px}, ${py}) is outside the triangulation`);
          t = n;
          moved = true;
          break;
        }
      }
      if (moved) continue;
      this.located.side = -1;
      this.located.corner = -1;
      const zeros = orients.filter((o) => o === 0).length;
      if (zeros >= 2) {
        for (let i = 0; i < 3; i++) if (orients[i] !== 0) this.located.corner = i;
      } else if (zeros === 1) {
        this.located.side = orients.indexOf(0);
      }
      return t;
    }
  }

  /** Triangles around vertex v (into the reusable `star`), handling the boundary. */
  starOf(v: number): number[] {
    const star = this.star;
    star.length = 0;
    const { tn } = this;
    const start = this.vertexTriangle[v];
    let t = start;
    // Counterclockwise until back at start or at the boundary.
    for (;;) {
      star.push(t);
      const i = this.cornerOf(t, v);
      const n = tn[3 * t + next3(i)];
      if (n === start) return star;
      if (n < 0) break;
      t = n;
      if (star.length > this.triangleCount) throw new Error('cdt2d: internal error, broken vertex star');
    }
    // Hit the boundary: walk clockwise from start too.
    t = start;
    for (;;) {
      const i = this.cornerOf(t, v);
      const n = tn[3 * t + prev3(i)];
      if (n < 0) return star;
      star.push(n);
      t = n;
    }
  }

  /** The triangle and side (3t + side) of edge {u, v}, or -1 if it is not an edge. */
  findEdge(u: number, v: number): number {
    const { tv } = this;
    for (const t of this.starOf(u)) {
      const i = this.cornerOf(t, u);
      if (tv[3 * t + next3(i)] === v) return 3 * t + prev3(i);
      if (tv[3 * t + prev3(i)] === v) return 3 * t + next3(i);
    }
    return -1;
  }

  /** The triangle (3t + side) with u -> v counterclockwise, side opposite the edge; -1 if none. */
  findDirectedEdge(u: number, v: number): number {
    const { tv } = this;
    for (const t of this.starOf(u)) {
      const i = this.cornerOf(t, u);
      if (tv[3 * t + next3(i)] === v) return 3 * t + prev3(i);
    }
    return -1;
  }

  /** Mark the edge at 3t + side with `tag` on both sides, unless it is already constrained. */
  markConstraint(edge: number, tag: number): void {
    const t = (edge / 3) | 0;
    if (this.tc[edge] !== NO_CONSTRAINT) return;
    this.tc[edge] = tag;
    const u = this.tn[edge];
    if (u >= 0) this.tc[3 * u + this.sideOfNeighbor(u, t)] = tag;
  }

  /** Insert constraint a-b (Sloan); splits it at vertices lying exactly on it. */
  insertSegment(a0: number, b0: number, tag: number): void {
    const { tv, tn, tc, x, y } = this;
    const pending: number[] = [a0, b0];
    while (pending.length > 0) {
      const b = pending.pop()!;
      const a = pending.pop()!;
      if (a === b) continue;
      const existing = this.findEdge(a, b);
      if (existing >= 0) {
        this.markConstraint(existing, tag);
        continue;
      }
      // The triangle around a that b's direction leaves through, or a vertex exactly on a-b.
      let startTriangle = -1;
      let collinear = -1;
      const dot = (v: number) => (x[v] - x[a]) * (x[b] - x[a]) + (y[v] - y[a]) * (y[b] - y[a]);
      for (const t of [...this.starOf(a)]) {
        const i = this.cornerOf(t, a);
        const q = tv[3 * t + next3(i)];
        const r = tv[3 * t + prev3(i)];
        const oq = this.orient(a, b, q);
        const or = this.orient(a, b, r);
        if (oq === 0 && dot(q) > 0) { collinear = q; break; }
        if (or === 0 && dot(r) > 0) { collinear = r; break; }
        if (oq < 0 && or > 0) { startTriangle = t; break; }
      }
      if (collinear >= 0) {
        pending.push(collinear, b, a, collinear);
        continue;
      }
      if (startTriangle < 0) throw new Error('cdt2d: internal error, no triangle around a segment end faces the segment');
      // Walk to b, collecting the crossed edges as (right, left) vertex pairs.
      const crossed: number[] = [];
      let t = startTriangle;
      let i = this.cornerOf(t, a);
      let right = tv[3 * t + next3(i)];
      let left = tv[3 * t + prev3(i)];
      let side = i;
      let blockedBy = -1;
      void i;
      for (;;) {
        if (tc[3 * t + side] !== NO_CONSTRAINT) {
          throw new Error(`cdt2d: segment (${x[a]}, ${y[a]})-(${x[b]}, ${y[b]}) crosses another segment after the intersection pre-pass; this is a bug`);
        }
        crossed.push(right, left);
        const n = tn[3 * t + side];
        if (n < 0) throw new Error('cdt2d: internal error, segment walk left the triangulation');
        t = n;
        const w = tv[3 * t + this.thirdCorner(t, right, left)];
        if (w === b) break;
        const ow = this.orient(a, b, w);
        if (ow === 0) { blockedBy = w; break; }
        // Triangle t is (left, right, w): the next crossed edge is right-w (w left of a-b) or w-left.
        if (ow > 0) {
          side = this.cornerOf(t, left);
          left = w;
        } else {
          side = this.cornerOf(t, right);
          right = w;
        }
      }
      if (blockedBy >= 0) {
        pending.push(blockedBy, b, a, blockedBy);
        continue;
      }
      this.resolveCrossings(a, b, crossed, tag);
    }
  }

  /** Corner index of t holding neither u nor v. */
  thirdCorner(t: number, u: number, v: number): number {
    const T = 3 * t;
    for (let i = 0; i < 3; i++) if (this.tv[T + i] !== u && this.tv[T + i] !== v) return i;
    throw new Error('cdt2d: internal error, degenerate triangle');
  }

  /** Flip away the crossed edges of segment a-b, mark it, and restore the Delaunay property (Sloan). */
  private resolveCrossings(a: number, b: number, crossed: number[], tag: number): void {
    const { tv, tn } = this;
    const queue = crossed.slice();
    let head = 0;
    const created: number[] = [];
    let guard = 0;
    const crossesAB = (p: number, s: number) => {
      const op = this.orient(a, b, p);
      const os = this.orient(a, b, s);
      return (op > 0 && os < 0) || (op < 0 && os > 0);
    };
    while (head < queue.length) {
      if (++guard > 64 * (crossed.length + 16) * (crossed.length + 16)) throw new Error('cdt2d: internal error, segment recovery did not end');
      const u = queue[head++];
      const v = queue[head++];
      const edge = this.findEdge(u, v);
      if (edge < 0) throw new Error('cdt2d: internal error, crossed edge vanished');
      const t = (edge / 3) | 0;
      const side = edge % 3;
      const p = tv[edge];
      const n = tn[edge];
      const s = tv[3 * n + this.sideOfNeighbor(n, t)];
      const ou = this.orient(p, s, u);
      const ov = this.orient(p, s, v);
      const convex = (ou > 0 && ov < 0) || (ou < 0 && ov > 0);
      if (!convex) {
        queue.push(u, v);
        continue;
      }
      this.flip(t, side);
      if ((p === a && s === b) || (p === b && s === a)) continue;
      if (crossesAB(p, s)) queue.push(p, s);
      else created.push(p, s);
    }
    const ab = this.findEdge(a, b);
    if (ab < 0) throw new Error('cdt2d: internal error, segment missing after recovery');
    this.markConstraint(ab, tag);
    // Restore the Delaunay property on the new edges.
    for (let changed = true, rounds = 0; changed; rounds++) {
      if (rounds > created.length + 16) throw new Error('cdt2d: internal error, Delaunay restoration did not end');
      changed = false;
      for (let k = 0; k < created.length; k += 2) {
        const edge = this.findEdge(created[k], created[k + 1]);
        if (edge < 0 || this.tc[edge] !== NO_CONSTRAINT) continue;
        const t = (edge / 3) | 0;
        const n = tn[edge];
        if (n < 0) continue;
        const T = 3 * t;
        const side = edge % 3;
        const p = tv[T + side];
        const q = tv[T + next3(side)];
        const r = tv[T + prev3(side)];
        const s = tv[3 * n + this.sideOfNeighbor(n, t)];
        if (incircle(this.x[p], this.y[p], this.x[q], this.y[q], this.x[r], this.y[r], this.x[s], this.y[s]) > 0) {
          this.flip(t, side);
          created[k] = p;
          created[k + 1] = s;
          changed = true;
        }
      }
    }
  }
}

/* ------------------------------------------------------------------------ */
/* Construction                                                              */
/* ------------------------------------------------------------------------ */

/** Hilbert-curve index of (x, y) in [0, 1)^2 on a 2^16 grid. */
function hilbertIndex(x: number, y: number): number {
  const side = 1 << 16;
  let xi = Math.min(side - 1, Math.max(0, Math.floor(x * side)));
  let yi = Math.min(side - 1, Math.max(0, Math.floor(y * side)));
  let d = 0;
  for (let s = side >> 1; s > 0; s >>= 1) {
    const rx = (xi & s) > 0 ? 1 : 0;
    const ry = (yi & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        xi = side - 1 - xi;
        yi = side - 1 - yi;
      }
      const swap = xi;
      xi = yi;
      yi = swap;
    }
  }
  return d;
}

/** Convex hull (counterclockwise, no collinear points) of vertices from..to-1 of the mesh. */
function convexHull(mesh: Mesh, from: number, to: number): number[] {
  const order: number[] = [];
  for (let v = from; v < to; v++) order.push(v);
  order.sort((p, q) => mesh.x[p] - mesh.x[q] || mesh.y[p] - mesh.y[q]);
  const lower: number[] = [];
  for (const v of order) {
    while (lower.length >= 2 && mesh.orient(lower[lower.length - 2], lower[lower.length - 1], v) <= 0) lower.pop();
    lower.push(v);
  }
  const upper: number[] = [];
  for (let k = order.length - 1; k >= 0; k--) {
    const v = order[k];
    while (upper.length >= 2 && mesh.orient(upper[upper.length - 2], upper[upper.length - 1], v) <= 0) upper.pop();
    upper.push(v);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Drop the triangles that touch the super-triangle and renumber the rest. */
function removeSuperTriangle(mesh: Mesh): void {
  const count = mesh.triangleCount;
  const newIndex = new Int32Array(count).fill(-1);
  let kept = 0;
  for (let t = 0; t < count; t++) {
    const T = 3 * t;
    if (mesh.tv[T] >= SUPER_VERTICES && mesh.tv[T + 1] >= SUPER_VERTICES && mesh.tv[T + 2] >= SUPER_VERTICES) newIndex[t] = kept++;
  }
  for (let t = 0; t < count; t++) {
    const to = newIndex[t];
    if (to < 0) continue;
    for (let i = 0; i < 3; i++) {
      const n = mesh.tn[3 * t + i];
      mesh.tv[3 * to + i] = mesh.tv[3 * t + i];
      mesh.tn[3 * to + i] = n < 0 ? -1 : newIndex[n];
      mesh.tc[3 * to + i] = mesh.tc[3 * t + i];
      if (mesh.tn[3 * to + i] < 0 && mesh.tc[3 * to + i] === NO_CONSTRAINT) {
        throw new Error('cdt2d: internal error, a boundary edge is not on the convex hull');
      }
    }
  }
  mesh.triangleCount = kept;
  mesh.vertexTriangle.fill(-1);
  for (let t = 0; t < kept; t++) for (let i = 0; i < 3; i++) mesh.vertexTriangle[mesh.tv[3 * t + i]] = t;
}

/* ------------------------------------------------------------------------ */
/* Refinement                                                                */
/* ------------------------------------------------------------------------ */

class Refiner {
  private readonly heap = new BadTriangleHeap();
  /** Subsegments to split, as vertex pairs; `forced` ones are split even if no vertex encroaches them now. */
  private readonly segmentQueue: number[] = [];
  private readonly sinMinAngle2: number;
  /** Cosine of the angle above which a vertex encroaches a soft segment: 180 - 2 minAngleDeg. */
  private readonly softCosine: number;
  private steinerPoints = 0;
  limitReached = false;
  private stamp = 0;

  constructor(
    private readonly mesh: Mesh,
    private readonly sizeAt: ((x: number, y: number) => number) | null,
    minAngleDeg: number,
    private readonly maxSteinerPoints: number,
  ) {
    const s = Math.sin((minAngleDeg * Math.PI) / 180);
    this.sinMinAngle2 = s * s;
    this.softCosine = Math.cos(Math.PI - (2 * minAngleDeg * Math.PI) / 180);
  }

  run(): void {
    const mesh = this.mesh;
    for (let t = 0; t < mesh.triangleCount; t++) {
      for (let i = 0; i < 3; i++) {
        const e = 3 * t + i;
        if (mesh.tc[e] === NO_CONSTRAINT) continue;
        const n = mesh.tn[e];
        if (n >= 0 && n < t) continue;
        if (this.encroached(e)) this.enqueueSegment(e);
      }
      this.considerTriangle(t);
    }
    const popped = new Int32Array(3);
    for (;;) {
      while (this.segmentQueue.length > 0) {
        if (this.limitReached) return;
        const v = this.segmentQueue.pop()!;
        const u = this.segmentQueue.pop()!;
        const e = mesh.findEdge(u, v);
        if (e < 0 || mesh.tc[e] === NO_CONSTRAINT) continue;
        this.splitSubsegment(e);
      }
      if (this.heap.size === 0 || this.limitReached) return;
      this.heap.pop(popped);
      const e = mesh.findDirectedEdge(popped[0], popped[1]);
      if (e < 0 || mesh.tv[e] !== popped[2]) continue;
      this.splitTriangle((e / 3) | 0, popped);
    }
  }

  private enqueueSegment(edge: number): void {
    const t = (edge / 3) | 0;
    const side = edge % 3;
    this.segmentQueue.push(this.mesh.tv[3 * t + next3(side)], this.mesh.tv[3 * t + prev3(side)]);
  }

  /** A vertex across the constrained edge (either side) inside its diametral circle. */
  /** (px, py) encroaches the constrained edge q-r (diametral circle, or the narrower soft-segment region). */
  private encroaches(px: number, py: number, q: number, r: number, soft: boolean): boolean {
    const { x, y } = this.mesh;
    const dot = (x[q] - px) * (x[r] - px) + (y[q] - py) * (y[r] - py);
    if (!soft) return dot < 0;
    if (!(this.softCosine < 0)) return false;
    const lengths = Math.hypot(x[q] - px, y[q] - py) * Math.hypot(x[r] - px, y[r] - py);
    return dot < this.softCosine * lengths;
  }

  private encroached(edge: number): boolean {
    const { tv, tn, x, y } = this.mesh;
    const soft = this.mesh.segmentSoft[this.mesh.tc[edge]] === 1;
    const t = (edge / 3) | 0;
    const side = edge % 3;
    const q = tv[3 * t + next3(side)];
    const r = tv[3 * t + prev3(side)];
    const test = (p: number) => this.encroaches(x[p], y[p], q, r, soft);
    if (test(tv[edge])) return true;
    const n = tn[edge];
    return n >= 0 && test(tv[3 * n + this.mesh.sideOfNeighbor(n, t)]);
  }

  private considerTriangle(t: number): void {
    const { tv, tc, x, y, vertexKind, vertexSegment, segmentA, segmentB } = this.mesh;
    const T = 3 * t;
    const a = tv[T];
    const b = tv[T + 1];
    const c = tv[T + 2];
    // Squared lengths of the edges opposite corners 0, 1, 2.
    const l0 = (x[b] - x[c]) ** 2 + (y[b] - y[c]) ** 2;
    const l1 = (x[c] - x[a]) ** 2 + (y[c] - y[a]) ** 2;
    const l2 = (x[a] - x[b]) ** 2 + (y[a] - y[b]) ** 2;
    const twiceArea = (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
    if (!(twiceArea > 0)) return;
    const longest2 = Math.max(l0, l1, l2);
    const shortest2 = Math.min(l0, l1, l2);
    let key = 0;
    let sizeBad = false;
    if (this.sizeAt) {
      const size = this.sizeAt((x[a] + x[b] + x[c]) / 3, (y[a] + y[b] + y[c]) / 3);
      if (!(size > 0 && Number.isFinite(size))) throw new Error(`cdt2d: sizeAt returned ${size}; it must be positive and finite`);
      if (longest2 > size * size) {
        sizeBad = true;
        key = Math.sqrt(longest2) / size;
      }
    }
    if (this.sinMinAngle2 > 0 && !sizeBad) {
      // sin^2 of the smallest angle = shortest^2 / (2R)^2, with R = l0 l1 l2 / (2 * twiceArea).
      const sin2 = (shortest2 * twiceArea * twiceArea) / (l0 * l1 * l2);
      if (sin2 < this.sinMinAngle2) {
        // The smallest angle is at the corner opposite the shortest edge.
        const apex = shortest2 === l0 ? 0 : shortest2 === l1 ? 1 : 2;
        if (tc[T + next3(apex)] !== NO_CONSTRAINT && tc[T + prev3(apex)] !== NO_CONSTRAINT) return; // an input angle
        const u = tv[T + next3(apex)];
        const w = tv[T + prev3(apex)];
        if (vertexKind[u] === VERTEX_ON_SEGMENT && vertexKind[w] === VERTEX_ON_SEGMENT && vertexSegment[u] !== vertexSegment[w]) {
          const su = vertexSegment[u];
          const sw = vertexSegment[w];
          const join = segmentA[su] === segmentA[sw] || segmentA[su] === segmentB[sw] ? segmentA[su]
            : segmentB[su] === segmentA[sw] || segmentB[su] === segmentB[sw] ? segmentB[su] : -1;
          if (join >= 0) {
            const du = Math.hypot(x[u] - x[join], y[u] - y[join]);
            const dw = Math.hypot(x[w] - x[join], y[w] - y[join]);
            if (Math.abs(du - dw) <= SHELL_DISTANCE_RELATIVE_TOLERANCE * Math.max(du, dw)) return; // shells of a small input angle
          }
        }
        key = Math.sqrt(this.sinMinAngle2 / sin2);
      }
    }
    if (key > 0) this.heap.push(key, a, b, c);
  }

  private countSteinerPoint(): boolean {
    if (this.steinerPoints >= this.maxSteinerPoints) {
      this.limitReached = true;
      return false;
    }
    this.steinerPoints++;
    return true;
  }

  /** After inserting v: queue its star's encroached subsegments and bad triangles. */
  private afterInsert(v: number): void {
    const mesh = this.mesh;
    for (const t of [...mesh.starOf(v)]) {
      for (let i = 0; i < 3; i++) {
        const e = 3 * t + i;
        if (mesh.tc[e] !== NO_CONSTRAINT && this.encroached(e)) this.enqueueSegment(e);
      }
      this.considerTriangle(t);
    }
  }

  private splitSubsegment(edge: number): void {
    if (!this.countSteinerPoint()) return;
    const mesh = this.mesh;
    const { tv, x, y, vertexKind } = mesh;
    const t = (edge / 3) | 0;
    const side = edge % 3;
    const q = tv[3 * t + next3(side)];
    const r = tv[3 * t + prev3(side)];
    const tag = mesh.tc[edge];
    const length = Math.hypot(x[r] - x[q], y[r] - y[q]);
    let fraction = 0.5;
    const qInput = vertexKind[q] === VERTEX_INPUT;
    const rInput = vertexKind[r] === VERTEX_INPUT;
    if (qInput !== rInput) {
      // Concentric shells: split at the power of two (from the input end) nearest the midpoint.
      const shell = 2 ** Math.round(Math.log2(length / 2));
      fraction = qInput ? shell / length : 1 - shell / length;
    }
    const px = x[q] + fraction * (x[r] - x[q]);
    const py = y[q] + fraction * (y[r] - y[q]);
    if ((px === x[q] && py === y[q]) || (px === x[r] && py === y[r])) return; // too short to split in floating point
    const p = mesh.addVertex(px, py, VERTEX_ON_SEGMENT, tag);
    mesh.insertOnEdge(t, side, p);
    this.afterInsert(p);
  }

  private splitTriangle(t: number, vertices: Int32Array): void {
    const mesh = this.mesh;
    const { tv, tn, tc, x, y } = mesh;
    const [a, b, c] = [vertices[0], vertices[1], vertices[2]];
    // Circumcenter, relative to a.
    const bx = x[b] - x[a];
    const by = y[b] - y[a];
    const cx = x[c] - x[a];
    const cy = y[c] - y[a];
    const d = 2 * (bx * cy - by * cx);
    const b2 = bx * bx + by * by;
    const c2 = cx * cx + cy * cy;
    const ccx = x[a] + (cy * b2 - by * c2) / d;
    const ccy = y[a] + (bx * c2 - cx * b2) / d;
    if (!Number.isFinite(ccx) || !Number.isFinite(ccy)) return;

    // Straight walk from the centroid towards the circumcenter.
    const sx = (x[a] + x[b] + x[c]) / 3;
    const sy = (y[a] + y[b] + y[c]) / 3;
    let current = t;
    let found = -1;
    let blocked = -1;
    const inside = (u: number) => {
      const U = 3 * u;
      for (let i = 0; i < 3; i++) {
        const q = tv[U + next3(i)];
        const r = tv[U + prev3(i)];
        if (orient2d(x[q], y[q], x[r], y[r], ccx, ccy) < 0) return false;
      }
      return true;
    };
    if (inside(current)) {
      found = current;
    } else {
      const T = 3 * current;
      let exitSide = -1;
      let right = -1;
      let left = -1;
      for (let i = 0; i < 3; i++) {
        const vi = tv[T + i];
        const vj = tv[T + next3(i)];
        if (orient2d(sx, sy, ccx, ccy, x[vi], y[vi]) < 0 && orient2d(sx, sy, ccx, ccy, x[vj], y[vj]) >= 0) {
          exitSide = prev3(i);
          right = vi;
          left = vj;
        }
      }
      if (exitSide < 0) throw new Error(`cdt2d: internal error, no exit from a triangle towards its circumcenter ${JSON.stringify([a, b, c].map((v) => [x[v], y[v], mesh.vertexKind[v]]))} cc ${ccx} ${ccy}`);
      for (let steps = 0; ; steps++) {
        if (steps > mesh.triangleCount) throw new Error('cdt2d: internal error, circumcenter walk did not end');
        const E = 3 * current + exitSide;
        if (tc[E] !== NO_CONSTRAINT || tn[E] < 0) {
          blocked = E;
          break;
        }
        const n = tn[E];
        current = n;
        const N = 3 * n;
        const wCorner = mesh.thirdCorner(n, left, right);
        const w = tv[N + wCorner];
        const wLeft = orient2d(sx, sy, ccx, ccy, x[w], y[w]) >= 0;
        // Triangle n is (left, right, w) counterclockwise; the exit edge is right-w or w-left.
        const [p, q] = wLeft ? [right, w] : [w, left];
        if (orient2d(x[p], y[p], x[q], y[q], ccx, ccy) >= 0) {
          found = n;
          break;
        }
        if (wLeft) {
          exitSide = mesh.cornerOf(n, left);
          left = w;
        } else {
          exitSide = mesh.cornerOf(n, right);
          right = w;
        }
      }
    }
    if (blocked >= 0) {
      // The circumcenter lies beyond a subsegment: split that instead.
      this.enqueueSegment(blocked);
      this.heap.push(Number.MIN_VALUE, a, b, c);
      return;
    }
    // Which edge of `found` the circumcenter lies on, if any.
    const F = 3 * found;
    let onSide = -1;
    for (let i = 0; i < 3; i++) {
      const q = tv[F + next3(i)];
      const r = tv[F + prev3(i)];
      if (orient2d(x[q], y[q], x[r], y[r], ccx, ccy) === 0) {
        if (onSide >= 0) return; // on a vertex
        onSide = i;
      }
    }
    // Subsegments in the circumcenter's cavity that it would encroach.
    const encroachedEdges = this.cavityEncroachments(found, ccx, ccy);
    if (encroachedEdges.length > 0) {
      for (const e of encroachedEdges) this.enqueueSegment(e);
      this.heap.push(Number.MIN_VALUE, a, b, c);
      return;
    }
    if (!this.countSteinerPoint()) return;
    const p = mesh.addVertex(ccx, ccy, VERTEX_FREE, -1);
    if (onSide >= 0) mesh.insertOnEdge(found, onSide, p);
    else mesh.insertInTriangle(found, p);
    this.afterInsert(p);
  }

  private stampArray = new Int32Array(1024);

  /** Constrained edges of the triangles whose circumcircle holds (px, py), reached without crossing a constraint, that (px, py) encroaches. */
  private cavityEncroachments(start: number, px: number, py: number): number[] {
    const mesh = this.mesh;
    const { tv, tn, tc, x, y } = mesh;
    this.stampArray = grownInt32(this.stampArray, mesh.triangleCount);
    const stamps = this.stampArray;
    const stamp = ++this.stamp;
    const stack = [start];
    stamps[start] = stamp;
    const result: number[] = [];
    while (stack.length > 0) {
      const t = stack.pop()!;
      for (let i = 0; i < 3; i++) {
        const e = 3 * t + i;
        const q = tv[3 * t + next3(i)];
        const r = tv[3 * t + prev3(i)];
        if (tc[e] !== NO_CONSTRAINT) {
          if (this.encroaches(px, py, q, r, mesh.segmentSoft[tc[e]] === 1)) result.push(e);
          continue;
        }
        const n = tn[e];
        if (n < 0 || stamps[n] === stamp) continue;
        const N = 3 * n;
        if (incircle(x[tv[N]], y[tv[N]], x[tv[N + 1]], y[tv[N + 1]], x[tv[N + 2]], y[tv[N + 2]], px, py) > 0) {
          stamps[n] = stamp;
          stack.push(n);
        }
      }
    }
    return result;
  }
}

/* ------------------------------------------------------------------------ */
/* Entry point                                                               */
/* ------------------------------------------------------------------------ */

export function triangulate(input: TriangulateInput): Triangulation2D {
  const { points } = input;
  const segments = input.segments ?? new Int32Array(0);
  if (points.length % 2 !== 0) throw new Error('cdt2d: points must hold x, y pairs');
  if (segments.length % 2 !== 0) throw new Error('cdt2d: segments must hold index pairs');
  if (input.softSegments && input.softSegments.length !== segments.length / 2) {
    throw new Error(`cdt2d: softSegments has ${input.softSegments.length} entries for ${segments.length / 2} segments`);
  }
  const pointCount = points.length / 2;
  for (let n = 0; n < points.length; n++) if (!Number.isFinite(points[n])) throw new Error(`cdt2d: point ${n >> 1} has a non-finite coordinate`);
  for (let n = 0; n < segments.length; n++) {
    if (!(segments[n] >= 0 && segments[n] < pointCount)) throw new Error(`cdt2d: segment ${n >> 1} names point ${segments[n]}, not one of the ${pointCount} points`);
  }
  const minAngleDeg = input.minAngleDeg ?? DEFAULT_MIN_ANGLE_DEG;
  if (!(minAngleDeg >= 0 && minAngleDeg <= MAX_MIN_ANGLE_DEG)) {
    throw new Error(`cdt2d: minAngleDeg ${minAngleDeg} is outside [0, ${MAX_MIN_ANGLE_DEG}]; Delaunay refinement may not end above that`);
  }
  const maxSteinerPoints = input.maxSteinerPoints ?? DEFAULT_MAX_STEINER_POINTS;
  if (!(maxSteinerPoints >= 0)) throw new Error(`cdt2d: maxSteinerPoints must be non-negative, got ${maxSteinerPoints}`);

  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let n = 0; n < pointCount; n++) {
    minX = Math.min(minX, points[2 * n]);
    maxX = Math.max(maxX, points[2 * n]);
    minY = Math.min(minY, points[2 * n + 1]);
    maxY = Math.max(maxY, points[2 * n + 1]);
  }
  const diagonal = Math.hypot(maxX - minX, maxY - minY);
  const tolerance = input.mergeTolerance ?? Math.max(MERGE_TOLERANCE_RELATIVE * diagonal, MERGE_TOLERANCE_ABSOLUTE);
  if (!(tolerance > 0)) throw new Error(`cdt2d: mergeTolerance must be positive, got ${tolerance}`);

  const prepared = prepareInput(points, segments, tolerance);
  const count = prepared.x.length;
  if (count < 3) throw new Error(`cdt2d: needs at least 3 distinct points, got ${count}`);

  const mesh = new Mesh(SUPER_VERTICES + 2 * count + 16);
  // Super-triangle around the bounding box, far enough that it holds every point comfortably.
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const span = Math.max(maxX - minX, maxY - minY, tolerance);
  mesh.addVertex(cx - 20 * span, cy - 10 * span, VERTEX_INPUT, -1);
  mesh.addVertex(cx + 20 * span, cy - 10 * span, VERTEX_INPUT, -1);
  mesh.addVertex(cx, cy + 20 * span, VERTEX_INPUT, -1);
  const first = mesh.newTriangle();
  mesh.setTriangle(first, 0, 1, 2, -1, -1, -1, NO_CONSTRAINT, NO_CONSTRAINT, NO_CONSTRAINT);
  for (let n = 0; n < count; n++) mesh.addVertex(prepared.x[n], prepared.y[n], VERTEX_INPUT, -1);

  // Insert in Hilbert order so each walk starts next to its point.
  const keys = new Float64Array(count);
  const width = Math.max(maxX - minX, tolerance);
  const height = Math.max(maxY - minY, tolerance);
  for (let n = 0; n < count; n++) keys[n] = hilbertIndex((prepared.x[n] - minX) / width, (prepared.y[n] - minY) / height);
  const order = Array.from({ length: count }, (_, n) => n).sort((p, q) => keys[p] - keys[q]);
  let last = first;
  for (const n of order) {
    const v = SUPER_VERTICES + n;
    const t = mesh.locate(mesh.x[v], mesh.y[v], last);
    if (mesh.located.corner >= 0) throw new Error('cdt2d: internal error, duplicate point after merging');
    if (mesh.located.side >= 0) mesh.insertOnEdge(t, mesh.located.side, v);
    else mesh.insertInTriangle(t, v);
    last = mesh.vertexTriangle[v];
  }

  // Constraints: the prepared segments, then the convex hull.
  for (let s = 0; s < prepared.segments.length / 2; s++) {
    const a = SUPER_VERTICES + prepared.segments[2 * s];
    const b = SUPER_VERTICES + prepared.segments[2 * s + 1];
    mesh.segmentA.push(a);
    mesh.segmentB.push(b);
    mesh.segmentInput.push(prepared.segmentInput[s]);
    mesh.segmentSoft.push(input.softSegments?.[prepared.segmentInput[s]] ?? 0);
    mesh.insertSegment(a, b, s);
  }
  const hull = convexHull(mesh, SUPER_VERTICES, SUPER_VERTICES + count);
  if (hull.length < 3) throw new Error('cdt2d: the points are collinear; there is nothing to triangulate');
  for (let k = 0; k < hull.length; k++) {
    const a = hull[k];
    const b = hull[(k + 1) % hull.length];
    const tag = mesh.segmentA.length;
    mesh.segmentA.push(a);
    mesh.segmentB.push(b);
    mesh.segmentInput.push(-1);
    mesh.segmentSoft.push(0);
    mesh.insertSegment(a, b, tag);
  }
  removeSuperTriangle(mesh);

  let steinerLimitReached = false;
  if (input.sizeAt || minAngleDeg > 0) {
    const refiner = new Refiner(mesh, input.sizeAt ?? null, minAngleDeg, maxSteinerPoints);
    refiner.run();
    steinerLimitReached = refiner.limitReached;
  }

  // Output, without the super-triangle's vertices.
  const outPoints = new Float64Array(2 * (mesh.vertexCount - SUPER_VERTICES));
  for (let v = SUPER_VERTICES; v < mesh.vertexCount; v++) {
    outPoints[2 * (v - SUPER_VERTICES)] = mesh.x[v];
    outPoints[2 * (v - SUPER_VERTICES) + 1] = mesh.y[v];
  }
  const triangles = new Int32Array(3 * mesh.triangleCount);
  for (let k = 0; k < triangles.length; k++) triangles[k] = mesh.tv[k] - SUPER_VERTICES;
  const edges: number[] = [];
  const tags: number[] = [];
  for (let t = 0; t < mesh.triangleCount; t++) {
    for (let i = 0; i < 3; i++) {
      const e = 3 * t + i;
      const tag = mesh.tc[e];
      if (tag === NO_CONSTRAINT || mesh.segmentInput[tag] < 0) continue;
      const n = mesh.tn[e];
      if (n >= 0 && n < t) continue;
      edges.push(mesh.tv[3 * t + next3(i)] - SUPER_VERTICES, mesh.tv[3 * t + prev3(i)] - SUPER_VERTICES);
      tags.push(mesh.segmentInput[tag]);
    }
  }
  return {
    points: outPoints,
    triangles,
    segmentEdges: Int32Array.from(edges),
    segmentOfSubsegment: Int32Array.from(tags),
    inputPointToNode: prepared.inputPointToPrepared,
    steinerLimitReached,
  };
}
