/**
 * Driven frequency-domain solve of the vector wave equation with lowest-order
 * edge elements on tetrahedra (nedelec_tet.ts):
 *
 *   [S(nu) - k0^2 T(eps) + sum_s c_s(f) B_s + sum_p (j k0 eta0 / Z_p) q_p q_p^T] e = j k0 eta0 I_p q_p
 *
 * e: edge voltages (V) of every edge not on a perfect conductor; lengths in
 * mm, so k0 is per mm. Time convention e^{j omega t}: loss is a negative
 * imaginary part of eps or mu, and absorbing terms add +j.
 *
 * Surface terms B_s = integral (n x W_i) . (n x W_j) dS over a set of faces
 * with a coefficient c_s(f): j k0 for a first-order absorbing boundary in air,
 * j k0 eta0 / Z_s for a resistive or surface-impedance sheet.
 *
 * Ports are uniform-current lumped ports. A port is a functional q: its
 * voltage is V = q^T e and a uniform current I across it loads edge i with
 * I q_i. A line port (a chain of edges between two conductors) has q = +-1 on
 * its edges; a sheet port of width w carrying a uniform surface current has
 * q_i = (1 / w) integral over the sheet of W_i . t dS. Each port is a
 * Thevenin source V_s behind its reference impedance Z_0 (a Norton current
 * V_s / Z_0 in parallel with Z_0). Every port is loaded by its Z_0 in every
 * solve; one solve per excited port gives a column of S:
 *   S_ii = (2 V_i - V_s) / V_s,   S_ji = 2 V_j sqrt(Z0_i) / (V_s sqrt(Z0_j)).
 *
 * The derivation of every sign is in docs/fem-driven.md.
 *
 * Measured by tests/fem_driven.test.ts.
 */
import { type Csc, type CVec } from './sparse';
import { separatorNestedDissection } from './ordering';
import { SupernodalLdl } from './supernodal';
import { TET_EDGE_NODES, TRIANGLE_EDGE_NODES, tetEdges, tetGeometry, type EdgeIndex } from './nedelec_tet';
import { TET_FACE_NODES, tetBasis, tetMatricesOfOrder, triangleBasis, triangleLoadOfOrder, triangleMassOfOrder, type ElementOrder } from './basis';

/** The three node ids of a triangle in increasing order. */
const sortedTriangle = (faces: ArrayLike<number>, f: number): [number, number, number] => {
  const t = [faces[3 * f], faces[3 * f + 1], faces[3 * f + 2]].sort((a, b) => a - b);
  return [t[0], t[1], t[2]];
};

export const C0_MM_PER_S = 299_792_458e3;
export const ETA0_OHM = 376.730313668;

export interface SurfaceTerm {
  /**
   * Three node ids per triangle, each the face of one tet only: a surface
   * impedance relates E_t to the H of one side. A sheet inside the mesh is
   * split first (sheet_slit.ts), one term per face.
   */
  faces: Int32Array;
  /** Coefficient of B over these faces at fHz, [re, im]. */
  coefficient: (fHz: number) => [number, number];
}

/**
 * Refuse a surface term on a face two tets share: there E_t is one unknown
 * for both sides, and the term would load it with the sum of their currents
 * (the one-sided sheet loss of audit F4, Dec 4 2026).
 */
function checkSurfacesOneSided(surfaces: SurfaceTerm[], sortedTets: Int32Array, nodeCount: number): void {
  if (surfaces.length === 0) return;
  // Faces by their sorted nodes: (lowest, middle) as one number (below 2^53 for any mesh that fits), then the highest.
  const uses = new Map<number, Map<number, number>>();
  const add = (s: number[]) => { const k = s[0] * nodeCount + s[1]; let m = uses.get(k); if (!m) uses.set(k, (m = new Map())); m.set(s[2], 0); };
  for (const surface of surfaces) for (let f = 0; f < surface.faces.length / 3; f++) add([surface.faces[3 * f], surface.faces[3 * f + 1], surface.faces[3 * f + 2]].sort((p, q) => p - q));
  const count = (a: number, b: number, c: number) => { const m = uses.get(a * nodeCount + b); const n = m?.get(c); if (n !== undefined) m!.set(c, n + 1); };
  for (let t = 0; t < sortedTets.length / 4; t++) {
    const [a, b, c, d] = [sortedTets[4 * t], sortedTets[4 * t + 1], sortedTets[4 * t + 2], sortedTets[4 * t + 3]];
    count(b, c, d); count(a, c, d); count(a, b, d); count(a, b, c);
  }
  let shared = 0;
  for (const m of uses.values()) for (const n of m.values()) if (n > 1) shared++;
  if (shared > 0) throw new Error(`driven FEM: ${shared} surface-impedance face(s) lie between two tets; split the mesh there (sheet_slit.ts) so each side has its own term`);
}

/**
 * A lumped port: a line along a chain of mesh edges (nodePath, from the
 * port's positive terminal to its negative one), or a sheet of mesh faces
 * carrying a uniform surface current along the unit vector `direction`
 * across a width `widthMm`.
 */
export type PortDef =
  | { kind: 'line'; id: string; referenceOhm: number; nodePath: ArrayLike<number> }
  | { kind: 'sheet'; id: string; referenceOhm: number; faces: Int32Array; direction: [number, number, number]; widthMm: number };

