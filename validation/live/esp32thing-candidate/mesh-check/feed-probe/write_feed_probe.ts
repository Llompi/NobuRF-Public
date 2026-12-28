// The ESP32 Thing's feed alone, as a two-port, at any number of cells through the core: the copper of Live's own
// project (ownAntennaProject, the board's front and back copper and vias) cut to a window round the feed line. Port 1
// is drawn at C8's pad 2 centre and port 2 at the node Live fed at pad ANT on the a619b4bd laptop run (0.267 mm, the
// board without feed parts); the solver puts each on its nearest node, which for port 1 is the node Live's own project
// feeds at every level here. Air 3 mm deep round it instead of a tenth of a wavelength: this is a line over a ground
// plane, not an antenna. Nothing here is Live's app path; it only cuts Live's project. Past 11 cells through the core
// the whole board is over the solver's 50 million cells, so the copper and vias come from the 11-cell project and only
// the cell changes.
//
//   npx tsx validation/live/esp32thing-candidate/mesh-check/feed-probe/write_feed_probe.ts 6,7,8,10,12
//
// Writes core<N>/project.json beside this script and an index in levels.json.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clipPolygonToRect } from '../../../../../src/import/section';
import { ownAntennaProject } from '../../../../../src/live/own_antenna_project';
import { dropBoardFile } from '../../../board-search/probe_board';

const BOARD = 'tests/fixtures/live/boards/real/sparkfun-esp32-thing.kicad_pcb.gz';
const HERE = dirname(fileURLToPath(import.meta.url));
/** The window, board mm: the feed from C8 (y 46.7) to pad ANT (y 51.9) with 3 to 5 mm of its ground each side. */
const WINDOW = { x0: 7, y0: 43, x1: 17 };
/** How far above port 2 the window ends: the antenna's stub and ground tabs up to there stay in, a short piece. */
const ABOVE_PORT2_MM = 0.5;
const AIR_MM = 3;
const levels = (process.argv[2] ?? '6,7,8').split(',').map(Number);

const { device, art } = await dropBoardFile(BOARD);
const mm = (v: number) => `${Number(v.toFixed(4))} mm`;
const num = (s: string) => Number(s.split(' ')[0]);
type Shape = { id: string; op: string; polygon: [string, string][] };

/** The most cells through the core whose whole-board project the solver still takes (50 million cells). */
const MOST_FULL_CORE_CELLS = 11;
const C8_PAD2: [number, number] = [12.9032, 47.205];

// Port 2's place: Live's node at pad ANT on the 0.267 mm mesh with no feed parts, as on the a619b4bd laptop run.
const atAnt = ownAntennaProject({ ...device, ownAntenna: { ...device.ownAntenna!, feedParts: undefined } }, art);
const port2 = (atAnt.project as { ports: Array<{ x: string; y: string }> }).ports.map((q) => [num(q.x), num(q.y)])[0];

const index = levels.map((coreCells) => {
  const plan = ownAntennaProject(device, art, Infinity, Math.min(coreCells, MOST_FULL_CORE_CELLS));
  if (plan.matching?.port?.part !== 'C8') throw new Error(`core${coreCells}: the port isn't on C8`);
  const p = plan.project as { geometry: Record<string, Shape[]>; vias?: Array<{ id: string; x: string; y: string; drill: string; between: string[] }>; mesh: { cell: string }; ports: Array<{ x: string; y: string }>; analysis: Record<string, unknown> };
  // The cell as Live's project writes it, and the window's corner on a mesh line of the whole board's mesh (lines at
  // whole cells from the board's corner), so every copper edge lands on the cut's mesh where it lands on the board's.
  const cell = Number((1.6 / coreCells).toFixed(4));
  const port1 = C8_PAD2;
  const w = { x0: Math.floor(WINDOW.x0 / cell) * cell, y0: Math.floor(WINDOW.y0 / cell) * cell, x1: WINDOW.x1, y1: port2[1] + ABOVE_PORT2_MM };
  const clip = (shapes: Shape[]) => shapes.flatMap((s) => clipPolygonToRect(s.polygon.map(([x, y]) => [num(x), num(y)] as [number, number]), w)
    .filter((q) => q.length >= 3).map((q, k) => ({ id: `${s.id}-${k + 1}`, op: s.op, polygon: q.map(([x, y]) => [mm(x - w.x0), mm(y - w.y0)]) })));
  const air = Math.ceil(AIR_MM / cell);
  const project = {
    ...plan.project,
    name: `esp32thing-feed-core${coreCells}`,
    board: { outline: [[mm(0), mm(0)], [mm(w.x1 - w.x0), mm(0)], [mm(w.x1 - w.x0), mm(w.y1 - w.y0)], [mm(0), mm(w.y1 - w.y0)]] },
    geometry: Object.fromEntries(Object.entries(p.geometry).map(([layer, shapes]) => [layer, clip(shapes)])),
    vias: (p.vias ?? []).filter((v) => num(v.x) > w.x0 && num(v.x) < w.x1 && num(v.y) > w.y0 && num(v.y) < w.y1)
      .map((v) => ({ ...v, x: mm(num(v.x) - w.x0), y: mm(num(v.y) - w.y0) })),
    ports: [
      { id: 'c8', x: mm(port1[0] - w.x0), y: mm(port1[1] - w.y0), between: ['bottom', 'top'], reference_impedance_ohm: 50 },
      { id: 'ant', x: mm(port2[0] - w.x0), y: mm(port2[1] - w.y0), between: ['bottom', 'top'], reference_impedance_ohm: 50 },
    ],
    mesh: { ...(plan.project as { mesh: object }).mesh, cell: `${cell} mm`, air_margin_cells: { xy: air, below: air, above: air } },
    analysis: { ...p.analysis, stop: { energy_decay_db: 50, max_steps: 60000 } },
  };
  const text = JSON.stringify(project);
  const folder = join(HERE, `core${coreCells}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'project.json'), text);
  const entry = { coreCells, cellMm: cell, copperFromCoreCells: Math.min(coreCells, MOST_FULL_CORE_CELLS), window: w, port1Board: port1, port2Board: port2, sha256: createHash('sha256').update(text).digest('hex') };
  console.log(`core${coreCells}: ${cell.toFixed(4)} mm, port 1 (C8) drawn at (${port1.join(', ')}), port 2 (ANT) drawn at (${port2.join(', ')})`);
  return entry;
});
writeFileSync(join(HERE, 'levels.json'), JSON.stringify({ board: BOARD, levels: index }, null, 1) + '\n');
