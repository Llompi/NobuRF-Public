/**
 * A NobuRF project as an eigenmode model (brick3d.ts): the same mesh lines,
 * stackup and copper the FDTD run uses (rasterise.ts), with materials on
 * cells instead of Yee edges.
 *
 *   - Dielectric: each cell takes its slab's eps_r (1 - j tan delta) where
 *     its centre is on the board, air elsewhere (Rasterised.cells).
 *   - Copper, vias and PEC boundaries: every edge the FDTD model holds at
 *     zero (eCurl = 0) is PEC here too. Conformal copper is meshed as a
 *     staircase (the project is rasterised without it), since the brick
 *     elements have no partial-edge rule yet.
 *   - Ports: an eigenmode has no source. Port edges are left open (the
 *     dielectric around them), so the modes are those of the unloaded
 *     structure, as a cavity measured with weak coupling.
 *   - Boundaries: a "pml" face gets the stretched-coordinate PML of pml.ts
 *     over the same cells as the FDTD CPML; every outer face is PEC behind it.
 *   - Copper loss: the surface resistance the FDTD sheets carry, scaled as
 *     sqrt(f) from the loss reference to each mode (smooth copper), for
 *     conductorQ (losses.ts).
 */
import type { Project } from '../project/schema';
import { rasterise } from '../project/rasterise';
import type { Rasterised } from '../project/rasterise';
import { resolveProject } from '../project/resolve';
import { layerMedium } from './media';
import { BOX_FACES, cellId, edgeId, layoutOf, nodeId, pecWalls, uniformTensor, type BoxFace, type BrickModel } from './brick3d';
import { applyPml } from './brick_pml';
import { combinedQ, conductorQ, dielectricQ, verticalCopperEdges, modeEnergy, radiationQ, type ConductorSurfaces } from './losses';
import { solveEigenmodes, type EigenmodeResult } from './eigenmode';

export interface ProjectEigenModel {
  model: BrickModel;
  /** Copper surfaces for conductorQ at a mode frequency (GHz). */
  surfacesAt: (fGHz: number) => ConductorSurfaces;
  warnings: string[];
  /** The FDTD model the elements were read from (same mesh lines). */
  fdtd: Rasterised['model'];
}

export interface ProjectEigenOptions {
  /** Lowest frequency (GHz) a PML must absorb well (default analysis.f_min_ghz). */
  lowestGHz?: number;
  /**
   * The eigenmode mesh. Edge elements with a consistent mass need far fewer
   * cells than FDTD for the same error, and a direct solve grows as about
   * the square of the unknowns, so the mesh is the project's graded mesh
   * with its own sizes (eigenMesh). Absent: the project's mesh as is.
   */
  mesh?: EigenMesh;
}

/** Graded-mesh sizes for an eigenmode run (rasterise.ts semantics). */
export interface EigenMesh {
  /** Largest cell anywhere, mm. */
  maxCellMm: number;
  /** Largest cell over the board (inside its outline's x and y extent, and in its dielectric layers), mm. */
  boardMaxCellMm: number;
  /** Cell at copper edges and layers, mm. */
  edgeCellMm: number;
  /** Cells across each dielectric layer, at least. */
  dielectricCells: number;
  /** Largest ratio between neighbouring cells. */
  maxGrowth: number;
  /**
   * How many times finer than the default this mesh is. Air margins and PML
   * layers are counted in cells of the default mesh times this, so every
   * refinement of one project solves the same box (a mesh check that also
   * moved the walls would mix the two errors).
   */
  refine: number;
}

/** Cells per wavelength of the default eigenmode mesh, in each medium at f_max. */
export const EIGEN_CELLS_PER_WAVELENGTH = 15;

/**
 * Default eigenmode mesh sizes: EIGEN_CELLS_PER_WAVELENGTH cells per
 * wavelength at f_max in each medium (the free-space wavelength in the air,
 * the board material's over the board), copper edges at a quarter of the air
 * cell but never below the project's edge cell, two cells across each
 * dielectric, and growth 1.5. On a smooth field, 15 cells per wavelength
 * puts the lowest-order brick's dispersion error at 0.73 % for a wave along
 * a mesh axis and 0.37 % along a face diagonal (tests/fem_from_project.test.ts
 * measures both); staircased copper edges add their own error, which
 * --mesh-check bounds. A direct solve grows as about the square of the
 * unknowns, so the eigen mesh is much coarser than the FDTD one; --refine
 * (and --mesh-check) show what that costs. `refine` divides every size
 * (2 halves the cells).
 */