/**
 * A wave port carrying one mode with a known transverse field profile e_t on
 * a set of boundary faces, its port boundary the local modal condition
 * n x (nu curl E) = j (beta / mu) E_t - 2 j (beta / mu) E_inc,t, exact for a
 * mode whose curl relates to E_t pointwise (TE modes, TEM): the boundary term
 * j (beta / mu) B on the faces and the source 2 j (beta / mu) integral W . e_t.
 * The mode's amplitude is (integral E_t . e_t) / (integral e_t . e_t), its
 * power per unit amplitude (integral |e_t|^2) / (2 Z_wave).
 */
export interface WavePortDef {
  id: string;
  faces: Int32Array;
  /** At fHz: propagation constant (per mm, real for a propagating mode), relative permeability at the port, wave impedance (ohm). */
  mode: (fHz: number) => { beta: number; muR: number; waveOhm: number };
  /** Transverse mode field at a point on the port, real. */
  profile: (x: number, y: number, z: number) => [number, number, number];
}

/**
 * A wave port of any single mode (quasi-TEM microstrip, coax, waveguide), by
 * projection: with the mode normalized so integral (e x h) . n_in dS = 1
 * (non-conjugate, n_in pointing into the domain), the outgoing amplitude is
 * b = u^T e - a with u_k = integral W_k . (h x n_in) dS, and the port's
 * boundary term is j k0 eta0 u u^T with the source 2 a j k0 eta0 u. Fields
 * of other modes see the natural (magnetic wall) condition on the port, so
 * the port belongs where they have died out, as for any single-mode port.
 * The rank-one term is applied by the Woodbury identity, so it adds no fill.
 */
export interface ModalPortDef {
  id: string;
  /** Node pairs of the port face's edges, any order within a pair. */
  edgeNodes: Int32Array;
  /** At fHz: u for each listed edge in the direction low node id to high, normalized as above. */
  mode: (fHz: number) => { u: CVec };
}

export interface DrivenMesh {
  /** x, y, z (mm) per node. */
  nodes: Float64Array;
  /** Four node ids per tet. */
  tets: Int32Array;
}

/** eps and nu = mu^-1 per tet at one frequency: six numbers each (complex diagonal tensor, nedelec_tet.ts). */
export interface TetMaterials {
  eps: Float64Array;
  nu: Float64Array;
}

export interface DrivenSetup {
  mesh: DrivenMesh;
  /**
   * Perfect conductors: triangles (three node ids each) and whole tets (ids)
   * whose edges have zero tangential E. An edge whose two nodes are on a
   * conductor but which crosses a gap is not on one, so conductors are given
   * as faces, never as nodes.
   */
  pec: { faces: Int32Array; tets?: Int32Array };
  /** Element order (basis.ts): 1, Whitney edge elements (the default), or 2. */
  order?: ElementOrder;
  materials: (fHz: number) => TetMaterials;
  surfaces: SurfaceTerm[];
  ports: PortDef[];
  wavePorts?: WavePortDef[];
  modalPorts?: ModalPortDef[];
  /** Lumped impedances (R, L, C parts) on edge chains, unexcited: the term j k0 eta0 / Z(f) q q^T of a line port without its source. */
  loads?: Array<{ id: string; nodePath: ArrayLike<number>; impedance: (fHz: number) => [number, number] }>;
}

export interface DrivenResult {
  fHz: number;
  /** S[j][i]: wave out of port j for a wave into port i, [re, im]; only excited columns are filled. */
  s: Array<Array<[number, number] | null>>;
  /** Coefficient of every basis function (order 1: the edge voltage of every edge; conductors 0) per excited port, by port index. */
  fields: Map<number, CVec>;
  stats: { unknowns: number; nonzeros: number; fill: number; assembleMs: number; factorMs: number; solveMs: number };
}

/** Edge table plus the matrix pattern and positions, built once per mesh and reused at every frequency. */
export class DrivenSystem {
  readonly order: ElementOrder;
  readonly edgeCount: number;
  readonly edges: Int32Array;
  readonly edgeIndex: EdgeIndex;
  /** Edges of each tet (its nodes sorted, so every sign is +1; kept for callers that walk edges). */
  readonly tetEdge: Int32Array;
  readonly tetEdgeSign: Int8Array;
  /** Faces of each tet (order 2), in TET_FACE_NODES order; faceCount of them. */
  readonly tetFace: Int32Array;
  readonly faceCount: number;
  /**
   * Basis functions: Whitney of edge e is function e; at order 2 the gradient
   * function of edge e is edgeCount + e and face f's two are 2 edgeCount + 2 f + slot.
   */
  readonly functionCount: number;
  /** Unknown number of each basis function, -1 on a conductor. */
  readonly dofOfFunction: Int32Array;
  /** Unknown of each edge's Whitney function (a view of dofOfFunction), -1 on a conductor. */
  readonly dofOfEdge: Int32Array;
  readonly unknowns: number;
  /** Local basis functions per tet (6 or 20, basis.ts order), their global function ids, and their unknowns (-1 fixed). */
  readonly local: number;
  readonly tetFunction: Int32Array;
  private readonly tetDof: Int32Array;
  private readonly pattern: { colStart: Int32Array; row: Int32Array };
  /** Per tet, local^2 positions into the value arrays (row-major local p, q), -1 where either function is fixed. */
  private readonly tetSlots: Int32Array;
  private readonly surfaceSlots: Int32Array[];
  private readonly portSlots: Int32Array[];
  private readonly portDofs: Array<{ dofs: Int32Array; weights: Float64Array }>;
  private readonly faceIndex: Map<number, number>;
  private perm: Int32Array | null = null;

