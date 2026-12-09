/**
 * Reuse of one sparse factorization across nearby frequencies.
 *
 * A frequency sweep solves A(f) x = b at many frequencies, and the matrix
 * changes smoothly with f. A factorization of A(f0) is then a strong
 * preconditioner for A(f) near f0: GMRES on A(f) M^-1 y = b, x = M^-1 y
 * (right preconditioning, so the residual GMRES reports is the true one),
 * converges in a few iterations, each one triangular solve, far cheaper
 * than a new factorization. When it does not converge within the iteration
 * budget the matrix has moved too far, and a fresh factorization replaces
 * the old one.
 *
 * Measured by tests/fem_krylov_recycle.test.ts.
 */
import { type Csc, type CVec, cvec, multiply, norm } from './sparse';
import type { Factorization, FactorizeFn } from './driven';

export interface GmresResult { x: CVec; converged: boolean; iterations: number; relativeResidual: number }

/**
 * Complex GMRES (modified Gram-Schmidt, Givens rotations) for A x = b with
 * right preconditioner M^-1 = `precondition`. Stops at relative residual
 * `tolerance`, after `maxIterations` in all, or (unconverged) when
 * `giveUp(iterations, residual)` says so after an iteration; x is then the
 * zero vector and relativeResidual the recurrence's estimate. The recurrence
 * can promise a residual that x then misses (rounding, with a float32
 * preconditioner: 2.8e-10 against 1e-10 seen at 847k unknowns), so when the
 * true residual misses, GMRES restarts on it, while each cycle at least
 * halves the true residual and the iteration budget lasts.
 */
export function gmres(a: Csc, b: CVec, precondition: (v: CVec) => CVec, tolerance: number, maxIterations: number, giveUp?: (iterations: number, residual: number) => boolean): GmresResult {
  const n = a.n;
  const bNorm = norm(b) || 1;
  const x = cvec(n);
  let r = b;
  let iterations = 0;
  let relativeResidual = norm(b) / bNorm;
  while (iterations < maxIterations && relativeResidual > tolerance) {
    const scale = norm(r) / bNorm; // the cycle's residuals are relative to r
    const done = iterations;
    const result = gmresCycle(a, r, precondition, tolerance / scale, maxIterations - done, giveUp && ((k, residual) => giveUp(done + k, residual * scale)));
    iterations += result.iterations;
    if (result.gaveUp) return { x: cvec(n), converged: false, iterations, relativeResidual: result.relativeResidual * scale };
    for (let k = 0; k < n; k++) { x.re[k] += result.x.re[k]; x.im[k] += result.x.im[k]; }
    r = result.residual;
    const before = relativeResidual;
    relativeResidual = result.relativeResidual * scale;
    if (result.iterations === 0 || relativeResidual > before / 2) break;
  }
  return { x, converged: relativeResidual <= tolerance, iterations, relativeResidual };
}

