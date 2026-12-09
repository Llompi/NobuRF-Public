/**
 * Closed-cavity eigenproblem on tetrahedra with the hierarchical H(curl)
 * basis of basis.ts (order 1: Whitney; order 2: Whitney, grad(L_i L_j) per
 * edge and two functions per face):
 *
 *   K x = lambda M x,  K = int curl N_p . curl N_q,  M = int N_p . eps N_q,  lambda = k0^2 (1/mm^2).
 *
 * Every tetrahedron's nodes are put in increasing global id, so the basis
 * needs no orientation signs (basis.ts). The wall is found from the mesh
 * itself: a face used by one tetrahedron is a wall face, and every edge,
 * face and function on it is a perfect conductor (no unknown).
 *
 * Gradient deflation, as in eigenmode.ts for bricks: the discrete gradients
 * are spanned by the free vertex potentials L_v, whose gradient is
 * sum_u W_uv (so -1 on the Whitney unknown of an edge leaving v, +1 on one
 * entering it; edges run from the lower node id to the higher), and, at
 * order 2, by the free edge potentials L_i L_j, whose gradient is the
 * grad(L_i L_j) unknown itself. The projection v - G (G^T M G)^{-1} G^T M v
 * keeps the shift-invert Arnoldi off the lambda = 0 null space.
 *
 * Wall loss (losses.ts gives the derivation): Q_c = w mu0 k0^2 int eps' |E|^2 / (Rs int |n x curl E|^2 dS).
 * The wall current J = curl E x n comes from the residual of the wall
 * functions' rows, which were left out as PEC (the consistent-flux method of
 * line_section.ts, in 3D): by Green's identity, for a solution of
 * curl curl E = k0^2 eps E, row w of (K - lambda M) x is int N_w . J dS, the
 * boundary term the wall unknowns would have taken. J is then the tangential
 * field spanned by the wall functions' traces that has those moments (the
 * facet mass matrix G solved against the residual: G c = r), and
 * int |J|^2 dS = c^H G c = c^H r. Every integral is on the facets, the
 * cavity the elements solve, as the stored energy is; a curved wall's sag
 * then gives Q the same O(h^2) geometry error it gives the frequency. The
 * residual converges like the field energy; curl E sampled in the wall
 * tetrahedra (constant per tetrahedron at order 1) converged at order 1
 * only and read the loss 6 % high on a cylinder's TM010 at 6 rings
 * (tests/fem_tet_eigen.test.ts).
 */
import { evaluateBasis, TET_FACE_NODES, TET_RULE, tetBasis, tetMatricesOfOrder, TRIANGLE_RULE, type ElementOrder } from './basis';
import type { Vec3 } from './cavity_mesh';
import { isotropic, tetEdges, tetGeometry, TET_EDGE_NODES, type DiagonalTensor } from './nedelec_tet';
import { separatorNestedDissection } from './ordering';
import { cvec, multiply, toCsc, Triplets, type Csc, type CVec } from './sparse';
import { SupernodalLdl } from './supernodal';

const MU0 = 4e-7 * Math.PI;
const C0_MM_PER_S = 299_792_458e3;

export interface TetCavity {
  nodes: Float64Array;
  tets: Int32Array;
  order: ElementOrder;
  /** Relative permittivity of each tetrahedron (complex diagonal tensor, eps' - j eps''). */
  epsOf: (tet: number) => DiagonalTensor;
  /** Memory the supernodal factors may use (bytes). */
  memoryLimitBytes: number;
}

