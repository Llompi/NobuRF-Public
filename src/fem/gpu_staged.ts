/**
 * The supernodal factor's dense updates on a WebGPU device, split between
 * two threads that share one fixed staging area (SharedArrayBuffer):
 *
 * - The factor's thread (StagedGpuUpdate, a ParallelUpdate) packs each slice
 *   of A and W into the staging area as float32, wakes the device thread,
 *   and blocks until the slice is on its way to the device. At the end of a
 *   column block it asks for C, then adds C into the factor itself.
 * - The device thread (serveStagedGpu) owns the GPUDevice, because WebGPU
 *   answers only through the event loop while the factor runs synchronously.
 *   It never sees the factor's arrays: only the staging area.
 *
 * So the device thread holds no reference to any factor (nothing to rebind
 * or garbage-collect between factors), and the memory it adds is the
 * staging area, fixed when the pool starts. Platform free: the Node pool
 * (src/node/gpu_update_pool.ts) and the browser pool (src/fem_browser/)
 * only start the thread.
 *
 * Each slice is its own submit of at most `dispatchFlops` real flops, so no
 * single submit runs long enough for the operating system's GPU watchdog
 * (Windows TDR: 2 s) to reset the device; the slices of a column block
 * accumulate on the device and C is read back once per block.
 */
import { DEPTH_STEP, GpuComplexUpdate, TILE } from './gpu_update';
import { chunkArrays, type ArrayPair, type ParallelUpdate } from './parallel_update';
import { DONE, SEQ, STOPPED, waitDone } from './update_protocol';

/** Real flops per submit: about a quarter second on a GTX 1660 Ti (205 GFlop/s measured). */
const DISPATCH_FLOPS = 50e9;
/** Default bytes of each of the three staging sections (A, W, C) and of each device buffer. */
export const STAGING_BYTES = 64 * 1024 ** 2;
/** Bytes uploaded between waits for the device to drain (the browser copies every upload to its GPU process). */
const UPLOAD_DRAIN_BYTES = 256 * 1024 ** 2;

/** Control block: SEQ, DONE (update_protocol.ts semantics), then the command and its shape. */
const [CMD, HEIGHT, WIDTH, SPAN, ACCUMULATE] = [2, 3, 4, 5, 6];
const STAGED_CONTROL = 7;
const enum Command { Dispatch = 1, Finish = 2 }

export interface StagedShared {
  control: Int32Array;
  /** Three sections of `sectionFloats` float32 each: packed A, packed W, then C read back. */
  staging: Float32Array;
}

/** The shared control block and staging area for sections of `bytes` each (a multiple of 8). */
export function allocateStaged(bytes = STAGING_BYTES): StagedShared {
  const section = 2 * Math.floor(bytes / 8);
  return { control: new Int32Array(new SharedArrayBuffer(4 * STAGED_CONTROL)), staging: new Float32Array(new SharedArrayBuffer(4 * 3 * section)) };
}

/** ParallelUpdate whose runs go to the device thread through the staging area (see the file comment). */
export class StagedGpuUpdate implements ParallelUpdate {
  /** Two, so the factor hands updates above its size threshold to run() (the device is the second "thread"). */
  readonly threads = 2;
  readonly float32 = true;
  private floats: Array<Float64Array | Float32Array> = [];
  private ints: Int32Array[] = [];
  private sequence = 0;
  private readonly section: number;

  constructor(private readonly shared: StagedShared, private readonly dispatchFlops = DISPATCH_FLOPS) {
    this.section = shared.staging.length / 3;
  }

  allocateFloat64(length: number): Float64Array { return new Float64Array(new SharedArrayBuffer(8 * length)); }
  allocateFloat32(length: number): Float32Array { return new Float32Array(new SharedArrayBuffer(4 * length)); }
  allocateInt32(length: number): Int32Array { return new Int32Array(new SharedArrayBuffer(4 * length)); }

  /** Only this thread reads the factor's arrays, so binding is local; an unbind drops them. */
  bind(floats: Array<Float64Array | Float32Array>, ints: Int32Array[]): void {
    this.floats = floats;
    this.ints = ints;
  }

  rebindChunk(chunk: number, re: Float64Array | Float32Array, im: Float64Array | Float32Array): void {
    const [reId, imId] = chunkArrays(chunk);
    this.floats[reId] = re;
    this.floats[imId] = im;
  }