/** One unrestarted GMRES cycle; also returns the true residual b - A x and whether giveUp stopped it. */
function gmresCycle(a: Csc, b: CVec, precondition: (v: CVec) => CVec, tolerance: number, maxIterations: number, giveUp?: (iterations: number, residual: number) => boolean): GmresResult & { residual: CVec; gaveUp: boolean } {
  const n = a.n;
  const bNorm = norm(b) || 1;
  const basis: CVec[] = [];
  // Hessenberg columns (complex), Givens cosines (real) and sines (complex).
  const h: Array<Float64Array> = [];
  const cs = new Float64Array(maxIterations), snRe = new Float64Array(maxIterations), snIm = new Float64Array(maxIterations);
  const gRe = new Float64Array(maxIterations + 1), gIm = new Float64Array(maxIterations + 1);
  const v0 = { re: Float64Array.from(b.re), im: Float64Array.from(b.im) };
  const beta = norm(v0);
  if (beta === 0) return { x: cvec(n), converged: true, iterations: 0, relativeResidual: 0, residual: cvec(n), gaveUp: false };
  for (let k = 0; k < n; k++) { v0.re[k] /= beta; v0.im[k] /= beta; }
  basis.push(v0);
  gRe[0] = beta;
  let iterations = 0;
  let residual = beta / bNorm;
  const w = cvec(n);
  let gaveUp = false;
  for (let j = 0; j < maxIterations && residual > tolerance; j++) {
    multiply(a, precondition(basis[j]), w);
    const col = new Float64Array(2 * (j + 2));
    for (let i = 0; i <= j; i++) {
      // h_ij = v_i^H w
      let re = 0, im = 0;
      const v = basis[i];
      for (let k = 0; k < n; k++) { re += v.re[k] * w.re[k] + v.im[k] * w.im[k]; im += v.re[k] * w.im[k] - v.im[k] * w.re[k]; }
      col[2 * i] = re; col[2 * i + 1] = im;
      for (let k = 0; k < n; k++) { w.re[k] -= re * v.re[k] - im * v.im[k]; w.im[k] -= re * v.im[k] + im * v.re[k]; }
    }
    const wNorm = norm(w);
    col[2 * (j + 1)] = wNorm;
    // Apply the earlier rotations, then make one that zeroes h_{j+1,j}.
    for (let i = 0; i < j; i++) {
      const [ar, ai, br, bi] = [col[2 * i], col[2 * i + 1], col[2 * i + 2], col[2 * i + 3]];
      // [c s; -conj(s) c] [a; b]
      col[2 * i] = cs[i] * ar + (snRe[i] * br - snIm[i] * bi);
      col[2 * i + 1] = cs[i] * ai + (snRe[i] * bi + snIm[i] * br);
      col[2 * i + 2] = -(snRe[i] * ar + snIm[i] * ai) + cs[i] * br;
      col[2 * i + 3] = -(snRe[i] * ai - snIm[i] * ar) + cs[i] * bi;
    }
    const [ar, ai] = [col[2 * j], col[2 * j + 1]];
    const aAbs = Math.hypot(ar, ai);
    const r = Math.hypot(aAbs, wNorm);
    if (aAbs === 0) { cs[j] = 0; snRe[j] = 1; snIm[j] = 0; } else {
      cs[j] = aAbs / r;
      // s = (a / |a|) conj(b) / r with b = wNorm real
      snRe[j] = (ar / aAbs) * wNorm / r;
      snIm[j] = (ai / aAbs) * wNorm / r;
    }
    col[2 * j] = cs[j] * ar + snRe[j] * wNorm;
    col[2 * j + 1] = cs[j] * ai + snIm[j] * wNorm;
    col[2 * j + 2] = 0; col[2 * j + 3] = 0;
    // g_{j+1} = -conj(s) g_j, g_j = c g_j
    const [gr, gi] = [gRe[j], gIm[j]];
    gRe[j + 1] = -(snRe[j] * gr + snIm[j] * gi);
    gIm[j + 1] = -(snRe[j] * gi - snIm[j] * gr);
    gRe[j] = cs[j] * gr; gIm[j] = cs[j] * gi;
    h.push(col);
    iterations = j + 1;
    residual = Math.hypot(gRe[j + 1], gIm[j + 1]) / bNorm;
    if (wNorm === 0) break;
    if (giveUp && residual > tolerance && giveUp(iterations, residual)) { gaveUp = true; break; }
    const next = { re: Float64Array.from(w.re), im: Float64Array.from(w.im) };
    for (let k = 0; k < n; k++) { next.re[k] /= wNorm; next.im[k] /= wNorm; }
    basis.push(next);
  }
  // Given up: skip forming x, which costs one more preconditioner solve (out of core, a read of the whole factor).
  if (gaveUp) return { x: cvec(n), converged: false, iterations, relativeResidual: residual, residual: b, gaveUp: true };
  // y = R^-1 g, x = M^-1 (V y)
  const m = iterations;
  const yRe = new Float64Array(m), yIm = new Float64Array(m);
  for (let i = m - 1; i >= 0; i--) {
    let sr = gRe[i], si = gIm[i];
    for (let k = i + 1; k < m; k++) { const [hr, hi] = [h[k][2 * i], h[k][2 * i + 1]]; sr -= hr * yRe[k] - hi * yIm[k]; si -= hr * yIm[k] + hi * yRe[k]; }
    const [dr, di] = [h[i][2 * i], h[i][2 * i + 1]];
    const d = dr * dr + di * di;
    yRe[i] = (sr * dr + si * di) / d; yIm[i] = (si * dr - sr * di) / d;
  }
  const combined = cvec(n);
  for (let i = 0; i < m; i++) {
    const v = basis[i];
    for (let k = 0; k < n; k++) { combined.re[k] += yRe[i] * v.re[k] - yIm[i] * v.im[k]; combined.im[k] += yRe[i] * v.im[k] + yIm[i] * v.re[k]; }
  }
  const x = m > 0 ? precondition(combined) : combined;
  // The true residual, not the recurrence's estimate.
  const ax = multiply(a, x);
  const res = cvec(n);
  for (let k = 0; k < n; k++) { res.re[k] = b.re[k] - ax.re[k]; res.im[k] = b.im[k] - ax.im[k]; }
  const relativeResidual = norm(res) / bNorm;
  return { x, converged: relativeResidual <= tolerance, iterations, relativeResidual, residual: res, gaveUp: false };
}