export interface TetEigenSystem {
  order: ElementOrder;
  nodes: Float64Array;
  /** Node ids per tetrahedron, increasing within each. */
  tets: Int32Array;
  k: Csc;
  m: Csc;
  /** Unknown of each tetrahedron's local function (tetBasis(order).count per tet), -1 on the wall. */
  tetDofs: Int32Array;
  /** Wall function of each tetrahedron's local function, -1 off the wall (the complement of tetDofs). */
  wallDofs: Int32Array;
  /** Wall functions: their count, positions (mm) and coupling to the unknowns, entry by entry (duplicates add): K and Re M. */
  wall: { count: number; x: Float64Array; y: Float64Array; z: Float64Array; row: Int32Array; col: Int32Array; k: Float64Array; m: Float64Array };
  /** Wall faces: owner tetrahedron and its local face (TET_FACE_NODES index). */
  wallTet: Int32Array;
  wallLocalFace: Int8Array;
  /** Position (mm) of each unknown, for the fill-reducing ordering. */
  x: Float64Array; y: Float64Array; z: Float64Array;
  ordering: Int32Array;
  deflate: (v: CVec) => CVec;
  factorize: (a: Csc, ordering: Int32Array) => SupernodalLdl;
  counts: { tets: number; nodes: number; edges: number; faces: number; wallFaces: number; unknowns: number; potentials: number };
}

/** Faces of the mesh: id of each tetrahedron's local face, and how many tetrahedra use each face. */
function tetFaces(tets: Int32Array): { tetFace: Int32Array; uses: Int32Array; count: number } {
  const tetCount = tets.length / 4;
  const key = (e: number) => { const t = e >> 2, f = TET_FACE_NODES[e & 3]; return [tets[4 * t + f[0]], tets[4 * t + f[1]], tets[4 * t + f[2]]]; };
  const order = Array.from({ length: 4 * tetCount }, (_, e) => e);
  const keys = new Int32Array(12 * tetCount);
  for (let e = 0; e < 4 * tetCount; e++) keys.set(key(e), 3 * e);
  order.sort((p, q) => keys[3 * p] - keys[3 * q] || keys[3 * p + 1] - keys[3 * q + 1] || keys[3 * p + 2] - keys[3 * q + 2]);
  const tetFace = new Int32Array(4 * tetCount);
  const uses: number[] = [];
  for (let s = 0; s < order.length; s++) {
    const e = order[s];
    const same = s > 0 && keys[3 * e] === keys[3 * order[s - 1]] && keys[3 * e + 1] === keys[3 * order[s - 1] + 1] && keys[3 * e + 2] === keys[3 * order[s - 1] + 2];
    if (!same) uses.push(0);
    tetFace[e] = uses.length - 1;
    uses[uses.length - 1]++;
  }
  if (uses.some((u) => u > 2)) throw new Error('tet mesh is not a manifold: a face is shared by more than two tetrahedra');
  return { tetFace, uses: Int32Array.from(uses), count: uses.length };
}

/** Column-compressed pattern of the unknowns coupled through some tetrahedron, rows sorted. */
function couplingPattern(n: number, tetDofs: Int32Array, perTet: number): { colStart: Int32Array; row: Int32Array } {
  const tetCount = tetDofs.length / perTet;
  // Tetrahedra of each unknown.
  const tetStart = new Int32Array(n + 1);
  for (let i = 0; i < tetDofs.length; i++) if (tetDofs[i] >= 0) tetStart[tetDofs[i] + 1]++;
  for (let d = 0; d < n; d++) tetStart[d + 1] += tetStart[d];
  const fill = tetStart.slice(0, n);
  const tetList = new Int32Array(tetStart[n]);
  for (let t = 0; t < tetCount; t++) for (let p = 0; p < perTet; p++) { const d = tetDofs[perTet * t + p]; if (d >= 0) tetList[fill[d]++] = t; }
  const mark = new Int32Array(n).fill(-1);
  const colStart = new Int32Array(n + 1);
  const rows: number[] = [];
  const column: number[] = [];
  for (let j = 0; j < n; j++) {
    column.length = 0;
    for (let s = tetStart[j]; s < tetStart[j + 1]; s++) {
      const t = tetList[s];
      for (let p = 0; p < perTet; p++) { const d = tetDofs[perTet * t + p]; if (d >= 0 && mark[d] !== j) { mark[d] = j; column.push(d); } }
    }
    column.sort((a, b) => a - b);
    for (const d of column) rows.push(d);
    colStart[j + 1] = rows.length;
  }
  return { colStart, row: Int32Array.from(rows) };
}

