/**
 * Hierarchical H(curl) bases on tetrahedra and triangles, first and second
 * order (Nedelec first kind), written as polynomials in the barycentric
 * coordinates L so that every element integral is exact.
 *
 * A function is a sum of terms c L^alpha grad L_g. With the element's nodes
 * in increasing global id (the caller sorts them), every function is the same
 * on both sides of a shared edge or face, so no orientation signs are needed:
 *
 *   order 1 (6 per tet, 3 per triangle): Whitney W_ij = L_i grad L_j - L_j grad L_i per edge (i < j).
 *   order 2 (20 per tet, 8 per triangle): also G_ij = grad(L_i L_j) per edge
 *     and, per face (a < b < c), L_c W_ab and L_a W_bc (J. P. Webb,
 *     "Hierarchal vector basis functions of arbitrary order for triangular
 *     and tetrahedral finite elements", IEEE TAP 47 (1999) 1244).
 *
 * Only W_ij has a nonzero line integral along an edge (1 along i -> j), so a
 * lumped port's voltage reads the Whitney unknowns alone at either order.
 *
 * Integrals: over a tet, integral L^alpha dV = 6 V alpha! / (|alpha| + 3)!;
 * over a triangle, integral L^alpha dA = 2 A alpha! / (|alpha| + 2)!.
 */
import { TET_EDGE_NODES, TRIANGLE_EDGE_NODES, type DiagonalTensor } from './nedelec_tet';

export type ElementOrder = 1 | 2;

/** c * prod L_i^e[i] * grad L_g */
interface Term { c: number; e: number[]; g: number }

/** Local faces of a tet, nodes increasing (so in global order when the tet's nodes are sorted). */
export const TET_FACE_NODES: ReadonlyArray<readonly [number, number, number]> = [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]];

/** What a local function belongs to: an edge (W or G) or a face (slot 0 or 1). */
export interface LocalEntity { kind: 'whitney' | 'gradient' | 'face'; index: number; slot: number }

export interface ElementBasis {
  order: ElementOrder;
  /** Local functions per element. */
  count: number;
  entities: LocalEntity[];
  terms: Term[][];
}

const unit = (dim: number, i: number, j = -1, k = -1) => Array.from({ length: dim }, (_, n) => (n === i ? 1 : 0) + (n === j ? 1 : 0) + (n === k ? 1 : 0));

function buildBasis(dim: 3 | 4, order: ElementOrder): ElementBasis {
  const edgeNodes = dim === 4 ? TET_EDGE_NODES : TRIANGLE_EDGE_NODES;
  const faceNodes: ReadonlyArray<readonly [number, number, number]> = dim === 4 ? TET_FACE_NODES : [[0, 1, 2]];
  const terms: Term[][] = [];
  const entities: LocalEntity[] = [];
  edgeNodes.forEach(([i, j], k) => {
    terms.push([{ c: 1, e: unit(dim, i), g: j }, { c: -1, e: unit(dim, j), g: i }]);
    entities.push({ kind: 'whitney', index: k, slot: 0 });
  });
  if (order === 2) {
    edgeNodes.forEach(([i, j], k) => {
      terms.push([{ c: 1, e: unit(dim, i), g: j }, { c: 1, e: unit(dim, j), g: i }]);
      entities.push({ kind: 'gradient', index: k, slot: 0 });
    });
    faceNodes.forEach(([a, b, c], f) => {
      // L_c W_ab and L_a W_bc
      terms.push([{ c: 1, e: unit(dim, a, c), g: b }, { c: -1, e: unit(dim, b, c), g: a }]);
      terms.push([{ c: 1, e: unit(dim, a, b), g: c }, { c: -1, e: unit(dim, a, c), g: b }]);
      entities.push({ kind: 'face', index: f, slot: 0 }, { kind: 'face', index: f, slot: 1 });
    });
  }
  return { order, count: terms.length, entities, terms };
}

const factorial = (n: number) => { let f = 1; for (let k = 2; k <= n; k++) f *= k; return f; };
/** integral of L^alpha over the simplex divided by its measure (V or A). */
function monomialMean(alpha: number[]): number {
  const dimension = alpha.length - 1;
  const total = alpha.reduce((s, a) => s + a, 0);
  return (factorial(dimension) * alpha.reduce((p, a) => p * factorial(a), 1)) / factorial(total + dimension);
}