export function defaultEigenMesh(project: Project, refine = 1): EigenMesh {
  const fMaxHz = project.analysis.f_max_ghz * 1e9;
  const wavelengthMm = 299_792_458e3 / fMaxHz;
  const r = resolveProject(project);
  const projectEdge = r.graded ? r.graded.edgeCellMm : r.cellMm;
  let maxIndex = 1;
  for (const layer of r.stackup) {
    if (layer.type !== 'dielectric') continue;
    const { eps, mu } = layerMedium(layer, fMaxHz, project.analysis.loss_reference_ghz * 1e9);
    maxIndex = Math.max(maxIndex, Math.sqrt(Math.hypot(eps[0], eps[1]) * Math.hypot(mu[0], mu[1])));
  }
  const maxCellMm = wavelengthMm / EIGEN_CELLS_PER_WAVELENGTH;
  return {
    maxCellMm: maxCellMm / refine,
    boardMaxCellMm: maxCellMm / maxIndex / refine,
    edgeCellMm: Math.max(Math.min(maxCellMm / 4, maxCellMm / maxIndex), projectEdge) / refine,
    dielectricCells: Math.max(2, Math.round(2 * refine)),
    maxGrowth: 1.5,
    refine,
  };
}

/**
 * Air margins and PML thickness of the default eigen mesh, in its cells:
 * the project's margins kept in millimetres, rounded to an even count so
 * that 1.5 and 2 times it (the mesh-check ratios) are whole cells too.
 */
function baseLayerCells(project: Project, baseCellMm: number) {
  const projectCell = resolveProject(project).cellMm;
  const even = (mm: number) => Math.max(2, 2 * Math.round(mm / baseCellMm / 2));
  const margin = project.mesh.air_margin_cells;
  return {
    margin: { xy: even(margin.xy * projectCell), below: even(margin.below * projectCell), above: even(margin.above * projectCell) },
  };
}

/** The project with its mesh swapped for the eigenmode sizes. */
function withEigenMesh(project: Project, m: EigenMesh): Project {
  const base = baseLayerCells(project, m.maxCellMm * m.refine);
  const scaled = (cells: number) => {
    const n = cells * m.refine;
    if (Math.abs(n - Math.round(n)) > 1e-9) throw new Error(`eigenmode mesh: refine ${m.refine} does not give whole cells of air and PML (use 1, 1.5, 2, 3 ...)`);
    return Math.round(n);
  };
  const boundaries = Object.fromEntries(Object.entries(project.boundaries).map(([face, b]) =>
    [face, b.type === 'pml' ? { ...b, cells: scaled(b.cells) } : b])) as Project['boundaries'];
  return {
    ...project,
    boundaries,
    mesh: {
      ...project.mesh,
      cell: `${m.maxCellMm} mm`,
      air_margin_cells: { xy: scaled(base.margin.xy), below: scaled(base.margin.below), above: scaled(base.margin.above) },
      // No local refinement at crowded copper edges: it serves the FDTD edge correction, which the elements do not use.
      graded: { edge_cell: `${m.edgeCellMm} mm`, dielectric_cells: m.dielectricCells, max_growth: m.maxGrowth, local_refine_cost: 1 },
    },
  };
}

