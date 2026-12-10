import { describe, expect, it } from 'vitest';
import { DEFAULT_MIN_ANGLE_DEG, incircle, orient2d, triangulate, type Triangulation2D } from '../src/fem/cdt2d';

/** Deterministic uniform numbers in [0, 1). */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

const run = (points: number[], segments: number[], options: Omit<Parameters<typeof triangulate>[0], 'points' | 'segments'> = {}) =>
  triangulate({ points: Float64Array.from(points), segments: Int32Array.from(segments), ...options });

const SQUARE = [0, 0, 1, 0, 1, 1, 0, 1];
const SQUARE_SEGMENTS = [0, 1, 1, 2, 2, 3, 3, 0];

function triangleArea(p: Float64Array, a: number, b: number, c: number): number {
  return ((p[2 * b] - p[2 * a]) * (p[2 * c + 1] - p[2 * a + 1]) - (p[2 * b + 1] - p[2 * a + 1]) * (p[2 * c] - p[2 * a])) / 2;
}

function angleDeg(p: Float64Array, at: number, u: number, v: number): number {
  const [ux, uy] = [p[2 * u] - p[2 * at], p[2 * u + 1] - p[2 * at + 1]];
  const [vx, vy] = [p[2 * v] - p[2 * at], p[2 * v + 1] - p[2 * at + 1]];
  return (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy))))) * 180) / Math.PI;
}

function minAngleOf(p: Float64Array, t: Int32Array, k: number): number {
  const [a, b, c] = [t[3 * k], t[3 * k + 1], t[3 * k + 2]];
  return Math.min(angleDeg(p, a, b, c), angleDeg(p, b, c, a), angleDeg(p, c, a, b));
}

const edgeKey = (a: number, b: number, n: number) => Math.min(a, b) * n + Math.max(a, b);

/**
 * Structural checks every triangulation must pass: counterclockwise
 * triangles, each edge in at most two triangles, subsegments are mesh edges,
 * the constrained Delaunay property on every unconstrained interior edge, and
 * the area of the convex hull of the input covered exactly.
 */
function checkTriangulation(result: Triangulation2D, hullArea: number): void {
  const { points: p, triangles: t } = result;
  const n = p.length / 2;
  const uses = new Map<number, number[]>();
  let area = 0;
  for (let k = 0; k < t.length / 3; k++) {
    const [a, b, c] = [t[3 * k], t[3 * k + 1], t[3 * k + 2]];
    expect(orient2d(p[2 * a], p[2 * a + 1], p[2 * b], p[2 * b + 1], p[2 * c], p[2 * c + 1])).toBeGreaterThan(0);
    area += triangleArea(p, a, b, c);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const key = edgeKey(u, v, n);
      const list = uses.get(key) ?? [];
      list.push(k);
      uses.set(key, list);
    }
  }
  expect(Math.abs(area - hullArea)).toBeLessThan(1e-9 * hullArea);
  const constrained = new Set<number>();
  for (let s = 0; s < result.segmentEdges.length / 2; s++) {
    const key = edgeKey(result.segmentEdges[2 * s], result.segmentEdges[2 * s + 1], n);
    expect(uses.has(key)).toBe(true);
    constrained.add(key);
  }
  let boundaryEdges = 0;
  for (const [key, list] of uses) {
    expect(list.length).toBeLessThanOrEqual(2);
    if (list.length === 1) boundaryEdges++;
    if (list.length !== 2 || constrained.has(key)) continue;
    // Unconstrained interior edge: neither opposite vertex lies strictly inside the other triangle's circumcircle.
    const [k, m] = list;
    const u = Math.floor(key / n);
    const v = key - u * n;
    const opposite = (j: number) => [t[3 * j], t[3 * j + 1], t[3 * j + 2]].find((w) => w !== u && w !== v)!;
    const s = opposite(m);
    const [a, b, c] = [t[3 * k], t[3 * k + 1], t[3 * k + 2]];
    expect(incircle(p[2 * a], p[2 * a + 1], p[2 * b], p[2 * b + 1], p[2 * c], p[2 * c + 1], p[2 * s], p[2 * s + 1])).toBeLessThanOrEqual(0);
  }
  expect(boundaryEdges).toBeGreaterThanOrEqual(3);
}

