/**
 * Complex sparse matrices for the finite-element solvers, and a sparse
 * LDL^T factorization for complex symmetric (A = A^T, not Hermitian) systems,
 * which is what edge-element Maxwell matrices with lossy materials are.
 *
 * The factorization is Davis's up-looking LDL (T. A. Davis, "Algorithm 849:
 * a concise sparse Cholesky factorization package", ACM TOMS 31(4), 2005),
 * with complex arithmetic and no conjugation, on a nested-dissection ordering
 * built from the unknowns' positions. It does not pivot. The shifted
 * matrices the mode solver factors are indefinite, so a small pivot is
 * possible in principle: a pivot below PIVOT_FLOOR times the largest
 * diagonal entry throws, and every solve is checked by its residual and
 * improved by iterative refinement (solveRefined).
 */

/** Complex vector as two real arrays. */
export interface CVec {
  re: Float64Array;
  im: Float64Array;
}

export function cvec(n: number): CVec {
  return { re: new Float64Array(n), im: new Float64Array(n) };
}

/** Triplets of a matrix being assembled; duplicates add up. */
export class Triplets {
  rows: number[] = [];
  cols: number[] = [];
  re: number[] = [];
  im: number[] = [];

  constructor(readonly n: number) {}

  add(i: number, j: number, re: number, im = 0): void {
    if (re === 0 && im === 0) return;
    this.rows.push(i);
    this.cols.push(j);
    this.re.push(re);
    this.im.push(im);
  }
}

/** Square sparse matrix, compressed by column (rows sorted within a column, duplicates summed). */
export interface Csc {
  n: number;
  colStart: Int32Array;
  row: Int32Array;
  re: Float64Array;
  im: Float64Array;
}

export function toCsc(t: Triplets): Csc {
  const n = t.n;
  const count = new Int32Array(n + 1);
  for (const j of t.cols) count[j + 1]++;
  for (let j = 0; j < n; j++) count[j + 1] += count[j];
  const fill = count.slice(0, n);
  const nz = t.rows.length;
  const rowAll = new Int32Array(nz);
  const reAll = new Float64Array(nz);
  const imAll = new Float64Array(nz);
  for (let k = 0; k < nz; k++) {
    const at = fill[t.cols[k]]++;
    rowAll[at] = t.rows[k];
    reAll[at] = t.re[k];
    imAll[at] = t.im[k];
  }
  // Sort each column by row and sum duplicates.
  const colStart = new Int32Array(n + 1);
  const row: number[] = [];
  const re: number[] = [];
  const im: number[] = [];
  for (let j = 0; j < n; j++) {
    const order: number[] = [];
    for (let p = count[j]; p < count[j + 1]; p++) order.push(p);
    order.sort((a, b) => rowAll[a] - rowAll[b]);
    for (const p of order) {
      const last = row.length - 1;
      if (last >= colStart[j] && row.length > colStart[j] && row[last] === rowAll[p]) {
        re[last] += reAll[p];
        im[last] += imAll[p];
      } else {
        row.push(rowAll[p]);
        re.push(reAll[p]);
        im.push(imAll[p]);
      }
    }
    colStart[j + 1] = row.length;
  }
  return { n, colStart, row: Int32Array.from(row), re: Float64Array.from(re), im: Float64Array.from(im) };
}

/**
 * alpha A + beta B (real alpha, beta) for column-compressed A and B of the
 * same size, by merging their sorted columns: the same sums as adding both
 * through Triplets, without the triplet arrays.
 */
