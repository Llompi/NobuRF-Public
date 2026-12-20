/**
 * The workbench's solve: the same path as `noburf solve` (scripts/noburf.ts),
 * without the file system, plus the field monitors the result views draw.
 * Runs inside the solve worker, so it never blocks the page.
 *
 * WebGPU when the worker has an adapter, else the CPU reference solver. Both
 * report progress at each energy check and accumulate the same z-plane field
 * DFT (engine/plane_dft.ts) for the field plots.
 */
import { projectRunControl, timestepSec } from '../engine/config';
import { solvePorts, type CoaxPort } from '../engine/coax_feed';
import { CpuFdtd, type StepRecorder } from '../engine/fdtd_cpu';
import { PlaneDftRecorder, planeDftLength } from '../engine/plane_dft';
import { VolumeDftRecorder, volumeDftBytes } from '../engine/volume_dft';
import { HuygensDftRecorder, huygensBoxInsidePml, huygensSurface, type HuygensSurface } from '../engine/huygens_box';
import { largestCell, smallestCell, type MeshLines } from '../shared/mesh_lines';
import { prepareArray, type ArrayFarFieldResult, type PreparedArray } from '../engine/array_far_field';
import { boxSources, scanPlane, scanPlanesK, type ScanPlane } from '../engine/near_field';
import { EFFICIENCY_ENERGY_DECAY_DB, nearToFarField, sourcePhasor, type Complex, type FarFieldResult } from '../engine/near_to_far';
import { type PlaneDftLayout } from '../engine/plane_dft';
import { divide, portSpectrum, s11FromZ, scatteringMatrix, type ScatteringResult, type Spectrum } from '../engine/port_dft';
import type { ExcitationConfig, PortSamples, RunControl } from '../engine/types';
import type { VoxelModel } from '../engine/voxelize';
import { checkDeembedding, deembedProject, type KitSolver, type PortDeembedding } from '../project/deembed_kit';
import { rasterise } from '../project/rasterise';
import { arrayPortDrives, drivenPorts, resolveProject, type ResolvedProject } from '../project/resolve';
import { parseProject } from '../project/schema';
import type { CheckResult } from '../verify/checks';
import { assessAccuracy, boardCellSizeMm, type AccuracyMode, type AccuracyReport } from '../verify/accuracy';
import { DEFAULT_DELTA_S } from '../shared/accuracy_defaults';
import { drivenFieldViews, type FieldRun } from './driven_fields';
import { arrayFarFieldEntries, farFieldEntry } from './far_field_entries';
import { fieldPlanesFromDft, planeDftRequest, type FieldPlanes, type FieldUnits, type MonitorPlanes, type VoltageSample } from './plane_dft';

export type SolverChoice = 'auto' | 'cpu';
/** FDTD (time domain, the default) or the driven 3D FEM (frequency domain, fem_solve.ts). */
export type SolveMethod = 'fdtd' | 'fem';

export interface SolveProgress {
  /** 0-based run (one per excited port) and how many runs there are. */
  run: number;
  runs: number;
  step: number;
  maxSteps: number;
  /** Energy fall since its peak, dB; null before the first check or on the GPU. */
  decayDb: number | null;
  targetDb: number;
  /** The time loop, then the work after it that has no step count; 'fem' for a FEM solve, whose progress is femText. */
  stage: 'solving' | 'reading-fields' | 'far-field' | 'fem';
  /** A FEM solve's latest step (a pass, a sweep frequency), as its log says it. */
  femText?: string;
  /** Set while a mesh-check level runs: its cell size relative to the project's mesh. */
  meshScale?: number;
}

export interface SolveStart {
  solver: string;
  nx: number;
  ny: number;
  nz: number;
  smallestCellMm: number;
  largestCellMm: number;
  runs: number;
  maxSteps: number;
  warnings: string[];
  /** Set for a FEM solve, whose mesh is built pass by pass: the cell counts above are then 0. */
  fem?: { order: 1 | 2; maxUnknowns: number; memoryGib: number; onDisk: boolean };
}

/** A FEM solve's mesh, passes and checks, for the results' facts (fem_solve.ts). */
export interface FemSummary {
  order: 1 | 2;
  factorDevice: string;
  /** The delta S the passes had to get under at every check frequency. */
  deltaS: number;
  converged: boolean;
  unknowns: number;
  tets: number;
  passes: Array<{ unknowns: number; deltaS: number | null }>;
  /** Where convergence was checked on the final mesh, and how far S moved there since the mesh before. */
  checks: Array<{ fGHz: number; deltaS: number | null }>;
  sweepSolves: number;
  sweepConverged: boolean;
  /** The model's notes (copper loss, thin foil), without the not-converged note, which is a warning. */
  notes: string[];
  physics: CheckResult[];
  /** The same Touchstone file `noburf fem` writes; null when not every port was excited. */
  touchstone: { fileName: string; text: string } | null;
}

export interface RunSummary {
  portId: string;
  steps: number;
  energyDecayDb: number;
  stoppedOnEnergy: boolean;
  /** Z_in at this port with every other port loaded by its reference impedance. */
  spectrum: Spectrum;
}

export interface FarFieldSummary {
  /** With several ports, the array's pattern with every port driven as the project sets (ArrayFarFieldResult). */
  result: FarFieldResult | ArrayFarFieldResult;
  polarisation: 'x' | 'y';
  beamwidthEPlaneDeg: number | null;
  beamwidthHPlaneDeg: number | null;
  frontToBackDb: number;
  crossPolarDb: number;
  /** |E| (V/m, peak, 1 V source or each array drive's amplitude in V) at 3 m and 10 m in the direction of peak directivity, from the full transform. */
  fieldAt3mVPerM: number;
  fieldAt10mVPerM: number;
}

export interface WorkbenchFarField {
  entries: FarFieldSummary[];
  caveat: string | null;
  /** With several ports, each driven port's source (amplitude relative, phase in degrees); null for one port. */
  arrayDrives: Array<{ portId: string; amplitude: number; phaseDeg: number }> | null;
  /** With several ports, every run's record and pattern, kept so that new drives re-sum them without a solve (steeredFarField); null for one port. */
  array: PreparedArray | null;
}

/** E and H on a plane above the board, like an EMC near-field probe scan. */
export interface NearFieldScan {
  /** The height asked for, above the top copper, and the height of the mesh plane it landed on. */
  heightMm: number;
  meshHeightMm: number;
  /** One per field-plot frequency, in the order of FieldMaps.planes: V/m and A/m, peak, for a 1 V source. */
  planes: ScanPlane[];
}

