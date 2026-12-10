/**
 * Lowest-order Nedelec (Whitney) edge elements on tetrahedra: the unique
 * edges of a tet mesh and the element matrices of the vector wave equation
 *
 *   curl (nu curl E) - k0^2 eps E = -j k0 eta0 J,     nu = mu^-1,
 *
 * with eps and mu complex diagonal tensors (an isotropic material has three
 * equal entries; a stretched-coordinate PML has three different ones).
 *
 * The basis function of the edge from local node a to local node b is
 * W = L_a grad L_b - L_b grad L_a (L the barycentric coordinates). Its line
 * integral along its own edge, a to b, is 1 and its tangential part on every
 * other edge is 0, so an unknown is the voltage along its edge,
 * e = integral of E . dl, in the edge's global direction (low node id to
 * high). curl W = 2 grad L_a x grad L_b is constant in the tet.
 *
 * Integrals (J. Jin, The Finite Element Method in Electromagnetics, 3rd ed.,
 * ch. 8): integral L_i L_j dV = V (1 + delta_ij) / 20 on a tet and
 * integral L_i L_j dS = A (1 + delta_ij) / 12 on a triangle.
 */

/** Local node pairs of a tet's six edges, in the order tetEdge uses. */
export const TET_EDGE_NODES: ReadonlyArray<readonly [number, number]> = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];

/** Local node pairs of a triangle's three edges. */
export const TRIANGLE_EDGE_NODES: ReadonlyArray<readonly [number, number]> = [[0, 1], [0, 2], [1, 2]];

export interface EdgeTable {
  /** Node pairs, lower id first: edge k runs from edges[2k] to edges[2k + 1]. */
  edges: Int32Array;
  /** Six edge ids per tet, in TET_EDGE_NODES order. */
  tetEdge: Int32Array;
  /** +1 where the tet's local direction (first node to second) is the edge's global direction, -1 where it is reversed. */
  tetEdgeSign: Int8Array;
}

/**
 * Open-addressing map from an unordered node pair to an edge id. Keys are
 * low * nodeCount + high, exact as doubles up to 2^53 (nodeCount below ~9e7).
 */
export class EdgeIndex {
  private readonly keys: Float64Array;
  private readonly values: Int32Array;
  private readonly mask: number;
  count = 0;
  readonly pairs: number[] = [];

  constructor(private readonly nodeCount: number, expectedEdges: number) {
    let size = 1;
    while (size < expectedEdges * 2) size <<= 1;
    this.keys = new Float64Array(size).fill(-1);
    this.values = new Int32Array(size);
    this.mask = size - 1;
  }

  private slot(key: number): number {
    // Multiplicative hash of the key's two halves; linear probing.
    let h = (Math.imul(key % 4294967296 | 0, 0x9e3779b1) ^ Math.imul(Math.floor(key / 4294967296) | 0, 0x85ebca6b)) & this.mask;
    while (this.keys[h] !== -1 && this.keys[h] !== key) h = (h + 1) & this.mask;
    return h;
  }

  /** The id of the edge between nodes a and b, or -1. */
  find(a: number, b: number): number {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const h = this.slot(lo * this.nodeCount + hi);
    return this.keys[h] === -1 ? -1 : this.values[h];
  }

  /** The id of the edge between a and b, added if new. */
  insert(a: number, b: number): number {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const key = lo * this.nodeCount + hi;
    const h = this.slot(key);
    if (this.keys[h] === key) return this.values[h];
    if (this.count * 2 >= this.keys.length) throw new Error('EdgeIndex is full: expectedEdges was too small');
    this.keys[h] = key;
    this.values[h] = this.count;
    this.pairs.push(lo, hi);
    return this.count++;
  }
}

/** Unique edges of a tet mesh and each tet's six edges with their orientation. */
export function tetEdges(nodeCount: number, tets: Int32Array): EdgeTable & { index: EdgeIndex } {
  const tetCount = tets.length / 4;
  // A tet mesh has about 1.2 edges per tet (7 per node); size for 7/6 of the edge slots.
  const index = new EdgeIndex(nodeCount, Math.max(16, Math.ceil(tetCount * 1.6) + nodeCount * 2));
  const tetEdge = new Int32Array(tetCount * 6);
  const tetEdgeSign = new Int8Array(tetCount * 6);
  for (let t = 0; t < tetCount; t++) {
    for (let k = 0; k < 6; k++) {
      const a = tets[4 * t + TET_EDGE_NODES[k][0]];
      const b = tets[4 * t + TET_EDGE_NODES[k][1]];
      tetEdge[6 * t + k] = index.insert(a, b);
      tetEdgeSign[6 * t + k] = a < b ? 1 : -1;
    }
  }
  return { edges: Int32Array.from(index.pairs), tetEdge, tetEdgeSign, index };
}