  /** Per wave port: the load vector integral N_i . e_t over its faces (by unknown) and its projected norm. */
  private readonly waveLoads: Array<{ dofs: Int32Array; weights: Float64Array; norm: number }>;
  /** Unknown of each listed edge of each modal port (-1 on a conductor). */
  private readonly modalDofs: Int32Array[];
  /** The lumped ports first, then the wave ports, then the modal ports: the S matrix's order. */
  readonly portIds: string[];

  constructor(readonly setup: DrivenSetup) {
    const wavePorts = setup.wavePorts ?? [];
    const order = setup.order ?? 1;
    this.order = order;
    if (order === 2 && (setup.modalPorts?.length ?? 0) > 0) throw new Error('modal ports take order 1 elements only (their mode is given per edge)');
    // Each tet's nodes in increasing id: the bases then need no orientation signs (basis.ts).
    const tets = Int32Array.from(setup.mesh.tets);
    for (let t = 0; t < tets.length / 4; t++) tets.subarray(4 * t, 4 * t + 4).sort();
    checkSurfacesOneSided(setup.surfaces, tets, setup.mesh.nodes.length / 3);
    setup = {
      ...setup,
      mesh: { nodes: setup.mesh.nodes, tets },
      surfaces: [...setup.surfaces, ...wavePorts.map((port) => ({
        faces: port.faces,
        coefficient: (fHz: number): [number, number] => { const m = port.mode(fHz); return [0, m.beta / m.muR]; },
      }))],
    };
    this.setup = setup;
    const { mesh } = setup;
    const nodeCount = mesh.nodes.length / 3;
    const tetCount = tets.length / 4;
    const table = tetEdges(nodeCount, tets);
    this.edges = table.edges;
    this.edgeIndex = table.index;
    this.tetEdge = table.tetEdge;
    this.tetEdgeSign = table.tetEdgeSign;
    const edgeCount = table.edges.length / 2;
    this.edgeCount = edgeCount;
    // Faces (order 2 only): key (a n + b) n + c of the sorted nodes.
    this.faceIndex = new Map();
    this.tetFace = new Int32Array(order === 2 ? 4 * tetCount : 0);
    if (order === 2) {
      for (let t = 0; t < tetCount; t++) TET_FACE_NODES.forEach(([i, j, k], f) => {
        const key = (tets[4 * t + i] * nodeCount + tets[4 * t + j]) * nodeCount + tets[4 * t + k];
        let id = this.faceIndex.get(key);
        if (id === undefined) { id = this.faceIndex.size; this.faceIndex.set(key, id); }
        this.tetFace[4 * t + f] = id;
      });
    }
    this.faceCount = this.faceIndex.size;
    this.functionCount = order === 2 ? 2 * edgeCount + 2 * this.faceCount : edgeCount;
    const fixed = new Uint8Array(this.functionCount);
    const fixEdge = (e: number) => { fixed[e] = 1; if (order === 2) fixed[edgeCount + e] = 1; };
    const fixFace = (f: number) => { fixed[2 * edgeCount + 2 * f] = 1; fixed[2 * edgeCount + 2 * f + 1] = 1; };
    const { faces: pecFaces, tets: pecTets } = setup.pec;
    for (let f = 0; f < pecFaces.length / 3; f++) {
      const tri = sortedTriangle(pecFaces, f);
      for (const [i, j] of TRIANGLE_EDGE_NODES) {
        const edge = this.edgeIndex.find(tri[i], tri[j]);
        if (edge < 0) throw new Error(`conductor face ${f} is not a face of the mesh`);
        fixEdge(edge);
      }
      if (order === 2) {
        const face = this.faceIndex.get((tri[0] * nodeCount + tri[1]) * nodeCount + tri[2]);
        if (face === undefined) throw new Error(`conductor face ${f} is not a face of the mesh`);
        fixFace(face);
      }
    }
    for (const t of pecTets ?? []) {
      for (let k = 0; k < 6; k++) fixEdge(this.tetEdge[6 * t + k]);
      if (order === 2) for (let k = 0; k < 4; k++) fixFace(this.tetFace[4 * t + k]);
    }
    this.dofOfFunction = new Int32Array(this.functionCount).fill(-1);
    let n = 0;
    for (let g = 0; g < this.functionCount; g++) if (!fixed[g]) this.dofOfFunction[g] = n++;
    this.dofOfEdge = this.dofOfFunction.subarray(0, edgeCount);
    this.unknowns = n;
    if (n === 0) throw new Error('every edge is on a conductor: nothing to solve');
    const basis = tetBasis(order);
    this.local = basis.count;
    this.tetFunction = new Int32Array(this.local * tetCount);
    for (let t = 0; t < tetCount; t++) basis.entities.forEach(({ kind, index, slot }, p) => {
      this.tetFunction[this.local * t + p] = kind === 'whitney' ? this.tetEdge[6 * t + index]
        : kind === 'gradient' ? edgeCount + this.tetEdge[6 * t + index]
          : 2 * edgeCount + 2 * this.tetFace[4 * t + index] + slot;
    });
    this.tetDof = Int32Array.from(this.tetFunction, (g) => this.dofOfFunction[g]);

    const lumpedLike: PortDef[] = [...setup.ports, ...(setup.loads ?? []).map((load) => ({ kind: 'line' as const, id: load.id, referenceOhm: 1, nodePath: load.nodePath }))];
    this.portDofs = lumpedLike.map((port) => {
      const weightOf = new Map<number, number>();
      const addDof = (dof: number, w: number) => { if (dof >= 0) weightOf.set(dof, (weightOf.get(dof) ?? 0) + w); };
      if (port.kind === 'line') {
        for (let k = 0; k + 1 < port.nodePath.length; k++) {
          const [a, b] = [port.nodePath[k], port.nodePath[k + 1]];
          const edge = this.edgeIndex.find(a, b);
          if (edge < 0) throw new Error(`port "${port.id}": nodes ${a} and ${b} are not joined by a mesh edge`);
          if (this.dofOfEdge[edge] < 0) throw new Error(`port "${port.id}": its path runs along a conductor between nodes ${a} and ${b}, which would short part of it`);
          addDof(this.dofOfEdge[edge], a < b ? 1 : -1);
        }
      } else {
        const load = new Float64Array(8);
        const direction = (): [number, number, number] => port.direction;
        for (let f = 0; f < port.faces.length / 3; f++) {
          const tri = sortedTriangle(port.faces, f);
          triangleLoadOfOrder(order, mesh.nodes, tri[0], tri[1], tri[2], direction, load);
          this.faceDofs(tri).forEach((dof, k) => addDof(dof, load[k] / port.widthMm));
        }
      }
      const dofs = [...weightOf.keys()].filter((d) => weightOf.get(d) !== 0);
      if (dofs.length === 0) throw new Error(`port "${port.id}" has no free edge: it is shorted by a conductor`);
      return { dofs: Int32Array.from(dofs), weights: Float64Array.from(dofs.map((d) => weightOf.get(d)!)) };
    });

    this.waveLoads = wavePorts.map((port) => {
      const weightOf = new Map<number, number>();
      const load = new Float64Array(8);
      let norm = 0;
      for (let f = 0; f < port.faces.length / 3; f++) {
        const tri = sortedTriangle(port.faces, f);
        norm += triangleLoadOfOrder(order, mesh.nodes, tri[0], tri[1], tri[2], port.profile, load);
        this.faceDofs(tri, `wave port "${port.id}": face ${f}`).forEach((dof, k) => { if (dof >= 0) weightOf.set(dof, (weightOf.get(dof) ?? 0) + load[k]); });
      }
      if (!(norm > 0)) throw new Error(`wave port "${port.id}": the mode profile is zero on its faces`);
      const dofs = [...weightOf.keys()];
      const weights = Float64Array.from(dofs.map((d) => weightOf.get(d)!));
      // The norm of the profile's projection onto the port's basis functions, g^T B^-1 g, rather than
      // the profile's own integral: the discrete field can only take the projected shape, so this
      // makes a field of exactly that shape read as amplitude 1 and carry the power it reports.
      const projectedNorm = projectedSquaredNorm(mesh.nodes, order, port.faces, dofs, weights, (tri) => this.faceDofs(tri));
      return { dofs: Int32Array.from(dofs), weights, norm: projectedNorm };
    });
    this.modalDofs = (setup.modalPorts ?? []).map((port) => Int32Array.from({ length: port.edgeNodes.length / 2 }, (_, k) => {
      const [a, b] = [port.edgeNodes[2 * k], port.edgeNodes[2 * k + 1]];
      const edge = this.edgeIndex.find(a, b);
      if (edge < 0) throw new Error(`modal port "${port.id}": nodes ${a} and ${b} are not joined by a mesh edge`);
      return this.dofOfEdge[edge];
    }));
    this.portIds = [...setup.ports.map((p) => p.id), ...wavePorts.map((p) => p.id), ...(setup.modalPorts ?? []).map((p) => p.id)];

    this.pattern = this.buildPattern();
    const m = this.local;
    this.tetSlots = new Int32Array(tetCount * m * m);
    for (let t = 0; t < tetCount; t++) {
      for (let p = 0; p < m; p++) {
        const dp = this.tetDof[m * t + p];
        for (let q = 0; q < m; q++) {
          const dq = this.tetDof[m * t + q];
          this.tetSlots[m * m * t + m * p + q] = dp < 0 || dq < 0 ? -1 : this.slot(dp, dq);
        }
      }
    }
    const faceLocal = triangleBasis(order).count;
    this.surfaceSlots = setup.surfaces.map((surface) => {
      const faceCount = surface.faces.length / 3;
      const slots = new Int32Array(faceCount * faceLocal * faceLocal);
      for (let f = 0; f < faceCount; f++) {
        const dofs = this.faceDofs(sortedTriangle(surface.faces, f), `surface face ${f}`);
        for (let p = 0; p < faceLocal; p++) for (let q = 0; q < faceLocal; q++) {
          slots[(f * faceLocal + p) * faceLocal + q] = dofs[p] < 0 || dofs[q] < 0 ? -1 : this.slot(dofs[p], dofs[q]);
        }
      }
      return slots;
    });
    this.portSlots = this.portDofs.map(({ dofs }) => {
      const slots = new Int32Array(dofs.length * dofs.length);
      for (let p = 0; p < dofs.length; p++) for (let q = 0; q < dofs.length; q++) slots[p * dofs.length + q] = this.slot(dofs[p], dofs[q]);
      return slots;
    });
  }

