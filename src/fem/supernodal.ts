/**
 * Supernodal sparse LDL^T for complex symmetric (A = A^T, no conjugation)
 * matrices: the direct solver of the driven 3D edge-element Maxwell solver.
 *
 * Same contract as LdlFactor in sparse.ts (no pivoting, a tiny pivot throws
 * SingularMatrixError, solveRefined checks the residual), but columns with
 * the same sparsity below the diagonal are grouped into supernodes and
 * factored with dense complex block kernels, which is what makes 3D fill
 * (dense separators of thousands of unknowns) affordable.
 *
 * Symbolic analysis: elimination tree (Liu), postorder, column counts
 * (Gilbert-Ng-Peyton, as in CSparse cs_counts), fundamental supernodes,
 * relaxed amalgamation with CHOLMOD's default rules, then the row structure
 * of every supernode. The memory needed is known exactly at that point and
 * checked against a limit before anything large is allocated.
 *
 * Numeric factorization: left-looking supernodal (as in CHOLMOD's
 * super_numeric). Each supernode gathers its column block of A, receives the
 * updates of its descendants (dense C = L_d D_d L_d^T products scattered in
 * through a row map) and is then factored in place by a blocked right-looking
 * dense LDL^T. Columns are stored trapezoidally (column c of a supernode
 * keeps its rows from c down), real and imaginary parts in separate
 * Float64Arrays: measured in V8 that is faster than interleaving them, and
 * the 2-column by 4-depth register-blocked update kernel runs at about
 * 6-7 GFlop/s on one core.
 *
 * Everything is plain typed arrays on one thread, so it runs unchanged in
 * Node, on a browser main thread or in a worker.
 */
import { type Csc, type CVec, cvec, multiply, norm, SingularMatrixError } from './sparse';
import { UpdateArray, chunkArrays, type ArrayPair, type ParallelUpdate } from './parallel_update';
import { gmres } from './krylov';
import { ChunkCache, type ChunkStorage, type ChunkTraffic } from './chunk_store';

/** Thrown before allocation when the factor would need more memory than allowed. */
export class MemoryLimitError extends Error {
  constructor(message: string, readonly bytesNeeded: number, readonly bytesAllowed: number) {
    super(message);
  }
}

export interface SupernodalOptions {
  /** Refuse to factor when the estimated memory exceeds this many bytes. Default 2 GiB. */
  memoryLimitBytes?: number;
  /** Merge small supernodes into their parents at the cost of some explicit zeros (CHOLMOD's rules). Default true. */
  relaxedAmalgamation?: boolean;
  /**
   * Static pivot perturbation. 0 (default): a pivot below 1e-13 times the
   * largest |A_ii| throws SingularMatrixError, as LdlFactor does. A positive
   * value t: a pivot smaller than t times the largest |A_ii| is replaced by a
   * pivot of that size with the same phase, counted in stats.perturbedPivots;
   * the factor is then of a nearby matrix and solveRefined recovers the
   * accuracy (or reports that it cannot).
   */
  staticPivotThreshold?: number;
  /** A thread pool that shares the large dense updates of complex factors (parallel_update.ts). Default: one thread. */
  parallel?: ParallelUpdate;
  /**
   * Store L of a complex factor, and its update workspace, in float32: about
   * half the memory, so about 1.6 times the unknowns fit. The factor is then
   * only a preconditioner, and solveRefined runs GMRES (krylov.ts), which
   * restores double-precision accuracy in a few steps. D stays float64.
   */
  float32Factor?: boolean;
  /**
   * Most entries one value array of L may hold (default 2^30). L is split
   * into chunks of whole supernodes (in core, a supernode larger than a chunk
   * is split into column panels that each fit one), so the factor is not capped by the
   * largest typed array or by int32 offsets. Tests set it small.
   */
  chunkEntries?: number;
  /**
   * Keep L out of core (chunk_store.ts): its value chunks live in `storage`
   * and only as many of them in memory as fit in `residentBytes` (at least
   * two), so L may be larger than memory. A newer factor on the same storage
   * takes it over (one factor in use at a time, as the FEM solves do). Complex float32 factors only (float32Factor), with no pool or a
   * pool that can rebind chunks (ParallelUpdate.rebindChunk). Pick a small
   * chunkEntries (2^23, 64 MiB per chunk) so the resident chunks are a small
   * part of L. A supernode larger than a chunk gets a chunk of its own, up
   * to a quarter of residentBytes; a larger one is split into column panels.
   */
  outOfCore?: { storage: ChunkStorage; residentBytes: number };
}

/** A pivot smaller than this, relative to the largest diagonal entry of A, is treated as a breakdown (same as LdlFactor). */
const PIVOT_FLOOR = 1e-13;
const DEFAULT_MEMORY_LIMIT_BYTES = 2 * 1024 ** 3;
/** Entries per value array of L: under the 2^31 index limit of typed arrays and of the int32 update offsets. */
const DEFAULT_CHUNK_ENTRIES = 2 ** 30;
/** Entries per chunk for an out-of-core factor: 64 MiB of float32 complex values, a small part of a large L. */
export const OUT_OF_CORE_CHUNK_ENTRIES = 2 ** 23;
/** Column block width of the dense panel factorization. */
const PANEL_BLOCK = 48;
/** Target columns processed per descendant-update chunk; bounds the update workspace. */
const UPDATE_COLUMN_CHUNK = 256;
/** Row and depth tiles of the update kernel: a 128 x 128 complex tile of A is 256 KB, which stays in L2. */
const ROW_TILE = 128;
const DEPTH_TILE = 128;
const REAL_DEPTH_TILE = 256;
/** Complex multiply-adds below which an update runs on the calling thread (waking the pool costs tens of microseconds). */
const PARALLEL_MIN_WORK = 2_000_000;

/** CHOLMOD's default relaxed-amalgamation parameters. */
const RELAX_COLUMNS = [4, 16, 48];
const RELAX_ZERO_FRACTION = [0.8, 0.1, 0.05];

/** Result of the symbolic analysis; reusable for any matrix with the same pattern (frequency sweeps). */
export interface SupernodalSymbolic {
  n: number;
  /** Fill-reducing order, postordered: new unknown k is original unknown perm[k]. */
  perm: Int32Array;
  inverse: Int32Array;
  supernodeCount: number;
  /** Columns of supernode s are supernodeStart[s] .. supernodeStart[s + 1] - 1. */
  supernodeStart: Int32Array;
  supernodeOfColumn: Int32Array;
  /** Row indices (new numbering, sorted, starting with the supernode's own columns) are rowIndex[rowStart[s] .. rowStart[s + 1]). */
  rowStart: Int32Array;
  rowIndex: Int32Array;
  /** Value chunk of supernode s (SupernodalOptions.chunkEntries). */
  valueChunk: Int32Array;
  /** Offset of supernode s in its value chunk. */
  valueStart: Float64Array;
  /** Entries of each value chunk. */
  chunkEntries: number[];
  /** Exact nonzeros of L below the diagonal (comparable to LdlFactor.fill). */
  fill: number;
  /** Complex entries stored, diagonal and amalgamation zeros included. */
  storedEntries: number;
  /** Real floating-point operations of the numeric factorization (8 per complex multiply-add). */
  factorFlops: number;
  /** Bytes the numeric factorization allocates (factor, indices, workspace) for a complex matrix. */
  complexFactorBytes: number;
  /** The same for a real matrix (imaginary part all zero), which is factored in real arithmetic. */
  realFactorBytes: number;
  /** The same for a complex matrix with SupernodalOptions.float32Factor (L and workspace in float32). */
  float32FactorBytes: number;
  largestSupernodeColumns: number;
  largestSupernodeRows: number;
  analyzeMilliseconds: number;
}

export interface SupernodalStats {
  n: number;
  supernodeCount: number;
  fill: number;
  storedEntries: number;
  factorFlops: number;
  /** Bytes allocated by the numeric factorization in the arithmetic used. */
  factorBytes: number;
  /** True when the matrix was real and the factor is real (half the memory). */
  realArithmetic: boolean;
  largestSupernodeColumns: number;
  largestSupernodeRows: number;
  analyzeMilliseconds: number;
  factorMilliseconds: number;
  /** Real GFlop/s of the last numeric factorization. */
  factorGflops: number;
  perturbedPivots: number;
}

/** Values of L and of the update workspace: float32 with SupernodalOptions.float32Factor. */
type FactorFloats = Float64Array | Float32Array;

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** Bytes of the trapezoid of a supernode: column c keeps rows c..rows-1. */
function trapezoidEntries(columns: number, rows: number): number {
  return columns * rows - (columns * (columns - 1)) / 2;
}

/**
 * Symbolic analysis of P A P^T for the given fill-reducing order. Only the
 * pattern of a is used. Throws MemoryLimitError when the numeric factor
 * would need more than options.memoryLimitBytes.
 */