/** Index of the pair (n, g), n < g, in the edge list of a simplex with `dim` nodes, with the sign of the swap. */
function pairIndex(dim: number, n: number, g: number): [number, number] {
  const edges = dim === 4 ? TET_EDGE_NODES : TRIANGLE_EDGE_NODES;
  const [a, b] = n < g ? [n, g] : [g, n];
  return [edges.findIndex(([i, j]) => i === a && j === b), n < g ? 1 : -1];
}

/**
 * Tables that turn per-element geometry into matrices:
 *   mass_pq = measure * sum_ab mass[(p n + q) 16 + 4a + b] (grad L_a . D grad L_b)
 *   stiff_pq = V * sum_PQ stiff[(p n + q) 36 + 6P + Q] (C_P . nu C_Q), C_P = grad L_n x grad L_g for edge P = (n, g).
 */
interface Tables { mass: Float64Array; stiff: Float64Array }

function buildTables(basis: ElementBasis, dim: 3 | 4): Tables {
  const n = basis.count;
  const d2 = dim * dim;
  const pairs = dim === 4 ? 6 : 3;
  const mass = new Float64Array(n * n * d2);
  for (let p = 0; p < n; p++) for (let q = 0; q < n; q++) {
    for (const s of basis.terms[p]) for (const t of basis.terms[q]) {
      mass[(p * n + q) * d2 + dim * s.g + t.g] += s.c * t.c * monomialMean(s.e.map((v, k) => v + t.e[k]));
    }
  }
  // curl(c L^e grad L_g) = c sum_m e_m L^(e - 1_m) grad L_m x grad L_g
  const curlTerms = basis.terms.map((terms) => {
    const out: Array<{ c: number; e: number[]; pair: number }> = [];
    for (const term of terms) for (let m = 0; m < dim; m++) {
      if (term.e[m] === 0 || m === term.g) continue;
      const [pair, sign] = pairIndex(dim, m, term.g);
      out.push({ c: sign * term.c * term.e[m], e: term.e.map((v, k) => (k === m ? v - 1 : v)), pair });
    }
    return out;
  });
  const stiff = new Float64Array(dim === 4 ? n * n * pairs * pairs : 0);
  if (dim === 4) {
    for (let p = 0; p < n; p++) for (let q = 0; q < n; q++) {
      for (const s of curlTerms[p]) for (const t of curlTerms[q]) {
        stiff[(p * n + q) * 36 + 6 * s.pair + t.pair] += s.c * t.c * monomialMean(s.e.map((v, k) => v + t.e[k]));
      }
    }
  }
  return { mass, stiff };
}

const cache = new Map<string, { basis: ElementBasis; tables: Tables }>();
function get(dim: 3 | 4, order: ElementOrder) {
  const key = `${dim}:${order}`;
  let entry = cache.get(key);
  if (!entry) {
    const basis = buildBasis(dim, order);
    entry = { basis, tables: buildTables(basis, dim) };
    cache.set(key, entry);
  }
  return entry;
}

export const tetBasis = (order: ElementOrder): ElementBasis => get(4, order).basis;
export const triangleBasis = (order: ElementOrder): ElementBasis => get(3, order).basis;

/**
 * Element matrices of a tet with nodes in increasing global id, n x n
 * row-major (n = 6 or 20): S = integral curl N_p . nu curl N_q, T = integral
 * N_p . eps N_q. `grad` holds the barycentric gradients (tetGeometry).
 */
