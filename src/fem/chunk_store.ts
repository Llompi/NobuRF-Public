/**
 * L's value chunks kept out of core: on disk (the browser's Origin Private
 * File System, or a file in Node), with only a few chunks in memory at a
 * time. For supernodal.ts with SupernodalOptions.outOfCore.
 *
 * The factor's access pattern makes this simple. Supernodes are factored in
 * ascending order and each chunk holds a run of consecutive supernodes, so a
 * chunk is written only while it is the target and never again: exactly one
 * chunk is dirty at a time, and it is written back once, when the target
 * moves to the next chunk (seal). Finished chunks are read back as the
 * descendants that update later targets, and by every solve (forward in
 * ascending chunk order, backward in descending order).
 *
 * The cache holds slabs of two sizes, reused least recently used first: as
 * many slabs of a regular chunk (`regularEntries`) as fit in `residentBytes`
 * (at least two), and two slabs as large as the largest chunk when some
 * chunk is larger than regular (a supernode bigger than a chunk, near the
 * root, gets a chunk of its own). Two can be pinned: the target and the
 * descendant being applied (which may be the same chunk).
 */

/** Byte storage of the chunks, chunk k at a fixed offset: its real parts, then its imaginary parts (float32). */
export interface ChunkStorage {
  read(byteOffset: number, into: Float32Array): void;
  write(byteOffset: number, from: Float32Array): void;
}

export interface ChunkTraffic {
  bytesRead: number;
  bytesWritten: number;
}

/** The factor whose chunks a storage holds: a newer factor on the same storage overwrites them. */
const owners = new WeakMap<ChunkStorage, ChunkCache>();

interface Slab { re: Float32Array; im: Float32Array; chunk: number; lastUse: number }

export class ChunkCache {
  private readonly slabs: Slab[];
  private readonly offsets: number[];
  private readonly residentSlab = new Map<number, Slab>();
  private clock = 0;
  private target = -1;
  private descendant = -1;
  readonly traffic: ChunkTraffic = { bytesRead: 0, bytesWritten: 0 };

  constructor(private readonly storage: ChunkStorage, private readonly chunkEntries: readonly number[], regularEntries: number, residentBytes: number) {
    this.slabs = ChunkCache.plan(chunkEntries, regularEntries, residentBytes).flatMap(({ entries, count }) =>
      Array.from({ length: count }, () => ({ re: new Float32Array(entries), im: new Float32Array(entries), chunk: -1, lastUse: 0 })));
    owners.set(storage, this);
    this.offsets = [];
    let offset = 0;
    for (const entries of chunkEntries) { this.offsets.push(offset); offset += 8 * entries; }
  }

  /**
   * The slabs: two large ones when a chunk exceeds `regularEntries`, then as
   * many regular ones as fit in what is left of `residentBytes`, at least two
   * (the target and a descendant) and at most one per regular chunk.
   */
  static plan(chunkEntries: readonly number[], regularEntries: number, residentBytes: number): Array<{ entries: number; count: number }> {
    if (!(residentBytes > 0)) throw new Error(`out-of-core factor: residentBytes must be positive, got ${residentBytes}`);
    const regular = chunkEntries.filter((e) => e <= regularEntries);
    const large = chunkEntries.filter((e) => e > regularEntries);
    const plan: Array<{ entries: number; count: number }> = [];
    let left = residentBytes;
    if (large.length > 0) {
      const entries = Math.max(...large);
      plan.push({ entries, count: Math.min(2, large.length) });
      left -= 8 * entries * Math.min(2, large.length);
    }
    if (regular.length > 0) {
      const entries = Math.max(...regular);
      plan.push({ entries, count: Math.min(regular.length, Math.max(2, Math.floor(left / (8 * entries)))) });
    }
    return plan;
  }

  /** Bytes the slabs hold in memory (above `residentBytes` when the minimum of two per size does not fit). */
  static residentBytes(chunkEntries: readonly number[], regularEntries: number, residentBytes: number): number {
    return ChunkCache.plan(chunkEntries, regularEntries, residentBytes).reduce((sum, { entries, count }) => sum + 8 * entries * count, 0);
  }

  /** Forget every chunk (a new numeric factorization of the same pattern starts). */
  reset(): void {
    for (const slab of this.slabs) slab.chunk = -1;
    this.residentSlab.clear();
    this.target = this.descendant = -1;
  }

