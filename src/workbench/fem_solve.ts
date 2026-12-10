/**
 * A workbench solve with the driven 3D FEM (src/fem/project_driven.ts), in
 * the solve worker: the same solveProjectFem and Touchstone file as
 * `noburf fem`, shaped as a WorkbenchResult so the S-parameter, Smith and
 * impedance views show it like an FDTD solve. The factor's large dense
 * updates run on WebGPU when the page is cross-origin isolated and has an
 * adapter (fem_browser/device.ts); otherwise the factor runs on this
 * worker's one CPU thread, and the start message says so.
 */
import { parseProject, type Project } from '../project/schema';
import { resolveProject } from '../project/resolve';
import { defaultSizing, meshOptionsFor, solveProjectFem, StartingMeshTooLargeError, type AdaptiveOptions, type FemProjectResult, type FemSizing } from '../fem/project_driven';
import { MemoryLimitError, OUT_OF_CORE_CHUNK_ENTRIES, SupernodalLdl, type SupernodalOptions } from '../fem/supernodal';
import type { ChunkStorage } from '../fem/chunk_store';
import type { Csc } from '../fem/sparse';
import { femReport, femScattering, touchstoneImpedanceProblem } from '../fem_report';
import { passivityCheck, reciprocityCheck, type CheckResult } from '../verify/checks';
import { DEFAULT_DELTA_S } from '../shared/accuracy_defaults';
import { spectrumFromScattering, type FemSummary, type SolveHooks, type SolverChoice, type WorkbenchResult } from './solve';

/** Element order: second order reaches a given accuracy with far fewer unknowns on these boards (docs/fem-driven.md). */
export const WORKBENCH_FEM_ORDER = 2;
/** Refinement stops before a pass would pass this many unknowns: the 5.8 GHz patch's first pass is about 244k. */
export const WORKBENCH_FEM_MAX_UNKNOWNS = 450_000;
/** The factor's memory budget, GiB. Browsers cannot read free RAM, so this is a fixed, modest default (fem-large.html lets you change it). */
export const WORKBENCH_FEM_MEMORY_GIB = 2;
/** With the factor kept in the browser's file storage, this much of it stays in memory, GiB (the laptop run in docs/workbench.md used the same). */
export const WORKBENCH_FEM_RESIDENT_GIB = 0.75;

/**
 * What the FEM path cannot take from a project the FDTD path can, as one
 * sentence each, before anything is meshed. The mesher refuses the rest
 * (tet_mesh.ts assertSupported: coax feeds, solid copper, wide components).
 */
export function femRefusals(project: Project): string[] {
  const refusals: string[] = [];
  const deembedded = project.ports.filter((p) => 'deembed' in p && p.deembed !== undefined).map((p) => p.id);
  if (deembedded.length) refusals.push(`Port${deembedded.length > 1 ? 's' : ''} ${deembedded.join(', ')} ask${deembedded.length > 1 ? '' : 's'} for de-embedding, which runs with FDTD only. Remove ports[].deembed or solve with FDTD.`);
  const impedances = touchstoneImpedanceProblem(project);
  if (impedances) refusals.push(`${impedances[0].toUpperCase()}${impedances.slice(1).replace(' ohm)', ' Ω)')}.`);
  return refusals;
}

/** What FDTD would give that this FEM solve does not, as notes for the results. */
export function femSkippedOutputs(project: Project): string[] {
  const skipped: string[] = [];
  if (project.outputs.far_field_ghz?.length) skipped.push('The far field (outputs.far_field_ghz) comes from FDTD only, so the Far field tab stays empty. Solve with FDTD for gain and patterns.');
  if (project.outputs.near_field_mm?.length) skipped.push('Near-field scans (outputs.near_field_mm) come from FDTD only. Solve with FDTD for them.');
  return skipped;
}

/** The workbench's FEM summary of a solve. */
export function femSummary(result: FemProjectResult, order: 1 | 2, factorDevice: string, deltaS: number): Omit<FemSummary, 'physics' | 'touchstone'> {
  return {
    order,
    factorDevice,
    deltaS,
    converged: result.converged,
    unknowns: result.mesh.unknowns,
    tets: result.mesh.tets,
    passes: result.passes.map((p) => ({ unknowns: p.unknowns, deltaS: p.deltaS })),
    checks: result.checks.map((c) => ({ fGHz: c.fHz / 1e9, deltaS: c.deltaS })),
    sweepSolves: result.sweep.samples.length,
    sweepConverged: result.sweep.converged,
    notes: result.notes.filter((note) => !note.startsWith('not converged')),
  };
}

