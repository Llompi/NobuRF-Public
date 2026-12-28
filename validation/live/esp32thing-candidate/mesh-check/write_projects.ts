// Mesh convergence inputs for the SparkFun ESP32 Thing: the same project Live builds (same board file, port rule,
// window, air, absorbing layers, analysis), with the 1.6 mm core cut into more uniform cells. Built by Live's own
// ownAntennaProject with its coreCells argument; Live's app always takes the default (6 cells, 0.267 mm), and
// `--core-cells 6` here must reproduce ../624efcf3/project.json byte for byte, which the script checks.
//
//   npx tsx validation/live/esp32thing-candidate/mesh-check/write_projects.ts [--core-cells 6,7,8] [--max-cells 20000000] [--out <folder>] [--listen-ns <ns>]
//
// --listen-ns raises the step limit (analysis.stop.max_steps, 30000 in Live) to the steps that cover that many
// nanoseconds at each level's time step, so finer levels listen as long as coarser ones; the 40 dB energy stop still
// ends a run early. Without it every level keeps Live's 30000 steps.
// Writes core<N>/project.json (the solver text) and core<N>/plan.json (cells, sha256, cell size, where the port node
// landed, notes, and the matching plan match_network.ts --plan reads), and an index in levels.json, to --out (default:
// beside this script). `--core-cells 2 --out /tmp/thing-coarse` makes the small test project fields/README.md uses.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFORMAL_COURANT } from '../../../../src/engine/conformal';
import { timestepSec } from '../../../../src/engine/config';
import { ownAntennaProject } from '../../../../src/live/own_antenna_project';
import { dropBoardFile } from '../../board-search/probe_board';

const BOARD = 'tests/fixtures/live/boards/real/sparkfun-esp32-thing.kicad_pcb.gz';
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_PROJECT = join(HERE, '../624efcf3/project.json');
const APP_SHA256 = 'aea65a559f0a6717c59100fff086a0da120152a9ac2fce2d27b8407213f2f082';

function option(name: string, fallback: string): string {
  const at = process.argv.indexOf(name);
  if (at < 0) return fallback;
  const value = process.argv[at + 1];
  if (!value) throw new Error(`${name} needs a value`);
  return value;
}
const levels = option('--core-cells', '6,7,8').split(',').map(Number);
const maxCells = Number(option('--max-cells', '20000000'));
const outDir = option('--out', HERE);
const listenNs = process.argv.includes('--listen-ns') ? Number(option('--listen-ns', '')) : null;
if (listenNs !== null && !(listenNs > 0)) throw new Error(`--listen-ns takes a time in ns, got ${option('--listen-ns', '')}`);
if (levels.some((n) => !Number.isInteger(n) || n < 1)) throw new Error(`--core-cells takes whole numbers, got ${option('--core-cells', '')}`);

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const round = (v: number) => Number(v.toFixed(4));
const { device, art } = await dropBoardFile(BOARD);
const app = ownAntennaProject(device, art);
if (sha256(JSON.stringify(app.project)) !== APP_SHA256) throw new Error(`Live's default build of the board no longer hashes to ${APP_SHA256}: this branch changed what the app builds`);
if (readFileSync(APP_PROJECT, 'utf8') !== JSON.stringify(app.project)) throw new Error(`${APP_PROJECT} differs from Live's default build`);

const index = levels.map((coreCells) => {
  // Infinity keeps the whole board in the window at every level, as at the app's 0.267 mm; the count is checked below.
  const plan = ownAntennaProject(device, art, Infinity, coreCells);
  const project = plan.project as { mesh: { cell: string; air_margin_cells: { xy: number }; conformal: boolean }; vias: unknown[]; analysis: { stop: { max_steps: number } } };
  const cellMm = Number(project.mesh.cell.replace(' mm', ''));
  if (listenNs !== null) {
    // Live's conformal copper always partly covers cells on a real board, so the run takes the conformal time step.
    if (!project.mesh.conformal) throw new Error('the project is not conformal; its time step is not the one counted here');
    const dtNs = timestepSec({ dxMm: cellMm, courant: CONFORMAL_COURANT } as Parameters<typeof timestepSec>[0]) * 1e9;
    project.analysis.stop.max_steps = Math.ceil(listenNs / dtNs / 100) * 100;
  }
  const text = JSON.stringify(plan.project);
  if (plan.cells > maxCells) throw new Error(`${coreCells} cells through the core is ${plan.cells} cells, over --max-cells ${maxCells}`);
  const sameWindow = (['x0', 'y0', 'x1', 'y1'] as const).every((k) => Math.abs(plan.window[k] - app.window[k]) < 1e-9);
  if (!sameWindow) throw new Error(`${coreCells} cells through the core changed the window: ${JSON.stringify(plan.window)} vs ${JSON.stringify(app.window)}`);
  if (!plan.matching?.port) throw new Error(`${coreCells} cells: the port didn't move to a part on the feed: ${plan.matching?.whyNot ?? 'no feed parts read'}`);
  if (plan.matching.port.part !== app.matching!.port!.part || plan.matching.port.pad !== app.matching!.port!.pad) {
    throw new Error(`${coreCells} cells: the port moved to ${plan.matching.port.part} pad ${plan.matching.port.pad}, not ${app.matching!.port!.part} pad ${app.matching!.port!.pad}`);
  }
  const portPad = device.ownAntenna!.feedParts!.find((p) => p.ref === plan.matching!.port!.part)!.pads.find((q) => q.name === plan.matching!.port!.pad)!;
  const folder = join(outDir, `core${coreCells}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'project.json'), text);
  const entry = {
    coreCells, cellMm, cells: plan.cells, maxSteps: project.analysis.stop.max_steps, projectSha256: sha256(text),
    portNodeMm: [round(plan.feed.xMm), round(plan.feed.yMm)],
    portFromPadCenterMm: round(Math.hypot(plan.feed.xMm - portPad.xMm, plan.feed.yMm - portPad.yMm)),
    portFromAppNodeMm: round(Math.hypot(plan.feed.xMm - app.feed.xMm, plan.feed.yMm - app.feed.yMm)),
    viaCount: project.vias.length,
    airMarginCells: project.mesh.air_margin_cells.xy,
    airMarginMm: round(project.mesh.air_margin_cells.xy * cellMm),
  };
  writeFileSync(join(folder, 'plan.json'), JSON.stringify({
    board: BOARD, ...entry, window: plan.window, centerGHz: plan.centerGHz, analysis: project.analysis,
    notes: plan.notes, roughBecause: plan.roughBecause,
    // What match_network.ts --plan reads.
    bandGHz: plan.bandGHz, ...plan.matching,
  }, null, 1) + '\n');
  console.log(`core${coreCells}: ${cellMm} mm cells, ${plan.cells.toLocaleString('en-US')} cells, port node (${entry.portNodeMm.join(', ')}) mm, ` +
    `${entry.portFromAppNodeMm} mm from the app's, sha256 ${entry.projectSha256.slice(0, 12)}...`);
  return entry;
});
if (index[0]?.coreCells === 6 && index[0].projectSha256 !== APP_SHA256) throw new Error('core6 should be the app project');
writeFileSync(join(outDir, 'levels.json'), JSON.stringify({ board: BOARD, appProjectSha256: APP_SHA256, levels: index }, null, 1) + '\n');
