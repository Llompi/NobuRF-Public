/**
 * Realistic driven 3D edge-element matrices for the sparse solver tests and
 * benchmarks, without the mesher: a structured box of hexahedra, each split
 * into the 6 Kuhn (Freudenthal) tetrahedra that share its main diagonal, with
 * lowest-order Nedelec (Whitney) edge elements.
 *
 *   A = S - k0^2 T(eps) + j k0 B
 *
 * S is the curl-curl matrix, T the eps-weighted mass matrix, B the first-order
 * absorbing boundary term on the top face (z = max). Edges on the other five
 * faces are PEC and eliminated. A lossy dielectric block (eps = 4.4(1 - 0.02j))
 * fills the lower part of the box. The matrix is complex symmetric (A = A^T),
 * indefinite (k0 is above the first cavity resonances) and has ~15 nonzeros
 * per row, which is the class of matrix the driven FEM solver factors.
 *
 * Element formulas, for barycentric gradients g_a of a tet of volume V and
 * the Whitney function W_ab = L_a g_b - L_b g_a:
 *   curl W_ab = 2 g_a x g_b,   S_e = 4 V (g_a x g_b).(g_c x g_d),
 *   int W_ab.W_cd = V/20 [(1+d_ac) g_b.g_d - (1+d_ad) g_b.g_c - (1+d_bc) g_a.g_d + (1+d_bd) g_a.g_c],
 * using int L_a L_b dV = V (1 + d_ab) / 20; the boundary triangle uses the
 * same expression with tangential gradients and int L_a L_b dS = Area (1 + d_ab) / 12.
 */
import { type Csc, toCsc, Triplets, type CVec, cvec } from '../src/fem/sparse';

export interface EdgeBoxMatrix {
  a: Csc;
  /** Edge midpoints of the unknowns, for geometric orderings. */
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** Vertices (i + (nx+1)(j + (ny+1)k)) at the low and high end of each unknown's edge; the edge points low -> high. */
  edgeLowVertex: Int32Array;
  edgeHighVertex: Int32Array;
  /** Hexahedra per axis. */
  cells: [number, number, number];
}

export interface EdgeBoxOptions {
  /** Free-space wavenumber, box side = 1. Default 2 pi (box one wavelength wide). */
  k0?: number;
  /** Complex relative permittivity of the dielectric block in z < dielectricHeight. */
  epsRe?: number;
  epsIm?: number;
  dielectricHeight?: number;
}

/** Local edges of a tetrahedron as vertex pairs (a < b). */
const TET_EDGES: ReadonlyArray<readonly [number, number]> = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
const TRIANGLE_EDGES: ReadonlyArray<readonly [number, number]> = [[0, 1], [0, 2], [1, 2]];
/** The 6 Kuhn tets of the unit cube: monotone paths 000 -> 111 through the axis permutations. */
const AXIS_PERMUTATIONS: ReadonlyArray<readonly [number, number, number]> = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

