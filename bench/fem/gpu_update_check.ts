/**
 * GpuComplexUpdate against complexLowerUpdate on random operands, and its
 * speed: `[VK_ICD_FILENAMES=...] npx tsx bench/fem/gpu_update_check.ts [rows,columns,depth ...]`.
 */
import { createNodeGpuDevice } from '../../src/node/gpu_device';
import { GpuComplexUpdate } from '../../src/fem/gpu_update';
import { complexLowerUpdate } from '../../src/fem/supernodal';

const shapes = process.argv.length > 2 ? process.argv.slice(2).map((s) => s.split(',').map(Number)) : [[1, 1, 1], [70, 3, 17], [130, 130, 33], [300, 64, 200]];
const gpu = await createNodeGpuDevice();
console.log(gpu.adapterName);
const update = new GpuComplexUpdate(gpu.device);
let seed = 1;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
for (const [rows, columns, depth] of shapes) {
  const a = new Float32Array(2 * rows * depth).map(random);
  const w = new Float32Array(2 * columns * depth).map(random);
  const t = performance.now();
  const c = await update.multiply(rows, columns, depth, a, w);
  const seconds = (performance.now() - t) / 1000;
  // CPU reference in f64 from the same (f32) operands.
  const split = (x: Float32Array) => [Float64Array.from({ length: x.length / 2 }, (_, k) => x[2 * k]), Float64Array.from({ length: x.length / 2 }, (_, k) => x[2 * k + 1])];
  const [aRe, aIm] = split(a);
  const [wRe, wIm] = split(w);
  const cRe = new Float64Array(rows * columns), cIm = new Float64Array(rows * columns);
  complexLowerUpdate(rows, columns, depth, aRe, aIm, Int32Array.from({ length: depth }, (_, k) => k * rows), wRe, wIm, columns, cRe, cIm, Int32Array.from({ length: columns }, (_, j) => j * rows));
  let error = 0, scale = 0;
  for (let j = 0; j < columns; j++) for (let i = j; i < rows; i++) {
    const p = i + j * rows;
    error = Math.max(error, Math.hypot(c[2 * p] - cRe[p], c[2 * p + 1] - cIm[p]));
    scale = Math.max(scale, Math.hypot(cRe[p], cIm[p]));
  }
  const flops = 8 * depth * columns * (rows - (columns - 1) / 2);
  console.log(`${rows} x ${columns} x ${depth}: max error ${(error / (scale || 1)).toExponential(2)} relative, ${seconds.toFixed(3)} s, ${(flops / seconds / 1e9).toFixed(1)} GFlop/s`);
}
update.destroy();
gpu.device.destroy();
