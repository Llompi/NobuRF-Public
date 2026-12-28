import { demoDevice } from '../src/live/device/device';
import { deviceStore } from '../src/live/device/state';

/**
 * Start over, then put the made-up wireless sensor (0.3.0's demo, in the starter box) on the bench as a fresh board, for
 * tests written about that board's parts, vents and size. Live opens with another board now (demo_board.ts).
 */
export function madeUpSensorOnBench(): void {
  deviceStore.reset();
  deviceStore.load(demoDevice(), 'The made-up sensor', true);
}