/**
 * Why the first FEM mesh is too big for the tab, and what to change. The
 * absorbing layers are sized from the band's lowest frequency, so a band that
 * starts low makes them thick: their size is stated so the user can see it.
 */
export function tooLargeText(project: Project, error: StartingMeshTooLargeError | MemoryLimitError, sizing: FemSizing): string {
  const options = meshOptionsFor(project, resolveProject(project), sizing);
  const pml = Math.max(...Object.values(options.pmlThicknessMm ?? {}));
  const layers = pml > 0
    ? ` The absorbing layers around it are ${pml.toFixed(0)} mm thick: their thickness is a fraction of the wavelength at the band's lowest frequency (${project.analysis.f_min_ghz} GHz), so a band that starts higher makes them thinner.`
    : '';
  const mb = (bytes: number, round: (x: number) => number) => `${round(bytes / 1024 ** 2).toLocaleString('en-US')} MB`;
  const cli = 'Solve it with FDTD, or with noburf fem on a computer with more memory';
  if (error instanceof MemoryLimitError) {
    return `This board's first FEM mesh has a factorization that needs ${mb(error.bytesNeeded, Math.ceil)} stored in float32, more than the ${mb(error.bytesAllowed, Math.round)} the app gives it in a browser tab.${layers} ${cli}, with --float32-factor and a --memory-gb above that (docs/fem-driven.md).`;
  }
  // Too many tetrahedra to number is the same JavaScript limit in Node, so only a smaller mesh helps.
  if (error.unknowns === null) return `This board's first FEM mesh has ${error.tets.toLocaleString('en-US')} tetrahedra, too many for the solver to number; the app solves up to ${error.limit.toLocaleString('en-US')} unknowns in a browser tab.${layers} Solve it with FDTD.`;
  return `This board's first FEM mesh has ${error.unknowns.toLocaleString('en-US')} unknowns, more than the ${error.limit.toLocaleString('en-US')} the app solves in a browser tab.${layers} ${cli}, raising --max-unknowns and --memory-gb (docs/fem-driven.md).`;
}

/**
 * The browser's file storage for the factor (src/fem_browser/opfs_chunk_storage.ts), or why there is none:
 * kept there, a factor several times the memory budget fits, so refinement goes further. A stopped solve ends its
 * worker without closing the file, so a leftover factor is removed first; otherwise it would count against the
 * storage check below and keep every later solve in memory.
 */
export async function factorStorage(): Promise<{ storage: ChunkStorage & { close(): void } } | { unavailable: string } | null> {
  if (typeof globalThis.navigator?.storage?.getDirectory !== 'function') return null;
  // Fails while another tab's solve holds the file; that tab's open below then fails too, with its own message.
  // fem-large.html, on the same origin, leaves its own file (fem-factor.bin) when stopped; it counts against the check too.
  const root = await navigator.storage.getDirectory().catch(() => null);
  for (const name of [WORKBENCH_FACTOR_FILE, 'fem-factor.bin']) await root?.removeEntry(name).catch(() => undefined);
  const free = await navigator.storage.estimate().then(({ quota = 0, usage = 0 }) => quota - usage, () => null);
  if (free !== null && free < WORKBENCH_FEM_DISK_GIB * 1024 ** 3) {
    return { unavailable: `This browser window lets the app store only ${Math.max(0, Math.round(free / 1e6)).toLocaleString('en-US')} MB, so the FEM factor stays in memory and refinement stops sooner. A private window, or a nearly full disk, gives little storage; a normal window keeps the factor on disk.` };
  }
  try {
    const { OpfsChunkStorage } = await import('../fem_browser/opfs_chunk_storage');
    return { storage: await OpfsChunkStorage.open(WORKBENCH_FACTOR_FILE) };
  } catch (error) {
    const held = ['NoModificationAllowedError', 'InvalidStateError'].includes((error as Error).name);
    return { unavailable: `The FEM factor cannot use the browser's file storage (${(error as Error).message}), so it stays in memory and refinement stops sooner.${held ? ' Another FEM solve, in this tab just stopped or in another tab, still holds that storage.' : ''}` };
  }
}

