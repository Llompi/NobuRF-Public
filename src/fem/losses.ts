/**
 * Q of an eigenmode from its field: the dielectric part by the energy ratio,
 * the conductor part by the surface-resistance perturbation (Pozar,
 * "Microwave Engineering" 4th ed., section 6.7; Harrington, "Time-Harmonic
 * Electromagnetic Fields", section 7.8).
 *
 * Dielectric. With eps = eps' - j eps'', the stored energy is
 * 2 W_e = (eps0 / 2) int eps' |E|^2 and the loss P_d = (w eps0 / 2) int eps'' |E|^2,
 * so Q_d = w 2 W_e / P_d = int eps' |E|^2 / int eps'' |E|^2. It agrees with
 * the complex eigenfrequency of eigenmode.ts to first order in the loss; on
 * an open structure the two differ by the radiation, which is how
 * radiationQ separates it.
 *
 * Conductor. A good conductor of surface resistance Rs on a PEC face loses
 * P_c = (Rs / 2) int |H_t|^2 dS, with H = j curl E / (w mu0 mu_r) for
 * e^{jwt}. At resonance the total stored energy is 2 W_e, so
 *   Q_c = w (eps0 / 2) int eps' |E|^2 / ((Rs / 2) int |curl E|_t^2 dS / (w mu0)^2)
 *       = w mu0 k0^2 int eps' |E|^2 / (Rs int |curl E|_t^2 dS)
 * (mu_r = 1 at the wall). It is first order in Rs / (w mu0 * size), which is
 * below 1e-3 for copper at microwave frequencies.
 *
 * A face is a conductor face when its four edges are PEC; it loses on each
 * side whose cell is not itself all PEC (a copper sheet loses on both sides,
 * a box wall on its inside).
 *
 * Measured by tests/fem_tet_eigen.test.ts.
 */
import { BOX_FACES, cellEdges, cellSize, edgeId, forEachCell, layoutOf, pInt, type BrickLayout, type BoxFace, type BrickModel } from './brick3d';
import type { CVec } from './sparse';
import type { Eigenmode } from './eigenmode';

const MU0 = 4e-7 * Math.PI;

/**
 * int eps' |E|^2 and int eps'' |E|^2 over the cells outside any PML (mm^3
 * times |E|^2), with the mode's consistent-mass interpolation, and the share
 * of int |E|^2 inside the PML (near 1 for a mode of the layer itself).
 */
export interface ModeEnergy { stored: number; lossy: number; pmlFraction: number }

export function modeEnergy(model: BrickModel, field: CVec): ModeEnergy {
  const { mesh } = model;
  const layout = layoutOf(mesh);
  const edges = new Int32Array(12);
  let stored = 0;
  let lossy = 0;
  let inPml = 0;
  forEachCell(layout, (i, j, k, cell) => {
    cellEdges(layout, i, j, k, edges);
    const size = cellSize(mesh, i, j, k);
    for (let axis = 0; axis < 3; axis++) {
      const [t1, t2] = axis === 0 ? [size[1], size[2]] : axis === 1 ? [size[0], size[2]] : [size[0], size[1]];
      let sum = 0;
      for (let r = 0; r < 4; r++) {
        const er = edges[4 * axis + r];
        for (let s = 0; s < 4; s++) {
          const es = edges[4 * axis + s];
          // Re(conj(E_r) E_s): the Hermitian form, so the energy is real.
          const dot = field.re[er] * field.re[es] + field.im[er] * field.im[es];
          if (dot === 0) continue;
          // Only parallel edges couple in the mass: int phi_p phi_p2 over the two transverse axes, times the length along.
          sum += dot * pInt(t1, r & 1, s & 1) * pInt(t2, r >> 1, s >> 1);
        }
      }
      sum *= size[axis];
      // In a PML, eps is the stretch, not a material: count |E|^2 there only for the PML fraction.
      if (model.pml?.[cell]) inPml += sum;
      else {
        stored += model.eps.re[axis][cell] * sum;
        lossy += -model.eps.im[axis][cell] * sum;
      }
    }
  });
  return { stored, lossy, pmlFraction: inPml / (inPml + stored || 1) };
}

/**
 * Q from dielectric loss alone; Infinity without any. `energy` is modeEnergy of the mode,
 * for a caller that already has it (the Q split of one mode needs it three times).
 */
