/**
 * Lowest-order Nedelec (edge) elements on bricks: the 3D finite-element
 * discretisation of curl (nu curl E) = k0^2 eps E on NobuRF's rectilinear
 * mesh (mesh.ts), for the eigenmode solver (eigenmode.ts).
 *
 * One unknown per mesh edge: the tangential E at the edge, as in the Yee
 * grid, but the field inside a cell is the trilinear-in-the-transverse
 * interpolation of its 12 edges (Jin, "The Finite Element Method in
 * Electromagnetics", 3rd ed., section 8.4) rather than a staggered sample.
 * The mass matrix is the exact integral of eps E_i . E_j over the cell (the
 * "consistent" mass), which couples the four parallel edges of a cell; the
 * Yee grid is the same element with that mass lumped onto the diagonal. The
 * two therefore bracket a resonance from opposite sides on a uniform mesh:
 * consistent mass reads high, lumped mass (FDTD) reads low.
 *
 * Materials are diagonal tensors per cell (complex, eps' - j eps'' for the
 * e^{jwt} convention), so a stretched-coordinate PML is just another
 * material. nu is the inverse relative permeability.
 *
 * Basis on a cell [0, a] x [0, b] x [0, c] with phi0(u) = 1 - u/h and
 * phi1(u) = u/h along each axis:
 *   x edge (p, q) at y = p b, z = q c:  N = x phi_p(y) phi_q(z)
 *   y edge (p, q) at x = p a, z = q c:  N = y phi_p(x) phi_q(z)
 *   z edge (p, q) at x = p a, y = q b:  N = z phi_p(x) phi_q(y)
 * Every integral splits into 1D integrals of phi and its derivative, done in
 * closed form below (elementMatrices).
 */
import type { MeshLines } from '../shared/mesh_lines';
import type { Csc } from './sparse';

/** A diagonal tensor per cell: re[axis][cell], im[axis][cell]. */
export interface CellTensor {
  re: [Float64Array, Float64Array, Float64Array];
  im: [Float64Array, Float64Array, Float64Array];
}

export interface BrickModel {
  /** Node lines in mm. */
  mesh: MeshLines;
  /** Relative permittivity per cell and axis. */
  eps: CellTensor;
  /** Inverse relative permeability per cell and axis. */
  nu: CellTensor;
  /** 1 on edges held at zero tangential E (PEC), by global edge id (edgeId). */
  pec: Uint8Array;
  /** 1 on cells of a perfectly matched layer (pml.ts): left out of stored energy and loss. */
  pml?: Uint8Array;
}

/** Node counts per axis and edge counts per direction. */
export interface BrickLayout {
  nx: number;
  ny: number;
  nz: number;
  cells: number;
  /** Ex edges: (nx - 1) ny nz, then Ey: nx (ny - 1) nz, then Ez: nx ny (nz - 1). */
  ex: number;
  ey: number;
  ez: number;
  edges: number;
}

export function layoutOf(mesh: MeshLines): BrickLayout {
  const [nx, ny, nz] = [mesh.x.length, mesh.y.length, mesh.z.length];
  if (nx < 2 || ny < 2 || nz < 2) throw new Error(`brick mesh needs at least 2 lines per axis, got ${nx} x ${ny} x ${nz}`);
  // Every caller gets its layout here, so this is the one place a zero-width or reversed cell
  // (which would divide by zero in the stiffness and the gradient) is caught.
  for (const [name, lines] of [['x', mesh.x], ['y', mesh.y], ['z', mesh.z]] as const) {
    for (let n = 0; n < lines.length; n++) {
      if (!Number.isFinite(lines[n])) throw new Error(`brick mesh line ${name}[${n}] is ${lines[n]}, not a finite number`);
      if (n > 0 && !(lines[n] > lines[n - 1])) throw new Error(`brick mesh lines must increase strictly: ${name}[${n - 1}] = ${lines[n - 1]}, ${name}[${n}] = ${lines[n]}`);
    }
  }
  const ex = (nx - 1) * ny * nz;
  const ey = nx * (ny - 1) * nz;
  const ez = nx * ny * (nz - 1);
  return { nx, ny, nz, cells: (nx - 1) * (ny - 1) * (nz - 1), ex, ey, ez, edges: ex + ey + ez };
}

export const cellId = (layout: BrickLayout, i: number, j: number, k: number) => i + (layout.nx - 1) * (j + (layout.ny - 1) * k);