export function analyzeSupernodal(a: Csc, order: Int32Array, options: SupernodalOptions = {}): SupernodalSymbolic {
  const start = now();
  const n = a.n;
  if (order.length !== n) throw new Error(`ordering has ${order.length} entries for ${n} unknowns`);
  for (let p = 0; p < a.colStart[n]; p++) {
    if (!(a.row[p] >= 0 && a.row[p] < n)) throw new Error(`matrix has row index ${a.row[p]} outside 0..${n - 1}`);
  }
  const firstInverse = new Int32Array(n).fill(-1);
  for (let k = 0; k < n; k++) {
    const original = order[k];
    if (original < 0 || original >= n || firstInverse[original] !== -1) throw new Error('ordering is not a permutation');
    firstInverse[original] = k;
  }

  // Elimination tree of P A P^T, then renumber in postorder (same fill, contiguous subtrees).
  const firstParent = eliminationTree(a, order, firstInverse);
  const post = postorder(firstParent);
  const perm = new Int32Array(n);
  const inverse = new Int32Array(n);
  const postInverse = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    perm[k] = order[post[k]];
    inverse[perm[k]] = k;
    postInverse[post[k]] = k;
  }
  const parent = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    const p = firstParent[post[k]];
    parent[k] = p === -1 ? -1 : postInverse[p];
  }

  const columnCount = columnCounts(a, perm, inverse, parent);
  let exactEntries = 0;
  for (let j = 0; j < n; j++) exactEntries += columnCount[j];

  // Fundamental supernodes: j joins j-1 when j-1 is its only child and the column structures nest.
  const childCount = new Int32Array(n);
  for (let j = 0; j < n; j++) if (parent[j] !== -1) childCount[parent[j]]++;
  const fundamentalStart: number[] = [0];
  for (let j = 1; j < n; j++) {
    const continues = parent[j - 1] === j && columnCount[j - 1] === columnCount[j] + 1 && childCount[j] === 1;
    if (!continues) fundamentalStart.push(j);
  }
  const fundamentalCount = n === 0 ? 0 : fundamentalStart.length;
  fundamentalStart.push(n);
  const fundamentalOfColumn = new Int32Array(n);
  for (let s = 0; s < fundamentalCount; s++) for (let j = fundamentalStart[s]; j < fundamentalStart[s + 1]; j++) fundamentalOfColumn[j] = s;
  const fundamentalParent = new Int32Array(fundamentalCount);
  const blockColumns = new Float64Array(fundamentalCount);
  const blockRows = new Float64Array(fundamentalCount);
  const blockNonzeros = new Float64Array(fundamentalCount);
  for (let s = 0; s < fundamentalCount; s++) {
    const first = fundamentalStart[s];
    const last = fundamentalStart[s + 1] - 1;
    fundamentalParent[s] = parent[last] === -1 ? -1 : fundamentalOfColumn[parent[last]];
    blockColumns[s] = last - first + 1;
    blockRows[s] = columnCount[first];
    let nonzeros = 0;
    for (let j = first; j <= last; j++) nonzeros += columnCount[j];
    blockNonzeros[s] = nonzeros;
  }

  // Relaxed amalgamation: merge s into its parent s + 1 (its last child, so the columns stay contiguous).
  // Merged data lives at the lower index; absorbed[s + 1] marks the upper part.
  const absorbed = new Uint8Array(fundamentalCount);
  if (options.relaxedAmalgamation ?? true) {
    for (let s = fundamentalCount - 2; s >= 0; s--) {
      if (fundamentalParent[s] !== s + 1) continue;
      const columns = blockColumns[s] + blockColumns[s + 1];
      const rows = blockColumns[s] + blockRows[s + 1];
      const entries = trapezoidEntries(columns, rows);
      const nonzeros = blockNonzeros[s] + blockNonzeros[s + 1];
      const zeroFraction = (entries - nonzeros) / entries;
      const merge = columns <= RELAX_COLUMNS[0] ||
        (columns <= RELAX_COLUMNS[1] && zeroFraction < RELAX_ZERO_FRACTION[0]) ||
        (columns <= RELAX_COLUMNS[2] && zeroFraction < RELAX_ZERO_FRACTION[1]) ||
        zeroFraction < RELAX_ZERO_FRACTION[2];
      if (!merge) continue;
      blockColumns[s] = columns;
      blockRows[s] = rows;
      blockNonzeros[s] = nonzeros;
      absorbed[s + 1] = 1;
    }
  }
  let supernodeCount = 0;
  for (let s = 0; s < fundamentalCount; s++) if (!absorbed[s]) supernodeCount++;
  let supernodeStart: Int32Array = new Int32Array(supernodeCount + 1);
  {
    let t = 0;
    for (let s = 0; s < fundamentalCount; s++) if (!absorbed[s]) supernodeStart[t++] = fundamentalStart[s];
    supernodeStart[supernodeCount] = n;
  }
  // Row structure of each supernode: its columns, then the rows below from A and from its children.
  const supernodeOfColumn = new Int32Array(n);
  for (let s = 0; s < supernodeCount; s++) for (let j = supernodeStart[s]; j < supernodeStart[s + 1]; j++) supernodeOfColumn[j] = s;
  const supernodeParent = new Int32Array(supernodeCount);
  const childHead = new Int32Array(supernodeCount).fill(-1);
  const childNext = new Int32Array(supernodeCount).fill(-1);
  for (let s = supernodeCount - 1; s >= 0; s--) {
    const last = supernodeStart[s + 1] - 1;
    const p = parent[last] === -1 ? -1 : supernodeOfColumn[parent[last]];
    supernodeParent[s] = p;
    if (p !== -1) {
      childNext[s] = childHead[p];
      childHead[p] = s;
    }
  }
  let rowStart: Int32Array = new Int32Array(supernodeCount + 1);
  let rowTotal = 0;
  let rowIndexList = new Int32Array(Math.max(16, 2 * n));
  const mark = new Int32Array(n).fill(-1);
  const extraRows: number[] = [];
  for (let s = 0; s < supernodeCount; s++) {
    const first = supernodeStart[s];
    const end = supernodeStart[s + 1];
    extraRows.length = 0;
    for (let j = first; j < end; j++) {
      const column = perm[j];
      for (let p = a.colStart[column]; p < a.colStart[column + 1]; p++) {
        const i = inverse[a.row[p]];
        if (i >= end && mark[i] !== s) {
          mark[i] = s;
          extraRows.push(i);
        }
      }
    }
    for (let c = childHead[s]; c !== -1; c = childNext[c]) {
      for (let p = rowStart[c]; p < rowStart[c + 1]; p++) {
        const i = rowIndexList[p];
        if (i >= end && mark[i] !== s) {
          mark[i] = s;
          extraRows.push(i);
        }
      }
    }
    extraRows.sort((p, q) => p - q);
    const rows = end - first + extraRows.length;
    if (rowTotal + rows > rowIndexList.length) {
      const grown = new Int32Array(Math.max(rowIndexList.length * 2, rowTotal + rows));
      grown.set(rowIndexList.subarray(0, rowTotal));
      rowIndexList = grown;
    }
    rowStart[s] = rowTotal;
    for (let j = first; j < end; j++) rowIndexList[rowTotal++] = j;
    for (const i of extraRows) rowIndexList[rowTotal++] = i;
    rowStart[s + 1] = rowTotal;
  }
  let rowIndex: Int32Array = rowIndexList.slice(0, rowTotal);

  const chunkLimit = chunkLimitOf(options);
  if (!Number.isInteger(chunkLimit) || chunkLimit < 1) throw new Error(`chunkEntries must be a positive integer, got ${options.chunkEntries}`);
  ({ supernodeStart, rowStart, rowIndex } = splitIntoPanels(supernodeStart, rowStart, rowIndex, panelLimitOf(options)));
  supernodeCount = supernodeStart.length - 1;
  for (let s = 0; s < supernodeCount; s++) for (let j = supernodeStart[s]; j < supernodeStart[s + 1]; j++) supernodeOfColumn[j] = s;

  // Values, flops and workspace.
  const valueChunk = new Int32Array(supernodeCount);
  const valueStart = new Float64Array(supernodeCount);
  const chunkEntries = [0];
  let storedEntries = 0;
  let factorFlops = 0;
  let largestSupernodeColumns = 0;
  let largestSupernodeRows = 0;
  let largestRows = 0;
  let largestColumns = 0;
  for (let s = 0; s < supernodeCount; s++) {
    const columns = supernodeStart[s + 1] - supernodeStart[s];
    const rows = rowStart[s + 1] - rowStart[s];
    const entries = trapezoidEntries(columns, rows);
    if (chunkEntries[chunkEntries.length - 1] > 0 && chunkEntries[chunkEntries.length - 1] + entries > chunkLimit) chunkEntries.push(0);
    valueChunk[s] = chunkEntries.length - 1;
    valueStart[s] = chunkEntries[chunkEntries.length - 1];
    chunkEntries[chunkEntries.length - 1] += entries;
    storedEntries += entries;
    // Column c has rows - c - 1 entries below the diagonal; eliminating it costs off (off + 1) / 2 complex multiply-adds.
    for (let c = 0; c < columns; c++) {
      const below = rows - c - 1;
      factorFlops += 8 * (below * (below + 1)) / 2 + 8 * below;
    }
    if (columns * rows > largestSupernodeColumns * largestSupernodeRows) {
      largestSupernodeColumns = columns;
      largestSupernodeRows = rows;
    }
    largestRows = Math.max(largestRows, rows);
    largestColumns = Math.max(largestColumns, columns);
  }
  const workspaceEntries = largestRows * UPDATE_COLUMN_CHUNK + UPDATE_COLUMN_CHUNK * largestColumns + PANEL_BLOCK * largestColumns;
  const indexBytes = 4 * rowIndex.length + 4 * (2 * largestColumns + UPDATE_COLUMN_CHUNK) + 4 * (n + 3 * supernodeCount);
  const complexFactorBytes = 16 * storedEntries + 16 * n + 16 * workspaceEntries + indexBytes;
  const realFactorBytes = 8 * storedEntries + 8 * n + 8 * workspaceEntries + indexBytes;
  const float32FactorBytes = 8 * storedEntries + 16 * n + 8 * workspaceEntries + indexBytes;
  const real = isRealMatrix(a);
  checkMemory(factorBytes({ complexFactorBytes, realFactorBytes, float32FactorBytes, storedEntries, chunkEntries }, real, options), storedEntries, n, real, options);
  return {
    n,
    perm,
    inverse,
    supernodeCount,
    supernodeStart,
    supernodeOfColumn,
    rowStart,
    rowIndex,
    valueChunk,
    valueStart,
    chunkEntries,
    fill: exactEntries - n,
    storedEntries,
    factorFlops,
    complexFactorBytes,
    realFactorBytes,
    float32FactorBytes,
    largestSupernodeColumns,
    largestSupernodeRows,
    analyzeMilliseconds: now() - start,
  };
}

