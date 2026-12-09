/**
 * A NobuRF project solved by the driven 3D FEM: the layered tet mesh of the
 * board (tet_mesh.ts), its materials, copper, ports and components, a PML or
 * PEC on each face as the project says, adaptive mesh refinement at its
 * check frequencies (the band center, then wherever S changes fastest across
 * the band), and an interpolating sweep over the band (sweep.ts).
 *
 * Mesh sizes come from the wavelength, not from the FDTD mesh: first-order
 * edge elements need about ten edges per wavelength to start, and the
 * adaptive passes refine where the residual error indicator (fields.ts) is
 * largest until S stops moving by more than delta S.
 */
import type { ElementOrder } from './basis';
import { reusingFactorize, type ReuseOptions, type ReuseStats } from './krylov';
import { DEFAULT_DELTA_S } from '../shared/accuracy_defaults';
import { resolveProject, type ResolvedProject } from '../project/resolve';
import { FACES, type Project } from '../project/schema';
import { C0_MM_PER_S, DrivenSystem, ETA0_OHM, type DrivenResult, type DrivenSetup, type FactorizeFn, type PortDef, defaultFactorize, type SurfaceTerm } from './driven';
import { errorIndicators } from './fields';
import { layerMedium, surfaceImpedance, thinFoilNote, type Complex } from './media';
import { isotropic } from './nedelec_tet';
import { stretchAt, stretchedMedium } from './pml';
import { adaptiveSweep, type SweepResult } from './sweep';
import { adaptAtChecks, type AdaptiveProblem, type FrequencyCheck } from './adaptive_checks';
import { MemoryLimitError } from './supernodal';

/** A factor write the browser refused for lack of storage (StorageFullError from the out-of-core store, or the DOM's QuotaExceededError). */
export const isStorageFull = (error: unknown) => ['StorageFullError', 'QuotaExceededError'].includes((error as Error | undefined)?.name ?? '');
import { onSlitSide, pathOnSlitSide, slitSheets, type SlitMesh } from './sheet_slit';
import { CONDUCTOR_DOMAIN_BOUNDARY, LEVEL_FINE, MATERIAL_PEC, meshBoard, type TetMesh, type TetMeshOptions } from './tet_mesh';

export interface FemSizing {
  /** Edges per wavelength in each material at the highest frequency, before refinement. */
  edgesPerWavelength: number;
  /** Air between the board and a PML, in free-space wavelengths at the band center (at least the project's margin). */
  pmlClearanceWavelengths: number;
  /** PML thickness in free-space wavelengths at the lowest frequency, and its element layers. */
  pmlThicknessWavelengths: number;
  pmlLayers: number;
}

/** Starting mesh: about ten edges per wavelength, a PML an eighth of a wavelength away and a sixth thick. */
export const DEFAULT_SIZING: FemSizing = { edgesPerWavelength: 10, pmlClearanceWavelengths: 1 / 8, pmlThicknessWavelengths: 1 / 6, pmlLayers: 5 };

/**
 * The starting mesh for an element order. Second-order elements take four
 * edges per wavelength and three PML layers. A layer a sixth of a wavelength
 * thick in three second-order layers reflects 0.2 % at 24 degrees and 0.6 %
 * at 41 degrees (tests/fem_pml.test.ts); it reflects more toward grazing
 * (pml.ts).
 */
export const defaultSizing = (order: ElementOrder): FemSizing => (order === 2 ? { ...DEFAULT_SIZING, edgesPerWavelength: 4, pmlLayers: 3 } : DEFAULT_SIZING);

export interface AdaptiveOptions {
  /** First check frequency the mesh is adapted at; default the band center (solveProjectFem adds more). */
  fAdaptHz?: number;
  /** Stop when no S entry moves more than this between passes, at every check frequency. */
  deltaS: number;
  maxPasses: number;
  /** Stop refining before a pass would exceed this many unknowns. */
  maxUnknowns: number;
  /**
   * Bulk (Doerfler) marking: each pass cuts the size of the fewest tets,
   * largest error first, whose indicators sum to this fraction of the total
   * (W. Doerfler, "A convergent adaptive algorithm for Poisson's equation",
   * SIAM J. Numer. Anal. 33 (1996)). Where the error concentrates, few tets
   * are refined; a fixed share of tets would spread into quiet regions.
   */
  bulkFraction: number;
  /** Size factor for a refined tet's column and slab. */
  shrink: number;
}

export const DEFAULT_ADAPTIVE: AdaptiveOptions = { deltaS: DEFAULT_DELTA_S, maxPasses: 6, maxUnknowns: 250_000, bulkFraction: 0.5, shrink: 0.6 };

