import { describe, expect, it } from 'vitest';
import { type Csc, type CVec, multiply, norm } from '../src/fem/sparse';
import { SupernodalLdl } from '../src/fem/supernodal';
import { separatorNestedDissection } from '../src/fem/ordering';
import { ChunkCache, MemoryChunkStorage } from '../src/fem/chunk_store';
import { edgeBoxMatrix, edgeBoxRightHandSide } from './fem_edge_box';

const same = (x: CVec, y: CVec) => { expect(Array.from(x.re)).toEqual(Array.from(y.re)); expect(Array.from(x.im)).toEqual(Array.from(y.im)); };
/** Equal to float32 rounding: out of core, the order of a target's updates depends on which chunks are in memory. */
const close = (x: CVec, y: CVec) => {
  const difference = { re: x.re.map((v, i) => v - y.re[i]), im: x.im.map((v, i) => v - y.im[i]) };
  expect(norm(difference) / norm(y)).toBeLessThan(1e-4);
};

function relativeResidual(a: Csc, x: CVec, b: CVec): number {
  const r = multiply(a, x);
  for (let i = 0; i < a.n; i++) { r.re[i] -= b.re[i]; r.im[i] -= b.im[i]; }
  return norm(r) / norm(b);
}

/** Smallest chunk that still holds the largest supernode. */
function largestSupernode(factor: SupernodalLdl): number {
  const { supernodeCount, supernodeStart, rowStart } = factor.symbolic;
  let largest = 0;
  for (let s = 0; s < supernodeCount; s++) {
    const columns = supernodeStart[s + 1] - supernodeStart[s];
    const rows = rowStart[s + 1] - rowStart[s];
    largest = Math.max(largest, columns * rows - (columns * (columns - 1)) / 2);
  }
  return largest;
}