/**
 * Split each supernode whose trapezoid exceeds `panelLimit` entries into
 * panels of consecutive columns that each fit within it. A panel's rows are
 * the supernode's rows from its first column on (a suffix), and the earlier
 * panels update the later ones like any descendant, so the factor needs no
 * other change. Throws MemoryLimitError when a single column does not fit.
 */
function splitIntoPanels(supernodeStart: Int32Array, rowStart: Int32Array, rowIndex: Int32Array, panelLimit: number): { supernodeStart: Int32Array; rowStart: Int32Array; rowIndex: Int32Array } {
  const supernodeCount = supernodeStart.length - 1;
  let fits = true;
  for (let s = 0; s < supernodeCount && fits; s++) fits = trapezoidEntries(supernodeStart[s + 1] - supernodeStart[s], rowStart[s + 1] - rowStart[s]) <= panelLimit;
  if (fits) return { supernodeStart, rowStart, rowIndex };
  const panelStart: number[] = [];
  const panelRowStart: number[] = [];
  const panelRows: number[] = [];
  for (let s = 0; s < supernodeCount; s++) {
    const columns = supernodeStart[s + 1] - supernodeStart[s];
    const rows = rowStart[s + 1] - rowStart[s];
    for (let offset = 0; offset < columns;) {
      const panelRowCount = rows - offset;
      if (panelRowCount > panelLimit) throw new MemoryLimitError(`supernode ${s} has a column of ${panelRowCount} entries, above the ${panelLimit} entries one panel may hold`, panelRowCount * 16, panelLimit * 16);
      // The widest panel that fits: trapezoidEntries grows with the column count.
      let low = 1;
      let high = columns - offset;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (trapezoidEntries(middle, panelRowCount) <= panelLimit) low = middle; else high = middle - 1;
      }
      panelStart.push(supernodeStart[s] + offset);
      panelRowStart.push(panelRows.length);
      for (let p = rowStart[s] + offset; p < rowStart[s + 1]; p++) panelRows.push(rowIndex[p]);
      offset += low;
    }
  }
  panelStart.push(supernodeStart[supernodeCount]);
  panelRowStart.push(panelRows.length);
  return { supernodeStart: Int32Array.from(panelStart), rowStart: Int32Array.from(panelRowStart), rowIndex: Int32Array.from(panelRows) };
}

/**
 * Most entries one supernode (or panel of one) may hold. In core, a chunk.
 * Out of core, a larger supernode gets a chunk of its own up to a quarter of
 * the resident budget (two such slabs, target and descendant, take half):
 * wider panels mean fewer passes over the descendants they share.
 */
function panelLimitOf(options: SupernodalOptions): number {
  const chunkLimit = chunkLimitOf(options);
  return options.outOfCore ? Math.min(2 ** 31 - 1, Math.max(chunkLimit, Math.floor(options.outOfCore.residentBytes / 32))) : chunkLimit;
}

/** Most entries one chunk of L holds (SupernodalOptions.chunkEntries). */
function chunkLimitOf(options: SupernodalOptions): number {
  return Math.min(options.chunkEntries ?? DEFAULT_CHUNK_ENTRIES, 2 ** 31 - 1);
}

/** True when every imaginary part of a is zero: the factorization then runs in real arithmetic. */
export function isRealMatrix(a: Csc): boolean {
  const im = a.im;
  for (let p = 0; p < im.length; p++) if (im[p] !== 0) return false;
  return true;
}

/** Bytes a numeric factorization of the analyzed pattern allocates in the arithmetic it will use. */
function factorBytes(s: Pick<SupernodalSymbolic, 'complexFactorBytes' | 'realFactorBytes' | 'float32FactorBytes' | 'storedEntries' | 'chunkEntries'>, real: boolean, options: SupernodalOptions): number {
  if (real) return s.realFactorBytes;
  // Out of core, only the resident chunks of L are in memory.
  if (options.outOfCore) return s.float32FactorBytes - 8 * s.storedEntries + ChunkCache.residentBytes(s.chunkEntries, chunkLimitOf(options), options.outOfCore.residentBytes);
  return options.float32Factor ? s.float32FactorBytes : s.complexFactorBytes;
}

function checkMemory(bytes: number, entries: number, n: number, real: boolean, options: SupernodalOptions): void {
  const limit = options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES;
  if (bytes <= limit) return;
  throw new MemoryLimitError(
    `sparse factor needs ${(bytes / 1024 ** 2).toFixed(0)} MB (${entries} ${real ? 'real' : options.float32Factor ? 'complex float32' : 'complex'} entries for ${n} unknowns), above the ${(limit / 1024 ** 2).toFixed(0)} MB limit`,
    bytes,
    limit,
  );
}

/** Elimination tree of P A P^T (Liu's algorithm with path compression, symmetric pattern). */
function eliminationTree(a: Csc, perm: Int32Array, inverse: Int32Array): Int32Array {
  const n = a.n;
  const parent = new Int32Array(n).fill(-1);
  const ancestor = new Int32Array(n).fill(-1);
  for (let k = 0; k < n; k++) {
    const column = perm[k];
    for (let p = a.colStart[column]; p < a.colStart[column + 1]; p++) {
      let i = inverse[a.row[p]];
      while (i !== -1 && i < k) {
        const next = ancestor[i];
        ancestor[i] = k;
        if (next === -1) parent[i] = k;
        i = next;
      }
    }
  }
  return parent;
}

/** Depth-first postorder of a forest given by parent pointers. */
function postorder(parent: Int32Array): Int32Array {
  const n = parent.length;
  const head = new Int32Array(n).fill(-1);
  const next = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const post = new Int32Array(n);
  for (let j = n - 1; j >= 0; j--) {
    const p = parent[j];
    if (p === -1) continue;
    next[j] = head[p];
    head[p] = j;
  }
  let k = 0;
  for (let root = 0; root < n; root++) {
    if (parent[root] !== -1) continue;
    let top = 0;
    stack[0] = root;
    while (top >= 0) {
      const p = stack[top];
      const child = head[p];
      if (child === -1) {
        top--;
        post[k++] = p;
      } else {
        head[p] = next[child];
        stack[++top] = child;
      }
    }
  }
  return post;
}

/**
 * Column counts of L (diagonal included) for a postordered elimination tree,
 * by the row-subtree skeleton method of Gilbert, Ng and Peyton (CSparse cs_counts).
 */
function columnCounts(a: Csc, perm: Int32Array, inverse: Int32Array, parent: Int32Array): Int32Array {
  const n = a.n;
  const delta = new Int32Array(n);
  const first = new Int32Array(n).fill(-1);
  const maxFirst = new Int32Array(n).fill(-1);
  const previousLeaf = new Int32Array(n).fill(-1);
  const ancestor = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    let j = k;
    delta[j] = first[j] === -1 ? 1 : 0;
    for (; j !== -1 && first[j] === -1; j = parent[j]) first[j] = k;
  }
  for (let i = 0; i < n; i++) ancestor[i] = i;
  for (let j = 0; j < n; j++) {
    if (parent[j] !== -1) delta[parent[j]]--;
    const column = perm[j];
    for (let p = a.colStart[column]; p < a.colStart[column + 1]; p++) {
      const i = inverse[a.row[p]];
      if (i <= j || first[j] <= maxFirst[i]) continue; // j is not a leaf of the row subtree of i
      maxFirst[i] = first[j];
      const previous = previousLeaf[i];
      previousLeaf[i] = j;
      delta[j]++;
      if (previous === -1) continue; // first leaf of row subtree i
      let q = previous;
      while (q !== ancestor[q]) q = ancestor[q];
      for (let s = previous; s !== q;) {
        const up = ancestor[s];
        ancestor[s] = q;
        s = up;
      }
      delta[q]--; // q = least common ancestor of the previous leaf and j
    }
    if (parent[j] !== -1) ancestor[j] = parent[j];
  }
  for (let j = 0; j < n; j++) if (parent[j] !== -1) delta[parent[j]] += delta[j];
  return delta;
}

/**
 * C(i, j) += sum_k A(i, k) W(j, k) for the lower part i >= j, complex,
 * rowBegin <= i < rows, 0 <= j < columns, 0 <= k < depth. A(i, k) is at
 * aOffset[k] + i, C(i, j) at cOffset[j] + i, W(j, k) at j + k * ldw.
 * Register-blocked over 2 columns of C and 4 columns of A, tiled so the
 * A tile stays in L2. Rows are independent, so threads can each take a
 * range of rows (update_pool.ts).
 */
