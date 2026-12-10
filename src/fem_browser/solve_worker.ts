/// <reference lib="webworker" />
/**
 * One driven FEM solve per message, off the page's thread: the same
 * solveProjectFem and report as `noburf fem --gpu` (src/node/fem_command.ts),
 * with the factor's big dense updates on WebGPU through gpu_thread.ts. The
 * factor blocks on Atomics while the device thread works, which a worker may
 * do and a page may not. Cancel by terminating this worker.
 */
import { parseProject } from '../project/schema';
import { solveProjectFem } from '../fem/project_driven';
import { OUT_OF_CORE_CHUNK_ENTRIES, SupernodalLdl } from '../fem/supernodal';
import { OpfsChunkStorage } from './opfs_chunk_storage';
import { femReport, touchstoneImpedanceProblem, type FemReport } from '../fem_report';
import type { Csc } from '../fem/sparse';
import { startDeviceThread } from './device';

export interface FemRunRequest {
  projectText: string;
  order: 1 | 2;
  /** Refinement stops before a pass would exceed this many unknowns (AdaptiveOptions.maxUnknowns). */
  maxUnknowns: number;
  /** The factor's memory budget (SupernodalOptions.memoryLimitBytes), in GiB. */
  memoryGib: number;
  /** Store L in float32 (SupernodalOptions.float32Factor; the CLI's --float32-factor): about half the memory. */
  float32Factor: boolean;
  /** Keep the float32 factor in the Origin Private File System with this many GiB of it in memory (SupernodalOptions.outOfCore), or null to keep it all in memory. */
  outOfCoreGib: number | null;
}

export type FemWorkerReply =
  | { type: 'log'; text: string }
  | { type: 'done'; report: FemReport; seconds: number }
  | { type: 'error'; message: string };

const post = (reply: FemWorkerReply) => (self as DedicatedWorkerGlobalScope).postMessage(reply);

self.onmessage = async (event: MessageEvent<FemRunRequest>) => {
  const request = event.data;
  try {
    if (!self.crossOriginIsolated) throw new Error('the page is not cross-origin isolated, so SharedArrayBuffer is off; serve it with Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp');
    const project = parseProject(JSON.parse(request.projectText));
    const impedanceProblem = touchstoneImpedanceProblem(project);
    if (impedanceProblem) throw new Error(impedanceProblem);
    // Storage first: a failure there must not leave a device thread running.
    const outOfCoreGib = request.outOfCoreGib;
    const storage = outOfCoreGib === null ? null : await OpfsChunkStorage.open();
    const { pool, adapter, thread } = await startDeviceThread().catch((error: unknown) => { storage?.close(); throw error; });
    const float32Factor = request.float32Factor || storage !== null;
    const factorDevice = `GPU ${adapter} (float32 + GMRES)${float32Factor ? ', factor stored in float32' : ''}${storage ? `, out of core with ${outOfCoreGib} GiB in memory` : ''}, in a browser tab`;
    post({ type: 'log', text: `factor on ${factorDevice}` });
    const started = performance.now();
    const outOfCore = storage && outOfCoreGib !== null ? { outOfCore: { storage, residentBytes: outOfCoreGib * 1024 ** 3 }, chunkEntries: OUT_OF_CORE_CHUNK_ENTRIES } : {};
    let lastFactor: SupernodalLdl | null = null;
    const factorize = (a: Csc, perm: Int32Array) => {
      lastFactor = new SupernodalLdl(a, perm, { memoryLimitBytes: request.memoryGib * 1024 ** 3, parallel: pool, float32Factor, ...outOfCore });
      const traffic = lastFactor.outOfCoreTraffic;
      if (traffic) post({ type: 'log', text: `factor: ${(traffic.bytesWritten / 1024 ** 3).toFixed(2)} GiB written to disk, ${(traffic.bytesRead / 1024 ** 3).toFixed(2)} GiB read back` });
      return lastFactor;
    };
    const result = await solveProjectFem(project, {
      adaptive: { maxUnknowns: request.maxUnknowns },
      order: request.order,
      factorize,
      onProgress: (text) => post({ type: 'log', text }),
    }).finally(() => { thread.terminate(); storage?.close(); });
    const traffic = (lastFactor as SupernodalLdl | null)?.outOfCoreTraffic;
    if (traffic) post({ type: 'log', text: `last factor, factorization and solves: ${(traffic.bytesRead / 1024 ** 3).toFixed(2)} GiB read from disk` });
    const seconds = (performance.now() - started) / 1000;
    const report = femReport(project, result, { order: request.order, threads: 1, factorDevice, seconds });
    post({ type: 'done', report, seconds });
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
