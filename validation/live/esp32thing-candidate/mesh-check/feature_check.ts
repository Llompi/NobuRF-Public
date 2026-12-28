// How the ESP32 Thing's antenna, feed line, port and vias land on each mesh-check level, read from the solver's own
// rasteriser (src/project/rasterise.ts): the same model a solve runs, with each top-copper edge's covered fraction taken
// back from its curl coefficient (0: PEC, wholly covered; the dielectric's value: bare; between: conformal, partly
// covered). Nothing is solved.
//
//   npx tsx validation/live/esp32thing-candidate/mesh-check/feature_check.ts [level ...] [--compare]
//
// Levels are the folders beside this script (core6 core7 core8 ...); default: every level in levels.json. --compare
// adds the feed lines of the ESP32 Thing and two other SparkFun boards (ESP8266 Thing Dev, nRF52832 breakout) on Live's
// own default project for each, read from the mesh lines and drawn copper alone (planGrid, no per-edge model). Writes
// feature-check.json beside this script.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownAntennaProject } from '../../../../src/live/own_antenna_project';
import { paint, planGrid, rasterise } from '../../../../src/project/rasterise';
import { resolveProject, type ResolvedShape } from '../../../../src/project/resolve';
import { parseProject } from '../../../../src/project/schema';
import { dropBoardFile } from '../../board-search/probe_board';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const compare = args.includes('--compare');
const named = args.filter((a) => !a.startsWith('--'));
const { levels } = JSON.parse(readFileSync(join(HERE, 'levels.json'), 'utf8')) as { levels: Array<{ coreCells: number }> };
const folders = named.length ? named : levels.map((l) => `core${l.coreCells}`);
const r3 = (v: number) => Number(v.toFixed(3));

// ---------------------------------------------------------------- the board's own features (drawn, board mm)

// The antenna footprint is one copper polygon (the board file's E1): an inverted-F whose long arm runs along the top
// edge, shorted to ground at the left and through pads GND and GND2, fed up a 0.46 mm stub from pad ANT. Its straight
// features, as drawn (the window's corner is the board's, so project and board coordinates are the same):
const ANTENNA: Array<{ name: string; axis: 'x' | 'y'; from: number; to: number; kind: 'copper' | 'gap'; at: [number, number] }> = [
  { name: 'feed stub width (pad ANT up to the arm)', axis: 'x', from: 10.9447, to: 11.4073, kind: 'copper', at: [52.0, 53.6] },
  { name: 'gap, feed stub to ground tab (GND pad)', axis: 'x', from: 10.4973, to: 10.9447, kind: 'gap', at: [51.5, 53.4] },
  { name: 'gap, ground bar to the feed band', axis: 'y', from: 53.4663, to: 54.1237, kind: 'gap', at: [3.0, 10.4] },
  { name: 'feed band width', axis: 'y', from: 54.1237, to: 55.3363, kind: 'copper', at: [7.4, 10.4] },
  { name: 'gap, feed band to the block under the arm', axis: 'y', from: 55.3363, to: 56.1337, kind: 'gap', at: [7.4, 8.2] },
  { name: 'long arm width', axis: 'y', from: 57.1337, to: 58.3463, kind: 'copper', at: [11.5, 24.9] },
  { name: 'ground bar width', axis: 'y', from: 52.1737, to: 53.4663, kind: 'copper', at: [0.4, 7.2] },
  { name: 'shorting column width (left end)', axis: 'x', from: 0.3147, to: 2.4973, kind: 'copper', at: [53.5, 56.1] },
];

/** Mesh lines strictly inside (from, to), and the interval in cells. */
function linesInside(lines: Float64Array, from: number, to: number) {
  const inside = Array.from(lines).filter((v) => v > from + 1e-9 && v < to - 1e-9);
  return { cells: (to - from) / (lines[1] - lines[0]), lines: inside.length, firstFromEdgeMm: inside.length ? inside[0] - from : null, lastFromEdgeMm: inside.length ? to - inside[inside.length - 1] : null };
}

/** The copper intervals along a line at `y` (rows) or `x` (columns), from `lo` to `hi`, sampled every 2 micron. */
function copperRuns(shapes: ResolvedShape[], axis: 'x' | 'y', at: number, lo: number, hi: number): Array<[number, number]> {
  const step = 0.002, runs: Array<[number, number]> = [];
  let start: number | null = null;
  for (let v = lo; v <= hi + 1e-12; v += step) {
    const on = axis === 'x' ? paint(shapes, v, at) : paint(shapes, at, v);
    if (on && start === null) start = v;
    if (!on && start !== null) { runs.push([start, v - step]); start = null; }
  }
  if (start !== null) runs.push([start, hi]);
  return runs;
}