export interface FemPass {
  pass: number;
  unknowns: number;
  tets: number;
  /** Largest |S_ij| change from the previous pass over the check frequencies (null on the first). */
  deltaS: number | null;
  /** The change at each check frequency. */
  checks: FrequencyCheck[];
  /** S at the first check frequency. */
  s: DrivenResult['s'];
  ms: number;
}

export interface FemProjectResult {
  portIds: string[];
  /** Excited port indices, in the order of each sweep value's S columns. */
  excite: number[];
  passes: FemPass[];
  /** S moved less than delta S between the last two meshes at every check frequency (solveProjectFem). */
  converged: boolean;
  /** The check frequencies of the final mesh and the change of S at each. */
  checks: FrequencyCheck[];
  sweep: FemSweep;
  /** Final mesh statistics. */
  mesh: { nodes: number; tets: number; unknowns: number; minDihedralDeg: number };
  notes: string[];
  /** The final model, for callers that solve more on the adapted mesh. */
  model: FemModel;
}

/** A band sweep on one mesh, with how its solves reused factorizations and how long it took. */
export type FemSweep = SweepResult & { reuse: ReuseStats; seconds: number };

/** The FEM model of a project on one mesh: the mesh and its assembled system. */
export interface FemModel {
  resolved: ResolvedProject;
  mesh: TetMesh;
  system: DrivenSystem;
  /** For each tet of the solved mesh (system), its tet in `mesh` (lossy sheets split some: sheet_slit.ts). */
  tetParent: Int32Array;
  /** Tets of `mesh` in a PML or a conductor: left out of error estimates and refinement. */
  skipInEstimate: Uint8Array;
  /** The same, per tet of the solved mesh. */
  solvedSkip: Uint8Array;
  /** Copper sheet faces, whose field jumps are real surface currents and charges, not error. */
  sheetFaces: Int32Array;
  materialsAt: (fHz: number) => { eps: Float64Array; nu: Float64Array };
  notes: string[];
}

const wavelengthMm = (fHz: number) => C0_MM_PER_S / fHz;

/** Mesh options for a project from the wavelength rules in `sizing`. */
export function meshOptionsFor(project: Project, resolved: ResolvedProject, sizing: FemSizing): TetMeshOptions {
  const fMax = project.analysis.f_max_ghz * 1e9;
  const fMin = project.analysis.f_min_ghz * 1e9;
  const fMid = (fMax + fMin) / 2;
  let maxIndex = 1;
  for (const layer of resolved.stackup) {
    if (layer.type !== 'dielectric') continue;
    const { eps, mu } = layerMedium(layer, fMax, project.analysis.loss_reference_ghz * 1e9);
    maxIndex = Math.max(maxIndex, Math.sqrt(Math.hypot(eps[0], eps[1]) * Math.hypot(mu[0], mu[1])));
  }
  const airSizeMm = wavelengthMm(fMax) / sizing.edgesPerWavelength;
  const boardSizeMm = airSizeMm / maxIndex;
  const cell = resolved.cellMm;
  const projectMargin = { xy: resolved.airMarginCells.xy * cell, below: resolved.airMarginCells.below * cell, above: resolved.airMarginCells.above * cell };
  const clearance = sizing.pmlClearanceWavelengths * wavelengthMm(fMid);
  const pml = (face: (typeof FACES)[number]) => resolved.boundaries[face].type === 'pml';
  const marginMm = {
    xy: FACES.slice(0, 4).some(pml) ? Math.max(projectMargin.xy, clearance) : projectMargin.xy,
    below: pml('z_min') ? Math.max(projectMargin.below, clearance) : projectMargin.below,
    above: pml('z_max') ? Math.max(projectMargin.above, clearance) : projectMargin.above,
  };
  const thickness = sizing.pmlThicknessWavelengths * wavelengthMm(fMin);
  const pmlThicknessMm = Object.fromEntries(FACES.map((face) => [face, pml(face) ? thickness : 0]));
  return {
    boardSizeMm, airSizeMm,
    // Half the board size at copper edges to start: the adaptive passes refine where the error says so.
    edgeSizeMm: boardSizeMm / 2,
    marginMm, pmlThicknessMm, pmlLayers: sizing.pmlLayers,
  };
}