export function dielectricQ(model: BrickModel, mode: Eigenmode, energy?: ModeEnergy): number {
  const { stored, lossy } = energy ?? modeEnergy(model, mode.field);
  return lossy > 0 ? stored / lossy : Infinity;
}

/**
 * curl E (complex, per axis: re in out[0..2], im in out[3..5]) at local point
 * (u, v, w) in [0, 1]^3 of a cell of size (a, b, c), from its 12 edge values
 * in brick3d's local order.
 */
function curlAt(edges: Int32Array, field: CVec, size: readonly number[], point: readonly number[], out: Float64Array): void {
  const [a, b, c] = size;
  const [u, v, w] = point;
  const phi = (s: number, t: number) => (s === 0 ? 1 - t : t);
  const dphi = (s: number, h: number) => (s === 0 ? -1 / h : 1 / h);
  out.fill(0);
  for (let q = 0; q < 2; q++) for (let p = 0; p < 2; p++) {
    const xe = edges[p + 2 * q];
    const ye = edges[4 + p + 2 * q];
    const ze = edges[8 + p + 2 * q];
    for (const part of [0, 1]) {
      const ex = part === 0 ? field.re[xe] : field.im[xe];
      const ey = part === 0 ? field.re[ye] : field.im[ye];
      const ez = part === 0 ? field.re[ze] : field.im[ze];
      // x edge: (0, phi_p(y) phi_q'(z), -phi_p'(y) phi_q(z)); y edge: (-phi_p(x) phi_q'(z), 0, phi_p'(x) phi_q(z));
      // z edge: (phi_p(x) phi_q'(y), -phi_p'(x) phi_q(y), 0).
      out[3 * part + 0] += -phi(p, u) * dphi(q, c) * ey + phi(p, u) * dphi(q, b) * ez;
      out[3 * part + 1] += phi(p, v) * dphi(q, c) * ex - dphi(p, a) * phi(q, v) * ez;
      out[3 * part + 2] += -dphi(p, b) * phi(q, w) * ex + dphi(p, a) * phi(q, w) * ey;
    }
  }
}

/** A face of a cell: axis of its normal, and the side (0 low, 1 high). */
interface ConductorFace { cell: [number, number, number]; normal: number; side: number; rsOhm: number }

/** Where conductor faces lose, and with what surface resistance (ohm). */
export interface ConductorSurfaces {
  /** Rs of each box wall that is PEC; a wall left out is lossless. */
  walls?: Partial<Record<BoxFace, number>>;
  /** Rs of every PEC face inside the box (copper sheets and solids); absent: lossless. */
  interiorRsOhm?: number | ((normal: number, i: number, j: number, k: number) => number);
}

/**
 * Copper edges normal to the board (z edges) inside the box, off its side
 * walls: via barrels, a via one grid column wide, the sides of solid copper.
 * A face holding one is not parallel to the board, and from a project
 * (from_project.ts) only faces parallel to the board get a surface
 * resistance, so conductorQ leaves the loss on all of these out.
 */
export function verticalCopperEdges(model: BrickModel): number {
  const layout = layoutOf(model.mesh);
  let count = 0;
  for (let k = 0; k < layout.nz - 1; k++) for (let j = 1; j < layout.ny - 1; j++) for (let i = 1; i < layout.nx - 1; i++) {
    if (model.pec[edgeId(layout, 2, i, j, k)] === 1) count++;
  }
  return count;
}

