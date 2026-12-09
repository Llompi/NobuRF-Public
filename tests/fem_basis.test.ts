import { describe, expect, it } from 'vitest';
import { evaluateBasis, evaluateCurl, tetBasis, tetMatricesOfOrder, triangleBasis, triangleMassOfOrder, TRIANGLE_RULE } from '../src/fem/basis';
import { isotropic, tetGeometry, tetMatrices, triangleTangentialMass } from '../src/fem/nedelec_tet';

const nodes = Float64Array.of(0.1, -0.2, 0.05, 1.3, 0.1, -0.1, 0.2, 0.9, 0.3, -0.1, 0.25, 1.1);
const tet = Int32Array.of(0, 1, 2, 3);
const grad = new Float64Array(12);
const volume = tetGeometry(nodes, tet, 0, grad);

/** Stroud degree-3 rule is not enough for products of quadratics: use a 4x4x4 collapsed Gauss rule. */
function tetRule(): Array<[number[], number]> {
  const g = [[-0.8611363115940526, 0.3478548451374538], [-0.3399810435848563, 0.6521451548625461], [0.3399810435848563, 0.6521451548625461], [0.8611363115940526, 0.3478548451374538]];
  const out: Array<[number[], number]> = [];
  for (const [a, wa] of g) for (const [b, wb] of g) for (const [c, wc] of g) {
    const u = (a + 1) / 2, v = (b + 1) / 2, w = (c + 1) / 2;
    const x = u, y = (1 - u) * v, z = (1 - u) * (1 - v) * w;
    const jac = (1 - u) ** 2 * (1 - v) / 8;
    out.push([[1 - x - y - z, x, y, z], wa * wb * wc * jac * 6]);
  }
  return out;
}