/** Build the FEM model of a project on a mesh made with `meshOptions`. */
export function buildFemModel(project: Project, meshOptions: TetMeshOptions, order: ElementOrder = 1): FemModel {
  const resolved = resolveProject(project);
  const notes: string[] = [];
  const mesh = meshBoard(resolved, meshOptions);
  const lossReferenceHz = project.analysis.loss_reference_ghz * 1e9;

  // Copper: PEC faces, or, with a finite conductivity, a surface impedance on each of its two faces
  // (sheet_slit.ts splits the mesh there; see docs/fem-driven.md).
  const pecFaces: number[] = [];
  const lossyFacesByLayer = new Map<number, number[]>();
  for (let f = 0; f < mesh.conductorFaceLayer.length; f++) {
    const layerIndex = mesh.conductorFaceLayer[f];
    const tri = [mesh.conductorFaces[3 * f], mesh.conductorFaces[3 * f + 1], mesh.conductorFaces[3 * f + 2]];
    const layer = layerIndex === CONDUCTOR_DOMAIN_BOUNDARY ? null : resolved.stackup[layerIndex];
    if (layer && layer.type === 'copper' && layer.conductivitySPerM !== null) {
      let list = lossyFacesByLayer.get(layerIndex);
      if (!list) { list = []; lossyFacesByLayer.set(layerIndex, list); }
      list.push(...tri);
    } else pecFaces.push(...tri);
  }
  // Each lossy sheet's two faces carry their own current: split the mesh there, one surface term per side.
  const lossyLayers = [...lossyFacesByLayer.keys()];
  const slit = slitSheets(mesh.nodes, mesh.tets, lossyLayers.map((k) => Int32Array.from(lossyFacesByLayer.get(k)!)));
  const lowerSide = (faces: ArrayLike<number>) => Int32Array.from(faces, (n) => slit.below[n]);

  // Per tet of the solved (slit) mesh, from its tet in the layered mesh.
  const tetCount = slit.parent.length;
  const material = Int32Array.from(slit.parent, (t) => mesh.tetMaterial[t]);
  const centroid = new Float64Array(3 * tetCount);
  for (let t = 0; t < tetCount; t++) for (let v = 0; v < 4; v++) for (let c = 0; c < 3; c++) centroid[3 * t + c] += slit.nodes[3 * slit.tets[4 * t + v] + c] / 4;
  const inside = (t: number, box: TetMesh['innerBox']) => [0, 1, 2].every((c) => centroid[3 * t + c] >= box.min[c] && centroid[3 * t + c] <= box.max[c]);
  const solvedSkip = new Uint8Array(tetCount);
  for (let t = 0; t < tetCount; t++) if (material[t] === MATERIAL_PEC || !inside(t, mesh.innerBox)) solvedSkip[t] = 1;
  // A cut tet's parts lie inside it, so they share its material and side of the PML.
  const skipInEstimate = new Uint8Array(mesh.tets.length / 4);
  for (let t = 0; t < tetCount; t++) skipInEstimate[slit.parent[t]] = solvedSkip[t];

  const materialsAt = (fHz: number) => {
    const eps = new Float64Array(6 * tetCount);
    const nu = new Float64Array(6 * tetCount);
    const media = resolved.stackup.map((layer) => (layer.type === 'dielectric' ? layerMedium(layer, fHz, lossReferenceHz) : null));
    const k0 = (2 * Math.PI * fHz) / C0_MM_PER_S;
    const stretch = new Float64Array(6), e = new Float64Array(6), n = new Float64Array(6);
    for (let t = 0; t < tetCount; t++) {
      const m = material[t];
      const medium = m >= 0 ? media[m]! : { eps: [1, 0] as Complex, mu: [1, 0] as Complex };
      if (solvedSkip[t] && m !== MATERIAL_PEC) {
        // In a PML: the stretch for the medium's own wavenumber, so its attenuation per wavelength is the design one.
        const index = Math.sqrt(Math.hypot(...medium.eps) * Math.hypot(...medium.mu));
        stretchAt([centroid[3 * t], centroid[3 * t + 1], centroid[3 * t + 2]], mesh.innerBox, mesh.outerBox, k0 * index, stretch);
        stretchedMedium(medium.eps, medium.mu, stretch, e, n);
        eps.set(e, 6 * t);
        nu.set(n, 6 * t);
      } else {
        eps.set(isotropic(medium.eps[0], medium.eps[1]), 6 * t);
        const d = medium.mu[0] ** 2 + medium.mu[1] ** 2;
        nu.set(isotropic(medium.mu[0] / d, -medium.mu[1] / d), 6 * t);
      }
    }
    return { eps, nu };
  };

  // The PML is backed by a conductor: every outer face of a PML side is PEC too.
  for (let f = 0; f < mesh.outerFaceSide.length; f++) {
    if (resolved.boundaries[FACES[mesh.outerFaceSide[f]]].type === 'pml') pecFaces.push(mesh.outerFaces[3 * f], mesh.outerFaces[3 * f + 1], mesh.outerFaces[3 * f + 2]);
  }
  const surfaces: SurfaceTerm[] = lossyLayers.flatMap((layerIndex, k) => {
    const layer = resolved.stackup[layerIndex] as Extract<ResolvedProject['stackup'][number], { type: 'copper' }>;
    // j k0 eta0 / Z_s
    const coefficient = (fHz: number): [number, number] => {
      const k0 = (2 * Math.PI * fHz) / C0_MM_PER_S;
      const [zr, zi] = surfaceImpedance(layer, fHz);
      const d = zr * zr + zi * zi;
      return [k0 * ETA0_OHM * (zi / d), k0 * ETA0_OHM * (zr / d)];
    };
    return [{ faces: slit.sheets[k], coefficient }, { faces: lowerSide(slit.sheets[k]), coefficient }];
  });
  if (lossyLayers.length > 0) notes.push('copper loss: a surface impedance on each face of each zero-thickness sheet; the current at a sheet\'s edge is singular, so its loss grows slowly as the mesh refines there');
  for (const layerIndex of lossyLayers) {
    const note = thinFoilNote(resolved.stackup[layerIndex] as Extract<ResolvedProject['stackup'][number], { type: 'copper' }>, project.analysis.f_min_ghz * 1e9);
    if (note) notes.push(note);
  }

  // Ports: from the lower layer to the upper one, so every port has the same polarity as in the FDTD solver.
  const upward = (path: Int32Array) => (mesh.nodes[3 * path[0] + 2] <= mesh.nodes[3 * path[path.length - 1] + 2] ? path : path.slice().reverse());
  const ports = mesh.ports.map((port, k): PortDef => {
    const { z0, span } = resolved.ports[k];
    const nodePath = pathOnSlitSide(slit, upward(port.nodePath));
    return span && port.sheetNodes ? sheetPort(slit, port.id, z0, port.sheetNodes, span) : { kind: 'line', id: port.id, referenceOhm: z0, nodePath };
  });
  const loads = mesh.components.map((component, k) => {
    const v = resolved.components[k].values;
    return {
      id: component.id, nodePath: pathOnSlitSide(slit, component.nodePath),
      impedance: (fHz: number): [number, number] => componentImpedance(v, fHz),
    };
  });
  const pecOnSide: number[] = [];
  for (let f = 0; f < pecFaces.length / 3; f++) pecOnSide.push(...onSlitSide(slit, pecFaces.slice(3 * f, 3 * f + 3)));
  const setup: DrivenSetup = {
    mesh: { nodes: slit.nodes, tets: slit.tets },
    order,
    pec: { faces: Int32Array.from(pecOnSide), tets: Int32Array.from({ length: tetCount }, (_, t) => t).filter((t) => material[t] === MATERIAL_PEC) },
    materials: materialsAt, surfaces, ports, loads,
  };
  // Jumps across copper are its currents, not error: the PEC sheets' faces and both sides of the lossy ones.
  const sheetFaces = Int32Array.from([...pecFaces, ...surfaces.flatMap((term) => [...term.faces])]);
  let system: DrivenSystem;
  try {
    system = new DrivenSystem(setup);
  } catch (error) {
    // The edge and face tables are JavaScript Maps, which hold at most 2^24 entries (tests/workbench_fem.test.ts, the diff-pair board).
    if (error instanceof RangeError) throw new MeshTooLargeError(tetCount);
    throw error;
  }
  return { resolved, mesh, system, tetParent: slit.parent, skipInEstimate, solvedSkip, sheetFaces, materialsAt, notes };
}

