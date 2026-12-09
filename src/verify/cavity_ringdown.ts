/**
 * Resonances of a closed, lossless PEC box by FDTD ring-down: the
 * time-domain counterpart of the finite-element eigenmode solver, used to
 * cross-check it (scripts/validate/eigen_ringdown.ts).
 *
 * The box is run on NobuRF's CPU engine (CpuFdtd, the oracle the GPU kernels
 * are tested against) with no port, source or absorber: the field starts
 * from a smooth, asymmetric initial E and rings forever. Every mode the
 * initial field overlaps keeps its energy, so the only thing that sets the
 * accuracy is the harmonic inversion (ringdown.ts), not a decay.
 *
 * Mesh. The cavity is described as the finite-element mesh describes it:
 * node lines from wall to wall on each axis. The FDTD engine stores one node
 * fewer per axis: the high wall is the missing neighbour that reads 0
 * (pecBoxModel), and the last cell borrows the width of the one below it
 * (mesh.ts cellWidth). So a line list maps onto the engine exactly only when
 * its last two cells are equal, which buildFdtdCavity checks.
 *
 * Permittivity. Each edge takes the mean eps_r of the cells around it,
 * weighted by their area across the edge (rasterise.ts does the same at a
 * layer interface, line 1172). That is the Yee scheme's "lumped mass": the
 * diagonal of the finite-element mass matrix of the same cells.
 */
import { DEFAULT_GRID, timestepSec } from '../engine/config';
import { buildCpml, uniformFaces } from '../engine/cpml';
import { CpuFdtd, pecBoxModel } from '../engine/fdtd_cpu';
import { smallestCell, type MeshLines } from '../shared/mesh_lines';
import type { GridConfig } from '../engine/types';
import { dielectricEdge, type VoxelModel } from '../engine/voxelize';
import { lowPassDecimate, matrixPencil, type MatrixPencilResult } from './ringdown';

export interface CavitySpec {
  /** Node lines in mm, from wall to wall, on each axis. */
  mesh: MeshLines;
  /** eps_r at a cell centre (mm). Lossless: real and >= 1. */
  relativePermittivity: (x: number, y: number, z: number) => number;
}

export interface RingDownOptions {
  /** Record length after the start, in seconds. Longer gives finer frequencies; cost is linear. */
  durationSec: number;
  /** Modes up to passHz are analysed; content above stopHz is filtered out before decimation (lowPassDecimate). */
  passHz: number;
  stopHz: number;
  /** Singular-value floor of the matrix pencil (ringdown.ts). */
  relativeSingularValueFloor?: number;
}

export interface CavityRingDown {
  pencil: MatrixPencilResult;
  dtSec: number;
  steps: number;
  courant: number;
  cells: [number, number, number];
  /** Samples per decimated sample, and the decimated interval. */
  decimation: number;
  sampleIntervalSec: number;
  seconds: { fdtd: number; analysis: number };
}

const AXIS_NAMES = ['x', 'y', 'z'] as const;

/** Node lines of the engine's axis: the wall-to-wall lines less the last (the high wall is implicit). */
function engineLines(lines: Float64Array, axis: string): Float64Array {
  const n = lines.length;
  if (n < 3) throw new Error(`cavity ${axis} axis needs at least 2 cells`);
  const last = lines[n - 1] - lines[n - 2];
  const belowLast = lines[n - 2] - lines[n - 3];
  // The engine sizes its last cell from the one below; any difference would move the high wall.
  if (Math.abs(last - belowLast) > 1e-9 * last) throw new Error(`cavity ${axis} axis: the last two cells must be equal for the FDTD engine (got ${belowLast} and ${last} mm)`);
  return lines.slice(0, n - 1);
}

/** The closed PEC box of `spec` as an engine model: no PML, no port, eps_r per edge as the area-weighted mean of its cells. */
export function buildFdtdCavity(spec: CavitySpec): VoxelModel {
  const full = spec.mesh;
  const engine: MeshLines = { x: engineLines(full.x, 'x'), y: engineLines(full.y, 'y'), z: engineLines(full.z, 'z') };
  const [nx, ny, nz] = [engine.x.length, engine.y.length, engine.z.length];
  const grid: GridConfig = { ...DEFAULT_GRID, nx, ny, nz, dxMm: smallestCell(full), pmlCells: 0, groundK: 0 };
  const model = pecBoxModel(grid, 1);
  model.mesh = engine;
  model.cpml = buildCpml(grid, uniformFaces(0), undefined, engine);
  model.signature = 'pec-cavity';

  const lines = [full.x, full.y, full.z];
  const width = (axis: number, cell: number) => lines[axis][cell + 1] - lines[axis][cell];
  const centre = (axis: number, cell: number) => (lines[axis][cell] + lines[axis][cell + 1]) / 2;
  const counts = [nx, ny, nz];
  const N = nx * ny * nz;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const node = [i, j, k];
    const c = i + nx * (j + ny * k);
    for (let axis = 0; axis < 3; axis++) {
      const at = axis * N + c;
      if (model.eCurl[at] === 0) continue; // PEC wall edge
      const [p, q] = [(axis + 1) % 3, (axis + 2) % 3];
      let weighted = 0;
      let area = 0;
      // The (up to) four cells around the edge: cell index node - 1 and node across each transverse axis.
      for (const cp of [node[p] - 1, node[p]]) for (const cq of [node[q] - 1, node[q]]) {
        if (cp < 0 || cq < 0 || cp >= counts[p] || cq >= counts[q]) continue;
        const position = [0, 0, 0];
        position[axis] = centre(axis, node[axis]);
        position[p] = centre(p, cp);
        position[q] = centre(q, cq);
        const w = width(p, cp) * width(q, cq);
        weighted += w * spec.relativePermittivity(position[0], position[1], position[2]);
        area += w;
      }
      const epsR = weighted / area;
      if (!(epsR >= 1)) throw new Error(`cavity eps_r must be >= 1, got ${epsR} on a ${AXIS_NAMES[axis]} edge`);
      const edge = dielectricEdge(grid.courant, epsR, 0);
      model.eDecay[at] = edge.decay;
      model.eCurl[at] = edge.curl;
    }
  }
  return model;
}

