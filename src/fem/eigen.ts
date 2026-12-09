/**
 * Generalized eigenvalues K x = lambda M x nearest a shift sigma, for the
 * finite-element mode and eigenmode solvers: shift-invert Arnoldi with full
 * reorthogonalization and explicit restarts, on complex sparse matrices.
 *
 * The operator is T = (K - sigma M)^{-1} M, whose eigenvalues
 * theta = 1 / (lambda - sigma) are largest for the lambda nearest sigma.
 * The small Hessenberg problem is solved by the shifted QR algorithm in
 * complex arithmetic, and its eigenvectors by inverse iteration. Every pair
 * returned is checked on the original problem by its normwise backward error
 * |K x - lambda M x| / ((|K| + |lambda| |M|) |x|) (Tisseur 2000), with |K| the
 * largest absolute row sum. Dividing by |K x| instead would put a floor of
 * about machine epsilon times the cell-size spread under the residual of a
 * strongly graded mesh, and a correct pair would read as unconverged.
 */
import { cvec, LdlFactor, linearCombination, multiply, nestedDissection, norm, type Csc, type CVec } from './sparse';

type C = [number, number];
const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a: C, b: C): C => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
const cabs = (a: C) => Math.hypot(a[0], a[1]);
const csqrt = (a: C): C => {
  const r = cabs(a);
  const re = Math.sqrt(Math.max(0, (r + a[0]) / 2));
  const im = Math.sign(a[1] || 1) * Math.sqrt(Math.max(0, (r - a[0]) / 2));
  return [re, im];
};

/** Eigenvalues of a complex upper Hessenberg matrix (rows of [re, im]), by shifted QR with deflation. H is overwritten. */
export function hessenbergEigenvalues(h: C[][]): C[] {
  const m = h.length;
  const out: C[] = new Array(m);
  let hi = m - 1;
  let iterations = 0;
  while (hi >= 0) {
    let lo = hi;
    while (lo > 0) {
      const s = cabs(h[lo - 1][lo - 1]) + cabs(h[lo][lo]);
      if (cabs(h[lo][lo - 1]) <= 1e-15 * (s || 1)) {
        h[lo][lo - 1] = [0, 0];
        break;
      }
      lo--;
    }
    if (lo === hi) {
      out[hi] = h[hi][hi];
      hi--;
      iterations = 0;
      continue;
    }
    if (++iterations > 300) throw new Error('Hessenberg QR did not converge');
    // Wilkinson shift: the eigenvalue of the trailing 2x2 nearer its last diagonal entry.
    const a = h[hi - 1][hi - 1];
    const b = h[hi - 1][hi];
    const c = h[hi][hi - 1];
    const d = h[hi][hi];
    let mu: C;
    if (iterations % 11 === 10) {
      mu = [d[0] + cabs(c), d[1]]; // exceptional shift
    } else {
      const half: C = [(a[0] - d[0]) / 2, (a[1] - d[1]) / 2];
      const disc = csqrt([half[0] * half[0] - half[1] * half[1] + cmul(b, c)[0], 2 * half[0] * half[1] + cmul(b, c)[1]]);
      const m1: C = [d[0] + half[0] + disc[0], d[1] + half[1] + disc[1]];
      const m2: C = [d[0] + half[0] - disc[0], d[1] + half[1] - disc[1]];
      mu = cabs([m1[0] - d[0], m1[1] - d[1]]) < cabs([m2[0] - d[0], m2[1] - d[1]]) ? m1 : m2;
    }
    for (let k = lo; k <= hi; k++) h[k][k] = [h[k][k][0] - mu[0], h[k][k][1] - mu[1]];
    const rotations: Array<[number, C]> = [];
    for (let k = lo; k < hi; k++) {
      const x = h[k][k];
      const y = h[k + 1][k];
      const r = Math.hypot(cabs(x), cabs(y));
      let cs: number;
      let sn: C;
      if (r === 0) { cs = 1; sn = [0, 0]; } else if (cabs(x) === 0) { cs = 0; sn = [1, 0]; } else {
        cs = cabs(x) / r;
        const phase: C = [x[0] / cabs(x), x[1] / cabs(x)];
        sn = cmul(phase, [y[0] / r, -y[1] / r]);
      }
      rotations.push([cs, sn]);
      for (let j = k; j <= hi; j++) {
        const p = h[k][j];
        const q = h[k + 1][j];
        const sq = cmul(sn, q);
        const snConjP = cmul([sn[0], -sn[1]], p);
        h[k][j] = [cs * p[0] + sq[0], cs * p[1] + sq[1]];
        h[k + 1][j] = [cs * q[0] - snConjP[0], cs * q[1] - snConjP[1]];
      }
    }
    for (let k = lo; k < hi; k++) {
      const [cs, sn] = rotations[k - lo];
      for (let i = lo; i <= Math.min(k + 2, hi); i++) {
        const p = h[i][k];
        const q = h[i][k + 1];
        const qConjS = cmul(q, [sn[0], -sn[1]]);
        const pS = cmul(p, sn);
        h[i][k] = [p[0] * cs + qConjS[0], p[1] * cs + qConjS[1]];
        h[i][k + 1] = [q[0] * cs - pS[0], q[1] * cs - pS[1]];
      }
    }
    for (let k = lo; k <= hi; k++) h[k][k] = [h[k][k][0] + mu[0], h[k][k][1] + mu[1]];
  }
  return out;
}