/**
 * Every input segment is covered by subsegments: the subsegments lying on
 * it (both ends within `tolerance` of it) add up to its length.
 */
function checkSegmentsCovered(result: Triangulation2D, points: number[], segments: number[], tolerance = 1e-9): void {
  const p = result.points;
  for (let s = 0; s < segments.length / 2; s++) {
    const [a, b] = [segments[2 * s], segments[2 * s + 1]];
    const [ax, ay, bx, bY] = [points[2 * a], points[2 * a + 1], points[2 * b], points[2 * b + 1]];
    const length = Math.hypot(bx - ax, bY - ay);
    const onSegment = (q: number) => {
      const [x, y] = [p[2 * q], p[2 * q + 1]];
      const t = ((x - ax) * (bx - ax) + (y - ay) * (bY - ay)) / (length * length);
      if (t < -tolerance / length || t > 1 + tolerance / length) return false;
      return Math.abs((x - ax) * (bY - ay) - (y - ay) * (bx - ax)) / length <= tolerance;
    };
    let covered = 0;
    for (let e = 0; e < result.segmentEdges.length / 2; e++) {
      const [u, v] = [result.segmentEdges[2 * e], result.segmentEdges[2 * e + 1]];
      if (onSegment(u) && onSegment(v)) covered += Math.hypot(p[2 * u] - p[2 * v], p[2 * u + 1] - p[2 * v + 1]);
    }
    expect(covered).toBeCloseTo(length, 9);
  }
}

describe('robust predicates', () => {
  // Exact reference with BigInt: every coordinate here is a multiple of 2^-60.
  const big = (v: number) => BigInt(v * 2 ** 60);
  const exactOrient = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
    const d = (big(ax) - big(cx)) * (big(by) - big(cy)) - (big(ay) - big(cy)) * (big(bx) - big(cx));
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  };
  const exactIncircle = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) => {
    const [adx, ady, bdx, bdy, cdx, cdy] = [big(ax) - big(dx), big(ay) - big(dy), big(bx) - big(dx), big(by) - big(dy), big(cx) - big(dx), big(cy) - big(dy)];
    const d = (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy) + (bdx * bdx + bdy * bdy) * (cdx * ady - adx * cdy) + (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady);
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  };

  it('orient2d is exact on nearly collinear points (Shewchuk\'s grid around (0.5, 0.5))', () => {
    const ulp = 2 ** -53;
    let disagreementsNaive = 0;
    for (let i = 0; i < 64; i++) {
      for (let j = 0; j < 64; j++) {
        const [px, py] = [0.5 + i * ulp, 0.5 + j * ulp];
        const expected = exactOrient(px, py, 12, 12, 24, 24);
        expect(Math.sign(orient2d(px, py, 12, 12, 24, 24))).toBe(expected);
        const naive = Math.sign((px - 24) * (12 - 24) - (py - 24) * (12 - 24));
        if (naive !== expected) disagreementsNaive++;
      }
    }
    // The plain formula gets many of these wrong; the robust one none.
    expect(disagreementsNaive).toBeGreaterThan(0);
  });

  it('incircle is exact on nearly cocircular points', () => {
    const random = seededRandom(7);
    const ulp = 2 ** -52;
    for (let k = 0; k < 2000; k++) {
      // Points on the unit circle's grid of exact values, perturbed by a few ulps.
      const d = (v: number) => v + Math.round((random() - 0.5) * 8) * ulp;
      const pts = [d(1), d(0), d(0), d(1), d(-1), d(0), d(0), d(-1)];
      expect(Math.sign(incircle(pts[0], pts[1], pts[2], pts[3], pts[4], pts[5], pts[6], pts[7]))).toBe(exactIncircle(pts[0], pts[1], pts[2], pts[3], pts[4], pts[5], pts[6], pts[7]));
    }
  });
});

