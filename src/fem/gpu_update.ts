/**
 * The supernodal factor's big dense update C = A W^T (complex, lower part)
 * on a WebGPU device, in float32 (WebGPU has no float64). The result is a
 * float32-accurate factor, which preconditions GMRES to full accuracy
 * (krylov.ts; bench/fem/mixed_precision.ts measured 3 iterations to 3e-13 on
 * the 244k patch). Platform free: give it a GPUDevice from the browser or
 * from Dawn in Node (src/node/gpu_device.ts).
 *
 * Operands are packed dense and interleaved (re, im), column major:
 * A(i, k) at 2 (i + k rows), W(j, k) at 2 (j + k columns), and the result
 * C(i, j) at 2 (i + j rows). Tiles entirely above the diagonal (i < j) are
 * skipped and left undefined: callers read only i >= j.
 */

export const TILE = 64;
export const DEPTH_STEP = 16;

/** 16 x 16 threads, each a 4 x 4 block of a 64 x 64 tile of C; rows of a block are 16 apart so loads stay contiguous. */
const SHADER = /* wgsl */ `
struct Params { rows: u32, columns: u32, depth: u32, accumulate: u32 }
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> a: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> w: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read_write> c: array<vec2<f32>>;
var<workgroup> tileA: array<vec2<f32>, ${TILE * DEPTH_STEP}>;
var<workgroup> tileW: array<vec2<f32>, ${TILE * DEPTH_STEP}>;

@compute @workgroup_size(16, 16)
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) local: vec3<u32>, @builtin(local_invocation_index) index: u32) {
  let i0 = group.x * ${TILE}u;
  let j0 = group.y * ${TILE}u;
  if (i0 + ${TILE - 1}u < j0) { return; }
  var re: array<f32, 16>;
  var im: array<f32, 16>;
  for (var k0 = 0u; k0 < p.depth; k0 += ${DEPTH_STEP}u) {
    for (var q = 0u; q < 4u; q++) {
      let e = index + q * 256u;
      let t = e % ${TILE}u;
      let k = k0 + e / ${TILE}u;
      var x = vec2<f32>(0.0);
      if (i0 + t < p.rows && k < p.depth) { x = a[i0 + t + k * p.rows]; }
      tileA[e] = x;
      var y = vec2<f32>(0.0);
      if (j0 + t < p.columns && k < p.depth) { y = w[j0 + t + k * p.columns]; }
      tileW[e] = y;
    }
    workgroupBarrier();
    for (var kk = 0u; kk < ${DEPTH_STEP}u; kk++) {
      var x: array<vec2<f32>, 4>;
      var y: array<vec2<f32>, 4>;
      for (var r = 0u; r < 4u; r++) { x[r] = tileA[kk * ${TILE}u + local.x + 16u * r]; }
      for (var s = 0u; s < 4u; s++) { y[s] = tileW[kk * ${TILE}u + local.y + 16u * s]; }
      for (var r = 0u; r < 4u; r++) {
        for (var s = 0u; s < 4u; s++) {
          re[4u * r + s] += x[r].x * y[s].x - x[r].y * y[s].y;
          im[4u * r + s] += x[r].x * y[s].y + x[r].y * y[s].x;
        }
      }
    }
    workgroupBarrier();
  }
  for (var r = 0u; r < 4u; r++) {
    for (var s = 0u; s < 4u; s++) {
      let i = i0 + local.x + 16u * r;
      let j = j0 + local.y + 16u * s;
      if (i < p.rows && j < p.columns) {
        var sum = vec2<f32>(re[4u * r + s], im[4u * r + s]);
        if (p.accumulate != 0u) { sum += c[i + j * p.rows]; }
        c[i + j * p.rows] = sum;
      }
    }
  }
}
`;

/** Bytes the device must bind for one update of this shape (its largest buffer). */
export function gpuUpdateBytes(rows: number, columns: number, depth: number): number {
  return 8 * Math.max(rows * depth, columns * depth, rows * columns);
}

export class GpuComplexUpdate {
  private readonly pipeline: GPUComputePipeline;
  private readonly params: GPUBuffer;
  private readonly buffers: Record<'a' | 'w' | 'c' | 'read', GPUBuffer | null> = { a: null, w: null, c: null, read: null };
  /** Bind group of the current buffers; dropped whenever one is regrown. */
  private group: GPUBindGroup | null = null;
  private scratch = new Float32Array(0);

