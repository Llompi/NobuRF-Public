/**
 * Guided modes of a 2D cross section by the finite-element method: the
 * propagation constant beta and the fields of the modes travelling as
 * e^{-j beta z} along a uniform line or waveguide, at one frequency.
 *
 * Formulation (Lee, Sun and Cendes, IEEE T-MTT 39(8), 1991; Jin, "The
 * Finite Element Method in Electromagnetics", 3rd ed., section 8.4):
 * first-order Whitney edge elements for the transverse field e_t and
 * first-order nodal elements for u = E_z / (j beta). Testing
 * curl (1/mu_r) curl E - k0^2 eps_r E = 0 gives the pencil
 *
 *   [S_tt 0; 0 0] x = -beta^2 [B_tt B_tz; B_zt B_zz] x
 *   S_tt = (1/mu) (curl N, curl N) - k0^2 eps (N, N)
 *   B_tt = (1/mu) (N, N),  B_tz = (1/mu) (N, grad L),
 *   B_zz = (1/mu) (grad L, grad L) - k0^2 eps (L, L),
 *
 * complex symmetric when eps_r is complex (lossy). It is free of the
 * spurious modes of nodal vector elements. The modes with the largest
 * beta^2 lie just below k0^2 max(eps mu), so the eigensolver is shifted
 * there (sigma = -SHIFT_MARGIN k0^2 max(eps mu)).
 *
 * The mesh is any triangle mesh. Boundary conditions: an edge is PEC when it
 * is listed in pecEdges, or when it lies on the mesh boundary with both
 * nodes PEC; a node is PEC when pecNode says so. A boundary edge that is not
 * PEC is a magnetic wall (the natural condition). Thick conductors are holes
 * in the mesh, zero-thickness ones are pecEdges inside it.
 *
 * Units: lengths in mm, so k0 and beta are in rad/mm. The edge unknowns are
 * the line integral of E_t along the edge (volts), oriented from the lower
 * node id to the higher.
 *
 * Measured by tests/fem_modes.test.ts.
 */
import { eigsNearShift } from './eigen';
import { cvec, LdlFactor, multiply, nestedDissection, toCsc, Triplets, type Csc, type CVec } from './sparse';

/** Free-space wave impedance, ohm. */
export const ETA0 = 376.730313668;
const C0_MM_PER_S = 299_792_458e3;
const SHIFT_MARGIN = 1.1;
/** A pair whose backward error (eigsNearShift) is above this did not converge and is not returned (tests/fem_modes.test.ts). */
const UNCONVERGED_RESIDUAL = 1e-6;

type C = [number, number];

export interface TriMesh2d {
  xMm: Float64Array;
  yMm: Float64Array;
  /** Three node ids per triangle. */
  triangles: Int32Array;
  /** Relative permittivity per triangle, re + j im (im < 0 for a lossy material, e.g. eps_r (1 - j tan_delta)). */
  epsRe: Float64Array;
  epsIm: Float64Array;
  /** Relative permeability per triangle (real). */
  muR: Float64Array;
  /** 1 where the node is on a perfect conductor. */
  pecNode: Uint8Array;
  /** Node pairs of edges on a perfect conductor inside the mesh (zero-thickness strips). Boundary edges with both nodes PEC need not be listed. */
  pecEdges: Int32Array;
}

/** Per-triangle geometry and its edges in the global numbering. */
interface Element {
  area: number;
  /** grad L_i, i = 0..2: [gx, gy]. */
  grad: [number, number][];
  /** Global edge id and orientation sign of local edges (0,1), (1,2), (2,0). */
  edge: [number, number, number];
  sign: [number, number, number];
}

const LOCAL_EDGES: Array<[number, number]> = [[0, 1], [1, 2], [2, 0]];

export interface MeshTopology {
  /** Node pairs, low id first. */
  edges: Int32Array;
  elements: Element[];
  /** Global edge id of the node pair, or -1. */
  edgeOf(a: number, b: number): number;
  /** Unknown index of each edge (-1 when PEC), then of each node (-1 when PEC). */
  edgeUnknown: Int32Array;
  nodeUnknown: Int32Array;
  unknowns: number;
}