export function linearCombination(a: Csc, alpha: number, b: Csc, beta: number): Csc {
  if (a.n !== b.n) throw new Error(`linearCombination: sizes ${a.n} and ${b.n} differ`);
  const n = a.n;
  const colStart = new Int32Array(n + 1);
  for (let j = 0; j < n; j++) {
    let p = a.colStart[j], q = b.colStart[j], count = 0;
    while (p < a.colStart[j + 1] || q < b.colStart[j + 1]) {
      const ra = p < a.colStart[j + 1] ? a.row[p] : n, rb = q < b.colStart[j + 1] ? b.row[q] : n;
      if (ra <= rb) p++;
      if (rb <= ra) q++;
      count++;
    }
    colStart[j + 1] = colStart[j] + count;
  }
  const row = new Int32Array(colStart[n]), re = new Float64Array(colStart[n]), im = new Float64Array(colStart[n]);
  for (let j = 0; j < n; j++) {
    let p = a.colStart[j], q = b.colStart[j], at = colStart[j];
    while (p < a.colStart[j + 1] || q < b.colStart[j + 1]) {
      const ra = p < a.colStart[j + 1] ? a.row[p] : n, rb = q < b.colStart[j + 1] ? b.row[q] : n;
      row[at] = Math.min(ra, rb);
      if (ra <= rb) { re[at] += alpha * a.re[p]; im[at] += alpha * a.im[p]; p++; }
      if (rb <= ra) { re[at] += beta * b.re[q]; im[at] += beta * b.im[q]; q++; }
      at++;
    }
  }
  return { n, colStart, row, re, im };
}

/** y = A x for a column-compressed A. */
export function multiply(a: Csc, x: CVec, y: CVec = cvec(a.n)): CVec {
  y.re.fill(0);
  y.im.fill(0);
  for (let j = 0; j < a.n; j++) {
    const xr = x.re[j];
    const xi = x.im[j];
    if (xr === 0 && xi === 0) continue;
    for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) {
      const i = a.row[p];
      y.re[i] += a.re[p] * xr - a.im[p] * xi;
      y.im[i] += a.re[p] * xi + a.im[p] * xr;
    }
  }
  return y;
}

export function norm(x: CVec): number {
  let s = 0;
  for (let k = 0; k < x.re.length; k++) s += x.re[k] * x.re[k] + x.im[k] * x.im[k];
  return Math.sqrt(s);
}

/**
 * Fill-reducing order by geometric nested dissection: split the unknowns at
 * the median of their longer coordinate extent, take as separator the
 * unknowns of one half that touch the other in the matrix graph, order both
 * halves recursively, and the separator last. On a 2D mesh this is close to
 * optimal fill (order N log N) and needs no graph partitioner. Pass z for a
 * 3D mesh.
 */
export function nestedDissection(a: Csc, x: ArrayLike<number>, y: ArrayLike<number>, z?: ArrayLike<number>): Int32Array {
  const n = a.n;
  const order: number[] = [];
  const side = new Int8Array(n); // 0 = not in the current set, 1 = left, 2 = right
  const leaf = 48;
  const recurse = (set: number[]): void => {
    if (set.length <= leaf) {
      order.push(...set);
      return;
    }
    const axes = z ? [x, y, z] : [x, y];
    let coord = x;
    let widest = -1;
    for (const c of axes) {
      let [lo, hi] = [Infinity, -Infinity];
      for (const k of set) { lo = Math.min(lo, c[k]); hi = Math.max(hi, c[k]); }
      if (hi - lo > widest) { widest = hi - lo; coord = c; }
    }
    const sorted = [...set].sort((p, q) => coord[p] - coord[q] || p - q);
    const half = sorted.length >> 1;
    for (let m = 0; m < sorted.length; m++) side[sorted[m]] = m < half ? 1 : 2;
    const left: number[] = [];
    const right: number[] = [];
    const separator: number[] = [];
    for (let m = 0; m < half; m++) {
      const k = sorted[m];
      let touches = false;
      for (let p = a.colStart[k]; p < a.colStart[k + 1] && !touches; p++) touches = side[a.row[p]] === 2;
      (touches ? separator : left).push(k);
    }
    for (let m = half; m < sorted.length; m++) right.push(sorted[m]);
    for (const k of set) side[k] = 0;
    if (left.length === 0 || right.length === 0) {
      order.push(...set);
      return;
    }
    recurse(left);
    recurse(right);
    order.push(...separator);
  };
  recurse(Array.from({ length: n }, (_, k) => k));
  return Int32Array.from(order);
}

/** A pivot smaller than this, relative to the scaled diagonal (modulus 1), is treated as a breakdown. */
const PIVOT_FLOOR = 1e-13;

export class SingularMatrixError extends Error {}

/** L D L^T of P A P^T, A complex symmetric. */
export class LdlFactor {
  readonly n: number;
  private readonly perm: Int32Array;
  private readonly colStart: Int32Array;
  private readonly lRow: Int32Array;
  private readonly lRe: Float64Array;
  private readonly lIm: Float64Array;
  private readonly dRe: Float64Array;
  private readonly dIm: Float64Array;

