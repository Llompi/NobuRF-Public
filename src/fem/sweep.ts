/**
 * Interpolating frequency sweep for the driven FEM: a few full solves at
 * chosen frequencies, a rational interpolant of every S-parameter through
 * them, and new solves where the interpolant is least certain, until it stops
 * changing.
 *
 * The interpolant is AAA (Y. Nakatsukasa, O. Sete, L. N. Trefethen, "The AAA
 * algorithm for rational approximation", SIAM J. Sci. Comput. 40(3), 2018) in
 * its set-valued form (all S entries share one denominator, as the network's
 * poles are common to every entry). At most half the solved frequencies are
 * support points, where the fit is exact; the rest check it by least squares:
 *
 *   r(f) = sum_k w_k F_k / (f - f_k)  /  sum_k w_k / (f - f_k),
 *
 * with support points chosen greedily among the solved frequencies and the
 * weights w the right singular vector, for the smallest singular value, of
 * the stacked Loewner matrix over the other solved frequencies. A new solve
 * goes where the fits with and without the latest solve differ most.
 *
 * Measured by tests/fem_sweep.test.ts.
 */

export type Complex = [number, number];

/** A barycentric rational interpolant through support points, for several functions at once. */
export interface Barycentric {
  support: number[];
  /** values[k][m]: function m at support point k. */
  values: Complex[][];
  weights: Complex[];
}

const cmul = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a: Complex, b: Complex): Complex => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};

export function evaluate(r: Barycentric, f: number): Complex[] {
  const m = r.values[0].length;
  const exact = r.support.indexOf(f);
  if (exact >= 0) return r.values[exact].map((v) => [v[0], v[1]]);
  let den: Complex = [0, 0];
  const num: Complex[] = Array.from({ length: m }, () => [0, 0]);
  r.support.forEach((fk, k) => {
    const c = cdiv(r.weights[k], [f - fk, 0]);
    den = [den[0] + c[0], den[1] + c[1]];
    for (let j = 0; j < m; j++) {
      const t = cmul(c, r.values[k][j]);
      num[j] = [num[j][0] + t[0], num[j][1] + t[1]];
    }
  });
  return num.map((v) => cdiv(v, den));
}

/**
 * Right singular vector of the smallest singular value of a complex matrix
 * (rows x cols, cols small), by one-sided Jacobi (Hestenes) SVD, which keeps
 * full accuracy for the small singular values AAA depends on.
 */
