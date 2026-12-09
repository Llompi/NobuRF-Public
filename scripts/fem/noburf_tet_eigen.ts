/**
 * Adapters "noburf-tet-eigen" (order 1) and "noburf-tet-eigen-p2" (order 2):
 * the tetrahedral eigenmode solver (src/fem/tet_eigen.ts) on cavities meshed
 * with every wall node on the true wall (src/fem/cavity_mesh.ts): box,
 * circular cylinder (axis z) and sphere.
 *
 * Geometry. The tetrahedra are straight-sided, so a curved wall is still a
 * polyhedron inscribed in it: an O(h^2) geometry error at either order. At
 * order 1 that matches the element's own h^2; at order 2 it caps the
 * observed order near 2 instead of 4.
 *
 * Spectrum: a ladder of shift-invert windows of 24 pairs (eigen_windows.ts).
 * Q: as the brick adapter (the lowest modes from one window; TE101 and TM010
 * picked by the share of |E|^2 along y and z), with the wall current from the
 * wall functions' residual (tet_eigen.ts).
 */
import { execSync } from 'node:child_process';
import { boxMesh, cylinderMesh, sphereMesh, type CavityMesh, type Vec3 } from '../../src/fem/cavity_mesh';
import type { ElementOrder } from '../../src/fem/basis';
import { C0_MM_PER_S, type Eigenmode } from '../../src/fem/eigenmode';
import { isotropic } from '../../src/fem/nedelec_tet';
import { tetShapeQuality } from '../../src/fem/tet_mesh';
import { assembleTetEigen, axisShare, conductorQTet, dielectricQTet, type TetEigenSystem } from '../../src/fem/tet_eigen';
import type { ResultFile, ResultLevel } from '../../src/verify/fem_grade';
import type { BlindCase, FemAdapter } from './adapters';
import { fOfLambdaGHz, ladderModes, windowedModes, type ShiftInvertProblem, type Solved } from './eigen_windows';

interface Cavity { shape: string; x_mm?: number; y_mm?: number; z_mm?: number; regions?: unknown[]; radius_mm?: number; height_mm?: number; axis?: string }
interface Fill { eps_r?: number; tan_delta?: number }

const MU0 = 4e-7 * Math.PI;
const SIGMA_COPPER = 5.8e7;
/** Memory each supernodal factor may take; two factors (shifted matrix, gradient Laplacian) live at once. */
const FACTOR_MEMORY_BYTES = 5 * 1024 ** 3;

