// Drop a board file on Live (as the app does) and report what it reads: size, parts, antenna, and whether its own
// antenna solves. With an output path, also write the own-antenna project the app builds for it, and beside it
// (<name>.matching.json) the parts on the antenna's feed that go on after the solve.
// npx tsx validation/live/board-search/probe_board.ts <board file (.kicad_pcb, .brd, .gz)> [project.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { gunzipSync } from 'fflate';
import { boardArt } from '../../../src/live/device/formats/board_design';
import { openFiles } from '../../../src/live/device/open_file';
import { deviceStore } from '../../../src/live/device/state';
import { ownAntennaProject } from '../../../src/live/own_antenna_project';

export async function dropBoardFile(path: string) {
  let bytes: Uint8Array = new Uint8Array(readFileSync(path));
  let name = basename(path);
  if (name.endsWith('.gz')) { bytes = gunzipSync(bytes); name = name.slice(0, -3); }
  const [one] = await openFiles([new File([new Uint8Array(bytes)], name)]);
  if (!one.opened) throw new Error(one.error);
  const device = deviceStore.get().device;
  return { device, art: boardArt(device.art)!, report: one };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [path, out] = process.argv.slice(2);
  const { device, art, report } = await dropBoardFile(path);
  const parts = device.parts.map((p) => `${p.id}:${p.kind}:${p.watts.toFixed(2)}W`);
  const watts = device.parts.reduce((s, p) => s + p.watts, 0);
  const own = device.ownAntenna;
  const summary: Record<string, unknown> = {
    file: basename(path), board: device.board, hasAntenna: device.hasAntenna,
    own: own ? { ref: own.ref, footprint: own.footprint, box: [own.x0Mm, own.y0Mm, own.x1Mm, own.y1Mm], pads: own.pads.map((p) => `${p.name}:${p.net}:${p.side}`), unsolvableBecause: own.unsolvableBecause } : null,
    parts: parts.length, watts: Number(watts.toFixed(2)), partList: parts,
    report: (report as any).report ?? undefined,
  };
  if (own && !own.unsolvableBecause) {
    try {
      const plan = ownAntennaProject(device, art);
      summary.plan = { window: plan.window, feed: plan.feed, cells: plan.cells, notes: plan.notes, rough: plan.roughBecause, matching: plan.matching };
      if (out) {
        writeFileSync(out, JSON.stringify(plan.project, null, 1));
        // The parts on the feed, for match_network.ts --plan to put on the solved impedance.
        if (plan.matching) writeFileSync(out.replace(/\.json$/, '') + '.matching.json', JSON.stringify({ bandGHz: plan.bandGHz, ...plan.matching }, null, 1));
      }
    } catch (e) { summary.planError = String(e); }
  }
  console.log(JSON.stringify(summary, null, 1));
}