export function meshTopology(mesh: TriMesh2d): MeshTopology {
  const nodes = mesh.xMm.length;
  const key = (a: number, b: number) => (a < b ? a * nodes + b : b * nodes + a);
  const index = new Map<number, number>();
  const pairs: number[] = [];
  const uses: number[] = [];
  const elements: Element[] = [];
  const nt = mesh.triangles.length / 3;
  for (let t = 0; t < nt; t++) {
    const n = [mesh.triangles[3 * t], mesh.triangles[3 * t + 1], mesh.triangles[3 * t + 2]];
    const [x, y] = [n.map((k) => mesh.xMm[k]), n.map((k) => mesh.yMm[k])];
    const twiceArea = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0]);
    if (!(Math.abs(twiceArea) > 0)) throw new Error(`triangle ${t} has zero area`);
    const grad: [number, number][] = [0, 1, 2].map((i) => {
      const j = (i + 1) % 3;
      const k = (i + 2) % 3;
      return [(y[j] - y[k]) / twiceArea, (x[k] - x[j]) / twiceArea];
    });
    const edge = [0, 0, 0] as [number, number, number];
    const sign = [1, 1, 1] as [number, number, number];
    LOCAL_EDGES.forEach(([i, j], e) => {
      const [a, b] = [n[i], n[j]];
      const k = key(a, b);
      let id = index.get(k);
      if (id === undefined) {
        id = pairs.length / 2;
        index.set(k, id);
        pairs.push(Math.min(a, b), Math.max(a, b));
        uses.push(0);
      }
      uses[id]++;
      edge[e] = id;
      sign[e] = a < b ? 1 : -1;
    });
    elements.push({ area: Math.abs(twiceArea) / 2, grad, edge, sign });
  }
  const edgeOf = (a: number, b: number) => index.get(key(a, b)) ?? -1;
  const edgePec = new Uint8Array(uses.length);
  for (let e = 0; e < uses.length; e++) {
    if (uses[e] === 1 && mesh.pecNode[pairs[2 * e]] && mesh.pecNode[pairs[2 * e + 1]]) edgePec[e] = 1;
  }
  // A PEC edge's nodes are PEC too: in the (v, u) variables v = 0 on an edge enforces e = 0 only when u is 0 at both ends.
  const pecNode = Uint8Array.from(mesh.pecNode);
  for (const k of mesh.pecEdges) pecNode[k] = 1;
  for (let p = 0; p < mesh.pecEdges.length; p += 2) {
    const e = edgeOf(mesh.pecEdges[p], mesh.pecEdges[p + 1]);
    if (e < 0) throw new Error(`PEC edge ${mesh.pecEdges[p]}-${mesh.pecEdges[p + 1]} is not an edge of the mesh`);
    edgePec[e] = 1;
  }
  let unknowns = 0;
  const edgeUnknown = new Int32Array(uses.length);
  for (let e = 0; e < uses.length; e++) edgeUnknown[e] = edgePec[e] ? -1 : unknowns++;
  const nodeUnknown = new Int32Array(nodes).fill(-1);
  const meshed = new Uint8Array(nodes);
  for (const k of mesh.triangles) meshed[k] = 1;
  for (let k = 0; k < nodes; k++) if (meshed[k] && !pecNode[k]) nodeUnknown[k] = unknowns++;
  return { edges: Int32Array.from(pairs), elements, edgeOf, edgeUnknown, nodeUnknown, unknowns };
}

export interface PortMode {
  /** Propagation constant, rad/mm, for e^{-j beta z}: re > 0, im <= 0 (decay along +z). */
  betaPerMm: C;
  /** (Re beta / k0)^2. */
  epsEff: number;
  /** -Im beta as dB/mm. */
  attenuationDbPerMm: number;
  /** Line integral of E_t along each mesh edge (volts), oriented low node id to high; 0 on PEC edges. */
  edgeVolts: CVec;
  /** E_z at each node (V/mm); 0 on PEC nodes. */
  nodeEz: CVec;
  /** u = E_z / (j beta) at each node (volts), the potential-like nodal unknown. */
  nodeU: CVec;
  /** Complex power through the cross section, W: scaled so |P| = 1. */
  powerW: C;
  /** Normwise backward error of the eigenpair (eigsNearShift). */
  residual: number;
}