export interface FieldMaps {
  /** Node coordinates (mm) of the planes, and how many PML cells to leave out on each side. */
  xMm: Float64Array;
  yMm: Float64Array;
  pml: { xLow: number; xHigh: number; yLow: number; yHigh: number };
  ezLayer: string;
  ezZMm: number;
  copperLayer: string;
  copperZMm: number;
  /** 1 on the nodes of the copper layer that lie on copper, for outlines over the maps. */
  copperMask: Uint8Array;
  /** Every copper layer, top first, in the order of FieldPlanes.layers; the first is copperLayer. */
  layers: CopperLayerMap[];
  /**
   * What turns the maps into A/mm and V (plane_dft.ts rmsScale): the first
   * shown run's source. Missing, with the reason the legend gives, when the
   * source is not a lumped port's EMF behind its reference resistance (an
   * SMA connector or coax probe), or the driven ports' reference
   * impedances differ, so one drive power does not fit them all.
   */
  units: FieldUnits | { missing: string };
  /** Whether the views sum every port's run with the array's drives (driven_fields.ts), so the drive power is per port at amplitude 1. */
  arrayDrive: boolean;
  planes: FieldPlanes[];
  /** E and H at every node for cuts through the solve box, or why they were not kept. */
  volume: FieldVolume | null;
  volumeSkipped: string | null;
  /** Whether the solve was asked to keep the volume (Cut mode on when it started). */
  volumeAsked: boolean;
  /**
   * Which ports drive the fields shown, for the legend: "ports driven left 1
   * at 0°, right 1 at 90°" for an array far field, "port left driven, the
   * others loaded" for other multiport projects, null for one port.
   */
  shownDrive: string | null;
}

export interface CopperLayerMap {
  name: string;
  /** 1 on the nodes of this layer that lie on copper. */
  copperMask: Uint8Array;
  /**
   * The next copper layer below, which the voltage map is taken to, and 1 on
   * the nodes where both layers have copper, the only places that voltage is
   * a voltage between conductors. Missing, with the reason, on the lowest
   * copper layer and where the dielectric below rounds to no cells.
   */
  voltageTo: { layer: string; mask: Uint8Array } | { missing: string };
}

/**
 * The whole-grid field DFT (engine/volume_dft.ts) of each run whose fields
 * are shown, for the first `frequencies` entries of FieldMaps.planes: as many
 * as fit VOLUME_BUDGET_BYTES per run. The field drawn is the runs' DFTs
 * summed with `weightsPerRun`; src/workbench/field_cut.ts reads cuts from it.
 */
export interface FieldVolume {
  zMm: Float64Array;
  /** CPML cells on the low and high z faces (x and y are in FieldMaps.pml). */
  pmlZ: { low: number; high: number };
  frequencies: number;
  accumulatorsPerRun: Float32Array[];
  /** Per run, per frequency: the complex weight of that run's DFT. One run of weight 1 when a single run is shown. */
  weightsPerRun: Complex[][];
}

export interface WorkbenchResult {
  projectName: string;
  /** The exact project text that was solved, so the page can tell when results go stale. */
  projectText: string;
  /** outputs.zin_at_ghz: where the views report Z and put their marker. */
  zinGHz: number[];
  /** Port positions (mm) and the copper layers each spans, in file order. */
  ports: Array<{ id: string; xMm: number; yMm: number; between: [string, string] }>;
  solver: string;
  solveMs: number;
  grid: { nx: number; ny: number; nz: number; smallestCellMm: number; largestCellMm: number; boardCellMm: number };
  portIds: string[];
  z0: number[];
  excited: number[];
  runs: RunSummary[];
  /** S_ij over the band; for one port, S11 from Z_in. Columns of unexcited ports are null. */
  s: ScatteringResult;
  farField: WorkbenchFarField | null;
  fields: FieldMaps | null;
  nearField: NearFieldScan[] | null;
  /**
   * Each run's field views, kept for an array far field so `fields` and
   * `nearField` can follow new drives without a solve (driven_fields.ts).
   * Null when the views show the first run alone.
   */
  fieldRuns: FieldRun[] | null;
  /**
   * With exactly two ports, both on the layer the field planes watch
   * (FieldMaps.copperLayer): whether the copper there, with any lumped parts
   * placed on it, joins them, as a strip between them does. The Line view
   * needs it. Null otherwise.
   */
  portsJoinedByCopper: boolean | null;
  /** The self-check: mesh convergence, passivity, reciprocity, energy decay, validated envelope. */
  accuracy: AccuracyReport | null;
  /** Ports de-embedded along their feeds (ports[].deembed): s and the runs' spectra then refer to the reference planes. Null when none. */
  deembedding: PortDeembedding[] | null;
  warnings: string[];
  /** Set when the driven 3D FEM solved it: grid and runs' steps are then empty, and there are no field maps. */
  fem?: FemSummary;
}

export interface SolveHooks {
  onStart(start: SolveStart): void;
  onProgress(progress: SolveProgress): void;
}

/** Most field-plot frequencies: each adds a plane DFT every CPU step. */
const MAX_FIELD_FREQUENCIES = 4;
/**
 * Most memory the whole-grid field DFT may take: 64 MiB, half of WebGPU's
 * guaranteed storage binding size. The GPU holds it twice while it runs
 * (accumulators and their read-back buffer), so up to 128 MiB there, which keeps the GPU's accumulator and
 * read-back buffers and the copy sent to the page modest. The patch example
 * (66 x 66 x 48 nodes) needs 10 MiB per frequency.
 */
export const VOLUME_BUDGET_BYTES = 64 * 2 ** 20;
/**
 * Most memory the volumes of all runs may take together, when an array's
 * field views keep every port's run: 128 MiB, what the GPU already holds
 * during one run. Two ports keep 64 MiB each, eight ports 16 MiB each.
 */
export const ALL_RUNS_VOLUME_BUDGET_BYTES = 2 * VOLUME_BUDGET_BYTES;

/** Memory each run's volume may take when `runs` runs keep one. */
const volumeBudgetPerRun = (runs: number) => Math.min(VOLUME_BUDGET_BYTES, ALL_RUNS_VOLUME_BUDGET_BYTES / runs);

/** How many of the field frequencies the volume DFT can keep on this grid, 0 to all, when `runs` runs each keep one. */
export function volumeFrequencies(grid: { nx: number; ny: number; nz: number }, frequencies: number, runs = 1): number {
  let n = frequencies;
  while (n > 0 && volumeDftBytes(grid, n) > volumeBudgetPerRun(runs)) n--;
  return n;
}

/** Field plots at the far-field and Z_in frequencies, else mid-band. */
export function fieldFrequenciesGHz(project: ReturnType<typeof parseProject>): number[] {
  const a = project.analysis;
  const listed = [...(project.outputs.far_field_ghz ?? []), ...project.outputs.zin_at_ghz];
  const unique = [...new Set(listed)].slice(0, MAX_FIELD_FREQUENCIES);
  return unique.length ? unique : [(a.f_min_ghz + a.f_max_ghz) / 2];
}

/**
 * Bottom and top (mm, stackup bottom at 0) of every stackup layer, in stackup
 * order, as the rasteriser places them: on a uniform mesh each dielectric is
 * a whole number of cells. Copper layers are sheets, bottom equal to top.
 */