describe('triangulate: structure', () => {
  it('triangulates a square into two triangles without refinement options beyond the default angle', () => {
    const result = run(SQUARE, SQUARE_SEGMENTS);
    expect(result.triangles.length / 3).toBe(2);
    checkTriangulation(result, 1);
    checkSegmentsCovered(result, SQUARE, SQUARE_SEGMENTS);
  });

  it('is Delaunay on random points and covers their convex hull', () => {
    const random = seededRandom(3);
    const points: number[] = [];
    for (let k = 0; k < 3000; k++) points.push(random() * 10, random() * 7);
    const result = run(points, [], { minAngleDeg: 0 });
    expect(result.points.length).toBe(points.length);
    // Hull area by the result's boundary: compare with an independent monotone-chain hull.
    const order = Array.from({ length: points.length / 2 }, (_, n) => n).sort((a, b) => points[2 * a] - points[2 * b] || points[2 * a + 1] - points[2 * b + 1]);
    const cross = (o: number, a: number, b: number) => (points[2 * a] - points[2 * o]) * (points[2 * b + 1] - points[2 * o + 1]) - (points[2 * a + 1] - points[2 * o + 1]) * (points[2 * b] - points[2 * o]);
    const half = (list: number[]) => {
      const h: number[] = [];
      for (const v of list) {
        while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], v) <= 0) h.pop();
        h.push(v);
      }
      h.pop();
      return h;
    };
    const hull = [...half(order), ...half([...order].reverse())];
    let hullArea = 0;
    for (let k = 0; k < hull.length; k++) {
      const [a, b] = [hull[k], hull[(k + 1) % hull.length]];
      hullArea += (points[2 * a] * points[2 * b + 1] - points[2 * b] * points[2 * a + 1]) / 2;
    }
    checkTriangulation(result, hullArea);
    expect(result.triangles.length / 3).toBe(2 * (points.length / 2) - 2 - hull.length);
  });

  it('is Delaunay on cocircular and grid points (degenerate incircle ties)', () => {
    const points: number[] = [];
    for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) points.push(i * 0.1, j * 0.1);
    const result = run(points, [], { minAngleDeg: 0 });
    checkTriangulation(result, 4);
    const circle: number[] = [];
    for (let k = 0; k < 64; k++) circle.push(Math.cos((2 * Math.PI * k) / 64), Math.sin((2 * Math.PI * k) / 64));
    const disk = run(circle, [], { minAngleDeg: 0 });
    expect(disk.triangles.length / 3).toBe(62);
  });

  it('recovers random crossing segments (split at their intersections) as chains of edges', () => {
    const random = seededRandom(11);
    const points = [...[0, 0, 100, 0, 100, 100, 0, 100]];
    const segments = [...SQUARE_SEGMENTS];
    for (let k = 0; k < 60; k++) {
      points.push(random() * 100, random() * 100, random() * 100, random() * 100);
      segments.push(4 + 2 * k, 5 + 2 * k);
    }
    const result = run(points, segments, { minAngleDeg: 0 });
    checkTriangulation(result, 10000);
    checkSegmentsCovered(result, points, segments, 1e-7);
    expect(result.steinerLimitReached).toBe(false);
  });

  it('handles collinear overlapping segments, T-junctions and a point on a segment', () => {
    const points = [0, 0, 10, 0, 10, 10, 0, 10, 1, 5, 6, 5, 3, 5, 9, 5, 2, 5, 4, 5, 5, 2, 5, 5, 8, 5];
    // 1-6 and 3-9 overlap on 3-6, 2-4 lies inside both; the vertical 5,2 -> 5,5 ends on them (T); (8, 5) is a lone point on 3-9.
    const segments = [...SQUARE_SEGMENTS, 4, 5, 6, 7, 8, 9, 10, 11];
    const result = run(points, segments);
    checkTriangulation(result, 100);
    checkSegmentsCovered(result, points, segments);
    // The lone point is a mesh vertex on the chain: the subsegments meet there.
    const lone = result.inputPointToNode[12];
    expect([...result.segmentEdges].filter((v) => v === lone).length).toBe(2);
    // Overlapping pieces are one subsegment each, tagged with the lowest overlapping input segment.
    const p = result.points;
    const tagsOnOverlap = [];
    for (let e = 0; e < result.segmentEdges.length / 2; e++) {
      const [u, v] = [result.segmentEdges[2 * e], result.segmentEdges[2 * e + 1]];
      const [xu, xv] = [p[2 * u], p[2 * v]];
      if (p[2 * u + 1] === 5 && p[2 * v + 1] === 5 && Math.min(xu, xv) >= 3 && Math.max(xu, xv) <= 4) tagsOnOverlap.push(result.segmentOfSubsegment[e]);
    }
    expect(tagsOnOverlap.length).toBeGreaterThan(0);
    for (const tag of tagsOnOverlap) expect(tag).toBe(4);
  });

  it('merges near-duplicate points and segments that nearly touch', () => {
    // Point 5 is 1e-12 from point 1; segment 4-6 ends 1e-12 short of the square's right side.
    const points = [0, 0, 1, 0, 1, 1, 0, 1, 0.2, 0.5, 1 + 1e-12, 1e-12, 1 - 1e-12, 0.5];
    const segments = [...SQUARE_SEGMENTS, 4, 6, 5, 2];
    const result = run(points, segments);
    expect(result.inputPointToNode[5]).toBe(result.inputPointToNode[1]);
    checkTriangulation(result, 1);
    checkSegmentsCovered(result, points, segments, 1e-9);
    // The near-touching end became a vertex of the right side's chain.
    const end = result.inputPointToNode[6];
    expect([...result.segmentEdges].filter((v) => v === end).length).toBe(3);
  });

  it('rejects invalid input clearly', () => {
    expect(() => run([0, 0, 1, 1, 2, 2], [])).toThrow(/collinear/);
    expect(() => run(SQUARE, [0, 7])).toThrow(/names point 7/);
    expect(() => run(SQUARE, SQUARE_SEGMENTS, { minAngleDeg: 40 })).toThrow(/minAngleDeg/);
    expect(() => run([0, 0, 1, Number.NaN, 0, 1], [])).toThrow(/non-finite/);
    expect(() => run(SQUARE, SQUARE_SEGMENTS, { sizeAt: () => 0 })).toThrow(/positive and finite/);
  });
});