describe('out-of-core supernodal factor (chunk_store.ts)', () => {
  const box = edgeBoxMatrix(12, 12, 12);
  const a = box.a;
  const b = edgeBoxRightHandSide(box);
  const order = separatorNestedDissection(a, box.x, box.y, box.z);
  const inCore = new SupernodalLdl(a, order, { float32Factor: true });
  const chunkEntries = Math.max(largestSupernode(inCore), Math.ceil(inCore.symbolic.storedEntries / 10));

  for (const residentChunks of [2, 3, 5]) {
    it(`matches the in-core float32 factor with ${residentChunks} chunks in memory`, () => {
      const chunkedInCore = new SupernodalLdl(a, order, { float32Factor: true, chunkEntries });
      const storage = new MemoryChunkStorage();
      const residentBytes = residentChunks * 8 * Math.max(...chunkedInCore.symbolic.chunkEntries);
      const outOfCore = new SupernodalLdl(a, order, { float32Factor: true, chunkEntries, outOfCore: { storage, residentBytes } });
      const chunks = outOfCore.symbolic.chunkEntries.length;
      expect(chunks).toBeGreaterThan(residentChunks + 3);
      close(outOfCore.solve(b), chunkedInCore.solve(b));
      const [first, second] = outOfCore.solveMany([b, { re: b.im, im: b.re }]);
      same(first, outOfCore.solve(b));
      close(second, chunkedInCore.solve({ re: b.im, im: b.re }));
      expect(relativeResidual(a, outOfCore.solveRefined(b, 1e-12), b)).toBeLessThan(1e-12);
      // Every chunk was written exactly once, and chunks were read back (fewer slabs than chunks).
      const traffic = outOfCore.outOfCoreTraffic!;
      expect(traffic.bytesWritten).toBe(8 * outOfCore.symbolic.storedEntries);
      expect(traffic.bytesRead).toBeGreaterThan(0);
      // Its memory budget counts only the resident chunks of L.
      expect(outOfCore.stats.factorBytes).toBeLessThan(inCore.stats.factorBytes);
      // A new matrix with the same pattern refactors through the same storage.
      const shifted: Csc = { ...a, re: a.re.map((v) => 1.01 * v) };
      outOfCore.refactor(shifted);
      chunkedInCore.refactor(shifted);
      close(outOfCore.solve(b), chunkedInCore.solve(b));
    });
  }

  it('is bit-identical to the in-core factor when every chunk fits in memory, and deterministic for a given budget', () => {
    const chunkedInCore = new SupernodalLdl(a, order, { float32Factor: true, chunkEntries });
    const all = 8 * chunkEntries * chunkedInCore.symbolic.chunkEntries.length;
    same(new SupernodalLdl(a, order, { float32Factor: true, chunkEntries, outOfCore: { storage: new MemoryChunkStorage(), residentBytes: all } }).solve(b), chunkedInCore.solve(b));
    const tight = () => new SupernodalLdl(a, order, { float32Factor: true, chunkEntries, outOfCore: { storage: new MemoryChunkStorage(), residentBytes: 1 } }).solve(b);
    same(tight(), tight());
  });

  it('keeps a supernode larger than a chunk whole in a large slab when the budget allows', () => {
    const small = Math.ceil(largestSupernode(inCore) / 3);
    const residentBytes = 32 * 8 * largestSupernode(inCore); // panel limit residentBytes / 32 entries: no split
    const outOfCore = new SupernodalLdl(a, order, { float32Factor: true, chunkEntries: small, outOfCore: { storage: new MemoryChunkStorage(), residentBytes } });
    expect(outOfCore.symbolic.supernodeCount).toBe(inCore.symbolic.supernodeCount);
    const plan = ChunkCache.plan(outOfCore.symbolic.chunkEntries, small, residentBytes);
    expect(plan.length).toBe(2);
    expect(plan[0].entries).toBe(largestSupernode(inCore));
    close(outOfCore.solve(b), inCore.solve(b));
    expect(relativeResidual(a, outOfCore.solveRefined(b, 1e-12), b)).toBeLessThan(1e-12);
  });

  it('runs on a file (Node) with the same answers', async () => {
    const { FileChunkStorage } = await import('../src/node/file_chunk_storage');
    const { mkdtempSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const path = join(mkdtempSync(join(tmpdir(), 'noburf-ooc-')), 'factor.bin');
    const storage = new FileChunkStorage(path);
    try {
      const outOfCore = new SupernodalLdl(a, order, { float32Factor: true, chunkEntries, outOfCore: { storage, residentBytes: 1 } });
      same(outOfCore.solve(b), new SupernodalLdl(a, order, { float32Factor: true, chunkEntries, outOfCore: { storage: new MemoryChunkStorage(), residentBytes: 1 } }).solve(b));
    } finally {
      storage.close();
    }
    expect(existsSync(path)).toBe(false);
  });

  it('splits a supernode larger than a chunk into panels, refuses what it cannot do, and hands storage to a newer factor', () => {
    const storage = new MemoryChunkStorage();
    const small = Math.ceil(largestSupernode(inCore) / 2);
    const outOfCore = new SupernodalLdl(a, order, { float32Factor: true, chunkEntries: small, outOfCore: { storage, residentBytes: 1 } });
    expect(Math.max(...outOfCore.symbolic.chunkEntries)).toBeLessThanOrEqual(small);
    close(outOfCore.solve(b), inCore.solve(b));
    expect(() => new SupernodalLdl(a, order, { chunkEntries, outOfCore: { storage, residentBytes: 1 } })).toThrow(/float32Factor/);
    expect(() => new SupernodalLdl(a, order, { float32Factor: true, chunkEntries, outOfCore: { storage, residentBytes: 0 } })).toThrow(/residentBytes/);
    // A newer factor on the same storage takes it over; the older one fails loudly instead of reading the newer one's chunks.
    new SupernodalLdl(a, order, { float32Factor: true, chunkEntries: small, outOfCore: { storage, residentBytes: 1 } });
    expect(() => outOfCore.solve(b)).toThrow(/newer factor/);
  });

  it('runs out of core with the factor updates on a WebGPU device (skipped without an adapter)', async (context) => {
    const { GpuUpdatePool } = await import('../src/node/gpu_update_pool');
    const { NO_WEBGPU_ADAPTER_MESSAGE } = await import('../src/node/gpu_device');
    const pool = await GpuUpdatePool.start().catch((error: Error) => {
      if (error.message === NO_WEBGPU_ADAPTER_MESSAGE || /Cannot find (module|package) 'webgpu'/.test(error.message)) return null;
      throw error;
    });
    if (!pool) { context.skip(); return; }
    try {
      const outOfCore = new SupernodalLdl(a, order, { float32Factor: true, chunkEntries, parallel: pool, outOfCore: { storage: new MemoryChunkStorage(), residentBytes: 1 } });
      expect(outOfCore.symbolic.largestSupernodeColumns ** 3).toBeGreaterThan(2_000_000); // the device really ran
      expect(relativeResidual(a, outOfCore.solveRefined(b, 1e-12), b)).toBeLessThan(1e-12);
      const inCoreGpu = new SupernodalLdl(a, order, { float32Factor: true, chunkEntries, parallel: pool });
      close(outOfCore.solve(b), inCoreGpu.solve(b));
    } finally {
      await pool.close();
    }
  });
});