export interface PortModes {
  topology: MeshTopology;
  k0PerMm: number;
  modes: PortMode[];
}

export interface PortModeOptions {
  frequencyHz: number;
  /** How many modes, largest beta first. */
  count: number;
}

/** The `count` modes with the largest beta at one frequency. */
export function solvePortModes(mesh: TriMesh2d, options: PortModeOptions): PortModes {
  const topology = meshTopology(mesh);
  const { elements, edgeUnknown, nodeUnknown, unknowns } = topology;
  if (unknowns === 0) throw new Error('the cross section has no unknowns: everything is PEC');
  const k0 = (2 * Math.PI * options.frequencyHz) / C0_MM_PER_S;
  const k02 = k0 * k0;
  const lowest = lowestFrequencyHz(mesh, topology);
  if (options.frequencyHz < lowest) {
    throw new BelowLowestFrequencyError(`${options.frequencyHz / 1e6} MHz is below the lowest frequency this mesh can solve, ${(lowest / 1e6).toPrecision(3)} MHz: the smallest cell is ${shortestEdgeMm(mesh, topology).toPrecision(3)} mm. Solve at ${(lowest / 1e6).toPrecision(3)} MHz or above, or use a coarser fine cell.`, lowest);
  }
  // Assembled in the variables (v, u) with v = e_t + grad u on the edges, a
  // congruence of the pencil above (e = v - G u, G the node-to-edge incidence,
  // exact for Whitney elements). It leaves the eigenvalues alone and turns
  //   K' = [ (1/mu)(curl N, curl N) - k0^2 eps (N, N),  k0^2 eps (N, grad L) ;
  //          k0^2 eps (grad L, N),                    -k0^2 eps (grad L, grad L) ]
  //   M' = [ (1/mu)(N, N), 0 ; 0, -k0^2 eps (L, L) ]
  // so K' - sigma M' (sigma < 0) is quasi-definite: positive definite on the
  // edges, negative definite on the nodes. Such a matrix factors stably
  // without pivoting in any order (Vanderbei, SIAM J. Optim. 5(1), 1995),
  // which the original pencil does not at low frequency, where the curl-curl
  // gradient null space is held up only by k0^2.
  const stiff = new Triplets(unknowns);
  const mass = new Triplets(unknowns);
  let epsMuMax = 0;
  const nt = elements.length;
  for (let t = 0; t < nt; t++) {
    const { area, grad, edge, sign } = elements[t];
    const er = mesh.epsRe[t];
    const ei = mesh.epsIm[t];
    const inv = 1 / mesh.muR[t];
    epsMuMax = Math.max(epsMuMax, er * mesh.muR[t]);
    const g = (i: number, j: number) => grad[i][0] * grad[j][0] + grad[i][1] * grad[j][1];
    const ll = (i: number, j: number) => (area * (i === j ? 2 : 1)) / 12;
    const curl = LOCAL_EDGES.map(([i, j]) => 2 * (grad[i][0] * grad[j][1] - grad[i][1] * grad[j][0]));
    const nodes = [mesh.triangles[3 * t], mesh.triangles[3 * t + 1], mesh.triangles[3 * t + 2]];
    for (let e = 0; e < 3; e++) {
      const ue = edgeUnknown[edge[e]];
      if (ue < 0) continue;
      const [i, j] = LOCAL_EDGES[e];
      for (let f = 0; f < 3; f++) {
        const uf = edgeUnknown[edge[f]];
        if (uf < 0) continue;
        const [k, l] = LOCAL_EDGES[f];
        const s = sign[e] * sign[f];
        const nn = s * (ll(i, k) * g(j, l) - ll(i, l) * g(j, k) - ll(j, k) * g(i, l) + ll(j, l) * g(i, k));
        const cc = s * area * curl[e] * curl[f];
        stiff.add(ue, uf, inv * cc - k02 * er * nn, -k02 * ei * nn);
        mass.add(ue, uf, inv * nn);
      }
      for (let k = 0; k < 3; k++) {
        const uk = nodeUnknown[nodes[k]];
        if (uk < 0) continue;
        const ng = (sign[e] * area * (g(j, k) - g(i, k))) / 3;
        stiff.add(ue, uk, k02 * er * ng, k02 * ei * ng);
        stiff.add(uk, ue, k02 * er * ng, k02 * ei * ng);
      }
    }
    for (let k = 0; k < 3; k++) {
      const uk = nodeUnknown[nodes[k]];
      if (uk < 0) continue;
      for (let l = 0; l < 3; l++) {
        const ul = nodeUnknown[nodes[l]];
        if (ul < 0) continue;
        stiff.add(uk, ul, -k02 * er * area * g(k, l), -k02 * ei * area * g(k, l));
        mass.add(uk, ul, -k02 * er * ll(k, l), -k02 * ei * ll(k, l));
      }
    }
  }
  // Unknown coordinates for the ordering: edge midpoints and node positions.
  const ux = new Float64Array(unknowns);
  const uy = new Float64Array(unknowns);
  for (let e = 0; e < edgeUnknown.length; e++) {
    const u = edgeUnknown[e];
    if (u < 0) continue;
    const [a, b] = [topology.edges[2 * e], topology.edges[2 * e + 1]];
    ux[u] = (mesh.xMm[a] + mesh.xMm[b]) / 2;
    uy[u] = (mesh.yMm[a] + mesh.yMm[b]) / 2;
  }
  for (let k = 0; k < nodeUnknown.length; k++) {
    const u = nodeUnknown[k];
    if (u >= 0) { ux[u] = mesh.xMm[k]; uy[u] = mesh.yMm[k]; }
  }
  const count = Math.min(options.count, unknowns);
  const massCsc = toCsc(mass);
  const deflate = nullSpaceProjector(topology, massCsc, ux, uy);
  const pairs = eigsNearShift(toCsc(stiff), massCsc, { count, sigma: -SHIFT_MARGIN * k02 * epsMuMax, x: ux, y: uy, deflate });

  const modes = pairs.map((pair): PortMode => {
    let beta = csqrt([-pair.lambda[0], -pair.lambda[1]]);
    if (beta[1] > 0) beta = [beta[0], -beta[1]];
    const ne = edgeUnknown.length;
    const nn = nodeUnknown.length;
    const edgeVolts = cvec(ne);
    const nodeU = cvec(nn);
    for (let e = 0; e < ne; e++) {
      const u = edgeUnknown[e];
      if (u >= 0) { edgeVolts.re[e] = pair.x.re[u]; edgeVolts.im[e] = pair.x.im[u]; }
    }
    for (let k = 0; k < nn; k++) {
      const u = nodeUnknown[k];
      if (u >= 0) { nodeU.re[k] = pair.x.re[u]; nodeU.im[k] = pair.x.im[u]; }
    }
    // e = v - G u: the edge (a, b), a < b, carries u_b - u_a of grad u.
    for (let e = 0; e < ne; e++) {
      const [a, b] = [topology.edges[2 * e], topology.edges[2 * e + 1]];
      edgeVolts.re[e] -= nodeU.re[b] - nodeU.re[a];
      edgeVolts.im[e] -= nodeU.im[b] - nodeU.im[a];
    }
    const mode: PortMode = {
      betaPerMm: beta,
      epsEff: (beta[0] / k0) ** 2,
      attenuationDbPerMm: (-beta[1] * 20) / Math.LN10,
      edgeVolts, nodeU, nodeEz: cvec(nn), powerW: [0, 0], residual: pair.residual,
    };
    normalise(mesh, topology, k0, mode);
    return mode;
  });
  modes.sort((a, b) => b.betaPerMm[0] - a.betaPerMm[0]);
  // The null space is projected out (nullSpaceProjector), so evanescent modes come back too, with re beta = 0.
  // Any pair that still did not converge is dropped: fewer modes than asked for means fewer were found.
  // Measured by tests/fem_modes.test.ts.
  const converged = modes.filter((m) => m.residual < UNCONVERGED_RESIDUAL);
  return { topology, k0PerMm: k0, modes: converged };
}

