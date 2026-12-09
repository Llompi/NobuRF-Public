/**
 * A full garbage collection in this thread. The update pools' workers call
 * it when the pool unbinds a factor: an idle worker allocates almost nothing,
 * so it would otherwise never collect, and a SharedArrayBuffer stays alive
 * while any thread still holds it (measured: every factor's arrays piled up,
 * 11 GB by the third adaptive pass of the patch).
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

export function collectGarbage(): void {
  gc();
}