/**
 * Two Gaussian blobs of E (3 mm wide, off every symmetry plane, with
 * different mixes of the three components): smooth, so little energy goes
 * above the band of interest, and asymmetric, so every low mode is excited.
 * Positions are fractions of the box, so each mesh starts from the same field.
 */
const INITIAL_BLOBS = [
  { at: [0.31, 0.37, 0.27], weights: [1, 0.8, -0.6] },
  { at: [0.64, 0.71, 0.62], weights: [-0.5, 1, 0.9] },
];
const BLOB_SIGMA_MM = 3;

/** Probe edges: one component and a fractional position each, again off every symmetry plane. */
const PROBES: Array<{ axis: number; at: [number, number, number] }> = [
  { axis: 0, at: [0.23, 0.61, 0.37] },
  { axis: 1, at: [0.71, 0.29, 0.83] },
  { axis: 2, at: [0.41, 0.77, 0.19] },
  { axis: 0, at: [0.57, 0.33, 0.71] },
  { axis: 1, at: [0.13, 0.53, 0.46] },
  { axis: 2, at: [0.86, 0.42, 0.58] },
];

/** Engine index of the probe edge: the cell along its own axis, the nearest interior node across. */
function probeIndex(model: VoxelModel, probe: (typeof PROBES)[number]): number {
  const { nx, ny, nz } = model.grid;
  const counts = [nx, ny, nz];
  const node = probe.at.map((f, a) => (a === probe.axis ? Math.min(counts[a] - 1, Math.floor(f * counts[a])) : Math.min(counts[a] - 1, Math.max(1, Math.round(f * counts[a])))));
  return probe.axis * nx * ny * nz + node[0] + nx * (node[1] + ny * node[2]);
}

/** Ring the cavity down on the CPU engine and harmonic-invert the probe records. */
export function ringDownCavity(spec: CavitySpec, options: RingDownOptions): CavityRingDown {
  const model = buildFdtdCavity(spec);
  const { nx, ny, nz } = model.grid;
  const N = nx * ny * nz;
  const dt = timestepSec(model.grid);
  const steps = Math.ceil(options.durationSec / dt);
  const solver = new CpuFdtd(model);
  solver.reset();

  const full = spec.mesh;
  const lines = [full.x, full.y, full.z];
  const extent = lines.map((l) => l[l.length - 1] - l[0]);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const node = [i, j, k];
    for (let axis = 0; axis < 3; axis++) {
      const at = axis * N + i + nx * (j + ny * k);
      if (model.eCurl[at] === 0) continue;
      // Edge midpoint: halfway along its own axis, on the node across.
      const position = node.map((n, a) => (a === axis ? (lines[a][n] + lines[a][n + 1]) / 2 : lines[a][n]));
      let value = 0;
      for (const blob of INITIAL_BLOBS) {
        const r2 = position.reduce((s, x, a) => s + (x - lines[a][0] - blob.at[a] * extent[a]) ** 2, 0);
        value += blob.weights[axis] * Math.exp(-r2 / (2 * BLOB_SIGMA_MM ** 2));
      }
      solver.e[at] = value;
    }
  }

  const probeAt = PROBES.map((p) => probeIndex(model, p));
  const records = probeAt.map(() => new Float64Array(steps));
  const t0 = performance.now();
  for (let n = 0; n < steps; n++) {
    solver.updateH();
    solver.updateE();
    for (let p = 0; p < probeAt.length; p++) records[p][n] = solver.e[probeAt[p]];
  }
  const t1 = performance.now();

  // Decimate to a Nyquist frequency 1.5 times the stopband edge: the margin keeps the filter's transition band unaliased.
  const decimation = Math.max(1, Math.floor(1 / (2 * 1.5 * options.stopHz * dt)));
  const decimated = records.map((r) => lowPassDecimate(r, dt, { factor: decimation, passHz: options.passHz, stopHz: options.stopHz }));
  const pencil = matrixPencil(decimated, { sampleIntervalSec: decimation * dt, relativeSingularValueFloor: options.relativeSingularValueFloor });
  const t2 = performance.now();
  return {
    pencil,
    dtSec: dt,
    steps,
    courant: model.grid.courant,
    cells: [nx, ny, nz],
    decimation,
    sampleIntervalSec: decimation * dt,
    seconds: { fdtd: (t1 - t0) / 1e3, analysis: (t2 - t1) / 1e3 },
  };
}
