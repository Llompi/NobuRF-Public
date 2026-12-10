/**
 * Adapter: the 2D FEM mode solver (src/fem/port_modes.ts, meshed by
 * src/fem/line_section.ts) on the blinded modes2d cases whose cross-section is
 * built from rectangles: a PEC box, dielectric rectangles, zero-thickness strips.
 *
 * It reads only the blinded case (problem block, quantity names, units, inputs)
 * and never the expected values. Nothing here tunes the solver: every level is
 * the solver's own default mesh (refine 0, graded as the default) or the same
 * mesh with every size scaled by 2^-refine (CASE_REFINES), so the ratio is exactly 2.
 * h_mm is the nominal largest cell, the solver's default maxMm / 2^refine
 * (min(lambda_min / 20, shorter box side / 20) at the mesh frequency); `dofs` is
 * the solver's unknown count.
 *
 * Cutoffs (beta = 0). The solver solves for beta at a given frequency.
 *  - Homogeneous guides (M01, M09): one solve at a fixed frequency and the
 *    exact relation kc^2 = k0^2 eps_r mu_r - beta^2, which holds mode by mode
 *    (the guide's modes are TE or TM with kc independent of frequency, and the
 *    edge/nodal discretisation keeps this split, so it holds for the discrete
 *    eigenvalues too). Evanescent modes (beta^2 < 0) count as well, so modes
 *    above the solve frequency are found from the same solve. The relation is
 *    cross-checked in `checks` by a second solve at another frequency and by
 *    the root search below on the default mesh.
 *  - Inhomogeneous guides (M04, M12): a root search on g_i(f) = 0, where g_i is
 *    the i-th largest beta^2 at frequency f (continuous in f; it crosses zero at
 *    the i-th cutoff for a lossless guide whose beta^2 rises with frequency).
 *    Every solve is cached and shared between modes: bracket on a grid in f^2,
 *    then secant steps in f^2 (beta^2 is close to linear in k0^2), bisection as
 *    the fallback, stopped when |beta^2| < 1e-10 k0^2 at a solved point. The
 *    mesh is fixed for the whole search.
 *  - TE / TM family (M09, M12): from the mode's field. Homogeneous: TE modes
 *    have E_z = 0, so the E_z share of int |E|^2 is round-off for TE and order 1
 *    for TM. At a cutoff (beta -> 0) the equations split into E_t-only (TE
 *    family) and E_z-only (TM family) problems, and the share is taken at the
 *    solved point next to the root.
 *
 * Line quantities: Z0 is the solver's power-current Z_PI = 2P / |I|^2 for a
 * single strip. For the coupled pair the even and odd TEM modes are degenerate
 * in a homogeneous fill (same beta). The solver now splits them into even and
 * odd itself (its per-line Z_PI is recorded in `checks`); the graded values stay
 * on a method that holds for any mix of the two: the adapter forms the
 * characteristic impedance matrix
 * Z_c = [V_a V_b][I_a I_b]^-1 from the solver's conductor voltages and currents
 * of the two modes (exact for any mix of TEM modes) and reports
 * Z0e = Z11 + Z12 and Z0o = Z11 - Z12 (symmetrised).
 *
 * Unsupported (need a mesher for curved or non-rectangular boundaries): see UNSUPPORTED.
 */
import { execSync } from 'node:child_process';
import type { ResultFile, ResultLevel } from '../../src/verify/fem_grade';
import { meshSection, solveLineSection, type Conductor, type Dielectric, type LineMode, type LineSection, type MeshSettings } from '../../src/fem/line_section';
import { fieldInTriangle, solvePortModes, type PortMode, type TriMesh2d } from '../../src/fem/port_modes';
import type { BlindCase, FemAdapter } from './adapters';

const SOLVER = 'noburf-fem-modes2d';
const C0 = 299.792458; // mm/ns, so f in GHz -> k0 = 2 pi f / C0 rad/mm
const k0Of = (fGHz: number) => (2 * Math.PI * fGHz) / C0;
const fOfK = (k: number) => (k * C0) / (2 * Math.PI);
/**
 * Mesh levels per case, as line_section refine exponents (every size and the
 * grading slope scale by 2^-refine, so each level is a true halving). The
 * default is 0, 1, 2. The two root-search cases use -1, 0, 1 (one doubling, the
 * default, one halving: still ratio 2, still graded on the default refine 0) for
 * runtime: they take 100 to 280 solves per level (M04 refine 2: 114k unknowns).
 * FEM_REFINES overrides for every case.
 */
const CASE_REFINES: Record<string, number[]> = {
  'M04-slab-loaded-guide': [-1, 0, 1], 'M12-checkerboard-dauge': [-1, 0, 1],
};
let REFINES = [0, 1, 2];
const setRefines = (id: string) => { REFINES = process.env.FEM_REFINES ? process.env.FEM_REFINES.split(',').map(Number) : (CASE_REFINES[id] ?? [0, 1, 2]); };