/** Barycentric gradients (4 x 3, row per node) and volume of a tet; positive orientation is not required. */
export function tetGeometry(nodes: Float64Array, tets: Int32Array, t: number, grad: Float64Array): number {
  const p = (k: number, c: number) => nodes[3 * tets[4 * t + k] + c];
  const x0 = p(0, 0), y0 = p(0, 1), z0 = p(0, 2);
  const ax = p(1, 0) - x0, ay = p(1, 1) - y0, az = p(1, 2) - z0;
  const bx = p(2, 0) - x0, by = p(2, 1) - y0, bz = p(2, 2) - z0;
  const cx = p(3, 0) - x0, cy = p(3, 1) - y0, cz = p(3, 2) - z0;
  // Rows of the inverse of [a b c] (columns) are grad L1, grad L2, grad L3.
  const det = ax * (by * cz - bz * cy) - bx * (ay * cz - az * cy) + cx * (ay * bz - az * by);
  if (det === 0) throw new Error(`tet ${t} is degenerate (zero volume)`);
  const inv = 1 / det;
  // grad L1 = (b x c) / det, grad L2 = (c x a) / det, grad L3 = (a x b) / det
  grad[3] = (by * cz - bz * cy) * inv; grad[4] = (bz * cx - bx * cz) * inv; grad[5] = (bx * cy - by * cx) * inv;
  grad[6] = (cy * az - cz * ay) * inv; grad[7] = (cz * ax - cx * az) * inv; grad[8] = (cx * ay - cy * ax) * inv;
  grad[9] = (ay * bz - az * by) * inv; grad[10] = (az * bx - ax * bz) * inv; grad[11] = (ax * by - ay * bx) * inv;
  grad[0] = -(grad[3] + grad[6] + grad[9]);
  grad[1] = -(grad[4] + grad[7] + grad[10]);
  grad[2] = -(grad[5] + grad[8] + grad[11]);
  return Math.abs(det) / 6;
}

/**
 * Complex diagonal tensor: [xx re, xx im, yy re, yy im, zz re, zz im].
 * An isotropic value v is [v, 0, v, 0, v, 0] for a real v.
 */
export type DiagonalTensor = Float64Array;

export const isotropic = (re: number, im = 0): DiagonalTensor => Float64Array.of(re, im, re, im, re, im);

/**
 * Element matrices of one tet, 6 x 6 row-major, complex as separate re / im:
 * stiffness S = integral curl W_i . nu curl W_j and mass T = integral W_i . eps W_j,
 * in the tet's local edge directions (multiply by the edge signs to get global ones).
 */
export function tetMatrices(
  nodes: Float64Array, tets: Int32Array, t: number, nu: DiagonalTensor, eps: DiagonalTensor,
  sRe: Float64Array, sIm: Float64Array, tRe: Float64Array, tIm: Float64Array, scratch: Float64Array,
): number {
  const g = scratch; // 12: barycentric gradients
  const volume = tetGeometry(nodes, tets, t, g);
  const curl = new Float64Array(18); // 6 x 3: grad L_a x grad L_b (the factor 2 goes in below)
  for (let k = 0; k < 6; k++) {
    const a = 3 * TET_EDGE_NODES[k][0];
    const b = 3 * TET_EDGE_NODES[k][1];
    curl[3 * k] = g[a + 1] * g[b + 2] - g[a + 2] * g[b + 1];
    curl[3 * k + 1] = g[a + 2] * g[b] - g[a] * g[b + 2];
    curl[3 * k + 2] = g[a] * g[b + 1] - g[a + 1] * g[b];
  }
  // Weighted dot product of two 3-vectors through a complex diagonal tensor.
  const dotRe = (tensor: DiagonalTensor, u: Float64Array, i: number, v: Float64Array, j: number) =>
    tensor[0] * u[i] * v[j] + tensor[2] * u[i + 1] * v[j + 1] + tensor[4] * u[i + 2] * v[j + 2];
  const dotIm = (tensor: DiagonalTensor, u: Float64Array, i: number, v: Float64Array, j: number) =>
    tensor[1] * u[i] * v[j] + tensor[3] * u[i + 1] * v[j + 1] + tensor[5] * u[i + 2] * v[j + 2];
  const mLL = (i: number, j: number) => (volume * (i === j ? 2 : 1)) / 20;
  for (let p = 0; p < 6; p++) {
    const [a, b] = TET_EDGE_NODES[p];
    for (let q = p; q < 6; q++) {
      const [c, d] = TET_EDGE_NODES[q];
      const sr = 4 * volume * dotRe(nu, curl, 3 * p, curl, 3 * q);
      const si = 4 * volume * dotIm(nu, curl, 3 * p, curl, 3 * q);
      // (L_a g_b - L_b g_a) . eps (L_c g_d - L_d g_c)
      const tr = mLL(a, c) * dotRe(eps, g, 3 * b, g, 3 * d) - mLL(a, d) * dotRe(eps, g, 3 * b, g, 3 * c)
        - mLL(b, c) * dotRe(eps, g, 3 * a, g, 3 * d) + mLL(b, d) * dotRe(eps, g, 3 * a, g, 3 * c);
      const ti = mLL(a, c) * dotIm(eps, g, 3 * b, g, 3 * d) - mLL(a, d) * dotIm(eps, g, 3 * b, g, 3 * c)
        - mLL(b, c) * dotIm(eps, g, 3 * a, g, 3 * d) + mLL(b, d) * dotIm(eps, g, 3 * a, g, 3 * c);
      sRe[6 * p + q] = sRe[6 * q + p] = sr;
      sIm[6 * p + q] = sIm[6 * q + p] = si;
      tRe[6 * p + q] = tRe[6 * q + p] = tr;
      tIm[6 * p + q] = tIm[6 * q + p] = ti;
    }
  }
  return volume;
}