/** Position of row i in column j of a sorted pattern. */
function slot(colStart: Int32Array, row: Int32Array, i: number, j: number): number {
  let lo = colStart[j], hi = colStart[j + 1] - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (row[mid] === i) return mid;
    if (row[mid] < i) lo = mid + 1; else hi = mid - 1;
  }
  throw new Error(`pattern has no entry (${i}, ${j})`);
}

export function assembleTetEigen(cavity: TetCavity): TetEigenSystem {
  const { nodes, order } = cavity;
  const nodeCount = nodes.length / 3;
  const tetCount = cavity.tets.length / 4;
  const tets = new Int32Array(cavity.tets.length);
  for (let t = 0; t < tetCount; t++) tets.set(Array.from(cavity.tets.subarray(4 * t, 4 * t + 4)).sort((a, b) => a - b), 4 * t);
  const { edges, tetEdge } = tetEdges(nodeCount, tets);
  const edgeCount = edges.length / 2;
  const { tetFace, uses, count: faceCount } = tetFaces(tets);

  // Wall: faces used once; their nodes and edges.
  const wallFace = new Uint8Array(faceCount);
  const wallNode = new Uint8Array(nodeCount);
  const wallEdge = new Uint8Array(edgeCount);
  const wallTet: number[] = [];
  const wallLocalFace: number[] = [];
  const faceEdges = [[0, 1, 3], [0, 2, 4], [1, 2, 5], [3, 4, 5]]; // TET_EDGE_NODES indices of each TET_FACE_NODES face
  for (let t = 0; t < tetCount; t++) for (let f = 0; f < 4; f++) {
    if (uses[tetFace[4 * t + f]] !== 1) continue;
    wallFace[tetFace[4 * t + f]] = 1;
    for (const v of TET_FACE_NODES[f]) wallNode[tets[4 * t + v]] = 1;
    for (const e of faceEdges[f]) wallEdge[tetEdge[6 * t + e]] = 1;
    wallTet.push(t);
    wallLocalFace.push(f);
  }

  // Unknowns: Whitney per free edge, then (order 2) grad(L_i L_j) per free edge and two per free face.
  const whitneyDof = new Int32Array(edgeCount).fill(-1);
  const gradientDof = new Int32Array(edgeCount).fill(-1);
  const faceDof = new Int32Array(faceCount).fill(-1);
  const position: number[] = [];
  const edgeMid = (e: number, c: number) => (nodes[3 * edges[2 * e] + c] + nodes[3 * edges[2 * e + 1] + c]) / 2;
  let n = 0;
  for (let e = 0; e < edgeCount; e++) if (!wallEdge[e]) { whitneyDof[e] = n++; position.push(edgeMid(e, 0), edgeMid(e, 1), edgeMid(e, 2)); }
  if (order === 2) {
    for (let e = 0; e < edgeCount; e++) if (!wallEdge[e]) { gradientDof[e] = n++; position.push(edgeMid(e, 0), edgeMid(e, 1), edgeMid(e, 2)); }
    const faceCentroid = new Float64Array(3 * faceCount);
    for (let t = 0; t < tetCount; t++) for (let f = 0; f < 4; f++) {
      const id = tetFace[4 * t + f];
      for (let c = 0; c < 3; c++) faceCentroid[3 * id + c] = TET_FACE_NODES[f].reduce((s, v) => s + nodes[3 * tets[4 * t + v] + c], 0) / 3;
    }
    for (let f = 0; f < faceCount; f++) if (!wallFace[f]) {
      faceDof[f] = n;
      n += 2;
      for (let s = 0; s < 2; s++) position.push(faceCentroid[3 * f], faceCentroid[3 * f + 1], faceCentroid[3 * f + 2]);
    }
  }
  const basis = tetBasis(order);
  const perTet = basis.count;
  const tetDofs = new Int32Array(perTet * tetCount);
  for (let t = 0; t < tetCount; t++) basis.entities.forEach((ent, p) => {
    tetDofs[perTet * t + p] = ent.kind === 'whitney' ? whitneyDof[tetEdge[6 * t + ent.index]]
      : ent.kind === 'gradient' ? gradientDof[tetEdge[6 * t + ent.index]]
        : faceDof[tetFace[4 * t + ent.index]] < 0 ? -1 : faceDof[tetFace[4 * t + ent.index]] + ent.slot;
  });
  // Wall functions, numbered like the unknowns: Whitney per wall edge, then (order 2) gradient per wall edge and two per wall face.
  const wallWhitney = new Int32Array(edgeCount).fill(-1);
  const wallGradient = new Int32Array(edgeCount).fill(-1);
  const wallFaceDof = new Int32Array(faceCount).fill(-1);
  const wallPosition: number[] = [];
  let wallCount = 0;
  for (let e = 0; e < edgeCount; e++) if (wallEdge[e]) { wallWhitney[e] = wallCount++; wallPosition.push(edgeMid(e, 0), edgeMid(e, 1), edgeMid(e, 2)); }
  if (order === 2) {
    for (let e = 0; e < edgeCount; e++) if (wallEdge[e]) { wallGradient[e] = wallCount++; wallPosition.push(edgeMid(e, 0), edgeMid(e, 1), edgeMid(e, 2)); }
    for (let t = 0; t < wallTet.length; t++) {
      const f = tetFace[4 * wallTet[t] + wallLocalFace[t]];
      wallFaceDof[f] = wallCount;
      wallCount += 2;
      for (let s = 0; s < 2; s++) for (let c = 0; c < 3; c++) wallPosition.push(TET_FACE_NODES[wallLocalFace[t]].reduce((sum, v) => sum + nodes[3 * tets[4 * wallTet[t] + v] + c], 0) / 3);
    }
  }
  const wallDofs = new Int32Array(perTet * tetCount);
  for (let t = 0; t < tetCount; t++) basis.entities.forEach((ent, p) => {
    wallDofs[perTet * t + p] = ent.kind === 'whitney' ? wallWhitney[tetEdge[6 * t + ent.index]]
      : ent.kind === 'gradient' ? wallGradient[tetEdge[6 * t + ent.index]]
        : wallFaceDof[tetFace[4 * t + ent.index]] < 0 ? -1 : wallFaceDof[tetFace[4 * t + ent.index]] + ent.slot;
  });
  const wallRow: number[] = [], wallCol: number[] = [], wallK: number[] = [], wallM: number[] = [];

  // K and M on one pattern.
  const pattern = couplingPattern(n, tetDofs, perTet);
  const nnz = pattern.row.length;
  const k: Csc = { n, colStart: pattern.colStart, row: pattern.row, re: new Float64Array(nnz), im: new Float64Array(nnz) };
  const m: Csc = { n, colStart: pattern.colStart, row: pattern.row, re: new Float64Array(nnz), im: new Float64Array(nnz) };
  const grad = new Float64Array(12);
  const sRe = new Float64Array(perTet * perTet), sIm = new Float64Array(perTet * perTet), tRe = new Float64Array(perTet * perTet), tIm = new Float64Array(perTet * perTet);
  const nu = isotropic(1);
  // Potentials for the deflation: free vertices, then (order 2) free edges. Local potentials: 4 vertices, 6 edges.
  const vertexPotential = new Int32Array(nodeCount).fill(-1);
  const edgePotential = new Int32Array(edgeCount).fill(-1);
  const potentialPosition: number[] = [];
  let potentials = 0;
  for (let v = 0; v < nodeCount; v++) if (!wallNode[v]) { vertexPotential[v] = potentials++; potentialPosition.push(nodes[3 * v], nodes[3 * v + 1], nodes[3 * v + 2]); }
  if (order === 2) for (let e = 0; e < edgeCount; e++) if (!wallEdge[e]) { edgePotential[e] = potentials++; potentialPosition.push(edgeMid(e, 0), edgeMid(e, 1), edgeMid(e, 2)); }
  const localPotentials = order === 2 ? 10 : 4;
  // Local gradient matrix: local function p x local potential c.
  const localGradient = new Float64Array(perTet * localPotentials);
  basis.entities.forEach((ent, p) => {
    const [i, j] = TET_EDGE_NODES[ent.index];
    if (ent.kind === 'whitney') { localGradient[localPotentials * p + i] = -1; localGradient[localPotentials * p + j] = 1; }
    else if (ent.kind === 'gradient') localGradient[localPotentials * p + 4 + ent.index] = 1;
  });
  const laplacian = new Triplets(potentials);
  const potentialOf = new Int32Array(localPotentials);
  for (let t = 0; t < tetCount; t++) {
    const volume = tetGeometry(nodes, tets, t, grad);
    const eps = cavity.epsOf(t);
    tetMatricesOfOrder(order, grad, volume, nu, eps, sRe, sIm, tRe, tIm);
    for (let q = 0; q < perTet; q++) {
      const dq = tetDofs[perTet * t + q];
      if (dq < 0) continue;
      for (let p = 0; p < perTet; p++) {
        const dp = tetDofs[perTet * t + p];
        if (dp < 0) continue;
        const at = slot(pattern.colStart, pattern.row, dp, dq);
        k.re[at] += sRe[perTet * p + q]; k.im[at] += sIm[perTet * p + q];
        m.re[at] += tRe[perTet * p + q]; m.im[at] += tIm[perTet * p + q];
      }
      for (let p = 0; p < perTet; p++) {
        const wp = wallDofs[perTet * t + p];
        if (wp < 0) continue;
        wallRow.push(wp); wallCol.push(dq); wallK.push(sRe[perTet * p + q]); wallM.push(tRe[perTet * p + q]);
      }
    }
    for (let v = 0; v < 4; v++) potentialOf[v] = vertexPotential[tets[4 * t + v]];
    if (order === 2) for (let e = 0; e < 6; e++) potentialOf[4 + e] = edgePotential[tetEdge[6 * t + e]];
    // G^T T G over the free functions and free potentials (a wall function's row of G only touches wall potentials).
    for (let r = 0; r < localPotentials; r++) {
      if (potentialOf[r] < 0) continue;
      for (let c = 0; c < localPotentials; c++) {
        if (potentialOf[c] < 0) continue;
        let re = 0, im = 0;
        for (let p = 0; p < perTet; p++) {
          const gp = localGradient[localPotentials * p + r];
          if (gp === 0) continue;
          for (let q = 0; q < perTet; q++) {
            const gq = localGradient[localPotentials * q + c];
            if (gq === 0) continue;
            re += gp * tRe[perTet * p + q] * gq;
            im += gp * tIm[perTet * p + q] * gq;
          }
        }
        laplacian.add(potentialOf[r], potentialOf[c], re, im);
      }
    }
  }

  // Global G as (head, tail) potentials per unknown, weight 1.
  const head = new Int32Array(n).fill(-1), tail = new Int32Array(n).fill(-1);
  for (let e = 0; e < edgeCount; e++) {
    if (whitneyDof[e] >= 0) { head[whitneyDof[e]] = vertexPotential[edges[2 * e + 1]]; tail[whitneyDof[e]] = vertexPotential[edges[2 * e]]; }
    if (gradientDof[e] >= 0) head[gradientDof[e]] = edgePotential[e];
  }
  const memoryLimitBytes = cavity.memoryLimitBytes;
  const factorize = (a: Csc, ordering: Int32Array) => new SupernodalLdl(a, ordering, { memoryLimitBytes });
  const pp = Float64Array.from(potentialPosition);
  const coordinate = (array: Float64Array, c: number) => Float64Array.from({ length: array.length / 3 }, (_, i) => array[3 * i + c]);
  const laplacianCsc = toCsc(laplacian);
  const laplacianFactor = factorize(laplacianCsc, separatorNestedDissection(laplacianCsc, coordinate(pp, 0), coordinate(pp, 1), coordinate(pp, 2)));
  const deflate = (v: CVec): CVec => {
    const mv = multiply(m, v);
    const rhs = cvec(potentials);
    for (let d = 0; d < n; d++) {
      if (head[d] >= 0) { rhs.re[head[d]] += mv.re[d]; rhs.im[head[d]] += mv.im[d]; }
      if (tail[d] >= 0) { rhs.re[tail[d]] -= mv.re[d]; rhs.im[tail[d]] -= mv.im[d]; }
    }
    const phi = laplacianFactor.solveRefined(rhs, 1e-12);
    const out = cvec(n);
    for (let d = 0; d < n; d++) {
      let gr = 0, gi = 0;
      if (tail[d] >= 0) { gr -= phi.re[tail[d]]; gi -= phi.im[tail[d]]; }
      if (head[d] >= 0) { gr += phi.re[head[d]]; gi += phi.im[head[d]]; }
      out.re[d] = v.re[d] - gr;
      out.im[d] = v.im[d] - gi;
    }
    return out;
  };
  const pos = Float64Array.from(position);
  const x = coordinate(pos, 0), y = coordinate(pos, 1), z = coordinate(pos, 2);
  return {
    order, nodes, tets, k, m, tetDofs, wallDofs,
    wall: {
      count: wallCount, x: coordinate(Float64Array.from(wallPosition), 0), y: coordinate(Float64Array.from(wallPosition), 1), z: coordinate(Float64Array.from(wallPosition), 2),
      row: Int32Array.from(wallRow), col: Int32Array.from(wallCol), k: Float64Array.from(wallK), m: Float64Array.from(wallM),
    },
    wallTet: Int32Array.from(wallTet), wallLocalFace: Int8Array.from(wallLocalFace),
    x, y, z, ordering: separatorNestedDissection(k, x, y, z), deflate, factorize,
    counts: { tets: tetCount, nodes: nodeCount, edges: edgeCount, faces: faceCount, wallFaces: wallTet.length, unknowns: n, potentials },
  };
}

