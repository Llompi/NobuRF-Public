import { describe, expect, it } from 'vitest';
import { SolutionSubspace, reusingFactorize } from '../src/fem/krylov';
import { type Csc, type CVec, cvec, multiply, norm } from '../src/fem/sparse';
import type { Factorization, FactorizeFn } from '../src/fem/driven';

/** Dense complex n x n test matrix as CSC: a shifted 1D Helmholtz-like operator A(s) = T - s I + 0.1j I. */
function helmholtz(n: number, shift: number): Csc {
  const colStart = new Int32Array(n + 1), rows: number[] = [], re: number[] = [], im: number[] = [];
  for (let j = 0; j < n; j++) {
    for (const i of [j - 1, j, j + 1]) {
      if (i < 0 || i >= n) continue;
      rows.push(i);
      re.push(i === j ? 2 - shift : -1);
      im.push(i === j ? 0.1 : 0);
    }
    colStart[j + 1] = rows.length;
  }
  return { n, colStart, row: Int32Array.from(rows), re: Float64Array.from(re), im: Float64Array.from(im) };
}

/** An exact solve by dense Gaussian elimination, counted. */
function denseFactorize(counter: { factorizations: number }): FactorizeFn {
  return (a: Csc): Factorization => {
    counter.factorizations++;
    const n = a.n;
    const mRe = new Float64Array(n * n), mIm = new Float64Array(n * n);
    const e = cvec(n);
    for (let j = 0; j < n; j++) {
      e.re.fill(0); e.re[j] = 1;
      const col = multiply(a, e);
      for (let i = 0; i < n; i++) { mRe[i * n + j] = col.re[i]; mIm[i * n + j] = col.im[i]; }
    }
    const solve = (b: CVec): CVec => {
      const r = Float64Array.from(mRe), q = Float64Array.from(mIm);
      const x = { re: Float64Array.from(b.re), im: Float64Array.from(b.im) };
      for (let k = 0; k < n; k++) {
        const pr = r[k * n + k], pi = q[k * n + k], d = pr * pr + pi * pi;
        for (let i = k + 1; i < n; i++) {
          const ar = r[i * n + k], ai = q[i * n + k];
          const fr = (ar * pr + ai * pi) / d, fi = (ai * pr - ar * pi) / d;
          for (let j = k; j < n; j++) { r[i * n + j] -= fr * r[k * n + j] - fi * q[k * n + j]; q[i * n + j] -= fr * q[k * n + j] + fi * r[k * n + j]; }
          x.re[i] -= fr * x.re[k] - fi * x.im[k]; x.im[i] -= fr * x.im[k] + fi * x.re[k];
        }
      }
      for (let i = n - 1; i >= 0; i--) {
        let sr = x.re[i], si = x.im[i];
        for (let j = i + 1; j < n; j++) { sr -= r[i * n + j] * x.re[j] - q[i * n + j] * x.im[j]; si -= r[i * n + j] * x.im[j] + q[i * n + j] * x.re[j]; }
        const dr = r[i * n + i], di = q[i * n + i], d = dr * dr + di * di;
        x.re[i] = (sr * dr + si * di) / d; x.im[i] = (si * dr - sr * di) / d;
      }
      return x;
    };
    return { fill: n * n, solveRefined: solve, precondition: solve } as Factorization;
  };
}

function residual(a: Csc, x: CVec, b: CVec): number {
  const ax = multiply(a, x);
  const r = cvec(a.n);
  for (let k = 0; k < a.n; k++) { r.re[k] = b.re[k] - ax.re[k]; r.im[k] = b.im[k] - ax.im[k]; }
  return norm(r) / norm(b);
}

describe('SolutionSubspace', () => {
  it('returns the exact solution when it lies in the span', () => {
    const n = 30;
    const a = helmholtz(n, 0.3);
    const x = cvec(n);
    for (let k = 0; k < n; k++) { x.re[k] = Math.sin(k); x.im[k] = Math.cos(2 * k); }
    const other = cvec(n); other.re[3] = 1;
    const space = new SolutionSubspace(4);
    space.add(other);
    space.add(x);
    const b = multiply(a, x);
    const start = space.startingGuess(a, b)!;
    expect(norm(start.residual) / norm(b)).toBeLessThan(1e-12);
  });

  it('drops the oldest vector at capacity and ignores dependent ones', () => {
    const space = new SolutionSubspace(2);
    const u = cvec(5); u.re[0] = 1;
    const v = cvec(5); v.re[1] = 1;
    const w = cvec(5); w.re[2] = 1;
    space.add(u); space.add(u); space.add(v);
    expect(space.vectors.length).toBe(2);
    space.add(w);
    expect(space.vectors.length).toBe(2);
    expect(Math.abs(space.vectors[0].re[1])).toBeCloseTo(1);
  });
});

describe('reusingFactorize with recycled solutions', () => {
  it('solves a frequency series to tolerance with one factorization and fewer GMRES iterations', () => {
    const n = 60;
    const b = cvec(n); b.re[0] = 1;
    const shifts = Array.from({ length: 8 }, (_, k) => 0.2 + 0.004 * k);
    const run = (recycledSolutions: number) => {
      const counter = { factorizations: 0 };
      const factorize = reusingFactorize(denseFactorize(counter), { tolerance: 1e-8, maxIterations: 60, recycledSolutions });
      let worst = 0;
      for (const s of shifts) {
        const a = helmholtz(n, s);
        worst = Math.max(worst, residual(a, factorize(a, new Int32Array(0)).solveRefined(b), b));
      }
      return { worst, iterations: factorize.stats.iterations, factorizations: counter.factorizations };
    };
    const plain = run(0), recycled = run(6);
    expect(plain.worst).toBeLessThan(1e-8);
    expect(recycled.worst).toBeLessThan(1e-8);
    expect(recycled.factorizations).toBe(1);
    expect(recycled.iterations).toBeLessThan(plain.iterations);
  });
});

describe('reusingFactorize composition', () => {
  it('refuses to wrap another reusing factorizer, which would run a whole inner GMRES per outer iteration', () => {
    const inner = reusingFactorize(denseFactorize({ factorizations: 0 }));
    expect(() => reusingFactorize(inner)).toThrow(/already a reusing factorizer/);
  });
});