function conductorFaces(model: BrickModel, layout: BrickLayout, surfaces: ConductorSurfaces): ConductorFace[] {
  const edges = new Int32Array(12);
  const out: ConductorFace[] = [];
  const cells = [layout.nx - 1, layout.ny - 1, layout.nz - 1];
  // Local edges on the low/high face normal to each axis: the 4 edges of the other two directions with that side index.
  const faceEdges = (normal: number, side: number): number[] => {
    // x normal: y edges with p (along x) = side -> 4 + side + 2q; z edges with p = side -> 8 + side + 2q.
    if (normal === 0) return [4 + side, 4 + side + 2, 8 + side, 8 + side + 2];
    // y normal: x edges with p (along y) = side -> side + 2q; z edges with q (along y) = side -> 8 + p + 2 side.
    if (normal === 1) return [side, side + 2, 8 + 2 * side, 8 + 2 * side + 1];
    // z normal: x edges with q (along z) = side -> p + 2 side; y edges with q = side -> 4 + p + 2 side.
    return [2 * side, 2 * side + 1, 4 + 2 * side, 4 + 2 * side + 1];
  };
  forEachCell(layout, (i, j, k) => {
    cellEdges(layout, i, j, k, edges);
    // A cell that is all conductor stores no field, so its faces lose nothing on its side.
    if (edges.every((e) => model.pec[e] === 1)) return;
    const at = [i, j, k];
    for (let normal = 0; normal < 3; normal++) for (let side = 0; side < 2; side++) {
      if (!faceEdges(normal, side).every((s) => model.pec[edges[s]] === 1)) continue;
      const onWall = side === 0 ? at[normal] === 0 : at[normal] === cells[normal] - 1;
      let rs: number | undefined;
      // BOX_FACES is ordered x_min, x_max, y_min, ...: normal axis then side.
      if (onWall) rs = surfaces.walls?.[BOX_FACES[2 * normal + side]];
      else {
        const r = surfaces.interiorRsOhm;
        rs = typeof r === 'function' ? r(normal, i + (normal === 0 ? side : 0), j + (normal === 1 ? side : 0), k + (normal === 2 ? side : 0)) : r;
      }
      if (rs && rs > 0) out.push({ cell: [i, j, k], normal, side, rsOhm: rs });
    }
  });
  return out;
}

/** Two-point Gauss nodes on [0, 1]: exact for the quadratic |curl E|^2 across a face. */
const GAUSS = [0.5 - 0.5 / Math.sqrt(3), 0.5 + 0.5 / Math.sqrt(3)];

/**
 * Q from conductor loss alone (surface-resistance perturbation); Infinity when no face loses.
 * `energy` is modeEnergy of the mode, for a caller that already has it.
 */
export function conductorQ(model: BrickModel, mode: Eigenmode, surfaces: ConductorSurfaces, energy?: ModeEnergy): number {
  const { mesh } = model;
  const layout = layoutOf(mesh);
  const edges = new Int32Array(12);
  const curl = new Float64Array(6);
  const point = [0, 0, 0];
  let loss = 0; // sum Rs int |curl E|_t^2 dS, ohm times |E|^2 (curl in 1/mm, area in mm^2)
  for (const { cell: [i, j, k], normal, side, rsOhm } of conductorFaces(model, layout, surfaces)) {
    cellEdges(layout, i, j, k, edges);
    const size = cellSize(mesh, i, j, k);
    const [t1, t2] = [0, 1, 2].filter((ax) => ax !== normal);
    let integral = 0;
    for (const g1 of GAUSS) for (const g2 of GAUSS) {
      point[normal] = side;
      point[t1] = g1;
      point[t2] = g2;
      curlAt(edges, mode.field, size, point, curl);
      for (const ax of [t1, t2]) integral += curl[ax] ** 2 + curl[3 + ax] ** 2;
    }
    loss += rsOhm * integral * (size[t1] * size[t2]) / 4;
  }
  if (loss === 0) return Infinity;
  const { stored } = energy ?? modeEnergy(model, mode.field);
  const omega = 2 * Math.PI * mode.fGHz * 1e9;
  const k0 = omega / 299_792_458e3; // 1/mm
  // w mu0 [ohm/m] k0^2 [1/mm^2] stored [mm^3] / (loss [ohm]): one mm left over, so * 1e-3 to metres.
  return (omega * MU0 * k0 * k0 * stored * 1e-3) / loss;
}

/** Combined Q of independent loss mechanisms: 1/Q = sum 1/Q_i. */
export function combinedQ(...parts: number[]): number {
  const inverse = parts.reduce((s, q) => s + (Number.isFinite(q) ? 1 / q : 0), 0);
  return inverse > 0 ? 1 / inverse : Infinity;
}

/**
 * Radiation Q of a mode on an open (PML) structure: the complex-frequency Q
 * holds radiation and dielectric loss, so 1/Q_rad = 1/Q - 1/Q_d.
 */
export function radiationQ(model: BrickModel, mode: Eigenmode, energy?: ModeEnergy): number {
  const inverse = 1 / mode.q - 1 / dielectricQ(model, mode, energy);
  return inverse > 0 ? 1 / inverse : Infinity;
}