  /** Unknowns (-1 fixed) of a face's basis functions, nodes sorted, in triangle basis order (basis.ts). */
  private faceDofs(tri: [number, number, number], what = 'face'): Int32Array {
    const edges = TRIANGLE_EDGE_NODES.map(([i, j]) => {
      const edge = this.edgeIndex.find(tri[i], tri[j]);
      if (edge < 0) throw new Error(`${what} is not a face of the mesh`);
      return edge;
    });
    if (this.order === 1) return Int32Array.from(edges, (e) => this.dofOfFunction[e]);
    const nodeCount = this.setup.mesh.nodes.length / 3;
    const face = this.faceIndex.get((tri[0] * nodeCount + tri[1]) * nodeCount + tri[2]);
    if (face === undefined) throw new Error(`${what} is not a face of the mesh`);
    const g = [...edges, ...edges.map((e) => this.edgeCount + e), 2 * this.edgeCount + 2 * face, 2 * this.edgeCount + 2 * face + 1];
    return Int32Array.from(g, (k) => this.dofOfFunction[k]);
  }

  /** Column-compressed pattern over the unknowns: tets' function pairs plus every port's pairs. */
  private buildPattern(): { colStart: Int32Array; row: Int32Array } {
    const n = this.unknowns;
    const m = this.local;
    const tetCount = this.tetDof.length / m;
    // Tets of each unknown (CSR).
    const count = new Int32Array(n + 1);
    for (let k = 0; k < this.tetDof.length; k++) if (this.tetDof[k] >= 0) count[this.tetDof[k] + 1]++;
    for (let d = 0; d < n; d++) count[d + 1] += count[d];
    const tetsOf = new Int32Array(count[n]);
    const fill = count.slice(0, n);
    for (let t = 0; t < tetCount; t++) for (let p = 0; p < m; p++) {
      const d = this.tetDof[m * t + p];
      if (d >= 0) tetsOf[fill[d]++] = t;
    }
    const extraOf = new Map<number, number[]>();
    for (const { dofs } of this.portDofs) {
      for (const d of dofs) {
        let list = extraOf.get(d);
        if (!list) { list = []; extraOf.set(d, list); }
        list.push(...dofs);
      }
    }
    const colStart = new Int32Array(n + 1);
    const marker = new Int32Array(n).fill(-1);
    const rows: Int32Array[] = [];
    let total = 0;
    const buffer: number[] = [];
    for (let d = 0; d < n; d++) {
      buffer.length = 0;
      for (let k = count[d]; k < count[d + 1]; k++) {
        const t = tetsOf[k];
        for (let p = 0; p < m; p++) {
          const r = this.tetDof[m * t + p];
          if (r >= 0 && marker[r] !== d) { marker[r] = d; buffer.push(r); }
        }
      }
      for (const r of extraOf.get(d) ?? []) if (marker[r] !== d) { marker[r] = d; buffer.push(r); }
      if (buffer.length === 0) buffer.push(d);
      const col = Int32Array.from(buffer).sort();
      rows.push(col);
      total += col.length;
      colStart[d + 1] = total;
    }
    const row = new Int32Array(total);
    rows.forEach((col, d) => row.set(col, colStart[d]));
    return { colStart, row };
  }

