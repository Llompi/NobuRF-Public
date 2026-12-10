/**
 * The shared-memory protocol between a supernodal factor's thread and the
 * workers that run its dense updates (parallel_update.ts). Platform free:
 * the Node pools (src/node/update_pool.ts, gpu_update_pool.ts) and the
 * browser pools (src/fem_browser/) speak it alike.
 */

/** Control block per worker: sequence, done, columns, depth, wRe, wIm, ldw, cRe, cIm, rowBegin, rowEnd, aRe, aIm. */
export const CONTROL = 13;
export const [SEQ, DONE, COLUMNS, DEPTH, W_RE, W_IM, LDW, C_RE, C_IM, BEGIN, END, A_RE, A_IM] = Array.from({ length: CONTROL }, (_, k) => k);

/**
 * DONE protocol, shared with gpu_update_pool.ts: a worker writes the
 * sequence it finished, its negative when that run failed (so one failure
 * never poisons a later bind), or STOPPED when its thread is exiting.
 */
export const STOPPED = -0x7fffffff;

/** Block until DONE at `o` reaches `sequence`; false when that run failed. Throws when the worker stopped. */
export function waitDone(control: Int32Array, o: number, sequence: number, name: string): boolean {
  for (;;) {
    const done = Atomics.load(control, o + DONE);
    if (done === sequence) return true;
    if (done === -sequence) return false;
    if (done === STOPPED) throw new Error(`${name} stopped (see its error above)`);
    Atomics.wait(control, o + DONE, done, 60_000);
  }
}

/**
 * Shared arrays as messages carry them: buffer, offset and length. V8 (Node 22)
 * wraps a received view's length modulo 2^32 bytes once its SharedArrayBuffer
 * passes 4 GB, so workers rebuild each view from these instead of taking it.
 */
export interface SharedViews { floats: SharedView[]; ints: SharedView[] }
interface SharedView { buffer: SharedArrayBuffer; byteOffset: number; length: number; float32: boolean }

export function describeViews(floats: Array<Float64Array | Float32Array>, ints: Int32Array[]): SharedViews {
  const describe = (a: Float64Array | Float32Array | Int32Array) => ({ buffer: a.buffer as SharedArrayBuffer, byteOffset: a.byteOffset, length: a.length, float32: a instanceof Float32Array });
  return { floats: floats.map(describe), ints: ints.map(describe) };
}

export function rebuildViews(views: SharedViews): { floats: Array<Float64Array | Float32Array>; ints: Int32Array[] } {
  return {
    floats: views.floats.map((v) => (v.float32 ? new Float32Array(v.buffer, v.byteOffset, v.length) : new Float64Array(v.buffer, v.byteOffset, v.length))),
    ints: views.ints.map((v) => new Int32Array(v.buffer, v.byteOffset, v.length)),
  };
}