/**
 * Thrown below the lowest frequency a mesh can solve. The gradient directions
 * of the edge block sit at about (k0 h)^2 of its diagonal; below
 * (k0 h_min)^2 = LOWEST_K0H_SQUARED the factorization loses them to rounding
 * (refinement stalls, then a pivot vanishes). The eps_eff and Z0 of a TEM or
 * quasi-TEM line change little below such a frequency, so solving at the
 * lowest one stands in for the static limit.
 */
export class BelowLowestFrequencyError extends Error {
  constructor(message: string, readonly lowestFrequencyHz: number) {
    super(message);
    this.name = 'BelowLowestFrequencyError';
  }
}

/** Measured on a stripline with 4 micron cells: 6e-14 hits a zero pivot, 7e-13 still gives eps_eff to 6e-6. */
const LOWEST_K0H_SQUARED = 1e-12;

function shortestEdgeMm(mesh: TriMesh2d, topology: MeshTopology): number {
  let h = Infinity;
  const { edges } = topology;
  for (let e = 0; e < edges.length / 2; e++) {
    const [a, b] = [edges[2 * e], edges[2 * e + 1]];
    h = Math.min(h, Math.hypot(mesh.xMm[b] - mesh.xMm[a], mesh.yMm[b] - mesh.yMm[a]));
  }
  return h;
}