/**
 * Error indicators of one solve on a model, per tet of the layered mesh
 * (model.mesh, where refinement acts), summed over the excited ports' fields.
 */
export function modelErrorIndicators(model: FemModel, result: DrivenResult, fHz: number): Float64Array {
  const k0 = (2 * Math.PI * fHz) / C0_MM_PER_S;
  const materials = model.materialsAt(fHz);
  const eta = new Float64Array(model.mesh.tets.length / 4);
  for (const field of result.fields.values()) {
    const part = errorIndicators(model.system, field, materials, k0, model.solvedSkip, model.sheetFaces);
    for (let t = 0; t < part.length; t++) eta[model.tetParent[t]] += part[t];
  }
  return eta;
}

/**
 * A wide port as a sheet of mesh faces: every tet face whose three nodes are
 * nodes of the port's sheet (meshBoard). The surface current runs up, from
 * the lower layer to the upper one, like a line port's path.
 */
function sheetPort(mesh: SlitMesh, id: string, referenceOhm: number, sheetNodes: Int32Array, span: { widthMm: number }): PortDef {
  const nodes = mesh.nodes;
  const inSheet = new Uint8Array(nodes.length / 3);
  // A node split at a lossy sheet is in the port's sheet on both sides (the port's faces are those of its tets),
  // and so is the midpoint of a bisected edge between two of its nodes.
  for (const n of sheetNodes) inSheet[n] = 1;
  for (const [a, b, m] of mesh.midpoints) if (inSheet[a] && inSheet[b]) inSheet[m] = 1;
  for (let n = 0; n < inSheet.length; n++) if (inSheet[n]) inSheet[mesh.below[n]] = 1;
  const faces: number[] = [];
  const taken = new Set<string>();
  let area = 0;
  for (let t = 0; t < mesh.tets.length / 4; t++) {
    const tet = mesh.tets.subarray(4 * t, 4 * t + 4);
    if (inSheet[tet[0]] + inSheet[tet[1]] + inSheet[tet[2]] + inSheet[tet[3]] < 3) continue;
    for (let skip = 0; skip < 4; skip++) {
      const tri = Array.from(tet).filter((_, v) => v !== skip).sort((p, q) => p - q);
      const key = tri.join();
      if (taken.has(key) || !tri.every((n) => inSheet[n])) continue;
      taken.add(key);
      faces.push(...tri);
      const [a, b, c] = tri.map((n) => [nodes[3 * n], nodes[3 * n + 1], nodes[3 * n + 2]]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      area += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
    }
  }
  const zs = Array.from(sheetNodes, (n) => nodes[3 * n + 2]);
  const expected = span.widthMm * (Math.max(...zs) - Math.min(...zs));
  if (Math.abs(area - expected) > 1e-6 * expected) throw new Error(`port "${id}": its sheet covers ${area} mm^2 of mesh faces, not ${expected} (width x height); internal mesher error`);
  return { kind: 'sheet', id, referenceOhm, faces: Int32Array.from(faces), direction: [0, 0, 1], widthMm: span.widthMm };
}

/** Impedance of a lumped R, L, C component (engine/lumped.ts values), e^{j omega t}. */
export function componentImpedance(v: { resistanceOhm: number | null; inductanceH: number | null; capacitanceF: number | null; connection: 'series' | 'parallel' }, fHz: number): [number, number] {
  const w = 2 * Math.PI * fHz;
  const parts: Array<[number, number]> = [];
  if (v.resistanceOhm !== null) parts.push([v.resistanceOhm, 0]);
  if (v.inductanceH !== null) parts.push([0, w * v.inductanceH]);
  if (v.capacitanceF !== null) parts.push([0, -1 / (w * v.capacitanceF)]);
  if (v.connection === 'series') return parts.reduce<[number, number]>((acc, p) => [acc[0] + p[0], acc[1] + p[1]], [0, 0]);
  const y = parts.reduce<[number, number]>((acc, [zr, zi]) => { const d = zr * zr + zi * zi; return [acc[0] + zr / d, acc[1] - zi / d]; }, [0, 0]);
  const d = y[0] * y[0] + y[1] * y[1];
  return [y[0] / d, -y[1] / d];
}

/** Point location in a plane triangulation by a uniform bucket grid. */
class PlaneLocator {
  private readonly buckets: Int32Array[];
  private readonly n: number;
  private readonly x0: number; private readonly y0: number; private readonly dx: number; private readonly dy: number;

  constructor(private readonly points: Float64Array, private readonly triangles: Int32Array) {
    const count = triangles.length / 3;
    this.n = Math.max(1, Math.ceil(Math.sqrt(count / 4)));
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let k = 0; k < points.length / 2; k++) { x0 = Math.min(x0, points[2 * k]); x1 = Math.max(x1, points[2 * k]); y0 = Math.min(y0, points[2 * k + 1]); y1 = Math.max(y1, points[2 * k + 1]); }
    [this.x0, this.y0, this.dx, this.dy] = [x0, y0, (x1 - x0) / this.n || 1, (y1 - y0) / this.n || 1];
    const lists: number[][] = Array.from({ length: this.n * this.n }, () => []);
    for (let t = 0; t < count; t++) {
      const xs = [0, 1, 2].map((v) => points[2 * triangles[3 * t + v]]);
      const ys = [0, 1, 2].map((v) => points[2 * triangles[3 * t + v] + 1]);
      const [i0, i1] = [this.cell(Math.min(...xs), this.x0, this.dx), this.cell(Math.max(...xs), this.x0, this.dx)];
      const [j0, j1] = [this.cell(Math.min(...ys), this.y0, this.dy), this.cell(Math.max(...ys), this.y0, this.dy)];
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) lists[j * this.n + i].push(t);
    }
    this.buckets = lists.map((l) => Int32Array.from(l));
  }

  private cell(v: number, origin: number, step: number): number {
    return Math.min(this.n - 1, Math.max(0, Math.floor((v - origin) / step)));
  }

  /** The triangle containing (x, y), or -1. */
  locate(x: number, y: number): number {
    const list = this.buckets[this.cell(y, this.y0, this.dy) * this.n + this.cell(x, this.x0, this.dx)];
    const p = this.points;
    for (const t of list) {
      const [a, b, c] = [this.triangles[3 * t], this.triangles[3 * t + 1], this.triangles[3 * t + 2]];
      const cross = (i: number, j: number) => (p[2 * j] - p[2 * i]) * (y - p[2 * i + 1]) - (p[2 * j + 1] - p[2 * i + 1]) * (x - p[2 * i]);
      const [d0, d1, d2] = [cross(a, b), cross(b, c), cross(c, a)];
      const tol = -1e-12;
      if ((d0 >= tol && d1 >= tol && d2 >= tol) || (d0 <= -tol && d1 <= -tol && d2 <= -tol)) return t;
    }
    return -1;
  }
}