  /** Position of (row r, column c) in the value arrays. */
  private slot(r: number, c: number): number {
    const { colStart, row } = this.pattern;
    let lo = colStart[c];
    let hi = colStart[c + 1] - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (row[mid] === r) return mid;
      if (row[mid] < r) lo = mid + 1; else hi = mid - 1;
    }
    throw new Error(`(${r}, ${c}) is not in the matrix pattern`);
  }

  /** x, y, z of each unknown: its edge's midpoint, or its face's centroid (for the fill-reducing order). */
  unknownPositions(): [Float64Array, Float64Array, Float64Array] {
    const xs = new Float64Array(this.unknowns), ys = new Float64Array(this.unknowns), zs = new Float64Array(this.unknowns);
    const nodes = this.setup.mesh.nodes;
    const place = (d: number, ids: number[]) => {
      if (d < 0) return;
      for (const id of ids) { xs[d] += nodes[3 * id] / ids.length; ys[d] += nodes[3 * id + 1] / ids.length; zs[d] += nodes[3 * id + 2] / ids.length; }
    };
    for (let e = 0; e < this.edgeCount; e++) {
      const ids = [this.edges[2 * e], this.edges[2 * e + 1]];
      place(this.dofOfFunction[e], ids);
      if (this.order === 2) place(this.dofOfFunction[this.edgeCount + e], ids);
    }
    if (this.order === 2) {
      const tets = this.setup.mesh.tets;
      const seen = new Uint8Array(this.faceCount);
      for (let t = 0; t < tets.length / 4; t++) TET_FACE_NODES.forEach(([i, j, k], f) => {
        const face = this.tetFace[4 * t + f];
        if (seen[face]) return;
        seen[face] = 1;
        const ids = [tets[4 * t + i], tets[4 * t + j], tets[4 * t + k]];
        for (const slot of [0, 1]) place(this.dofOfFunction[2 * this.edgeCount + 2 * face + slot], ids);
      });
    }
    return [xs, ys, zs];
  }

  /** The system matrix at fHz. */
  assemble(fHz: number): Csc {
    const { mesh, materials, surfaces, ports } = this.setup;
    const k0 = (2 * Math.PI * fHz) / C0_MM_PER_S;
    const k02 = k0 * k0;
    const nnz = this.pattern.row.length;
    const re = new Float64Array(nnz);
    const im = new Float64Array(nnz);
    const mat = materials(fHz);
    const tetCount = mesh.tets.length / 4;
    const m = this.local;
    const sRe = new Float64Array(m * m), sIm = new Float64Array(m * m), tRe = new Float64Array(m * m), tIm = new Float64Array(m * m);
    const grad = new Float64Array(12);
    const nu = new Float64Array(6), eps = new Float64Array(6);
    for (let t = 0; t < tetCount; t++) {
      for (let k = 0; k < 6; k++) { nu[k] = mat.nu[6 * t + k]; eps[k] = mat.eps[6 * t + k]; }
      const volume = tetGeometry(mesh.nodes, mesh.tets, t, grad);
      tetMatricesOfOrder(this.order, grad, volume, nu, eps, sRe, sIm, tRe, tIm);
      const base = m * m * t;
      for (let k = 0; k < m * m; k++) {
        const at = this.tetSlots[base + k];
        if (at < 0) continue;
        re[at] += sRe[k] - k02 * tRe[k];
        im[at] += sIm[k] - k02 * tIm[k];
      }
    }
    const faceLocal = triangleBasis(this.order).count;
    const b = new Float64Array(faceLocal * faceLocal);
    surfaces.forEach((surface, s) => {
      const [cr, ci] = surface.coefficient(fHz);
      const slots = this.surfaceSlots[s];
      for (let f = 0; f < surface.faces.length / 3; f++) {
        const tri = sortedTriangle(surface.faces, f);
        triangleMassOfOrder(this.order, mesh.nodes, tri[0], tri[1], tri[2], b);
        for (let k = 0; k < faceLocal * faceLocal; k++) {
          const at = slots[f * faceLocal * faceLocal + k];
          if (at < 0) continue;
          re[at] += cr * b[k];
          im[at] += ci * b[k];
        }
      }
    });
    // j k0 eta0 / Z q q^T for each lumped port (Z = Z0) and load (Z complex).
    const admittances: Array<[number, number]> = [
      ...ports.map((port): [number, number] => [1 / port.referenceOhm, 0]),
      ...(this.setup.loads ?? []).map((load): [number, number] => {
        const [zr, zi] = load.impedance(fHz);
        const d = zr * zr + zi * zi;
        if (!(d > 0)) throw new Error(`load "${load.id}" has zero impedance at ${fHz / 1e9} GHz: model a short as copper`);
        return [zr / d, -zi / d];
      }),
    ];
    admittances.forEach(([yr, yi], i) => {
      // j k0 eta0 (yr + j yi) = k0 eta0 (-yi + j yr)
      const gr = -k0 * ETA0_OHM * yi, gi = k0 * ETA0_OHM * yr;
      const { weights } = this.portDofs[i];
      const m = weights.length;
      for (let p = 0; p < m; p++) for (let q = 0; q < m; q++) {
        const at = this.portSlots[i][p * m + q];
        re[at] += gr * weights[p] * weights[q];
        im[at] += gi * weights[p] * weights[q];
      }
    });
    return { n: this.unknowns, colStart: this.pattern.colStart, row: this.pattern.row, re, im };
  }

  /** Fill-reducing order of the unknowns (computed once). */
  ordering(a: Csc): Int32Array {
    if (!this.perm) {
      const [xs, ys, zs] = this.unknownPositions();
      this.perm = separatorNestedDissection(a, xs, ys, zs);
    }
    return this.perm;
  }

  /**
   * Solve at one frequency, exciting the ports in `excite` (indices into
   * portIds) one at a time: a 1 V Thevenin source on a lumped port, a unit
   * incident mode on a wave port. S is in power waves, so lumped and wave
   * ports mix.
   */
  solve(fHz: number, excite: number[] = this.portIds.map((_, i) => i), factorize: FactorizeFn = defaultFactorize): DrivenResult {
    const t0 = performance.now();
    const a = this.assemble(fHz);
    const t1 = performance.now();
    const factor = factorize(a, this.ordering(a));
    const t2 = performance.now();
    const k0 = (2 * Math.PI * fHz) / C0_MM_PER_S;
    const lumped = this.setup.ports;
    const waves = this.setup.wavePorts ?? [];
    const modes = waves.map((p) => p.mode(fHz));
    const count = this.portIds.length;
    const s: DrivenResult['s'] = this.portIds.map(() => this.portIds.map(() => null));
    const fields = new Map<number, CVec>();
    const sourceVolts = 1;
    // Power-wave amplitude (sqrt W, peak phasors: P = |b|^2 / 2) of the incident wave and of the outgoing one.
    const incident = (i: number) => {
      if (i < lumped.length) return sourceVolts / (2 * Math.sqrt(lumped[i].referenceOhm));
      if (i < lumped.length + waves.length) return Math.sqrt(this.waveLoads[i - lumped.length].norm / modes[i - lumped.length].waveOhm);
      return 1;
    };
    // Modal ports: u per port as a full-length vector, and Y = A0^-1 U with the Woodbury capacitance matrix.
    const modal = this.setup.modalPorts ?? [];
    const first = lumped.length + waves.length;
    const us = modal.map((port, m) => {
      const { u } = port.mode(fHz);
      const full = { re: new Float64Array(this.unknowns), im: new Float64Array(this.unknowns) };
      this.modalDofs[m].forEach((d, k) => {
        if (d < 0) return;
        full.re[d] += u.re[k];
        full.im[d] += u.im[k];
      });
      return full;
    });
    const ys = us.map((u) => factor.solveRefined(u));
    const dotT = (p: CVec, q: CVec): [number, number] => {
      let re = 0, im = 0;
      for (let k = 0; k < p.re.length; k++) { re += p.re[k] * q.re[k] - p.im[k] * q.im[k]; im += p.re[k] * q.im[k] + p.im[k] * q.re[k]; }
      return [re, im];
    };
    // (C^-1 + U^T Y), C = j k0 eta0 I: C^-1 = -j / (k0 eta0).
    const kCount = modal.length;
    const cap: Array<Array<[number, number]>> = us.map((u, p) => ys.map((y, q) => {
      const [re, im] = dotT(u, y);
      return p === q ? [re, im - 1 / (k0 * ETA0_OHM)] : [re, im];
    }));
    const solveWithModal = (b: CVec): CVec => {
      const x = factor.solveRefined(b);
      if (kCount === 0) return x;
      const rhs = us.map((u) => dotT(u, x));
      const z = solveSmallComplex(cap, rhs);
      for (let q = 0; q < kCount; q++) {
        const [zr, zi] = z[q];
        for (let k = 0; k < x.re.length; k++) {
          x.re[k] -= ys[q].re[k] * zr - ys[q].im[k] * zi;
          x.im[k] -= ys[q].re[k] * zi + ys[q].im[k] * zr;
        }
      }
      return x;
    };
    for (const i of excite) {
      const b = { re: new Float64Array(this.unknowns), im: new Float64Array(this.unknowns) };
      if (i < lumped.length) {
        const norton = sourceVolts / lumped[i].referenceOhm;
        const { dofs, weights } = this.portDofs[i];
        dofs.forEach((d, k) => { b.im[d] += k0 * ETA0_OHM * norton * weights[k]; });
      } else if (i < first) {
        const w = i - lumped.length;
        const { dofs, weights } = this.waveLoads[w];
        const scale = (2 * modes[w].beta) / modes[w].muR;
        dofs.forEach((d, k) => { b.im[d] += scale * weights[k]; });
      } else {
        // 2 a j k0 eta0 u with a = 1
        const u = us[i - first];
        const g = 2 * k0 * ETA0_OHM;
        for (let k = 0; k < this.unknowns; k++) { b.re[k] -= g * u.im[k]; b.im[k] += g * u.re[k]; }
      }
      const x = solveWithModal(b);
      const aIn = incident(i);
      for (let j = 0; j < count; j++) {
        let out: [number, number];
        if (j < lumped.length) {
          // b_j = (V - Z0 I) / (2 sqrt Z0); with the source in the loop V - Z0 I = 2 V - V_s.
          const v = this.portVoltage(j, x);
          const z0 = lumped[j].referenceOhm;
          out = j === i ? [(2 * v[0] - sourceVolts) / (2 * Math.sqrt(z0)), (2 * v[1]) / (2 * Math.sqrt(z0))] : [v[0] / Math.sqrt(z0), v[1] / Math.sqrt(z0)];
        } else if (j < first) {
          const w = j - lumped.length;
          const { dofs, weights, norm } = this.waveLoads[w];
          let re = 0, im = 0;
          dofs.forEach((d, k) => { re += weights[k] * x.re[d]; im += weights[k] * x.im[d]; });
          // Mode amplitude of the outgoing wave: total minus the unit incident one on the excited port.
          let ar = re / norm, ai = im / norm;
          if (j === i) ar -= 1;
          const scale = Math.sqrt(norm / modes[w].waveOhm);
          out = [ar * scale, ai * scale];
        } else {
          // b = u^T x - a; amplitude 1 of a mode normalized to integral (e x h) . n = 1 carries 1/2 W, i.e. power wave 1.
          const [re, im] = dotT(us[j - first], x);
          out = [re - (j === i ? 1 : 0), im];
        }
        s[j][i] = [out[0] / aIn, out[1] / aIn];
      }
      fields.set(i, this.edgeVoltages(x));
    }
    const t3 = performance.now();
    return {
      fHz, s, fields,
      stats: { unknowns: this.unknowns, nonzeros: a.row.length, fill: factor.fill, assembleMs: t1 - t0, factorMs: t2 - t1, solveMs: t3 - t2 },
    };
  }

  /** V = q^T x for port j. */
  portVoltage(j: number, x: CVec): [number, number] {
    const { dofs, weights } = this.portDofs[j];
    let vr = 0, vi = 0;
    dofs.forEach((d, k) => { vr += weights[k] * x.re[d]; vi += weights[k] * x.im[d]; });
    return [vr, vi];
  }

  /** Unknowns spread back onto every basis function (order 1: every edge's voltage; conductors 0). */
  edgeVoltages(x: CVec): CVec {
    const out = { re: new Float64Array(this.functionCount), im: new Float64Array(this.functionCount) };
    for (let e = 0; e < this.functionCount; e++) {
      const d = this.dofOfFunction[e];
      if (d >= 0) { out.re[e] = x.re[d]; out.im[e] = x.im[d]; }
    }
    return out;
  }
}