export function smallestRightSingularVector(rows: Complex[][], cols: number): Complex[] {
  const m = rows.length;
  // Work on columns: A (m x n) re/im, V (n x n) identity.
  const are = Array.from({ length: cols }, (_, j) => Float64Array.from(rows, (r) => r[j][0]));
  const aim = Array.from({ length: cols }, (_, j) => Float64Array.from(rows, (r) => r[j][1]));
  const vre = Array.from({ length: cols }, (_, j) => Float64Array.from({ length: cols }, (_, i) => (i === j ? 1 : 0)));
  const vim = Array.from({ length: cols }, () => new Float64Array(cols));
  for (let sweep = 0; sweep < 60; sweep++) {
    let rotated = false;
    for (let p = 0; p < cols - 1; p++) for (let q = p + 1; q < cols; q++) {
      // alpha = |a_p|^2, beta = |a_q|^2, gamma = a_p^H a_q
      let alpha = 0, beta = 0, gr = 0, gi = 0;
      for (let i = 0; i < m; i++) {
        alpha += are[p][i] ** 2 + aim[p][i] ** 2;
        beta += are[q][i] ** 2 + aim[q][i] ** 2;
        gr += are[p][i] * are[q][i] + aim[p][i] * aim[q][i];
        gi += are[p][i] * aim[q][i] - aim[p][i] * are[q][i];
      }
      const g = Math.hypot(gr, gi);
      if (g <= 1e-15 * Math.sqrt(alpha * beta) || g === 0) continue;
      rotated = true;
      // Rotate to zero gamma: with phase e = gamma / |gamma|, a real Jacobi rotation on (a_p, a_q e^-1).
      const er = gr / g, ei = gi / g;
      const zeta = (beta - alpha) / (2 * g);
      const t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = c * t;
      const rotate = (xr: Float64Array[], xi: Float64Array[], len: number) => {
        for (let i = 0; i < len; i++) {
          const [pr, pi] = [xr[p][i], xi[p][i]];
          // q' = a_q * conj(e)
          const qr = xr[q][i] * er + xi[q][i] * ei;
          const qi = xi[q][i] * er - xr[q][i] * ei;
          const npr = c * pr - s * qr, npi = c * pi - s * qi;
          const nqr = s * pr + c * qr, nqi = s * pi + c * qi;
          xr[p][i] = npr; xi[p][i] = npi;
          // back: a_q = q'' * e
          xr[q][i] = nqr * er - nqi * ei;
          xi[q][i] = nqr * ei + nqi * er;
        }
      };
      rotate(are, aim, m);
      rotate(vre, vim, cols);
    }
    if (!rotated) break;
  }
  let best = 0;
  let bestNorm = Infinity;
  for (let j = 0; j < cols; j++) {
    let n2 = 0;
    for (let i = 0; i < m; i++) n2 += are[j][i] ** 2 + aim[j][i] ** 2;
    if (n2 < bestNorm) { bestNorm = n2; best = j; }
  }
  return Array.from({ length: cols }, (_, i) => [vre[best][i], vim[best][i]] as Complex);
}

export interface SweepSample {
  fHz: number;
  values: Complex[];
}

export interface SweepOptions {
  fMinHz: number;
  fMaxHz: number;
  /** Solves to start with, spread evenly over the band (ends included). */
  initialPoints?: number;
  maxPoints?: number;
  /** Stop when no S entry of the interpolant moves more than this between two refinements anywhere on the grid. */
  tolerance?: number;
  /** Points of the dense output grid. */
  gridPoints: number;
  /**
   * How closely the interpolant must match the solved samples, relative to
   * the largest value. Default tolerance / 100: fitting tighter than the
   * solves are accurate (iterative solves, rounding) fits their noise with
   * spurious pole-zero pairs between samples, and the sweep never settles.
   */
  fitTolerance?: number;
}

export interface SweepResult {
  samples: SweepSample[];
  grid: number[];
  /** gridValues[g][m] */
  gridValues: Complex[][];
  /** Largest change of the interpolant at the last refinement (the error estimate). */
  lastChange: number;
  converged: boolean;
}

/**
 * Adaptive interpolating sweep: solve at initialPoints frequencies, then
 * repeatedly fit the interpolant, compare it with the fit without the newest
 * point, and solve where they differ most, until the largest difference is
 * below the tolerance twice in a row or maxPoints solves are done.
 */