/** Solve the dense complex system a x = b by Gaussian elimination with partial pivoting (a and b are copied). */
function denseSolve(a0: C[][], b0: C[]): C[] {
  const n = b0.length;
  const a = a0.map((row) => row.map((v): C => [v[0], v[1]]));
  const b = b0.map((v): C => [v[0], v[1]]);
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k + 1; i < n; i++) if (cabs(a[i][k]) > cabs(a[p][k])) p = i;
    [a[k], a[p]] = [a[p], a[k]];
    [b[k], b[p]] = [b[p], b[k]];
    if (cabs(a[k][k]) === 0) a[k][k] = [1e-300, 0];
    for (let i = k + 1; i < n; i++) {
      const f = cdiv(a[i][k], a[k][k]);
      if (f[0] === 0 && f[1] === 0) continue;
      for (let j = k; j < n; j++) {
        const t = cmul(f, a[k][j]);
        a[i][j] = [a[i][j][0] - t[0], a[i][j][1] - t[1]];
      }
      const t = cmul(f, b[k]);
      b[i] = [b[i][0] - t[0], b[i][1] - t[1]];
    }
  }
  const x: C[] = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s: C = [b[i][0], b[i][1]];
    for (let j = i + 1; j < n; j++) {
      const t = cmul(a[i][j], x[j]);
      s = [s[0] - t[0], s[1] - t[1]];
    }
    x[i] = cdiv(s, a[i][i]);
  }
  return x;
}

/** An eigenvector of the small matrix h for eigenvalue theta, by two steps of inverse iteration. */
function smallEigenvector(h: C[][], theta: C): C[] {
  const m = h.length;
  const scale = Math.max(cabs(theta), 1e-300);
  const shifted = h.map((row, i) => row.map((v, j): C => (i === j ? [v[0] - theta[0] - 1e-10 * scale, v[1] - theta[1]] : v)));
  let y: C[] = Array.from({ length: m }, (_, k): C => [1 + 0.1 * Math.sin(k + 1), 0]);
  for (let step = 0; step < 3; step++) {
    y = denseSolve(shifted, y);
    const s = Math.sqrt(y.reduce((t, v) => t + v[0] * v[0] + v[1] * v[1], 0));
    y = y.map((v): C => [v[0] / s, v[1] / s]);
  }
  return y;
}

export interface EigenPair {
  /** The eigenvalue lambda of K x = lambda M x. */
  lambda: C;
  x: CVec;
  /** Normwise backward error |K x - lambda M x| / ((|K| + |lambda| |M|) |x|). */
  residual: number;
}

export interface EigenOptions {
  /** How many eigenvalues nearest sigma. */
  count: number;
  /** Real shift. */
  sigma: number;
  /** Coordinates of each unknown, for the nested-dissection ordering. */
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  z?: ArrayLike<number>;
  /** Fill-reducing ordering of the shifted matrix; default nested dissection on x, y, z. */
  ordering?: Int32Array;
  /** Krylov space size; default max(2 count + 16, 24), at most n. */
  krylov?: number;
  restarts?: number;
  /** Converged when the backward error is below this. Default 1e-8. */
  tolerance?: number;
  /**
   * Projection applied to the start vector and every operator output, e.g.
   * removing discrete gradients so a 3D curl-curl null space cannot crowd the
   * shift. Default: none.
   */
  deflate?: (v: CVec) => CVec;
  /**
   * Factorization of the shifted matrix K - sigma M in the given ordering;
   * default the scalar LdlFactor. Must throw SingularMatrixError on a pivot
   * breakdown, as LdlFactor does (callers move the shift on it).
   */
  factorize?: (a: Csc, ordering: Int32Array) => { solveRefined(b: CVec): CVec };
}