export interface Factorization {
  fill: number;
  solveRefined(b: CVec): CVec;
  /** A cheap approximate inverse, when solveRefined is itself iterative (a float32 factor); krylov.ts preconditions other matrices with it. */
  precondition?: (v: CVec) => CVec;
}
export type FactorizeFn = (a: Csc, perm: Int32Array) => Factorization;
/** The supernodal LDL^T (supernodal.ts): same answers as the scalar LdlFactor, several times faster in 3D. */
export const defaultFactorize: FactorizeFn = (a, perm) => new SupernodalLdl(a, perm);

/** Indices of TET_EDGE_NODES, exported for callers that walk tets' edges. */
export { TET_EDGE_NODES };

/**
 * g^T B^-1 g for the tangential mass matrix B of a set of faces over the
 * unknowns `dofs` (load g = weights), by conjugate gradients (B is a small,
 * well-conditioned mass matrix). `faceDofs` gives a sorted face's unknowns
 * (-1 fixed) in triangle basis order.
 */
function projectedSquaredNorm(nodes: Float64Array, order: ElementOrder, faces: Int32Array, dofs: number[], weights: Float64Array, faceDofs: (tri: [number, number, number]) => Int32Array): number {
  const local = new Map<number, number>();
  dofs.forEach((d, k) => local.set(d, k));
  const n = dofs.length;
  const m = triangleBasis(order).count;
  const entries: Array<[number, number, number]> = [];
  const b = new Float64Array(m * m);
  for (let f = 0; f < faces.length / 3; f++) {
    const tri = sortedTriangle(faces, f);
    triangleMassOfOrder(order, nodes, tri[0], tri[1], tri[2], b);
    const idx = Array.from(faceDofs(tri), (dof) => (dof >= 0 ? local.get(dof) ?? -1 : -1));
    for (let p = 0; p < m; p++) for (let q = 0; q < m; q++) {
      if (idx[p] < 0 || idx[q] < 0) continue;
      entries.push([idx[p], idx[q], b[m * p + q]]);
    }
  }
  const apply = (x: Float64Array, y: Float64Array) => { y.fill(0); for (const [r, c, v] of entries) y[r] += v * x[c]; };
  const x = new Float64Array(n), r = Float64Array.from(weights), p = Float64Array.from(weights), ap = new Float64Array(n);
  let rr = r.reduce((acc, v) => acc + v * v, 0);
  const stop = rr * 1e-28;
  for (let it = 0; it < 10 * n && rr > stop; it++) {
    apply(p, ap);
    const alpha = rr / p.reduce((acc, v, k) => acc + v * ap[k], 0);
    for (let k = 0; k < n; k++) { x[k] += alpha * p[k]; r[k] -= alpha * ap[k]; }
    const next = r.reduce((acc, v) => acc + v * v, 0);
    for (let k = 0; k < n; k++) p[k] = r[k] + (next / rr) * p[k];
    rr = next;
  }
  return weights.reduce((acc, v, k) => acc + v * x[k], 0);
}