function stackupZ(r: ResolvedProject): Array<{ bottomMm: number; topMm: number }> {
  let top = 0;
  return r.stackup.map((layer) => {
    const bottomMm = top;
    if (layer.type !== 'copper') top += r.graded ? layer.thicknessMm : Math.round(layer.thicknessMm / r.cellMm) * r.cellMm;
    return { bottomMm, topMm: top };
  });
}

/** z of every copper layer (mm, stackup bottom at 0), bottom first. */
export function copperLayerZ(r: ResolvedProject): Map<string, number> {
  const z = stackupZ(r);
  return new Map(r.stackup.flatMap((layer, n) => (layer.type === 'copper' ? [[layer.name, z[n].bottomMm] as [string, number]] : [])));
}

const nearestIndex = (lines: Float64Array, value: number) => {
  let best = 0;
  for (let n = 1; n < lines.length; n++) if (Math.abs(lines[n] - value) < Math.abs(lines[best] - value)) best = n;
  return best;
};

/** The cell that contains height zMm: Ez of cell k sits at the cell's centre. */
const cellContaining = (lines: Float64Array, zMm: number) => {
  let k = 0;
  while (k + 1 < lines.length - 1 && lines[k + 1] <= zMm) k++;
  return k;
};

/**
 * The planes to monitor: every copper layer (top first) with the dielectrics
 * down to the next copper layer for its voltage, and the middle of the
 * dielectric under the top copper layer for the Ez plot.
 */
function monitorPlanes(r: ResolvedProject, mesh: MeshLines) {
  const z = stackupZ(r);
  const copperIndices = r.stackup.flatMap((layer, n) => (layer.type === 'copper' ? [n] : [])).reverse();
  const layers = copperIndices.map((index) => {
    const below = r.stackup.slice(0, index);
    const nextCopper = below.map((layer) => layer.type).lastIndexOf('copper');
    const dielectrics = below.flatMap((layer, n) => (n > nextCopper && layer.type === 'dielectric' ? [n] : []));
    // A dielectric that rounds to no cells on a uniform mesh is not in the grid: it adds nothing.
    const samples = dielectrics.map((n) => ({
      ezK: cellContaining(mesh.z, (z[n].bottomMm + z[n].topMm) / 2),
      thicknessMm: mesh.z[nearestIndex(mesh.z, z[n].topMm)] - mesh.z[nearestIndex(mesh.z, z[n].bottomMm)],
    })).filter((sample) => sample.thicknessMm > 0);
    const name = r.stackup[index].name;
    const voltage: { to: string; samples: VoltageSample[] } | { missing: string } = nextCopper < 0 ? { missing: `${name} is the lowest copper layer, so it has no copper below to take a voltage to.` }
      : samples.length === 0 ? { missing: `${name} and ${r.stackup[nextCopper].name} sit on one mesh plane: the dielectric between them rounds to no cells.` }
        : { to: r.stackup[nextCopper].name, samples };
    const zMm = z[index].bottomMm;
    return { name, zMm, copperK: nearestIndex(mesh.z, zMm), toNextCopper: 'missing' in voltage ? null : voltage.samples, voltage };
  });
  const top = layers[0];
  const topIndex = copperIndices[0];
  const belowTop = copperIndices.length > 1 ? z[copperIndices[1]].bottomMm : 0;
  const dielectric = r.stackup.slice(0, topIndex).reverse().find((l) => l.type === 'dielectric')!;
  const ezZMm = (belowTop + top.zMm) / 2;
  return { copperLayer: top.name, copperZMm: top.zMm, copperK: top.copperK, ezLayer: dielectric.name, ezZMm, ezK: cellContaining(mesh.z, ezZMm), layers };
}

/** Calls each recorder in turn. */
const allOf = (recorders: Array<StepRecorder | undefined>): StepRecorder => ({
  afterStep: (n, sim) => recorders.forEach((r) => r?.afterStep(n, sim)),
});

/** Progress every `every` steps, with the energy fall since its peak (the quantity the energy stop uses). */
function progressRecorder(every: number, report: (step: number, decayDb: number | null) => void): StepRecorder {
  let peak = 0;
  return {
    afterStep(n, sim) {
      if ((n + 1) % every !== 0) return;
      const energy = sim.energy();
      peak = Math.max(peak, energy);
      report(n + 1, peak > 0 && energy > 0 ? 10 * Math.log10(peak / energy) : null);
    },
  };
}

interface Solved {
  runs: PortSamples[];
  solver: string;
  /** Box DFTs, one per run in the order of `runs`, when a far field was asked for. */
  huygensAccumulatorsPerRun: Array<ArrayLike<number>> | null;
  /** The plane DFT of each run whose fields are shown (the first run, or every run), in `layout`. */
  planeAccumulatorsPerRun: Array<ArrayLike<number>>;
  /** The volume DFT of the same runs, or null when it was not asked for. */
  volumeAccumulatorsPerRun: Float32Array[] | null;
}

async function gpuAvailable(): Promise<boolean> {
  const gpu = (globalThis.navigator as Navigator | undefined)?.gpu;
  if (!gpu) return false;
  return (await gpu.requestAdapter({ powerPreference: 'high-performance' })) !== null;
}

/**
 * `work`, or a rejection as soon as `device` is lost. Losing the device is
 * not reported through the work's own promises: a pending buffer map may
 * never settle, which would leave the solve running forever.
 */
export function failOnDeviceLoss<T>(device: Pick<GPUDevice, 'lost'>, work: Promise<T>): Promise<T> {
  const lost = device.lost.then((info): never => {
    throw new Error(`The GPU stopped during the solve (${info.message || info.reason}). Drivers do this when a GPU job runs too long or the laptop switches graphics cards. Solve again, or choose "CPU only".`);
  });
  // destroy() at the end of every solve settles `lost` too; nothing waits on it then.
  lost.catch(() => undefined);
  return Promise.race([work, lost]);
}

