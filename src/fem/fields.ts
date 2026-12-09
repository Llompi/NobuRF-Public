/**
 * Fields from a driven FEM solution (basis coefficients, driven.ts) and the
 * a-posteriori error indicator that drives adaptive mesh refinement, at
 * either element order (basis.ts).
 *
 * In tet t, E = sum_p x_p N_p with N_p its local basis functions (the tet's
 * nodes sorted by id, so no signs) and x_p the coefficient of the global
 * function the system maps it to (DrivenSystem.tetFunction).
 *
 * Error indicator per tet (the residual estimator of R. Beck, R. Hiptmair,
 * R. H. W. Hoppe, B. Wohlmuth, "Residual based a posteriori error estimators
 * for eddy current computation", M2AN 34 (2000), adapted to the
 * time-harmonic wave equation):
 *
 *   eta_T^2 = h_T^2 ||curl nu curl E - k0^2 eps E||^2_T
 *           + sum over interior faces F of T, conductor sheets left out, of (h_F / 2) ||[n x nu curl E]||^2_F + (h_F / 2) ||[n . k0^2 eps E]||^2_F,
 *
 * with jumps across the face and each face shared half and half by its two
 * tets. curl nu curl E is zero for first-order elements and constant for
 * second-order ones (curl E is linear in L: curl of sum L_n F_n is
 * sum grad L_n x F_n). Integrals by the tet and triangle rules of basis.ts.
 *
 * Measured by tests/fem_basis.test.ts.
 */
import type { CVec } from './sparse';
import { TET_RULE, TRIANGLE_RULE, evaluateBasis, evaluateCurl, tetBasis, type ElementOrder } from './basis';
import { tetGeometry } from './nedelec_tet';
import type { DrivenMesh, TetMaterials } from './driven';

/** What the field helpers need from a DrivenSystem. */
export interface FieldSpace {
  order: ElementOrder;
  /** Local functions per tet (6 or 20). */
  local: number;
  /** Global function id of each tet's local functions. */
  tetFunction: Int32Array;
  /** The mesh with each tet's nodes sorted (DrivenSystem.setup.mesh). */
  setup: { mesh: DrivenMesh };
}

/**
 * E (or curl E with `curl`) in tet t at barycentric coordinates L, as
 * [re x, re y, re z, im x, im y, im z]. `grad` must hold the tet's
 * barycentric gradients (tetGeometry); `values` is scratch of 3 local.
 */
export function fieldInTet(space: FieldSpace, x: CVec, t: number, grad: Float64Array, L: ArrayLike<number>, out: Float64Array, values: Float64Array, curl = false): Float64Array {
  const basis = tetBasis(space.order);
  (curl ? evaluateCurl : evaluateBasis)(basis, L, grad, values);
  out.fill(0);
  const m = space.local;
  for (let p = 0; p < m; p++) {
    const g = space.tetFunction[m * t + p];
    const xr = x.re[g], xi = x.im[g];
    if (xr === 0 && xi === 0) continue;
    for (let c = 0; c < 3; c++) {
      out[c] += xr * values[3 * p + c];
      out[3 + c] += xi * values[3 * p + c];
    }
  }
  return out;
}

/** a = D v for a complex diagonal tensor D (6 numbers) and complex 3-vector v ([re x3, im x3]). */
function applyDiagonal(d: ArrayLike<number>, offset: number, v: Float64Array, out: Float64Array): Float64Array {
  for (let c = 0; c < 3; c++) {
    const [dr, di] = [d[offset + 2 * c], d[offset + 2 * c + 1]];
    out[c] = dr * v[c] - di * v[3 + c];
    out[3 + c] = dr * v[3 + c] + di * v[c];
  }
  return out;
}

const FACE_LOCAL: ReadonlyArray<readonly [number, number, number]> = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]];

/**
 * Error indicator eta_T^2 per tet (see the file comment). Tets with
 * `skip[t]` set (a PML, a conductor) get 0 and are left out of the face
 * jumps' far side too.
 */
