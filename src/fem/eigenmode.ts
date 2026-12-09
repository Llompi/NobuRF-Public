/**
 * 3D eigenmodes by finite elements: resonant frequencies and Q of a closed
 * or open (PML-terminated) structure meshed by bricks (brick3d.ts).
 *
 * Solves curl (nu curl E) = k0^2 eps E, i.e. K x = lambda M x with
 * lambda = k0^2, for the modes nearest a target frequency, by shift-invert
 * Arnoldi (eigen.ts) on the sparse LDL^T of K - sigma M (sparse.ts).
 *
 * Spurious modes. Every discrete gradient is in the null space of K (curl of
 * a gradient is zero), so lambda = 0 has one copy per free mesh node, and
 * for a shift above twice the lowest modes those zeros are nearer the shift
 * than the modes wanted. Every physical mode is M-orthogonal to the
 * gradients (G^T M x = G^T K x / lambda = 0), and that subspace is invariant
 * under the shifted operator, so each Krylov vector is projected onto it:
 * v - G (G^T M G)^{-1} G^T M v, with G^T M G the eps-weighted nodal
 * Laplacian, factored once (gradientDeflation). A floating conductor adds a
 * constant potential on it that this misses; such pairs, and any left by
 * round-off, are dropped by their |lambda|.
 *
 * Loss. A complex eps (eps' - j eps'') or a PML makes lambda complex; with
 * the e^{jwt} convention a decaying mode has Im f > 0 and
 * Q = Re f / (2 Im f). Wall loss on a good conductor is a perturbation of the
 * lossless mode and lives in losses.ts.
 */
import { eigsNearShift } from './eigen';
import { assemble, brickOrdering, cellSize, edgeAt, edgeLength, elementMass, forEachCell, LOCAL_EDGE_ENDS, nodeId, type Assembled, type BrickModel } from './brick3d';
import { cdiv } from './complex';
import { cvec, LdlFactor, multiply, nestedDissection, toCsc, Triplets, type CVec } from './sparse';

/** Speed of light, mm/s (the mesh is in mm, so k0 is in 1/mm). */
export const C0_MM_PER_S = 299_792_458e3;

export const lambdaOfHz = (fHz: number) => (2 * Math.PI * fHz / C0_MM_PER_S) ** 2;

/** Complex frequency (Hz) of a complex lambda = k0^2: f = c sqrt(lambda) / 2 pi, the root with Re f >= 0. */
export function frequencyOfLambda(lambda: readonly [number, number]): [number, number] {
  const [re, im] = lambda;
  const r = Math.hypot(re, im);
  let sr = Math.sqrt(Math.max(0, (r + re) / 2));
  let si = Math.sign(im) * Math.sqrt(Math.max(0, (r - re) / 2));
  if (sr < 0) [sr, si] = [-sr, -si];
  const scale = C0_MM_PER_S / (2 * Math.PI);
  return [sr * scale, si * scale];
}

export interface EigenmodeOptions {
  /** How many modes nearest the target. */
  count: number;
  /** Target frequency (GHz): the modes returned are the ones nearest it. */
  nearGHz: number;
  /** Krylov space size (default 2 count + 30, which eigen.ts needs to keep degenerate pairs). */
  krylov?: number;
  /** Relative residual that counts as converged (default 1e-8). */
  tolerance?: number;
}

export interface Eigenmode {
  /** Resonant frequency, Re f (GHz). */
  fGHz: number;
  /** Im f (GHz); positive for a mode that decays in time. */
  fImGHz: number;
  /** Re f / (2 Im f) from the complex frequency: material and radiation loss. Infinity for a lossless mode. */
  q: number;
  /** k0^2 in 1/mm^2. */
  lambda: [number, number];
  /** Relative residual |K x - lambda M x| / (|K x| + |lambda| |M x|). */
  residual: number;
  /** Tangential E on every global edge (0 on PEC edges), scaled so the largest is 1 and real. */
  field: CVec;
}