/** The plain message for a solve that ran out of browser storage, or null when the error is something else. */
export function storageFullText(error: unknown): string | null {
  const e = error as Error;
  if (e?.name !== 'QuotaExceededError' && e?.name !== 'StorageFullError' && !/No space available|QuotaExceeded/i.test(e?.message ?? '')) return null;
  return `The browser ran out of storage for the FEM factor (${e.message}). Free some disk space, or solve in a normal window rather than a private one, and solve again.`;
}

/** Free browser storage below which the factor stays in memory: near the tab's 450,000-unknown limit a float32 factor is about 3.4 GB (425,284 unknowns needed 3,433 MB on the wide-section line example, bench/fem/workbench-ooc-2026-12-05/README.md). */
const WORKBENCH_FEM_DISK_GIB = 4;

/** The app's factor file in the browser's file storage; each solve removes it first and empties it when done. */
const WORKBENCH_FACTOR_FILE = 'workbench-fem-factor.bin';

/** The factor on the WebGPU device thread, or why it cannot run there. */
async function gpuFactorize(factorOptions: SupernodalOptions): Promise<{ factorize: (a: Csc, perm: Int32Array) => SupernodalLdl; device: string; close(): void } | { unavailable: string }> {
  if (!globalThis.crossOriginIsolated) return { unavailable: 'This page is not cross-origin isolated, so the FEM factor cannot share memory with the GPU and runs on one CPU thread, which is much slower.' };
  if (!('gpu' in navigator) || !navigator.gpu) return { unavailable: 'This browser has no WebGPU, so the FEM factor runs on one CPU thread, which is much slower. Chrome or Edge with hardware acceleration on uses the GPU.' };
  // Imported here: the device thread needs SharedArrayBuffer, which only an isolated page has.
  const { startDeviceThread } = await import('../fem_browser/device');
  try {
    const { pool, adapter, thread } = await startDeviceThread();
    return {
      factorize: (a, perm) => new SupernodalLdl(a, perm, { ...factorOptions, parallel: pool }),
      device: `WebGPU, ${adapter} (float32 factor, GMRES refinement)`,
      close: () => thread.terminate(),
    };
  } catch (error) {
    return { unavailable: `The GPU could not take the FEM factor (${(error as Error).message}), so it runs on one CPU thread, which is much slower.` };
  }
}

/** Overrides of the workbench's FEM settings; the page passes none (tests use a coarse, quick mesh). */
export interface WorkbenchFemSettings {
  order?: 1 | 2;
  sizing?: FemSizing;
  adaptive?: Partial<AdaptiveOptions>;
  /** The factor's memory budget, GiB (default WORKBENCH_FEM_MEMORY_GIB). */
  memoryGib?: number;
}

