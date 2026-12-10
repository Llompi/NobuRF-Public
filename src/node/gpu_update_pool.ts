/**
 * ParallelUpdate on a WebGPU device (src/fem/gpu_staged.ts), in float32:
 * the factor packs each update into a shared staging area and a worker
 * thread that owns the device (Dawn) runs it. The factor then counts as
 * approximate and solves through GMRES (SupernodalLdl.approximate).
 *
 * Measured by tests/fem_gpu_update.test.ts.
 */
import { Worker } from 'node:worker_threads';
import { allocateStaged, StagedGpuUpdate, STAGING_BYTES } from '../fem/gpu_staged';

export class GpuUpdatePool extends StagedGpuUpdate {
  private constructor(private readonly worker: Worker, shared: ReturnType<typeof allocateStaged>, readonly adapterName: string, dispatchFlops?: number) {
    super(shared, dispatchFlops);
  }

  /**
   * Start the worker and open the device; rejects when there is no WebGPU
   * adapter. `stagingBytes` sizes each staging section and device buffer;
   * `dispatchFlops` caps one submit (tests set both small).
   */
  static async start(options: { stagingBytes?: number; dispatchFlops?: number } = {}): Promise<GpuUpdatePool> {
    const url = new URL('./gpu_update_worker.ts', import.meta.url);
    const execArgv = url.pathname.endsWith('.ts') ? ['--import', 'tsx'] : undefined;
    const shared = allocateStaged(options.stagingBytes ?? STAGING_BYTES);
    const worker = new Worker(url, { workerData: shared, execArgv });
    const adapterName = await new Promise<string>((resolve, reject) => {
      worker.once('message', (m: { ready?: string; error?: string }) => (m.ready !== undefined ? resolve(m.ready) : reject(new Error(m.error))));
      worker.once('error', reject);
    }).catch(async (error) => { await worker.terminate(); throw error; });
    worker.unref();
    return new GpuUpdatePool(worker, shared, adapterName, options.dispatchFlops);
  }

  async close(): Promise<void> {
    await this.worker.terminate();
  }
}