/**
 * Visit every cell, i fastest (the cellId order), with its cell id. assemble keeps its own
 * loop, with the cell sizes hoisted per row: the callback measured about 1 % slower there.
 */
export function forEachCell(layout: BrickLayout, visit: (i: number, j: number, k: number, cell: number) => void): void {
  let cell = 0;
  for (let k = 0; k < layout.nz - 1; k++) for (let j = 0; j < layout.ny - 1; j++) for (let i = 0; i < layout.nx - 1; i++) visit(i, j, k, cell++);
}

/** Global id of node (i, j, k), x fastest: the FDTD's node order too (one array per axis). */
export const nodeId = (layout: BrickLayout, i: number, j: number, k: number) => i + layout.nx * (j + layout.ny * k);

/** Global id of the edge along `axis` (0 x, 1 y, 2 z) starting at node (i, j, k). */
export function edgeId(layout: BrickLayout, axis: number, i: number, j: number, k: number): number {
  if (axis === 0) return i + (layout.nx - 1) * (j + layout.ny * k);
  if (axis === 1) return layout.ex + i + layout.nx * (j + (layout.ny - 1) * k);
  return layout.ex + layout.ey + i + layout.nx * (j + layout.ny * k);
}

/** Axis and start node of a global edge id. */
export function edgeAt(layout: BrickLayout, id: number): { axis: number; i: number; j: number; k: number } {
  if (id < layout.ex) {
    const w = layout.nx - 1;
    return { axis: 0, i: id % w, j: Math.floor(id / w) % layout.ny, k: Math.floor(id / (w * layout.ny)) };
  }
  if (id < layout.ex + layout.ey) {
    const r = id - layout.ex;
    return { axis: 1, i: r % layout.nx, j: Math.floor(r / layout.nx) % (layout.ny - 1), k: Math.floor(r / (layout.nx * (layout.ny - 1))) };
  }
  const r = id - layout.ex - layout.ey;
  return { axis: 2, i: r % layout.nx, j: Math.floor(r / layout.nx) % layout.ny, k: Math.floor(r / (layout.nx * layout.ny)) };
}

/**
 * Global ids of the 12 edges of cell (i, j, k), in local order: x edges
 * 0..3 at local index p + 2 q (p along y, q along z), y edges 4..7
 * (p along x, q along z), z edges 8..11 (p along x, q along y).
 */
export function cellEdges(layout: BrickLayout, i: number, j: number, k: number, out = new Int32Array(12)): Int32Array {
  for (let q = 0; q < 2; q++) {
    for (let p = 0; p < 2; p++) {
      out[p + 2 * q] = edgeId(layout, 0, i, j + p, k + q);
      out[4 + p + 2 * q] = edgeId(layout, 1, i + p, j, k + q);
      out[8 + p + 2 * q] = edgeId(layout, 2, i + p, j + q, k);
    }
  }
  return out;
}

/**
 * Corner c of a cell is node (i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2)). Local edge s
 * (cellEdges order) runs from corner LOCAL_EDGE_ENDS[s][0] to LOCAL_EDGE_ENDS[s][1], in the
 * + direction of its axis, so a gradient on it is (phi[to] - phi[from]) / length.
 */
export const LOCAL_EDGE_ENDS: ReadonlyArray<readonly [number, number]> = Array.from({ length: 12 }, (_, s) => {
  const [axis, p, q] = [s >> 2, s & 1, (s >> 1) & 1];
  // x edges: p along y, q along z; y edges: p along x, q along z; z edges: p along x, q along y.
  const from = axis === 0 ? 2 * p + 4 * q : axis === 1 ? p + 4 * q : p + 2 * q;
  return [from, from + (1 << axis)] as const;
});

/** Size (mm) of cell (i, j, k) along x, y, z. */
export function cellSize(mesh: MeshLines, i: number, j: number, k: number): [number, number, number] {
  return [mesh.x[i + 1] - mesh.x[i], mesh.y[j + 1] - mesh.y[j], mesh.z[k + 1] - mesh.z[k]];
}

/** Length (mm) of the edge along `axis` starting at node (i, j, k). */
export function edgeLength(mesh: MeshLines, axis: number, i: number, j: number, k: number): number {
  return axis === 0 ? mesh.x[i + 1] - mesh.x[i] : axis === 1 ? mesh.y[j + 1] - mesh.y[j] : mesh.z[k + 1] - mesh.z[k];
}