export function tetMatricesOfOrder(
  order: ElementOrder, grad: Float64Array, volume: number, nu: DiagonalTensor, eps: DiagonalTensor,
  sRe: Float64Array, sIm: Float64Array, tRe: Float64Array, tIm: Float64Array,
): void {
  const { basis, tables } = get(4, order);
  const n = basis.count;
  // grad L_a . eps grad L_b (complex, 16) and C_P . nu C_Q (complex, 36)
  const gRe = new Float64Array(16), gIm = new Float64Array(16);
  for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
    let re = 0, im = 0;
    for (let c = 0; c < 3; c++) { const v = grad[3 * a + c] * grad[3 * b + c]; re += eps[2 * c] * v; im += eps[2 * c + 1] * v; }
    gRe[4 * a + b] = re; gIm[4 * a + b] = im;
  }
  const cross = new Float64Array(18);
  TET_EDGE_NODES.forEach(([i, j], k) => {
    const a = 3 * i, b = 3 * j;
    cross[3 * k] = grad[a + 1] * grad[b + 2] - grad[a + 2] * grad[b + 1];
    cross[3 * k + 1] = grad[a + 2] * grad[b] - grad[a] * grad[b + 2];
    cross[3 * k + 2] = grad[a] * grad[b + 1] - grad[a + 1] * grad[b];
  });
  const cRe = new Float64Array(36), cIm = new Float64Array(36);
  for (let P = 0; P < 6; P++) for (let Q = 0; Q < 6; Q++) {
    let re = 0, im = 0;
    for (let c = 0; c < 3; c++) { const v = cross[3 * P + c] * cross[3 * Q + c]; re += nu[2 * c] * v; im += nu[2 * c + 1] * v; }
    cRe[6 * P + Q] = re; cIm[6 * P + Q] = im;
  }
  const { mass, stiff } = tables;
  for (let p = 0; p < n; p++) for (let q = p; q < n; q++) {
    let mr = 0, mi = 0, sr = 0, si = 0;
    const mo = (p * n + q) * 16;
    for (let k = 0; k < 16; k++) { const w = mass[mo + k]; if (w !== 0) { mr += w * gRe[k]; mi += w * gIm[k]; } }
    const so = (p * n + q) * 36;
    for (let k = 0; k < 36; k++) { const w = stiff[so + k]; if (w !== 0) { sr += w * cRe[k]; si += w * cIm[k]; } }
    tRe[p * n + q] = tRe[q * n + p] = volume * mr;
    tIm[p * n + q] = tIm[q * n + p] = volume * mi;
    sRe[p * n + q] = sRe[q * n + p] = volume * sr;
    sIm[p * n + q] = sIm[q * n + p] = volume * si;
  }
}

/** In-plane barycentric gradients (3 x 3, row per node) of a triangle; returns its area. */
export function triangleGradients(nodes: Float64Array, a: number, b: number, c: number, grad: Float64Array): number {
  const p = [a, b, c];
  const ux = nodes[3 * b] - nodes[3 * a], uy = nodes[3 * b + 1] - nodes[3 * a + 1], uz = nodes[3 * b + 2] - nodes[3 * a + 2];
  const vx = nodes[3 * c] - nodes[3 * a], vy = nodes[3 * c + 1] - nodes[3 * a + 1], vz = nodes[3 * c + 2] - nodes[3 * a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const n2 = nx * nx + ny * ny + nz * nz;
  if (n2 === 0) throw new Error('degenerate boundary triangle');
  // grad L_i = (N x e_i) / |N|^2, e_i the edge opposite node i taken counterclockwise.
  for (let i = 0; i < 3; i++) {
    const from = p[(i + 1) % 3], to = p[(i + 2) % 3];
    const ex = nodes[3 * to] - nodes[3 * from], ey = nodes[3 * to + 1] - nodes[3 * from + 1], ez = nodes[3 * to + 2] - nodes[3 * from + 2];
    grad[3 * i] = (ny * ez - nz * ey) / n2;
    grad[3 * i + 1] = (nz * ex - nx * ez) / n2;
    grad[3 * i + 2] = (nx * ey - ny * ex) / n2;
  }
  return Math.sqrt(n2) / 2;
}

/**
 * Tangential mass matrix of a triangle with nodes in increasing global id,
 * B_pq = integral (n x N_p) . (n x N_q) dA, n x n row-major (n = 3 or 8).
 */
export function triangleMassOfOrder(order: ElementOrder, nodes: Float64Array, a: number, b: number, c: number, out: Float64Array): number {
  const { basis, tables } = get(3, order);
  const grad = new Float64Array(9);
  const area = triangleGradients(nodes, a, b, c, grad);
  const dots = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) dots[3 * i + j] = grad[3 * i] * grad[3 * j] + grad[3 * i + 1] * grad[3 * j + 1] + grad[3 * i + 2] * grad[3 * j + 2];
  const n = basis.count;
  for (let p = 0; p < n; p++) for (let q = p; q < n; q++) {
    let v = 0;
    const o = (p * n + q) * 9;
    for (let k = 0; k < 9; k++) v += tables.mass[o + k] * dots[k];
    out[p * n + q] = out[q * n + p] = area * v;
  }
  return area;
}

