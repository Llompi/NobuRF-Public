/**
 * The lowest modes of K x = lambda M x from shift-invert windows, shared by
 * the eigen adapters (brick and tet), plus the small helpers both share
 * (solver commit, wall conductivity and surface resistance).
 *
 * Each window is a shift-invert Arnoldi solve (eigsNearShift) with gradient
 * deflation. A window is trusted strictly inside the circle around its shift
 * that passes through its farthest mode (the outermost cluster may be
 * missing a degenerate partner); windows are merged cluster by cluster
 * (relative 1e-6 in frequency), keeping the larger multiplicity, so a true
 * degeneracy is not collapsed. Pairs with |lambda| < 1e-5 sigma are the
 * discrete gradients, as in solveEigenmodes, and are returned as zeros.
 *
 * Two ways to place the windows:
 *   windowedModes: one shift below the lowest mode asking for all `want`
 *     modes, and optionally one near the top of the range as a cross-check;
 *   ladderModes: windows of a fixed small count, each new shift placed
 *     between the two highest trusted clusters above the previous shift, until
 *     `want` modes are covered. A small count keeps each Arnoldi solve far
 *     from its subspace size, so it converges in few restarts where one
 *     window of many clustered modes may not.
 */
import { execSync } from 'node:child_process';
import { eigsNearShift, type EigenOptions, type EigenPair } from '../../src/fem/eigen';
import { C0_MM_PER_S, frequencyOfLambda, lambdaOfHz, type Eigenmode } from '../../src/fem/eigenmode';
import { SingularMatrixError, type Csc, type CVec } from '../../src/fem/sparse';

export interface ShiftInvertProblem {
  k: Csc;
  m: Csc;
  /** Unknown positions, for the default ordering. */
  x: ArrayLike<number>; y: ArrayLike<number>; z: ArrayLike<number>;
  deflate: (v: CVec) => CVec;
  ordering: Int32Array;
  factorize?: EigenOptions['factorize'];
  /** The field stored on each mode, from an eigenvector over the unknowns. */
  fieldOf: (x: CVec) => CVec;
}

export interface Solved { modes: Eigenmode[]; zeros: number[][]; unknowns: number; seconds: number; solves: string[] }

export const fOfLambdaGHz = (lam: number) => (Math.sign(lam) * Math.sqrt(Math.abs(lam)) * C0_MM_PER_S) / (2 * Math.PI) / 1e9;

/** One solve: the modes trusted inside `radius` of `sigma` (lambda units). */
interface Window { sigma: number; radius: number; modes: Eigenmode[] }

/** One shift-invert window of `count` pairs near lambda = sigma; gradient pairs go to `zeros`, a line per solve to `solves`. */
function solveWindow(problem: ShiftInvertProblem, sigmaIn: number, count: number, zeros: number[][], solves: string[]): Window {
  // An unpivoted LDL^T of K - sigma M throws on a small pivot, and a slightly moved shift avoids it.
  let sigma = sigmaIn;
  let pairs: EigenPair[] | null = null;
  for (let attempt = 0; !pairs; attempt++) {
    try {
      pairs = eigsNearShift(problem.k, problem.m, {
        count, sigma, x: problem.x, y: problem.y, z: problem.z,
        krylov: 2 * count + 30, tolerance: 1e-8, deflate: problem.deflate, ordering: problem.ordering, factorize: problem.factorize,
      });
    } catch (err) {
      if (!(err instanceof SingularMatrixError) || attempt === 6) throw err;
      solves.push(`shift ${fOfLambdaGHz(sigma).toPrecision(5)} GHz: ${err.message}, moved up 7%`);
      sigma *= 1.07 ** 2;
    }
  }
  const modes: Eigenmode[] = [];
  for (const p of pairs) {
    if (Math.hypot(p.lambda[0], p.lambda[1]) < 1e-5 * sigma) { zeros.push([p.lambda[0], p.lambda[1]]); continue; }
    const [fr, fi] = frequencyOfLambda(p.lambda);
    modes.push({ fGHz: fr / 1e9, fImGHz: fi / 1e9, q: Math.abs(fi) < 1e-13 * fr ? Infinity : fr / (2 * fi), lambda: [p.lambda[0], p.lambda[1]], residual: p.residual, field: problem.fieldOf(p.x) });
  }
  const dist = (m: Eigenmode) => Math.hypot(m.lambda[0] - sigma, m.lambda[1]);
  const far = Math.max(...modes.map(dist));
  // Trust strictly inside the farthest cluster (relative 1e-6 in frequency, 2e-6 in lambda).
  const radius = far - 2e-6 * Math.max(...modes.map((m) => m.lambda[0]));
  const worst = Math.max(...pairs.map((p) => p.residual));
  solves.push(`shift ${fOfLambdaGHz(sigma).toPrecision(5)} GHz: ${pairs.length}/${count} pairs, ${pairs.length - modes.length} gradient, worst residual ${worst.toExponential(1)}`);
  return { sigma, radius, modes: modes.filter((m) => dist(m) < radius) };
}