export async function adaptiveSweep(solveAt: (fHz: number) => Promise<Complex[]> | Complex[], options: SweepOptions): Promise<SweepResult> {
  const { fMinHz, fMaxHz, gridPoints } = options;
  const initial = Math.max(3, options.initialPoints ?? 5);
  const maxPoints = options.maxPoints ?? 40;
  const tolerance = options.tolerance ?? 2e-3;
  const fitTolerance = options.fitTolerance ?? tolerance / 100;
  const fit = (points: SweepSample[]) => interpolant(points, fitTolerance);
  const grid = Array.from({ length: gridPoints }, (_, k) => fMinHz + ((fMaxHz - fMinHz) * k) / (gridPoints - 1));
  const samples: SweepSample[] = [];
  const add = async (f: number) => { samples.push({ fHz: f, values: await solveAt(f) }); samples.sort((a, b) => a.fHz - b.fHz); };
  for (let k = 0; k < initial; k++) await add(fMinHz + ((fMaxHz - fMinHz) * k) / (initial - 1));
  let previous = fit(samples);
  let lastChange = Infinity;
  let quiet = 0;
  while (samples.length < maxPoints) {
    // Where would a new point teach most? The grid point farthest from every solved frequency,
    // weighted by how much the fit there moved last time.
    const current = fit(samples);
    if (samples.length === initial) {
      // No earlier fit to compare with yet: split the widest gap.
      let gap = 0, at = 0;
      for (let k = 0; k + 1 < samples.length; k++) if (samples[k + 1].fHz - samples[k].fHz > gap) { gap = samples[k + 1].fHz - samples[k].fHz; at = samples[k].fHz + gap / 2; }
      previous = current;
      await add(at);
      continue;
    }
    let worst = -1;
    let worstChange = 0;
    for (const f of grid) {
      if (samples.some((s) => Math.abs(s.fHz - f) < 1e-9 * fMaxHz)) continue;
      const a = evaluate(current, f);
      const b = evaluate(previous, f);
      let change = 0;
      for (let j = 0; j < a.length; j++) change = Math.max(change, Math.hypot(a[j][0] - b[j][0], a[j][1] - b[j][1]));
      if (change > worstChange || worst < 0) { worstChange = change; worst = f; }
    }
    lastChange = worstChange;
    if (samples.length > initial && worstChange < tolerance) {
      quiet++;
      if (quiet >= 2) break;
    } else quiet = 0;
    previous = current;
    await add(worst);
  }
  const final = fit(samples);
  return { samples, grid, gridValues: grid.map((f) => evaluate(final, f)), lastChange, converged: lastChange < tolerance };
}

/**
 * Set-valued AAA on the samples: support points chosen greedily where the
 * current approximant misses most, weights by least squares on the other
 * samples, until every sample is matched to `relativeTolerance` of the
 * largest value or half the samples are support points (beyond that the fit
 * has no samples left to check it).
 */
export function interpolant(samples: SweepSample[], relativeTolerance = 1e-12): Barycentric {
  const z = samples.map((s) => s.fHz);
  const f = samples.map((s) => s.values);
  const n = z.length;
  const m = f[0].length;
  let scale = 0;
  for (const row of f) for (const v of row) scale = Math.max(scale, Math.hypot(v[0], v[1]));
  const mean: Complex[] = Array.from({ length: m }, (_, j) => {
    let re = 0, im = 0;
    for (const row of f) { re += row[j][0]; im += row[j][1]; }
    return [re / n, im / n];
  });
  const support: number[] = [];
  let approx: Complex[][] = f.map(() => mean.map((v) => [v[0], v[1]] as Complex));
  let best: Barycentric = { support: [], values: [], weights: [] };
  const maxSupport = Math.max(1, Math.floor((n + 1) / 2));
  while (support.length < maxSupport) {
    let worst = -1;
    let worstErr = -1;
    for (let i = 0; i < n; i++) {
      if (support.includes(i)) continue;
      let err = 0;
      for (let j = 0; j < m; j++) err = Math.max(err, Math.hypot(f[i][j][0] - approx[i][j][0], f[i][j][1] - approx[i][j][1]));
      if (err > worstErr) { worstErr = err; worst = i; }
    }
    if (support.length > 0 && worstErr <= relativeTolerance * scale) break;
    support.push(worst);
    const rest = Array.from({ length: n }, (_, i) => i).filter((i) => !support.includes(i));
    const rows: Complex[][] = [];
    for (const i of rest) for (let j = 0; j < m; j++) {
      rows.push(support.map((k) => [(f[i][j][0] - f[k][j][0]) / (z[i] - z[k]), (f[i][j][1] - f[k][j][1]) / (z[i] - z[k])] as Complex));
    }
    const weights = rows.length >= support.length ? smallestRightSingularVector(rows, support.length) : support.map(() => [1, 0] as Complex);
    best = { support: support.map((k) => z[k]), values: support.map((k) => f[k]), weights };
    approx = z.map((zi) => evaluate(best, zi));
  }
  return best;
}