  /** C(i, j) += sum_k A(i, k) W(j, k) for i >= j, as complexLowerUpdate in supernodal.ts. */
  run(rows: number, columns: number, depth: number, a: ArrayPair, w: ArrayPair, ldw: number, c: ArrayPair): void {
    const [lRe, lIm, wRe, wIm, cRe, cIm] = [a[0], a[1], w[0], w[1], c[0], c[1]].map((id) => this.floats[id]);
    const [aOffset, cOffset] = this.ints;
    if (columns > rows) throw new Error(`GPU update: ${columns} columns above ${rows} rows (the update is the lower part of a square block)`);
    const complexes = this.section / 2;
    const fit = Math.floor(complexes / rows); // columns or depth one section holds next to all the rows
    if (fit < TILE) throw new Error(`GPU update: ${rows} rows exceed the ${8 * complexes}-byte staging area`);
    const block = Math.min(columns, fit - (fit % TILE));
    const { staging } = this.shared;
    const wAt = this.section;
    const result = staging.subarray(2 * this.section);
    for (let j0 = 0; j0 < columns; j0 += block) {
      const width = Math.min(block, columns - j0);
      const height = rows - j0; // a column block starting at j0 only needs rows j0.. of A (and height >= width)
      const byBudget = Math.floor(this.dispatchFlops / (8 * height * width));
      const slice = Math.min(depth, fit, Math.max(DEPTH_STEP, byBudget - (byBudget % DEPTH_STEP)));
      for (let k0 = 0; k0 < depth; k0 += slice) {
        const span = Math.min(slice, depth - k0);
        for (let k = 0; k < span; k++) {
          const from = aOffset[k0 + k] + j0;
          let to = 2 * k * height;
          for (let i = 0; i < height; i++, to += 2) { staging[to] = lRe[from + i]; staging[to + 1] = lIm[from + i]; }
          to = wAt + 2 * k * width;
          const at = j0 + (k0 + k) * ldw;
          for (let j = 0; j < width; j++, to += 2) { staging[to] = wRe[at + j]; staging[to + 1] = wIm[at + j]; }
        }
        this.command(Command.Dispatch, height, width, span, k0 > 0);
      }
      this.command(Command.Finish, height, width, 0, false);
      for (let j = 0; j < width; j++) {
        const at = cOffset[j0 + j] + j0;
        const from = 2 * j * height;
        for (let i = j; i < height; i++) { cRe[at + i] += result[from + 2 * i]; cIm[at + i] += result[from + 2 * i + 1]; }
      }
    }
  }

  private command(command: Command, height: number, width: number, span: number, accumulate: boolean): void {
    const control = this.shared.control;
    control[CMD] = command; control[HEIGHT] = height; control[WIDTH] = width; control[SPAN] = span; control[ACCUMULATE] = accumulate ? 1 : 0;
    this.sequence++;
    Atomics.store(control, SEQ, this.sequence);
    Atomics.notify(control, SEQ);
    if (!waitDone(control, 0, this.sequence, 'GPU update thread')) throw new Error('GPU update failed (see the error above)');
  }
}

// Atomics.waitAsync (Node 16+, Chromium 87+); the project's TypeScript lib predates its types.
const waitAsync = (Atomics as unknown as { waitAsync(a: Int32Array, i: number, v: number): { value: Promise<string> | string } }).waitAsync;

/** Mark the factor's thread as released for good (call when the device thread exits or its device is lost). */
export function stopStaged(control: Int32Array): void {
  Atomics.store(control, DONE, STOPPED);
  Atomics.notify(control, DONE);
}

/**
 * The device thread's loop: run each command the factor's thread posts.
 * Never returns; a failed command is reported to the waiting thread (and
 * logged through `log`), and a lost device stops the pool.
 */
export async function serveStagedGpu(device: GPUDevice, shared: StagedShared, log: (error: unknown) => void = console.error): Promise<never> {
  const { control, staging } = shared;
  const section = staging.length / 3;
  const update = new GpuComplexUpdate(device, { maxBytes: 4 * section });
  let lost = false;
  void device.lost.then(() => { lost = true; stopStaged(control); });
  const finish = (sequence: number) => { Atomics.store(control, DONE, sequence); Atomics.notify(control, DONE); };
  let seen = 0;
  let uploaded = 0;
  /** begin() pushed error scopes that finish() has not popped yet. */
  let scopesOpen = false;
  for (;;) {
    const sequence = Atomics.load(control, SEQ);
    if (sequence <= seen) { await waitAsync(control, SEQ, sequence).value; continue; }
    seen = sequence;
    if (lost) { stopStaged(control); continue; }
    try {
      const [height, width, span] = [control[HEIGHT], control[WIDTH], control[SPAN]];
      if (control[CMD] === Command.Dispatch) {
        const accumulate = control[ACCUMULATE] === 1;
        if (!accumulate) { update.begin(height, width, span); scopesOpen = true; }
        update.dispatch(height, width, span, staging.subarray(0, 2 * height * span), staging.subarray(section, section + 2 * width * span), accumulate);
        uploaded += 8 * (height + width) * span;
        if (uploaded > UPLOAD_DRAIN_BYTES) { await device.queue.onSubmittedWorkDone(); uploaded = 0; }
      } else {
        scopesOpen = false; // finish() pops them, also when it throws
        await update.finish(height, width, staging.subarray(2 * section, 2 * section + 2 * height * width));
        uploaded = 0;
      }
      finish(seen);
    } catch (error) {
      log(error);
      if (scopesOpen) { await Promise.allSettled([device.popErrorScope(), device.popErrorScope()]); scopesOpen = false; }
      finish(-seen);
    }
  }
}