export function complexLowerUpdate(
  rows: number, columns: number, depth: number,
  aRe: FactorFloats, aIm: FactorFloats, aOffset: Int32Array,
  wRe: FactorFloats, wIm: FactorFloats, ldw: number,
  cRe: FactorFloats, cIm: FactorFloats, cOffset: Int32Array,
  rowBegin = 0,
): void {
  for (let i0 = rowBegin; i0 < rows; i0 += ROW_TILE) {
    const i1 = Math.min(rows, i0 + ROW_TILE);
    const columnEnd = Math.min(columns, i1);
    for (let k0 = 0; k0 < depth; k0 += DEPTH_TILE) {
      const k1 = Math.min(depth, k0 + DEPTH_TILE);
      let j = 0;
      for (; j + 1 < columnEnd; j += 2) {
        const c0 = cOffset[j];
        const c1 = cOffset[j + 1];
        let iStart = i0 > j ? i0 : j;
        if (iStart === j) {
          // Row j belongs to column j only (column j + 1 starts at row j + 1).
          let sr = 0;
          let si = 0;
          for (let k = k0; k < k1; k++) {
            const ar = aRe[aOffset[k] + j];
            const ai = aIm[aOffset[k] + j];
            const wr = wRe[j + k * ldw];
            const wi = wIm[j + k * ldw];
            sr += ar * wr - ai * wi;
            si += ar * wi + ai * wr;
          }
          cRe[c0 + j] += sr;
          cIm[c0 + j] += si;
          iStart = j + 1;
        }
        if (iStart >= i1) continue;
        let k = k0;
        for (; k + 3 < k1; k += 4) {
          const p0 = j + k * ldw;
          const p1 = p0 + ldw;
          const p2 = p1 + ldw;
          const p3 = p2 + ldw;
          const w00r = wRe[p0], w00i = wIm[p0], w10r = wRe[p0 + 1], w10i = wIm[p0 + 1];
          const w01r = wRe[p1], w01i = wIm[p1], w11r = wRe[p1 + 1], w11i = wIm[p1 + 1];
          const w02r = wRe[p2], w02i = wIm[p2], w12r = wRe[p2 + 1], w12i = wIm[p2 + 1];
          const w03r = wRe[p3], w03i = wIm[p3], w13r = wRe[p3 + 1], w13i = wIm[p3 + 1];
          const b0 = aOffset[k];
          const b1 = aOffset[k + 1];
          const b2 = aOffset[k + 2];
          const b3 = aOffset[k + 3];
          for (let i = iStart; i < i1; i++) {
            const x0r = aRe[b0 + i], x0i = aIm[b0 + i], x1r = aRe[b1 + i], x1i = aIm[b1 + i];
            const x2r = aRe[b2 + i], x2i = aIm[b2 + i], x3r = aRe[b3 + i], x3i = aIm[b3 + i];
            cRe[c0 + i] += x0r * w00r - x0i * w00i + x1r * w01r - x1i * w01i + x2r * w02r - x2i * w02i + x3r * w03r - x3i * w03i;
            cIm[c0 + i] += x0r * w00i + x0i * w00r + x1r * w01i + x1i * w01r + x2r * w02i + x2i * w02r + x3r * w03i + x3i * w03r;
            cRe[c1 + i] += x0r * w10r - x0i * w10i + x1r * w11r - x1i * w11i + x2r * w12r - x2i * w12i + x3r * w13r - x3i * w13i;
            cIm[c1 + i] += x0r * w10i + x0i * w10r + x1r * w11i + x1i * w11r + x2r * w12i + x2i * w12r + x3r * w13i + x3i * w13r;
          }
        }
        for (; k < k1; k++) {
          const p0 = j + k * ldw;
          const w0r = wRe[p0], w0i = wIm[p0], w1r = wRe[p0 + 1], w1i = wIm[p0 + 1];
          const b0 = aOffset[k];
          for (let i = iStart; i < i1; i++) {
            const xr = aRe[b0 + i], xi = aIm[b0 + i];
            cRe[c0 + i] += xr * w0r - xi * w0i;
            cIm[c0 + i] += xr * w0i + xi * w0r;
            cRe[c1 + i] += xr * w1r - xi * w1i;
            cIm[c1 + i] += xr * w1i + xi * w1r;
          }
        }
      }
      if (j < columnEnd) {
        // Last odd column.
        const c0 = cOffset[j];
        const iStart = i0 > j ? i0 : j;
        let k = k0;
        for (; k + 3 < k1; k += 4) {
          const p0 = j + k * ldw;
          const p1 = p0 + ldw;
          const p2 = p1 + ldw;
          const p3 = p2 + ldw;
          const w0r = wRe[p0], w0i = wIm[p0], w1r = wRe[p1], w1i = wIm[p1];
          const w2r = wRe[p2], w2i = wIm[p2], w3r = wRe[p3], w3i = wIm[p3];
          const b0 = aOffset[k];
          const b1 = aOffset[k + 1];
          const b2 = aOffset[k + 2];
          const b3 = aOffset[k + 3];
          for (let i = iStart; i < i1; i++) {
            const x0r = aRe[b0 + i], x0i = aIm[b0 + i], x1r = aRe[b1 + i], x1i = aIm[b1 + i];
            const x2r = aRe[b2 + i], x2i = aIm[b2 + i], x3r = aRe[b3 + i], x3i = aIm[b3 + i];
            cRe[c0 + i] += x0r * w0r - x0i * w0i + x1r * w1r - x1i * w1i + x2r * w2r - x2i * w2i + x3r * w3r - x3i * w3i;
            cIm[c0 + i] += x0r * w0i + x0i * w0r + x1r * w1i + x1i * w1r + x2r * w2i + x2i * w2r + x3r * w3i + x3i * w3r;
          }
        }
        for (; k < k1; k++) {
          const p0 = j + k * ldw;
          const w0r = wRe[p0], w0i = wIm[p0];
          const b0 = aOffset[k];
          for (let i = iStart; i < i1; i++) {
            const xr = aRe[b0 + i], xi = aIm[b0 + i];
            cRe[c0 + i] += xr * w0r - xi * w0i;
            cIm[c0 + i] += xr * w0i + xi * w0r;
          }
        }
      }
    }
  }
}

/**
 * C(i, j) += sum_k A(i, k) W(j, k) for i >= j, real: the real-arithmetic
 * twin of complexLowerUpdate, same addressing.
 */
function realLowerUpdate(
  rows: number, columns: number, depth: number,
  a: FactorFloats, aOffset: Int32Array,
  w: FactorFloats, ldw: number,
  c: FactorFloats, cOffset: Int32Array,
): void {
  for (let i0 = 0; i0 < rows; i0 += ROW_TILE) {
    const i1 = Math.min(rows, i0 + ROW_TILE);
    const columnEnd = Math.min(columns, i1);
    for (let k0 = 0; k0 < depth; k0 += REAL_DEPTH_TILE) {
      const k1 = Math.min(depth, k0 + REAL_DEPTH_TILE);
      let j = 0;
      for (; j + 1 < columnEnd; j += 2) {
        const c0 = cOffset[j];
        const c1 = cOffset[j + 1];
        let iStart = i0 > j ? i0 : j;
        if (iStart === j) {
          let sum = 0;
          for (let k = k0; k < k1; k++) sum += a[aOffset[k] + j] * w[j + k * ldw];
          c[c0 + j] += sum;
          iStart = j + 1;
        }
        if (iStart >= i1) continue;
        let k = k0;
        for (; k + 3 < k1; k += 4) {
          const p0 = j + k * ldw;
          const p1 = p0 + ldw;
          const p2 = p1 + ldw;
          const p3 = p2 + ldw;
          const w00 = w[p0], w10 = w[p0 + 1], w01 = w[p1], w11 = w[p1 + 1];
          const w02 = w[p2], w12 = w[p2 + 1], w03 = w[p3], w13 = w[p3 + 1];
          const b0 = aOffset[k];
          const b1 = aOffset[k + 1];
          const b2 = aOffset[k + 2];
          const b3 = aOffset[k + 3];
          for (let i = iStart; i < i1; i++) {
            const x0 = a[b0 + i], x1 = a[b1 + i], x2 = a[b2 + i], x3 = a[b3 + i];
            c[c0 + i] += x0 * w00 + x1 * w01 + x2 * w02 + x3 * w03;
            c[c1 + i] += x0 * w10 + x1 * w11 + x2 * w12 + x3 * w13;
          }
        }
        for (; k < k1; k++) {
          const p0 = j + k * ldw;
          const w0 = w[p0], w1 = w[p0 + 1];
          const b0 = aOffset[k];
          for (let i = iStart; i < i1; i++) {
            const x = a[b0 + i];
            c[c0 + i] += x * w0;
            c[c1 + i] += x * w1;
          }
        }
      }
      if (j < columnEnd) {
        const c0 = cOffset[j];
        const iStart = i0 > j ? i0 : j;
        let k = k0;
        for (; k + 3 < k1; k += 4) {
          const p0 = j + k * ldw;
          const w0 = w[p0], w1 = w[p0 + ldw], w2 = w[p0 + 2 * ldw], w3 = w[p0 + 3 * ldw];
          const b0 = aOffset[k];
          const b1 = aOffset[k + 1];
          const b2 = aOffset[k + 2];
          const b3 = aOffset[k + 3];
          for (let i = iStart; i < i1; i++) c[c0 + i] += a[b0 + i] * w0 + a[b1 + i] * w1 + a[b2 + i] * w2 + a[b3 + i] * w3;
        }
        for (; k < k1; k++) {
          const w0 = w[j + k * ldw];
          const b0 = aOffset[k];
          for (let i = iStart; i < i1; i++) c[c0 + i] += a[b0 + i] * w0;
        }
      }
    }
  }
}

/** Workspace of one numeric factorization, sized from the symbolic analysis. */
interface FactorWorkspace {
  updateRe: FactorFloats;
  updateIm: FactorFloats | null;
  weightRe: FactorFloats;
  weightIm: FactorFloats | null;
  panelWeightRe: FactorFloats;
  panelWeightIm: FactorFloats | null;
  aOffset: Int32Array;
  cOffset: Int32Array;
  localRow: Int32Array;
  linkHead: Int32Array;
  linkNext: Int32Array;
  nextRowPosition: Int32Array;
}

/**
 * L D L^T of P A P^T, A complex symmetric, by supernodes. A matrix whose
 * imaginary part is all zero is factored in real arithmetic (half the memory,
 * about twice the speed); the API is the same either way.
 */