/** Values of every basis function at barycentric point L: out[3 p + c]. `grad` is 3 x dim (rows per node). */
export function evaluateBasis(basis: ElementBasis, L: ArrayLike<number>, grad: ArrayLike<number>, out: Float64Array): Float64Array {
  out.fill(0, 0, 3 * basis.count);
  basis.terms.forEach((terms, p) => {
    for (const { c, e, g } of terms) {
      let m = c;
      for (let k = 0; k < e.length; k++) if (e[k]) m *= L[k] ** e[k];
      out[3 * p] += m * grad[3 * g];
      out[3 * p + 1] += m * grad[3 * g + 1];
      out[3 * p + 2] += m * grad[3 * g + 2];
    }
  });
  return out;
}

/** Curl of every tet basis function at barycentric point L: out[3 p + c]. */
export function evaluateCurl(basis: ElementBasis, L: ArrayLike<number>, grad: ArrayLike<number>, out: Float64Array): Float64Array {
  out.fill(0, 0, 3 * basis.count);
  basis.terms.forEach((terms, p) => {
    for (const { c, e, g } of terms) for (let m = 0; m < 4; m++) {
      if (!e[m] || m === g) continue;
      let w = c * e[m];
      for (let k = 0; k < 4; k++) { const power = k === m ? e[k] - 1 : e[k]; if (power) w *= L[k] ** power; }
      const a = 3 * m, b = 3 * g;
      out[3 * p] += w * (grad[a + 1] * grad[b + 2] - grad[a + 2] * grad[b + 1]);
      out[3 * p + 1] += w * (grad[a + 2] * grad[b] - grad[a] * grad[b + 2]);
      out[3 * p + 2] += w * (grad[a] * grad[b + 1] - grad[a + 1] * grad[b]);
    }
  });
  return out;
}

/** Symmetric 7-point rule on a triangle, degree 5 (Dunavant): barycentric coordinates and weight. */
export const TRIANGLE_RULE: ReadonlyArray<readonly [number, number, number, number]> = (() => {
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
 * integral over a triangle (nodes in increasing global id) of N_p . p_t dA
 * for every basis function, with p a vector field, by the degree-5 rule;
 * returns integral |p_t|^2 dA by the same rule.
 */
export function triangleLoadOfOrder(order: ElementOrder, nodes: Float64Array, a: number, b: number, c: number, profile: (x: number, y: number, z: number) => [number, number, number], out: Float64Array): number {
  const basis = triangleBasis(order);
  const grad = new Float64Array(9);
  const area = triangleGradients(nodes, a, b, c, grad);
  const ux = nodes[3 * b] - nodes[3 * a], uy = nodes[3 * b + 1] - nodes[3 * a + 1], uz = nodes[3 * b + 2] - nodes[3 * a + 2];
  const vx = nodes[3 * c] - nodes[3 * a], vy = nodes[3 * c + 1] - nodes[3 * a + 1], vz = nodes[3 * c + 2] - nodes[3 * a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const n2 = nx * nx + ny * ny + nz * nz;
  const values = new Float64Array(3 * basis.count);
  out.fill(0, 0, basis.count);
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
    evaluateBasis(basis, L, grad, values);
    for (let k = 0; k < basis.count; k++) out[k] += w * area * (values[3 * k] * pt[0] + values[3 * k + 1] * pt[1] + values[3 * k + 2] * pt[2]);
  }
  return norm;
}

/**
 * Collapsed 3 x 3 x 3 Gauss rule on a tet, positive weights, exact for
 * polynomials of degree 3 (used for the error indicator, where an estimate
 * is enough): barycentric coordinates and weights summing to 1 (multiply by the volume).
 */
export const TET_RULE: ReadonlyArray<readonly [number, number, number, number, number]> = (() => {
  const g: Array<[number, number]> = [[-Math.sqrt(3 / 5), 5 / 9], [0, 8 / 9], [Math.sqrt(3 / 5), 5 / 9]];
  const rule: Array<[number, number, number, number, number]> = [];
  for (const [a, wa] of g) for (const [b, wb] of g) for (const [c, wc] of g) {
    const u = (a + 1) / 2, v = (b + 1) / 2, w = (c + 1) / 2;
    const x = u, y = (1 - u) * v, z = (1 - u) * (1 - v) * w;
    rule.push([1 - x - y - z, x, y, z, (wa * wb * wc * (1 - u) ** 2 * (1 - v) * 6) / 8]);
  }
  return rule;
})();