async function solveOnGpu(
  model: VoxelModel, exc: ExcitationConfig, control: RunControl, farField: { surface: HuygensSurface; frequenciesHz: number[] } | null,
  excited: number[], layout: PlaneDftLayout, volumeHz: number[], recordedFieldRuns: number, hooks: SolveHooks,
): Promise<Solved> {
  const { Fdtd3D } = await import('../engine/fdtd3d');
  let engine: InstanceType<typeof Fdtd3D>;
  try {
    engine = await Fdtd3D.create(model.grid, control.maxSteps);
  } catch (error) {
    throw new Error(`WebGPU setup failed for this ${model.grid.nx} × ${model.grid.ny} × ${model.grid.nz} grid: ${(error as Error).message}. Choose "CPU only" to solve it on the processor.`);
  }
  // A lost device (driver reset, GPU switch) can leave a readback pending forever; this ends the solve instead.
  const untilLost = <T>(work: Promise<T>) => failOnDeviceLoss(engine.device, work);
  try {
    engine.load(model, exc);
    if (farField) engine.enableHuygensDft(farField.surface, farField.frequenciesHz);
    engine.enablePlaneDft(layout.planesK, layout.frequenciesHz);
    if (volumeHz.length) engine.enableVolumeDft(volumeHz);
    const target = control.stopAtEnergyDecayDb ?? 0;
    const runs: PortSamples[] = [];
    const huygensAccumulatorsPerRun: Float32Array[] | null = farField ? [] : null;
    const planeAccumulatorsPerRun: Array<ArrayLike<number>> = [];
    const volumeAccumulatorsPerRun: Float32Array[] | null = volumeHz.length ? [] : null;
    // The far field needs every run's box; the field plots the first run's fields, or every run's for an array. Each run restarts the DFT sums.
    for (const [n, activePort] of excited.entries()) {
      hooks.onProgress({ run: n, runs: excited.length, step: 0, maxSteps: control.maxSteps, decayDb: null, targetDb: target, stage: 'solving' });
      runs.push(await untilLost(engine.run({ control, activePort,
        onProgress: (step, decayDb) => hooks.onProgress({ run: n, runs: excited.length, step, maxSteps: control.maxSteps, decayDb, targetDb: target, stage: 'solving' }) })));
      if (n === 0 || farField) hooks.onProgress({ run: n, runs: excited.length, step: control.maxSteps, maxSteps: control.maxSteps, decayDb: null, targetDb: target, stage: 'reading-fields' });
      if (huygensAccumulatorsPerRun) huygensAccumulatorsPerRun.push(await untilLost(engine.readHuygensDft()));
      if (n >= recordedFieldRuns) continue;
      planeAccumulatorsPerRun.push(await untilLost(engine.readPlaneDft()));
      if (volumeAccumulatorsPerRun) {
        volumeAccumulatorsPerRun.push(await untilLost(engine.readVolumeDft()));
        // The runs after the recorded ones need not pay for the whole-grid DFT.
        if (n + 1 === recordedFieldRuns) engine.disableVolumeDft();
      }
    }
    return { runs, solver: `WebGPU, ${engine.adapterName}`, huygensAccumulatorsPerRun, planeAccumulatorsPerRun, volumeAccumulatorsPerRun };
  } finally {
    engine.destroy();
    engine.device.destroy();
  }
}

function solveOnCpu(
  model: VoxelModel, exc: ExcitationConfig, control: RunControl, farField: { surface: HuygensSurface; frequenciesHz: number[] } | null,
  excited: number[], layout: PlaneDftLayout, volumeHz: number[], recordedFieldRuns: number, hooks: SolveHooks,
): Solved {
  const dt = timestepSec(model.grid);
  // One far-field recorder per run: a recorder's sums never reset.
  const huygensPerRun = farField ? excited.map(() => new HuygensDftRecorder(farField.surface, farField.frequenciesHz, dt)) : null;
  // The field plots show the first excited port's run, or every run's for an array; one recorder per run they show.
  const planeDftPerRun = Array.from({ length: recordedFieldRuns }, () => new PlaneDftRecorder(model.grid, layout.planesK, layout.frequenciesHz, dt));
  const volumeDftPerRun = volumeHz.length ? Array.from({ length: recordedFieldRuns }, () => new VolumeDftRecorder(model.grid, volumeHz, dt)) : null;
  const solver = new CpuFdtd(model);
  const target = control.stopAtEnergyDecayDb ?? 0;
  const runs = excited.map((activePort, n) => {
    const progress = progressRecorder(control.energyCheckEverySteps, (step, decayDb) =>
      hooks.onProgress({ run: n, runs: excited.length, step, maxSteps: control.maxSteps, decayDb, targetDb: target, stage: 'solving' }));
    return solver.run(exc, control, allOf([progress, huygensPerRun?.[n], planeDftPerRun[n], volumeDftPerRun?.[n]]), activePort);
  });
  return {
    runs, solver: 'CPU reference solver', huygensAccumulatorsPerRun: huygensPerRun?.map((recorder) => recorder.accumulators) ?? null,
    planeAccumulatorsPerRun: planeDftPerRun.map((recorder) => recorder.accumulators),
    volumeAccumulatorsPerRun: volumeDftPerRun?.map((recorder) => recorder.accumulators) ?? null,
  };
}

/**
 * Coax ports (SMA edge connectors, coax probes), mixed with any lumped ports:
 * one CPU run per excited port and a calibration run per coax line
 * (coax_feed.ts solvePorts). S is referred to each port's reference
 * impedance; the field maps come from the first run.
 */
async function solveCoaxOnCpu(
  model: VoxelModel, coaxPorts: readonly CoaxPort[], z0: number[], excited: number[], exc: ExcitationConfig, control: RunControl,
  layout: PlaneDftLayout, volumeHz: number[], hooks: SolveHooks,
): Promise<{ runs: Array<Omit<RunSummary, 'portId'>>; s: ScatteringResult; lineImpedanceOhm: Array<number | null>; planeAccumulators: Float64Array; volumeAccumulators: Float32Array | null }> {
  const dt = timestepSec(model.grid);
  const planeDft = new PlaneDftRecorder(model.grid, layout.planesK, layout.frequenciesHz, dt);
  const volumeDft = volumeHz.length ? new VolumeDftRecorder(model.grid, volumeHz, dt) : undefined;
  // Progress covers every run, the calibration runs (one per coax port, after the board runs) included.
  const solved = await solvePorts(model, coaxPorts, z0, excited, exc, control, {
    recorder: allOf([planeDft, volumeDft]),
    onProgress: (run, runs, step, decayDb) =>
      hooks.onProgress({ run, runs, step, maxSteps: control.maxSteps, decayDb, targetDb: control.stopAtEnergyDecayDb ?? 0, stage: 'solving' }),
  });
  return {
    runs: solved.runs.map((run) => ({
      steps: run.steps, energyDecayDb: run.energyDecayDb, stoppedOnEnergy: run.stoppedOnEnergy,
      spectrum: spectrumFromScattering(solved.scattering, run.activePort, z0[run.activePort]),
    })),
    s: solved.scattering,
    lineImpedanceOhm: solved.lineImpedanceOhm,
    planeAccumulators: planeDft.accumulators,
    volumeAccumulators: volumeDft?.accumulators ?? null,
  };
}

/** Z_in and |S_jj| in dB at port j, from the diagonal of S: Z = z0 (1 + S) / (1 - S). */
export function spectrumFromScattering(s: ScatteringResult, j: number, z0: number): Spectrum {
  const n = s.fGHz.length;
  const out = { fGHz: s.fGHz, zRe: new Float64Array(n), zIm: new Float64Array(n), s11Db: new Float64Array(n) };
  for (let m = 0; m < n; m++) {
    const [sr, si] = [s.re[j][j]![m], s.im[j][j]![m]];
    const den = (1 - sr) ** 2 + si * si;
    out.zRe[m] = (z0 * (1 - sr * sr - si * si)) / den;
    out.zIm[m] = (z0 * 2 * si) / den;
    out.s11Db[m] = s11FromZ(out.zRe[m], out.zIm[m], z0);
  }
  return out;
}

