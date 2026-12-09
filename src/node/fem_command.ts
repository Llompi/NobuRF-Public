/**
 * `noburf fem <project.json> [--out dir] [--delta-s x] [--max-passes n] [--max-unknowns n] [--order 1|2] [--memory-gb n] [--threads n] [--gpu] [--float32-factor]`:
 * solve a project with the driven 3D FEM (src/fem/project_driven.ts) and
 * write s11.s1p or sparams.s<N>p (Touchstone v1) and fem_result.json
 * (adaptive passes, sweep points, mesh, notes) next to it, in the same
 * results folder layout as `noburf solve`. --gpu runs the factor's big
 * dense updates on WebGPU in float32 (GMRES restores full accuracy), and
 * falls back to CPU threads with a notice when there is no adapter.
 * --float32-factor stores the factor in float32 (half the memory, so about
 * 1.6 times the unknowns under --memory-gb), with GMRES likewise.
 * --out-of-core <GiB> keeps that float32 factor in a file in the output
 * folder with only <GiB> of it in memory (src/fem/chunk_store.ts), and
 * implies --float32-factor.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseProject } from '../project/schema';
import type { Csc } from '../fem/sparse';
import { OUT_OF_CORE_CHUNK_ENTRIES, SupernodalLdl } from '../fem/supernodal';
import { FileChunkStorage } from './file_chunk_storage';
import { availableParallelism } from 'node:os';
import { NodeUpdatePool } from './update_pool';
import { GpuUpdatePool } from './gpu_update_pool';
import type { ParallelUpdate } from '../fem/parallel_update';
import { solveProjectFem } from '../fem/project_driven';
import { femReport, touchstoneImpedanceProblem } from '../fem_report';
import type { ReuseOptions } from '../fem/krylov';

export const FEM_USAGE = 'usage: noburf fem <project.json> [--out <dir>] [--delta-s <tolerance>] [--max-passes <n>] [--max-unknowns <n>] [--order 1|2] [--memory-gb <n>] [--threads <n>] [--gpu] [--float32-factor] [--out-of-core <resident GiB>] [--sweep-gmres-tolerance <x>] [--sweep-gmres-iterations <n>] [--sweep-recycled-solutions <n>]';

export async function runFemCommand(argv: string[]): Promise<void> {
  const [projectPath, ...rest] = argv;
  if (!projectPath) throw new Error(FEM_USAGE);
  let outDir = projectPath.replace(/\.json$/i, '') + '.results';
  const adaptive: { deltaS?: number; maxPasses?: number; maxUnknowns?: number } = {};
  let order: 1 | 2 = 2; // second order: same accuracy at a fraction of the unknowns (docs/fem-driven.md)
  let memoryGb: number | null = null;
  let threads = availableParallelism();
  let gpu = false;
  let float32Factor = false;
  let outOfCoreGib: number | null = null;
  const sweepReuse: ReuseOptions = {};
  for (let n = 0; n < rest.length; n++) {
    const value = Number(rest[n + 1]);
    if (rest[n] === '--out' && rest[n + 1]) outDir = rest[++n];
    else if (rest[n] === '--delta-s' && value > 0) { adaptive.deltaS = value; n++; }
    else if (rest[n] === '--max-passes' && Number.isInteger(value) && value > 0) { adaptive.maxPasses = value; n++; }
    else if (rest[n] === '--max-unknowns' && Number.isInteger(value) && value > 0) { adaptive.maxUnknowns = value; n++; }
    else if (rest[n] === '--order' && (value === 1 || value === 2)) { order = value; n++; }
    else if (rest[n] === '--memory-gb' && value > 0) { memoryGb = value; n++; }
    else if (rest[n] === '--threads' && Number.isInteger(value) && value > 0) { threads = value; n++; }
    else if (rest[n] === '--gpu') gpu = true;
    else if (rest[n] === '--float32-factor') float32Factor = true;
    else if (rest[n] === '--out-of-core' && value > 0) { outOfCoreGib = value; float32Factor = true; n++; }
    else if (rest[n] === '--sweep-gmres-tolerance' && value > 0 && value < 1) { sweepReuse.tolerance = value; n++; }
    else if (rest[n] === '--sweep-gmres-iterations' && Number.isInteger(value) && value > 0) { sweepReuse.maxIterations = value; n++; }
    else if (rest[n] === '--sweep-recycled-solutions' && Number.isInteger(value) && value >= 0) { sweepReuse.recycledSolutions = value; n++; }
    else throw new Error(FEM_USAGE);
  }
  const project = parseProject(JSON.parse(readFileSync(projectPath, 'utf8')));
  const impedanceProblem = touchstoneImpedanceProblem(project);
  if (impedanceProblem) throw new Error(`fem: ${impedanceProblem}`);
  const started = performance.now();
  // The factor's memory cap (supernodal.ts; 2 GB by default, sized for a browser tab).
  // Large dense updates of the factor run on the GPU (gpu_update_pool.ts) or a pool of worker threads (update_pool.ts).
  let pool: (ParallelUpdate & { close(): Promise<void> }) | undefined;
  let factorDevice = `${threads} CPU thread${threads > 1 ? 's' : ''}`;
  const cpu = threads > 1 ? await NodeUpdatePool.start(threads) : undefined;
  pool = cpu;
  if (gpu) {
    const device = await GpuUpdatePool.start().catch((error: Error) => { console.warn(`fem: no WebGPU device (${error.message}); factoring on CPU threads instead`); return undefined; });
    if (device) {
      // The device alone: splitting each update with the CPU threads measured slower (GTX 1660 Ti laptop:
      // 84 s alone, 127-154 s split, 203 s threads only, on the 244k-unknown patch).
      await cpu?.close();
      pool = device;
      factorDevice = `GPU ${device.adapterName} (float32 + GMRES)`;
    }
  }
  if (float32Factor) factorDevice += ', factor stored in float32';
  if (outOfCoreGib !== null) factorDevice += `, out of core with ${outOfCoreGib} GiB in memory`;
  mkdirSync(outDir, { recursive: true });
  const storage = outOfCoreGib === null ? null : new FileChunkStorage(join(outDir, 'factor.bin'));
  console.log(`fem: factor on ${factorDevice}`);
  const outOfCore = storage && outOfCoreGib !== null ? { outOfCore: { storage, residentBytes: outOfCoreGib * 1024 ** 3 }, chunkEntries: OUT_OF_CORE_CHUNK_ENTRIES } : {};
  const factorize = (a: Csc, perm: Int32Array) => {
    const factor = new SupernodalLdl(a, perm, { memoryLimitBytes: memoryGb === null ? undefined : memoryGb * 1024 ** 3, parallel: pool, float32Factor, ...outOfCore });
    const traffic = factor.outOfCoreTraffic;
    if (traffic) console.log(`fem: factor: ${(traffic.bytesWritten / 1024 ** 3).toFixed(2)} GiB written to disk, ${(traffic.bytesRead / 1024 ** 3).toFixed(2)} GiB read back`);
    return factor;
  };
  const result = await solveProjectFem(project, { adaptive, order, factorize, sweepReuse, onProgress: (m) => console.log(`fem: ${m}`) }).finally(() => { storage?.close(); return pool?.close(); });
  const seconds = (performance.now() - started) / 1000;
  const report = femReport(project, result, { order, threads, factorDevice, seconds });
  for (const warning of report.warnings) console.warn(`fem: warning: ${warning}`);
  if (report.touchstone) writeFileSync(join(outDir, report.touchstone.fileName), report.touchstone.text);
  writeFileSync(join(outDir, 'fem_result.json'), JSON.stringify(report.json, null, 2) + '\n');
  console.log(`fem: ${result.converged ? `converged at ${result.checks.map((c) => (c.fHz / 1e9).toFixed(3)).join(', ')} GHz` : 'not converged'} after ${result.passes.length} passes, ${result.sweep.samples.length} sweep solves, ${seconds.toFixed(1)} s; wrote ${outDir}`);
}