  /** `maxBytes` caps the largest buffer below the device's limit (gpu_staged.ts: the staging section size). */
  constructor(private readonly device: GPUDevice, private readonly options: { maxBytes?: number } = {}) {
    this.pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'main' } });
    this.params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** Largest buffer one update may use on this device (a multiple of 8, so every binding stays 4-byte aligned). */
  get maxBytes(): number {
    return 8 * Math.floor(Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize, this.options.maxBytes ?? Infinity) / 8);
  }

  /**
   * C = A W^T (lower part) for packed float32 operands; see the file comment
   * for layouts. Device errors (out of memory, validation, a lost device)
   * reject the promise instead of escaping as uncaptured errors.
   */
  async multiply(rows: number, columns: number, depth: number, a: Float32Array, w: Float32Array): Promise<Float32Array> {
    this.begin(rows, columns, depth);
    this.dispatch(rows, columns, depth, a, w, false);
    return this.finish(rows, columns);
  }

  /** Check the shape, size the buffers, and open the error scopes that finish() closes. */
  begin(rows: number, columns: number, depth: number): void {
    const bytes = gpuUpdateBytes(rows, columns, depth);
    if (bytes > this.maxBytes) throw new Error(`GpuComplexUpdate: ${rows} x ${columns} x ${depth} needs ${bytes} bytes, device binds ${this.maxBytes}`);
    if (Math.ceil(Math.max(rows, columns) / TILE) > this.device.limits.maxComputeWorkgroupsPerDimension) throw new Error(`GpuComplexUpdate: ${rows} x ${columns} needs more workgroups than the device dispatches`);
    this.device.pushErrorScope('out-of-memory');
    this.device.pushErrorScope('validation');
    this.buffer('a', 8 * rows * depth, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.buffer('w', 8 * columns * depth, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    this.buffer('c', 8 * rows * columns, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    this.buffer('read', 8 * rows * columns, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
  }

  /** One submit: C (=, or += when accumulating) A W^T for operands of the shape begin() sized for (depth may be less). */
  dispatch(rows: number, columns: number, depth: number, a: Float32Array, w: Float32Array, accumulate: boolean): void {
    const { device } = this;
    const [bufferA, bufferW, bufferC] = [this.buffers.a!, this.buffers.w!, this.buffers.c!];
    device.queue.writeBuffer(this.params, 0, new Uint32Array([rows, columns, depth, accumulate ? 1 : 0]));
    this.upload(bufferA, a, 2 * rows * depth);
    this.upload(bufferW, w, 2 * columns * depth);
    this.group ??= device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [this.params, bufferA, bufferW, bufferC].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.dispatchWorkgroups(Math.ceil(rows / TILE), Math.ceil(columns / TILE));
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /**
   * writeBuffer of the first `floats` of `data`. Dawn (Node) takes no view of
   * a SharedArrayBuffer, so shared data goes through a private copy first
   * (writeBuffer copies at the call, so one scratch array serves every upload).
   */
  private upload(buffer: GPUBuffer, data: Float32Array, floats: number): void {
    if (data.buffer instanceof ArrayBuffer) { this.device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, 4 * floats); return; }
    if (this.scratch.length < floats) this.scratch = new Float32Array(floats);
    this.scratch.set(data.subarray(0, floats));
    this.device.queue.writeBuffer(buffer, 0, this.scratch.buffer, 0, 4 * floats);
  }

  /** Read C (rows x columns) back into `into` (or a new array) and close the error scopes of begin(). */
  async finish(rows: number, columns: number, into?: Float32Array): Promise<Float32Array> {
    const { device } = this;
    const bytes = 8 * rows * columns;
    const read = this.buffers.read!;
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.buffers.c!, 0, read, 0, bytes);
    device.queue.submit([encoder.finish()]);
    // One round trip: the scopes and the map settle together.
    const [validation, memory, mapped] = await Promise.allSettled([device.popErrorScope(), device.popErrorScope(), read.mapAsync(GPUMapMode.READ, 0, bytes)]);
    const failures = [validation, memory, mapped].map((settled) => (settled.status === 'rejected' ? String(settled.reason) : settled.value?.message)).filter(Boolean);
    if (failures.length > 0) {
      if (mapped.status === 'fulfilled') read.unmap();
      throw new Error(`GpuComplexUpdate: ${failures.join('; ')}`);
    }
    const result = into ?? new Float32Array(2 * rows * columns);
    result.set(new Float32Array(read.getMappedRange(0, bytes)));
    read.unmap();
    return result;
  }

  destroy(): void {
    for (const key of ['a', 'w', 'c', 'read'] as const) { this.buffers[key]?.destroy(); this.buffers[key] = null; }
    this.params.destroy();
  }

  /** The named buffer, regrown (geometrically, capped by the device) when smaller than `bytes`. */
  private buffer(key: 'a' | 'w' | 'c' | 'read', bytes: number, usage: number): GPUBuffer {
    const current = this.buffers[key];
    if (current && current.size >= bytes) return current;
    const size = Math.min(this.maxBytes, Math.max(bytes, 2 * (current?.size ?? 0), 1 << 20));
    current?.destroy();
    this.group = null;
    return (this.buffers[key] = this.device.createBuffer({ size, usage }));
  }
}