/** The field maps of the first run, labeled with `shownDrive`; the volume keeps every recorded run's DFT, the first weighted 1. */
function fieldMaps(
  model: VoxelModel, planes: ReturnType<typeof monitorPlanes>, firstRunPlanes: FieldPlanes[],
  volumeAccumulatorsPerRun: Float32Array[] | null, volumeHz: number[], fieldVolume: boolean, recordedFieldRuns: number, shownDrive: string | null,
  units: FieldMaps['units'],
): FieldMaps {
  const pml = model.cpml.faces;
  const volume: FieldVolume | null = volumeAccumulatorsPerRun && {
    zMm: model.mesh.z, pmlZ: { low: pml.zLow, high: pml.zHigh }, frequencies: volumeHz.length,
    accumulatorsPerRun: volumeAccumulatorsPerRun,
    weightsPerRun: volumeAccumulatorsPerRun.map((_, run) => volumeHz.map((): Complex => (run === 0 ? [1, 0] : [0, 0]))),
  };
  const masks = new Map(planes.layers.map((layer) => [layer.name, copperMask(model, layer.copperK)]));
  const layers = planes.layers.map((layer): CopperLayerMap => {
    const own = masks.get(layer.name)!;
    if ('missing' in layer.voltage) return { name: layer.name, copperMask: own, voltageTo: layer.voltage };
    const below = masks.get(layer.voltage.to)!;
    return { name: layer.name, copperMask: own, voltageTo: { layer: layer.voltage.to, mask: own.map((on, n) => on & below[n]) } };
  });
  return {
    xMm: model.mesh.x, yMm: model.mesh.y,
    pml: { xLow: pml.xLow, xHigh: pml.xHigh, yLow: pml.yLow, yHigh: pml.yHigh },
    ezLayer: planes.ezLayer, ezZMm: planes.ezZMm, copperLayer: planes.copperLayer, copperZMm: planes.copperZMm,
    copperMask: layers[0].copperMask,
    layers,
    units,
    arrayDrive: false,
    planes: firstRunPlanes,
    volume,
    volumeSkipped: fieldVolume ? volumeSkippedReason(model.grid, firstRunPlanes.length, volumeHz.length, recordedFieldRuns)
      : 'Cuts record E and H everywhere in the box, which slows the solve, so they are recorded only when Cut is on as the solve starts.',
    volumeAsked: fieldVolume,
    shownDrive,
  };
}

/** Why cuts are missing at some or all field frequencies, in the words the model view shows; null when every frequency has them. */
function volumeSkippedReason(grid: { nx: number; ny: number; nz: number }, frequencies: number, kept: number, runs: number): string | null {
  if (kept === frequencies) return null;
  const perFrequencyMiB = volumeDftBytes(grid, 1) / 2 ** 20;
  const budgetMiB = volumeBudgetPerRun(runs) / 2 ** 20;
  const keptFor = runs === 1 ? 'kept for them' : `kept for each of the ${runs} ports' runs`;
  return `Cuts through the box need ${perFrequencyMiB.toFixed(0)} MiB per frequency on this ${grid.nx} × ${grid.ny} × ${grid.nz} grid, ` +
    `over the ${budgetMiB.toFixed(0)} MiB ${keptFor}, so ${kept === 0 ? 'none were kept' : `only the first ${kept === 1 ? 'frequency has' : `${kept} frequencies have`} them`}.`;
}

/** An E edge (flat index) on copper: it carries no curl (PEC, or a lossy sheet). */
const isMetalEdge = (model: VoxelModel, index: number) => model.eCurl[index] === 0;

/** Nodes of plane k that touch a copper edge. */
function copperMask(model: VoxelModel, k: number): Uint8Array {
  const { nx, ny, nz } = model.grid;
  const N = nx * ny * nz;
  const mask = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const cell = i + nx * (j + ny * k);
    const edges = [cell, N + cell, i > 0 ? cell - 1 : -1, j > 0 ? N + cell - nx : -1];
    if (edges.some((e) => e >= 0 && isMetalEdge(model, e))) mask[i + nx * j] = 1;
  }
  return mask;
}

type PointMm = { xMm: number; yMm: number };

/**
 * Whether the copper on node plane k joins two points (mm): a walk along the
 * plane's copper Ex and Ey edges from the nodes within a cell of the first
 * reaches a node within a cell of the second. A bridge (a lumped part on the
 * layer, from one end to the other) carries the walk across its gap.
 */
export function copperJoins(model: VoxelModel, k: number, from: PointMm, to: PointMm, bridges: Array<[PointMm, PointMm]>): boolean {
  const { nx, ny, nz } = model.grid;
  const N = nx * ny * nz;
  const node = (i: number, j: number) => i + nx * j;
  const edge = (i: number, j: number) => i + nx * (j + ny * k);
  // The copper edges at each node: Ex to i + 1 and from i - 1, Ey to j + 1 and from j - 1.
  const neighbours = (i: number, j: number) => {
    const out: Array<[number, number]> = [];
    if (i + 1 < nx && isMetalEdge(model, edge(i, j))) out.push([i + 1, j]);
    if (i > 0 && isMetalEdge(model, edge(i - 1, j))) out.push([i - 1, j]);
    if (j + 1 < ny && isMetalEdge(model, N + edge(i, j))) out.push([i, j + 1]);
    if (j > 0 && isMetalEdge(model, N + edge(i, j - 1))) out.push([i, j - 1]);
    return out;
  };
  // A port's node may sit on the copper's edge, or a cell off it: start from every copper node within a cell.
  const copperNodesNear = (p: PointMm) => {
    const [i0, j0] = [nearestIndex(model.mesh.x, p.xMm), nearestIndex(model.mesh.y, p.yMm)];
    const near: Array<[number, number]> = [];
    for (let j = Math.max(0, j0 - 1); j <= Math.min(ny - 1, j0 + 1); j++) {
      for (let i = Math.max(0, i0 - 1); i <= Math.min(nx - 1, i0 + 1); i++) if (neighbours(i, j).length) near.push([i, j]);
    }
    return near;
  };
  const targets = new Set(copperNodesNear(to).map(([i, j]) => node(i, j)));
  // Each bridge end's copper nodes lead to the other end's.
  const acrossBridge = new Map<number, Array<[number, number]>>();
  for (const [a, b] of bridges) {
    const [nearA, nearB] = [copperNodesNear(a), copperNodesNear(b)];
    nearA.forEach(([i, j]) => acrossBridge.set(node(i, j), [...(acrossBridge.get(node(i, j)) ?? []), ...nearB]));
    nearB.forEach(([i, j]) => acrossBridge.set(node(i, j), [...(acrossBridge.get(node(i, j)) ?? []), ...nearA]));
  }
  const seen = new Uint8Array(nx * ny);
  const queue = copperNodesNear(from);
  queue.forEach(([i, j]) => (seen[node(i, j)] = 1));
  while (queue.length) {
    const [i, j] = queue.pop()!;
    if (targets.has(node(i, j))) return true;
    for (const [a, b] of [...neighbours(i, j), ...(acrossBridge.get(node(i, j)) ?? [])]) {
      if (seen[node(a, b)]) continue;
      seen[node(a, b)] = 1;
      queue.push([a, b]);
    }
  }
  return false;
}