export interface ReuseStats { factorizations: number; reusedSolves: number; iterations: number }

export interface ReuseOptions {
  /** GMRES relative residual a reused solve must reach (default 1e-10). */
  tolerance?: number;
  /** GMRES iterations before a fresh factorization replaces the kept one (default 50). */
  maxIterations?: number;
  /**
   * How many earlier solutions to keep as a recycled subspace (default 0, off).
   * A reused solve then starts from the combination of them that minimizes
   * the residual of the new system, so GMRES only has to resolve what the
   * earlier frequencies do not already explain (Krylov recycling: M. L.
   * Parks, E. de Sturler et al., SIAM J. Sci. Comput. 28(5), 2006).
   */
  recycledSolutions?: number;
}

/** Complex inner product u^H v. */
function dot(u: CVec, v: CVec): [number, number] {
  let re = 0, im = 0;
  for (let k = 0; k < u.re.length; k++) { re += u.re[k] * v.re[k] + u.im[k] * v.im[k]; im += u.re[k] * v.im[k] - u.im[k] * v.re[k]; }
  return [re, im];
}

/** v -= c u, in place. */
function subtractScaled(v: CVec, u: CVec, [cr, ci]: [number, number]): void {
  for (let k = 0; k < v.re.length; k++) { v.re[k] -= cr * u.re[k] - ci * u.im[k]; v.im[k] -= cr * u.im[k] + ci * u.re[k]; }
}

/**
 * Orthonormal basis of earlier solutions (modified Gram-Schmidt), oldest
 * dropped first once `capacity` is reached. A solution already inside the
 * span adds nothing.
 */
export class SolutionSubspace {
  readonly vectors: CVec[] = [];
  constructor(readonly capacity: number) {}

  add(x: CVec): void {
    if (this.capacity <= 0) return;
    const xNorm = norm(x);
    if (xNorm === 0) return;
    if (this.vectors.length === this.capacity) this.vectors.shift();
    const v = { re: Float64Array.from(x.re), im: Float64Array.from(x.im) };
    for (let pass = 0; pass < 2; pass++) for (const u of this.vectors) subtractScaled(v, u, dot(u, v));
    const vNorm = norm(v);
    if (vNorm <= 1e-10 * xNorm) return;
    for (let k = 0; k < v.re.length; k++) { v.re[k] /= vNorm; v.im[k] /= vNorm; }
    this.vectors.push(v);
  }

