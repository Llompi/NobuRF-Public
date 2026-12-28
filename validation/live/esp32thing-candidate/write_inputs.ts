// Writes the laptop run's inputs for the SparkFun ESP32 Thing: the solver project exactly as Live posts it to its solve
// worker (JSON.stringify(plan.project), so its sha256 is the one a run can check), and the plan beside it: where the
// port is, the notes, the cell count and the `matching` the board's parts give, in the shape
// validation/live/board-search/match_network.ts --plan reads.
//
//   npx tsx validation/live/esp32thing-candidate/write_inputs.ts <output folder>
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ownAntennaProject } from '../../../src/live/own_antenna_project';
import { dropBoardFile } from '../board-search/probe_board';

const BOARD = 'tests/fixtures/live/boards/real/sparkfun-esp32-thing.kicad_pcb.gz';
const folder = process.argv[2];
if (!folder) throw new Error('Give the output folder: npx tsx validation/live/esp32thing-candidate/write_inputs.ts <folder>');

const { device, art } = await dropBoardFile(BOARD);
const plan = ownAntennaProject(device, art);
const { feedParts: _, ...noFeedParts } = device.ownAntenna!;
const before = ownAntennaProject({ ...device, ownAntenna: noFeedParts }, art);
if (!plan.matching?.port) throw new Error(`The port didn't move to a part on the feed: ${plan.matching?.whyNot ?? 'no feed parts read'}`);
const portPad = device.ownAntenna!.feedParts!.find((p) => p.ref === plan.matching!.port!.part)!.pads.find((q) => q.name === plan.matching!.port!.pad)!;
const text = JSON.stringify(plan.project);
const round = (v: number) => Number(v.toFixed(4));
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'project.json'), text);
writeFileSync(join(folder, 'plan.json'), JSON.stringify({
  board: BOARD,
  projectSha256: createHash('sha256').update(text).digest('hex'),
  cells: plan.cells, window: plan.window, centerGHz: plan.centerGHz,
  portPlace: {
    part: plan.matching.port.part, pad: plan.matching.port.pad, net: plan.matching.port.net,
    nodeMm: [round(plan.feed.xMm), round(plan.feed.yMm)], padCenterMm: [round(portPad.xMm), round(portPad.yMm)],
    fromPadCenterMm: round(Math.hypot(plan.feed.xMm - portPad.xMm, plan.feed.yMm - portPad.yMm)),
    oldNodeMm: [round(before.feed.xMm), round(before.feed.yMm)], oldPad: before.feed.pad,
    fromOldNodeMm: round(Math.hypot(plan.feed.xMm - before.feed.xMm, plan.feed.yMm - before.feed.yMm)),
  },
  notes: plan.notes, roughBecause: plan.roughBecause,
  // What match_network.ts --plan reads.
  bandGHz: plan.bandGHz, ...plan.matching,
}, null, 1) + '\n');
console.log(`Wrote ${folder}: port on ${plan.matching.port.part} pad ${plan.matching.port.pad}, ${plan.cells} cells`);
