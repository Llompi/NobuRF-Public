/** Worker of NodeUpdatePool (update_pool.ts): one row range of each dense update. */
import { collectGarbage } from './collect_garbage';
import { parentPort, workerData } from 'node:worker_threads';
import { complexLowerUpdate } from '../fem/supernodal';
import { A_IM, A_RE, BEGIN, COLUMNS, CONTROL, C_IM, C_RE, DEPTH, DONE, END, LDW, SEQ, STOPPED, W_IM, W_RE, rebuildViews, type SharedViews } from '../fem/update_protocol';

const control: Int32Array = workerData.control;
const o = CONTROL * (workerData.slot as number);
let floats: Array<Float64Array | Float32Array> = [];
let ints: Int32Array[] = [];
let seen = 0;

const finish = (sequence: number) => { Atomics.store(control, o + DONE, sequence); Atomics.notify(control, o + DONE); };
process.on('exit', () => finish(STOPPED)); // never leave the main thread waiting on a dead worker

parentPort!.on('message', (message: SharedViews & { sequence: number }) => {
  ({ floats, ints } = rebuildViews(message));
  if (floats.length === 0) collectGarbage();
  // A bind's sequence is newer than SEQ holds, so the loop below starts runs only past it.
  seen = message.sequence;
  finish(seen);
});

parentPort!.postMessage('ready');
loop();

/**
 * Run each new sequence (strictly newer than the last seen run or bind),
 * yielding to the event loop on idle timeouts so bind messages arrive.
 * The only loop: the message handler never starts another.
 */
function loop(): void {
  for (;;) {
    const sequence = Atomics.load(control, o + SEQ);
    if (sequence <= seen) {
      if (Atomics.wait(control, o + SEQ, sequence, 50) === 'timed-out') { setTimeout(loop, 0); return; }
      continue;
    }
    seen = sequence;
    try {
      complexLowerUpdate(
        control[o + END], control[o + COLUMNS], control[o + DEPTH],
        floats[control[o + A_RE]], floats[control[o + A_IM]], ints[0],
        floats[control[o + W_RE]], floats[control[o + W_IM]], control[o + LDW],
        floats[control[o + C_RE]], floats[control[o + C_IM]], ints[1],
        control[o + BEGIN],
      );
      finish(seen);
    } catch (error) {
      console.error(error);
      finish(-seen);
    }
  }
}
