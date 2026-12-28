/**
 * The full solve of an imported board's own antenna, run in the person's
 * browser on WebGPU by the same solver worker as "Check with NobuRF". A GPU
 * whose buffers can't take the whole board solves as much ground round the
 * antenna as they can. When the browser has no WebGPU, or even the least
 * ground is too much for this GPU, the solve does not run and the panel says
 * why; Live never falls back to the much slower CPU solver for it.
 */
import { useSyncExternalStore } from 'react';
import { startSolve, SolveCancelled } from '../workbench/solve_client';
import type { WorkbenchResult } from '../workbench/solve';
import { boardArt } from './device/formats/board_design';
import { deviceStore } from './device/state';
import type { Device } from './device/device';
import { MATCH_DB } from './analysis';
import type { OwnSolve } from './device/view_trust';
import { OWN_ANTENNA_MAX_CELLS, ownAntennaProject, type OwnAntennaPlan } from './own_antenna_project';

/** Bytes per cell of the largest field buffer the engine holds (one vec4 of f32 per cell, to be safe). */
const BYTES_PER_CELL_LARGEST_BUFFER = 16;

/** The solved current on the top copper at the band's middle, in board mm: |J| per node, 0 to 1, on copper only. */
export interface SolvedCurrentMap { x0Mm: number; y0Mm: number; nodeXMm: Float32Array; nodeYMm: Float32Array; nx: number; ny: number; magnitude: Float32Array }

export type OwnAntennaCheck =
  | { status: 'idle' }
  | { status: 'running'; boardKey: string; progress: number; label: string }
  | {
    status: 'done'; boardKey: string; fGHz: number[]; s11Db: number[]; centerGHz: number; bandGHz: [number, number];
    seconds: number; solver: string; notes: string[]; current: SolvedCurrentMap;
    /** Why the result is rough, said beside it: the run stopped before its ringing died down, an inner ground left out. */
    roughBecause: string[];
  } & MatchVerdict
  | { status: 'error'; boardKey: string; message: string }
  /** The solve can't run here: no WebGPU, too big for this GPU, or the file can't support it. */
  | { status: 'unavailable'; boardKey: string; reason: string };