export interface EigenmodeResult {
  modes: Eigenmode[];
  /** Pairs dropped as discrete gradients (lambda ~ 0). */
  spurious: number;
  unknowns: number;
  assembled: Assembled;
  seconds: { assemble: number; solve: number };
}

/** |lambda| below this fraction of the shift is a gradient (the null space of curl), not a mode. */
const NULL_SPACE_FRACTION = 1e-5;

/**
 * |Im f| at or below this fraction of Re f is round-off on a lossless mode (Q would read near
 * 1e13), so the mode is reported lossless. At or below, so that Im f = Re f = 0 counts too.
 */
const LOSSLESS_IM_FRACTION = 1e-13;

/** The modes of `model` nearest options.nearGHz, nearest first. */
export function solveEigenmodes(model: BrickModel, options: EigenmodeOptions): EigenmodeResult {
  if (!(options.nearGHz > 0)) throw new Error(`eigenmode target must be above 0 GHz, got ${options.nearGHz}`);
  if (!(Number.isInteger(options.count) && options.count >= 1)) throw new Error(`eigenmode count must be a whole number of at least 1, got ${options.count}`);
  const krylov = options.krylov ?? 2 * options.count + 30;
  if (!(Number.isInteger(krylov) && krylov > options.count)) throw new Error(`eigenmode Krylov size must be a whole number above the mode count ${options.count}, got ${krylov}`);
  const tolerance = options.tolerance ?? 1e-8;
  if (!(tolerance > 0 && tolerance < 1)) throw new Error(`eigenmode tolerance is a relative residual and must be between 0 and 1, got ${tolerance}`);
  const t0 = performance.now();
  const assembled = assemble(model);
  const t1 = performance.now();
  const sigma = lambdaOfHz(options.nearGHz * 1e9);
  const pairs = eigsNearShift(assembled.k, assembled.m, {
    count: options.count,
    sigma,
    x: assembled.x,
    y: assembled.y,
    z: assembled.z,
    krylov,
    tolerance,
    deflate: gradientDeflation(model, assembled),
    ordering: brickOrdering(assembled),
  });
  const t2 = performance.now();
  const modes: Eigenmode[] = [];
  let spurious = 0;
  for (const pair of pairs) {
    if (Math.hypot(pair.lambda[0], pair.lambda[1]) < NULL_SPACE_FRACTION * sigma) {
      spurious++;
      continue;
    }
    const [fr, fi] = frequencyOfLambda(pair.lambda);
    modes.push({
      fGHz: fr / 1e9,
      fImGHz: fi / 1e9,
      q: Math.abs(fi) <= LOSSLESS_IM_FRACTION * fr ? Infinity : fr / (2 * fi),
      lambda: [pair.lambda[0], pair.lambda[1]],
      residual: pair.residual,
      field: edgeField(assembled, pair.x),
    });
  }
  return { modes, spurious, unknowns: assembled.k.n, assembled, seconds: { assemble: (t1 - t0) / 1e3, solve: (t2 - t1) / 1e3 } };
}

/** An eigenvector on the global edges, scaled so its largest entry is 1 + 0j. */
export function edgeField(assembled: Assembled, x: CVec): CVec {
  const out = cvec(assembled.layout.edges);
  let peak = 0;
  let at = 0;
  for (let d = 0; d < x.re.length; d++) {
    const a = Math.hypot(x.re[d], x.im[d]);
    if (a > peak) [peak, at] = [a, d];
  }
  if (peak === 0) return out;
  // Divide by the peak entry: the largest becomes exactly 1.
  const [pr, pi] = [x.re[at], x.im[at]];
  for (let d = 0; d < x.re.length; d++) {
    const e = assembled.edgeOfDof[d];
    [out.re[e], out.im[e]] = cdiv(x.re[d], x.im[d], pr, pi);
  }
  return out;
}