/** Modes sorted and grouped into clusters (relative 1e-6 in frequency). */
function clusters(ms: Eigenmode[]): Eigenmode[][] {
  const sorted = [...ms].sort((a, b) => a.fGHz - b.fGHz);
  const out: Eigenmode[][] = [];
  for (const m of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(m.fGHz - last[0].fGHz) <= 1e-6 * m.fGHz) last.push(m); else out.push([m]);
  }
  return out;
}

/** Merge windows by cluster (larger multiplicity wins), keeping the contiguous covered run from the bottom. */
function mergeWindows(sets: Window[], solves: string[]): Eigenmode[] {
  let merged = clusters(sets[0].modes);
  for (const set of sets.slice(1)) {
    for (const c of clusters(set.modes)) {
      const at = merged.findIndex((m) => Math.abs(m[0].fGHz - c[0].fGHz) <= 1e-6 * c[0].fGHz);
      if (at < 0) merged.push(c);
      else if (c.length > merged[at].length) merged[at] = c;
    }
  }
  merged = merged.sort((a, b) => a[0].fGHz - b[0].fGHz);
  // Stop at the first gap between windows.
  const covered = (lam: number) => sets.some((s) => Math.abs(lam - s.sigma) < s.radius);
  const out: Eigenmode[] = [];
  for (const c of merged) {
    if (!covered(c[0].lambda[0])) break;
    out.push(...c);
  }
  // The window of some solve must reach down to lambda = 0, or a mode below the lowest found could be missing.
  if (!sets.some((st) => st.sigma - st.radius < 0)) solves.push('WARNING: no window reaches lambda = 0, the bottom of the spectrum is not verified');
  return out;
}

/**
 * About `want` of the lowest modes. `fLowGHz` is a frequency at or below the
 * lowest mode, `fTopGHz` (optional) one near the top of the wanted range.
 */
export function windowedModes(problem: ShiftInvertProblem, want: number, fLowGHz: number, fTopGHz?: number): Solved {
  const t0 = performance.now();
  const shifts: { fGHz: number; count: number }[] = [{ fGHz: fLowGHz, count: want }];
  if (fTopGHz) shifts.push({ fGHz: fTopGHz, count: Math.ceil(want / 2) + 6 });
  const zeros: number[][] = [];
  const solves: string[] = [];
  const sets = shifts.map((s) => solveWindow(problem, lambdaOfHz(s.fGHz * 1e9), s.count, zeros, solves));
  return { modes: mergeWindows(sets, solves), zeros, unknowns: problem.k.n, seconds: (performance.now() - t0) / 1e3, solves };
}

/**
 * At least `want` of the lowest modes from a ladder of windows of `perWindow`
 * pairs, the first at `fLowGHz` (at or below the lowest mode). Each next shift
 * sits midway (in lambda) between the two highest clusters the previous
 * window trusts above its shift (or halfway to its trusted edge when it has
 * fewer than two there), so it is inside the previous window and
 * consecutive windows overlap.
 */
export function ladderModes(problem: ShiftInvertProblem, want: number, fLowGHz: number, perWindow: number): Solved {
  const t0 = performance.now();
  const zeros: number[][] = [];
  const solves: string[] = [];
  const sets: Window[] = [];
  let sigma = lambdaOfHz(fLowGHz * 1e9);
  for (;;) {
    const set = solveWindow(problem, sigma, perWindow, zeros, solves);
    sets.push(set);
    const found = mergeWindows(sets, []);
    if (found.length >= want) return { modes: mergeWindows(sets, solves), zeros, unknowns: problem.k.n, seconds: (performance.now() - t0) / 1e3, solves };
    // Clusters above the shift; the next shift goes midway between the top two of them, or, with fewer than two,
    // halfway out to the edge of the trusted window.
    const above = clusters(set.modes).filter((c) => c[0].lambda[0] > set.sigma);
    const next = above.length >= 2 ? (above[above.length - 1][0].lambda[0] + above[above.length - 2][0].lambda[0]) / 2 : set.sigma + set.radius / 2;
    if (!(next > set.sigma)) throw new Error(`ladder does not advance from ${fOfLambdaGHz(set.sigma).toPrecision(5)} GHz`);
    sigma = next;
  }
}

const MU0 = 4e-7 * Math.PI;
const SIGMA_COPPER = 5.8e7;

/** The commit the adapters report as solver_commit, or 'unknown' outside a git checkout. */
export function commit(): string {
  try { return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}

/** Surface resistance of a good conductor, ohms per square. */
export const rsOhm = (fGHz: number, sigma: number) => Math.sqrt((Math.PI * fGHz * 1e9 * MU0) / sigma);

/** Wall conductivity from a case's walls text ("copper sigma 5.8e7 S/m"); copper when it names none. */
export function sigmaOf(walls: string): number {
  const m = /sigma\s*([0-9.]+e?[+-]?[0-9]*)/i.exec(walls);
  return m ? Number(m[1]) : SIGMA_COPPER;
}