/** The `count` eigenpairs of K x = lambda M x with lambda nearest sigma, nearest first. */
export function eigsNearShift(k: Csc, mass: Csc, options: EigenOptions): EigenPair[] {
  const n = k.n;
  const { count, sigma } = options;
  const tolerance = options.tolerance ?? 1e-8;
  // A = K - sigma M
  const shifted = linearCombination(k, 1, mass, -sigma);
  const ordering = options.ordering ?? nestedDissection(shifted, options.x, options.y, options.z);
  const factor = options.factorize ? options.factorize(shifted, ordering) : new LdlFactor(shifted, ordering);
  const deflate = options.deflate ?? ((v: CVec) => v);
  const op = (v: CVec): CVec => deflate(factor.solveRefined(multiply(mass, v)));

  const m = Math.min(n, options.krylov ?? Math.max(2 * count + 16, 24));
  let start = cvec(n);
  for (let i = 0; i < n; i++) {
    start.re[i] = Math.sin(1.3 * i + 0.7) + 0.5;
    start.im[i] = 0.3 * Math.cos(0.9 * i);
  }
  const normK = maxRowSum(k);
  const normM = maxRowSum(mass);
  let best: EigenPair[] = [];
  const restarts = options.restarts ?? 25;
  for (let round = 0; round <= restarts; round++) {
    const { basis, h, steps } = arnoldi(op, deflate(start), m);
    const small = Array.from({ length: steps }, (_, i) => Array.from({ length: steps }, (_, j): C => [h[i][j][0], h[i][j][1]]));
    const thetas = hessenbergEigenvalues(small.map((r) => r.map((v): C => [v[0], v[1]])));
    const order = thetas.map((th, idx) => ({ th, idx })).sort((p, q) => cabs(q.th) - cabs(p.th));
    const pairs: EigenPair[] = [];
    for (const { th } of order.slice(0, count)) {
      if (cabs(th) === 0) continue;
      const yv = smallEigenvector(small, th);
      const x = cvec(n);
      for (let j = 0; j < steps; j++) {
        const [yr, yi] = yv[j];
        const v = basis[j];
        for (let i = 0; i < n; i++) {
          x.re[i] += v.re[i] * yr - v.im[i] * yi;
          x.im[i] += v.re[i] * yi + v.im[i] * yr;
        }
      }
      const s = norm(x);
      for (let i = 0; i < n; i++) { x.re[i] /= s; x.im[i] /= s; }
      const inv = cdiv([1, 0], th);
      const lambda: C = [sigma + inv[0], inv[1]];
      pairs.push({ lambda, x, residual: backwardError(k, mass, normK, normM, lambda, x) });
    }
    best = pairs;
    if (pairs.length === count && pairs.every((p) => p.residual < tolerance)) break;
    // Explicit restart from the sum of the wanted Ritz vectors.
    start = cvec(n);
    for (const p of pairs) for (let i = 0; i < n; i++) { start.re[i] += p.x.re[i]; start.im[i] += p.x.im[i]; }
  }
  return best.sort((p, q) => cabs([p.lambda[0] - sigma, p.lambda[1]]) - cabs([q.lambda[0] - sigma, q.lambda[1]]));
}

/** Largest absolute row sum; for a symmetric matrix it bounds the 2-norm. */
function maxRowSum(a: Csc): number {
  const sums = new Float64Array(a.n);
  for (let j = 0; j < a.n; j++) for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) sums[a.row[p]] += Math.hypot(a.re[p], a.im[p]);
  return sums.reduce((m, v) => Math.max(m, v), 0);
}

function backwardError(k: Csc, mass: Csc, normK: number, normM: number, lambda: C, x: CVec): number {
  const kx = multiply(k, x);
  const mx = multiply(mass, x);
  let r = 0;
  for (let i = 0; i < x.re.length; i++) {
    const [lr, li] = lambda;
    const dr = kx.re[i] - (lr * mx.re[i] - li * mx.im[i]);
    const di = kx.im[i] - (lr * mx.im[i] + li * mx.re[i]);
    r += dr * dr + di * di;
  }
  return Math.sqrt(r) / ((normK + cabs(lambda) * normM) * norm(x) || 1);
}

/** m steps of Arnoldi with classical Gram-Schmidt done twice. h is (steps+1) x steps. */
function arnoldi(op: (v: CVec) => CVec, start: CVec, m: number): { basis: CVec[]; h: C[][]; steps: number } {
  const n = start.re.length;
  const basis: CVec[] = [];
  const h: C[][] = Array.from({ length: m + 1 }, () => Array.from({ length: m }, (): C => [0, 0]));
  const s0 = norm(start);
  const v0 = cvec(n);
  for (let i = 0; i < n; i++) { v0.re[i] = start.re[i] / s0; v0.im[i] = start.im[i] / s0; }
  basis.push(v0);
  let steps = m;
  for (let j = 0; j < m; j++) {
    const w = op(basis[j]);
    const wNorm0 = norm(w);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i <= j; i++) {
        const v = basis[i];
        let dr = 0;
        let di = 0;
        for (let q = 0; q < n; q++) {
          dr += v.re[q] * w.re[q] + v.im[q] * w.im[q];
          di += v.re[q] * w.im[q] - v.im[q] * w.re[q];
        }
        h[i][j] = [h[i][j][0] + dr, h[i][j][1] + di];
        for (let q = 0; q < n; q++) {
          w.re[q] -= dr * v.re[q] - di * v.im[q];
          w.im[q] -= dr * v.im[q] + di * v.re[q];
        }
      }
    }
    const wn = norm(w);
    h[j + 1][j] = [wn, 0];
    if (j === m - 1) break;
    if (wn <= 1e-12 * wNorm0) {
      steps = j + 1;
      break;
    }
    const next = cvec(n);
    for (let q = 0; q < n; q++) { next.re[q] = w.re[q] / wn; next.im[q] = w.im[q] / wn; }
    basis.push(next);
  }
  return { basis, h, steps };
}
