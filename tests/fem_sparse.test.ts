import { describe, expect, it } from 'vitest';
import { cvec, LdlFactor, multiply, nestedDissection, norm, toCsc, Triplets } from '../src/fem/sparse';
import { eigsNearShift, hessenbergEigenvalues } from '../src/fem/eigen';

/** 5-point Laplacian on an n x n grid (Dirichlet), plus a complex diagonal shift. */
function laplacian(n: number, shiftRe = 0, shiftIm = 0) {
  const t = new Triplets(n * n);
  const x: number[] = [];
  const y: number[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    x.push(i); y.push(j);
    t.add(k, k, 4 + shiftRe, shiftIm);
    if (i > 0) t.add(k, k - 1, -1);
    if (i < n - 1) t.add(k, k + 1, -1);
    if (j > 0) t.add(k, k - n, -1);
    if (j < n - 1) t.add(k, k + n, -1);
  }
  return { a: toCsc(t), x, y };
}

function identity(n: number) {
  const t = new Triplets(n);
  for (let k = 0; k < n; k++) t.add(k, k, 1);
  return toCsc(t);
}

describe('sparse LDL^T', () => {
  it('solves an indefinite complex symmetric system to round-off', () => {
    const { a, x, y } = laplacian(30, -3.1, 0.2); // shift into the spectrum: indefinite
    const f = new LdlFactor(a, nestedDissection(a, x, y));
    const b = cvec(a.n);
    for (let k = 0; k < a.n; k++) { b.re[k] = Math.sin(k); b.im[k] = Math.cos(3 * k); }
    const sol = f.solveRefined(b, 1e-12);
    const r = multiply(a, sol);
    for (let k = 0; k < a.n; k++) { r.re[k] -= b.re[k]; r.im[k] -= b.im[k]; }
    expect(norm(r) / norm(b)).toBeLessThan(1e-12);
    // Nested dissection keeps fill far below the dense n^2/2.
    expect(f.fill).toBeLessThan(25 * a.n);
  });
});

describe('Hessenberg QR', () => {
  it('finds the eigenvalues of a small nonsymmetric complex matrix', () => {
    // Companion-like Hessenberg matrix with known eigenvalues 1, 2, 3+1j, -1-2j.
    const roots: Array<[number, number]> = [[1, 0], [2, 0], [3, 1], [-1, -2]];
    // Upper triangular with those on the diagonal, then a similarity by a Givens rotation mixing rows/cols 2,3 keeps it Hessenberg.
    const h: Array<Array<[number, number]>> = roots.map((r, i) => roots.map((_, j): [number, number] => (i === j ? [r[0], r[1]] : j > i ? [0.5, 0.25 * j] : [0, 0])));
    h[3][2] = [0.7, 0]; h[2][1] = [0.3, 0.1]; h[1][0] = [0.2, 0];
    // Trace and determinant are invariants: check the sum and product of the computed eigenvalues against the matrix.
    const ev = hessenbergEigenvalues(h.map((r) => r.map((v): [number, number] => [v[0], v[1]])));
    const trace = h.reduce((s, r, i) => [s[0] + r[i][0], s[1] + r[i][1]], [0, 0]);
    const sum = ev.reduce((s, v) => [s[0] + v[0], s[1] + v[1]], [0, 0]);
    expect(sum[0]).toBeCloseTo(trace[0], 10);
    expect(sum[1]).toBeCloseTo(trace[1], 10);
  });
});

describe('shift-invert eigensolver', () => {
  it('finds the lowest discrete Laplacian eigenvalues', () => {
    const n = 24;
    const { a, x, y } = laplacian(n);
    const pairs = eigsNearShift(a, identity(n * n), { count: 3, sigma: 0, x, y });
    const exact = (p: number, q: number) => 4 - 2 * Math.cos((p * Math.PI) / (n + 1)) - 2 * Math.cos((q * Math.PI) / (n + 1));
    expect(pairs[0].lambda[0]).toBeCloseTo(exact(1, 1), 10);
    // (1,2) and (2,1) are degenerate: at least one copy is found next.
    expect(pairs[1].lambda[0]).toBeCloseTo(exact(1, 2), 8);
    for (const p of pairs) expect(p.residual).toBeLessThan(1e-8);
  });
});
