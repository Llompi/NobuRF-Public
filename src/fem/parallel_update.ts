/**
 * The contract between the supernodal factor (supernodal.ts) and a pool of
 * threads that share its big dense updates. Kept free of any platform API so
 * supernodal.ts still runs anywhere; the Node pool is src/node/update_pool.ts.
 *
 * The factor allocates its value arrays through the pool (shared memory),
 * registers them once with `bind`, and then calls `run` for each large
 * C += A W^T update: the pool splits the rows of C between its threads
 * (rows are independent) and returns when all are done.
 */

/**
 * Ids of the bound arrays. LRe and LIm are L's first value chunk; chunk k > 0
 * is bound after the workspace, at chunkArrays(k).
 */
export const enum UpdateArray { LRe, LIm, UpdateRe, UpdateIm, WeightRe, WeightIm, PanelWeightRe, PanelWeightIm }
export const enum UpdateIndex { AOffset, COffset }

/** Ids of a real and imaginary pair of bound arrays. */
export type ArrayPair = readonly [number, number];

/** Ids of L's value chunk `chunk` (supernodal.ts splits L so no array passes the 2^31 index limit). */
export function chunkArrays(chunk: number): ArrayPair {
  return chunk === 0 ? [UpdateArray.LRe, UpdateArray.LIm] : [UpdateArray.PanelWeightIm + 2 * chunk - 1, UpdateArray.PanelWeightIm + 2 * chunk];
}

export interface ParallelUpdate {
  /** Threads that share a run, the calling one included. */
  readonly threads: number;
  /** The pool computes in float32 (a WebGPU device): the factor is then only a preconditioner (SupernodalLdl.approximate) (tests/fem_gpu_update.test.ts). */
  readonly float32?: boolean;
  allocateFloat64(length: number): Float64Array;
  /** For a factor stored in float32 (SupernodalOptions.float32Factor). */
  allocateFloat32(length: number): Float32Array;
  allocateInt32(length: number): Int32Array;
  /** Register the arrays the runs address by id (UpdateArray, then L's further chunks; UpdateIndex order); all floats of one bind have the same type. */
  bind(floats: Array<Float64Array | Float32Array>, ints: Int32Array[]): void;
  /** Point L's chunk `chunk` (chunkArrays) at new arrays: an out-of-core factor (chunk_store.ts) moves chunks between memory slabs. */
  rebindChunk?(chunk: number, re: Float64Array | Float32Array, im: Float64Array | Float32Array): void;
  /** complexLowerUpdate(rows, columns, depth, A, aOffset, W, ldw, C, cOffset) split over the threads; A is a chunk of L (chunkArrays). */
  run(rows: number, columns: number, depth: number, a: ArrayPair, w: ArrayPair, ldw: number, c: ArrayPair): void;
}

/** Column products of rows 0..i-1 of a lower update with `columns` columns (row i costs min(i + 1, columns)). */
function lowerWork(i: number, columns: number): number {
  return i < columns ? (i * (i + 1)) / 2 : (columns * (columns + 1)) / 2 + (i - columns) * columns;
}

/** The first row r at or after `from` such that rows 0..r-1 hold at least `fraction` of the work of all `rows`. */
export function rowAtWorkFraction(rows: number, columns: number, fraction: number, from = 0): number {
  const target = lowerWork(rows, columns) * fraction;
  let lo = from, hi = rows;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (lowerWork(mid, columns) < target) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * Row boundaries that give each of `parts` threads about equal work for a
 * lower update.
 */
export function balancedRowSplit(rows: number, columns: number, parts: number): number[] {
  const bounds = [0];
  for (let p = 1; p < parts; p++) bounds.push(rowAtWorkFraction(rows, columns, p / parts, bounds[p - 1]));
  bounds.push(rows);
  return bounds;
}