/** Midpoint (mm) of a global edge. */
export function edgeMidpoint(mesh: MeshLines, layout: BrickLayout, id: number): [number, number, number] {
  const { axis, i, j, k } = edgeAt(layout, id);
  const x = axis === 0 ? (mesh.x[i] + mesh.x[i + 1]) / 2 : mesh.x[i];
  const y = axis === 1 ? (mesh.y[j] + mesh.y[j + 1]) / 2 : mesh.y[j];
  const z = axis === 2 ? (mesh.z[k] + mesh.z[k + 1]) / 2 : mesh.z[k];
  return [x, y, z];
}

/** Isotropic, uniform materials over every cell: eps' - j eps'' and nu = 1. */
export function uniformTensor(cells: number, re: number, im = 0): CellTensor {
  const make = (v: number) => new Float64Array(cells).fill(v);
  return { re: [make(re), make(re), make(re)], im: [make(im), make(im), make(im)] };
}

export type BoxFace = 'x_min' | 'x_max' | 'y_min' | 'y_max' | 'z_min' | 'z_max';
export const BOX_FACES: readonly BoxFace[] = ['x_min', 'x_max', 'y_min', 'y_max', 'z_min', 'z_max'];

/** Mark the edges tangential to the given box faces as PEC (in place). */
export function pecWalls(layout: BrickLayout, pec: Uint8Array, faces: readonly BoxFace[]): Uint8Array {
  const on = new Set(faces);
  for (let id = 0; id < layout.edges; id++) {
    const { axis, i, j, k } = edgeAt(layout, id);
    if ((axis !== 0 && ((on.has('x_min') && i === 0) || (on.has('x_max') && i === layout.nx - 1)))
      || (axis !== 1 && ((on.has('y_min') && j === 0) || (on.has('y_max') && j === layout.ny - 1)))
      || (axis !== 2 && ((on.has('z_min') && k === 0) || (on.has('z_max') && k === layout.nz - 1)))) pec[id] = 1;
  }
  return pec;
}

/** 1D integrals on [0, h]: P = int phi_i phi_j, S = int phi_i' phi_j'. Slopes s_i = int phi_i' = -1, +1. */
const SLOPE = [-1, 1];
/** Exported for the energy sums of losses.ts, which apply this consistent mass without building it. */
export const pInt = (h: number, i: number, j: number) => (i === j ? h / 3 : h / 6);
const sInt = (h: number, i: number, j: number) => (i === j ? 1 / h : -1 / h);

/** Element matrices of one cell, 12 x 12 row-major: stiffness K and mass M, real and imaginary parts. */
export interface ElementMatrices {
  kRe: Float64Array;
  kIm: Float64Array;
  mRe: Float64Array;
  mIm: Float64Array;
}

export const newElementMatrices = (): ElementMatrices => ({ kRe: new Float64Array(144), kIm: new Float64Array(144), mRe: new Float64Array(144), mIm: new Float64Array(144) });

/** Add (re, im) at (r, s) and its mirror (s, r): both element matrices are symmetric, so only s >= r is computed. */
function addSymmetric(targetRe: Float64Array, targetIm: Float64Array, r: number, s: number, re: number, im: number): void {
  targetRe[12 * r + s] += re; targetIm[12 * r + s] += im;
  if (r !== s) { targetRe[12 * s + r] += re; targetIm[12 * s + r] += im; }
}

/**
 * M = int N_i . eps N_j of one cell of size (a, b, c), diagonal eps given as [re, im] per axis,
 * into out.mRe / out.mIm. Only parallel edges couple: along * P(t1) * P(t2) for the two transverse axes.
 */
export function elementMass(a: number, b: number, c: number, eps: ReadonlyArray<readonly [number, number]>, out: Pick<ElementMatrices, 'mRe' | 'mIm'>): void {
  const { mRe, mIm } = out;
  mRe.fill(0); mIm.fill(0);
  // Per local edge block (x, y, z edges): its length, then the two transverse sizes in cellEdges order.
  const blocks = [[a, b, c], [b, a, c], [c, a, b]];
  for (let axis = 0; axis < 3; axis++) {
    const [along, t1, t2] = blocks[axis];
    const e = eps[axis];
    const base = 4 * axis;
    for (let q = 0; q < 2; q++) for (let p = 0; p < 2; p++) {
      const r = base + p + 2 * q;
      for (let q2 = 0; q2 < 2; q2++) for (let p2 = 0; p2 < 2; p2++) {
        const s = base + p2 + 2 * q2;
        if (s < r) continue;
        const mass = along * pInt(t1, p, p2) * pInt(t2, q, q2);
        addSymmetric(mRe, mIm, r, s, e[0] * mass, e[1] * mass);
      }
    }
  }
}