export function eigenModelOfProject(project: Project, options: ProjectEigenOptions = {}): ProjectEigenModel {
  const warnings: string[] = [];
  const meshed = options.mesh ? withEigenMesh(project, options.mesh) : project;
  // Rasterised as conformal, which keeps every copper edge on its drawn line: the FDTD's other
  // placement (lines moved about a third of a cell inside the copper, with uniform cells held around
  // them) corrects the Yee grid's own edge offset, which the elements do not share.
  const r = rasterise({ ...meshed, mesh: { ...meshed.mesh, conformal: true } }, options.mesh ? { boardMaxCellMm: options.mesh.boardMaxCellMm } : {});
  warnings.push(...r.warnings);
  const voxels = r.model;
  const { mesh } = voxels;
  const layout = layoutOf(mesh);
  const [nx, ny] = [layout.nx, layout.ny];
  const nodes = nx * ny * layout.nz;

  // Dielectric per cell.
  const eps = uniformTensor(layout.cells, 1);
  for (let k = 0; k < layout.nz - 1; k++) {
    const [epsR, tanDelta] = [r.cells.slabEpsR[k], r.cells.slabTanDelta[k]];
    if (epsR === 1 && tanDelta === 0) continue;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      if (!r.cells.boardCell[i + (nx - 1) * j]) continue;
      const cell = cellId(layout, i, j, k);
      for (let ax = 0; ax < 3; ax++) {
        eps.re[ax][cell] = epsR;
        eps.im[ax][cell] = -epsR * tanDelta;
      }
    }
  }

  // PEC: the FDTD's zero edges, minus the ports (left open) and lumped components.
  const open = new Set<number>();
  for (const port of voxels.ports) for (const e of port.ezIndex) open.add(e);
  if (voxels.ports.length > 0) warnings.push(`eigenmode: ${voxels.ports.length} port(s) left open; Q is unloaded (no port resistance)`);
  if (voxels.lumped && voxels.lumped.eIndex.length > 0) {
    for (const e of voxels.lumped.eIndex) open.add(e);
    warnings.push('eigenmode: lumped components are left out (open)');
  }
  if (voxels.thinSheets) warnings.push('eigenmode: thin copper sheets off the mesh planes are left out');
  // The FDTD stores one node-indexed array per axis, back to back.
  const fdtdIndex = (axis: number, i: number, j: number, k: number) => axis * nodes + nodeId(layout, i, j, k);
  // Copper is read from the FDTD coefficients themselves: a whole copper edge has eCurl = 0, and a
  // conformal edge has its curl scaled by its free fraction. Without copper an edge's curl is at
  // least Sc / (largest eps_r), so a curl under half of that is an edge more than half covered,
  // whatever dielectric surrounds it. Edges between are kept free (copper under the half-cover
  // rule is not decided there); no estimate of the edge's own eps is needed, which a corner of the
  // board outline would get wrong.
  let epsMax = 1;
  for (const v of eps.re[0]) epsMax = Math.max(epsMax, v);
  const halfCovered = 0.5 * voxels.grid.courant / epsMax;
  const pec = new Uint8Array(layout.edges);
  for (let axis = 0; axis < 3; axis++) {
    const [ci, cj, ck] = [axis === 0 ? nx - 1 : nx, axis === 1 ? ny - 1 : ny, axis === 2 ? layout.nz - 1 : layout.nz];
    for (let k = 0; k < ck; k++) for (let j = 0; j < cj; j++) for (let i = 0; i < ci; i++) {
      const f = fdtdIndex(axis, i, j, k);
      if (!open.has(f) && voxels.eCurl[f] < halfCovered) pec[edgeId(layout, axis, i, j, k)] = 1;
    }
  }
  if (project.mesh.conformal) warnings.push('eigenmode: conformal copper is meshed by whole edges (an edge more than half covered is copper)');
  pecWalls(layout, pec, BOX_FACES);
  const model: BrickModel = { mesh, eps, nu: uniformTensor(layout.cells, 1), pec };

  const faces = voxels.cpml.faces;
  const pmlCells: Partial<Record<BoxFace, number>> = {
    x_min: faces.xLow, x_max: faces.xHigh, y_min: faces.yLow, y_max: faces.yHigh, z_min: faces.zLow, z_max: faces.zHigh,
  };
  if (Object.values(pmlCells).some((c) => (c ?? 0) > 0)) {
    applyPml(model, { cells: pmlCells, lowestGHz: options.lowestGHz ?? project.analysis.f_min_ghz });
  }

  // Copper Rs per FDTD sheet edge at the loss reference.
  const rs = new Map<number, number>();
  if (voxels.sheets) voxels.sheets.eIndex.forEach((e, s) => rs.set(e, voxels.sheets!.rsOhm[s]));
  const fRefGHz = project.analysis.loss_reference_ghz;
  const surfacesAt = (fGHz: number): ConductorSurfaces => {
    if (rs.size === 0) return {};
    const scale = Math.sqrt(fGHz / fRefGHz);
    // A face normal to z at node plane k over cell column (i, j): the mean Rs of its four sheet edges.
    const interiorRsOhm = (normal: number, i: number, j: number, k: number) => {
      if (normal !== 2) return 0;
      const around = [fdtdIndex(0, i, j, k), fdtdIndex(0, i, j + 1, k), fdtdIndex(1, i, j, k), fdtdIndex(1, i + 1, j, k)];
      const values = around.map((e) => rs.get(e)).filter((v): v is number => v !== undefined);
      return values.length === 0 ? 0 : (scale * values.reduce((a, b) => a + b, 0)) / values.length;
    };
    return { interiorRsOhm };
  };
  if (rs.size > 0) {
    const vertical = verticalCopperEdges(model);
    if (vertical > 0) warnings.push(`eigenmode: ${vertical} copper edges normal to the board (via barrels, copper sides) are lossless; Q_conductor leaves their loss out, so it reads high`);
  }
  return { model, surfacesAt, warnings, fdtd: voxels };
}

