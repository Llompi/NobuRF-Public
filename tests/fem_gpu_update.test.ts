import { describe, expect, it } from 'vitest';
import { complexLowerUpdate } from '../src/fem/supernodal';

/** The staged GPU update (gpu_staged.ts) against complexLowerUpdate, forced into column blocks and accumulated depth slices (skipped without a WebGPU adapter). */
describe('staged GPU update', () => {
  it('matches the CPU update when tiled into column blocks and depth slices', async (context) => {
    const [rows, columns, depth, ldw] = [300, 150, 90, 160];
    const { GpuUpdatePool } = await import('../src/node/gpu_update_pool');
    // Sections of 64 columns next to all 300 rows: three column blocks; 1 MFlop per submit: many depth slices.
    const { NO_WEBGPU_ADAPTER_MESSAGE } = await import('../src/node/gpu_device');
    const pool = await GpuUpdatePool.start({ stagingBytes: 8 * rows * 64, dispatchFlops: 1e6 }).catch((error: Error) => {
      if (error.message === NO_WEBGPU_ADAPTER_MESSAGE || /Cannot find (module|package) 'webgpu'/.test(error.message)) return null;
      throw error;
    });
    if (!pool) { context.skip(); return; }
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const filled = (length: number) => { const x = pool.allocateFloat32(length); for (let k = 0; k < length; k++) x[k] = random(); return x; };
    // A as a chunk of L: column k at a gappy offset; C likewise, with existing values to add to.
    const aOffset = pool.allocateInt32(depth); aOffset.set(Array.from({ length: depth }, (_, k) => 5 + k * (rows + 3)));
    const cOffset = pool.allocateInt32(columns); cOffset.set(Array.from({ length: columns }, (_, j) => 2 + j * (rows + 1)));
    const lRe = filled(10 + depth * (rows + 3)), lIm = filled(10 + depth * (rows + 3));
    const wRe = filled(ldw * depth), wIm = filled(ldw * depth);
    const cRe = filled(5 + columns * (rows + 1)), cIm = filled(5 + columns * (rows + 1));
    const before = [cRe.slice(), cIm.slice()];
    const expected = [Float64Array.from(cRe), Float64Array.from(cIm)];
    complexLowerUpdate(rows, columns, depth, Float64Array.from(lRe), Float64Array.from(lIm), aOffset, Float64Array.from(wRe), Float64Array.from(wIm), ldw, expected[0], expected[1], cOffset);
    try {
      pool.bind([lRe, lIm, cRe, cIm, wRe, wIm], [aOffset, cOffset]);
      pool.run(rows, columns, depth, [0, 1], [4, 5], ldw, [2, 3]);
      let error = 0;
      for (let j = 0; j < columns; j++) for (let i = j; i < rows; i++) {
        const p = cOffset[j] + i;
        error = Math.max(error, Math.abs(cRe[p] - expected[0][p]), Math.abs(cIm[p] - expected[1][p]));
      }
      expect(error).toBeLessThan(1e-4 * depth);
      // Entries above the diagonal of C are never touched.
      for (let j = 1; j < columns; j++) expect(cRe[cOffset[j] + j - 1]).toBe(before[0][cOffset[j] + j - 1]);
    } finally {
      await pool.close();
    }
  });
});
