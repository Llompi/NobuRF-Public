/**
 * Open every third-party board file fetched by scripts/fetch_live_board_corpus.sh the way a drop on the bench does,
 * and write what each import read, guessed and left out to validation/live/board-import-corpus.json.
 * Usage: npm run live:board-corpus [-- <corpus dir>]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { openFiles } from '../../src/live/device/open_file';
import { deviceStore } from '../../src/live/device/state';

const root = join(process.argv[2] ?? '.cache/live-board-corpus', 'OdbDesignTestData', 'TEST_DATA');
const FILES = [
  'FILES/IPC2581/testcase3-revc/testcase3-revc-full.xml',
  'FILES/IPC2581/testcase9-revc/testcase9-revc-full.xml',
  'FILES/IPC2581/testcase11-revc/testcase11-rdgflx-revc-full.xml',
  'FILES/IPC2581/switch_board.xml',
  'FILES/IPC2581/led_power_board.xml',
  'FILES/IPC2581/beaglebone_black_revb6.xml',
  'sample_design.tgz',
  'designodb_rigidflex.tgz',
];
if (!existsSync(root)) throw new Error(`No corpus at ${root}: run scripts/fetch_live_board_corpus.sh first.`);

const results = [];
for (const rel of FILES) {
  const path = join(root, rel);
  if (!existsSync(path)) { results.push({ file: rel, error: 'not in the corpus' }); continue; }
  const file = new File([readFileSync(path)], basename(path));
  const t0 = performance.now();
  const [one] = await openFiles([file]);
  const ms = Math.round(performance.now() - t0);
  if (!one.opened) { results.push({ file: rel, ms, error: one.error }); continue; }
  const d = deviceStore.get().device;
  results.push({
    file: rel, ms,
    boardMm: [d.board.lengthMm, d.board.widthMm, d.board.thicknessMm].map((v) => Math.round(v * 100) / 100),
    copperLayers: d.board.copperLayers, parts: d.parts.length, screws: d.screws.length,
    read: one.opened.report.read, guessed: one.opened.report.guessed, skipped: one.opened.report.skipped,
  });
  console.log(`${rel}: ${ms} ms, ${d.board.lengthMm.toFixed(1)} x ${d.board.widthMm.toFixed(1)} mm, ${d.parts.length} parts`);
}
const out = 'validation/live/board-import-corpus.json';
writeFileSync(out, JSON.stringify({ source: 'https://github.com/nam20485/OdbDesignTestData @ b58ab88253b979df5fbcee56f1afb64263d4cf97', results }, null, 2) + '\n');
console.log(`Wrote ${out}`);