/**
 * The tangential mass matrix of a triangle, B_ij = integral over the face of
 * (n x W_i) . (n x W_j) dS, 3 x 3 row-major in TRIANGLE_EDGE_NODES order and
 * the triangle's local edge directions. On the face only the face's own three
 * edges have a tangential part, and it is the 2D Whitney function of the
 * triangle. Returns the area.
 */
export function triangleTangentialMass(nodes: Float64Array, a: number, b: number, c: number, out: Float64Array): number {
  const ux = nodes[3 * b] - nodes[3 * a], uy = nodes[3 * b + 1] - nodes[3 * a + 1], uz = nodes[3 * b + 2] - nodes[3 * a + 2];
  const vx = nodes[3 * c] - nodes[3 * a], vy = nodes[3 * c + 1] - nodes[3 * a + 1], vz = nodes[3 * c + 2] - nodes[3 * a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const twiceArea = Math.hypot(nx, ny, nz);
  if (twiceArea === 0) throw new Error('degenerate boundary triangle');
  const area = twiceArea / 2;
  // In-plane barycentric gradients: grad L_b = (n x (a - c))... computed as n^ x (opposite edge) / (2A).
  const inv = 1 / (twiceArea * twiceArea);
  const edgeVec = [
    [nodes[3 * c] - nodes[3 * b], nodes[3 * c + 1] - nodes[3 * b + 1], nodes[3 * c + 2] - nodes[3 * b + 2]], // opposite a
    [nodes[3 * a] - nodes[3 * c], nodes[3 * a + 1] - nodes[3 * c + 1], nodes[3 * a + 2] - nodes[3 * c + 2]], // opposite b
    [ux, uy, uz], // opposite c: from a to b
  ];
  // grad L_i = (N x e_i) / |N|^2 where N = u x v and e_i the edge opposite node i, counterclockwise.
  const g = edgeVec.map(([ex, ey, ez]) => [(ny * ez - nz * ey) * inv, (nz * ex - nx * ez) * inv, (nx * ey - ny * ex) * inv]);
  const dot = (i: number, j: number) => g[i][0] * g[j][0] + g[i][1] * g[j][1] + g[i][2] * g[j][2];
  const m = (i: number, j: number) => (area * (i === j ? 2 : 1)) / 12;
  for (let p = 0; p < 3; p++) {
    const [i, j] = TRIANGLE_EDGE_NODES[p];
    for (let q = p; q < 3; q++) {
      const [k, l] = TRIANGLE_EDGE_NODES[q];
      const v = m(i, k) * dot(j, l) - m(i, l) * dot(j, k) - m(j, k) * dot(i, l) + m(j, l) * dot(i, k);
      out[3 * p + q] = out[3 * q + p] = v;
    }
  }
  return area;
}

/**
 * integral over a triangle of W_i . t dS for its three edges (local directions),
 * t a unit vector: the coupling of each edge to a uniform sheet current along t.
 */
export function triangleTangentialLoad(nodes: Float64Array, a: number, b: number, c: number, t: [number, number, number], out: Float64Array): void {
  const ux = nodes[3 * b] - nodes[3 * a], uy = nodes[3 * b + 1] - nodes[3 * a + 1], uz = nodes[3 * b + 2] - nodes[3 * a + 2];
  const vx = nodes[3 * c] - nodes[3 * a], vy = nodes[3 * c + 1] - nodes[3 * a + 1], vz = nodes[3 * c + 2] - nodes[3 * a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const n2 = nx * nx + ny * ny + nz * nz;
  const area = Math.sqrt(n2) / 2;
  const edgeVec = [
    [nodes[3 * c] - nodes[3 * b], nodes[3 * c + 1] - nodes[3 * b + 1], nodes[3 * c + 2] - nodes[3 * b + 2]],
    [nodes[3 * a] - nodes[3 * c], nodes[3 * a + 1] - nodes[3 * c + 1], nodes[3 * a + 2] - nodes[3 * c + 2]],
    [ux, uy, uz],
  ];
  const gt = edgeVec.map(([ex, ey, ez]) => ((ny * ez - nz * ey) * t[0] + (nz * ex - nx * ez) * t[1] + (nx * ey - ny * ex) * t[2]) / n2);
  // integral L_i dS = A / 3, so integral (L_i g_j - L_j g_i) . t = A/3 (g_j.t - g_i.t)
  for (let p = 0; p < 3; p++) {
    const [i, j] = TRIANGLE_EDGE_NODES[p];
    out[p] = (area / 3) * (gt[j] - gt[i]);
  }
}

/** Symmetric 7-point rule on a triangle, degree 5 (Dunavant): barycentric (a, b, b) orbits and weights. */
const TRIANGLE_RULE: ReadonlyArray<readonly [number, number, number, number]> = (() => {
  const rule: Array<[number, number, number, number]> = [[1 / 3, 1 / 3, 1 / 3, 0.225]];
  const orbit = (a: number, w: number) => {
    const b = (1 - a) / 2;
    rule.push([a, b, b, w], [b, a, b, w], [b, b, a, w]);
  };
  orbit(0.059715871789770, 0.132394152788506);
  orbit(0.797426985353087, 0.125939180544827);
  return rule;
})();

/**
 * integral over a triangle of W_i . p dS for its three edges (local
 * directions) with p a vector field (a mode profile), by a degree-5 rule;
 * returns integral |p_t|^2 dS (tangential part) by the same rule.
 */
export function triangleProfileLoad(nodes: Float64Array, a: number, b: number, c: number, profile: (x: number, y: number, z: number) => [number, number, number], out: Float64Array): number {
  const ux = nodes[3 * b] - nodes[3 * a], uy = nodes[3 * b + 1] - nodes[3 * a + 1], uz = nodes[3 * b + 2] - nodes[3 * a + 2];
  const vx = nodes[3 * c] - nodes[3 * a], vy = nodes[3 * c + 1] - nodes[3 * a + 1], vz = nodes[3 * c + 2] - nodes[3 * a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const n2 = nx * nx + ny * ny + nz * nz;
  const area = Math.sqrt(n2) / 2;
  const edgeVec = [
    [nodes[3 * c] - nodes[3 * b], nodes[3 * c + 1] - nodes[3 * b + 1], nodes[3 * c + 2] - nodes[3 * b + 2]],
    [nodes[3 * a] - nodes[3 * c], nodes[3 * a + 1] - nodes[3 * c + 1], nodes[3 * a + 2] - nodes[3 * c + 2]],
    [ux, uy, uz],
  ];
  const g = edgeVec.map(([ex, ey, ez]) => [(ny * ez - nz * ey) / n2, (nz * ex - nx * ez) / n2, (nx * ey - ny * ex) / n2]);
  out.fill(0);
  let norm = 0;
  for (const [l0, l1, l2, w] of TRIANGLE_RULE) {
    const L = [l0, l1, l2];
    const x = l0 * nodes[3 * a] + l1 * nodes[3 * b] + l2 * nodes[3 * c];
    const y = l0 * nodes[3 * a + 1] + l1 * nodes[3 * b + 1] + l2 * nodes[3 * c + 1];
    const z = l0 * nodes[3 * a + 2] + l1 * nodes[3 * b + 2] + l2 * nodes[3 * c + 2];
    const p = profile(x, y, z);
    const pn = (p[0] * nx + p[1] * ny + p[2] * nz) / n2;
    const pt = [p[0] - pn * nx, p[1] - pn * ny, p[2] - pn * nz];
    norm += w * area * (pt[0] ** 2 + pt[1] ** 2 + pt[2] ** 2);
    for (let k = 0; k < 3; k++) {
      const [i, j] = TRIANGLE_EDGE_NODES[k];
      const wv = [0, 1, 2].map((d) => L[i] * g[j][d] - L[j] * g[i][d]);
      out[k] += w * area * (wv[0] * pt[0] + wv[1] * pt[1] + wv[2] * pt[2]);
    }
  }
  return norm;
}