type RefinementHints = Pick<TetMeshOptions, 'sizeHint' | 'zSizeHint'>;

/**
 * Size hints for the next mesh from error indicators on this one: the
 * columns and slabs of the bulk-marked tets (AdaptiveOptions.bulkFraction)
 * shrink by `shrink`.
 */
export function refinementHints(model: FemModel, eta: Float64Array, bulkFraction: number, shrink: number): RefinementHints {
  const { mesh } = model;
  const tetCount = eta.length;
  const order = Array.from({ length: tetCount }, (_, t) => t).filter((t) => !model.skipInEstimate[t]).sort((a, b) => eta[b] - eta[a]);
  const total = order.reduce((sum, t) => sum + eta[t], 0);
  if (!Number.isFinite(total)) throw new Error(`refinementHints: the error indicators sum to ${total}; a field or material is not finite`);
  let count = 0;
  for (let sum = 0; count < order.length && (count === 0 || sum < bulkFraction * total); count++) sum += eta[order[count]];
  const marked = order.slice(0, count);
  const triangleCount = mesh.plane.triangles.length / 3;
  const columnSize = new Float64Array(triangleCount).fill(Infinity);
  const slabCount = mesh.zPlanes.length - 1;
  const slabMarked = new Int32Array(slabCount);
  const slabTets = new Int32Array(slabCount);
  for (let t = 0; t < tetCount; t++) if (!model.skipInEstimate[t]) slabTets[mesh.tetSlab[t]]++;
  const pts = mesh.plane.points;
  const triSize = (tri: number) => {
    const [a, b, c] = [0, 1, 2].map((v) => mesh.plane.triangles[3 * tri + v]);
    const len = (i: number, k: number) => Math.hypot(pts[2 * i] - pts[2 * k], pts[2 * i + 1] - pts[2 * k + 1]);
    return Math.max(len(a, b), len(b, c), len(c, a));
  };
  for (const t of marked) {
    // A size hint only shapes the fine plane, so only tets of fine slabs mark columns; a marked tet
    // of a mid or coarse slab is refined through its slab (zSizeHint) instead.
    const slab = mesh.tetSlab[t];
    if (mesh.zPlaneLevel[slab] === LEVEL_FINE && mesh.zPlaneLevel[slab + 1] === LEVEL_FINE) {
      const column = mesh.tetColumn[t];
      columnSize[column] = Math.min(columnSize[column], triSize(column) * shrink);
    }
    slabMarked[slab]++;
  }
  // A slab is split when more than twice its share of the marked tets fall in it.
  const share = marked.length / Math.max(1, order.length);
  const slabSize = Float64Array.from({ length: slabCount }, (_, k) => (slabMarked[k] > 2 * share * slabTets[k] ? (mesh.zPlanes[k + 1] - mesh.zPlanes[k]) * shrink : Infinity));
  return sizeHintsFrom(Float64Array.from(pts), Int32Array.from(mesh.plane.triangles), columnSize, Float64Array.from(mesh.zPlanes), slabSize);
}