/**
 * Element matrices of one cell, 12 x 12 row-major, real and imaginary parts:
 * K = int curl N_i . nu curl N_j and M = int N_i . eps N_j, for cell sizes
 * (a, b, c) and diagonal nu, eps given as [re, im] per axis.
 */
export function elementMatrices(
  a: number, b: number, c: number,
  nu: ReadonlyArray<readonly [number, number]>, eps: ReadonlyArray<readonly [number, number]>,
  out: ElementMatrices,
): ElementMatrices {
  elementMass(a, b, c, eps, out);
  const { kRe, kIm } = out;
  kRe.fill(0); kIm.fill(0);
  const [nx, ny, nz] = nu;
  // Lengths along an edge, and across it (the two transverse axes in order).
  const blocks: Array<{ base: number; along: number; t1: number; t2: number; n1: readonly [number, number]; n2: readonly [number, number] }> = [
    // x edges: transverse y (p), z (q). curl = (0, phi_p(y) phi_q'(z), -phi_p'(y) phi_q(z)): nu_y with P_y S_z, nu_z with S_y P_z.
    { base: 0, along: a, t1: b, t2: c, n1: ny, n2: nz },
    // y edges: transverse x (p), z (q). curl = (-phi_p(x) phi_q'(z), 0, phi_p'(x) phi_q(z)): nu_x with P_x S_z, nu_z with S_x P_z.
    { base: 4, along: b, t1: a, t2: c, n1: nx, n2: nz },
    // z edges: transverse x (p), y (q). curl = (phi_p(x) phi_q'(y), -phi_p'(x) phi_q(y), 0): nu_x with P_x S_y, nu_y with S_x P_y.
    { base: 8, along: c, t1: a, t2: b, n1: nx, n2: ny },
  ];
  for (const { base, along, t1, t2, n1, n2 } of blocks) {
    for (let q = 0; q < 2; q++) for (let p = 0; p < 2; p++) {
      const r = base + p + 2 * q;
      for (let q2 = 0; q2 < 2; q2++) for (let p2 = 0; p2 < 2; p2++) {
        const s = base + p2 + 2 * q2;
        if (s < r) continue;
        // n1 multiplies the curl component that varies as phi(t1) phi'(t2); n2 the one as phi'(t1) phi(t2).
        const w1 = along * pInt(t1, p, p2) * sInt(t2, q, q2);
        const w2 = along * sInt(t1, p, p2) * pInt(t2, q, q2);
        addSymmetric(kRe, kIm, r, s, n1[0] * w1 + n2[0] * w2, n1[1] * w1 + n2[1] * w2);
      }
    }
  }
  // Cross blocks: one shared curl component each.
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
    // x edge (p = j along y, q = k along z) with y edge (p = i along x, q = k2 along z): z component
    //   (-phi_j'(y) phi_k(z)) (phi_i'(x) phi_k2(z)) nu_z -> -nu_z s_i s_j P_z(k, k2).
    for (let k2 = 0; k2 < 2; k2++) {
      const w = -SLOPE[i] * SLOPE[j] * pInt(c, k, k2);
      addSymmetric(kRe, kIm, j + 2 * k, 4 + i + 2 * k2, nz[0] * w, nz[1] * w);
    }
    // x edge (p = j along y, q = k along z) with z edge (p = i along x, q = j2 along y): y component
    //   (phi_j(y) phi_k'(z)) (-phi_i'(x) phi_j2(y)) nu_y -> -nu_y s_i s_k P_y(j, j2).
    for (let j2 = 0; j2 < 2; j2++) {
      const w = -SLOPE[i] * SLOPE[k] * pInt(b, j, j2);
      addSymmetric(kRe, kIm, j + 2 * k, 8 + i + 2 * j2, ny[0] * w, ny[1] * w);
    }
    // y edge (p = i along x, q = k along z) with z edge (p = i2 along x, q = j along y): x component
    //   (-phi_i(x) phi_k'(z)) (phi_i2(x) phi_j'(y)) nu_x -> -nu_x s_j s_k P_x(i, i2).
    for (let i2 = 0; i2 < 2; i2++) {
      const w = -SLOPE[j] * SLOPE[k] * pInt(a, i, i2);
      addSymmetric(kRe, kIm, 4 + i + 2 * k, 8 + i2 + 2 * j, nx[0] * w, nx[1] * w);
    }
  }
  return out;
}