export function edgeBoxMatrix(nx: number, ny: number, nz: number, options: EdgeBoxOptions = {}): EdgeBoxMatrix {
  const k0 = options.k0 ?? 2 * Math.PI;
  const epsRe = options.epsRe ?? 4.4;
  const epsIm = options.epsIm ?? -4.4 * 0.02;
  const dielectricHeight = options.dielectricHeight ?? 0.4;
  const hx = 1 / nx;
  const hy = 1 / ny;
  const hz = 1 / nz;
  const vertexIndex = (i: number, j: number, k: number) => i + (nx + 1) * (j + (ny + 1) * k);
  const vertexCount = (nx + 1) * (ny + 1) * (nz + 1);
  const vi = (v: number) => v % (nx + 1);
  const vj = (v: number) => Math.floor(v / (nx + 1)) % (ny + 1);
  const vk = (v: number) => Math.floor(v / ((nx + 1) * (ny + 1)));

  // Unique edges, keyed by (lower vertex, higher vertex); global orientation low -> high.
  const edgeOf = new Map<number, number>();
  const edgeLow: number[] = [];
  const edgeHigh: number[] = [];
  const edgeId = (p: number, q: number): number => {
    const key = p * vertexCount + q;
    let e = edgeOf.get(key);
    if (e === undefined) {
      e = edgeLow.length;
      edgeOf.set(key, e);
      edgeLow.push(p);
      edgeHigh.push(q);
    }
    return e;
  };
  const tets: number[][] = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    for (const axes of AXIS_PERMUTATIONS) {
      const at = [i, j, k];
      const tet = [vertexIndex(i, j, k)];
      for (const axis of axes) {
        at[axis]++;
        tet.push(vertexIndex(at[0], at[1], at[2]));
      }
      tets.push(tet); // vertex ids increase along the path, so local order = global order
      for (const [a, b] of TET_EDGES) edgeId(tet[a], tet[b]);
    }
  }

  // PEC on x = 0, x = 1, y = 0, y = 1, z = 0; the top face z = 1 is absorbing.
  const onPec = (p: number, q: number) =>
    (vi(p) === 0 && vi(q) === 0) || (vi(p) === nx && vi(q) === nx) ||
    (vj(p) === 0 && vj(q) === 0) || (vj(p) === ny && vj(q) === ny) ||
    (vk(p) === 0 && vk(q) === 0);
  const unknownOf = new Int32Array(edgeLow.length).fill(-1);
  let n = 0;
  for (let e = 0; e < edgeLow.length; e++) if (!onPec(edgeLow[e], edgeHigh[e])) unknownOf[e] = n++;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const edgeLowVertex = new Int32Array(n);
  const edgeHighVertex = new Int32Array(n);
  for (let e = 0; e < edgeLow.length; e++) {
    const u = unknownOf[e];
    if (u < 0) continue;
    edgeLowVertex[u] = edgeLow[e];
    edgeHighVertex[u] = edgeHigh[e];
    x[u] = 0.5 * (vi(edgeLow[e]) + vi(edgeHigh[e])) * hx;
    y[u] = 0.5 * (vj(edgeLow[e]) + vj(edgeHigh[e])) * hy;
    z[u] = 0.5 * (vk(edgeLow[e]) + vk(edgeHigh[e])) * hz;
  }

  const t = new Triplets(n);
  const point = (v: number): [number, number, number] => [vi(v) * hx, vj(v) * hy, vk(v) * hz];
  const g = [new Float64Array(3), new Float64Array(3), new Float64Array(3), new Float64Array(3)];
  const curl = Array.from({ length: 6 }, () => new Float64Array(3));
  for (const tet of tets) {
    const p = tet.map(point);
    const volume = barycentricGradients(p, g);
    const centroidZ = (p[0][2] + p[1][2] + p[2][2] + p[3][2]) / 4;
    const inDielectric = centroidZ < dielectricHeight;
    const er = inDielectric ? epsRe : 1;
    const ei = inDielectric ? epsIm : 0;
    const local = TET_EDGES.map(([a, b]) => unknownOf[edgeOf.get(tet[a] * vertexCount + tet[b])!]);
    for (let m = 0; m < 6; m++) cross(g[TET_EDGES[m][0]], g[TET_EDGES[m][1]], curl[m]);
    for (let r = 0; r < 6; r++) {
      if (local[r] < 0) continue;
      for (let c = r; c < 6; c++) {
        if (local[c] < 0) continue;
        const stiffness = 4 * volume * dot(curl[r], curl[c]);
        const mass = whitneyMass(volume / 20, g, TET_EDGES[r], TET_EDGES[c]);
        // S - k0^2 eps T, eps = er + j ei
        addSymmetric(t, local[r], local[c], stiffness - k0 * k0 * er * mass, -k0 * k0 * ei * mass);
      }
    }
  }

  // Absorbing boundary on z = 1: + j k0 int (n x W_a).(n x W_b) dS over the top triangles.
  const g2 = [new Float64Array(3), new Float64Array(3), new Float64Array(3)];
  for (const tet of tets) {
    const top = tet.filter((v) => vk(v) === nz);
    if (top.length !== 3) continue;
    const p = top.map(point);
    const area = triangleGradients(p, g2);
    const local = TRIANGLE_EDGES.map(([a, b]) => unknownOf[edgeOf.get(top[a] * vertexCount + top[b])!]);
    for (let r = 0; r < 3; r++) for (let c = r; c < 3; c++) {
      if (local[r] < 0 || local[c] < 0) continue; // edges where the top face meets a PEC wall
      const boundaryMass = whitneyMass(area / 12, g2, TRIANGLE_EDGES[r], TRIANGLE_EDGES[c]);
      addSymmetric(t, local[r], local[c], 0, k0 * boundaryMass);
    }
  }
  return { a: toCsc(t), x, y, z, edgeLowVertex, edgeHighVertex, cells: [nx, ny, nz] };
}