/**
 * Discrete gradient G (free edges x free nodes): (grad phi) on an edge is the
 * difference of phi at its ends over its length, the same scaling as the
 * unknowns (tangential E, not its line integral). A node is free when all
 * its edges are: a node on PEC holds phi = 0. Each row of G is +1 / length at
 * the edge's head and -1 / length at its tail, so G is kept as those two
 * nodes and 1 / length per unknown rather than as a general sparse matrix.
 */
export interface DiscreteGradient {
  /** Free node at the + end (head) and the - end (tail) of each unknown's edge; -1 where that node is on PEC. */
  head: Int32Array;
  tail: Int32Array;
  /** 1 / edge length (1/mm) per unknown. */
  inverseLength: Float64Array;
  /** Free node number of each global node (nodeId), -1 on PEC. */
  nodeOf: Int32Array;
  /** Coordinates (mm) of each free node, for the fill-reducing ordering of G^T M G. */
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
}

export function gradientMatrix(assembled: Assembled, mesh: BrickModel['mesh']): DiscreteGradient {
  const { layout, dofOfEdge, edgeOfDof } = assembled;
  const { nx, ny, nz } = layout;
  // A node is on PEC when any edge at it is: mark both ends of every PEC edge.
  const onPec = new Uint8Array(nx * ny * nz);
  for (let e = 0; e < layout.edges; e++) {
    if (dofOfEdge[e] >= 0) continue;
    const { axis, i, j, k } = edgeAt(layout, e);
    onPec[nodeId(layout, i, j, k)] = 1;
    onPec[nodeId(layout, i + (axis === 0 ? 1 : 0), j + (axis === 1 ? 1 : 0), k + (axis === 2 ? 1 : 0))] = 1;
  }
  const nodeOf = new Int32Array(nx * ny * nz).fill(-1);
  const coords: number[][] = [[], [], []];
  let freeNodes = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const node = nodeId(layout, i, j, k);
    if (onPec[node]) continue;
    nodeOf[node] = freeNodes++;
    coords[0].push(mesh.x[i]); coords[1].push(mesh.y[j]); coords[2].push(mesh.z[k]);
  }
  const unknowns = edgeOfDof.length;
  const head = new Int32Array(unknowns);
  const tail = new Int32Array(unknowns);
  const inverseLength = new Float64Array(unknowns);
  for (let d = 0; d < unknowns; d++) {
    const { axis, i, j, k } = edgeAt(layout, edgeOfDof[d]);
    inverseLength[d] = 1 / edgeLength(mesh, axis, i, j, k);
    head[d] = nodeOf[nodeId(layout, i + (axis === 0 ? 1 : 0), j + (axis === 1 ? 1 : 0), k + (axis === 2 ? 1 : 0))];
    tail[d] = nodeOf[nodeId(layout, i, j, k)];
  }
  return { head, tail, inverseLength, nodeOf, x: Float64Array.from(coords[0]), y: Float64Array.from(coords[1]), z: Float64Array.from(coords[2]) };
}

/** G^T x: x over the unknowns (edges), the result over the free nodes. G is real, so each part is scaled alike. */
function multiplyGradientTransposed(gradient: DiscreteGradient, x: CVec): CVec {
  const { head, tail, inverseLength } = gradient;
  const y = cvec(gradient.x.length);
  for (let d = 0; d < head.length; d++) {
    const [wr, wi] = [inverseLength[d] * x.re[d], inverseLength[d] * x.im[d]];
    if (head[d] >= 0) { y.re[head[d]] += wr; y.im[head[d]] += wi; }
    if (tail[d] >= 0) { y.re[tail[d]] -= wr; y.im[tail[d]] -= wi; }
  }
  return y;
}