  /** Nonzeros of L, below the diagonal. */
  get fill(): number {
    return this.lRow.length;
  }

  /** Symmetric diagonal scaling: the factor is of S A S with S = |diag A|^{-1/2}, which keeps blocks of very different size (curl-curl against k0^2 mass) from spoiling the unpivoted elimination. */
  private readonly scale: Float64Array;
  private readonly scaledNormA: number;

  constructor(private readonly a: Csc, perm: Int32Array) {
    const n = a.n;
    this.n = n;
    this.perm = perm;
    const scale = new Float64Array(n).fill(1);
    for (let j = 0; j < n; j++) {
      for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) {
        const m = Math.hypot(a.re[p], a.im[p]);
        if (a.row[p] === j && m > 0) scale[j] = 1 / Math.sqrt(m);
      }
    }
    this.scale = scale;
    // Infinity norm of S A S (A symmetric, so the largest column sum).
    let normA = 0;
    for (let j = 0; j < n; j++) {
      let sum = 0;
      for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) sum += Math.hypot(a.re[p], a.im[p]) * scale[a.row[p]] * scale[j];
      normA = Math.max(normA, sum);
    }
    this.scaledNormA = normA;
    const inverse = new Int32Array(n);
    for (let k = 0; k < n; k++) inverse[perm[k]] = k;

    // Symbolic: elimination tree and column counts of L.
    const parent = new Int32Array(n);
    const flag = new Int32Array(n);
    const lnz = new Int32Array(n);
    for (let k = 0; k < n; k++) {
      parent[k] = -1;
      flag[k] = k;
      const kk = perm[k];
      for (let p = a.colStart[kk]; p < a.colStart[kk + 1]; p++) {
        for (let i = inverse[a.row[p]]; i < k && flag[i] !== k; i = parent[i]) {
          if (parent[i] === -1) parent[i] = k;
          lnz[i]++;
          flag[i] = k;
        }
      }
    }
    const colStart = new Int32Array(n + 1);
    for (let k = 0; k < n; k++) colStart[k + 1] = colStart[k] + lnz[k];
    this.colStart = colStart;
    const total = colStart[n];
    this.lRow = new Int32Array(total);
    this.lRe = new Float64Array(total);
    this.lIm = new Float64Array(total);
    this.dRe = new Float64Array(n);
    this.dIm = new Float64Array(n);

    // After scaling every nonzero diagonal entry has modulus 1.
    const floor = PIVOT_FLOOR;

    // Numeric, row by row (up-looking).
    const yRe = new Float64Array(n);
    const yIm = new Float64Array(n);
    const pattern = new Int32Array(n);
    lnz.fill(0);
    for (let k = 0; k < n; k++) {
      let top = n;
      flag[k] = k;
      const kk = perm[k];
      for (let p = a.colStart[kk]; p < a.colStart[kk + 1]; p++) {
        let i = inverse[a.row[p]];
        if (i > k) continue;
        const f = scale[a.row[p]] * scale[kk];
        yRe[i] += f * a.re[p];
        yIm[i] += f * a.im[p];
        let len = 0;
        for (; flag[i] !== k; i = parent[i]) {
          pattern[len++] = i;
          flag[i] = k;
        }
        while (len > 0) pattern[--top] = pattern[--len];
      }
      let dr = yRe[k];
      let di = yIm[k];
      yRe[k] = 0;
      yIm[k] = 0;
      for (; top < n; top++) {
        const i = pattern[top];
        const vr = yRe[i];
        const vi = yIm[i];
        yRe[i] = 0;
        yIm[i] = 0;
        const end = colStart[i] + lnz[i];
        for (let p = colStart[i]; p < end; p++) {
          const r = this.lRow[p];
          yRe[r] -= this.lRe[p] * vr - this.lIm[p] * vi;
          yIm[r] -= this.lRe[p] * vi + this.lIm[p] * vr;
        }
        // l_ki = y_i / d_i
        const den = this.dRe[i] * this.dRe[i] + this.dIm[i] * this.dIm[i];
        const lr = (vr * this.dRe[i] + vi * this.dIm[i]) / den;
        const li = (vi * this.dRe[i] - vr * this.dIm[i]) / den;
        dr -= lr * vr - li * vi;
        di -= lr * vi + li * vr;
        this.lRow[end] = k;
        this.lRe[end] = lr;
        this.lIm[end] = li;
        lnz[i]++;
      }
      if (!(Math.hypot(dr, di) > floor)) throw new SingularMatrixError(`zero pivot at unknown ${perm[k]} of ${n}`);
      this.dRe[k] = dr;
      this.dIm[k] = di;
    }
  }

  /** x = A^{-1} b, one pass. */
  solve(b: CVec): CVec {
    const n = this.n;
    const xr = new Float64Array(n);
    const xi = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const q = this.perm[k];
      xr[k] = b.re[q] * this.scale[q];
      xi[k] = b.im[q] * this.scale[q];
    }
    for (let j = 0; j < n; j++) {
      const vr = xr[j];
      const vi = xi[j];
      if (vr === 0 && vi === 0) continue;
      for (let p = this.colStart[j]; p < this.colStart[j + 1]; p++) {
        const r = this.lRow[p];
        xr[r] -= this.lRe[p] * vr - this.lIm[p] * vi;
        xi[r] -= this.lRe[p] * vi + this.lIm[p] * vr;
      }
    }
    for (let j = 0; j < n; j++) {
      const den = this.dRe[j] * this.dRe[j] + this.dIm[j] * this.dIm[j];
      const vr = xr[j];
      const vi = xi[j];
      xr[j] = (vr * this.dRe[j] + vi * this.dIm[j]) / den;
      xi[j] = (vi * this.dRe[j] - vr * this.dIm[j]) / den;
    }
    for (let j = n - 1; j >= 0; j--) {
      let sr = xr[j];
      let si = xi[j];
      for (let p = this.colStart[j]; p < this.colStart[j + 1]; p++) {
        const r = this.lRow[p];
        sr -= this.lRe[p] * xr[r] - this.lIm[p] * xi[r];
        si -= this.lRe[p] * xi[r] + this.lIm[p] * xr[r];
      }
      xr[j] = sr;
      xi[j] = si;
    }
    const x = cvec(n);
    for (let k = 0; k < n; k++) {
      const q = this.perm[k];
      x.re[q] = xr[k] * this.scale[q];
      x.im[q] = xi[k] * this.scale[q];
    }
    return x;
  }

  /**
   * Solve with iterative refinement until the normwise backward error
   * |r| / (|A| |x| + |b|), measured on the scaled system S A S, is below
   * `tolerance`, or `maxSteps` steps. Refinement in working precision cannot
   * go below the matrix's conditioning, so after the last step a backward
   * error up to `accept` is returned; above it the call throws (a
   * factorization spoiled by a small pivot).
   */
  solveRefined(b: CVec, tolerance = 1e-12, maxSteps = 4, accept = 1e-9): CVec {
    const s = this.scale;
    const scaledNorm = (v: CVec, power: 1 | -1) => {
      let t = 0;
      for (let k = 0; k < this.n; k++) {
        const f = power === 1 ? s[k] : 1 / s[k];
        t += (v.re[k] * v.re[k] + v.im[k] * v.im[k]) * f * f;
      }
      return Math.sqrt(t);
    };
    const bNorm = scaledNorm(b, 1);
    const x = this.solve(b);
    const ax = cvec(this.n);
    for (let step = 0; ; step++) {
      multiply(this.a, x, ax);
      const r = cvec(this.n);
      for (let k = 0; k < this.n; k++) {
        r.re[k] = b.re[k] - ax.re[k];
        r.im[k] = b.im[k] - ax.im[k];
      }
      const backward = scaledNorm(r, 1) / (this.scaledNormA * scaledNorm(x, -1) + bNorm || 1);
      if (backward <= tolerance) return x;
      if (step === maxSteps) {
        if (backward <= accept) return x;
        throw new SingularMatrixError(`linear solve backward error ${backward.toExponential(1)} after ${maxSteps} refinement steps`);
      }
      const dx = this.solve(r);
      for (let k = 0; k < this.n; k++) {
        x.re[k] += dx.re[k];
        x.im[k] += dx.im[k];
      }
    }
  }
}