/**
 * The feed line from the port toward the antenna, row by row (mesh lines of y, or of x when the line runs along x):
 * the copper run under the line, tracked from the port's node; the drawn gap to the next copper each side; and how
 * many mesh lines fall in the line and in each gap.
 */
function feedRows(shapes: ResolvedShape[], lines: { x: Float64Array; y: Float64Array }, port: [number, number], toward: [number, number], reachMm = 1.5) {
  const alongY = Math.abs(toward[1] - port[1]) >= Math.abs(toward[0] - port[0]);
  const [along, across] = alongY ? [lines.y, lines.x] : [lines.x, lines.y];
  const [a0, a1] = alongY ? [port[1], toward[1]] : [port[0], toward[0]];
  const rows = Array.from(along).filter((v) => v >= Math.min(a0, a1) - 1e-9 && v <= Math.max(a0, a1) + 1e-9).sort((p, q) => (a1 > a0 ? p - q : q - p));
  let centre = alongY ? port[0] : port[1];
  const out: Array<{ at: number; line: [number, number]; gapLow: number | null; gapHigh: number | null; linesInLine: number; linesInGapLow: number | null; linesInGapHigh: number | null }> = [];
  for (const at of rows) {
    const runs = copperRuns(shapes, alongY ? 'x' : 'y', at, centre - 4, centre + 4);
    const k = runs.findIndex(([p, q]) => p <= centre + 1e-9 && q >= centre - 1e-9);
    if (k < 0) break;
    const [p, q] = runs[k];
    const low = k > 0 && p - runs[k - 1][1] <= reachMm ? p - runs[k - 1][1] : null;
    const high = k < runs.length - 1 && runs[k + 1][0] - q <= reachMm ? runs[k + 1][0] - q : null;
    const count = (from: number, to: number) => Array.from(across).filter((v) => v > from + 1e-9 && v < to - 1e-9).length;
    out.push({
      at, line: [p, q], gapLow: low, gapHigh: high, linesInLine: count(p, q),
      linesInGapLow: low === null ? null : count(p - low, p), linesInGapHigh: high === null ? null : count(q, q + high),
    });
    centre = (p + q) / 2;
  }
  const gaps = out.flatMap((r) => [[r.gapLow, r.linesInGapLow], [r.gapHigh, r.linesInGapHigh]] as Array<[number | null, number | null]>).filter(([g]) => g !== null) as Array<[number, number]>;
  const sorted = gaps.map(([g]) => g).sort((p, q) => p - q);
  const cell = along[1] - along[0];
  return {
    runsAlong: alongY ? 'y' : 'x', rows: out.length,
    lineWidthMm: { min: r3(Math.min(...out.map((r) => r.line[1] - r.line[0]))), median: r3(median(out.map((r) => r.line[1] - r.line[0]))) },
    gapsBesideLine: gaps.length,
    gapMm: { min: r3(sorted[0]), median: r3(median(sorted)), max: r3(sorted[sorted.length - 1]) },
    gapCells: { min: r3(sorted[0] / cell), median: r3(median(sorted) / cell) },
    gapsWithNoMeshLine: gaps.filter(([, n]) => n === 0).length,
    shareOfGapsWithNoMeshLine: r3(gaps.filter(([, n]) => n === 0).length / Math.max(1, gaps.length)),
    rowsWithOneLineOrNoneInLine: out.filter((r) => r.linesInLine <= 1).length,
    rowsDetail: out.map((r) => ({ at: r3(r.at), line: r.line.map(r3), gapLow: r.gapLow === null ? null : r3(r.gapLow), gapHigh: r.gapHigh === null ? null : r3(r.gapHigh), linesInLine: r.linesInLine, linesInGapLow: r.linesInGapLow, linesInGapHigh: r.linesInGapHigh })),
  };
}

function median(xs: number[]): number {
  const s = [...xs].sort((p, q) => p - q);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
}

// ---------------------------------------------------------------- one level, on the solver's own model

const C8_PAD2 = { x: 12.9032, y: 47.205 };
const ANT_PAD = { x: 11.176, y: 51.665 };