let state: OwnAntennaCheck = { status: 'idle' };
const listeners = new Set<() => void>();
const set = (next: OwnAntennaCheck) => { state = next; for (const l of listeners) l(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useOwnAntennaCheck(): OwnAntennaCheck {
  return useSyncExternalStore(subscribe, () => state);
}

/** The board a result belongs to: its copper (by id) and its antenna footprint. */
export const ownAntennaBoardKey = (d: Device) => `${d.art ?? ''}|${d.ownAntenna?.ref ?? ''}|${d.board.thicknessMm}`;

/** The finished solve of this board's own antenna, or null. */
export function ownAntennaSolvedFor(d: Device): Extract<OwnAntennaCheck, { status: 'done' }> | null {
  return state.status === 'done' && state.boardKey === ownAntennaBoardKey(d) ? state : null;
}

/** This board's own antenna solve as the view labels need it, or null before it has run. */
export function ownSolveOf(d: Device): OwnSolve | null {
  const solved = ownAntennaSolvedFor(d);
  return solved ? { rough: solved.roughBecause.length > 0 } : null;
}

let running: { cancel(): void } | null = null;
/** Bumped by every start and stop, so a start still waiting on the GPU adapter knows when it has been overtaken. */
let generation = 0;

export function stopOwnAntennaCheck(): void {
  generation++;
  running?.cancel();
  running = null;
  set({ status: 'idle' });
}

/** Said after every reason the antenna solve can't run, so the person knows the rest of Live still works. */
const OTHER_VIEWS_STILL_RUN = 'Heat, air and flex still run.';

const tooManyCells = (cells: number) => `Your antenna's solve needs ${(cells / 1e6).toFixed(1)} million cells, more than Live runs in a browser (${OWN_ANTENNA_MAX_CELLS / 1e6} million).`;

/** This browser's WebGPU adapter, or why it has none. */
export async function gpuAdapterOrWhyNot(): Promise<GPUAdapter | string> {
  const gpu = (globalThis.navigator as Navigator | undefined)?.gpu;
  if (!gpu) return `This browser has no WebGPU, so your antenna isn't solved here. ${OTHER_VIEWS_STILL_RUN} Chrome, Edge, Firefox 141 on Windows and Safari 26 have it.`;
  let adapter: GPUAdapter | null;
  try { adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' }); }
  catch (error) { return `This browser's WebGPU failed to find a graphics card (${(error as Error).message}), so your antenna isn't solved here. ${OTHER_VIEWS_STILL_RUN}`; }
  return adapter ?? `This browser has WebGPU but found no graphics card it can use, so your antenna isn't solved here. ${OTHER_VIEWS_STILL_RUN}`;
}

/** How well the antenna takes power: across the band it is meant for, and its best match anywhere in the sweep. */
export interface MatchVerdict {
  /** The worst and best |S11| inside the band, dB: the band is covered when even the worst is -10 dB or better. */
  worstInBandDb: number;
  bestInBandDb: number;
  coversBand: boolean;
  /** Where the match is best anywhere in the sweep, and the run round it at -10 dB or better (null when none). */
  bestGHz: number;
  bestDb: number;
  matchedBandGHz: [number, number] | null;
}

export function matchOf(fGHz: ArrayLike<number>, s11Db: ArrayLike<number>, bandGHz: readonly [number, number]): MatchVerdict {
  let best = 0, worstInBandDb = -Infinity, bestInBandDb = Infinity;
  for (let i = 0; i < fGHz.length; i++) {
    if (s11Db[i] < s11Db[best]) best = i;
    if (fGHz[i] >= bandGHz[0] && fGHz[i] <= bandGHz[1]) { worstInBandDb = Math.max(worstInBandDb, s11Db[i]); bestInBandDb = Math.min(bestInBandDb, s11Db[i]); }
  }
  if (!Number.isFinite(worstInBandDb)) throw new Error(`The solve's sweep has no frequency inside ${bandGHz[0]} to ${bandGHz[1]} GHz`);
  let matchedBandGHz: [number, number] | null = null;
  if (s11Db[best] <= MATCH_DB) {
    let lo = best, hi = best;
    while (lo > 0 && s11Db[lo - 1] <= MATCH_DB) lo--;
    while (hi < fGHz.length - 1 && s11Db[hi + 1] <= MATCH_DB) hi++;
    matchedBandGHz = [fGHz[lo], fGHz[hi]];
  }
  return { worstInBandDb, bestInBandDb, coversBand: worstInBandDb <= MATCH_DB, bestGHz: fGHz[best], bestDb: s11Db[best], matchedBandGHz };
}

/** The solved surface current on the top copper at the first field frequency, inside the PML, scaled 0 to 1. */
export function solvedCurrent(result: WorkbenchResult, plan: OwnAntennaPlan): SolvedCurrentMap | null {
  const f = result.fields;
  if (!f || f.copperLayer !== 'top' || !f.planes.length) return null;
  // layers[0] is the copper layer, which is the top one here.
  const { jx, jy } = f.planes[0].layers[0];
  const i0 = f.pml.xLow, i1 = f.xMm.length - f.pml.xHigh, j0 = f.pml.yLow, j1 = f.yMm.length - f.pml.yHigh;
  const fullNx = f.xMm.length, nx = i1 - i0, ny = j1 - j0;
  const magnitude = new Float32Array(nx * ny);
  let peak = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = i + i0 + fullNx * (j + j0);
    if (!f.copperMask[k]) continue;
    const m = Math.hypot(jx.re[k], jx.im[k], jy.re[k], jy.im[k]);
    magnitude[i + nx * j] = m;
    peak = Math.max(peak, m);
  }
  if (!(peak > 0)) return null;
  // A log scale shows the current along the whole antenna, not only the spike at the feed.
  for (let k = 0; k < magnitude.length; k++) magnitude[k] = magnitude[k] > 0 ? Math.max(0, 1 + Math.log10(magnitude[k] / peak) / 2.5) : 0;
  return {
    x0Mm: plan.window.x0, y0Mm: plan.window.y0, nx, ny, magnitude,
    nodeXMm: Float32Array.from(f.xMm.subarray(i0, i1), (x) => x + plan.window.x0),
    nodeYMm: Float32Array.from(f.yMm.subarray(j0, j1), (y) => y + plan.window.y0),
  };
}

/** Start the solve of the device's own antenna. */
export async function runOwnAntennaCheck(device: Device): Promise<void> {
  const boardKey = ownAntennaBoardKey(device);
  const mine = ++generation;
  running?.cancel();
  running = null;
  const art = boardArt(device.art);
  if (!art) { set({ status: 'unavailable', boardKey, reason: 'This board\'s copper isn\'t loaded any more. Drop the board file again to solve its antenna.' }); return; }
  set({ status: 'running', boardKey, progress: 0, label: 'Meshing your board' });
  const adapter = await gpuAdapterOrWhyNot();
  if (mine !== generation) return;
  if (typeof adapter === 'string') { set({ status: 'unavailable', boardKey, reason: adapter }); return; }
  const bufferLimit = Math.min(adapter.limits.maxStorageBufferBindingSize, adapter.limits.maxBufferSize);
  // A smaller card takes less of the board's ground, down to the least that is worth solving.
  const cellsThisGpuTakes = Math.min(OWN_ANTENNA_MAX_CELLS, Math.floor(bufferLimit / BYTES_PER_CELL_LARGEST_BUFFER));
  let plan: OwnAntennaPlan;
  try { plan = ownAntennaProject(device, art, cellsThisGpuTakes); }
  catch (e) { set({ status: 'unavailable', boardKey, reason: (e as Error).message }); return; }
  if (plan.cells > OWN_ANTENNA_MAX_CELLS) { set({ status: 'unavailable', boardKey, reason: `${tooManyCells(plan.cells)} ${OTHER_VIEWS_STILL_RUN}` }); return; }

  const t0 = performance.now();
  const run = startSolve(JSON.stringify(plan.project), 'auto', 'off', false, {
    onStart(start) {
      if (mine !== generation) return;
      const cells = start.nx * start.ny * start.nz;
      const tooBig = cells > OWN_ANTENNA_MAX_CELLS
        ? tooManyCells(cells)
        : cells * BYTES_PER_CELL_LARGEST_BUFFER > bufferLimit
          ? `Your antenna's solve needs ${Math.ceil((cells * BYTES_PER_CELL_LARGEST_BUFFER) / 2 ** 20)} MB in one block of graphics memory; this computer's GPU takes ${Math.floor(bufferLimit / 2 ** 20)} MB.`
          : start.solver !== 'WebGPU' ? 'The solver found no graphics card it can use, and on the processor alone it would take too long.' : null;
      if (tooBig) { run.cancel(); set({ status: 'unavailable', boardKey, reason: `${tooBig} ${OTHER_VIEWS_STILL_RUN}` }); return; }
      set({ status: 'running', boardKey, progress: 0, label: `${(cells / 1e6).toFixed(1)} million cells on your GPU` });
    },
    onProgress(p) {
      if (mine !== generation) return;
      const progress = p.stage === 'solving' ? Math.min(0.97, p.step / Math.max(1, p.maxSteps)) : 0.98;
      set({ status: 'running', boardKey, progress, label: p.stage === 'solving' ? `Solving, step ${p.step.toLocaleString('en-US')} of up to ${p.maxSteps.toLocaleString('en-US')}` : 'Reading the result' });
    },
  });
  running = run;
  // A new board on the bench ends the solve of the old one's antenna, so it doesn't hold the GPU unseen.
  const stopOnNewBoard = deviceStore.subscribe(() => { if (mine === generation && ownAntennaBoardKey(deviceStore.get().device) !== boardKey) stopOwnAntennaCheck(); });
  try {
    const result = await run.done;
    if (mine !== generation) return;
    const run0 = result.runs[0], spectrum = run0.spectrum;
    const current = solvedCurrent(result, plan);
    if (!current) throw new Error('the solve finished without any current on your antenna\'s copper, so there is nothing to draw');
    const roughBecause = [
      ...plan.roughBecause,
      ...(run0.stoppedOnEnergy ? [] : [`The solve stopped at its ${run0.steps.toLocaleString('en-US')}-step limit before the antenna's ringing died down, so the curve's sharp parts are rough.`]),
    ];
    set({
      status: 'done', boardKey, fGHz: Array.from(spectrum.fGHz), s11Db: Array.from(spectrum.s11Db), centerGHz: plan.centerGHz, bandGHz: plan.bandGHz,
      ...matchOf(spectrum.fGHz, spectrum.s11Db, plan.bandGHz),
      seconds: (performance.now() - t0) / 1000, solver: result.solver, notes: plan.notes, current, roughBecause,
    });
  } catch (error) {
    if (error instanceof SolveCancelled || mine !== generation) return;
    set({ status: 'error', boardKey, message: (error as Error).message });
  } finally {
    stopOnNewBoard();
    if (running === run) running = null;
  }
}