/** Solve a small dense complex system by Gaussian elimination with partial pivoting. */
function solveSmallComplex(matrix: Array<Array<[number, number]>>, rhs: Array<[number, number]>): Array<[number, number]> {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row.map((v) => [v[0], v[1]] as [number, number]), [rhs[i][0], rhs[i][1]] as [number, number]]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.hypot(...a[r][c]) > Math.hypot(...a[pivot][c])) pivot = r;
    [a[c], a[pivot]] = [a[pivot], a[c]];
    const [pr, pi] = a[c][c];
    const d = pr * pr + pi * pi;
    if (d === 0) throw new Error('singular modal port coupling matrix');
    for (let r = c + 1; r < n; r++) {
      const [vr, vi] = a[r][c];
      const fr = (vr * pr + vi * pi) / d, fi = (vi * pr - vr * pi) / d;
      for (let k = c; k <= n; k++) {
        a[r][k] = [a[r][k][0] - (fr * a[c][k][0] - fi * a[c][k][1]), a[r][k][1] - (fr * a[c][k][1] + fi * a[c][k][0])];
      }
    }
  }
  const x: Array<[number, number]> = Array.from({ length: n }, () => [0, 0]);
  for (let r = n - 1; r >= 0; r--) {
    let [sr, si] = a[r][n];
    for (let k = r + 1; k < n; k++) { sr -= a[r][k][0] * x[k][0] - a[r][k][1] * x[k][1]; si -= a[r][k][0] * x[k][1] + a[r][k][1] * x[k][0]; }
    const [pr, pi] = a[r][r];
    const d = pr * pr + pi * pi;
    x[r] = [(sr * pr + si * pi) / d, (si * pr - sr * pi) / d];
  }
  return x;
}