export const UNSUPPORTED: Record<string, string> = {
  'M02-circular-empty': 'circular boundary: needs an unstructured (curved-boundary) mesher; line_section meshes rectangles only',
  'M03-coax-ptfe': 'annular (coax) boundary: needs an unstructured mesher',
  'M10-lshape-dauge': 'L-shaped polygon: needs a polygon mesher (the PEC box of line_section is a full rectangle)',
  'M11-ring-sector-dauge': 'annular sector: needs an unstructured (curved-boundary) mesher',
};

const commit = (() => { try { return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return undefined; } })();

type P = Record<string, unknown>;
const obj = (x: unknown) => x as P;
const nums = (x: unknown) => x as number[];

/** The solver's default largest cell (line_section.meshSection), for the nominal h of each level. */
function nominalMaxMm(s: LineSection, fMaxGHz: number): number {
  const epsMu = Math.max(1, ...s.dielectrics.map((d) => d.epsR * (d.muR ?? 1)));
  return Math.min(C0 / fMaxGHz / Math.sqrt(epsMu) / 20, Math.min(s.widthMm, s.heightMm) / 20);
}

interface Level { refine: number; h: number; mesh: MeshSettings }
const levelsFor = (s: LineSection, fMaxGHz: number): Level[] =>
  REFINES.map((r) => ({ refine: r, h: nominalMaxMm(s, fMaxGHz) / 2 ** r, mesh: r === 0 ? {} : { refine: r } }));

function log(...a: unknown[]) { console.error(`[${SOLVER}]`, ...a); }

// ---------- field helpers ----------

const MID: Array<[number, number, number]> = [[0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]];

/** Share of int |E_z|^2 in int (|E_t|^2 + |E_z|^2): 0 for TE, large for TM (near cutoff: ~1). */
function ezShare(mesh: TriMesh2d, topology: ReturnType<typeof solvePortModes>['topology'], mode: PortMode): number {
  let et = 0;
  let ez = 0;
  topology.elements.forEach((el, t) => {
    for (const q of MID) {
      const f = fieldInTriangle(mesh, topology, mode, t, q).et;
      et += (el.area / 3) * (f[0][0] ** 2 + f[0][1] ** 2 + f[1][0] ** 2 + f[1][1] ** 2);
    }
    for (let k = 0; k < 3; k++) {
      const n = mesh.triangles[3 * t + k];
      ez += (el.area / 3) * (mode.nodeEz.re[n] ** 2 + mode.nodeEz.im[n] ** 2);
    }
  });
  return ez / (et + ez);
}

const beta2 = (m: { betaPerMm: [number, number] }) => m.betaPerMm[0] ** 2 - m.betaPerMm[1] ** 2;

interface Sample { f: number; k02: number; b2: number[]; modes: PortMode[]; residual: number }

/** One eigensolve on a fixed mesh; modes sorted by beta^2, largest first. */
function sampleAt(mesh: TriMesh2d, fGHz: number, count: number, need = count): Sample & { solved: ReturnType<typeof solvePortModes> } {
  const solved = solvePortModes(mesh, { frequencyHz: fGHz * 1e9, count });
  // The solver drops unconverged pairs (in practice the farthest from the shift, at the tail);
  // fewer than `need` would leave a wanted rank undefined.
  if (solved.modes.length < need) throw new Error(`${solved.modes.length} of ${count} modes converged at ${fGHz} GHz`);
  const modes = [...solved.modes].sort((a, b) => beta2(b) - beta2(a));
  return { f: fGHz, k02: k0Of(fGHz) ** 2, b2: modes.map(beta2), modes, residual: Math.max(...modes.map((m) => m.residual)), solved };
}

class NoCleanSample extends Error {}

/**
 * Cutoff frequencies (GHz) of the `wanted` lowest modes on a fixed mesh, by a
 * root search on g_i(k0^2) = i-th largest beta^2. Every solve is cached and
 * shared between modes. Each root is bracketed on a grid in f^2, then found by
 * interpolation: four solves at k0^2 = x*(1 +- 4e-4) and x*(1 +- 1.2e-3) around
 * the current estimate x*, a cubic through them, re-centred until the root
 * moves less than 1e-4 relative. Interpolating across the root, rather than
 * landing on it, keeps the search independent of how well the eigensolver does
 * at beta^2 = 0 exactly (an earlier solver dropped such modes). A sample in
 * which any requested pair was dropped is not used for any rank.
 * `classify` (optional) gets the sampled mode nearest each root.
 */
