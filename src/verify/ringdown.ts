/**
 * Harmonic inversion of a ring-down: the frequencies, decay rates and
 * amplitudes of the damped sinusoids that make up a uniformly sampled real
 * signal, by the matrix pencil method (Y. Hua and T. K. Sarkar, "Matrix
 * pencil method for estimating parameters of exponentially damped/undamped
 * sinusoids in noise", IEEE Trans. ASSP 38(5), 1990, pp. 814-824), in its
 * SVD-truncated ("TLS") form.
 *
 * Unlike a DFT peak, whose resolution is 1 / record length, the pencil fits
 * the poles z_k = exp(s_k dt) themselves, so two resonances closer than
 * 1 / T still come out separately and a clean ring-down gives frequencies to
 * near the noise floor. Several records of the same system (probes at
 * different points of one cavity) share the poles and only differ in the
 * amplitudes, so their Hankel matrices are stacked: a mode that has a node at
 * one probe is still seen by the others.
 *
 * Everything here is self-contained dense linear algebra on purpose: this is
 * the independent check of the finite-element eigensolver (src/fem), so it
 * must not share that solver's eigenvalue code.
 *
 * Conventions: a mode is a e^{-alpha t} cos(omega t + phase), with
 * s = -alpha + j omega, f = omega / 2 pi and Q = omega / (2 alpha) = pi f / alpha.
 */

type Complex = [re: number, im: number];

export interface DampedSinusoid {
  /** omega / 2 pi, in Hz (0 for a constant or a pure exponential). */
  frequencyHz: number;
  /** alpha in 1/s: the envelope is exp(-alpha t). Negative for a growing component. */
  decayPerSec: number;
  /** omega / (2 alpha); Infinity when the fitted decay is zero or negative (no measurable loss). */
  q: number;
  /** Peak amplitude of the real sinusoid at t = 0, per input signal. */
  amplitudes: number[];
  /** Root mean square of `amplitudes`. */
  rmsAmplitude: number;
}

export interface MatrixPencilOptions {
  /** Sample interval of every signal, in seconds. */
  sampleIntervalSec: number;
  /**
   * Pencil parameter L (columns of the Hankel matrix minus one). Default
   * N / 3, which Hua and Sarkar find gives the least variance; capped by
   * maxPencil to bound the cost, which grows as L^2.
   */
  pencil?: number;
  maxPencil?: number;
  /** Number of complex poles kept. Default: every singular value above relativeSingularValueFloor. */
  order?: number;
  /**
   * Singular values below this fraction of the largest are noise. Set it a
   * few times above the relative noise of the data; the default suits
   * float32-accurate signals.
   */
  relativeSingularValueFloor?: number;
}

export interface MatrixPencilResult {
  /** One entry per pole with Im s >= 0 (a conjugate pair of a real signal is one sinusoid), lowest frequency first. */
  modes: DampedSinusoid[];
  /** Singular values of the stacked Hankel matrix, largest first. */
  singularValues: Float64Array;
  /** Complex poles kept (both members of every conjugate pair). */
  order: number;
  pencil: number;
}

const DEFAULT_MAX_PENCIL = 400;
const DEFAULT_SINGULAR_VALUE_FLOOR = 1e-6;

