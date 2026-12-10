/**
 * Adapter for the driven 3D FEM solver (src/fem/driven.ts) on the rectangular
 * waveguide cases: a structured tet mesh of the guide with planes on every
 * region boundary, TE10 wave ports on the two end faces (the textbook mode
 * shape projected on the mesh: port_modes "analytic"), second-order elements,
 * three levels at ratio 2. The coarsest level is the solver's default sizing
 * (4 order-2 edges per wavelength at the top frequency).
 */
import { execSync } from 'node:child_process';
import { boxMesh, facesWhere } from '../../src/fem/box_mesh';
import { C0_MM_PER_S, DrivenSystem, ETA0_OHM } from '../../src/fem/driven';
import { reusingFactorize } from '../../src/fem/krylov';
import { isotropic } from '../../src/fem/nedelec_tet';
import { SupernodalLdl } from '../../src/fem/supernodal';
import { NodeUpdatePool } from '../../src/node/update_pool';
import type { ResultFile, ResultLevel } from '../../src/verify/fem_grade';
import type { BlindCase, FemAdapter } from './adapters';

interface Guide { shape: string; a_mm: number; b_mm: number; length_mm: number }
interface Region { x_mm: [number, number]; y_mm: [number, number]; z_mm: [number, number]; eps_r: number; tan_delta?: number }

/** Grid lines through every breakpoint, each interval cut into m * ceil(length / h) equal cells (so levels m = 1, 2, 4 nest exactly). */
function gridLines(breaks: number[], h: number, m: number): Float64Array {
  const sorted = [...new Set(breaks)].sort((p, q) => p - q);
  const out = [sorted[0]];
  for (let k = 0; k + 1 < sorted.length; k++) {
    const n = m * Math.max(1, Math.ceil((sorted[k + 1] - sorted[k]) / h - 1e-9));
    for (let m = 1; m <= n; m++) out.push(sorted[k] + ((sorted[k + 1] - sorted[k]) * m) / n);
  }
  return Float64Array.from(out);
}

function solveGuide(guide: Guide, regions: Region[], freqsGHz: number[], h: number, m: number, order: 1 | 2, pool: NodeUpdatePool): ResultLevel {
  const { a_mm: a, b_mm: b, length_mm: len } = guide;
  const xs = gridLines([0, a, ...regions.flatMap((r) => r.x_mm)], h, m);
  const ys = gridLines([0, b, ...regions.flatMap((r) => r.y_mm)], h, m);
  const zs = gridLines([0, len, ...regions.flatMap((r) => r.z_mm)], h, m);
  const mesh = boxMesh(xs, ys, zs);
  const tol = 1e-9 * Math.max(a, b, len);
  const walls = Int32Array.from([0, 1].flatMap((axis) => [0, axis === 0 ? a : b].flatMap((v) => [...facesWhere(mesh, (...p) => Math.abs(p[axis] - v) < tol)])));
  const tetCount = mesh.tets.length / 4;
  const centroid = (t: number, axis: number) => (mesh.nodes[3 * mesh.tets[4 * t] + axis] + mesh.nodes[3 * mesh.tets[4 * t + 1] + axis] + mesh.nodes[3 * mesh.tets[4 * t + 2] + axis] + mesh.nodes[3 * mesh.tets[4 * t + 3] + axis]) / 4;
  const regionOf = Int32Array.from({ length: tetCount }, (_, t) => regions.findIndex((r) => [r.x_mm, r.y_mm, r.z_mm].every(([lo, hi], axis) => centroid(t, axis) > lo && centroid(t, axis) < hi)));
  const eps = new Float64Array(6 * tetCount), nu = new Float64Array(6 * tetCount);
  for (let t = 0; t < tetCount; t++) {
    const r = regions[regionOf[t]];
    // e^{+j omega t}: eps = eps_r (1 - j tan_delta)
    eps.set(r ? isotropic(r.eps_r, -r.eps_r * (r.tan_delta ?? 0)) : isotropic(1), 6 * t);
    nu.set(isotropic(1), 6 * t);
  }
  const mode = (fHz: number) => {
    const k = (2 * Math.PI * fHz) / C0_MM_PER_S;
    const beta = Math.sqrt(k * k - (Math.PI / a) ** 2);
    return { beta, muR: 1, waveOhm: (k * ETA0_OHM) / beta };
  };
  const profile = (x: number): [number, number, number] => [0, Math.sin((Math.PI * x) / a), 0];
  const system = new DrivenSystem({
    mesh, order, pec: { faces: walls }, materials: () => ({ eps, nu }), surfaces: [], ports: [],
    wavePorts: [0, len].map((z, k) => ({ id: `p${k + 1}`, faces: facesWhere(mesh, (_x, _y, zz) => Math.abs(zz - z) < tol), mode, profile })),
  });
  const factorize = reusingFactorize((m, p) => new SupernodalLdl(m, p, { memoryLimitBytes: 12 * 1024 ** 3, parallel: pool }));
  const rows = freqsGHz.map((f) => {
    const s = system.solve(f * 1e9, undefined, factorize).s;
    return { f_GHz: f, S11: s[0][0]!, S21: s[1][0]!, S12: s[0][1]!, S22: s[1][1]! };
  });
  return { h_mm: h / m, dofs: system.unknowns, values: { s_parameters: rows } } as unknown as ResultLevel;
}