  /**
   * Make `chunk` the target: written back when the target moves on, so the
   * previous target is sealed first. Its values start at zero (it was never
   * written in this factorization).
   */
  beginTarget(chunk: number): [Float32Array, Float32Array] {
    if (chunk <= this.target) throw new Error(`out-of-core factor: target chunk ${chunk} after ${this.target} (targets must ascend)`);
    this.seal();
    const slab = this.freeSlab(chunk);
    slab.re.fill(0, 0, this.chunkEntries[chunk]);
    slab.im.fill(0, 0, this.chunkEntries[chunk]);
    this.assign(slab, chunk);
    this.target = chunk;
    return [slab.re, slab.im];
  }

  /** Write the target chunk back; it stays resident until evicted. */
  seal(): void {
    if (this.target < 0) return;
    const slab = this.residentSlab.get(this.target)!;
    const entries = this.chunkEntries[this.target];
    this.storage.write(this.offsets[this.target], slab.re.subarray(0, entries));
    this.storage.write(this.offsets[this.target] + 4 * entries, slab.im.subarray(0, entries));
    this.traffic.bytesWritten += 8 * entries;
    this.target = -1;
  }

  /** Whether `chunk` is in memory now (acquire() then reads nothing). */
  isResident(chunk: number): boolean {
    return this.residentSlab.has(chunk);
  }

  /** A finished chunk (or the target), pinned as the descendant until the next call, read from storage when it is not resident. */
  acquire(chunk: number): [Float32Array, Float32Array] {
    let slab = this.residentSlab.get(chunk);
    if (!slab) {
      if (owners.get(this.storage) !== this) throw new Error('out-of-core factor: a newer factor has taken over this storage; this one can no longer read its chunks');
      if (chunk > this.target && this.target >= 0) throw new Error(`out-of-core factor: chunk ${chunk} read before it was written`);
      this.descendant = -1; // the previous descendant may be evicted for this one
      slab = this.freeSlab(chunk);
      const entries = this.chunkEntries[chunk];
      this.storage.read(this.offsets[chunk], slab.re.subarray(0, entries));
      this.storage.read(this.offsets[chunk] + 4 * entries, slab.im.subarray(0, entries));
      this.traffic.bytesRead += 8 * entries;
      this.assign(slab, chunk);
    }
    slab.lastUse = ++this.clock;
    this.descendant = chunk;
    return [slab.re, slab.im];
  }

  private assign(slab: Slab, chunk: number): void {
    if (slab.chunk >= 0) this.residentSlab.delete(slab.chunk);
    slab.chunk = chunk;
    slab.lastUse = ++this.clock;
    this.residentSlab.set(chunk, slab);
  }

  /** An empty slab that holds `chunk`, or the least recently used one that is neither the target nor the descendant. */
  private freeSlab(chunk: number): Slab {
    let best: Slab | null = null;
    // The smallest slabs that hold the chunk: a regular chunk never takes a large slab.
    const fits = this.slabs.filter((slab) => slab.re.length >= this.chunkEntries[chunk]);
    const size = Math.min(...fits.map((slab) => slab.re.length));
    for (const slab of fits) {
      if (slab.re.length !== size) continue;
      if (slab.chunk < 0) return slab;
      if (slab.chunk === this.target || slab.chunk === this.descendant) continue;
      if (!best || slab.lastUse < best.lastUse) best = slab;
    }
    if (!best) throw new Error('out-of-core factor: no slab to evict (the target and the descendant pin them all)');
    return best;
  }
}

/** ChunkStorage in memory, for tests: the same code path as a file, without the file. */
export class MemoryChunkStorage implements ChunkStorage {
  private bytes = new Float32Array(0);
  read(byteOffset: number, into: Float32Array): void { into.set(this.bytes.subarray(byteOffset / 4, byteOffset / 4 + into.length)); }
  write(byteOffset: number, from: Float32Array): void {
    const end = byteOffset / 4 + from.length;
    if (end > this.bytes.length) { const grown = new Float32Array(Math.max(end, 2 * this.bytes.length)); grown.set(this.bytes); this.bytes = grown; }
    this.bytes.set(from, byteOffset / 4);
  }
}