function cutoffSearch(mesh: TriMesh2d, wanted: number, fStartGHz: number, classify?: (s: ReturnType<typeof sampleAt>, mode: PortMode) => number) {
  const count = wanted + 6;
  type S = ReturnType<typeof sampleAt> & { partial: boolean; count: number };
  const cache: S[] = [];
  let solves = 0;
  let partial = 0;
  let failedSolves = 0;
  // A solve asks for as many modes as the rank it serves needs (cheaper Arnoldi for the low ranks).
  const at = (f: number, cnt = count): S => {
    const hit = cache.find((c) => c.f === f && c.count >= cnt);
    if (hit) return hit;
    const t0 = Date.now();
    let s: S;
    try {
      s = { ...sampleAt(mesh, f, cnt, 0), partial: false, count: cnt };
      s.partial = s.modes.length < cnt;
    } catch (e) {
      // The eigensolver can fail outright (its Hessenberg QR gives up); such a sample is unusable, like a partial one.
      log(`solve at ${f} GHz failed: ${(e as Error).message}`);
      failedSolves++;
      s = { f, k02: k0Of(f) ** 2, b2: [], modes: [], residual: 0, solved: undefined as never, partial: true, count: cnt };
    }
    if (process.env.FEM_DEBUG) log(`solve ${solves} at ${f.toFixed(6)} GHz: ${s.modes.length}/${cnt} modes, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (s.partial) partial++;
    solves++;
    cache.push(s);
    cache.sort((p, q) => p.f - q.f);
    return s;
  };
  /** Samples whose ranks up to i can be trusted: every requested pair converged, and rank i was requested. */
  const usable = (i = 0) => cache.filter((c) => !c.partial && c.count >= i + 2);
  const g = (s: Sample, i: number) => s.b2[i] ?? -Infinity;
  let fHi = fStartGHz;
  // Upper end: the wanted-th mode propagates (dropped tail pairs do not matter for this test).
  // At least `wanted` converged modes propagate there; ranks need not be trustworthy for this test.
  for (let n = 0; at(fHi).b2.filter((v) => v > 0).length < wanted; n++) {
    if (n > 20) throw new Error(`no frequency up to ${fHi} GHz where ${wanted} modes propagate`);
    fHi *= 1.5;
  }
  let fLo = fHi / 6;
  for (let n = 0; at(fLo).partial || g(at(fLo), 0) >= 0; n++) {
    if (n > 20) throw new Error(`no clean frequency below the first cutoff down to ${fLo} GHz`);
    fLo /= 2;
  }
  for (let n = 1; n < 6; n++) at(Math.sqrt(fLo ** 2 + ((fHi ** 2 - fLo ** 2) * n) / 6));
  const fAt = (x: number) => fOfK(Math.sqrt(x));
  const roots: { fGHz: number; share?: number; rounds: number; linear_vs_cubic: number }[] = [];
  let stoppedAt: number | null = null;
  for (let i = 0; i < wanted; i++) {
   try {
    let u = usable(i);
    const below = u.filter((s) => g(s, i) < 0).pop();
    if (!below) throw new Error(`cutoff ${i}: no clean sample below it`);
    let above = u.find((s) => s.f > below.f && g(s, i) >= 0);
    for (let k = 1; !above && k <= 6; k++) {
      // The grid's top samples dropped pairs; look a little higher for a clean one.
      at(fHi * 1.15 ** k, i + 6);
      u = usable(i);
      above = u.find((s) => s.f > below.f && g(s, i) >= 0);
    }
    if (!above) throw new NoCleanSample(`cutoff ${i}: no clean sample above it`);
    let x = below.k02 - (g(below, i) * (above.k02 - below.k02)) / (g(above, i) - g(below, i));
    let rounds = 0;
    let pts: { x: number; y: number; s: S }[] = [];
    for (;;) {
      pts = [];
      for (const d of [-1.2e-3, -4e-4, 4e-4, 1.2e-3]) {
        let s = at(fAt(x * (1 + d)), i + 6);
        for (let k = 1; s.partial && k < 4; k++) s = at(fAt(x * (1 + d * (1 + 0.37 * k))), i + 6);
        if (s.partial) throw new NoCleanSample(`cutoff ${i}: no clean sample near ${fAt(x)} GHz`);
        pts.push({ x: s.k02, y: g(s, i), s });
      }
      // Cubic (Lagrange) through the four points; Newton from the middle.
      const P = (t: number) => pts.reduce((acc, p, j) => acc + p.y * pts.reduce((w, q, k) => (k === j ? w : (w * (t - q.x)) / (p.x - q.x)), 1), 0);
      let r = x;
      for (let n = 0; n < 30; n++) {
        const hd = 1e-7 * r;
        const step = P(r) / ((P(r + hd) - P(r - hd)) / (2 * hd));
        r -= step;
        if (Math.abs(step) < 1e-14 * r) break;
      }
      const moved = Math.abs(r - x) / x;
      x = r;
      rounds++;
      if (moved < 1e-4 || rounds >= 5) break;
    }
    const [p1, p2] = [pts[1], pts[2]];
    const linear = p1.x - (p1.y * (p2.x - p1.x)) / (p2.y - p1.y);
    const near = pts.reduce((m, p) => (Math.abs(p.y) < Math.abs(m.y) ? p : m));
    roots.push({ fGHz: fAt(x), share: classify?.(near.s, near.s.modes[i]), rounds, linear_vs_cubic: Math.abs(linear - x) / x });
   } catch (e) {
    // The roots found so far are the complete set below this one; the caller decides whether that is enough.
    if (!(e instanceof NoCleanSample) || i === 0) throw e;
    log((e as Error).message, `: keeping the ${i} cutoffs below it`);
    stoppedAt = i;
    break;
   }
  }
  return { roots, stoppedAt, solves, partialSamples: partial, failedSolves, unknowns: usable()[0].solved.topology.unknowns, maxResidual: Math.max(...cache.map((c) => c.residual)) };
}

// ---------- cases ----------

function rectangleSection(cs: P, fill: P | undefined): LineSection {
  const a = (cs.a_mm as number | undefined) ?? (nums(cs.x_mm)[1] - nums(cs.x_mm)[0]);
  const b = (cs.b_mm as number | undefined) ?? (nums(cs.y_mm)[1] - nums(cs.y_mm)[0]);
  const x0 = cs.x_mm ? nums(cs.x_mm)[0] : 0;
  const y0 = cs.y_mm ? nums(cs.y_mm)[0] : 0;
  const dielectrics: Dielectric[] = [];
  const epsFill = (fill?.eps_r as number | undefined) ?? 1;
  if (epsFill !== 1 || fill?.tan_delta || (fill?.mu_r ?? 1) !== 1) {
    dielectrics.push({ x0: 0, y0: 0, x1: a, y1: b, epsR: epsFill, tanDelta: fill?.tan_delta as number | undefined, muR: fill?.mu_r as number | undefined });
  }
  for (const r of (cs.regions as P[] | undefined) ?? []) {
    dielectrics.push({ x0: nums(r.x_mm)[0] - x0, x1: nums(r.x_mm)[1] - x0, y0: nums(r.y_mm)[0] - y0, y1: nums(r.y_mm)[1] - y0, epsR: r.eps_r as number });
  }
  return { widthMm: a, heightMm: b, dielectrics, conductors: [] };
}

const sortedAsc = (v: number[]) => [...v].sort((p, q) => p - q);

/**
 * Homogeneous PEC rectangle: all cutoffs from kc^2 = k0^2 eps mu - beta^2. The
 * solver drops pairs it did not converge (usually at the far end of the list), so
 * two solves at different frequencies are made on the same mesh and only the
 * leading run of modes on which both agree (1e-8 relative) is kept; a dropped
 * pair in one of them ends the run there instead of shifting the spectrum.
 */
function homogeneousKc2(s: LineSection, meshF: number, solveF: number, level: Level, count: number, need: number) {
  const grid = meshSection(s, meshF, level.mesh);
  const epsMu = s.dielectrics.length ? s.dielectrics[0].epsR * (s.dielectrics[0].muR ?? 1) : 1;
  const kc2Of = (smp: Sample) => sortedAsc(smp.modes.map((m) => smp.k02 * epsMu - beta2(m)));
  const smp = sampleAt(grid.mesh, solveF, count, 1);
  const other = sampleAt(grid.mesh, solveF * 1.37, count, 1);
  const [a, b] = [kc2Of(smp), kc2Of(other)];
  let n = 0;
  while (n < Math.min(a.length, b.length) && Math.abs(a[n] - b[n]) <= 1e-8 * a[n]) n++;
  if (n < need) throw new Error(`only ${n} cutoffs agree between the two solves (need ${need})`);
  return { grid, smp, kc2: a.slice(0, n), kept: n, dropped: [count - smp.modes.length, count - other.modes.length], dofs: smp.solved.topology.unknowns };
}

async function m01(blind: BlindCase): Promise<ResultFile> {
  const p = blind.problem;
  const s = rectangleSection(obj(p.cross_section), obj(p.fill));
  const spec = blind.report.find((q) => q.name === 'cutoff_spectrum_GHz')!;
  const betaQ = blind.report.find((q) => q.name.startsWith('beta_TE10'))!;
  const f = betaQ.f_GHz!;
  const count = (spec.count_hint ?? 14) + 10;
  const levels: ResultLevel[] = [];
  const checks: P = {};
  for (const lv of levelsFor(s, f)) {
    const t0 = Date.now();
    const { kc2, smp, dofs, grid, kept, dropped } = homogeneousKc2(s, f, f, lv, count, spec.count_hint ?? 14);
    checks[`refine${lv.refine}`] = { kept, dropped };
    const fc = sortedAsc(kc2).map((k) => fOfK(Math.sqrt(k)));
    levels.push({ h_mm: lv.h, dofs, is_default: lv.refine === 0, values: { cutoff_spectrum_GHz: fc, [betaQ.name]: smp.modes[0].betaPerMm[0] } });
    log(blind.id, `refine ${lv.refine}: ${dofs} unknowns, ${((Date.now() - t0) / 1000).toFixed(1)} s, max residual ${smp.residual.toExponential(1)}`);
    if (lv.refine === 0) {
      // Cross-check 1: the exact relation from a second solve at another frequency.
      const other = sampleAt(grid.mesh, 1.7 * f, count);
      const kc2b = other.modes.map((m) => other.k02 - beta2(m));
      checks.kc2_two_frequency_max_rel_diff = Math.max(...sortedAsc(kc2).slice(0, spec.count_hint).map((k, i) => Math.abs(k - sortedAsc(kc2b)[i]) / k));
      // Cross-check 2: the first few cutoffs by root search on beta^2(f) = 0.
      const rs = cutoffSearch(grid.mesh, 5, f);
      checks.root_search_vs_exact_relation_max_rel_diff = Math.max(...rs.roots.map((r, i) => Math.abs(r.fGHz - fc[i]) / fc[i]));
      checks.root_search_solves = rs.solves;
      checks.root_search = rs.roots.map((r, i) => ({ ...r, exact_relation_GHz: fc[i] }));
    }
  }
  return { solver: SOLVER, solver_commit: commit, case_id: blind.id, element_order: 1, levels, checks, method: 'exact relation kc^2 = k0^2 - beta^2 from one solve at the beta frequency' } as ResultFile;
}

async function m09(blind: BlindCase): Promise<ResultFile> {
  const p = blind.problem;
  const s = rectangleSection(obj(p.cross_section), obj(p.fill));
  const te = blind.report.find((q) => q.name.startsWith('te_'))!;
  const un = blind.report.find((q) => q.name.startsWith('union_'))!;
  // Mesh and solve frequency: low enough that the box (not the wavelength) sets the default cell.
  const fSolve = 0.5 * C0 / (Math.min(s.widthMm, s.heightMm));
  const count = Math.max(te.count_hint ?? 16, un.count_hint ?? 20) * 2;
  const levels: ResultLevel[] = [];
  const checks: P = { solve_GHz: fSolve, ez_share_ambiguous: [] as number[] };
  for (const lv of levelsFor(s, fSolve)) {
    const t0 = Date.now();
    const { kc2, smp, dofs, grid, kept, dropped } = homogeneousKc2(s, fSolve, fSolve, lv, count, Math.max(te.count_hint ?? 16, un.count_hint ?? 20));
    checks[`refine${lv.refine}`] = { kept, dropped };
    const shares = smp.modes.map((m) => ezShare(grid.mesh, smp.solved.topology, m));
    const teList = kc2.filter((_, i) => shares[i] < 1e-6);
    for (const sh of shares) if (sh >= 1e-6 && sh < 1e-2) (checks.ez_share_ambiguous as number[]).push(sh);
    levels.push({ h_mm: lv.h, dofs, is_default: lv.refine === 0, values: { [te.name]: sortedAsc(teList), [un.name]: sortedAsc(kc2) } });
    log(blind.id, `refine ${lv.refine}: ${dofs} unknowns, ${((Date.now() - t0) / 1000).toFixed(1)} s, ${teList.length} TE of ${kc2.length}, max residual ${smp.residual.toExponential(1)}`);
  }
  return { solver: SOLVER, solver_commit: commit, case_id: blind.id, element_order: 1, levels, checks, method: 'exact relation kc^2 = k0^2 - beta^2; TE where E_z share < 1e-6' } as ResultFile;
}

async function m04(blind: BlindCase): Promise<ResultFile> {
  const p = blind.problem;
  const s = rectangleSection(obj(p.cross_section), obj(p.fill));
  const bq = blind.report.find((q) => q.name.startsWith('beta_spectrum'))!;
  const cq = blind.report.find((q) => q.name === 'cutoff_spectrum_GHz')!;
  const f = bq.f_GHz!;
  const levels: ResultLevel[] = [];
  const checks: P = {};
  for (const lv of levelsFor(s, f)) {
    const t0 = Date.now();
    const grid = meshSection(s, f, lv.mesh);
    const smp = sampleAt(grid.mesh, f, (bq.count_hint ?? 8) + 8);
    const betas = smp.modes.filter((m) => beta2(m) > 0).map((m) => m.betaPerMm[0]);
    if (smp.b2[smp.b2.length - 1] > 0) throw new Error('beta spectrum: every returned mode propagates; raise count');
    const cs = cutoffSearch(grid.mesh, (cq.count_hint ?? 9) + 3, f);
    levels.push({ h_mm: lv.h, dofs: smp.solved.topology.unknowns, is_default: lv.refine === 0, values: { [bq.name]: betas, [cq.name]: cs.roots.map((r) => r.fGHz) } });
    checks[`refine${lv.refine}`] = { solves: cs.solves, partial_samples: cs.partialSamples, failed_solves: cs.failedSolves, max_residual: Math.max(cs.maxResidual, smp.residual), evanescent_beta2_returned: smp.b2.filter((b) => b <= 0).length };
    log(blind.id, `refine ${lv.refine}: ${smp.solved.topology.unknowns} unknowns, ${cs.solves} solves, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  return { solver: SOLVER, solver_commit: commit, case_id: blind.id, element_order: 1, levels, checks, method: 'beta: one solve at f; cutoffs: root search on i-th largest beta^2(f) = 0 on a fixed mesh' } as ResultFile;
}

async function m12(blind: BlindCase): Promise<ResultFile> {
  const p = blind.problem;
  const cs = obj(p.cross_section);
  const q = blind.report.find((r) => r.name.startsWith('te_'))!;
  // eps_r 0.5 and 1 is below what line_section accepts (eps_r >= 1). Scale: eps' = 2 eps gives
  // curl curl E = lambda' eps' E with lambda = 2 lambda' (exact). Air (eps 1) becomes 2, 0.5 becomes 1.
  const scale = 1 / Math.min(1, ...(cs.regions as P[]).map((r) => r.eps_r as number));
  const base = rectangleSection({ ...cs, regions: [] }, undefined);
  const x0 = nums(cs.x_mm)[0], y0 = nums(cs.y_mm)[0];
  const s: LineSection = {
    ...base,
    dielectrics: [{ x0: 0, y0: 0, x1: base.widthMm, y1: base.heightMm, epsR: scale },
      ...(cs.regions as P[]).map((r) => ({ x0: nums(r.x_mm)[0] - x0, x1: nums(r.x_mm)[1] - x0, y0: nums(r.y_mm)[0] - y0, y1: nums(r.y_mm)[1] - y0, epsR: scale * (r.eps_r as number) }))],
  };
  const fMesh = 0.25 * C0 / Math.min(s.widthMm, s.heightMm); // the box sets the default cell
  const wantTe = (q.count_hint ?? 16) + 2;
  const levels: ResultLevel[] = [];
  const checks: P = { eps_scale: scale };
  for (const lv of levelsFor(s, fMesh)) {
    const t0 = Date.now();
    const grid = meshSection(s, fMesh, lv.mesh);
    // Union of cutoffs until enough TE-family roots are found.
    // About 2 in 3 cutoffs of this guide are TE-family (seen on the refine -1 run). With many modes per
    // solve the solver stops converging pairs at high frequency, so step the request down when no
    // frequency has enough converged propagating modes.
    let res: ReturnType<typeof cutoffSearch> | undefined;
    for (let wanted = Math.ceil(wantTe / 0.6); !res; wanted -= 4) {
      try {
        res = cutoffSearch(grid.mesh, wanted, fMesh, (smp, m) => ezShare(grid.mesh, smp.solved.topology, m));
      } catch (e) {
        if (wanted <= (q.count_hint ?? 16)) throw e;
        log(`${(e as Error).message}; retrying with ${wanted - 4} cutoffs`);
      }
    }
    const teRoots = res.roots.filter((r) => r.share! < 0.5);
    if (teRoots.length < (q.count_hint ?? 16) - 6) throw new Error(`only ${teRoots.length} TE-family cutoffs found`);
    const lambda = teRoots.map((r) => scale * k0Of(r.fGHz) ** 2);
    levels.push({ h_mm: lv.h, dofs: res.unknowns, is_default: lv.refine === 0, values: { [q.name]: sortedAsc(lambda) } });
    checks[`refine${lv.refine}`] = { stopped_at_root: res.stoppedAt, solves: res.solves, partial_samples: res.partialSamples, failed_solves: res.failedSolves, union_roots: res.roots.length, te_roots: teRoots.length, max_residual: res.maxResidual, shares: res.roots.map((r) => Number(r.share!.toExponential(2))) };
    log(blind.id, `refine ${lv.refine}: ${res.solves} solves, ${teRoots.length} TE of ${res.roots.length} roots, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  return { solver: SOLVER, solver_commit: commit, case_id: blind.id, element_order: 1, levels, checks, method: 'root search on beta^2(f) = 0, TE family by E_z share at the root, eps scaled by 2' } as ResultFile;
}

async function m07(blind: BlindCase): Promise<ResultFile> {
  const p = blind.problem;
  const s = rectangleSection(obj(p.cross_section), obj(p.fill));
  const f = p.frequency_GHz as number;
  // Wall conductivity from the blinded walls text ("... copper 5.8e7 S/m for alpha_c"); the solver's
  // conductor loss is a perturbation on the PEC-wall mode, so gamma is unchanged by it.
  const sigma = Number(/([0-9.]+e[+-]?[0-9]+)\s*S\/m/i.exec(String(p.walls))?.[1]);
  if (!(sigma > 0)) throw new Error('no wall conductivity in the case');
  const lossy: LineSection = { ...s, wallConductivitySPerM: sigma };
  const levels: ResultLevel[] = [];
  for (const lv of levelsFor(s, f)) {
    const sol = solveLineSection(lossy, { frequenciesGHz: [f], count: 3, mesh: lv.mesh });
    const m = [...sol.modes].sort((a, b) => b.betaPerMm[0] - a.betaPerMm[0])[0];
    const npPerM = (dbPerMm: number) => (dbPerMm * 1000 * Math.LN10) / 20;
    levels.push({ h_mm: lv.h, dofs: sol.unknowns, is_default: lv.refine === 0, values: {
      beta_TE10_rad_per_mm: m.betaPerMm[0], alpha_d_TE10_Np_per_m: -m.betaPerMm[1] * 1000, alpha_c_TE10_Np_per_m: npPerM(m.conductorLossDbPerMm!) } });
    log(blind.id, `refine ${lv.refine}: ${sol.unknowns} unknowns`);
  }
  return { solver: SOLVER, solver_commit: commit, case_id: blind.id, element_order: 1, levels, method: `alpha_c from the solver's wall-loss perturbation, sigma ${sigma} S/m` } as ResultFile;
}

const strip = (name: string, xc: number, w: number, y: number): Conductor => ({ name, x0: xc - w / 2, x1: xc + w / 2, y0: y, y1: y });
const re = (z: [number, number] | null) => (z ? z[0] : NaN);

async function m05(blind: BlindCase): Promise<ResultFile> {
  const cs = obj(blind.problem.cross_section);
  const b = cs.ground_spacing_b_mm as number;
  const t = cs.strip_thickness_mm as number;
  if (t !== 0) throw new Error('only zero-thickness strips are implemented');
  const eps = obj(blind.problem.fill).eps_r as number;
  const f = blind.problem.frequency_GHz as number;
  const widths = nums(cs.strip_widths_mm);
  const byW = new Map<number, LevelOut[]>();
  type LevelOut = { h: number; dofs: number; z: number; zvi: number; zpv: number; epsEff: number };
  for (const w of widths) {
    const half = 5 * b + w / 2; // side walls 5 b from the strip edges
    const s: LineSection = { widthMm: 2 * half, heightMm: b, dielectrics: [{ x0: 0, y0: 0, x1: 2 * half, y1: b, epsR: eps }], conductors: [strip('strip', half, w, b / 2)] };
    const out: LevelOut[] = [];
    for (const lv of levelsFor(s, f)) {
      const t0 = Date.now();
      const sol = solveLineSection(s, { frequenciesGHz: [f], count: 1, mesh: lv.mesh });
      const m = sol.modes[0];
      out.push({ h: lv.h, dofs: sol.unknowns, z: re(m.zPiOhm), zvi: re(m.zViOhm), zpv: re(m.zPvOhm), epsEff: m.epsEff });
      log(blind.id, `W ${w} refine ${lv.refine}: ${sol.unknowns} unknowns, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
    byW.set(w, out);
  }
  const fmtW = (w: number) => w.toFixed(2);
  const levels: ResultLevel[] = REFINES.map((r, k) => {
    const values: P = {};
    for (const w of widths) values[`Z0_ohm_W${fmtW(w)}`] = byW.get(w)![k].z;
    values.eps_eff = byW.get(widths[0])![k].epsEff;
    return { h_mm: byW.get(widths[0])![k].h, dofs: byW.get(widths[0])![k].dofs, is_default: r === 0, values };
  });
  const reported = new Set(blind.report.map((q) => q.name));
  for (const l of levels) for (const k of Object.keys(l.values)) if (!reported.has(k)) throw new Error(`quantity name ${k} not in the blinded case`);
  return { solver: SOLVER, solver_commit: commit, case_id: blind.id, element_order: 1, levels, checks: Object.fromEntries([...byW].map(([w, o]) => [`W${fmtW(w)}`, o])), method: 'Z_PI = 2P/|I|^2; h_mm is the W=' + widths[0] + ' section nominal max (each width meshed by its own default)' } as ResultFile;
}

/** Characteristic impedance matrix from two TEM modes' conductor V and I: Z_c = V I^-1. */
function zMatrix(modes: LineMode[]): { z0e: number; z0o: number; zc: number[][] } {
  type Cx = [number, number];
  const mul = (a: Cx, b: Cx): Cx => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
  const sub = (a: Cx, b: Cx): Cx => [a[0] - b[0], a[1] - b[1]];
  const div = (a: Cx, b: Cx): Cx => { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
  const V = [[modes[0].conductors[0].volts, modes[1].conductors[0].volts], [modes[0].conductors[1].volts, modes[1].conductors[1].volts]];
  const I = [[modes[0].conductors[0].amps, modes[1].conductors[0].amps], [modes[0].conductors[1].amps, modes[1].conductors[1].amps]];
  const det = sub(mul(I[0][0], I[1][1]), mul(I[0][1], I[1][0]));
  const inv = [[div(I[1][1], det), div([-I[0][1][0], -I[0][1][1]], det)], [div([-I[1][0][0], -I[1][0][1]], det), div(I[0][0], det)]];
  const Z = [0, 1].map((r) => [0, 1].map((c) => { const a = mul(V[r][0], inv[0][c]); const b2 = mul(V[r][1], inv[1][c]); return [a[0] + b2[0], a[1] + b2[1]] as Cx; }));
  const z11 = (Z[0][0][0] + Z[1][1][0]) / 2;
  const z12 = (Z[0][1][0] + Z[1][0][0]) / 2;
  return { z0e: z11 + z12, z0o: z11 - z12, zc: Z.map((r) => r.map((z) => z[0])) };
}

async function m06(blind: BlindCase): Promise<ResultFile> {
  const cs = obj(blind.problem.cross_section);
  const b = cs.ground_spacing_b_mm as number;
  const w = cs.strip_width_mm as number;
  const gap = cs.gap_mm as number;
  if ((cs.strip_thickness_mm as number) !== 0) throw new Error('only zero-thickness strips are implemented');
  const eps = obj(blind.problem.fill).eps_r as number;
  const f = blind.problem.frequency_GHz as number;
  const half = 5 * b + gap / 2 + w; // side walls 5 b from the outer strip edges
  const s: LineSection = {
    widthMm: 2 * half, heightMm: b, dielectrics: [{ x0: 0, y0: 0, x1: 2 * half, y1: b, epsR: eps }],
    conductors: [strip('left', half - gap / 2 - w / 2, w, b / 2), strip('right', half + gap / 2 + w / 2, w, b / 2)],
  };
  const levels: ResultLevel[] = [];
  const checks: P = {};
  for (const lv of levelsFor(s, f)) {
    const t0 = Date.now();
    const sol = solveLineSection(s, { frequenciesGHz: [f], count: 2, mesh: lv.mesh });
    const zm = zMatrix(sol.modes);
    levels.push({ h_mm: lv.h, dofs: sol.unknowns, is_default: lv.refine === 0, values: { Z0e_ohm: zm.z0e, Z0o_ohm: zm.z0o } });
    checks[`refine${lv.refine}`] = {
      zc_ohm: zm.zc,
      // The solver now splits a degenerate TEM pair into even and odd itself; its per-line Z_PI is kept here as a cross-check.
      solver_modes: sol.modes.map((m) => ({ beta: m.betaPerMm, parity: m.parity, zPi: m.zPiOhm, zPv: m.zPvOhm, v: m.conductors.map((c) => c.volts) })),
    };
    log(blind.id, `refine ${lv.refine}: ${sol.unknowns} unknowns, ${((Date.now() - t0) / 1000).toFixed(1)} s, Z0e ${zm.z0e.toFixed(4)}, Z0o ${zm.z0o.toFixed(4)}`);
  }
  return { solver: SOLVER, solver_commit: commit, case_id: blind.id, element_order: 1, levels, checks, method: 'Z_c = V I^-1 from the two degenerate TEM modes; Z0e = Z11 + Z12, Z0o = Z11 - Z12' } as ResultFile;
}

async function m08(blind: BlindCase): Promise<ResultFile> {
  const cs = obj(blind.problem.cross_section);
  const fill = obj(blind.problem.fill);
  if ((cs.strip_thickness_mm as number) !== 0) throw new Error('only zero-thickness strips are implemented');
  const [W, h, bw, bh] = [cs.strip_width_mm, cs.substrate_height_mm, cs.box_width_mm, cs.box_height_mm] as number[];
  if (fill.above !== 1) throw new Error('only air above the substrate is implemented');
  const s: LineSection = { widthMm: bw, heightMm: bh, dielectrics: [{ x0: 0, y0: 0, x1: bw, y1: h, epsR: fill.substrate_eps_r as number }], conductors: [strip('strip', bw / 2, W, h)] };
  const fStatic = 0.1; // the case asks for 0.1 GHz or below
  const dyn = blind.report.filter((q) => q.f_GHz !== undefined);
  const freqs = [fStatic, ...dyn.map((q) => q.f_GHz!)];
  const levels: ResultLevel[] = [];
  const checks: P = {};
  for (const lv of levelsFor(s, Math.max(...freqs))) {
    const t0 = Date.now();
    const sol = solveLineSection(s, { frequenciesGHz: freqs, count: 2, mesh: lv.mesh });
    // The quasi-TEM mode: the one carrying the strip current (box modes carry little).
    const pick = (fq: number) => sol.modes.filter((m) => m.frequencyGHz === fq).sort((a, c) => Math.hypot(...c.conductors[0].amps) - Math.hypot(...a.conductors[0].amps))[0];
    const st = pick(fStatic);
    if (!st) throw new Error(`no converged mode at ${fStatic} GHz on refine ${lv.refine}`);
    const values: P = { eps_eff_static: st.epsEff, Z0_ohm_static: re(st.zPiOhm) };
    for (const q of dyn) values[q.name] = pick(q.f_GHz!).epsEff;
    levels.push({ h_mm: lv.h, dofs: sol.unknowns, is_default: lv.refine === 0, values });
    checks[`refine${lv.refine}`] = {
      largest_beta_is_strip_mode: freqs.every((fq) => { const ms = sol.modes.filter((m) => m.frequencyGHz === fq); return ms.sort((a, c) => c.betaPerMm[0] - a.betaPerMm[0])[0] === pick(fq); }),
      z_static: { pi: st.zPiOhm, pv: st.zPvOhm, vi: st.zViOhm },
    };
    log(blind.id, `refine ${lv.refine}: ${sol.unknowns} unknowns, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  return { solver: SOLVER, solver_commit: commit, case_id: blind.id, element_order: 1, levels, checks, method: 'static values at 0.1 GHz; Z_PI; quasi-TEM mode = largest strip current' } as ResultFile;
}

const RUNNERS: Record<string, (b: BlindCase) => Promise<ResultFile>> = {
  'M01-wr90-empty': m01,
  'M04-slab-loaded-guide': m04,
  'M05-stripline-cohn': m05,
  'M06-coupled-stripline-cohn': m06,
  'M07-wr90-lossy-fill': m07,
  'M08-microstrip-boxed': m08,
  'M08b-microstrip-boxed-uncertainty': m08, // M08 with the reference's stated 1e-4 uncertainty: the same section and quantities
  'M09-square-pi': m09,
  'M12-checkerboard-dauge': m12,
};

export const modes2dAdapter: FemAdapter = {
  solver: SOLVER,
  caseIds: Object.keys(RUNNERS),
  async run(blind) {
    const r = RUNNERS[blind.id];
    setRefines(blind.id);
    if (!r) throw new Error(`${SOLVER}: ${blind.id} is not supported (${UNSUPPORTED[blind.id] ?? 'no runner'})`);
    return r(blind);
  },
};