export class SupernodalLdl {
  readonly n: number;
  readonly symbolic: SupernodalSymbolic;
  private a: Csc;
  private readonly options: SupernodalOptions;
  private realArithmetic = false;
  /** Values of L, one array per chunk (symbolic.valueChunk); lIm is empty for a real factor. */
  private lRe: FactorFloats[] = [];
  private lIm: FactorFloats[] = [];
  private dRe: Float64Array;
  private dIm: Float64Array | null = null;
  /** L's chunks when out of core (SupernodalOptions.outOfCore); lRe and lIm then hold empty placeholders. */
  private cache: ChunkCache | null = null;
  private factorMilliseconds = 0;
  private perturbedPivots = 0;

  /**
   * Factor a in the given fill-reducing order (any permutation; it is
   * postordered internally), or with a symbolic analysis from an earlier
   * factor of a matrix with the same pattern. a must hold both triangles
   * (full symmetric storage, as toCsc builds it).
   */
  constructor(a: Csc, orderOrSymbolic: Int32Array | SupernodalSymbolic, options: SupernodalOptions = {}) {
    this.options = options;
    this.symbolic = orderOrSymbolic instanceof Int32Array ? analyzeSupernodal(a, orderOrSymbolic, options) : orderOrSymbolic;
    this.n = a.n;
    if (this.symbolic.n !== a.n) throw new Error(`symbolic analysis is for ${this.symbolic.n} unknowns, matrix has ${a.n}`);
    this.a = a;
    this.dRe = new Float64Array(this.n);
    this.factorNumeric();
  }

  /**
   * True when the factor holds only float32 accuracy (float32Factor, or a
   * float32 pool such as the GPU): solveRefined then runs GMRES with it as
   * the preconditioner instead of plain refinement.
   */
  get approximate(): boolean {
    return !this.realArithmetic && ((this.options.float32Factor ?? false) || (this.options.parallel?.float32 ?? false));
  }

  /** The plain triangular solve, for preconditioning another matrix (krylov.ts reusingFactorize) when solveRefined is itself iterative. */
  get precondition(): ((v: CVec) => CVec) | undefined {
    return this.approximate ? (v) => this.solve(v) : undefined;
  }

  /** Nonzeros of L below the diagonal (exact, without amalgamation zeros), as LdlFactor.fill. */
  get fill(): number {
    return this.symbolic.fill;
  }

  get stats(): SupernodalStats {
    const s = this.symbolic;
    return {
      n: s.n,
      supernodeCount: s.supernodeCount,
      fill: s.fill,
      storedEntries: s.storedEntries,
      factorFlops: this.realArithmetic ? s.factorFlops / 4 : s.factorFlops,
      factorBytes: factorBytes(s, this.realArithmetic, this.options),
      realArithmetic: this.realArithmetic,
      largestSupernodeColumns: s.largestSupernodeColumns,
      largestSupernodeRows: s.largestSupernodeRows,
      analyzeMilliseconds: s.analyzeMilliseconds,
      factorMilliseconds: this.factorMilliseconds,
      factorGflops: (this.realArithmetic ? s.factorFlops / 4 : s.factorFlops) / (this.factorMilliseconds * 1e6 || 1),
      perturbedPivots: this.perturbedPivots,
    };
  }

  /** Bytes read and written by the out-of-core store since this factor was created (null in core). */
  get outOfCoreTraffic(): ChunkTraffic | null {
    return this.cache && { ...this.cache.traffic };
  }

  /** L's values of chunk `chunk` (read back from storage when out of core and not resident). */
  private values(chunk: number): [FactorFloats, FactorFloats] {
    return this.cache ? this.cache.acquire(chunk) : [this.lRe[chunk], this.lIm[chunk]];
  }

  /** Factor a new matrix with the same pattern (for example the next frequency), reusing the analysis and, when the arithmetic is unchanged, the storage. */
  refactor(a: Csc): void {
    if (a.n !== this.n || a.colStart[a.n] !== this.a.colStart[this.a.n]) throw new Error('refactor needs a matrix with the same pattern');
    for (let p = 0; p < a.colStart[a.n]; p++) if (a.row[p] !== this.a.row[p]) throw new Error('refactor needs a matrix with the same pattern');
    this.a = a;
    this.factorNumeric();
  }