/** The frequency where (k0 h_min)^2 = LOWEST_K0H_SQUARED. */
export function lowestFrequencyHz(mesh: TriMesh2d, topology: MeshTopology = meshTopology(mesh)): number {
  return (Math.sqrt(LOWEST_K0H_SQUARED) / shortestEdgeMm(mesh, topology)) * C0_MM_PER_S / (2 * Math.PI);
}

/**
 * Projection that removes the pencil's null space, the vectors x = Z phi =
 * [G phi; phi] (v = grad phi, u = phi, so e = 0: no field), K' Z = 0. They sit
 * at beta = 0, nearer the shift than any evanescent mode, and never converge.
 * Every other eigenvector is M'-orthogonal to them, so
 *   P x = x - Z (Z^T M' Z)^{-1} Z^T M' x
 * keeps those and removes the null space from the Krylov space.
 */
function nullSpaceProjector(topology: MeshTopology, mass: Csc, ux: Float64Array, uy: Float64Array): (x: CVec) => CVec {
  const { edges, edgeUnknown, nodeUnknown, unknowns } = topology;
  const free: number[] = [];
  for (let k = 0; k < nodeUnknown.length; k++) if (nodeUnknown[k] >= 0) free.push(k);
  const column = new Int32Array(nodeUnknown.length).fill(-1);
  free.forEach((k, c) => (column[k] = c));
  // Z as rows: unknown -> [(column, weight)].
  const zRows: Array<Array<[number, number]>> = Array.from({ length: unknowns }, () => []);
  for (let e = 0; e < edgeUnknown.length; e++) {
    const u = edgeUnknown[e];
    if (u < 0) continue;
    const [a, b] = [edges[2 * e], edges[2 * e + 1]];
    if (column[b] >= 0) zRows[u].push([column[b], 1]);
    if (column[a] >= 0) zRows[u].push([column[a], -1]);
  }
  for (const k of free) zRows[nodeUnknown[k]].push([column[k], 1]);
  const m = free.length;
  if (m === 0) return (x) => x;
  // S = Z^T M' Z
  const t = new Triplets(m);
  for (let j = 0; j < unknowns; j++) {
    for (let p = mass.colStart[j]; p < mass.colStart[j + 1]; p++) {
      const i = mass.row[p];
      for (const [ci, wi] of zRows[i]) for (const [cj, wj] of zRows[j]) t.add(ci, cj, wi * wj * mass.re[p], wi * wj * mass.im[p]);
    }
  }
  const s = toCsc(t);
  const sx = Float64Array.from(free, (k) => ux[nodeUnknown[k]]);
  const sy = Float64Array.from(free, (k) => uy[nodeUnknown[k]]);
  const factor = new LdlFactor(s, nestedDissection(s, sx, sy));
  return (x: CVec): CVec => {
    const mx = multiply(mass, x);
    const ztmx = cvec(m);
    for (let i = 0; i < unknowns; i++) for (const [c, w] of zRows[i]) { ztmx.re[c] += w * mx.re[i]; ztmx.im[c] += w * mx.im[i]; }
    const phi = factor.solveRefined(ztmx);
    const out = cvec(unknowns);
    for (let i = 0; i < unknowns; i++) {
      let [r, im] = [x.re[i], x.im[i]];
      for (const [c, w] of zRows[i]) { r -= w * phi.re[c]; im -= w * phi.im[c]; }
      out.re[i] = r;
      out.im[i] = im;
    }
    return out;
  };
}