function level(folder: string) {
  const text = readFileSync(join(HERE, folder, 'project.json'), 'utf8');
  const project = parseProject(JSON.parse(text));
  const resolved = resolveProject(project);
  const t0 = performance.now();
  const { model } = rasterise(project);
  const seconds = (performance.now() - t0) / 1e3;
  const { nx, ny, nz } = model.grid;
  const N = nx * ny * nz;
  const { x, y, z } = model.mesh;
  const dx = x[1] - x[0];
  // The planes of the bottom and top copper: z = 0 and the core's top, as the rasteriser snaps it.
  const nearest = (lines: Float64Array, v: number) => Array.from(lines).reduce((b, l, i) => (Math.abs(l - v) <= Math.abs(lines[b] - v) ? i : b), 0);
  const kBottom = nearest(z, 0), kTop = nearest(z, Math.round(1.6 / dx) * dx);
  // The bare board's curl coefficient on a plane: the largest over the board's inside (partly covered edges have less).
  const bare = (k: number) => {
    let best = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (x[i] < 0.5 || x[i] > 24.9 || y[j] < 0.5 || y[j] > 58.4) continue;
      best = Math.max(best, model.eCurl[i + nx * j + nx * ny * k], model.eCurl[N + i + nx * j + nx * ny * k]);
    }
    return best;
  };
  const refTop = bare(kTop), refBottom = bare(kBottom);
  const covered = (component: 0 | 1, i: number, j: number, k: number) => {
    const c = model.eCurl[component * N + i + nx * j + nx * ny * k];
    return c === 0 ? 1 : Math.max(0, 1 - c / (k === kTop ? refTop : refBottom));
  };
  const pecAtNode = (i: number, j: number, k: number) => [covered(0, i - 1, j, k), covered(0, i, j, k), covered(1, i, j - 1, k), covered(1, i, j, k)];

  // The antenna's straight features: mesh lines inside each, and whether the rasteriser made them PEC (copper) or left
  // them bare (gaps) all along the feature.
  const antenna = ANTENNA.map((f) => {
    const across = f.axis === 'x' ? x : y, along = f.axis === 'x' ? y : x;
    const inside = linesInside(across, f.from, f.to);
    const alongNodes = Array.from(along.keys()).filter((n) => along[n] > f.at[0] && along[n] < f.at[1]);
    const acrossNodes = Array.from(across.keys()).filter((n) => across[n] > f.from + 1e-9 && across[n] < f.to - 1e-9);
    // The edges that run along the feature at each line inside it: Ey edges for a feature across x, Ex for one across y.
    const along1 = alongNodes.slice(0, -1);
    const fractions = acrossNodes.flatMap((a) => along1.map((b) => (f.axis === 'x' ? covered(1, a, b, kTop) : covered(0, b, a, kTop))));
    return {
      name: f.name, kind: f.kind, drawnMm: r3(f.to - f.from), cells: r3(inside.cells), meshLinesInside: inside.lines,
      firstLineFromEdgeMm: inside.firstFromEdgeMm === null ? null : r3(inside.firstFromEdgeMm), lastLineFromEdgeMm: inside.lastFromEdgeMm === null ? null : r3(inside.lastFromEdgeMm),
      edgesAlongInside: fractions.length,
      pecEdgesAlongInside: fractions.filter((v) => v === 1).length,
      bareEdgesAlongInside: fractions.filter((v) => v === 0).length,
    };
  });

  // The port: its node, how far from C8's pad 2, and the copper round it on both planes.
  const port = model.ports[0];
  const portMm: [number, number] = [x[port.i], y[port.j]];
  const portInfo = {
    nodeMm: portMm.map(r3), fromPadCentreMm: r3(Math.hypot(portMm[0] - C8_PAD2.x, portMm[1] - C8_PAD2.y)),
    zCells: port.k1 - port.k0, topEdgesCovered: pecAtNode(port.i, port.j, kTop).map(r3), bottomEdgesCovered: pecAtNode(port.i, port.j, kBottom).map(r3),
  };
  // The C8 pad the port sits on: mesh lines across it, and its clearance to the ground pour each side, in cells.
  const padRows = feedRows(resolved.copper.top, { x, y }, portMm, [portMm[0], portMm[1] + 0.001]);
  const pad = { across: linesInside(x, 12.4032, 13.4032), up: linesInside(y, 46.655, 47.755) };

  // The feed line from the port to pad ANT, row by row.
  const feed = feedRows(resolved.copper.top, { x, y }, portMm, [ANT_PAD.x, ANT_PAD.y - 0.25]);

  // Vias round the antenna and its feed: the node each takes, how far it moved, and whether the copper round that node
  // is PEC on each plane (a via whose node has only partly covered edges joins its copper through a capacitance only).
  const vias = resolved.vias.map((v) => ({ id: v.id, x: v.xMm, y: v.yMm }))
    .filter((v) => v.y > 43 && v.x > 0 && v.x < 25.4)
    .map((v) => {
      const i = nearest(x, v.x), j = nearest(y, v.y);
      const top = pecAtNode(i, j, kTop), bottom = pecAtNode(i, j, kBottom);
      return { id: v.id, drawnMm: [v.x, v.y], nodeMm: [r3(x[i]), r3(y[j])], movedMm: r3(Math.hypot(x[i] - v.x, y[j] - v.y)), topPec: top.some((f) => f === 1), bottomPec: bottom.some((f) => f === 1), topTouched: top.some((f) => f > 0) };
    });

  return {
    folder, cellMm: r3(dx), grid: [nx, ny, nz], rasteriseSeconds: r3(seconds), planes: { bottom: kBottom, top: kTop },
    antenna, port: portInfo, portPad: { ...pad, clearanceRow: padRows.rowsDetail[0] ?? null }, feed: { ...feed, rowsDetail: feed.rowsDetail },
    vias: {
      count: vias.length, maxMovedMm: r3(Math.max(...vias.map((v) => v.movedMm))),
      notPecOnTop: vias.filter((v) => !v.topPec).map((v) => v.id), notPecOnBottom: vias.filter((v) => !v.bottomPec).map((v) => v.id),
      groundPadVias: vias.filter((v) => (Math.abs(v.drawnMm[0] - 7.62) < 0.01 || Math.abs(v.drawnMm[0] - 10.16) < 0.01) && Math.abs(v.drawnMm[1] - 50.927) < 0.01),
      list: vias,
    },
  };
}