describe('hierarchical H(curl) bases', () => {
  it('order 1 reproduces the Whitney element matrices', () => {
    const n = 6;
    const [sRe, sIm, tRe, tIm] = [0, 0, 0, 0].map(() => new Float64Array(n * n));
    const nu = isotropic(1.3, -0.2), eps = isotropic(4.4, -0.1);
    tetMatricesOfOrder(1, grad, volume, nu, eps, sRe, sIm, tRe, tIm);
    const [aRe, aIm, bRe, bIm] = [0, 0, 0, 0].map(() => new Float64Array(n * n));
    tetMatrices(nodes, tet, 0, nu, eps, aRe, aIm, bRe, bIm, new Float64Array(12));
    for (let k = 0; k < n * n; k++) {
      expect(sRe[k]).toBeCloseTo(aRe[k], 10); expect(sIm[k]).toBeCloseTo(aIm[k], 10);
      expect(tRe[k]).toBeCloseTo(bRe[k], 10); expect(tIm[k]).toBeCloseTo(bIm[k], 10);
    }
    const tri = new Float64Array(9), whitney = new Float64Array(9);
    triangleMassOfOrder(1, nodes, 0, 1, 2, tri);
    triangleTangentialMass(nodes, 0, 1, 2, whitney);
    for (let k = 0; k < 9; k++) expect(tri[k]).toBeCloseTo(whitney[k], 12);
  });

  it('order 2 matrices match quadrature of the basis, and gradient functions are curl free', () => {
    const basis = tetBasis(2);
    const n = basis.count;
    expect(n).toBe(20);
    const [sRe, sIm, tRe, tIm] = [0, 0, 0, 0].map(() => new Float64Array(n * n));
    tetMatricesOfOrder(2, grad, volume, isotropic(1), isotropic(1), sRe, sIm, tRe, tIm);
    const m = new Float64Array(n * n), s = new Float64Array(n * n);
    const v = new Float64Array(3 * n), c = new Float64Array(3 * n);
    for (const [L, w] of tetRule()) {
      evaluateBasis(basis, L, grad, v);
      evaluateCurl(basis, L, grad, c);
      for (let p = 0; p < n; p++) for (let q = 0; q < n; q++) {
        m[p * n + q] += w * volume * (v[3 * p] * v[3 * q] + v[3 * p + 1] * v[3 * q + 1] + v[3 * p + 2] * v[3 * q + 2]);
        s[p * n + q] += w * volume * (c[3 * p] * c[3 * q] + c[3 * p + 1] * c[3 * q + 1] + c[3 * p + 2] * c[3 * q + 2]);
      }
    }
    for (let k = 0; k < n * n; k++) { expect(tRe[k]).toBeCloseTo(m[k], 10); expect(sRe[k]).toBeCloseTo(s[k], 10); }
    for (let p = 6; p < 12; p++) for (let q = 0; q < n; q++) expect(Math.abs(sRe[p * n + q])).toBeLessThan(1e-12);
  });

  it('order 2 spans every linear vector field exactly', () => {
    const basis = tetBasis(2);
    const n = basis.count;
    // Least squares fit of F(x) = A x + b at many points; the residual is zero when F is in the span.
    const A = [[0.3, -1.2, 0.5], [2.0, 0.1, -0.7], [-0.4, 0.9, 1.5]], b = [0.2, -0.3, 1.1];
    const rows: number[][] = [], rhs: number[] = [];
    const v = new Float64Array(3 * n);
    for (const [L] of tetRule()) {
      evaluateBasis(basis, L, grad, v);
      const x = [0, 1, 2].map((c) => L.reduce((acc, l, k) => acc + l * nodes[3 * k + c], 0));
      for (let c = 0; c < 3; c++) {
        rows.push(Array.from({ length: n }, (_, p) => v[3 * p + c]));
        rhs.push(A[c][0] * x[0] + A[c][1] * x[1] + A[c][2] * x[2] + b[c]);
      }
    }
    // Normal equations by Gaussian elimination (20 x 20, well posed if the basis is independent).
    const N = Array.from({ length: n }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (j < n ? rows.reduce((acc, r) => acc + r[i] * r[j], 0) : rows.reduce((acc, r, k) => acc + r[i] * rhs[k], 0))));
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(N[r][c]) > Math.abs(N[piv][c])) piv = r;
      [N[c], N[piv]] = [N[piv], N[c]];
      expect(Math.abs(N[c][c])).toBeGreaterThan(1e-10);
      for (let r = 0; r < n; r++) if (r !== c) { const f = N[r][c] / N[c][c]; for (let k = c; k <= n; k++) N[r][k] -= f * N[c][k]; }
    }
    const coef = N.map((row, i) => row[n] / row[i]);
    let residual = 0;
    rows.forEach((r, k) => { residual = Math.max(residual, Math.abs(r.reduce((acc, x, p) => acc + x * coef[p], 0) - rhs[k])); });
    expect(residual).toBeLessThan(1e-9);
  });

  it('a tet face carries the triangle basis (tangential traces agree)', () => {
    const tb = tetBasis(2), fb = triangleBasis(2);
    expect(fb.count).toBe(8);
    // Face 0 of the tet is nodes 0, 1, 2: its tet functions are W/G of edges 0, 1, 3 and face functions 12, 13.
    const onFace = [0, 1, 3, 6, 7, 9, 12, 13];
    const triMass = new Float64Array(64);
    triangleMassOfOrder(2, nodes, 0, 1, 2, triMass);
    const ux = nodes[3] - nodes[0], uy = nodes[4] - nodes[1], uz = nodes[5] - nodes[2];
    const vx = nodes[6] - nodes[0], vy = nodes[7] - nodes[1], vz = nodes[8] - nodes[2];
    const nrm = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const len = Math.hypot(...nrm);
    const area = len / 2;
    const nn = nrm.map((x) => x / len);
    const v = new Float64Array(3 * tb.count);
    const m = new Float64Array(64);
    for (const [l0, l1, l2, w] of TRIANGLE_RULE) {
      evaluateBasis(tb, [l0, l1, l2, 0], grad, v);
      const tan = onFace.map((p) => { const d = v[3 * p] * nn[0] + v[3 * p + 1] * nn[1] + v[3 * p + 2] * nn[2]; return [0, 1, 2].map((c) => v[3 * p + c] - d * nn[c]); });
      for (let p = 0; p < 8; p++) for (let q = 0; q < 8; q++) m[8 * p + q] += w * area * (tan[p][0] * tan[q][0] + tan[p][1] * tan[q][1] + tan[p][2] * tan[q][2]);
    }
    for (let k = 0; k < 64; k++) expect(triMass[k]).toBeCloseTo(m[k], 10);
    // Functions of the other edges have no tangential part on the face.
    for (const [l0, l1, l2] of TRIANGLE_RULE) {
      evaluateBasis(tb, [l0, l1, l2, 0], grad, v);
      for (const p of [2, 4, 5, 8, 10, 11, 14, 15, 16, 17, 18, 19]) {
        const d = v[3 * p] * nn[0] + v[3 * p + 1] * nn[1] + v[3 * p + 2] * nn[2];
        for (let c = 0; c < 3; c++) expect(Math.abs(v[3 * p + c] - d * nn[c])).toBeLessThan(1e-12);
      }
    }
  });
});