/** E_t and E_t + grad u at a point of triangle t given by its barycentric coordinates (V/mm). */
export function fieldInTriangle(mesh: TriMesh2d, topology: MeshTopology, mode: Pick<PortMode, 'edgeVolts' | 'nodeU'>, t: number, bary: [number, number, number]): { et: [C, C]; etPlusGradU: [C, C] } {
  const { grad, edge, sign } = topology.elements[t];
  const ex: C = [0, 0];
  const ey: C = [0, 0];
  LOCAL_EDGES.forEach(([i, j], e) => {
    const wx = bary[i] * grad[j][0] - bary[j] * grad[i][0];
    const wy = bary[i] * grad[j][1] - bary[j] * grad[i][1];
    const vr = sign[e] * mode.edgeVolts.re[edge[e]];
    const vi = sign[e] * mode.edgeVolts.im[edge[e]];
    ex[0] += vr * wx; ex[1] += vi * wx;
    ey[0] += vr * wy; ey[1] += vi * wy;
  });
  const gx: C = [ex[0], ex[1]];
  const gy: C = [ey[0], ey[1]];
  for (let i = 0; i < 3; i++) {
    const k = mesh.triangles[3 * t + i];
    gx[0] += mode.nodeU.re[k] * grad[i][0]; gx[1] += mode.nodeU.im[k] * grad[i][0];
    gy[0] += mode.nodeU.re[k] * grad[i][1]; gy[1] += mode.nodeU.im[k] * grad[i][1];
  }
  return { et: [ex, ey], etPlusGradU: [gx, gy] };
}

/** (curl E_t) . z in triangle t, constant there (V/mm^2). H_z = -(curl E_t) . z / (j k0 eta0 mu_r). */
export function curlInTriangle(topology: MeshTopology, mode: Pick<PortMode, 'edgeVolts'>, t: number): C {
  const { grad, edge, sign } = topology.elements[t];
  const out: C = [0, 0];
  LOCAL_EDGES.forEach(([i, j], e) => {
    const c = 2 * sign[e] * (grad[i][0] * grad[j][1] - grad[i][1] * grad[j][0]);
    out[0] += c * mode.edgeVolts.re[edge[e]];
    out[1] += c * mode.edgeVolts.im[edge[e]];
  });
  return out;
}

/** The edge-midpoint rule, exact for the quadratic integrands of first-order fields (tests/fem_modes.test.ts). */
const MIDPOINTS: Array<[number, number, number]> = [[0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]];

/**
 * Complex power through the section, W:
 *   P = 1/2 int (E x H*) . z dA = beta* / (2 k0 eta0) int (1/mu_r) E_t . conj(E_t + grad u) dA,
 * from H_t = z x (grad_t E_z + j beta E_t) / (j omega mu) with E_z = j beta u.
 */
