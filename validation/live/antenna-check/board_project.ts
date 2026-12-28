import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'fflate';
import { boardArt } from '../../../src/live/device/formats/board_design';
import { openFiles } from '../../../src/live/device/open_file';
import { deviceStore } from '../../../src/live/device/state';
import { ownAntennaProject } from '../../../src/live/own_antenna_project';

export async function dropBoard(file: string) {
  let bytes: Uint8Array = new Uint8Array(readFileSync(`tests/fixtures/live/boards/real/${file}`));
  let name = file;
  if (name.endsWith('.gz')) { bytes = gunzipSync(bytes); name = name.slice(0, -3); }
  const [one] = await openFiles([new File([new Uint8Array(bytes)], name)]);
  if (!one.opened) throw new Error(one.error);
  const device = deviceStore.get().device;
  return { device, art: boardArt(device.art)! };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2], out = process.argv[3];
  const { device, art } = await dropBoard(file);
  const plan = ownAntennaProject(device, art);
  writeFileSync(out, JSON.stringify(plan.project, null, 1));
  console.log(JSON.stringify({ board: device.board, own: { ...device.ownAntenna, pads: device.ownAntenna?.pads }, window: plan.window, feed: plan.feed, cells: plan.cells, notes: plan.notes, rough: plan.roughBecause }, null, 1));
}