/** G phi: phi over the free nodes, the result over the unknowns. */
function multiplyGradient(gradient: DiscreteGradient, phi: CVec): CVec {
  const { head, tail, inverseLength } = gradient;
  const y = cvec(head.length);
  for (let d = 0; d < head.length; d++) {
    const w = inverseLength[d];
    // Tail first: it is the lower node number, the order a column-by-column product would add them in.
    if (tail[d] >= 0) { y.re[d] -= w * phi.re[tail[d]]; y.im[d] -= w * phi.im[tail[d]]; }
    if (head[d] >= 0) { y.re[d] += w * phi.re[head[d]]; y.im[d] += w * phi.im[head[d]]; }
  }
  return y;
}

/**
 * The projection v - G (G^T M G)^{-1} G^T M v, which removes the discrete
 * gradients from v (M-orthogonally). G^T M G is assembled cell by cell from
 * the element mass and the element gradient (12 edges x 8 corner nodes).
 */
export function gradientDeflation(model: BrickModel, assembled: Assembled): (v: CVec) => CVec {
  const { mesh } = model;
  const gradient = gradientMatrix(assembled, mesh);
  const { nodeOf } = gradient;
  const freeNodes = gradient.x.length;
  if (freeNodes === 0) return (v) => v;
  const n = assembled.k.n;
  const layout = assembled.layout;
  const laplacianTriplets = new Triplets(freeNodes);
  const elementMassMatrix = { mRe: new Float64Array(144), mIm: new Float64Array(144) };
  // Row s, column c: d(grad phi on local edge s) / d(phi at corner c).
  const elementGradient = new Float64Array(12 * 8);
  const corner = new Int32Array(8);
  const epsCell: Array<[number, number]> = [[0, 0], [0, 0], [0, 0]];
  forEachCell(layout, (ci, cj, ck, cell) => {
    for (let c = 0; c < 8; c++) corner[c] = nodeOf[nodeId(layout, ci + (c & 1), cj + ((c >> 1) & 1), ck + (c >> 2))];
    if (corner.every((v) => v < 0)) return;
    const size = cellSize(mesh, ci, cj, ck);
    for (let ax = 0; ax < 3; ax++) { epsCell[ax][0] = model.eps.re[ax][cell]; epsCell[ax][1] = model.eps.im[ax][cell]; }
    elementMass(size[0], size[1], size[2], epsCell, elementMassMatrix);
    elementGradient.fill(0);
    for (let s = 0; s < 12; s++) {
      const [from, to] = LOCAL_EDGE_ENDS[s];
      elementGradient[8 * s + to] = 1 / size[s >> 2];
      elementGradient[8 * s + from] = -1 / size[s >> 2];
    }
    for (let r = 0; r < 8; r++) {
      if (corner[r] < 0) continue;
      for (let cc = 0; cc < 8; cc++) {
        if (corner[cc] < 0) continue;
        let sr = 0;
        let si = 0;
        for (let s1 = 0; s1 < 12; s1++) {
          const gr = elementGradient[8 * s1 + r];
          if (gr === 0) continue;
          for (let s2 = 0; s2 < 12; s2++) {
            const gc = elementGradient[8 * s2 + cc];
            if (gc === 0) continue;
            sr += gr * elementMassMatrix.mRe[12 * s1 + s2] * gc;
            si += gr * elementMassMatrix.mIm[12 * s1 + s2] * gc;
          }
        }
        laplacianTriplets.add(corner[r], corner[cc], sr, si);
      }
    }
  });
  const laplacian = toCsc(laplacianTriplets);
  const factor = new LdlFactor(laplacian, nestedDissection(laplacian, gradient.x, gradient.y, gradient.z));
  return (v) => {
    const rhs = multiplyGradientTransposed(gradient, multiply(assembled.m, v));
    const potential = factor.solveRefined(rhs, 1e-12);
    const grad = multiplyGradient(gradient, potential);
    const out = cvec(n);
    for (let d = 0; d < n; d++) {
      out.re[d] = v.re[d] - grad.re[d];
      out.im[d] = v.im[d] - grad.im[d];
    }
    return out;
  };
}