/** Re(x^H A x) with A's real part (re) or imaginary part (im) only; real for a symmetric A. */
export function realForm(a: Csc, part: 're' | 'im', x: CVec): number {
  const values = part === 're' ? a.re : a.im;
  let s = 0;
  for (let j = 0; j < a.n; j++) for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) {
    const i = a.row[p];
    s += values[p] * (x.re[i] * x.re[j] + x.im[i] * x.im[j]);
  }
  return s;
}

/** Coefficients of tetrahedron t's local functions in the eigenvector x (0 on the wall). */
function localCoefficients(sys: TetEigenSystem, t: number, x: CVec, re: Float64Array, im: Float64Array): void {
  const perTet = re.length;
  for (let p = 0; p < perTet; p++) {
    const d = sys.tetDofs[perTet * t + p];
    re[p] = d >= 0 ? x.re[d] : 0;
    im[p] = d >= 0 ? x.im[d] : 0;
  }
}

/**
 * int |n x curl E|^2 dS over the wall facets for an eigenpair (lambda: real
 * part, 1/mm^2), from the wall functions' residual (see module comment).
 */
export function wallCurlIntegral(sys: TetEigenSystem, x: CVec, lambda: number): number {
  const { wall, nodes, tets } = sys;
  // Residual of the wall rows: r_w = sum (K - lambda Re M)_wq x_q = int N_w . J dS.
  const r = cvec(wall.count);
  for (let s = 0; s < wall.row.length; s++) {
    const a = wall.k[s] - lambda * wall.m[s];
    r.re[wall.row[s]] += a * x.re[wall.col[s]];
    r.im[wall.row[s]] += a * x.im[wall.col[s]];
  }
  // Facet mass of the wall functions' tangential traces.
  const basis = tetBasis(sys.order);
  const perTet = basis.count;
  const mass = new Triplets(wall.count);
  const grad = new Float64Array(12), value = new Float64Array(3 * perTet), trace = new Float64Array(3 * perTet);
  const L = new Float64Array(4);
  const ids: number[] = [];
  for (let w = 0; w < sys.wallTet.length; w++) {
    const t = sys.wallTet[w];
    const face = TET_FACE_NODES[sys.wallLocalFace[w]];
    tetGeometry(nodes, tets, t, grad);
    const P = (v: number, c: number) => nodes[3 * tets[4 * t + v] + c];
    const u = [0, 1, 2].map((c) => P(face[1], c) - P(face[0], c));
    const v = [0, 1, 2].map((c) => P(face[2], c) - P(face[0], c));
    let nf: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const twiceArea = Math.hypot(...nf);
    nf = nf.map((c) => c / twiceArea) as Vec3;
    const opposite = 6 - face[0] - face[1] - face[2];
    if (nf[0] * (P(opposite, 0) - P(face[0], 0)) + nf[1] * (P(opposite, 1) - P(face[0], 1)) + nf[2] * (P(opposite, 2) - P(face[0], 2)) > 0) nf = nf.map((c) => -c) as Vec3;
    ids.length = 0;
    for (let p = 0; p < perTet; p++) if (sys.wallDofs[perTet * t + p] >= 0) ids.push(p);
    for (const [l0, l1, l2, weight] of TRIANGLE_RULE) {
      L.fill(0);
      L[face[0]] = l0; L[face[1]] = l1; L[face[2]] = l2;
      evaluateBasis(basis, L, grad, value);
      for (const p of ids) {
        const along = value[3 * p] * nf[0] + value[3 * p + 1] * nf[1] + value[3 * p + 2] * nf[2];
        for (let c = 0; c < 3; c++) trace[3 * p + c] = value[3 * p + c] - along * nf[c];
      }
      const dS = (weight * twiceArea) / 2;
      for (const p of ids) for (const q of ids) {
        const dot = trace[3 * p] * trace[3 * q] + trace[3 * p + 1] * trace[3 * q + 1] + trace[3 * p + 2] * trace[3 * q + 2];
        const [wp, wq] = [sys.wallDofs[perTet * t + p], sys.wallDofs[perTet * t + q]];
        mass.add(wp, wq, dS * dot);
      }
    }
  }
  const massCsc = toCsc(mass);
  const c = sys.factorize(massCsc, separatorNestedDissection(massCsc, wall.x, wall.y, wall.z)).solveRefined(r, 1e-12);
  let total = 0;
  for (let d = 0; d < wall.count; d++) total += c.re[d] * r.re[d] + c.im[d] * r.im[d];
  return total;
}