/** This pass's hints on top of the earlier passes': the smaller size wherever both give one. */
function combineHints(earlier: RefinementHints, next: RefinementHints): RefinementHints {
  const both = <A extends unknown[]>(f?: (...a: A) => number, g?: (...a: A) => number) => (f && g ? (...a: A) => Math.min(f(...a), g(...a)) : f ?? g);
  return { sizeHint: both(earlier.sizeHint, next.sizeHint), zSizeHint: both(earlier.zSizeHint, next.zSizeHint) };
}

/** The hint functions over copied arrays only, so a pass's mesh and system can be freed. */
function sizeHintsFrom(points: Float64Array, triangles: Int32Array, columnSize: Float64Array, zPlanes: Float64Array, slabSize: Float64Array): Pick<TetMeshOptions, 'sizeHint' | 'zSizeHint'> {
  const locator = new PlaneLocator(points, triangles);
  const slabCount = zPlanes.length - 1;
  return {
    sizeHint: (x: number, y: number) => {
      const t = locator.locate(x, y);
      return t < 0 ? Infinity : columnSize[t];
    },
    zSizeHint: (z: number) => {
      let lo = 0, hi = slabCount - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (zPlanes[mid] <= z) lo = mid; else hi = mid - 1; }
      return slabSize[lo];
    },
  };
}

