/**
 * The WebGPU device thread for a driven FEM solve in a browser worker
 * (gpu_thread.ts): it owns the GPUDevice, and the factor hands it its large
 * dense updates through a SharedArrayBuffer staging area (gpu_staged.ts).
 * Needs a cross-origin isolated page.
 */
import { allocateStaged, StagedGpuUpdate } from '../fem/gpu_staged';
import type { GpuThreadReply } from './gpu_thread';
import { DONE, STOPPED } from '../fem/update_protocol';

/** Start the device thread; rejects when there is no WebGPU adapter (no silent CPU fallback: the page says so). */
export async function startDeviceThread(): Promise<{ pool: StagedGpuUpdate; adapter: string; thread: Worker }> {
  const shared = allocateStaged();
  const thread = new Worker(new URL('./gpu_thread.ts', import.meta.url), { type: 'module' });
  const reply = await new Promise<GpuThreadReply>((resolve, reject) => {
    thread.onmessage = (event: MessageEvent<GpuThreadReply>) => resolve(event.data);
    thread.onerror = (event) => {
      thread.terminate();
      reject(new Error(`the GPU thread failed to start: ${event.message}`));
    };
    thread.postMessage(shared);
  });
  if (reply.type === 'error') { thread.terminate(); throw new Error(reply.message); }
  // A thread that dies later would leave the factor waiting on its next update: mark it stopped, so that wait throws.
  thread.onerror = () => {
    Atomics.store(shared.control, DONE, STOPPED);
    Atomics.notify(shared.control, DONE);
  };
  return { pool: new StagedGpuUpdate(shared), adapter: reply.adapter, thread };
}