export function modePower(mesh: TriMesh2d, topology: MeshTopology, k0: number, mode: Pick<PortMode, 'edgeVolts' | 'nodeU' | 'betaPerMm'>): C {
  let sr = 0;
  let si = 0;
  topology.elements.forEach((el, t) => {
    const w = el.area / 3 / mesh.muR[t];
    for (const q of MIDPOINTS) {
      const { et, etPlusGradU } = fieldInTriangle(mesh, topology, mode, t, q);
      for (let c = 0; c < 2; c++) {
        // a . conj(b)
        sr += w * (et[c][0] * etPlusGradU[c][0] + et[c][1] * etPlusGradU[c][1]);
        si += w * (et[c][1] * etPlusGradU[c][0] - et[c][0] * etPlusGradU[c][1]);
      }
    }
  });
  const [br, bi] = [mode.betaPerMm[0], -mode.betaPerMm[1]]; // conj(beta)
  const f = 1 / (2 * k0 * ETA0);
  return [f * (br * sr - bi * si), f * (br * si + bi * sr)];
}

/**
 * The mode a1 m1 + a2 m2 + ..., renormalised. Meaningful only for modes with the same beta (a degenerate
 * cluster), where any combination is again a mode: two TEM lines in one homogeneous dielectric, for example.
 */
export function combineModes(mesh: TriMesh2d, topology: MeshTopology, k0: number, parts: [C, PortMode][]): PortMode {
  const [first] = parts;
  const ne = first[1].edgeVolts.re.length;
  const nn = first[1].nodeU.re.length;
  const edgeVolts = cvec(ne);
  const nodeU = cvec(nn);
  for (const [[ar, ai], m] of parts) {
    for (const [to, from] of [[edgeVolts, m.edgeVolts], [nodeU, m.nodeU]] as const) {
      for (let k = 0; k < from.re.length; k++) {
        to.re[k] += ar * from.re[k] - ai * from.im[k];
        to.im[k] += ar * from.im[k] + ai * from.re[k];
      }
    }
  }
  const mode: PortMode = {
    betaPerMm: first[1].betaPerMm, epsEff: first[1].epsEff, attenuationDbPerMm: first[1].attenuationDbPerMm,
    edgeVolts, nodeU, nodeEz: cvec(nn), powerW: [0, 0], residual: Math.max(...parts.map(([, m]) => m.residual)),
  };
  normalise(mesh, topology, k0, mode);
  return mode;
}

/** Scale to |P| = 1 W with the largest edge voltage real and positive; fill E_z = j beta u. */
function normalise(mesh: TriMesh2d, topology: MeshTopology, k0: number, mode: PortMode): void {
  let big = 0;
  let phase: C = [1, 0];
  for (let e = 0; e < mode.edgeVolts.re.length; e++) {
    const m = Math.hypot(mode.edgeVolts.re[e], mode.edgeVolts.im[e]);
    if (m > big) { big = m; phase = [mode.edgeVolts.re[e] / m, -mode.edgeVolts.im[e] / m]; }
  }
  const p = modePower(mesh, topology, k0, mode);
  const s = 1 / Math.sqrt(Math.hypot(p[0], p[1]));
  const f: C = [phase[0] * s, phase[1] * s];
  for (const v of [mode.edgeVolts, mode.nodeU]) {
    for (let k = 0; k < v.re.length; k++) {
      const [r, i] = [v.re[k], v.im[k]];
      v.re[k] = r * f[0] - i * f[1];
      v.im[k] = r * f[1] + i * f[0];
    }
  }
  const [br, bi] = mode.betaPerMm;
  for (let k = 0; k < mode.nodeU.re.length; k++) {
    // E_z = j beta u
    const [r, i] = [mode.nodeU.re[k], mode.nodeU.im[k]];
    mode.nodeEz.re[k] = -(br * i + bi * r);
    mode.nodeEz.im[k] = br * r - bi * i;
  }
  mode.powerW = modePower(mesh, topology, k0, mode);
}

function csqrt(a: C): C {
  const r = Math.hypot(a[0], a[1]);
  return [Math.sqrt(Math.max(0, (r + a[0]) / 2)), Math.sign(a[1] || 1) * Math.sqrt(Math.max(0, (r - a[0]) / 2))];
}