export async function solveWorkbenchFem(projectText: string, choice: SolverChoice, hooks: SolveHooks, settings: WorkbenchFemSettings = {}): Promise<WorkbenchResult> {
  const order = settings.order ?? WORKBENCH_FEM_ORDER;
  const adaptive = { maxUnknowns: WORKBENCH_FEM_MAX_UNKNOWNS, ...settings.adaptive };
  const memoryGib = settings.memoryGib ?? WORKBENCH_FEM_MEMORY_GIB;
  const project = parseProject(JSON.parse(projectText));
  const resolved = resolveProject(project);
  const refusals = femRefusals(project);
  if (refusals.length) throw new Error(refusals.join(' '));
  const warnings = femSkippedOutputs(project);
  const disk = await factorStorage();
  if (disk && 'unavailable' in disk) warnings.push(disk.unavailable);
  const storage = disk && 'storage' in disk ? disk.storage : null;
  const factorOptions: SupernodalOptions = {
    memoryLimitBytes: memoryGib * 1024 ** 3, float32Factor: true,
    ...(storage ? { outOfCore: { storage, residentBytes: WORKBENCH_FEM_RESIDENT_GIB * 1024 ** 3 }, chunkEntries: OUT_OF_CORE_CHUNK_ENTRIES } : {}),
  };
  const tried = choice === 'auto' ? await gpuFactorize(factorOptions) : null;
  if (tried && 'unavailable' in tried) warnings.push(tried.unavailable);
  const gpu = tried && 'factorize' in tried ? tried : null;
  const kept = storage ? `, kept on disk with ${WORKBENCH_FEM_RESIDENT_GIB} GiB in memory` : '';
  const device = (gpu?.device ?? 'CPU, one thread (float32 factor, GMRES refinement)').replace(/\)$/, `${kept})`);
  const factorize = gpu?.factorize ?? ((a: Csc, perm: Int32Array) => new SupernodalLdl(a, perm, factorOptions));
  hooks.onStart({ solver: `FEM on ${device}`, nx: 0, ny: 0, nz: 0, smallestCellMm: 0, largestCellMm: 0, runs: 1, maxSteps: 0, warnings: [...warnings], fem: { order, maxUnknowns: adaptive.maxUnknowns, memoryGib, onDisk: storage !== null } });
  const t0 = performance.now();
  let result: FemProjectResult;
  try {
    result = await solveProjectFem(project, {
      order, sizing: settings.sizing, adaptive, factorize,
      onProgress: (text) => hooks.onProgress({ run: 0, runs: 1, step: 0, maxSteps: 0, decayDb: null, targetDb: 0, stage: 'fem', femText: text }),
    });
  } catch (error) {
    if (error instanceof StartingMeshTooLargeError || error instanceof MemoryLimitError) throw new Error(tooLargeText(project, error, settings.sizing ?? defaultSizing(order)));
    // The device thread's own error went to the browser console; say what the user can do here.
    if (gpu && /GPU update (failed|thread stopped)/.test((error as Error).message)) throw new Error(`The GPU stopped during the FEM factorization (${(error as Error).message.replace(/ \(see .*\)$/, '')}). Windows resets a GPU whose job runs too long. Choose "FEM, CPU only" in the Solver menu and solve again.`);
    const full = storage ? storageFullText(error) : null;
    if (full) throw new Error(full);
    throw error;
  } finally {
    gpu?.close();
    // A failed close must not hide the solve's own error.
    try { storage?.close(); } catch (error) { console.warn('FEM factor storage did not close cleanly', error); }
  }
  const solveMs = performance.now() - t0;
  const report = femReport(project, result, { order, threads: 1, factorDevice: device, seconds: solveMs / 1000 });
  warnings.push(...report.warnings.map((w) => w[0].toUpperCase() + w.slice(1) + '.'));
  // On the 5.8 GHz patch, a zero-width port kept S moving pass after pass where a 2.5 mm port converged (docs/fem-driven.md, "Ports: give them a width").
  // The hint needs two meshes that disagreed: after one mesh, the size limit stopped refinement, not the port.
  const lines = resolved.ports.filter((p) => p.span === null).map((p) => p.id);
  if (!result.converged && result.passes.length > 1 && lines.length) warnings.push(`Port${lines.length > 1 ? 's' : ''} ${lines.join(', ')} ${lines.length > 1 ? 'have' : 'has'} no width. In FEM a zero-width port keeps drawing refinement to itself, so S can keep moving pass after pass. Give each port the width of the trace it feeds ("width" and "across" in the project file, docs/fem-driven.md) and solve again. FDTD does not take a port width yet, so keep a copy without it for FDTD.`);
  const s = femScattering(result, result.excite);
  const z0 = project.ports.map((p) => p.reference_impedance_ohm);
  const portIds = project.ports.map((p) => p.id);
  const checks = [passivityCheck(s), reciprocityCheck(s)].filter((c): c is CheckResult => c !== null);
  // As an FDTD solve warns (verify/accuracy.ts).
  for (const c of checks) if (c.marginal) warnings.push(`${c.name[0].toUpperCase()}${c.name.slice(1)} check ${c.passed ? 'marginal' : 'failed'}: ${c.detail}.`);
  return {
    projectName: project.name, projectText, zinGHz: project.outputs.zin_at_ghz,
    ports: resolved.ports.map((p) => ({ id: p.id, xMm: p.xMm, yMm: p.yMm, between: p.between })),
    solver: `FEM on ${device}`, solveMs,
    grid: { nx: 0, ny: 0, nz: 0, smallestCellMm: 0, largestCellMm: 0, boardCellMm: 0 },
    portIds, z0, excited: result.excite,
    runs: result.excite.map((j) => ({ portId: portIds[j], steps: 0, energyDecayDb: Number.NaN, stoppedOnEnergy: true, spectrum: spectrumFromScattering(s, j, z0[j]) })),
    s, farField: null, fields: null, nearField: null, fieldRuns: null, portsJoinedByCopper: null,
    accuracy: null, deembedding: null, warnings,
    fem: { ...femSummary(result, order, device, adaptive.deltaS ?? DEFAULT_DELTA_S), physics: checks, touchstone: report.touchstone },
  };
}