export interface Assembled {
  /** Curl-curl (stiffness) and mass matrices over the free edges. */
  k: Csc;
  m: Csc;
  /** Unknown of each global edge, -1 on PEC edges. */
  dofOfEdge: Int32Array;
  /** Global edge of each unknown. */
  edgeOfDof: Int32Array;
  /** Edge midpoints (mm) per unknown, for the fill-reducing ordering. */
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  layout: BrickLayout;
}

/**
 * K and M over the free edges. The sparsity pattern comes from the mesh
 * (an edge couples to the edges of the up to four cells around it), then each
 * cell's element matrices are scattered in, so memory stays at the final
 * nonzeros rather than one triplet per element entry.
 */
export function assemble(model: BrickModel): Assembled {
  const { mesh } = model;
  const layout = layoutOf(mesh);
  if (model.pec.length !== layout.edges) throw new Error(`pec mask has ${model.pec.length} entries, the mesh has ${layout.edges} edges`);
  for (const t of [model.eps, model.nu]) for (const part of [t.re, t.im]) for (const arr of part) {
    if (arr.length !== layout.cells) throw new Error(`material array has ${arr.length} cells, the mesh has ${layout.cells}`);
  }
  const dofOfEdge = new Int32Array(layout.edges).fill(-1);
  const free: number[] = [];
  for (let e = 0; e < layout.edges; e++) if (!model.pec[e]) dofOfEdge[e] = free.push(e) - 1;
  const n = free.length;
  if (n === 0) throw new Error('every edge is PEC: nothing to solve');
  const edgeOfDof = Int32Array.from(free);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  for (let d = 0; d < n; d++) [x[d], y[d], z[d]] = edgeMidpoint(mesh, layout, edgeOfDof[d]);

  const local = new Int32Array(12);
  const localDof = (i: number, j: number, k: number) => {
    cellEdges(layout, i, j, k, local);
    for (let s = 0; s < 12; s++) local[s] = dofOfEdge[local[s]];
    return local;
  };
  // Cells around an edge: along its axis it lies in one cell column; across, up to two cells per transverse axis.
  const cellsAround = (id: number, visit: (i: number, j: number, k: number) => void) => {
    const { axis, i, j, k } = edgeAt(layout, id);
    const range = (ax: number, v: number, nodes: number) => (ax === axis ? [v] : [v - 1, v].filter((u) => u >= 0 && u < nodes - 1));
    for (const ck of range(2, k, layout.nz)) for (const cj of range(1, j, layout.ny)) for (const ci of range(0, i, layout.nx)) visit(ci, cj, ck);
  };

  // Pattern, column by column (the matrices are symmetric, so rows = columns).
  const patterns = [] as Array<{ colStart: Int32Array; row: Int32Array }>;
  for (const massOnly of [false, true]) {
    const marker = new Int32Array(n).fill(-1);
    const colStart = new Int32Array(n + 1);
    const rows: number[] = [];
    const col: number[] = [];
    for (let d = 0; d < n; d++) {
      col.length = 0;
      const axisOf = edgeAt(layout, edgeOfDof[d]).axis;
      cellsAround(edgeOfDof[d], (ci, cj, ck) => {
        const dofs = localDof(ci, cj, ck);
        for (let s = 0; s < 12; s++) {
          const r = dofs[s];
          // The mass couples parallel edges only.
          if (r < 0 || marker[r] === d || (massOnly && Math.floor(s / 4) !== axisOf)) continue;
          marker[r] = d;
          col.push(r);
        }
      });
      col.sort((p, q) => p - q);
      for (const r of col) rows.push(r);
      colStart[d + 1] = rows.length;
    }
    patterns.push({ colStart, row: Int32Array.from(rows) });
  }
  const [kPat, mPat] = patterns;
  const k: Csc = { n, colStart: kPat.colStart, row: kPat.row, re: new Float64Array(kPat.row.length), im: new Float64Array(kPat.row.length) };
  const m: Csc = { n, colStart: mPat.colStart, row: mPat.row, re: new Float64Array(mPat.row.length), im: new Float64Array(mPat.row.length) };

  const position = new Int32Array(n).fill(-1);
  const element = newElementMatrices();
  const nuCell: Array<[number, number]> = [[0, 0], [0, 0], [0, 0]];
  const epsCell: Array<[number, number]> = [[0, 0], [0, 0], [0, 0]];
  const scatter = (mat: Csc, dofs: Int32Array, re: Float64Array, im: Float64Array, massOnly: boolean) => {
    for (let s = 0; s < 12; s++) {
      const cd = dofs[s];
      if (cd < 0) continue;
      for (let p = mat.colStart[cd]; p < mat.colStart[cd + 1]; p++) position[mat.row[p]] = p;
      for (let r = 0; r < 12; r++) {
        const rd = dofs[r];
        if (rd < 0 || (massOnly && Math.floor(r / 4) !== Math.floor(s / 4))) continue;
        const at = position[rd];
        mat.re[at] += re[12 * r + s];
        mat.im[at] += im[12 * r + s];
      }
    }
  };
  for (let ck = 0; ck < layout.nz - 1; ck++) {
    const c = mesh.z[ck + 1] - mesh.z[ck];
    for (let cj = 0; cj < layout.ny - 1; cj++) {
      const b = mesh.y[cj + 1] - mesh.y[cj];
      for (let ci = 0; ci < layout.nx - 1; ci++) {
        const a = mesh.x[ci + 1] - mesh.x[ci];
        const dofs = localDof(ci, cj, ck);
        if (dofs.every((d) => d < 0)) continue;
        const cell = cellId(layout, ci, cj, ck);
        for (let ax = 0; ax < 3; ax++) {
          nuCell[ax][0] = model.nu.re[ax][cell]; nuCell[ax][1] = model.nu.im[ax][cell];
          epsCell[ax][0] = model.eps.re[ax][cell]; epsCell[ax][1] = model.eps.im[ax][cell];
        }
        elementMatrices(a, b, c, nuCell, epsCell, element);
        scatter(k, dofs, element.kRe, element.kIm, false);
        scatter(m, dofs, element.mRe, element.mIm, true);
      }
    }
  }
  return { k, m, dofOfEdge, edgeOfDof, x, y, z, layout };
}