const commit = () => { try { return execSync('git rev-parse --short HEAD').toString().trim(); } catch { return undefined; } };

async function runCoax(blind: BlindCase, solver: string): Promise<ResultFile> {
  const problem = blind.problem as { guide: CoaxGuide; regions?: CoaxRegion[] };
  const regions = problem.regions ?? [];
  if (regions.some((r) => r.radial_mm[0] !== problem.guide.inner_radius_mm || r.radial_mm[1] !== problem.guide.outer_radius_mm)) throw new Error(`${blind.id}: only regions filling the whole cross-section`);
  const freqs = blind.report[0].sweep!.map((r) => r.f_GHz as number);
  const pool = await NodeUpdatePool.start();
  const levels = [1, 2, 4].map((m) => solveCoax(problem.guide, regions, freqs, m, pool));
  await pool.close();
  levels[0].is_default = true;
  return { solver, solver_commit: commit(), case_id: blind.id, element_order: 2, port_modes: 'analytic', levels };
}

/** order 2 at 4 edges per wavelength, or order 1 at 10: the project solver's default sizing for each (project_driven.ts defaultSizing). */
function guideAdapter(order: 1 | 2): FemAdapter {
  return {
    solver: order === 2 ? 'noburf-fem-driven3d' : 'noburf-fem-driven3d-order1',
    caseIds: ['D01-wr90-straight', 'D02-wr90-dielectric-slab', 'D02b-wr90-lossy-slab', ...(order === 2 ? ['D03-coax-bead'] : [])],
    async run(blind: BlindCase): Promise<ResultFile> {
      const problem = blind.problem as { guide: Guide; regions?: Region[] };
      if (problem.guide.shape === 'coax') return runCoax(blind, this.solver);
      if (problem.guide.shape !== 'rectangle') throw new Error(`${blind.id}: only rectangular guides`);
      const freqs = blind.report[0].sweep!.map((r) => r.f_GHz as number);
      const maxEps = Math.max(1, ...(problem.regions ?? []).map((r) => r.eps_r));
      const hDefault = C0_MM_PER_S / (Math.max(...freqs) * 1e9) / Math.sqrt(maxEps) / (order === 2 ? 4 : 10);
      const pool = await NodeUpdatePool.start();
      const levels = [1, 2, 4].map((m) => solveGuide(problem.guide, problem.regions ?? [], freqs, hDefault, m, order, pool));
      await pool.close();
      levels[0].is_default = true;
      return { solver: this.solver, solver_commit: commit(), case_id: blind.id, element_order: order, port_modes: 'analytic', levels };
    },
  };
}

interface CoaxGuide { shape: 'coax'; inner_radius_mm: number; outer_radius_mm: number; length_mm: number }
interface CoaxRegion { z_mm: [number, number]; radial_mm: [number, number]; eps_r: number }

/**
 * A coax line as a structured mesh in (r, theta, z): hex cells mapped to
 * Cartesian, split into six tets each, the theta = 2 pi plane merged onto
 * theta = 0. The conductors are polygons (`sides` facets), so the geometry
 * error falls as h^2 whatever the element order. TEM wave ports with
 * E = r_hat / r on both ends.
 */