/** Frequencies, decay rates and amplitudes of the damped sinusoids in `signals` (one or more records of one system). */
export function matrixPencil(signals: ArrayLike<number>[], options: MatrixPencilOptions): MatrixPencilResult {
  if (signals.length === 0) throw new Error('matrix pencil needs at least one signal');
  const samples = signals[0].length;
  if (signals.some((s) => s.length !== samples)) throw new Error('matrix pencil signals must all have the same length');
  if (!(options.sampleIntervalSec > 0)) throw new Error(`sample interval must be > 0, got ${options.sampleIntervalSec}`);
  const pencil = options.pencil ?? Math.min(Math.floor(samples / 3), options.maxPencil ?? DEFAULT_MAX_PENCIL);
  if (!(Number.isInteger(pencil) && pencil >= 2 && pencil <= samples - 2)) throw new Error(`pencil parameter ${pencil} does not fit ${samples} samples`);

  const { singularValues, rightVectors } = hankelRightSingularVectors(signals, pencil);
  const floor = (options.relativeSingularValueFloor ?? DEFAULT_SINGULAR_VALUE_FLOOR) * singularValues[0];
  const order = options.order ?? singularValues.filter((s) => s > floor).length;
  if (!(Number.isInteger(order) && order >= 1 && order <= pencil)) throw new Error(`model order ${order} must be between 1 and the pencil parameter ${pencil}`);

  const poles = pencilPoles(rightVectors, pencil, order);
  const amplitudes = signals.map((signal) => vandermondeLeastSquares(signal, poles));
  const dt = options.sampleIntervalSec;
  const modes: DampedSinusoid[] = [];
  poles.forEach((z, k) => {
    // A real signal has its poles in conjugate pairs: keep the upper one, and a real pole (DC or a pure decay) once.
    if (z[1] < 0) return;
    const sRe = Math.log(Math.hypot(z[0], z[1])) / dt;
    const omega = Math.atan2(z[1], z[0]) / dt;
    const decay = -sRe;
    const pairFactor = z[1] > 0 ? 2 : 1;
    const perSignal = amplitudes.map((b) => pairFactor * Math.hypot(b[k][0], b[k][1]));
    modes.push({
      frequencyHz: omega / (2 * Math.PI),
      decayPerSec: decay,
      q: decay > 0 ? omega / (2 * decay) : Infinity,
      amplitudes: perSignal,
      rmsAmplitude: Math.sqrt(perSignal.reduce((s, a) => s + a * a, 0) / perSignal.length),
    });
  });
  modes.sort((a, b) => a.frequencyHz - b.frequencyHz);
  return { modes, singularValues, order, pencil };
}

/**
 * Right singular vectors (columns, largest singular value first) of the
 * Hankel matrices of all signals stacked: row i of signal c is
 * y_c[i .. i + pencil]. The tall matrix is first reduced to its triangular
 * factor R by Householder QR (same singular values and right vectors), and
 * R is diagonalised by one-sided Jacobi, which keeps the small singular
 * values accurate (forming Y^T Y would square their condition).
 */
function hankelRightSingularVectors(signals: ArrayLike<number>[], pencil: number): { singularValues: Float64Array; rightVectors: Float64Array[] } {
  const columns = pencil + 1;
  const rowsPerSignal = signals[0].length - pencil;
  const rows = rowsPerSignal * signals.length;
  // Column-major: each column is one contiguous array, which Householder updates walk down.
  const a = Array.from({ length: columns }, (_, j) => {
    const column = new Float64Array(rows);
    signals.forEach((signal, c) => {
      for (let i = 0; i < rowsPerSignal; i++) column[c * rowsPerSignal + i] = signal[i + j];
    });
    return column;
  });
  const r = householderTriangle(a, rows);
  return oneSidedJacobi(r);
}

/** The upper triangular R (columns x columns, column-major) of the QR factorization of the column-major matrix `a` (overwritten). */
function householderTriangle(a: Float64Array[], rows: number): Float64Array[] {
  const n = a.length;
  if (rows < n) throw new Error(`Hankel matrix has ${rows} rows, fewer than its ${n} columns: use a smaller pencil parameter`);
  for (let j = 0; j < n; j++) {
    const v = a[j];
    let norm2 = 0;
    for (let i = j; i < rows; i++) norm2 += v[i] * v[i];
    const norm = Math.sqrt(norm2);
    if (norm === 0) continue;
    // Reflect onto -sign(v_j) |v| e_j so the first entry of the Householder vector does not cancel.
    const alpha = v[j] > 0 ? -norm : norm;
    const v0 = v[j] - alpha;
    const beta = norm2 - v[j] * v[j] + v0 * v0;
    v[j] = v0;
    for (let k = j + 1; k < n; k++) {
      const w = a[k];
      let dot = 0;
      for (let i = j; i < rows; i++) dot += v[i] * w[i];
      const scale = (2 * dot) / beta;
      for (let i = j; i < rows; i++) w[i] -= scale * v[i];
    }
    v[j] = alpha;
  }
  return a.map((column, j) => {
    const out = new Float64Array(n);
    for (let i = 0; i <= j; i++) out[i] = column[i];
    return out;
  });
}