/** The ends of every lumped part placed along a copper layer, as bridges for copperJoins. */
function layerPartsOn(r: ResolvedProject, layer: string): Array<[PointMm, PointMm]> {
  return r.components.flatMap(({ place }) => {
    if (place.kind !== 'layer' || place.layer !== layer) return [];
    const at = (alongMm: number): PointMm => (place.axis === 0 ? { xMm: alongMm, yMm: place.acrossMm } : { xMm: place.acrossMm, yMm: alongMm });
    return [[at(place.fromMm), at(place.toMm)]];
  });
}

/**
 * The node plane of each near-field scan height (mm above the top copper),
 * checked against where the solver's fields are free-space fields: above the
 * copper and below the PML on top.
 */
export function nearFieldPlanes(heightsMm: readonly number[], model: VoxelModel, copperK: number): Array<{ heightMm: number; k: number; meshHeightMm: number }> {
  const z = model.mesh.z;
  const lastClean = model.grid.nz - model.cpml.faces.zHigh - 2;
  const planes = heightsMm.map((heightMm) => {
    const k = nearestIndex(z, z[copperK] + heightMm);
    const meshHeightMm = z[k] - z[copperK];
    if (k <= copperK) throw new Error(`The near-field scan at ${heightMm} mm is closer to the copper than one cell (${(z[copperK + 1] - z[copperK]).toPrecision(2)} mm). Scan higher.`);
    if (k > lastClean) {
      throw new Error(`The near-field scan at ${heightMm} mm is above the free air of the solve box (up to ${(z[lastClean] - z[copperK]).toFixed(1)} mm over the copper). ` +
        'Raise mesh.air_margin_cells.above, or scan lower.');
    }
    if (!airAround(model, k)) {
      throw new Error(`The near-field scan at ${heightMm} mm lies in or next to a dielectric or metal above the copper (a solder mask, say). ` +
        'Scan higher, where there is only air within a cell of the plane.');
    }
    return { heightMm, k, meshHeightMm };
  });
  for (let n = 1; n < planes.length; n++) {
    const same = planes.find((p, m) => m < n && p.k === planes[n].k);
    if (same) throw new Error(`The near-field scans at ${same.heightMm} and ${planes[n].heightMm} mm land on the same mesh plane (${planes[n].meshHeightMm.toFixed(2)} mm). Drop one.`);
  }
  return planes;
}

/**
 * True when every E edge the scan at node plane k reads is plain air: Ex and Ey
 * on the plane, and Ez in the cells below and above it, which it interpolates
 * between (across a dielectric surface that would be wrong).
 */
function airAround(model: VoxelModel, k: number): boolean {
  const { nx, ny, nz, courant } = model.grid;
  const N = nx * ny * nz;
  const airCurl = Math.fround(courant);
  const edges: Array<[component: number, plane: number]> = [[0, k], [1, k], [2, k - 1], [2, k]];
  for (const [component, plane] of edges) {
    for (let c = 0; c < nx * ny; c++) {
      const index = component * N + plane * nx * ny + c;
      if (model.eDecay[index] !== 1 || model.eCurl[index] !== airCurl) return false;
    }
  }
  return true;
}

/** One-port S11 as a ScatteringResult, from Z_in. */
function oneportScattering(spec: Spectrum, z0: number): ScatteringResult {
  const re = new Float64Array(spec.fGHz.length);
  const im = new Float64Array(spec.fGHz.length);
  spec.fGHz.forEach((_, m) => {
    const [zr, zi] = [spec.zRe[m], spec.zIm[m]];
    if (!Number.isFinite(zr) || !Number.isFinite(zi)) {
      re[m] = 1;
      return;
    }
    const den = (zr + z0) ** 2 + zi * zi;
    re[m] = ((zr - z0) * (zr + z0) + zi * zi) / den;
    im[m] = (2 * zi * z0) / den;
  });
  return { fGHz: spec.fGHz, re: [[re]], im: [[im]], method: 'full', maxPassiveIncidentRatio: 0 };
}