// ---------------------------------------------------------------- boards that held at 0.267 mm, the same way

async function feedOf(board: string) {
  const { device, art } = await dropBoardFile(board);
  const plan = ownAntennaProject(device, art);
  const project = parseProject(plan.project);
  const resolved = resolveProject(project);
  const { mesh } = planGrid(project);
  const own = device.ownAntenna!;
  const pad = own.pads.find((p) => p.name === plan.feed.pad) ?? own.pads[0];
  const toward: [number, number] = [pad.xMm - plan.window.x0, pad.yMm - plan.window.y0];
  const port: [number, number] = [plan.feed.xMm - plan.window.x0, plan.feed.yMm - plan.window.y0];
  const rows = feedRows(resolved.copper.top, mesh, port, toward);
  const { rowsDetail, ...summary } = rows;
  return { board, cellMm: r3(mesh.x[1] - mesh.x[0]), portAt: plan.matching?.port ? `${plan.matching.port.part} pad ${plan.matching.port.pad}` : `antenna pad ${plan.feed.pad}`, portToAntennaPadMm: r3(Math.hypot(toward[0] - port[0], toward[1] - port[1])), ...summary };
}

const results = folders.map((f) => {
  const r = level(f);
  const f6 = r.feed;
  console.log(`${f}: ${r.cellMm} mm, rasterised in ${r.rasteriseSeconds} s; port (${r.port.nodeMm.join(', ')}) ${r.port.fromPadCentreMm} mm from C8.2; ` +
    `feed ${f6.rows} rows, gaps ${f6.gapMm.min}..${f6.gapMm.median}..${f6.gapMm.max} mm (${f6.gapCells.min}..${f6.gapCells.median} cells), ` +
    `${f6.gapsWithNoMeshLine}/${f6.gapsBesideLine} with no mesh line; vias moved up to ${r.vias.maxMovedMm} mm, not PEC on top: ${r.vias.notPecOnTop.length}`);
  for (const a of r.antenna) console.log(`  ${a.name}: ${a.drawnMm} mm = ${a.cells} cells, ${a.meshLinesInside} lines inside, PEC ${a.pecEdgesAlongInside}/${a.edgesAlongInside}, bare ${a.bareEdgesAlongInside}/${a.edgesAlongInside}`);
  return r;
});
// One board at a time: reading board files side by side mixed their parts up.
const comparison = [];
if (compare) {
  for (const board of [
    'tests/fixtures/live/boards/real/sparkfun-esp32-thing.kicad_pcb.gz',
    'tests/fixtures/live/boards/real/sparkfun-esp8266-thing-dev.kicad_pcb.gz',
    'tests/fixtures/live/boards/real/sparkfun-nrf52832-breakout.kicad_pcb.gz',
  ]) comparison.push(await feedOf(board));
}
for (const c of comparison) console.log(`${c.board}: port at ${c.portAt}, ${c.portToAntennaPadMm} mm from the antenna pad; gaps beside the feed ${c.gapsBesideLine}, ${c.gapMm.min}..${c.gapMm.median} mm, ${c.gapsWithNoMeshLine} with no mesh line`);
writeFileSync(join(HERE, 'feature-check.json'), JSON.stringify({ checked: new Date().toISOString(), levels: results, comparison }, null, 1) + '\n');