/** A mesh with too many tetrahedra for the solver to number its edges and faces (buildFemModel). */
export class MeshTooLargeError extends Error {
  constructor(readonly tets: number) {
    super(`FEM: the mesh has ${tets} tetrahedra, too many edges and faces to number`);
    this.name = 'MeshTooLargeError';
  }
}

/** The first mesh alone is above AdaptiveOptions.maxUnknowns (unknowns null: too large to number at all). Nothing was solved. */
export class StartingMeshTooLargeError extends Error {
  constructor(readonly unknowns: number | null, readonly limit: number, readonly tets: number) {
    super(`FEM: the starting mesh has ${unknowns === null ? `${tets} tetrahedra, too many to number` : `${unknowns} unknowns`}, above the limit of ${limit}; coarsen the sizing or raise the limit`);
    this.name = 'StartingMeshTooLargeError';
  }
}

export interface FemSolveOptions {
  sizing?: FemSizing;
  /** Element order (basis.ts), default 1. */
  order?: ElementOrder;
  adaptive?: Partial<AdaptiveOptions>;
  /** Sweep tolerance on |S| and output points (default the project's n_freq). */
  sweepTolerance?: number;
  /** How the final sweep's frequencies reuse a kept factorization (krylov.ts); fields given here override FINAL_SWEEP_REUSE. */
  sweepReuse?: ReuseOptions;
  factorize?: FactorizeFn;
  onProgress?: (message: string) => void;
}

/**
 * The final sweep's reuse: GMRES to 1e-6 within 80 iterations, started from the best
 * combination of up to 24 earlier solutions. Pre-registered experiment E-SWEEP
 * (docs/research/fem-smart/PREREGISTRATION.md) passed it on the 2 dev and 4 held-out
 * cases: 0.37 to 0.68 of the strict sweep's time (held-out median 0.51), |dS| at most 2.1e-5
 * against fresh direct solves and 5.4e-5 against the strict sweep.
 */
export const FINAL_SWEEP_REUSE: ReuseOptions = { tolerance: 1e-6, maxIterations: 80, recycledSolutions: 24 };

/**
 * Sweep fMin..fMax on one model: an adaptive rational fit (sweep.ts) whose
 * samples reuse one factorization as a GMRES preconditioner (krylov.ts).
 * A frequency in `known` (solved on this mesh already) is taken from there.
 */
