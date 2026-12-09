/// <reference lib="webworker" />
/**
 * The device thread of a browser FEM solve (src/fem/gpu_staged.ts): opens
 * the WebGPU device and serves the factor's staged updates. Started by
 * solve_worker.ts with the shared control block and staging area.
 */
import { serveStagedGpu, stopStaged, type StagedShared } from '../fem/gpu_staged';

export type GpuThreadReply = { type: 'ready'; adapter: string } | { type: 'error'; message: string };

const post = (reply: GpuThreadReply) => (self as DedicatedWorkerGlobalScope).postMessage(reply);

self.onmessage = async (event: MessageEvent<StagedShared>) => {
  const shared = event.data;
  let device: GPUDevice;
  try {
    if (!navigator.gpu) throw new Error('this browser has no WebGPU in workers (navigator.gpu is missing)');
    if (!('waitAsync' in Atomics)) throw new Error('this browser has no Atomics.waitAsync, which the GPU thread waits with');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('WebGPU found no adapter');
    device = await adapter.requestDevice();
    const info = adapter.info;
    post({ type: 'ready', adapter: [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') || 'unnamed adapter' });
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    return;
  }
  // Errors inside an update come back through its error scopes; anything else is logged.
  device.onuncapturederror = (e) => console.error('[webgpu] uncaptured error:', e.error.message);
  await serveStagedGpu(device, shared).catch((error) => { console.error(error); stopStaged(shared.control); });
};