/** The warning for a run that hit max_steps before the field fell as far as asked. */
function notRungDown(run: RunSummary, multiport: boolean, stop: { energy_decay_db: number; max_steps: number }, steps: number): string {
  const which = multiport ? `Port ${run.portId}: ` : '';
  const fell = Number.isFinite(run.energyDecayDb) ? `the field fell ${run.energyDecayDb.toFixed(1)} dB` : 'no energy check ran';
  const text = `${which}${fell} of the ${stop.energy_decay_db} dB asked for within ${steps} steps${steps === stop.max_steps ? '' : ` (analysis.stop.max_steps ${stop.max_steps}, grown for the locally refined mesh's shorter time step)`}, so the results are approximate. Raise analysis.stop.max_steps.`;
  return text[0].toUpperCase() + text.slice(1);
}

/**
 * The solve and its self-check (verify/accuracy.ts). "check" adds one finer
 * mesh; "refine" up to two, until S and the resonance settle. Either way the
 * result is the finest mesh's.
 */
export async function solveWorkbenchProject(projectText: string, choice: SolverChoice, hooks: SolveHooks, accuracy: AccuracyMode, fieldVolume = false): Promise<WorkbenchResult> {
  // A mesh check solves several meshes and shows the finest, which is not known in advance: no level records cuts.
  const baseline = await solveOnce(projectText, choice, hooks, fieldVolume && accuracy === 'off');
  // Off still runs the checks on this one solve (passivity, reciprocity, validated range): only the finer meshes are skipped.
  const json = JSON.parse(projectText);
  const levelOf = (r: WorkbenchResult) => ({ s: r.s, cells: r.grid.nx * r.grid.ny * r.grid.nz, hMm: r.grid.boardCellMm, runs: r.runs, result: r });
  const solveLevel = async (levelJson: Record<string, any>, scale: number) => {
    const levelHooks: SolveHooks = { onStart: () => undefined, onProgress: (p) => hooks.onProgress({ ...p, meshScale: scale }) };
    return levelOf(await solveOnce(JSON.stringify(levelJson), choice, levelHooks, false));
  };
  const { report, finest } = await assessAccuracy(json, levelOf(baseline), solveLevel, resolveProject(parseProject(json)), { mode: accuracy, tolerance: DEFAULT_DELTA_S });
  // De-embedded with kits on the finest level's mesh (its project text, before the line below replaces it).
  const r = await deembedResult(finest.result, choice, hooks);
  // The finest level's numbers, under the project as the user wrote it, so staleness checks still match.
  const fields = r.fields && fieldVolume && accuracy !== 'off'
    ? { ...r.fields, volumeAsked: true, volumeSkipped: 'Cuts are recorded only with Mesh check off: the check solves several meshes and keeps the finest.' }
    : r.fields;
  return { ...r, fields, projectName: baseline.projectName, projectText, accuracy: report, warnings: [...r.warnings, ...report.warnings] };
}

/**
 * The ports that ask for it (ports[].deembed) removed with their feeds, as
 * noburf solve does: each feed's kit is solved like the project, then its
 * error box is taken out of S, and the runs' Z follow the new S.
 */
async function deembedResult(r: WorkbenchResult, choice: SolverChoice, hooks: SolveHooks): Promise<WorkbenchResult> {
  const project = parseProject(JSON.parse(r.projectText));
  if (!resolveProject(project).ports.some((p) => p.deembedMm !== null)) return r;
  const kitHooks: SolveHooks = { onStart: () => undefined, onProgress: hooks.onProgress };
  const kitWarnings: string[] = [];
  const solveKit: KitSolver = async (kit) => {
    const solved = await solveOnce(JSON.stringify(kit), choice, kitHooks, false);
    kitWarnings.push(...solved.warnings.map((w) => `Calibration kit ${kit.name}: ${w}`));
    return solved.s;
  };
  const done = await deembedProject(project, r.s, solveKit);
  return {
    ...r,
    s: done.s,
    runs: r.runs.map((run, n) => ({ ...run, spectrum: spectrumFromScattering(done.s, r.excited[n], r.z0[r.excited[n]]) })),
    deembedding: done.ports,
    warnings: [...r.warnings, ...done.warnings, ...kitWarnings],
  };
}

async function solveOnce(projectText: string, choice: SolverChoice, hooks: SolveHooks, fieldVolume: boolean): Promise<WorkbenchResult> {
  const project = parseProject(JSON.parse(projectText));
  const resolved = resolveProject(project);
  // De-embedding's refusals come before the solve, not after it.
  checkDeembedding(project);
  const { model, warnings, coaxPorts } = rasterise(project);
  const portIds = project.ports.map((p) => p.id);
  const z0 = project.ports.map((p) => p.reference_impedance_ohm);
  const multiport = portIds.length > 1;
  const coax = coaxPorts.length > 0;
  // With a coax port, S is renormalised from the coax line to each port's reference impedance, which needs every port excited.
  const excited = coax && multiport ? portIds.map((_, n) => n) : resolved.excite;
  if (excited.length > resolved.excite.length) warnings.push('Every port is excited: with a coax port, S is renormalized from the meshed coax to the reference impedance, which takes a run from each port.');
  // One value for all ports, so the Touchstone file's single R and the line views stay right.
  if (multiport && excited.length === portIds.length && new Set(z0).size > 1) {
    throw new Error(`The ports have different reference impedances (${z0.join(', ')} Ω). The S-matrix needs one value for all of them.`);
  }
  const farFieldGhz = project.outputs.far_field_ghz ?? [];

  const a = project.analysis;
  const exc: ExcitationConfig = { fMinGHz: a.f_min_ghz, fMaxGHz: a.f_max_ghz, nFreq: a.n_freq, z0: z0[excited[0]] };
  const control: RunControl = projectRunControl(a.stop, model.grid);
  const farField = farFieldGhz.length
    ? { surface: huygensSurface(model, huygensBoxInsidePml(model)), frequenciesHz: farFieldGhz.map((f) => f * 1e9) }
    : null;
  const allPlanes = monitorPlanes(resolved, model.mesh);
  const fieldHz = fieldFrequenciesGHz(project).map((f) => f * 1e9);
  // Every copper layer's maps cost planes on every step; on a large multilayer grid keep the top layer's alone rather than fail on the GPU's binding limit.
  const planeBytes = (m: MonitorPlanes) => 4 * planeDftLength({ nx: model.grid.nx, ny: model.grid.ny, planesK: planeDftRequest(m), frequenciesHz: fieldHz });
  const topOnly = { ...allPlanes, layers: allPlanes.layers.slice(0, 1) };
  const planes = planeBytes(allPlanes) > VOLUME_BUDGET_BYTES && planeBytes(topOnly) <= VOLUME_BUDGET_BYTES ? topOnly : allPlanes;
  if (planes === topOnly && allPlanes.layers.length > 1) {
    warnings.push(`The Current and Voltage maps cover ${planes.copperLayer} only: every copper layer's maps would take ${(planeBytes(allPlanes) / 2 ** 20).toFixed(0)} MiB ` +
      `on this ${model.grid.nx} × ${model.grid.ny} grid, over the ${VOLUME_BUDGET_BYTES / 2 ** 20} MiB kept for them. Fewer field frequencies (outputs) or a coarser board mesh brings them back.`);
  }
  const portsJoinedByCopper = resolved.ports.length === 2 && resolved.ports.every((p) => p.between.includes(planes.copperLayer))
    ? copperJoins(model, planes.copperK, resolved.ports[0], resolved.ports[1], layerPartsOn(resolved, planes.copperLayer))
    : null;
  const scans = nearFieldPlanes(project.outputs.near_field_mm ?? [], model, planes.copperK);
  const layout: PlaneDftLayout = {
    nx: model.grid.nx, ny: model.grid.ny, frequenciesHz: fieldHz,
    planesK: [...new Set([...planeDftRequest(planes), ...scans.flatMap((scan) => scanPlanesK(scan.k))])],
  };

  // An array far field sums every run with the drives; the field views do the same, so they show what the far field shows.
  const fieldsOfEveryRun = multiport && farField !== null;
  const recordedFieldRuns = fieldsOfEveryRun ? excited.length : 1;
  const volumeHz = fieldVolume ? layout.frequenciesHz.slice(0, volumeFrequencies(model.grid, layout.frequenciesHz.length, recordedFieldRuns)) : [];

  // Coax ports run on the CPU only (coax_feed.ts).
  const useGpu = !coax && choice === 'auto' && (await gpuAvailable());
  const grid = {
    nx: model.grid.nx, ny: model.grid.ny, nz: model.grid.nz,
    smallestCellMm: smallestCell(model.mesh), largestCellMm: largestCell(model.mesh), boardCellMm: boardCellSizeMm(model.mesh, resolved),
  };
  const startWarnings = [...warnings];
  if (choice === 'auto' && !coax && !useGpu) {
    startWarnings.push('This browser has no WebGPU adapter, so the solve runs on the CPU, which is much slower. Chrome or Edge with hardware acceleration on uses the GPU.');
  }
  hooks.onStart({ solver: useGpu ? 'WebGPU' : 'CPU', ...grid, runs: excited.length, maxSteps: control.maxSteps, warnings: startWarnings });

  const firstRunDrive = multiport ? `port ${portIds[excited[0]]} driven, the others loaded` : null;

  const t0 = performance.now();
  if (coax) {
    if (farField) throw new Error('The far field is not computed with an SMA connector or coax probe yet. Remove outputs.far_field_ghz, or use lumped ports.');
    if (scans.length) throw new Error('The near-field scan is not computed with an SMA connector or coax probe yet. Remove outputs.near_field_mm, or use lumped ports.');
    const solved = await solveCoaxOnCpu(model, coaxPorts, z0, excited, exc, control, layout, volumeHz, hooks);
    const solveMs = performance.now() - t0;
    const runs: RunSummary[] = solved.runs.map((run, n) => ({ portId: portIds[excited[n]], ...run }));
    runs.forEach((run) => run.stoppedOnEnergy || warnings.push(notRungDown(run, multiport, a.stop, control.maxSteps)));
    const lines = solved.lineImpedanceOhm.flatMap((z, n) => (z === null ? [] : [`${portIds[n]} ${z.toFixed(1)} Ω`]));
    return {
      projectName: project.name, projectText, zinGHz: project.outputs.zin_at_ghz,
      ports: resolved.ports.map((p) => ({ id: p.id, xMm: p.xMm, yMm: p.yMm, between: p.between })),
      solver: `CPU reference solver. S at the connector flanges, renormalized from the meshed coax (${lines.join(', ')}) to each port's reference impedance`, solveMs, grid,
      portIds, z0, excited, runs, s: solved.s, farField: null,
      fields: fieldMaps(model, planes, fieldPlanesFromDft(solved.planeAccumulators, layout, planes), solved.volumeAccumulators && [solved.volumeAccumulators], volumeHz, fieldVolume, 1, firstRunDrive, { missing: 'a coax-fed solve carries no units' }),
      nearField: null, fieldRuns: null, portsJoinedByCopper, accuracy: null, deembedding: null, warnings,
    };
  }
  const solved = useGpu
    ? await solveOnGpu(model, exc, control, farField, excited, layout, volumeHz, recordedFieldRuns, hooks)
    : solveOnCpu(model, exc, control, farField, excited, layout, volumeHz, recordedFieldRuns, hooks);
  const solveMs = performance.now() - t0;
  const dt = timestepSec(model.grid);

  const runs: RunSummary[] = solved.runs.map((run, n) => ({
    portId: portIds[excited[n]],
    steps: run.v.length,
    energyDecayDb: run.energyDecayDb,
    stoppedOnEnergy: run.stoppedOnEnergy,
    spectrum: portSpectrum(run, { ...exc, z0: z0[excited[n]] }),
  }));
  runs.forEach((run) => run.stoppedOnEnergy || warnings.push(notRungDown(run, multiport, a.stop, control.maxSteps)));
  const s = multiport
    ? scatteringMatrix(solved.runs.map((r, n) => ({ activePort: excited[n], samples: r })), z0, exc)
    : oneportScattering(runs[0].spectrum, z0[0]);

  let farFieldOut: WorkbenchResult['farField'] = null;
  if (farField) {
    const accumulatorsPerRun = solved.huygensAccumulatorsPerRun;
    if (!accumulatorsPerRun) throw new Error('internal: a far field was asked for but the solver returned no box DFT');
    hooks.onProgress({ run: 0, runs: excited.length, step: control.maxSteps, maxSteps: control.maxSteps, decayDb: null, targetDb: control.stopAtEnergyDecayDb ?? 0, stage: 'far-field' });
    const caveat = !solved.runs.every((run) => run.stoppedOnEnergy)
      ? `${multiport ? 'A port\'s run' : 'The run'} stopped before the field rang down, so efficiency and gain are approximate. The pattern shape is less affected.`
      : a.stop.energy_decay_db < EFFICIENCY_ENERGY_DECAY_DB
        ? `The solve stops at ${a.stop.energy_decay_db} dB energy decay, so efficiency and gain can be off by a few percent on a poorly matched antenna. Stop at ${EFFICIENCY_ENERGY_DECAY_DB} dB for about ±0.5 %.`
        : null;
    if (multiport) {
      const drives = arrayPortDrives(project);
      const array = prepareArray({
        ...farField, exc, referenceImpedancesOhm: z0,
        runs: solved.runs.map((samples, run) => ({ port: excited[run], accumulators: accumulatorsPerRun[run], samples })),
      });
      farFieldOut = { entries: arrayFarFieldEntries(array, drives), caveat, arrayDrives: drivenPorts(project, drives), array };
    } else {
      // One frequency's box currents at a time: they are megabytes each, and only the 3 m and 10 m fields need them.
      const entries = nearToFarField({ ...farField, accumulators: accumulatorsPerRun[0], samples: solved.runs[0], exc }).map((result, n) =>
        farFieldEntry(result, boxSources(farField.surface, accumulatorsPerRun[0], farField.frequenciesHz, n, exc, dt, solved.runs[0].v.length)));
      farFieldOut = { entries, caveat, arrayDrives: null, array: null };
    }
  }

  // Each recorded run's field views; scans are per volt of the run's own source.
  const sourcesPerRun = solved.planeAccumulatorsPerRun.map((_, run) => layout.frequenciesHz.map((frequencyHz) => sourcePhasor(exc, dt, solved.runs[run].v.length, frequencyHz)));
  const fieldRunsRecorded = solved.planeAccumulatorsPerRun.map((accumulators, run): FieldRun => ({
    port: excited[run],
    firstSourceOverOwn: sourcesPerRun[run].map((own, frequency) => divide(sourcesPerRun[0][frequency], own)),
    planes: fieldPlanesFromDft(accumulators, layout, planes),
    nearField: scans.length === 0 ? null : scans.map(({ k, heightMm, meshHeightMm }): NearFieldScan => ({
      heightMm, meshHeightMm, planes: layout.frequenciesHz.map((_, frequencyIndex) => scanPlane({
        accumulators, layout, frequencyIndex, k, mesh: model.mesh, dRefMm: model.grid.dxMm, dtSec: dt, source: sourcesPerRun[run][frequencyIndex],
      })),
    })),
  }));
  const firstRun = fieldRunsRecorded[0];
  // An array's views sum every run, each port's source behind its own reference resistance.
  const units: FieldMaps['units'] = fieldsOfEveryRun && new Set(excited.map((port) => z0[port])).size > 1
    ? { missing: 'the driven ports have different reference impedances, so no one drive power fits them all' }
    : { dRefMm: model.grid.dxMm, referenceOhm: z0[excited[0]], sourcePerFrequency: sourcesPerRun[0] };
  const firstRunFields = fieldMaps(model, planes, firstRun.planes, solved.volumeAccumulatorsPerRun, volumeHz, fieldVolume, recordedFieldRuns, firstRunDrive, units);
  const views = fieldsOfEveryRun
    ? drivenFieldViews(firstRunFields, fieldRunsRecorded, arrayPortDrives(project), portIds)
    : { fields: firstRunFields, nearField: firstRun.nearField };
  return {
    projectName: project.name, projectText, zinGHz: project.outputs.zin_at_ghz,
    ports: resolved.ports.map((p) => ({ id: p.id, xMm: p.xMm, yMm: p.yMm, between: p.between })), solver: solved.solver, solveMs, grid,
    portIds, z0, excited, runs, s, farField: farFieldOut, ...views, fieldRuns: fieldsOfEveryRun ? fieldRunsRecorded : null, portsJoinedByCopper,
    accuracy: null, deembedding: null, warnings,
  };
}