export async function sweepFemModel(
  model: FemModel, excite: number[], fMinHz: number, fMaxHz: number, gridPoints: number,
  options: { sweepTolerance?: number; factorize: FactorizeFn; sweepReuse?: ReuseOptions; known?: Map<number, DrivenResult>; log: (message: string) => void },
): Promise<FemSweep> {
  const portCount = model.system.portIds.length;
  const sweepFactorize = reusingFactorize(options.factorize, options.sweepReuse);
  const started = performance.now();
  const sweep = await adaptiveSweep((fHz) => {
    const t0 = performance.now();
    const before = sweepFactorize.stats.factorizations;
    const known = options.known?.get(fHz);
    const s = known ? known.s : model.system.solve(fHz, excite, sweepFactorize).s;
    const how = known ? 'from the adaptive pass' : sweepFactorize.stats.factorizations > before ? 'factorized' : 'reused factorization';
    options.log(`sweep: ${(fHz / 1e9).toFixed(4)} GHz, ${how}, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    const flat: Complex[] = [];
    for (let j = 0; j < portCount; j++) for (const i of excite) flat.push(s[j][i]!);
    return flat;
  }, { fMinHz, fMaxHz, gridPoints, tolerance: options.sweepTolerance ?? 2e-3 });
  return { ...sweep, reuse: { ...sweepFactorize.stats }, seconds: (performance.now() - started) / 1000 };
}

/**
 * Adapt the mesh at its check frequencies (adaptive_checks.ts: the band
 * center, then wherever S changes fastest across the band), then sweep the
 * band on the final mesh.
 */
export async function solveProjectFem(project: Project, options: FemSolveOptions = {}): Promise<FemProjectResult> {
  const order = options.order ?? 1;
  const sizing = options.sizing ?? defaultSizing(order);
  const adaptive = { ...DEFAULT_ADAPTIVE, ...options.adaptive };
  const factorize = options.factorize ?? defaultFactorize;
  const log = options.onProgress ?? (() => {});
  const fMin = project.analysis.f_min_ghz * 1e9;
  const fMax = project.analysis.f_max_ghz * 1e9;
  const resolved = resolveProject(project);
  const excite = resolved.excite;
  const base = meshOptionsFor(project, resolved, sizing);
  const ghz = (fHz: number) => `${(fHz / 1e9).toFixed(4)} GHz`;
  let hints: RefinementHints = {};
  let stopped: string | null = null;
  const stop = (pass: number, reason: string) => {
    stopped = reason;
    log(`pass ${pass}: ${reason}; stopping refinement`);
    return null;
  };
  const problem: AdaptiveProblem<FemModel, DrivenResult, { unknowns: number; tets: number }, FemSweep> = {
    solvePass(pass, checks) {
      const t0 = performance.now();
      let model: FemModel;
      try {
        model = buildFemModel(project, { ...base, ...hints }, order);
      } catch (error) {
        if (!(error instanceof MeshTooLargeError)) throw error;
        if (pass === 0) throw new StartingMeshTooLargeError(null, adaptive.maxUnknowns, error.tets);
        return stop(pass, `the next mesh has ${error.tets.toLocaleString('en-US')} tetrahedra, too many to number`);
      }
      const stats = { unknowns: model.system.unknowns, tets: model.mesh.tets.length / 4 };
      if (stats.unknowns > adaptive.maxUnknowns) {
        if (pass === 0) throw new StartingMeshTooLargeError(stats.unknowns, adaptive.maxUnknowns, stats.tets);
        return stop(pass, `the next mesh has ${stats.unknowns.toLocaleString('en-US')} unknowns, over the limit of ${adaptive.maxUnknowns.toLocaleString('en-US')}`);
      }
      log(`pass ${pass}: solving ${stats.unknowns} unknowns, ${stats.tets} tets at ${checks.map(ghz).join(', ')} (mesh ${((performance.now() - t0) / 1000).toFixed(1)} s)`);
      const solved = new Map<number, DrivenResult>();
      try {
        for (const fHz of checks) solved.set(fHz, model.system.solve(fHz, excite, factorize));
      } catch (error) {
        // A refined pass too big for the factor's memory cap, or for the browser's file storage, ends refinement, as
        // maxUnknowns does, so the last mesh that fit still gives a result.
        if (pass > 0 && isStorageFull(error)) return stop(pass, `the browser's file storage ran out while factoring the next mesh (${stats.unknowns.toLocaleString('en-US')} unknowns)`);
        if (pass === 0 || !(error instanceof MemoryLimitError)) throw error;
        return stop(pass, `the next mesh's factorization (${stats.unknowns.toLocaleString('en-US')} unknowns) needs ${Math.ceil(error.bytesNeeded / 1024 ** 2).toLocaleString('en-US')} MB, over the ${Math.round(error.bytesAllowed / 1024 ** 2).toLocaleString('en-US')} MB limit`);
      }
      return { model, solved, stats };
    },
    solveAt: (model, fHz) => model.system.solve(fHz, excite, factorize),
    refine(model, solved) {
      // Each check frequency marks its own bulk set (its error indicator summed over the excited ports'
      // fields); the next mesh refines their union, so one frequency's larger indicator cannot starve another's.
      for (const [fHz, result] of solved) hints = combineHints(hints, refinementHints(model, modelErrorIndicators(model, result, fHz), adaptive.bulkFraction, adaptive.shrink));
    },
    sweep: (model, solved) => sweepFemModel(model, excite, fMin, fMax, project.analysis.n_freq, {
      sweepTolerance: options.sweepTolerance, factorize, sweepReuse: { ...FINAL_SWEEP_REUSE, ...options.sweepReuse }, known: solved, log,
    }),
  };
  const run = await adaptAtChecks(problem, { firstCheckHz: adaptive.fAdaptHz ?? (fMin + fMax) / 2, deltaS: adaptive.deltaS, maxPasses: adaptive.maxPasses, log });
  const finalModel = run.model;
  const notes = [...finalModel.notes];
  if (!run.converged) {
    const moving = run.checks.filter((c) => c.deltaS === null || c.deltaS >= adaptive.deltaS);
    notes.push(run.passes.length === 1
      ? `not converged: refinement stopped after the first mesh${stopped ? ` (${stopped})` : ''}, so S was never compared with a finer mesh`
      : `not converged: S moved by more than ${adaptive.deltaS} between the last two meshes at ${moving.map((c) => `${ghz(c.fHz)} (${c.deltaS === null ? 'solved on one mesh only' : c.deltaS.toFixed(4)})`).join(', ')}${stopped ? `; refinement stopped because ${stopped}` : ''}`);
  }
  return {
    portIds: finalModel.system.portIds,
    excite,
    passes: run.passes.map(({ pass, stats, deltaS, checks, s, ms }) => ({ pass, ...stats, deltaS, checks, s, ms })),
    converged: run.converged, checks: run.checks, sweep: run.sweep,
    mesh: { nodes: finalModel.mesh.nodes.length / 3, tets: finalModel.mesh.tets.length / 4, unknowns: finalModel.system.unknowns, minDihedralDeg: finalModel.mesh.quality.minDihedralDeg },
    notes,
    model: finalModel,
  };
}
