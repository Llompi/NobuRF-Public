/** Worker of GpuUpdatePool (gpu_update_pool.ts): owns the WebGPU device and serves the staged updates (src/fem/gpu_staged.ts). */
import { parentPort, workerData } from 'node:worker_threads';
import { createNodeGpuDevice } from './gpu_device';
import { serveStagedGpu, stopStaged, type StagedShared } from '../fem/gpu_staged';

const shared: StagedShared = workerData;
process.on('exit', () => stopStaged(shared.control)); // never leave the factor waiting on a dead worker

let device: GPUDevice;
try {
  const gpu = await createNodeGpuDevice();
  // Errors inside an update come back through its error scopes; anything else is logged, not fatal.
  gpu.device.onuncapturederror = (event) => console.error('[webgpu] uncaptured error:', event.error.message);
  device = gpu.device;
  parentPort!.postMessage({ ready: gpu.adapterName });
} catch (error) {
  parentPort!.postMessage({ error: (error as Error).message });
  process.exit(0);
}
// A pending Atomics.waitAsync does not keep a Node thread alive; an open port does.
parentPort!.on('message', () => {});
await serveStagedGpu(device, shared);