/** A cubic box with about `unknowns` unknowns (7 edges per vertex, minus the PEC walls). */
export function edgeBoxWithUnknowns(unknowns: number, options: EdgeBoxOptions = {}): EdgeBoxMatrix {
  const side = Math.max(2, Math.round(Math.cbrt(unknowns / 7)));
  return edgeBoxMatrix(side, side, side, options);
}

/** A deterministic right-hand side: a few unit current elements near the center plus a smooth background. */
export function edgeBoxRightHandSide(m: EdgeBoxMatrix, seed = 1): CVec {
  const b = cvec(m.a.n);
  for (let k = 0; k < m.a.n; k++) {
    b.re[k] = Math.sin(7.1 * m.x[k] + seed) * Math.cos(3.3 * m.y[k]) * 1e-3;
    b.im[k] = Math.cos(5.3 * m.z[k] - seed) * 1e-3;
    const r2 = (m.x[k] - 0.5) ** 2 + (m.y[k] - 0.5) ** 2 + (m.z[k] - 0.6) ** 2;
    if (r2 < 0.01) b.re[k] += 1;
  }
  return b;
}

/**
 * Add an entry and its transpose with bit-identical values, so the pattern
 * stays exactly symmetric (Triplets drops exact zeros, and computing (r, c)
 * and (c, r) separately can round one of them to zero).
 */
function addSymmetric(t: Triplets, i: number, j: number, re: number, im: number): void {
  t.add(i, j, re, im);
  if (i !== j) t.add(j, i, re, im);
}

function cross(u: ArrayLike<number>, v: ArrayLike<number>, out: Float64Array): void {
  out[0] = u[1] * v[2] - u[2] * v[1];
  out[1] = u[2] * v[0] - u[0] * v[2];
  out[2] = u[0] * v[1] - u[1] * v[0];
}

function dot(u: ArrayLike<number>, v: ArrayLike<number>): number {
  return u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
}

/** int W_ab . W_cd with int L_x L_y = scale (1 + d_xy). */
function whitneyMass(scale: number, g: Float64Array[], [a, b]: readonly [number, number], [c, d]: readonly [number, number]): number {
  const delta = (p: number, q: number) => (p === q ? 2 : 1);
  return scale * (delta(a, c) * dot(g[b], g[d]) - delta(a, d) * dot(g[b], g[c]) - delta(b, c) * dot(g[a], g[d]) + delta(b, d) * dot(g[a], g[c]));
}

/** Barycentric gradients of a tet into g[0..3]; returns the volume. */
function barycentricGradients(p: number[][], g: Float64Array[]): number {
  const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
  const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
  const e3 = [p[3][0] - p[0][0], p[3][1] - p[0][1], p[3][2] - p[0][2]];
  // Rows of J^{-1} (J has columns e1 e2 e3) are the gradients of L1..L3: e2 x e3 / det, ...
  const det = dot(e1, crossOf(e2, e3));
  const rows = [crossOf(e2, e3), crossOf(e3, e1), crossOf(e1, e2)];
  for (let m = 0; m < 3; m++) for (let c = 0; c < 3; c++) g[m + 1][c] = rows[m][c] / det;
  for (let c = 0; c < 3; c++) g[0][c] = -(g[1][c] + g[2][c] + g[3][c]);
  return Math.abs(det) / 6;
}

/** In-plane barycentric gradients of a triangle into g[0..2]; returns the area. */
function triangleGradients(p: number[][], g: Float64Array[]): number {
  const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
  const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
  const normal = crossOf(e1, e2);
  const twiceArea2 = dot(normal, normal);
  // grad L1 = (e2 x n) / |n|^2 and grad L2 = (n x e1) / |n|^2, n = e1 x e2: grad L1 . e1 = 1, grad L1 . e2 = 0, and so on.
  const g1 = crossOf(e2, normal);
  const g2 = crossOf(normal, e1);
  for (let c = 0; c < 3; c++) {
    g[1][c] = g1[c] / twiceArea2;
    g[2][c] = g2[c] / twiceArea2;
    g[0][c] = -(g[1][c] + g[2][c]);
  }
  return Math.sqrt(twiceArea2) / 2;
}

function crossOf(u: number[], v: number[]): number[] {
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}