export function errorIndicators(space: FieldSpace, x: CVec, materials: TetMaterials, k0: number, skip?: Uint8Array, sheetFaces?: Int32Array): Float64Array {
  const { nodes, tets } = space.setup.mesh;
  const tetCount = tets.length / 4;
  const m = space.local;
  const eta = new Float64Array(tetCount);
  const grad = new Float64Array(12);
  const values = new Float64Array(3 * m);
  const e = new Float64Array(6), c = new Float64Array(6), w = new Float64Array(6);
  const k02 = k0 * k0;
  // curl nu curl E per tet (constant): sum over vertices n of grad L_n x (nu curl E)(vertex n).
  const curlNuCurl = new Float64Array(6);
  const vertex = [0, 0, 0, 0];
  for (let t = 0; t < tetCount; t++) {
    if (skip?.[t]) continue;
    const volume = tetGeometry(nodes, tets, t, grad);
    curlNuCurl.fill(0);
    if (space.order > 1) {
      for (let n = 0; n < 4; n++) {
        vertex.fill(0);
        vertex[n] = 1;
        fieldInTet(space, x, t, grad, vertex, c, values, true);
        applyDiagonal(materials.nu, 6 * t, c, w);
        const [gx, gy, gz] = [grad[3 * n], grad[3 * n + 1], grad[3 * n + 2]];
        for (const o of [0, 3]) {
          curlNuCurl[o] += gy * w[o + 2] - gz * w[o + 1];
          curlNuCurl[o + 1] += gz * w[o] - gx * w[o + 2];
          curlNuCurl[o + 2] += gx * w[o + 1] - gy * w[o];
        }
      }
    }
    let integral = 0;
    for (const [l0, l1, l2, l3, weight] of TET_RULE) {
      fieldInTet(space, x, t, grad, [l0, l1, l2, l3], e, values);
      applyDiagonal(materials.eps, 6 * t, e, w);
      let r2 = 0;
      for (let k = 0; k < 6; k++) r2 += (curlNuCurl[k] - k02 * w[k]) ** 2;
      integral += weight * r2;
    }
    eta[t] = volume ** (2 / 3) * volume * integral;
  }
  // Face jumps: find each interior face's two tets by its sorted nodes.
  const nodeCount = nodes.length / 3;
  const keyOf = (a: number, b: number, d: number) => { const s = [a, b, d].sort((p, q) => p - q); return (s[0] * nodeCount + s[1]) * nodeCount + s[2]; };
  // Jumps across a conductor sheet are its surface current and charge: physical, never error.
  const sheets = new Set<number>();
  for (let f = 0; f < (sheetFaces?.length ?? 0) / 3; f++) sheets.add(keyOf(sheetFaces![3 * f], sheetFaces![3 * f + 1], sheetFaces![3 * f + 2]));
  const faceOwner = new Map<number, { t: number; local: number }>();
  const gradB = new Float64Array(12);
  const eA = new Float64Array(6), eB = new Float64Array(6), cA = new Float64Array(6), cB = new Float64Array(6), tmp = new Float64Array(6);
  for (let t = 0; t < tetCount; t++) {
    for (let local = 0; local < 4; local++) {
      const f = FACE_LOCAL[local];
      const ids = [tets[4 * t + f[0]], tets[4 * t + f[1]], tets[4 * t + f[2]]];
      const key = keyOf(ids[0], ids[1], ids[2]);
      const other = faceOwner.get(key);
      if (!other) { faceOwner.set(key, { t, local }); continue; }
      faceOwner.delete(key);
      const u = other.t;
      if (skip?.[t] || skip?.[u] || sheets.has(key)) continue;
      const p = (k: number, d: number) => nodes[3 * ids[k] + d];
      const ax = p(1, 0) - p(0, 0), ay = p(1, 1) - p(0, 1), az = p(1, 2) - p(0, 2);
      const bx = p(2, 0) - p(0, 0), by = p(2, 1) - p(0, 1), bz = p(2, 2) - p(0, 2);
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const twiceArea = Math.hypot(nx, ny, nz);
      const area = twiceArea / 2;
      const n = [nx / twiceArea, ny / twiceArea, nz / twiceArea];
      tetGeometry(nodes, tets, t, grad);
      tetGeometry(nodes, tets, u, gradB);
      // Barycentric coordinates of the face point in each tet: by node id.
      const slotIn = (tet: number) => ids.map((id) => [0, 1, 2, 3].find((k) => tets[4 * tet + k] === id)!);
      const [inA, inB] = [slotIn(t), slotIn(u)];
      const LA = [0, 0, 0, 0], LB = [0, 0, 0, 0];
      let jumps = 0;
      for (const [l0, l1, l2, weight] of TRIANGLE_RULE) {
        LA.fill(0); LB.fill(0);
        [l0, l1, l2].forEach((l, k) => { LA[inA[k]] = l; LB[inB[k]] = l; });
        fieldInTet(space, x, t, grad, LA, tmp, values); applyDiagonal(materials.eps, 6 * t, tmp, eA);
        fieldInTet(space, x, u, gradB, LB, tmp, values); applyDiagonal(materials.eps, 6 * u, tmp, eB);
        fieldInTet(space, x, t, grad, LA, tmp, values, true); applyDiagonal(materials.nu, 6 * t, tmp, cA);
        fieldInTet(space, x, u, gradB, LB, tmp, values, true); applyDiagonal(materials.nu, 6 * u, tmp, cB);
        let tangential = 0, normal = 0;
        for (const o of [0, 3]) {
          const dx = cA[o] - cB[o], dy = cA[o + 1] - cB[o + 1], dz = cA[o + 2] - cB[o + 2];
          tangential += (n[1] * dz - n[2] * dy) ** 2 + (n[2] * dx - n[0] * dz) ** 2 + (n[0] * dy - n[1] * dx) ** 2;
          normal += (k02 * (n[0] * (eA[o] - eB[o]) + n[1] * (eA[o + 1] - eB[o + 1]) + n[2] * (eA[o + 2] - eB[o + 2]))) ** 2;
        }
        jumps += weight * (tangential + normal);
      }
      const term = (Math.sqrt(area) / 2) * jumps * area;
      eta[t] += term;
      eta[u] += term;
    }
  }
  return eta;
}