/** One mode of a project, as reported by `noburf eigen` and the workbench. */
export interface ProjectMode {
  fGHz: number;
  /** Unloaded Q from every loss modelled: dielectric, copper, radiation. */
  q: number;
  qDielectric: number;
  qConductor: number;
  /** From the complex frequency less the dielectric part; Infinity in a closed box. */
  qRadiation: number;
  /** Share of |E|^2 inside the PML: near 1 is a mode of the layer, not of the structure. */
  pmlFraction: number;
  residual: number;
}

export interface ProjectEigenReport {
  modes: ProjectMode[];
  /** The full results, for field plots. */
  solved: { model: BrickModel; result: EigenmodeResult };
  mesh: EigenMesh;
  unknowns: number;
  seconds: number;
  warnings: string[];
}

/** A PML mode holds more than this share of its |E|^2 in the layer; it is dropped. */
export const PML_MODE_FRACTION = 0.5;

/**
 * Warnings rasterise gives for an FDTD run that do not apply to an eigenmode
 * solve: the time step (there is none) and the FDTD cells-per-wavelength rule.
 */
export const FDTD_ONLY_WARNINGS = [/^mesh: smallest cell .* sets the time step/, /cells per wavelength inside the material/];

/** The `count` modes of a project nearest `nearGHz`, with their Q split by loss. */
export function solveProjectEigenmodes(project: Project, options: { nearGHz: number; count: number; refine?: number }): ProjectEigenReport {
  const t0 = performance.now();
  const mesh = defaultEigenMesh(project, options.refine ?? 1);
  const built = eigenModelOfProject(project, { mesh });
  const warnings = built.warnings.filter((w) => !FDTD_ONLY_WARNINGS.some((re) => re.test(w)));
  const result = solveEigenmodes(built.model, { count: options.count, nearGHz: options.nearGHz });
  const modes: ProjectMode[] = [];
  let pmlModes = 0;
  for (const m of result.modes) {
    // One energy sum per mode serves the PML test and all three Q parts.
    const energy = modeEnergy(built.model, m.field);
    if (energy.pmlFraction > PML_MODE_FRACTION) { pmlModes++; continue; }
    const qDielectric = dielectricQ(built.model, m, energy);
    const qConductor = conductorQ(built.model, m, built.surfacesAt(m.fGHz), energy);
    const qRadiation = built.model.pml ? radiationQ(built.model, m, energy) : Infinity;
    modes.push({ fGHz: m.fGHz, q: combinedQ(m.q, qConductor), qDielectric, qConductor, qRadiation, pmlFraction: energy.pmlFraction, residual: m.residual });
  }
  if (pmlModes > 0) warnings.push(`eigenmode: ${pmlModes} mode(s) of the PML itself dropped`);
  if (result.spurious > 0) warnings.push(`eigenmode: ${result.spurious} gradient (zero-frequency) pair(s) dropped`);
  return { modes, solved: { model: built.model, result }, mesh, unknowns: result.unknowns, seconds: (performance.now() - t0) / 1e3, warnings };
}