/**
 * SVD of a square column-major matrix by one-sided (Hestenes) Jacobi:
 * rotate pairs of columns until all are orthogonal; the column norms are
 * then the singular values and the accumulated rotations the right vectors.
 */
function oneSidedJacobi(columnsIn: Float64Array[]): { singularValues: Float64Array; rightVectors: Float64Array[] } {
  const n = columnsIn.length;
  const u = columnsIn.map((c) => Float64Array.from(c));
  const v = Array.from({ length: n }, (_, j) => {
    const e = new Float64Array(n);
    e[j] = 1;
    return e;
  });
  const MAX_SWEEPS = 60;
  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    let rotated = false;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const up = u[p];
        const uq = u[q];
        let alpha = 0;
        let beta = 0;
        let gamma = 0;
        for (let i = 0; i < n; i++) {
          alpha += up[i] * up[i];
          beta += uq[i] * uq[i];
          gamma += up[i] * uq[i];
        }
        if (gamma === 0 || Math.abs(gamma) <= 1e-15 * Math.sqrt(alpha * beta)) continue;
        rotated = true;
        const zeta = (beta - alpha) / (2 * gamma);
        const t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = c * t;
        for (const m of [u, v]) {
          const mp = m[p];
          const mq = m[q];
          for (let i = 0; i < n; i++) {
            const x = mp[i];
            const y = mq[i];
            mp[i] = c * x - s * y;
            mq[i] = s * x + c * y;
          }
        }
      }
    }
    if (!rotated) break;
    if (sweep === MAX_SWEEPS - 1) throw new Error('one-sided Jacobi SVD did not converge');
  }
  const norms = u.map((c) => Math.hypot(...c));
  const byValue = norms.map((_, j) => j).sort((x, y) => norms[y] - norms[x]);
  return { singularValues: Float64Array.from(byValue, (j) => norms[j]), rightVectors: byValue.map((j) => v[j]) };
}

/**
 * The poles: with V the first `order` right singular vectors (rows 0..L),
 * V1 its rows 0..L-1 and V2 its rows 1..L, the eigenvalues of
 * pinv(V1) V2 are the z_k (V = W T for the Vandermonde W of the poles, so
 * pinv(V1) V2 = T^-1 diag(z) T).
 */
function pencilPoles(rightVectors: Float64Array[], pencil: number, order: number): Complex[] {
  const kept = rightVectors.slice(0, order);
  // Normal equations (V1^T V1) A = V1^T V2: V1 is V less one row, so its columns stay nearly orthonormal and this is well conditioned.
  const gram = Array.from({ length: order }, (_, i) => Array.from({ length: order }, (_, j) => {
    let s = 0;
    for (let n = 0; n < pencil; n++) s += kept[i][n] * kept[j][n];
    return s;
  }));
  const cross = Array.from({ length: order }, (_, i) => Array.from({ length: order }, (_, j) => {
    let s = 0;
    for (let n = 0; n < pencil; n++) s += kept[i][n] * kept[j][n + 1];
    return s;
  }));
  const reduced = solveRealSystem(gram, cross);
  return realEigenvalues(reduced);
}