/**
 * Fill-reducing order of the unknowns by nested dissection on the mesh
 * itself: cut the box at a node plane across its longest side; the edges
 * lying in that plane separate the two halves exactly (an edge on one side
 * shares no cell with an edge on the other), so they go last, after both
 * halves ordered the same way. On a brick mesh this is the classic optimal
 * grid dissection (George 1973), with separators one plane thick, which a
 * coordinate split of edge midpoints only approximates.
 */
export function brickOrdering(assembled: Assembled): Int32Array {
  const { layout, edgeOfDof } = assembled;
  const n = edgeOfDof.length;
  // Twice the index-space midpoint of each edge: odd along its axis, even (on a node plane) across it.
  const doubled = [new Int32Array(n), new Int32Array(n), new Int32Array(n)];
  for (let d = 0; d < n; d++) {
    const { axis, i, j, k } = edgeAt(layout, edgeOfDof[d]);
    const at = [2 * i, 2 * j, 2 * k];
    at[axis] += 1;
    for (let ax = 0; ax < 3; ax++) doubled[ax][d] = at[ax];
  }
  const order = new Int32Array(n);
  let written = 0;
  const leaf = 64;
  const recurse = (set: Int32Array): void => {
    if (set.length <= leaf) {
      order.set(set, written);
      written += set.length;
      return;
    }
    let axis = 0;
    let lo = 0;
    let hi = -1;
    for (let ax = 0; ax < 3; ax++) {
      let [a, b] = [Infinity, -Infinity];
      for (const d of set) { a = Math.min(a, doubled[ax][d]); b = Math.max(b, doubled[ax][d]); }
      if (b - a > hi - lo) [axis, lo, hi] = [ax, a, b];
    }
    // A node plane strictly inside the span, so both halves are nonempty.
    let cut = Math.round((lo + hi) / 4) * 2;
    if (cut <= lo) cut += 2;
    if (cut >= hi) cut -= 2;
    if (hi - lo < 3 || cut <= lo || cut >= hi) {
      order.set(set, written);
      written += set.length;
      return;
    }
    const coordinate = doubled[axis];
    let [nl, nr, ns] = [0, 0, 0];
    for (const d of set) coordinate[d] < cut ? nl++ : coordinate[d] > cut ? nr++ : ns++;
    const left = new Int32Array(nl);
    const right = new Int32Array(nr);
    const separator = new Int32Array(ns);
    [nl, nr, ns] = [0, 0, 0];
    for (const d of set) {
      if (coordinate[d] < cut) left[nl++] = d;
      else if (coordinate[d] > cut) right[nr++] = d;
      else separator[ns++] = d;
    }
    recurse(left);
    recurse(right);
    order.set(separator, written);
    written += separator.length;
  };
  recurse(Int32Array.from({ length: n }, (_, d) => d));
  return order;
}
