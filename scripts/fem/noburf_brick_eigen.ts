/**
 * Adapter "noburf-brick-eigen": the 3D brick-element eigenmode solver
 * (src/fem/brick3d.ts, eigenmode.ts, losses.ts) on the eigen3d cavity cases.
 *
 * Geometry. Every case is meshed by uniform lines over its bounding box.
 * A cell takes its material from its centre. An edge is PEC when its midpoint
 * is not strictly inside the cavity, so box walls and the faces of the L and
 * Fichera domains (which fall on mesh lines) are exact, while a cylinder or
 * sphere wall becomes a staircase of cell faces: first-order in h, and the
 * convergence of a staircase is not monotone in general.
 *
 * Spectrum. Shift-invert Arnoldi (eigsNearShift) with the solver's gradient
 * deflation, at two shifts per level: one below the lowest mode (the lowest
 * `want` modes) and one in the upper part of the range, as a cross-check.
 * Each solve is trusted strictly inside the circle around its shift that
 * passes through its farthest mode (the outermost cluster may be missing a
 * degenerate partner); the solves are merged cluster by cluster (relative
 * 1e-6 in frequency), keeping the larger multiplicity, so a true degeneracy
 * is not collapsed. Pairs with |lambda| < 1e-5 sigma are the discrete
 * gradients, as in solveEigenmodes, and are reported as zero_eigenvalues.
 */
import { execSync } from 'node:child_process';
import type { MeshLines } from '../../src/shared/mesh_lines';
import { assemble, brickOrdering, cellId, edgeMidpoint, layoutOf, uniformTensor, type Assembled, type BrickModel } from '../../src/fem/brick3d';
import type { CVec } from '../../src/fem/sparse';
import { C0_MM_PER_S, edgeField, gradientDeflation, type Eigenmode } from '../../src/fem/eigenmode';
import { fOfLambdaGHz, windowedModes, type Solved } from './eigen_windows';
import { conductorQ, dielectricQ } from '../../src/fem/losses';
import type { ResultFile, ResultLevel } from '../../src/verify/fem_grade';
import type { BlindCase, FemAdapter } from './adapters';

type Vec3 = [number, number, number];
interface Region { x_mm: [number, number]; y_mm: [number, number]; z_mm: [number, number]; eps_r: number; tan_delta?: number }
interface Cavity {
  shape: 'box' | 'cylinder' | 'sphere' | 'prism' | 'fichera';
  x_mm?: number; y_mm?: number; z_mm?: number | [number, number];
  regions?: Region[];
  radius_mm?: number; height_mm?: number; axis?: string;
  base_vertices_mm?: [number, number][];
  cube_mm?: [number, number][]; removed_octant_mm?: [number, number][];
}
interface Fill { eps_r?: number; tan_delta?: number }

/** A cavity as the adapter meshes it: bounding box, strict interior test, material by point. */
interface Domain {
  lo: Vec3; hi: Vec3;
  /** True strictly inside the cavity (a point on the wall is outside). */
  inside: (p: Vec3) => boolean;
  /** Complex relative permittivity eps' - j eps'' at a point. */
  eps: (p: Vec3) => [number, number];
  /** Curved wall represented by a staircase. */
  staircase: boolean;
  /** Largest eps' anywhere, for a first guess of the lowest mode. */
  epsMax: number;
}

const SOLVER = 'noburf-brick-eigen';
const MU0 = 4e-7 * Math.PI;
const SIGMA_COPPER = 5.8e7;

function commit(): string {
  try { return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}

const epsOf = (f: { eps_r?: number; tan_delta?: number }): [number, number] => {
  const e = f.eps_r ?? 1;
  return [e, -e * (f.tan_delta ?? 0)];
};

/** Distance from p to segment a-b in the plane. */
function segDist(px: number, py: number, a: [number, number], b: [number, number]): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}