  /**
   * x0 = V y minimizing |b - A V y| (least squares through a QR of A V),
   * and its residual b - A x0. Null when the subspace is empty.
   */
  startingGuess(a: Csc, b: CVec): { x0: CVec; residual: CVec } | null {
    const m = this.vectors.length;
    if (m === 0) return null;
    const n = a.n;
    // Q R = A V by modified Gram-Schmidt; R upper triangular, complex.
    const q: CVec[] = [];
    const rRe = new Float64Array(m * m), rIm = new Float64Array(m * m);
    const kept: number[] = [];
    for (let j = 0; j < m; j++) {
      const w = multiply(a, this.vectors[j]);
      const wNorm0 = norm(w);
      for (let i = 0; i < q.length; i++) {
        const c = dot(q[i], w);
        rRe[i * m + j] = c[0]; rIm[i * m + j] = c[1];
        subtractScaled(w, q[i], c);
      }
      const wNorm = norm(w);
      if (wNorm <= 1e-12 * (wNorm0 || 1)) continue; // A V column dependent on earlier ones: drop V's column j
      for (let k = 0; k < n; k++) { w.re[k] /= wNorm; w.im[k] /= wNorm; }
      rRe[q.length * m + j] = wNorm; rIm[q.length * m + j] = 0;
      q.push(w);
      kept.push(j);
    }
    // y on the kept columns: R_kk y = Q^H b, back substitution.
    const c = q.map((qi) => dot(qi, b));
    const yRe = new Float64Array(m), yIm = new Float64Array(m);
    for (let r = kept.length - 1; r >= 0; r--) {
      let sr = c[r][0], si = c[r][1];
      for (let t = r + 1; t < kept.length; t++) {
        const hr = rRe[r * m + kept[t]], hi = rIm[r * m + kept[t]];
        sr -= hr * yRe[kept[t]] - hi * yIm[kept[t]]; si -= hr * yIm[kept[t]] + hi * yRe[kept[t]];
      }
      const dr = rRe[r * m + kept[r]], di = rIm[r * m + kept[r]];
      const d = dr * dr + di * di;
      yRe[kept[r]] = (sr * dr + si * di) / d; yIm[kept[r]] = (si * dr - sr * di) / d;
    }
    const x0 = cvec(n);
    for (const j of kept) subtractScaled(x0, this.vectors[j], [-yRe[j], -yIm[j]]);
    const ax0 = multiply(a, x0);
    const residual = cvec(n);
    for (let k = 0; k < n; k++) { residual.re[k] = b.re[k] - ax0.re[k]; residual.im[k] = b.im[k] - ax0.im[k]; }
    return { x0, residual };
  }
}

/** Iterations before a reuse try is judged by its convergence rate (the first few steps say little). */
const JUDGE_AFTER = 5;

/**
 * Whether a GMRES solve on a reused factor should stop and factorize afresh.
 * `residuals[i]` is the relative residual after i + 1 iterations. From
 * iteration JUDGE_AFTER on, the rate over the last JUDGE_AFTER iterations
 * predicts how many more reaching `tolerance` needs (the recent rate: on
 * these systems GMRES starts fast and slows down, so the average rate is
 * too hopeful). Stop when the total is above `maxIterations` (the Krylov
 * basis it may hold), or when the remaining ones, at the time per iteration
 * so far, would take longer than the last fresh factorization and its solve
 * did. Time spent already does not count: only what is left.
 */
export function shouldRefactor(progress: { residuals: readonly number[]; tolerance: number; maxIterations: number; seconds: number; freshSeconds: number; initial?: number }): boolean {
  const { residuals, tolerance, maxIterations, seconds, freshSeconds, initial = 1 } = progress;
  const iterations = residuals.length;
  if (iterations < JUDGE_AFTER) return false;
  const residual = residuals[iterations - 1];
  const earlier = iterations === JUDGE_AFTER ? initial : residuals[iterations - 1 - JUDGE_AFTER];
  const ratePerIteration = Math.log(residual / earlier) / JUDGE_AFTER;
  const remaining = ratePerIteration < 0 ? Math.log(tolerance / residual) / ratePerIteration : Infinity;
  return iterations + remaining > maxIterations || remaining * (seconds / iterations) > freshSeconds;
}