export function solveCoax(guide: CoaxGuide, regions: CoaxRegion[], freqsGHz: number[], m: number, pool: NodeUpdatePool): ResultLevel {
  const { inner_radius_mm: ra, outer_radius_mm: rb, length_mm: len } = guide;
  const maxEps = Math.max(1, ...regions.map((r) => r.eps_r));
  // Default: 12 facets and one radial cell (second-order elements carry the 1/r field), a quarter wavelength along z.
  const sides = 12 * m;
  const rs = gridLines([ra, rb], rb - ra, m);
  const hz = C0_MM_PER_S / (Math.max(...freqsGHz) * 1e9) / Math.sqrt(maxEps) / 4;
  const zs = gridLines([0, len, ...regions.flatMap((r) => r.z_mm)], hz, m);
  const box = boxMesh(rs, Float64Array.from({ length: sides + 1 }, (_, j) => (2 * Math.PI * j) / sides), zs);
  const [nr, nt] = [rs.length, sides + 1];
  // Merge theta = 2 pi onto theta = 0 and map to Cartesian.
  const nodeCount = box.nodes.length / 3;
  const newId = new Int32Array(nodeCount);
  const kept: number[] = [];
  for (let n = 0; n < nodeCount; n++) {
    const j = Math.floor(n / nr) % nt;
    if (j === sides) continue;
    newId[n] = kept.length;
    kept.push(n);
  }
  for (let n = 0; n < nodeCount; n++) if (Math.floor(n / nr) % nt === sides) newId[n] = newId[n - sides * nr];
  const nodes = new Float64Array(3 * kept.length);
  kept.forEach((n, k) => {
    const [r, t, z] = [box.nodes[3 * n], box.nodes[3 * n + 1], box.nodes[3 * n + 2]];
    nodes.set([r * Math.cos(t), r * Math.sin(t), z], 3 * k);
  });
  const mesh = { nodes, tets: Int32Array.from(box.tets, (n) => newId[n]) };
  const tol = 1e-9 * Math.max(rb, len);
  const radius = (x: number, y: number) => Math.hypot(x, y);
  const pec = Int32Array.from([...facesWhere(mesh, (x, y) => Math.abs(radius(x, y) - ra) < tol), ...facesWhere(mesh, (x, y) => Math.abs(radius(x, y) - rb) < tol)]);
  const tetCount = mesh.tets.length / 4;
  const eps = new Float64Array(6 * tetCount), nu = new Float64Array(6 * tetCount);
  for (let t = 0; t < tetCount; t++) {
    let z = 0;
    for (let v = 0; v < 4; v++) z += nodes[3 * mesh.tets[4 * t + v] + 2] / 4;
    const region = regions.find((r) => z > r.z_mm[0] && z < r.z_mm[1]);
    eps.set(isotropic(region ? region.eps_r : 1), 6 * t);
    nu.set(isotropic(1), 6 * t);
  }
  const mode = (fHz: number) => ({ beta: (2 * Math.PI * fHz) / C0_MM_PER_S, muR: 1, waveOhm: ETA0_OHM });
  const profile = (x: number, y: number): [number, number, number] => { const r2 = x * x + y * y; return [x / r2, y / r2, 0]; };
  const system = new DrivenSystem({
    mesh, order: 2, pec: { faces: pec }, materials: () => ({ eps, nu }), surfaces: [], ports: [],
    wavePorts: [0, len].map((z, k) => ({ id: `p${k + 1}`, faces: facesWhere(mesh, (_x, _y, zz) => Math.abs(zz - z) < tol), mode, profile })),
  });
  const factorize = reusingFactorize((a, p) => new SupernodalLdl(a, p, { memoryLimitBytes: 12 * 1024 ** 3, parallel: pool }));
  const rows = freqsGHz.map((f) => {
    const s = system.solve(f * 1e9, undefined, factorize).s;
    return { f_GHz: f, S11: s[0][0]!, S21: s[1][0]!, S12: s[0][1]!, S22: s[1][1]! };
  });
  return { h_mm: (2 * Math.PI * rb) / sides, dofs: system.unknowns, values: { s_parameters: rows } };
}

export const drivenGuideAdapters = [guideAdapter(2), guideAdapter(1)];