function inPolygon(px: number, py: number, v: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = v.length - 1; i < v.length; j = i++) {
    const [xi, yi] = v[i];
    const [xj, yj] = v[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function domainOf(cavity: Cavity, fill: Fill): Domain {
  const epsMax = Math.max(fill.eps_r ?? 1, ...(cavity.regions ?? []).map((r) => r.eps_r));
  return { ...domainShape(cavity, fill), epsMax };
}

function domainShape(cavity: Cavity, fill: Fill): Omit<Domain, 'epsMax'> {
  const fillEps = epsOf(fill);
  const strictBox = (lo: Vec3, hi: Vec3, tol: number) => (p: Vec3) => p.every((c, a) => c > lo[a] + tol && c < hi[a] - tol);
  switch (cavity.shape) {
    case 'box': {
      const hi: Vec3 = [cavity.x_mm!, cavity.y_mm!, cavity.z_mm as number];
      const lo: Vec3 = [0, 0, 0];
      const regions = cavity.regions ?? [];
      return {
        lo, hi, staircase: false, inside: strictBox(lo, hi, 1e-9 * Math.max(...hi)),
        eps: (p) => {
          for (const r of regions) if (p[0] > r.x_mm[0] && p[0] < r.x_mm[1] && p[1] > r.y_mm[0] && p[1] < r.y_mm[1] && p[2] > r.z_mm[0] && p[2] < r.z_mm[1]) return epsOf(r);
          return fillEps;
        },
      };
    }
    case 'cylinder': {
      if ((cavity.axis ?? 'z') !== 'z') throw new Error(`cylinder axis ${cavity.axis} not supported`);
      const r = cavity.radius_mm!, h = cavity.height_mm!;
      const lo: Vec3 = [-r, -r, 0], hi: Vec3 = [r, r, h];
      const tol = 1e-9 * Math.max(r, h);
      return { lo, hi, staircase: true, eps: () => fillEps, inside: (p) => Math.hypot(p[0], p[1]) < r - tol && p[2] > tol && p[2] < h - tol };
    }
    case 'sphere': {
      const r = cavity.radius_mm!;
      return { lo: [-r, -r, -r], hi: [r, r, r], staircase: true, eps: () => fillEps, inside: (p) => Math.hypot(...p) < r * (1 - 1e-9) };
    }
    case 'prism': {
      const v = cavity.base_vertices_mm!;
      const [z0, z1] = cavity.z_mm as [number, number];
      const lo: Vec3 = [Math.min(...v.map((q) => q[0])), Math.min(...v.map((q) => q[1])), z0];
      const hi: Vec3 = [Math.max(...v.map((q) => q[0])), Math.max(...v.map((q) => q[1])), z1];
      const tol = 1e-9 * Math.max(...hi.map((c, a) => c - lo[a]));
      return {
        lo, hi, staircase: false, eps: () => fillEps,
        inside: (p) => p[2] > z0 + tol && p[2] < z1 - tol && inPolygon(p[0], p[1], v) && v.every((a, i) => segDist(p[0], p[1], a, v[(i + 1) % v.length]) > tol),
      };
    }
    case 'fichera': {
      const c = cavity.cube_mm!, o = cavity.removed_octant_mm!;
      const lo = c.map((q) => q[0]) as Vec3, hi = c.map((q) => q[1]) as Vec3;
      const tol = 1e-9 * Math.max(...hi.map((x, a) => x - lo[a]));
      const inCube = strictBox(lo, hi, tol);
      // A point in the closed removed octant (its faces included) is outside.
      const inOctant = (p: Vec3) => p.every((x, a) => x >= o[a][0] - tol && x <= o[a][1] + tol);
      return { lo, hi, staircase: false, eps: () => fillEps, inside: (p) => inCube(p) && !inOctant(p) };
    }
    default:
      throw new Error(`shape ${(cavity as Cavity).shape} not supported`);
  }
}

/** Uniform lines over the domain's box with the given cell counts per axis. */
function meshOf(d: Domain, cells: Vec3): MeshLines {
  const line = (a: number) => Float64Array.from({ length: cells[a] + 1 }, (_, i) => d.lo[a] + ((d.hi[a] - d.lo[a]) * i) / cells[a]);
  return { x: line(0), y: line(1), z: line(2) };
}

export function modelOf(d: Domain, cells: Vec3): BrickModel {
  const mesh = meshOf(d, cells);
  const l = layoutOf(mesh);
  const eps = uniformTensor(l.cells, 1);
  for (let k = 0; k < l.nz - 1; k++) for (let j = 0; j < l.ny - 1; j++) for (let i = 0; i < l.nx - 1; i++) {
    const [re, im] = d.eps([(mesh.x[i] + mesh.x[i + 1]) / 2, (mesh.y[j] + mesh.y[j + 1]) / 2, (mesh.z[k] + mesh.z[k + 1]) / 2]);
    const c = cellId(l, i, j, k);
    for (let a = 0; a < 3; a++) { eps.re[a][c] = re; eps.im[a][c] = im; }
  }
  const pec = new Uint8Array(l.edges);
  for (let e = 0; e < l.edges; e++) if (!d.inside(edgeMidpoint(mesh, l, e))) pec[e] = 1;
  return { mesh, eps, nu: uniformTensor(l.cells, 1), pec };
}

/**
 * The lowest modes of a model: about `want` of them, from shift-invert solves
 * that are merged by cluster (eigen_windows.ts). `fLowGHz` is a frequency at
 * or below the lowest mode, `fTopGHz` (optional) one near the top of the
 * wanted range. The time reported includes assembly and deflation setup.
 */
export function lowestModes(model: BrickModel, want: number, fLowGHz: number, fTopGHz?: number, assembledIn?: Assembled): Solved {
  const t0 = performance.now();
  const assembled = assembledIn ?? assemble(model);
  const problem = {
    k: assembled.k, m: assembled.m, x: assembled.x, y: assembled.y, z: assembled.z,
    deflate: gradientDeflation(model, assembled), ordering: brickOrdering(assembled),
    fieldOf: (x: CVec) => edgeField(assembled, x),
  };
  return { ...windowedModes(problem, want, fLowGHz, fTopGHz), seconds: (performance.now() - t0) / 1e3 };
}

/**
 * A frequency below the lowest mode: the lowest mode of the bounding box filled with the largest eps (a cavity
 * inside it resonates higher), times 0.8. Not lower: K - sigma M is nearly singular on the gradients as sigma -> 0.
 */
function lowGuessGHz(d: Domain): number {
  const L = d.hi.map((h, a) => h - d.lo[a]).sort((a, b) => b - a);
  return (0.8 * (C0_MM_PER_S / 2) * Math.hypot(1 / L[0], 1 / L[1])) / Math.sqrt(d.epsMax) / 1e9;
}

/** Cell counts per level: base counts times a constant ratio. */
interface Plan { base: Vec3; scales: number[] }
const PLANS: Record<string, Plan> = {
  box: { base: [12, 8, 16], scales: [1, 1.5, 2.25] },
  cube: { base: [12, 12, 12], scales: [1, 1.5, 2.25] },
  slab: { base: [12, 4, 16], scales: [1, 1.5, 2.25] },
  cylinder: { base: [12, 12, 12], scales: [1, 1.5, 2.25] },
  sphere: { base: [12, 12, 12], scales: [1, 1.5, 2.25] },
  prism: { base: [16, 16, 8], scales: [1, 1.5, 2.25] },
  fichera: { base: [6, 6, 6], scales: [1, 2, 4] },
};

function planOf(cavity: Cavity): Plan {
  if (cavity.shape === 'box') {
    if (cavity.regions?.length) return PLANS.slab;
    return cavity.x_mm === cavity.y_mm && cavity.y_mm === cavity.z_mm ? PLANS.cube : PLANS.box;
  }
  return PLANS[cavity.shape];
}

const cellsAt = (p: Plan, s: number): Vec3 => p.base.map((n) => {
  const c = n * s;
  if (Math.abs(c - Math.round(c)) > 1e-9) throw new Error(`plan gives a fractional cell count ${c}`);
  return Math.round(c);
}) as Vec3;

/** h of a level, as the coarsest base cell (ratio between levels is exact). */
const hOf = (d: Domain, cells: Vec3) => Math.max(...cells.map((n, a) => (d.hi[a] - d.lo[a]) / n));

function staircaseNote(d: Domain): string[] {
  return d.staircase ? ['Curved wall represented by a staircase of cell faces (an edge is PEC when its midpoint is outside the cavity): first-order in h, and not monotone in general; the observed order is not that of the element.'] : [];
}

async function runSpectrum(blind: BlindCase): Promise<ResultFile> {
  const problem = blind.problem as { cavity: Cavity; fill: Fill };
  const d = domainOf(problem.cavity, problem.fill);
  const q = blind.report.find((r) => r.kind === 'spectrum')!;
  const squared = (q.units ?? '').includes('mm^-2');
  const want = (q.count_hint ?? 20) + 6;
  const plan = planOf(problem.cavity);
  const levels: ResultLevel[] = [];
  const notes: string[] = [...staircaseNote(d)];
  let prev: number[] | null = null;
  for (const [li, s] of plan.scales.entries()) {
    const cells = cellsAt(plan, s);
    const model = modelOf(d, cells);
    // On the coarsest level, a probe from a guess far below the spectrum places the shifts (it converges slowly there).
    if (!prev) prev = lowestModes(model, want, lowGuessGHz(d)).modes.map((m) => m.fGHz);
    // Shifts: below the lowest mode, and (from the coarser level) near 70% of the wanted range.
    const fLow = prev ? 0.9 * prev[0] : lowGuessGHz(d);
    const fTop = prev ? prev[Math.min(prev.length - 1, Math.floor(0.7 * want))] : undefined;
    const r = lowestModes(model, want, fLow, fTop);
    const f = r.modes.map((m) => m.fGHz);
    prev = f;
    const spectrum = squared ? r.modes.map((m) => m.lambda[0]) : f;
    const zeros = r.zeros.map((z) => (squared ? z[0] : fOfLambdaGHz(z[0])));
    levels.push({ h_mm: hOf(d, cells), dofs: r.unknowns, is_default: li === 0, values: { [q.name]: spectrum }, zero_eigenvalues: zeros });
    notes.push(`level ${li}: cells ${cells.join('x')}, ${r.unknowns} unknowns, ${r.modes.length} modes, ${r.zeros.length} gradient pairs, ${r.seconds.toFixed(1)} s; ${r.solves.join('; ')}`);
    console.error(`[${SOLVER}] ${blind.id} ${notes[notes.length - 1]}`);
  }
  return { solver: SOLVER, solver_commit: commit(), case_id: blind.id, element_order: 1, levels, notes } as ResultFile;
}

/** Energy share in the edges along `axis`: picks TE101 (Ey) and TM010 (Ez) out of nearby modes. */
function axisShare(model: BrickModel, mode: Eigenmode, axis: number): number {
  const l = layoutOf(model.mesh);
  const range = [[0, l.ex], [l.ex, l.ex + l.ey], [l.ex + l.ey, l.edges]];
  let on = 0, all = 0;
  for (let e = 0; e < l.edges; e++) {
    const w = mode.field.re[e] ** 2 + mode.field.im[e] ** 2;
    all += w;
    if (e >= range[axis][0] && e < range[axis][1]) on += w;
  }
  return on / all;
}

const rsOhm = (fGHz: number, sigma: number) => Math.sqrt((Math.PI * fGHz * 1e9 * MU0) / sigma);

function sigmaOf(walls: string): number {
  const m = /sigma\s*([0-9.]+e?[+-]?[0-9]*)/i.exec(walls);
  return m ? Number(m[1]) : SIGMA_COPPER;
}

/** The lowest mode with its field along `axis` (most of it), from the lowest few. */
function fundamental(model: BrickModel, d: Domain, axis: number, fLow?: number): { mode: Eigenmode; unknowns: number; seconds: number } {
  const r = lowestModes(model, 6, fLow ?? lowGuessGHz(d));
  const pick = r.modes.find((m) => axisShare(model, m, axis) > 0.9);
  if (!pick) throw new Error(`no mode with its field along axis ${axis} among the lowest ${r.modes.length}`);
  return { mode: pick, unknowns: r.unknowns, seconds: r.seconds };
}

async function runQ(blind: BlindCase): Promise<ResultFile> {
  const subs = (blind.problem as { cases: { name: string; cavity: Cavity; walls: string; fill: Fill }[] }).cases;
  const byName = (n: string) => subs.find((c) => c.name === n)!;
  const notes: string[] = [];
  const nLevels = 3;
  const levels: ResultLevel[] = Array.from({ length: nLevels }, (_, i) => ({ is_default: i === 0, values: {} }));
  // Rectangular TE101 (Ey only) with copper walls: frequency and Qc.
  const rect = byName('rect_TE101_Qc');
  const cyl = byName('cyl_TM010_Qc');
  const filled = byName('rect_TE101_Qd');
  for (const [name, sub, axis] of [['rect', rect, 1], ['cyl', cyl, 2], ['filled', filled, 1]] as const) {
    const d = domainOf(sub.cavity, sub.fill);
    const plan = planOf(sub.cavity);
    if (d.staircase) notes.push(`${sub.name}: ${staircaseNote(d)[0]} The wall loss is integrated over the staircase faces, whose tangential H differs from the smooth wall's, so this Qc does not converge to the smooth-wall value.`);
    let fPrev: number | undefined;
    for (const [li, s] of plan.scales.entries()) {
      const cells = cellsAt(plan, s);
      const model = modelOf(d, cells);
      const { mode, unknowns, seconds } = fundamental(model, d, axis, fPrev ? 0.9 * fPrev : undefined);
      fPrev = mode.fGHz;
      const lv = levels[li];
      lv.h_mm = hOf(d, cells);
      lv.dofs = Math.max(lv.dofs ?? 0, unknowns);
      if (name === 'rect') {
        const rs = rsOhm(mode.fGHz, sigmaOf(sub.walls));
        const all = { x_min: rs, x_max: rs, y_min: rs, y_max: rs, z_min: rs, z_max: rs };
        lv.values.f_TE101_GHz = mode.fGHz;
        lv.values.Qc_rect_TE101 = conductorQ(model, mode, { walls: all, interiorRsOhm: rs });
      } else if (name === 'cyl') {
        const rs = rsOhm(mode.fGHz, sigmaOf(sub.walls));
        const all = { x_min: rs, x_max: rs, y_min: rs, y_max: rs, z_min: rs, z_max: rs };
        lv.values.Qc_cyl_TM010 = conductorQ(model, mode, { walls: all, interiorRsOhm: rs });
      } else {
        const qd = dielectricQ(model, mode);
        lv.values.Qd_filled = qd;
        notes.push(`${sub.name} level ${li}: Qd from energy ratio ${qd.toPrecision(8)}, from complex frequency ${mode.q.toPrecision(8)}`);
      }
      notes.push(`${sub.name} level ${li}: cells ${cells.join('x')}, ${unknowns} unknowns, f ${mode.fGHz.toPrecision(8)} GHz, axis share ${axisShare(model, mode, axis).toFixed(4)}, ${seconds.toFixed(1)} s`);
      console.error(`[${SOLVER}] ${blind.id} ${notes[notes.length - 1]}`);
    }
  }
  notes.push('f_TE101_GHz is reported for the empty rectangular cavity (rect_TE101_Qc). Levels pair the three sub-cases by refinement index; each sub-case has its own h, and every one refines by the same constant ratio, so h_mm is that of the rectangular box.');
  return { solver: SOLVER, solver_commit: commit(), case_id: blind.id, element_order: 1, levels, notes } as ResultFile;
}

export const brickEigenAdapter: FemAdapter = {
  solver: SOLVER,
  caseIds: ['E01-rect-cavity', 'E02-cube', 'E03-cylinder-cavity', 'E04-sphere-cavity', 'E05-slab-loaded-cavity', 'E06-cavity-q', 'E07-thick-l-dauge', 'E08-fichera-dauge'],
  run: (blind) => (blind.problem.cases ? runQ(blind) : runSpectrum(blind)),
};
