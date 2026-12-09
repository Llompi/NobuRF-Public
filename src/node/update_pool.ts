/**
 * Node worker-thread pool for the supernodal factor's dense updates
 * (src/fem/parallel_update.ts). Each worker holds the shared arrays and
 * waits on its own control block; a run writes the parameters, wakes every
 * worker, does the first row range itself and waits for the rest.
 */
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { complexLowerUpdate } from '../fem/supernodal';
import { balancedRowSplit, type ArrayPair, type ParallelUpdate } from '../fem/parallel_update';
import { A_IM, A_RE, BEGIN, COLUMNS, CONTROL, C_IM, C_RE, DEPTH, END, LDW, SEQ, W_IM, W_RE, describeViews, waitDone } from '../fem/update_protocol';

export class NodeUpdatePool implements ParallelUpdate {
  readonly threads: number;
  private readonly workers: Worker[] = [];
  private readonly control: Int32Array;
  private floats: Array<Float64Array | Float32Array> = [];
  private ints: Int32Array[] = [];
  private sequence = 0;

  private constructor(threads: number) {
    this.threads = threads;
    this.control = new Int32Array(new SharedArrayBuffer(4 * CONTROL * this.threads));
  }

  /**
   * Start a pool of `threads` (the calling thread counts as one). Resolves
   * once every worker has loaded, so a worker that cannot start fails here
   * and never leaves a run waiting on it.
   */
  static async start(threads = availableParallelism()): Promise<NodeUpdatePool> {
    const pool = new NodeUpdatePool(Math.max(1, threads));
    const url = new URL('./update_worker.ts', import.meta.url);
    // From TypeScript sources (tsx, vitest) the worker needs the same loader.
    const execArgv = url.pathname.endsWith('.ts') ? ['--import', 'tsx'] : undefined;
    await Promise.all(Array.from({ length: pool.threads - 1 }, (_, k) => new Promise<void>((resolve, reject) => {
      const worker = new Worker(url, { workerData: { control: pool.control, slot: k + 1 }, execArgv });
      worker.once('message', () => { worker.unref(); resolve(); }); // idle workers never keep the process alive
      worker.once('error', reject);
      pool.workers.push(worker);
    })).map((p) => p.catch(async (error) => { await pool.close(); throw error; })));
    return pool;
  }

  allocateFloat64(length: number): Float64Array {
    return new Float64Array(new SharedArrayBuffer(8 * length));
  }

  allocateFloat32(length: number): Float32Array {
    return new Float32Array(new SharedArrayBuffer(4 * length));
  }

  allocateInt32(length: number): Int32Array {
    return new Int32Array(new SharedArrayBuffer(4 * length));
  }

  bind(floats: Array<Float64Array | Float32Array>, ints: Int32Array[]): void {
    for (const a of [...floats, ...ints]) if (!(a.buffer instanceof SharedArrayBuffer)) throw new Error('NodeUpdatePool.bind: arrays must come from allocateFloat64 / allocateFloat32 / allocateInt32');
    this.floats = floats;
    this.ints = ints;
    // Workers take the arrays by message, then acknowledge through their control block.
    this.sequence++;
    for (const worker of this.workers) worker.postMessage({ ...describeViews(floats, ints), sequence: this.sequence });
    this.waitAll();
  }

  run(rows: number, columns: number, depth: number, a: ArrayPair, w: ArrayPair, ldw: number, c: ArrayPair): void {
    const bounds = balancedRowSplit(rows, columns, this.threads);
    this.sequence++;
    for (let t = 1; t < this.threads; t++) {
      const o = CONTROL * t;
      const ctl = this.control;
      ctl[o + COLUMNS] = columns; ctl[o + DEPTH] = depth; ctl[o + A_RE] = a[0]; ctl[o + A_IM] = a[1];
      ctl[o + W_RE] = w[0]; ctl[o + W_IM] = w[1]; ctl[o + LDW] = ldw; ctl[o + C_RE] = c[0]; ctl[o + C_IM] = c[1];
      ctl[o + BEGIN] = bounds[t]; ctl[o + END] = bounds[t + 1];
      Atomics.store(ctl, o + SEQ, this.sequence);
      Atomics.notify(ctl, o + SEQ);
    }
    const f = this.floats, i = this.ints;
    complexLowerUpdate(bounds[1], columns, depth, f[a[0]], f[a[1]], i[0], f[w[0]], f[w[1]], ldw, f[c[0]], f[c[1]], i[1], 0);
    this.waitAll();
  }

  /** Wait for every worker (none may still be writing the shared arrays), then report a failure. */
  private waitAll(): void {
    let failed = 0;
    for (let t = 1; t < this.threads; t++) if (!waitDone(this.control, CONTROL * t, this.sequence, `update worker ${t}`)) failed++;
    if (failed > 0) throw new Error(`${failed} update worker(s) failed (see the error above)`);
  }

  /** Stop the workers (the pool cannot be used afterwards). */
  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