/**
 * A FactorizeFn that keeps the last factorization and solves later matrices
 * with GMRES preconditioned by it, factorizing afresh (and keeping that) only
 * when GMRES misses `tolerance` within `maxIterations`, or when its rate shows
 * that finishing would take longer than factorizing afresh (shouldRefactor).
 * Each iteration is a triangular solve, which out of core reads the whole
 * factor from disk, so on a slow disk fresh factorizations win sooner. The matrices must
 * share one pattern and ordering (one DrivenSystem). With `recycledSolutions` > 0,
 * GMRES starts from the best combination of earlier solutions instead of zero.
 */
export function reusingFactorize(fresh: FactorizeFn, options: ReuseOptions = {}): FactorizeFn & { stats: ReuseStats } {
  // A reusing factorization has no plain preconditioner, so wrapping one would run a whole inner GMRES per outer iteration.
  if ('stats' in fresh) throw new Error('reusingFactorize: fresh is already a reusing factorizer; pass the plain one (nested GMRES otherwise)');
  const tolerance = options.tolerance ?? 1e-10;
  const maxIterations = options.maxIterations ?? 50;
  const subspace = new SolutionSubspace(options.recycledSolutions ?? 0);
  let kept: { a: Csc; factor: Factorization } | null = null;
  const stats: ReuseStats = { factorizations: 0, reusedSolves: 0, iterations: 0 };
  /** Seconds the last fresh factorization and its first solve took. */
  let freshSeconds = 0;
  let solvedSinceFresh = true;
  const own = (a: Csc, perm: Int32Array) => {
    kept = null; // let the old factor go before the new one is built
    const started = performance.now();
    kept = { a, factor: fresh(a, perm) };
    freshSeconds = (performance.now() - started) / 1000;
    solvedSinceFresh = false;
    stats.factorizations++;
    return kept.factor;
  };
  const solveOnFresh = (b: CVec) => {
    const started = performance.now();
    const x = kept!.factor.solveRefined(b);
    if (!solvedSinceFresh) freshSeconds += (performance.now() - started) / 1000;
    solvedSinceFresh = true;
    return x;
  };
  // Its own function, so nothing on the stack still holds the old factor if own() then replaces it.
  const gmresOnKept = (a: Csc, b: CVec): GmresResult => {
    const base = kept!.factor;
    const precondition = base.precondition ?? ((v: CVec) => base.solveRefined(v));
    const started = performance.now();
    const residuals: number[] = [];
    // `scale` turns the residual GMRES reports (relative to its own right-hand side) into one relative to b.
    const giveUpAt = (scale: number) => (_iterations: number, residual: number) => {
      residuals.push(residual * scale);
      return shouldRefactor({ residuals, tolerance, maxIterations, seconds: (performance.now() - started) / 1000, freshSeconds, initial: scale });
    };
    const start = subspace.startingGuess(a, b);
    if (!start) return gmres(a, b, precondition, tolerance, maxIterations, giveUpAt(1));
    // Solve A dx = r0 to the residual that makes |b - A x| <= tolerance |b|.
    const bNorm = norm(b) || 1;
    const r0Norm = norm(start.residual);
    const scale = r0Norm / bNorm;
    if (scale <= tolerance) return { x: start.x0, converged: true, iterations: 0, relativeResidual: scale };
    const correction = gmres(a, start.residual, precondition, tolerance / scale, maxIterations, giveUpAt(scale));
    const x = start.x0;
    for (let k = 0; k < a.n; k++) { x.re[k] += correction.x.re[k]; x.im[k] += correction.x.im[k]; }
    return { x, converged: correction.converged, iterations: correction.iterations, relativeResidual: correction.relativeResidual * scale };
  };
  const factorize = (a: Csc, perm: Int32Array): Factorization => {
    if (!kept) own(a, perm);
    const solved = (x: CVec) => { subspace.add(x); return x; };
    return {
      get fill() { return kept!.factor.fill; },
      solveRefined(b: CVec): CVec {
        if (kept!.a === a) return solved(solveOnFresh(b));
        const result = gmresOnKept(a, b);
        stats.iterations += result.iterations;
        if (result.converged) { stats.reusedSolves++; return solved(result.x); }
        own(a, perm);
        return solved(solveOnFresh(b));
      },
    };
  };
  return Object.assign(factorize, { stats });
}