/** Q from wall loss at surface resistance rsOhm, for an eigenpair (lambda real part in 1/mm^2). */
export function conductorQTet(sys: TetEigenSystem, x: CVec, lambda: number, rsOhm: number): number {
  const k0 = Math.sqrt(lambda);
  const omega = k0 * C0_MM_PER_S;
  const stored = realForm(sys.m, 're', x);
  // w mu0 [ohm/m] k0^2 [1/mm^2] stored [mm^3] / (Rs [ohm] wall [mm^0]): one mm left over, so * 1e-3 to metres.
  return (omega * MU0 * lambda * stored * 1e-3) / (rsOhm * wallCurlIntegral(sys, x, lambda));
}

/** Q from dielectric loss: int eps' |E|^2 / int eps'' |E|^2 (M holds eps' - j eps''); Infinity without loss. */
export function dielectricQTet(sys: TetEigenSystem, x: CVec): number {
  const lossy = -realForm(sys.m, 'im', x);
  return lossy > 0 ? realForm(sys.m, 're', x) / lossy : Infinity;
}

/** Share of int |E|^2 in the component along `axis` (0 x, 1 y, 2 z), by the tet quadrature rule. */
export function axisShare(sys: TetEigenSystem, x: CVec, axis: number): number {
  const basis = tetBasis(sys.order);
  const perTet = basis.count;
  const grad = new Float64Array(12), values = new Float64Array(3 * perTet), re = new Float64Array(perTet), im = new Float64Array(perTet);
  let on = 0, all = 0;
  for (let t = 0; t < sys.tets.length / 4; t++) {
    const volume = tetGeometry(sys.nodes, sys.tets, t, grad);
    localCoefficients(sys, t, x, re, im);
    for (const [l0, l1, l2, l3, weight] of TET_RULE) {
      evaluateBasis(basis, [l0, l1, l2, l3], grad, values);
      for (let c = 0; c < 3; c++) {
        let er = 0, ei = 0;
        for (let q = 0; q < perTet; q++) { er += re[q] * values[3 * q + c]; ei += im[q] * values[3 * q + c]; }
        const w = weight * volume * (er * er + ei * ei);
        all += w;
        if (c === axis) on += w;
      }
    }
  }
  return on / all;
}