/** X with a X = b for square a and b (rows of numbers), by Gaussian elimination with partial pivoting. */
function solveRealSystem(a0: number[][], b0: number[][]): number[][] {
  const n = a0.length;
  const a = a0.map((r) => [...r]);
  const b = b0.map((r) => [...r]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (a[pivot][col] === 0) throw new Error('matrix pencil: singular normal equations (order too high for the data)');
    [a[col], a[pivot]] = [a[pivot], a[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    for (let r = col + 1; r < n; r++) {
      const f = a[r][col] / a[col][col];
      if (f === 0) continue;
      for (let c = col; c < n; c++) a[r][c] -= f * a[col][c];
      for (let c = 0; c < b[r].length; c++) b[r][c] -= f * b[col][c];
    }
  }
  for (let col = n - 1; col >= 0; col--) {
    for (let c = 0; c < b[col].length; c++) {
      let s = b[col][c];
      for (let k = col + 1; k < n; k++) s -= a[col][k] * b[k][c];
      b[col][c] = s / a[col][col];
    }
  }
  return b;
}

const cmul = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cabs = (a: Complex) => Math.hypot(a[0], a[1]);
const csqrt = (a: Complex): Complex => {
  const r = cabs(a);
  return [Math.sqrt(Math.max(0, (r + a[0]) / 2)), Math.sign(a[1] || 1) * Math.sqrt(Math.max(0, (r - a[0]) / 2))];
};

/**
 * Eigenvalues of a small real matrix: Householder reduction to upper
 * Hessenberg form, then the shifted QR algorithm in complex arithmetic
 * (single Wilkinson shifts, Givens rotations, deflation from the bottom).
 */
export function realEigenvalues(matrix: number[][]): Complex[] {
  const n = matrix.length;
  const a = matrix.map((r) => [...r]);
  for (let k = 0; k < n - 2; k++) {
    let norm2 = 0;
    for (let i = k + 1; i < n; i++) norm2 += a[i][k] * a[i][k];
    if (norm2 === 0) continue;
    const norm = Math.sqrt(norm2);
    const alpha = a[k + 1][k] > 0 ? -norm : norm;
    const v = new Float64Array(n);
    for (let i = k + 1; i < n; i++) v[i] = a[i][k];
    v[k + 1] -= alpha;
    const beta = v.reduce((s, x) => s + x * x, 0);
    // A <- P A P with P = I - 2 v v^T / beta, a similarity, so the eigenvalues are unchanged.
    for (let j = 0; j < n; j++) {
      let dot = 0;
      for (let i = k + 1; i < n; i++) dot += v[i] * a[i][j];
      const f = (2 * dot) / beta;
      for (let i = k + 1; i < n; i++) a[i][j] -= f * v[i];
    }
    for (let i = 0; i < n; i++) {
      let dot = 0;
      for (let j = k + 1; j < n; j++) dot += a[i][j] * v[j];
      const f = (2 * dot) / beta;
      for (let j = k + 1; j < n; j++) a[i][j] -= f * v[j];
    }
  }
  const h: Complex[][] = a.map((row, i) => row.map((x, j) => (j < i - 1 ? [0, 0] : [x, 0])));
  return hessenbergQr(h);
}

function hessenbergQr(h: Complex[][]): Complex[] {
  const out: Complex[] = new Array(h.length);
  let hi = h.length - 1;
  let iterations = 0;
  while (hi >= 0) {
    let lo = hi;
    while (lo > 0) {
      const scale = cabs(h[lo - 1][lo - 1]) + cabs(h[lo][lo]);
      if (cabs(h[lo][lo - 1]) <= 1e-15 * (scale || 1)) {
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
    if (++iterations > 500) throw new Error('Hessenberg QR did not converge');
    const mu = iterations % 11 === 10 ? exceptionalShift(h, hi) : wilkinsonShift(h, hi);
    for (let k = lo; k <= hi; k++) h[k][k] = [h[k][k][0] - mu[0], h[k][k][1] - mu[1]];
    const rotations: Array<[c: number, s: Complex]> = [];
    for (let k = lo; k < hi; k++) {
      const x = h[k][k];
      const y = h[k + 1][k];
      const r = Math.hypot(cabs(x), cabs(y));
      let c = 1;
      let s: Complex = [0, 0];
      if (r > 0 && cabs(x) === 0) [c, s] = [0, [1, 0]];
      else if (r > 0) {
        c = cabs(x) / r;
        s = cmul([x[0] / cabs(x), x[1] / cabs(x)], [y[0] / r, -y[1] / r]);
      }
      rotations.push([c, s]);
      for (let j = k; j <= hi; j++) {
        const p = h[k][j];
        const q = h[k + 1][j];
        const sq = cmul(s, q);
        const sConjP = cmul([s[0], -s[1]], p);
        h[k][j] = [c * p[0] + sq[0], c * p[1] + sq[1]];
        h[k + 1][j] = [c * q[0] - sConjP[0], c * q[1] - sConjP[1]];
      }
    }
    for (let k = lo; k < hi; k++) {
      const [c, s] = rotations[k - lo];
      for (let i = lo; i <= Math.min(k + 2, hi); i++) {
        const p = h[i][k];
        const q = h[i][k + 1];
        const qConjS = cmul(q, [s[0], -s[1]]);
        const pS = cmul(p, s);
        h[i][k] = [c * p[0] + qConjS[0], c * p[1] + qConjS[1]];
        h[i][k + 1] = [c * q[0] - pS[0], c * q[1] - pS[1]];
      }
    }
    for (let k = lo; k <= hi; k++) h[k][k] = [h[k][k][0] + mu[0], h[k][k][1] + mu[1]];
  }
  return out;
}

/** The eigenvalue of the trailing 2 x 2 block nearer its last diagonal entry. */
function wilkinsonShift(h: Complex[][], hi: number): Complex {
  const [a, b, c, d] = [h[hi - 1][hi - 1], h[hi - 1][hi], h[hi][hi - 1], h[hi][hi]];
  const half: Complex = [(a[0] - d[0]) / 2, (a[1] - d[1]) / 2];
  const bc = cmul(b, c);
  const disc = csqrt([half[0] * half[0] - half[1] * half[1] + bc[0], 2 * half[0] * half[1] + bc[1]]);
  const m1: Complex = [d[0] + half[0] + disc[0], d[1] + half[1] + disc[1]];
  const m2: Complex = [d[0] + half[0] - disc[0], d[1] + half[1] - disc[1]];
  return cabs([m1[0] - d[0], m1[1] - d[1]]) < cabs([m2[0] - d[0], m2[1] - d[1]]) ? m1 : m2;
}

/** A shift off the Wilkinson value, which breaks the cycles a real matrix with a complex pair can fall into. */
function exceptionalShift(h: Complex[][], hi: number): Complex {
  return [h[hi][hi][0] + cabs(h[hi][hi - 1]), h[hi][hi][1]];
}

/** Complex amplitudes b with signal[n] ~ sum_k b_k z_k^n, by least squares (normal equations of the Vandermonde matrix). */
function vandermondeLeastSquares(signal: ArrayLike<number>, poles: Complex[]): Complex[] {
  const m = poles.length;
  const powers = poles.map(() => [1, 0] as Complex);
  // gram[k][l] = sum_n conj(z_k^n) z_l^n, rhs[k] = sum_n conj(z_k^n) y_n
  const gram: Complex[][] = Array.from({ length: m }, () => Array.from({ length: m }, () => [0, 0] as Complex));
  const rhs: Complex[] = poles.map(() => [0, 0]);
  for (let n = 0; n < signal.length; n++) {
    for (let k = 0; k < m; k++) {
      const pk = powers[k];
      rhs[k][0] += pk[0] * signal[n];
      rhs[k][1] -= pk[1] * signal[n];
      for (let l = k; l < m; l++) {
        const pl = powers[l];
        gram[k][l][0] += pk[0] * pl[0] + pk[1] * pl[1];
        gram[k][l][1] += pk[0] * pl[1] - pk[1] * pl[0];
      }
    }
    for (let k = 0; k < m; k++) powers[k] = cmul(powers[k], poles[k]);
  }
  for (let k = 0; k < m; k++) for (let l = 0; l < k; l++) gram[k][l] = [gram[l][k][0], -gram[l][k][1]];
  return solveComplexSystem(gram, rhs);
}

/** x with a x = b for a square complex a, by Gaussian elimination with partial pivoting (inputs overwritten). */
function solveComplexSystem(a: Complex[][], b: Complex[]): Complex[] {
  const n = a.length;
  const cdiv = (p: Complex, q: Complex): Complex => {
    const d = q[0] * q[0] + q[1] * q[1];
    return [(p[0] * q[0] + p[1] * q[1]) / d, (p[1] * q[0] - p[0] * q[1]) / d];
  };
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (cabs(a[r][col]) > cabs(a[pivot][col])) pivot = r;
    if (cabs(a[pivot][col]) === 0) throw new Error('matrix pencil: two poles coincide, amplitudes are not determined');
    [a[col], a[pivot]] = [a[pivot], a[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    for (let r = col + 1; r < n; r++) {
      const f = cdiv(a[r][col], a[col][col]);
      for (let c = col; c < n; c++) {
        const t = cmul(f, a[col][c]);
        a[r][c] = [a[r][c][0] - t[0], a[r][c][1] - t[1]];
      }
      const t = cmul(f, b[col]);
      b[r] = [b[r][0] - t[0], b[r][1] - t[1]];
    }
  }
  const x: Complex[] = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s: Complex = [b[r][0], b[r][1]];
    for (let c = r + 1; c < n; c++) {
      const t = cmul(a[r][c], x[c]);
      s = [s[0] - t[0], s[1] - t[1]];
    }
    x[r] = cdiv(s, a[r][r]);
  }
  return x;
}

/**
 * Low-pass filter and decimate by `factor`: a Kaiser-windowed sinc FIR,
 * evaluated only at the kept samples. Filtering is linear and time
 * invariant, so every damped sinusoid stays one with the same frequency and
 * decay (only its amplitude and phase change); what it removes is the
 * content above the band of interest, which would otherwise alias and need
 * a far higher model order. Only outputs whose FIR window lies wholly inside
 * the record are returned (no edge transients).
 *
 * passHz and stopHz bound the transition band; stopbandDb sets the Kaiser
 * beta and, with the transition width, the number of taps (Kaiser's
 * formulas, Oppenheim and Schafer, Discrete-Time Signal Processing, 7.6).
 */
export function lowPassDecimate(
  signal: ArrayLike<number>,
  sampleIntervalSec: number,
  options: { factor: number; passHz: number; stopHz: number; stopbandDb?: number },
): Float64Array {
  const { factor, passHz, stopHz } = options;
  const stopbandDb = options.stopbandDb ?? 120;
  const outputNyquistHz = 1 / (2 * factor * sampleIntervalSec);
  if (!(Number.isInteger(factor) && factor >= 1)) throw new Error(`decimation factor must be a whole number >= 1, got ${factor}`);
  if (!(passHz > 0 && stopHz > passHz)) throw new Error(`low-pass band needs 0 < pass < stop, got ${passHz} and ${stopHz} Hz`);
  if (stopHz > outputNyquistHz) throw new Error(`stopband edge ${stopHz} Hz is above the decimated Nyquist frequency ${outputNyquistHz} Hz`);
  const transitionRad = 2 * Math.PI * (stopHz - passHz) * sampleIntervalSec;
  const halfTaps = Math.ceil((stopbandDb - 8) / (2.285 * transitionRad) / 2);
  const beta = stopbandDb > 50 ? 0.1102 * (stopbandDb - 8.7) : 0.5842 * (stopbandDb - 21) ** 0.4 + 0.07886 * (stopbandDb - 21);
  const cutoff = ((passHz + stopHz) / 2) * sampleIntervalSec;
  const taps = new Float64Array(2 * halfTaps + 1);
  const i0Beta = besselI0(beta);
  for (let n = -halfTaps; n <= halfTaps; n++) {
    const sinc = n === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * n) / (Math.PI * n);
    const window = besselI0(beta * Math.sqrt(1 - (n / halfTaps) ** 2)) / i0Beta;
    taps[n + halfTaps] = sinc * window;
  }
  const count = Math.floor((signal.length - taps.length) / factor) + 1;
  if (count < 1) throw new Error(`record of ${signal.length} samples is shorter than the ${taps.length}-tap filter`);
  const out = new Float64Array(count);
  for (let m = 0; m < count; m++) {
    const start = m * factor;
    let s = 0;
    for (let t = 0; t < taps.length; t++) s += taps[t] * signal[start + t];
    out[m] = s;
  }
  return out;
}

/** Modified Bessel function I0, by its power series (converges for every argument; the Kaiser betas used are below 15). */
function besselI0(x: number): number {
  let term = 1;
  let sum = 1;
  for (let k = 1; term > 1e-17 * sum; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}