  private factorNumeric(): void {
    const real = isRealMatrix(this.a);
    const symbolic = this.symbolic;
    checkMemory(factorBytes(symbolic, real, this.options), symbolic.storedEntries, this.n, real, this.options);
    const outOfCore = this.options.outOfCore;
    if (outOfCore) {
      if (real || !this.options.float32Factor) throw new Error('out-of-core factor: only complex matrices with float32Factor');
      if (this.options.parallel && !this.options.parallel.rebindChunk) throw new Error('out-of-core factor: the pool cannot rebind chunks (use no pool, or a GPU pool)');
      if (this.cache) this.cache.reset();
      else {
        this.cache = new ChunkCache(outOfCore.storage, symbolic.chunkEntries, chunkLimitOf(this.options), outOfCore.residentBytes);
        this.lRe = symbolic.chunkEntries.map(() => new Float32Array(0));
        this.lIm = symbolic.chunkEntries.map(() => new Float32Array(0));
        this.dIm = new Float64Array(this.n);
        this.realArithmetic = false;
      }
    } else if (real !== this.realArithmetic || this.lRe.length === 0) {
      this.lRe = [];
      this.lIm = [];
      const floats = this.floatAllocator(real);
      this.lRe = symbolic.chunkEntries.map(floats);
      this.lIm = real ? [] : symbolic.chunkEntries.map(floats);
      this.dIm = real ? null : new Float64Array(this.n);
      this.realArithmetic = real;
    } else {
      for (const chunk of [...this.lRe, ...this.lIm]) chunk.fill(0);
    }
    const started = now();
    const workspace = this.allocateWorkspace(real);
    let diagonalScale = 0;
    const a = this.a;
    for (let j = 0; j < a.n; j++) {
      for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) {
        if (a.row[p] === j) diagonalScale = Math.max(diagonalScale, Math.hypot(a.re[p], a.im[p]));
      }
    }
    this.perturbedPivots = 0;
    const pivotFloor = PIVOT_FLOOR * diagonalScale;
    const perturbation = (this.options.staticPivotThreshold ?? 0) * diagonalScale;
    let failed = false;
    try {
      if (real) this.factorReal(workspace, pivotFloor, perturbation);
      else this.factorComplex(workspace, pivotFloor, perturbation);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      // The pool would otherwise hold this factor's arrays until the next factor binds, two factors alive at once.
      // After a failure (perhaps the pool's own), the original error is the one to report.
      try {
        if (!real) this.options.parallel?.bind([], []);
      } catch (error) {
        if (!failed) throw error;
      }
    }
    this.factorMilliseconds = now() - started;
  }

  /** Allocates L and workspace values: shared with the pool for a complex factor, float32 with float32Factor. */
  private floatAllocator(real: boolean): (length: number) => FactorFloats {
    const parallel = real ? undefined : this.options.parallel;
    if (!real && this.options.float32Factor) return (length) => (parallel ? parallel.allocateFloat32(length) : new Float32Array(length));
    return (length) => (parallel ? parallel.allocateFloat64(length) : new Float64Array(length));
  }

  private allocateWorkspace(real: boolean): FactorWorkspace {
    const { n, supernodeCount, supernodeStart, rowStart } = this.symbolic;
    let largestRows = 0;
    let largestColumns = 0;
    for (let s = 0; s < supernodeCount; s++) {
      largestRows = Math.max(largestRows, rowStart[s + 1] - rowStart[s]);
      largestColumns = Math.max(largestColumns, supernodeStart[s + 1] - supernodeStart[s]);
    }
    const parallel = real ? undefined : this.options.parallel;
    const floats = this.floatAllocator(real);
    const int32 = (length: number) => (parallel ? parallel.allocateInt32(length) : new Int32Array(length));
    const updateSize = largestRows * UPDATE_COLUMN_CHUNK;
    const weightSize = UPDATE_COLUMN_CHUNK * Math.max(largestColumns, PANEL_BLOCK);
    const panelSize = PANEL_BLOCK * largestColumns;
    const workspace = {
      updateRe: floats(updateSize),
      updateIm: real ? null : floats(updateSize),
      weightRe: floats(weightSize),
      weightIm: real ? null : floats(weightSize),
      panelWeightRe: floats(panelSize),
      panelWeightIm: real ? null : floats(panelSize),
      aOffset: int32(Math.max(largestColumns, PANEL_BLOCK)),
      cOffset: int32(Math.max(largestColumns, UPDATE_COLUMN_CHUNK)),
      localRow: new Int32Array(n),
      linkHead: new Int32Array(supernodeCount).fill(-1),
      linkNext: new Int32Array(supernodeCount).fill(-1),
      nextRowPosition: new Int32Array(supernodeCount),
    };
    parallel?.bind(
      [
        this.lRe[0], this.lIm[0], workspace.updateRe, workspace.updateIm!, workspace.weightRe, workspace.weightIm!, workspace.panelWeightRe, workspace.panelWeightIm!,
        ...this.lRe.slice(1).flatMap((re, k) => [re, this.lIm[k + 1]]),
      ],
      [workspace.aOffset, workspace.cOffset],
    );
    return workspace;
  }

  /**
   * complexLowerUpdate with A = L of value chunk `chunk` (a C of
   * [LRe, LIm] is in the same chunk), on the thread pool when it is worth it.
   */
  private lowerUpdate(
    workspace: FactorWorkspace, chunk: number, rows: number, columns: number, depth: number,
    w: ArrayPair, ldw: number, c: ArrayPair,
  ): void {
    const parallel = this.options.parallel;
    const a = chunkArrays(chunk);
    const inChunk = (pair: ArrayPair): ArrayPair => (pair[0] === UpdateArray.LRe ? a : pair);
    const [lRe, lIm] = this.values(chunk);
    if (parallel && parallel.threads > 1 && rows * Math.min(rows, columns) * depth > PARALLEL_MIN_WORK) {
      if (this.cache) parallel.rebindChunk!(chunk, lRe, lIm);
      parallel.run(rows, columns, depth, a, w, ldw, inChunk(c));
      return;
    }
    const f = [lRe, lIm, workspace.updateRe, workspace.updateIm!, workspace.weightRe, workspace.weightIm!, workspace.panelWeightRe, workspace.panelWeightIm!];
    complexLowerUpdate(rows, columns, depth, lRe, lIm, workspace.aOffset, f[w[0]], f[w[1]], ldw, f[c[0]], f[c[1]], workspace.cOffset);
  }

  private factorComplex(workspace: FactorWorkspace, pivotFloor: number, perturbation: number): void {
    const a = this.a;
    const { n, perm, inverse, supernodeCount, supernodeStart, supernodeOfColumn, rowStart, rowIndex, valueChunk, valueStart } = this.symbolic;
    const dRe = this.dRe;
    const dIm = this.dIm!;
    const updateRe = workspace.updateRe;
    const updateIm = workspace.updateIm!;
    const weightRe = workspace.weightRe;
    const weightIm = workspace.weightIm!;
    const panelWeightRe = workspace.panelWeightRe;
    const panelWeightIm = workspace.panelWeightIm!;
    const { aOffset, cOffset, localRow, linkHead, linkNext, nextRowPosition } = workspace;
    const sortedDescendants = new Int32Array(supernodeCount);
    const descendants = new Int32Array(supernodeCount);
    let targetChunk = -1;
    let targetRe: FactorFloats = new Float32Array(0);
    let targetIm: FactorFloats = targetRe;

    for (let s = 0; s < supernodeCount; s++) {
      const first = supernodeStart[s];
      const end = supernodeStart[s + 1];
      const columns = end - first;
      const rowsStart = rowStart[s];
      const rows = rowStart[s + 1] - rowsStart;
      const base = valueStart[s];
      if (this.cache && valueChunk[s] !== targetChunk) {
        [targetRe, targetIm] = this.cache.beginTarget(valueChunk[s]);
        targetChunk = valueChunk[s];
      }
      const lRe = this.cache ? targetRe : this.lRe[valueChunk[s]];
      const lIm = this.cache ? targetIm : this.lIm[valueChunk[s]];
      // Address of (local row r, local column c) is base + c * rows - c (c + 1) / 2 + r, for r >= c.
      for (let r = 0; r < rows; r++) localRow[rowIndex[rowsStart + r]] = r;

      // Gather the columns of A (lower part).
      for (let c = 0; c < columns; c++) {
        const j = first + c;
        const column = perm[j];
        const at = base + c * rows - (c * (c + 1)) / 2;
        for (let p = a.colStart[column]; p < a.colStart[column + 1]; p++) {
          const i = inverse[a.row[p]];
          if (i < j) continue;
          const address = at + localRow[i];
          lRe[address] += a.re[p];
          lIm[address] += a.im[p];
        }
      }

      // Updates from descendants whose next rows fall in this supernode's columns. Out of core, the ones whose
      // chunk is in memory go first (before reading others evicts them), then the rest; each group in descending
      // order, so a chunk's descendants are consecutive and it is read once here. In core every chunk counts as in memory.
      let descendantCount = 0;
      for (let d = linkHead[s]; d !== -1; d = linkNext[d]) sortedDescendants[descendantCount++] = d;
      sortedDescendants.subarray(0, descendantCount).sort();
      let ordered = 0;
      for (const inMemory of [true, false]) {
        for (let q = descendantCount - 1; q >= 0; q--) {
          const d = sortedDescendants[q];
          if ((this.cache?.isResident(valueChunk[d]) ?? true) === inMemory) descendants[ordered++] = d;
        }
      }
      for (let q = 0; q < descendantCount; q++) {
        const d = descendants[q];
        const dFirst = supernodeStart[d];
        const dColumns = supernodeStart[d + 1] - dFirst;
        const dRowsStart = rowStart[d];
        const dRows = rowStart[d + 1] - dRowsStart;
        const dBase = valueStart[d];
        const dChunk = valueChunk[d];
        const [descendantRe, descendantIm] = this.values(dChunk);
        const p1 = nextRowPosition[d];
        let p2 = p1;
        while (p2 < dRows && rowIndex[dRowsStart + p2] < end) p2++;
        const targetColumns = p2 - p1;
        for (let j0 = 0; j0 < targetColumns; j0 += UPDATE_COLUMN_CHUNK) {
          const chunk = Math.min(UPDATE_COLUMN_CHUNK, targetColumns - j0);
          const updateRows = dRows - p1 - j0;
          const rowOffset = p1 + j0;
          // W(jj, k) = -d_k L_d(rowOffset + jj, k); A(i, k) = L_d(rowOffset + i, k).
          for (let k = 0; k < dColumns; k++) {
            const at = dBase + k * dRows - (k * (k + 1)) / 2 + rowOffset;
            aOffset[k] = at;
            const pr = dRe[dFirst + k];
            const pi = dIm[dFirst + k];
            const w = k * chunk;
            for (let jj = 0; jj < chunk; jj++) {
              const xr = descendantRe[at + jj];
              const xi = descendantIm[at + jj];
              weightRe[w + jj] = -(xr * pr - xi * pi);
              weightIm[w + jj] = -(xr * pi + xi * pr);
            }
          }
          for (let jj = 0; jj < chunk; jj++) {
            cOffset[jj] = jj * updateRows;
            updateRe.fill(0, jj * updateRows + jj, (jj + 1) * updateRows);
            updateIm.fill(0, jj * updateRows + jj, (jj + 1) * updateRows);
          }
          this.lowerUpdate(workspace, dChunk, updateRows, chunk, dColumns, [UpdateArray.WeightRe, UpdateArray.WeightIm], chunk, [UpdateArray.UpdateRe, UpdateArray.UpdateIm]);
          // Scatter-add into the target columns.
          for (let jj = 0; jj < chunk; jj++) {
            const targetColumn = rowIndex[dRowsStart + rowOffset + jj] - first;
            const at = base + targetColumn * rows - (targetColumn * (targetColumn + 1)) / 2;
            const from = jj * updateRows;
            const indexBase = dRowsStart + rowOffset;
            for (let i = jj; i < updateRows; i++) {
              const address = at + localRow[rowIndex[indexBase + i]];
              lRe[address] += updateRe[from + i];
              lIm[address] += updateIm[from + i];
            }
          }
        }
        nextRowPosition[d] = p2;
        if (p2 < dRows) {
          const target = supernodeOfColumn[rowIndex[dRowsStart + p2]];
          linkNext[d] = linkHead[target];
          linkHead[target] = d;
        }
      }

      // Dense blocked LDL^T of the supernode's column block, left-looking by blocks of UPDATE_COLUMN_CHUNK
      // columns: one deep update brings a block up to date with every column before it, then the block is
      // factored right-looking by panels of PANEL_BLOCK. The panels' updates stay inside the block, so a
      // device reads back each block's update once instead of the whole trailing matrix per panel.
      for (let ob = 0; ob < columns; ob += UPDATE_COLUMN_CHUNK) {
        const oe = Math.min(columns, ob + UPDATE_COLUMN_CHUNK);
        const blockColumns = oe - ob;
        if (ob > 0) {
          // W(jj, k) = -d_k L(ob + jj, k); A(i, k) = L(ob + i, k); C = columns ob..oe-1 from row ob.
          for (let k = 0; k < ob; k++) {
            const ak = base + k * rows - (k * (k + 1)) / 2;
            aOffset[k] = ak + ob;
            const pr = dRe[first + k];
            const pi = dIm[first + k];
            const w = k * blockColumns;
            for (let jj = 0; jj < blockColumns; jj++) {
              const xr = lRe[ak + ob + jj];
              const xi = lIm[ak + ob + jj];
              weightRe[w + jj] = -(xr * pr - xi * pi);
              weightIm[w + jj] = -(xr * pi + xi * pr);
            }
          }
          for (let jj = 0; jj < blockColumns; jj++) {
            const c = ob + jj;
            cOffset[jj] = base + c * rows - (c * (c + 1)) / 2 + ob;
          }
          this.lowerUpdate(workspace, valueChunk[s], rows - ob, blockColumns, ob, [UpdateArray.WeightRe, UpdateArray.WeightIm], blockColumns, [UpdateArray.LRe, UpdateArray.LIm]);
        }
        for (let jb = ob; jb < oe; jb += PANEL_BLOCK) {
          const je = Math.min(oe, jb + PANEL_BLOCK);
          for (let j = jb; j < je; j++) {
            const at = base + j * rows - (j * (j + 1)) / 2;
            for (let k = jb; k < j; k++) {
              const ak = base + k * rows - (k * (k + 1)) / 2;
              const xr = lRe[ak + j];
              const xi = lIm[ak + j];
              const pr = dRe[first + k];
              const pi = dIm[first + k];
              const wr = -(xr * pr - xi * pi);
              const wi = -(xr * pi + xi * pr);
              for (let r = j; r < rows; r++) {
                const yr = lRe[ak + r];
                const yi = lIm[ak + r];
                lRe[at + r] += yr * wr - yi * wi;
                lIm[at + r] += yr * wi + yi * wr;
              }
            }
            let pr = lRe[at + j];
            let pi = lIm[at + j];
            const magnitude = Math.hypot(pr, pi);
            if (perturbation > 0 && magnitude < perturbation) {
              if (magnitude > 0) {
                pr *= perturbation / magnitude;
                pi *= perturbation / magnitude;
              } else {
                pr = perturbation;
                pi = 0;
              }
              this.perturbedPivots++;
            } else if (!(magnitude > pivotFloor)) {
              throw new SingularMatrixError(`zero pivot at unknown ${perm[first + j]} of ${n}`);
            }
            dRe[first + j] = pr;
            dIm[first + j] = pi;
            lRe[at + j] = 1;
            lIm[at + j] = 0;
            const den = pr * pr + pi * pi;
            const ir = pr / den;
            const ii = -pi / den;
            for (let r = j + 1; r < rows; r++) {
              const yr = lRe[at + r];
              const yi = lIm[at + r];
              lRe[at + r] = yr * ir - yi * ii;
              lIm[at + r] = yr * ii + yi * ir;
            }
          }
          if (je >= oe) continue;
          // Trailing update of the block's columns je..oe-1 by the panel jb..je-1.
          const trailingColumns = oe - je;
          const depth = je - jb;
          for (let kk = 0; kk < depth; kk++) {
            const k = jb + kk;
            const ak = base + k * rows - (k * (k + 1)) / 2;
            aOffset[kk] = ak + je;
            const pr = dRe[first + k];
            const pi = dIm[first + k];
            const w = kk * trailingColumns;
            for (let jj = 0; jj < trailingColumns; jj++) {
              const xr = lRe[ak + je + jj];
              const xi = lIm[ak + je + jj];
              panelWeightRe[w + jj] = -(xr * pr - xi * pi);
              panelWeightIm[w + jj] = -(xr * pi + xi * pr);
            }
          }
          for (let jj = 0; jj < trailingColumns; jj++) {
            const c = je + jj;
            cOffset[jj] = base + c * rows - (c * (c + 1)) / 2 + je;
          }
          this.lowerUpdate(workspace, valueChunk[s], rows - je, trailingColumns, depth, [UpdateArray.PanelWeightRe, UpdateArray.PanelWeightIm], trailingColumns, [UpdateArray.LRe, UpdateArray.LIm]);
        }
      }

      if (rows > columns) {
        nextRowPosition[s] = columns;
        const target = supernodeOfColumn[rowIndex[rowsStart + columns]];
        linkNext[s] = linkHead[target];
        linkHead[target] = s;
      }
    }
    this.cache?.seal();
  }

  private factorReal(workspace: FactorWorkspace, pivotFloor: number, perturbation: number): void {
    const a = this.a;
    const { n, perm, inverse, supernodeCount, supernodeStart, supernodeOfColumn, rowStart, rowIndex, valueChunk, valueStart } = this.symbolic;
    const diagonal = this.dRe;
    const update = workspace.updateRe;
    const weight = workspace.weightRe;
    const panelWeight = workspace.panelWeightRe;
    const { aOffset, cOffset, localRow, linkHead, linkNext, nextRowPosition } = workspace;

    for (let s = 0; s < supernodeCount; s++) {
      const first = supernodeStart[s];
      const end = supernodeStart[s + 1];
      const columns = end - first;
      const rowsStart = rowStart[s];
      const rows = rowStart[s + 1] - rowsStart;
      const base = valueStart[s];
      const l = this.lRe[valueChunk[s]];
      for (let r = 0; r < rows; r++) localRow[rowIndex[rowsStart + r]] = r;

      for (let c = 0; c < columns; c++) {
        const j = first + c;
        const column = perm[j];
        const at = base + c * rows - (c * (c + 1)) / 2;
        for (let p = a.colStart[column]; p < a.colStart[column + 1]; p++) {
          const i = inverse[a.row[p]];
          if (i < j) continue;
          l[at + localRow[i]] += a.re[p];
        }
      }

      for (let d = linkHead[s]; d !== -1;) {
        const following = linkNext[d];
        const dFirst = supernodeStart[d];
        const dColumns = supernodeStart[d + 1] - dFirst;
        const dRowsStart = rowStart[d];
        const dRows = rowStart[d + 1] - dRowsStart;
        const dBase = valueStart[d];
        const descendant = this.lRe[valueChunk[d]];
        const p1 = nextRowPosition[d];
        let p2 = p1;
        while (p2 < dRows && rowIndex[dRowsStart + p2] < end) p2++;
        const targetColumns = p2 - p1;
        for (let j0 = 0; j0 < targetColumns; j0 += UPDATE_COLUMN_CHUNK) {
          const chunk = Math.min(UPDATE_COLUMN_CHUNK, targetColumns - j0);
          const updateRows = dRows - p1 - j0;
          const rowOffset = p1 + j0;
          for (let k = 0; k < dColumns; k++) {
            const at = dBase + k * dRows - (k * (k + 1)) / 2 + rowOffset;
            aOffset[k] = at;
            const pivot = diagonal[dFirst + k];
            const w = k * chunk;
            for (let jj = 0; jj < chunk; jj++) weight[w + jj] = -descendant[at + jj] * pivot;
          }
          for (let jj = 0; jj < chunk; jj++) {
            cOffset[jj] = jj * updateRows;
            update.fill(0, jj * updateRows + jj, (jj + 1) * updateRows);
          }
          realLowerUpdate(updateRows, chunk, dColumns, descendant, aOffset, weight, chunk, update, cOffset);
          for (let jj = 0; jj < chunk; jj++) {
            const targetColumn = rowIndex[dRowsStart + rowOffset + jj] - first;
            const at = base + targetColumn * rows - (targetColumn * (targetColumn + 1)) / 2;
            const from = jj * updateRows;
            const indexBase = dRowsStart + rowOffset;
            for (let i = jj; i < updateRows; i++) l[at + localRow[rowIndex[indexBase + i]]] += update[from + i];
          }
        }
        nextRowPosition[d] = p2;
        if (p2 < dRows) {
          const target = supernodeOfColumn[rowIndex[dRowsStart + p2]];
          linkNext[d] = linkHead[target];
          linkHead[target] = d;
        }
        d = following;
      }

      for (let jb = 0; jb < columns; jb += PANEL_BLOCK) {
        const je = Math.min(columns, jb + PANEL_BLOCK);
        for (let j = jb; j < je; j++) {
          const at = base + j * rows - (j * (j + 1)) / 2;
          for (let k = jb; k < j; k++) {
            const ak = base + k * rows - (k * (k + 1)) / 2;
            const w = -l[ak + j] * diagonal[first + k];
            for (let r = j; r < rows; r++) l[at + r] += l[ak + r] * w;
          }
          let pivot = l[at + j];
          const magnitude = Math.abs(pivot);
          if (perturbation > 0 && magnitude < perturbation) {
            pivot = pivot < 0 ? -perturbation : perturbation;
            this.perturbedPivots++;
          } else if (!(magnitude > pivotFloor)) {
            throw new SingularMatrixError(`zero pivot at unknown ${perm[first + j]} of ${n}`);
          }
          diagonal[first + j] = pivot;
          l[at + j] = 1;
          const inverted = 1 / pivot;
          for (let r = j + 1; r < rows; r++) l[at + r] *= inverted;
        }
        if (je >= columns) continue;
        const trailingColumns = columns - je;
        const depth = je - jb;
        for (let kk = 0; kk < depth; kk++) {
          const k = jb + kk;
          const ak = base + k * rows - (k * (k + 1)) / 2;
          aOffset[kk] = ak + je;
          const pivot = diagonal[first + k];
          const w = kk * trailingColumns;
          for (let jj = 0; jj < trailingColumns; jj++) panelWeight[w + jj] = -l[ak + je + jj] * pivot;
        }
        for (let jj = 0; jj < trailingColumns; jj++) {
          const c = je + jj;
          cOffset[jj] = base + c * rows - (c * (c + 1)) / 2 + je;
        }
        realLowerUpdate(rows - je, trailingColumns, depth, l, aOffset, panelWeight, trailingColumns, l, cOffset);
      }

      if (rows > columns) {
        nextRowPosition[s] = columns;
        const target = supernodeOfColumn[rowIndex[rowsStart + columns]];
        linkNext[s] = linkHead[target];
        linkHead[target] = s;
      }
    }
  }

  /** x = A^{-1} b, one pass. */
  solve(b: CVec): CVec {
    return this.solveMany([b])[0];
  }

  /**
   * Solve for several right-hand sides at once. L is streamed from memory
   * once for all of them, so m solves cost much less than m separate ones.
   */
  solveMany(bs: readonly CVec[]): CVec[] {
    const count = bs.length;
    if (count === 0) return [];
    const n = this.n;
    const perm = this.symbolic.perm;
    if (this.realArithmetic) {
      // Real factor: the real and imaginary parts are independent real right-hand sides (a zero part is skipped).
      const reColumn: number[] = [];
      const imColumn: number[] = [];
      let width = 0;
      for (const b of bs) {
        reColumn.push(width++);
        let imaginary = false;
        for (let k = 0; k < n && !imaginary; k++) imaginary = b.im[k] !== 0;
        imColumn.push(imaginary ? width++ : -1);
      }
      const x = new Float64Array(n * width);
      for (let t = 0; t < count; t++) {
        for (let k = 0; k < n; k++) x[k * width + reColumn[t]] = bs[t].re[perm[k]];
        if (imColumn[t] >= 0) for (let k = 0; k < n; k++) x[k * width + imColumn[t]] = bs[t].im[perm[k]];
      }
      this.solveRealInPlace(x, width);
      return bs.map((_, t) => {
        const out = cvec(n);
        for (let k = 0; k < n; k++) out.re[perm[k]] = x[k * width + reColumn[t]];
        if (imColumn[t] >= 0) for (let k = 0; k < n; k++) out.im[perm[k]] = x[k * width + imColumn[t]];
        return out;
      });
    }
    const xr = new Float64Array(n * count);
    const xi = new Float64Array(n * count);
    for (let q = 0; q < count; q++) {
      const b = bs[q];
      for (let k = 0; k < n; k++) {
        xr[k * count + q] = b.re[perm[k]];
        xi[k * count + q] = b.im[perm[k]];
      }
    }
    if (count === 1) this.solveComplexSingleInPlace(xr, xi);
    else this.solveComplexInPlace(xr, xi, count);
    const result: CVec[] = [];
    for (let q = 0; q < count; q++) {
      const x = cvec(n);
      for (let k = 0; k < n; k++) {
        x.re[perm[k]] = xr[k * count + q];
        x.im[perm[k]] = xi[k * count + q];
      }
      result.push(x);
    }
    return result;
  }

  /** Forward, diagonal and backward substitution of one permuted complex vector. */
  private solveComplexSingleInPlace(xr: Float64Array, xi: Float64Array): void {
    const n = this.n;
    const { supernodeCount, supernodeStart, rowStart, rowIndex, valueChunk, valueStart } = this.symbolic;
    const dRe = this.dRe;
    const dIm = this.dIm!;
    for (let s = 0; s < supernodeCount; s++) {
      const first = supernodeStart[s];
      const columns = supernodeStart[s + 1] - first;
      const rowsStart = rowStart[s];
      const rows = rowStart[s + 1] - rowsStart;
      const base = valueStart[s];
      const [lRe, lIm] = this.values(valueChunk[s]);
      for (let c = 0; c < columns; c++) {
        const vr = xr[first + c];
        const vi = xi[first + c];
        if (vr === 0 && vi === 0) continue;
        const at = base + c * rows - (c * (c + 1)) / 2;
        for (let r = c + 1; r < rows; r++) {
          const target = rowIndex[rowsStart + r];
          const yr = lRe[at + r];
          const yi = lIm[at + r];
          xr[target] -= yr * vr - yi * vi;
          xi[target] -= yr * vi + yi * vr;
        }
      }
    }
    for (let k = 0; k < n; k++) {
      const pr = dRe[k];
      const pi = dIm[k];
      const den = pr * pr + pi * pi;
      const vr = xr[k];
      const vi = xi[k];
      xr[k] = (vr * pr + vi * pi) / den;
      xi[k] = (vi * pr - vr * pi) / den;
    }
    for (let s = supernodeCount - 1; s >= 0; s--) {
      const first = supernodeStart[s];
      const columns = supernodeStart[s + 1] - first;
      const rowsStart = rowStart[s];
      const rows = rowStart[s + 1] - rowsStart;
      const base = valueStart[s];
      const [lRe, lIm] = this.values(valueChunk[s]);
      for (let c = columns - 1; c >= 0; c--) {
        const at = base + c * rows - (c * (c + 1)) / 2;
        let sr = xr[first + c];
        let si = xi[first + c];
        for (let r = c + 1; r < rows; r++) {
          const source = rowIndex[rowsStart + r];
          const yr = lRe[at + r];
          const yi = lIm[at + r];
          sr -= yr * xr[source] - yi * xi[source];
          si -= yr * xi[source] + yi * xr[source];
        }
        xr[first + c] = sr;
        xi[first + c] = si;
      }
    }
  }

  /** The same for `count` permuted complex vectors stored row-major (x(k, q) at k * count + q). */
  private solveComplexInPlace(xr: Float64Array, xi: Float64Array, count: number): void {
    const n = this.n;
    const { supernodeCount, supernodeStart, rowStart, rowIndex, valueChunk, valueStart } = this.symbolic;
    const dRe = this.dRe;
    const dIm = this.dIm!;
    for (let s = 0; s < supernodeCount; s++) {
      const first = supernodeStart[s];
      const columns = supernodeStart[s + 1] - first;
      const rowsStart = rowStart[s];
      const rows = rowStart[s + 1] - rowsStart;
      const base = valueStart[s];
      const [lRe, lIm] = this.values(valueChunk[s]);
      for (let c = 0; c < columns; c++) {
        const at = base + c * rows - (c * (c + 1)) / 2;
        const from = (first + c) * count;
        for (let r = c + 1; r < rows; r++) {
          const to = rowIndex[rowsStart + r] * count;
          const yr = lRe[at + r];
          const yi = lIm[at + r];
          for (let q = 0; q < count; q++) {
            const vr = xr[from + q];
            const vi = xi[from + q];
            xr[to + q] -= yr * vr - yi * vi;
            xi[to + q] -= yr * vi + yi * vr;
          }
        }
      }
    }
    for (let k = 0; k < n; k++) {
      const pr = dRe[k];
      const pi = dIm[k];
      const den = pr * pr + pi * pi;
      for (let q = 0; q < count; q++) {
        const vr = xr[k * count + q];
        const vi = xi[k * count + q];
        xr[k * count + q] = (vr * pr + vi * pi) / den;
        xi[k * count + q] = (vi * pr - vr * pi) / den;
      }
    }
    const sumRe = new Float64Array(count);
    const sumIm = new Float64Array(count);
    for (let s = supernodeCount - 1; s >= 0; s--) {
      const first = supernodeStart[s];
      const columns = supernodeStart[s + 1] - first;
      const rowsStart = rowStart[s];
      const rows = rowStart[s + 1] - rowsStart;
      const base = valueStart[s];
      const [lRe, lIm] = this.values(valueChunk[s]);
      for (let c = columns - 1; c >= 0; c--) {
        const at = base + c * rows - (c * (c + 1)) / 2;
        const to = (first + c) * count;
        for (let q = 0; q < count; q++) {
          sumRe[q] = xr[to + q];
          sumIm[q] = xi[to + q];
        }
        for (let r = c + 1; r < rows; r++) {
          const from = rowIndex[rowsStart + r] * count;
          const yr = lRe[at + r];
          const yi = lIm[at + r];
          for (let q = 0; q < count; q++) {
            const vr = xr[from + q];
            const vi = xi[from + q];
            sumRe[q] -= yr * vr - yi * vi;
            sumIm[q] -= yr * vi + yi * vr;
          }
        }
        for (let q = 0; q < count; q++) {
          xr[to + q] = sumRe[q];
          xi[to + q] = sumIm[q];
        }
      }
    }
  }

  /** Real factor: substitution of `count` permuted real vectors stored row-major. */
  private solveRealInPlace(x: Float64Array, count: number): void {
    const n = this.n;
    const { supernodeCount, supernodeStart, rowStart, rowIndex, valueChunk, valueStart } = this.symbolic;
    const diagonal = this.dRe;
    for (let s = 0; s < supernodeCount; s++) {
      const first = supernodeStart[s];
      const columns = supernodeStart[s + 1] - first;
      const rowsStart = rowStart[s];
      const rows = rowStart[s + 1] - rowsStart;
      const base = valueStart[s];
      const l = this.lRe[valueChunk[s]];
      for (let c = 0; c < columns; c++) {
        const at = base + c * rows - (c * (c + 1)) / 2;
        const from = (first + c) * count;
        for (let r = c + 1; r < rows; r++) {
          const to = rowIndex[rowsStart + r] * count;
          const y = l[at + r];
          for (let q = 0; q < count; q++) x[to + q] -= y * x[from + q];
        }
      }
    }
    for (let k = 0; k < n; k++) {
      const inverted = 1 / diagonal[k];
      for (let q = 0; q < count; q++) x[k * count + q] *= inverted;
    }
    const sum = new Float64Array(count);
    for (let s = supernodeCount - 1; s >= 0; s--) {
      const first = supernodeStart[s];
      const columns = supernodeStart[s + 1] - first;
      const rowsStart = rowStart[s];
      const rows = rowStart[s + 1] - rowsStart;
      const base = valueStart[s];
      const l = this.lRe[valueChunk[s]];
      for (let c = columns - 1; c >= 0; c--) {
        const at = base + c * rows - (c * (c + 1)) / 2;
        const to = (first + c) * count;
        for (let q = 0; q < count; q++) sum[q] = x[to + q];
        for (let r = c + 1; r < rows; r++) {
          const from = rowIndex[rowsStart + r] * count;
          const y = l[at + r];
          for (let q = 0; q < count; q++) sum[q] -= y * x[from + q];
        }
        for (let q = 0; q < count; q++) x[to + q] = sum[q];
      }
    }
  }

  /**
   * Solve with iterative refinement until the relative residual is below
   * `tolerance`; throws when it cannot get there (a factorization spoiled by
   * a small or perturbed pivot).
   */
  solveRefined(b: CVec, tolerance = 1e-10, maxSteps = 4): CVec {
    if (this.approximate) {
      const result = gmres(this.a, b, (v) => this.solve(v), tolerance, 20 * maxSteps);
      if (!result.converged) throw new SingularMatrixError(`linear solve residual ${result.relativeResidual.toExponential(1)} after ${result.iterations} GMRES steps on the float32 factor`);
      return result.x;
    }
    const n = this.n;
    const bNorm = norm(b) || 1;
    const x = this.solve(b);
    const ax = cvec(n);
    const r = cvec(n);
    for (let step = 0; ; step++) {
      multiply(this.a, x, ax);
      for (let k = 0; k < n; k++) {
        r.re[k] = b.re[k] - ax.re[k];
        r.im[k] = b.im[k] - ax.im[k];
      }
      const relative = norm(r) / bNorm;
      if (relative <= tolerance) return x;
      if (step === maxSteps) throw new SingularMatrixError(`linear solve residual ${relative.toExponential(1)} after ${maxSteps} refinement steps`);
      const dx = this.solve(r);
      for (let k = 0; k < n; k++) {
        x.re[k] += dx.re[k];
        x.im[k] += dx.im[k];
      }
    }
  }
}