function commit(): string {
  try { return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}

/**
 * Mesh resolution per level: a base count times a constant ratio (1.5), per
 * element order. Box: cells per axis; cylinder: rings across the radius
 * (z layers keep the same size); sphere: cells per side of the mapped cube.
 */
const SCALES = [1, 1.5, 2.25];
const BASE: Record<ElementOrder, { box: Vec3; cylinderRings: number; sphereCells: number }> = {
  1: { box: [12, 8, 16], cylinderRings: 8, sphereCells: 12 },
  2: { box: [8, 4, 8], cylinderRings: 4, sphereCells: 8 },
};

const whole = (c: number) => {
  if (Math.abs(c - Math.round(c)) > 1e-9) throw new Error(`plan gives a fractional count ${c}`);
  return Math.round(c);
};

function meshOf(cavity: Cavity, order: ElementOrder, scale: number): CavityMesh {
  if (cavity.regions?.length) throw new Error('noburf-tet-eigen: dielectric regions are not supported, only a uniform fill');
  const base = BASE[order];
  switch (cavity.shape) {
    case 'box':
      return boxMesh([cavity.x_mm!, cavity.y_mm!, cavity.z_mm!], base.box.map((n) => whole(n * scale)) as Vec3);
    case 'cylinder': {
      if ((cavity.axis ?? 'z') !== 'z') throw new Error(`cylinder axis ${cavity.axis} not supported`);
      const rings = whole(base.cylinderRings * scale);
      // z layers of about the ring spacing.
      const layers = Math.max(1, Math.round((rings * cavity.height_mm!) / cavity.radius_mm!));
      return cylinderMesh(cavity.radius_mm!, cavity.height_mm!, rings, layers);
    }
    case 'sphere':
      return sphereMesh(cavity.radius_mm!, whole(base.sphereCells * scale));
    default:
      throw new Error(`noburf-tet-eigen: shape ${cavity.shape} not supported (box, cylinder, sphere)`);
  }
}

/** Bounding box size (mm), for the first shift guess. */
function extent(cavity: Cavity): Vec3 {
  if (cavity.shape === 'box') return [cavity.x_mm!, cavity.y_mm!, cavity.z_mm!];
  if (cavity.shape === 'cylinder') return [2 * cavity.radius_mm!, 2 * cavity.radius_mm!, cavity.height_mm!];
  return [2 * cavity.radius_mm!, 2 * cavity.radius_mm!, 2 * cavity.radius_mm!];
}

/** Below the lowest mode: 0.8 x the lowest mode of the bounding box with the fill (a cavity inside it resonates higher). */
function lowGuessGHz(cavity: Cavity, fill: Fill): number {
  const L = extent(cavity).sort((a, b) => b - a);
  return (0.8 * (C0_MM_PER_S / 2) * Math.hypot(1 / L[0], 1 / L[1])) / Math.sqrt(fill.eps_r ?? 1) / 1e9;
}

interface Level { mesh: CavityMesh; sys: TetEigenSystem; quality: string; setupSeconds: number }

function levelOf(cavity: Cavity, fill: Fill, order: ElementOrder, scale: number): Level {
  const t0 = performance.now();
  const mesh = meshOf(cavity, order, scale);
  const e = fill.eps_r ?? 1;
  const eps = isotropic(e, -e * (fill.tan_delta ?? 0));
  const sys = assembleTetEigen({ nodes: mesh.nodes, tets: mesh.tets, order, epsOf: () => eps, memoryLimitBytes: FACTOR_MEMORY_BYTES });
  const q = tetShapeQuality(mesh.nodes, mesh.tets);
  const c = sys.counts;
  const quality = `${c.tets} tets, ${c.nodes} nodes, ${c.wallFaces} wall faces, dihedral ${q.minDihedralDeg.toFixed(1)}-${q.maxDihedralDeg.toFixed(1)} deg, aspect <= ${q.maxAspect.toFixed(2)}`;
  return { mesh, sys, quality, setupSeconds: (performance.now() - t0) / 1e3 };
}

/** Pairs per window of the spectrum ladder (eigen_windows.ts). */
const LADDER_WINDOW = 24;

const problemOf = (s: TetEigenSystem): ShiftInvertProblem => ({ k: s.k, m: s.m, x: s.x, y: s.y, z: s.z, deflate: s.deflate, ordering: s.ordering, factorize: s.factorize, fieldOf: (x) => x });

/** At least `want` of the lowest modes, by a ladder of shift-invert windows; time includes mesh and assembly. */
function lowestModes(level: Level, want: number, fLowGHz: number): Solved {
  const r = ladderModes(problemOf(level.sys), want, fLowGHz, LADDER_WINDOW);
  return { ...r, seconds: r.seconds + level.setupSeconds };
}

const memoryNote = () => `peak RSS ${(process.memoryUsage().rss / 1024 ** 3).toFixed(2)} GiB`;

async function runSpectrum(blind: BlindCase, order: ElementOrder, solver: string): Promise<ResultFile> {
  const { cavity, fill } = blind.problem as { cavity: Cavity; fill: Fill };
  const q = blind.report.find((r) => r.kind === 'spectrum')!;
  const squared = (q.units ?? '').includes('mm^-2');
  const want = (q.count_hint ?? 20) + 6;
  const levels: ResultLevel[] = [];
  const notes: string[] = [`order ${order} tetrahedra, wall nodes on the true wall (straight-sided facets).`];
  let prev: number[] | null = null;
  for (const [li, scale] of SCALES.entries()) {
    const level = levelOf(cavity, fill, order, scale);
    // Below the lowest mode: the bounding-box guess on the coarsest level, then 0.9 x the coarser level's lowest mode.
    const r = lowestModes(level, want, prev ? 0.9 * prev[0] : lowGuessGHz(cavity, fill));
    const f = r.modes.map((m) => m.fGHz);
    prev = f;
    const spectrum = squared ? r.modes.map((m) => m.lambda[0]) : f;
    const zeros = r.zeros.map((z) => (squared ? z[0] : fOfLambdaGHz(z[0])));
    levels.push({ h_mm: level.mesh.hMm, dofs: r.unknowns, is_default: li === 0, values: { [q.name]: spectrum }, zero_eigenvalues: zeros });
    notes.push(`level ${li}: h ${level.mesh.hMm.toPrecision(4)} mm, ${level.quality}, ${r.unknowns} unknowns, ${r.modes.length} modes, ${r.zeros.length} gradient pairs, ${r.seconds.toFixed(1)} s, ${memoryNote()}; ${r.solves.join('; ')}`);
    console.error(`[${solver}] ${blind.id} ${notes[notes.length - 1]}`);
  }
  return { solver, solver_commit: commit(), case_id: blind.id, element_order: order, levels, notes } as ResultFile;
}

const rsOhm = (fGHz: number, sigma: number) => Math.sqrt((Math.PI * fGHz * 1e9 * MU0) / sigma);

function sigmaOf(walls: string): number {
  const m = /sigma\s*([0-9.]+e?[+-]?[0-9]*)/i.exec(walls);
  return m ? Number(m[1]) : SIGMA_COPPER;
}

/** The lowest mode with most of |E|^2 along `axis`, from the lowest few. */
function fundamental(level: Level, axis: number, fLowGHz: number): { mode: Eigenmode; share: number; solved: Solved } {
  const t0 = performance.now();
  const solved = windowedModes(problemOf(level.sys), 6, fLowGHz);
  solved.seconds = (performance.now() - t0) / 1e3 + level.setupSeconds;
  for (const mode of solved.modes) {
    const share = axisShare(level.sys, mode.field, axis);
    if (share > 0.9) return { mode, share, solved };
  }
  throw new Error(`no mode with its field along axis ${axis} among the lowest ${solved.modes.length}`);
}

async function runQ(blind: BlindCase, order: ElementOrder, solver: string): Promise<ResultFile> {
  const subs = (blind.problem as { cases: { name: string; cavity: Cavity; walls: string; fill: Fill }[] }).cases;
  const byName = (n: string) => subs.find((c) => c.name === n)!;
  const notes: string[] = [`order ${order} tetrahedra, wall nodes on the true wall; Qc integrates |n x curl E|^2 with the true wall's normal and area element.`];
  const levels: ResultLevel[] = SCALES.map((_, i) => ({ is_default: i === 0, values: {} }));
  for (const [name, sub, axis] of [['rect', byName('rect_TE101_Qc'), 1], ['cyl', byName('cyl_TM010_Qc'), 2], ['filled', byName('rect_TE101_Qd'), 1]] as const) {
    let fPrev: number | undefined;
    for (const [li, scale] of SCALES.entries()) {
      const level = levelOf(sub.cavity, sub.fill, order, scale);
      const { mode, share, solved } = fundamental(level, axis, fPrev ? 0.9 * fPrev : lowGuessGHz(sub.cavity, sub.fill));
      fPrev = mode.fGHz;
      const lv = levels[li];
      // h of the rectangular box (every sub-case refines by the same ratio).
      if (name === 'rect') lv.h_mm = level.mesh.hMm;
      lv.dofs = Math.max(lv.dofs ?? 0, solved.unknowns);
      if (name === 'rect' || name === 'cyl') {
        const qc = conductorQTet(level.sys, mode.field, mode.lambda[0], rsOhm(mode.fGHz, sigmaOf(sub.walls)));
        if (name === 'rect') { lv.values.f_TE101_GHz = mode.fGHz; lv.values.Qc_rect_TE101 = qc; } else lv.values.Qc_cyl_TM010 = qc;
      } else {
        const qd = dielectricQTet(level.sys, mode.field);
        lv.values.Qd_filled = qd;
        notes.push(`${sub.name} level ${li}: Qd from energy ratio ${qd.toPrecision(8)}, from complex frequency ${mode.q.toPrecision(8)}`);
      }
      notes.push(`${sub.name} level ${li}: h ${level.mesh.hMm.toPrecision(4)} mm, ${level.quality}, ${solved.unknowns} unknowns, f ${mode.fGHz.toPrecision(8)} GHz, axis share ${share.toFixed(4)}, ${solved.seconds.toFixed(1)} s, ${memoryNote()}`);
      console.error(`[${solver}] ${blind.id} ${notes[notes.length - 1]}`);
    }
  }
  notes.push('f_TE101_GHz is reported for the empty rectangular cavity (rect_TE101_Qc). Levels pair the three sub-cases by refinement index; every sub-case refines by the same constant ratio, so h_mm is that of the rectangular box.');
  return { solver, solver_commit: commit(), case_id: blind.id, element_order: order, levels, notes } as ResultFile;
}

const tetEigenAdapter = (order: ElementOrder, solver: string): FemAdapter => ({
  solver,
  caseIds: ['E01-rect-cavity', 'E03-cylinder-cavity', 'E04-sphere-cavity', 'E06-cavity-q'],
  run: (blind) => (blind.problem.cases ? runQ(blind, order, solver) : runSpectrum(blind, order, solver)),
});

export const tetEigenAdapters: FemAdapter[] = [tetEigenAdapter(1, 'noburf-tet-eigen'), tetEigenAdapter(2, 'noburf-tet-eigen-p2')];