describe('triangulate: refinement', () => {
  it('meets the size field everywhere', () => {
    const sizeAt = (x: number, y: number) => 0.02 + 0.2 * Math.hypot(x - 0.3, y - 0.6);
    const result = run(SQUARE, SQUARE_SEGMENTS, { sizeAt });
    checkTriangulation(result, 1);
    const { points: p, triangles: t } = result;
    for (let k = 0; k < t.length / 3; k++) {
      const [a, b, c] = [t[3 * k], t[3 * k + 1], t[3 * k + 2]];
      const longest = Math.max(Math.hypot(p[2 * a] - p[2 * b], p[2 * a + 1] - p[2 * b + 1]), Math.hypot(p[2 * b] - p[2 * c], p[2 * b + 1] - p[2 * c + 1]), Math.hypot(p[2 * c] - p[2 * a], p[2 * c + 1] - p[2 * a + 1]));
      expect(longest).toBeLessThanOrEqual(sizeAt((p[2 * a] + p[2 * b] + p[2 * c]) / 3, (p[2 * a + 1] + p[2 * b + 1] + p[2 * c + 1]) / 3));
    }
  });

  it('reaches the minimum angle on a domain without small input angles', () => {
    // A rectangle with an inner polygon (angles >= 60 degrees) and a slot; edges far apart.
    const points = [0, 0, 20, 0, 20, 10, 0, 10, 4, 3, 9, 3, 6.5, 7, 12, 2, 17, 2, 17, 8, 12, 8];
    const segments = [...SQUARE_SEGMENTS, 4, 5, 5, 6, 6, 4, 7, 8, 8, 9, 9, 10, 10, 7];
    for (const minAngleDeg of [20, DEFAULT_MIN_ANGLE_DEG, 30, 33]) {
      const result = run(points, segments, { minAngleDeg });
      checkTriangulation(result, 200);
      checkSegmentsCovered(result, points, segments);
      let worst = 180;
      for (let k = 0; k < result.triangles.length / 3; k++) worst = Math.min(worst, minAngleOf(result.points, result.triangles, k));
      expect(worst).toBeGreaterThanOrEqual(minAngleDeg - 1e-9);
    }
  });

  it('ends on tiny input angles and keeps quality away from them', () => {
    // A fan of segments from one apex at 0.5, 1, 2 and 5 degrees, plus a sliver pair elsewhere.
    const points = [0, 0, 10, 0, 10, 10, 0, 10, 1, 1];
    const segments = [...SQUARE_SEGMENTS];
    const fanAngles = [0, 0.5, 1.5, 3.5, 8.5];
    for (const deg of fanAngles) {
      const a = (deg * Math.PI) / 180;
      points.push(1 + 8 * Math.cos(a), 1 + 8 * Math.sin(a));
      segments.push(4, points.length / 2 - 1);
    }
    points.push(2, 8, 9, 8.1, 9, 7.95);
    const n = points.length / 2;
    segments.push(n - 3, n - 2, n - 3, n - 1);
    const started = performance.now();
    const result = run(points, segments);
    const elapsed = performance.now() - started;
    expect(result.steinerLimitReached).toBe(false);
    expect(elapsed).toBeLessThan(5000);
    checkTriangulation(result, 100);
    checkSegmentsCovered(result, points, segments, 1e-7);
    // Triangles with every corner away from the small-angle wedges (beyond their bounding boxes, grown 0.5) meet the angle.
    const p = result.points;
    const nearWedge = (x: number, y: number) => (x >= 0.5 && x <= 9.6 && y >= 0.5 && y <= 2.7) || (x >= 1.5 && x <= 9.5 && y >= 7.45 && y <= 8.6);
    let checked = 0;
    for (let k = 0; k < result.triangles.length / 3; k++) {
      const corners = [0, 1, 2].map((i) => result.triangles[3 * k + i]);
      if (corners.some((v) => nearWedge(p[2 * v], p[2 * v + 1]))) continue;
      checked++;
      expect(minAngleOf(p, result.triangles, k)).toBeGreaterThanOrEqual(DEFAULT_MIN_ANGLE_DEG - 1e-9);
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('ends on adversarial random segments (many small angles and near-crossings)', () => {
    const random = seededRandom(5);
    const points = [0, 0, 50, 0, 50, 50, 0, 50];
    const segments = [...SQUARE_SEGMENTS];
    for (let k = 0; k < 40; k++) {
      points.push(random() * 50, random() * 50, random() * 50, random() * 50);
      segments.push(4 + 2 * k, 5 + 2 * k);
    }
    const result = run(points, segments, { sizeAt: () => 5 });
    expect(result.steinerLimitReached).toBe(false);
    checkTriangulation(result, 2500);
    checkSegmentsCovered(result, points, segments, 1e-7);
  });

  it('survives fuzzing with grid-snapped segments (exact overlaps, shared ends, T-junctions, near-parallel pairs)', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const random = seededRandom(seed);
      const points = [0, 0, 8, 0, 8, 8, 0, 8];
      const segments = [...SQUARE_SEGMENTS];
      const snap = () => Math.round(random() * 16) / 2;
      for (let k = 0; k < 25; k++) {
        const [x0, y0] = [snap(), snap()];
        // Mostly axis-aligned (like copper), some diagonal, some nudged by 1e-6 to make near-parallel neighbors.
        const kind = random();
        const [x1, y1] = kind < 0.4 ? [snap(), y0] : kind < 0.8 ? [x0, snap()] : [snap(), snap()];
        // 1e-3 apart: a gap far below the size field, resolved locally (a 1e-6 gap costs about length / gap triangles, by design).
        const nudge = random() < 0.2 && Math.max(y0, y1) < 8 ? 1e-3 : 0;
        points.push(x0, y0 + nudge, x1, y1 + nudge);
        segments.push(points.length / 2 - 2, points.length / 2 - 1);
      }
      const result = run(points, segments, { sizeAt: () => 1, maxSteinerPoints: 100_000 });
      expect(result.steinerLimitReached).toBe(false);
      checkTriangulation(result, 64);
      checkSegmentsCovered(result, points, segments, 1e-7);
    }
  });

  it('nests a quality mesh into itself with soft segments almost unchanged, and keeps every soft edge', () => {
    const base = run([0, 0, 10, 0, 10, 10, 0, 10, 3, 3, 7, 4], [...SQUARE_SEGMENTS, 4, 5], { sizeAt: () => 1 });
    const n = base.points.length / 2;
    const keys = new Set<number>();
    const edges: number[] = [];
    for (let t = 0; t < base.triangles.length / 3; t++) {
      for (let i = 0; i < 3; i++) {
        const [u, v] = [base.triangles[3 * t + i], base.triangles[3 * t + ((i + 1) % 3)]];
        const key = Math.min(u, v) * n + Math.max(u, v);
        if (!keys.has(key)) { keys.add(key); edges.push(u, v); }
      }
    }
    const nested = (soft: boolean, size: number) => triangulate({
      points: base.points, segments: Int32Array.from(edges), sizeAt: () => size, softSegments: new Uint8Array(edges.length / 2).fill(soft ? 1 : 0),
    });
    const same = nested(true, 1);
    expect(same.points.length / 2).toBeLessThanOrEqual(Math.ceil(1.05 * n));
    // With ordinary (diametral) segments, every edge facing an obtuse angle is split.
    expect(nested(false, 1).points.length / 2).toBeGreaterThan(1.5 * n);
    const finer = nested(true, 0.4);
    checkTriangulation(finer, 100);
    const flat = Array.from({ length: edges.length / 2 }, (_, k) => k).flatMap((k) => [edges[2 * k], edges[2 * k + 1]]);
    checkSegmentsCovered(finer, Array.from(base.points), flat);
    let worst = 180;
    for (let k = 0; k < finer.triangles.length / 3; k++) worst = Math.min(worst, minAngleOf(finer.points, finer.triangles, k));
    expect(worst).toBeGreaterThanOrEqual(DEFAULT_MIN_ANGLE_DEG - 1e-9);
  });

  it('stops at maxSteinerPoints with a valid mesh', () => {
    const result = run(SQUARE, SQUARE_SEGMENTS, { sizeAt: () => 0.001, maxSteinerPoints: 500 });
    expect(result.steinerLimitReached).toBe(true);
    expect(result.points.length / 2).toBe(4 + 500);
    checkTriangulation(result, 1);
  });

  it('builds 100k triangles quickly', () => {
    const started = performance.now();
    const result = run([0, 0, 100, 0, 100, 100, 0, 100], SQUARE_SEGMENTS, { sizeAt: () => 0.7 });
    const elapsed = performance.now() - started;
    const triangles = result.triangles.length / 3;
    console.log(`cdt2d: ${triangles} triangles, ${result.points.length / 2} points in ${elapsed.toFixed(0)} ms`);
    expect(triangles).toBeGreaterThan(100_000);
    expect(elapsed).toBeLessThan(3000);
    checkTriangulation(result, 10000);
  });
});
