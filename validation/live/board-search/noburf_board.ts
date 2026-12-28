// The whole board as main NobuRF reads it, for a second opinion on Live's own-antenna solve: copper from KiCad's
// own Gerbers through `noburf import`, vias from KiCad's Excellon drill file through drillVias, the whole board (no
// 16 mm window), and the port where Live puts it (the probe's plan.feed, bench mm from the board's lower-left
// corner). Two copper layers on FR-4 of the board's thickness, uniform conformal cells as Live uses, air a tenth of
// a wavelength at 2.44 GHz, the same sweep.
// npx tsx validation/live/board-search/noburf_board.ts <board.kicad_pcb> <feed x mm> <feed y mm> <thickness mm> <out.json>
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runImportCommand } from '../../../src/import/command';
import { drillVias, parseExcellon } from '../../../src/import/excellon';

const [board, fx, fy, hText, out] = process.argv.slice(2);
const h = Number(hText);
const dir = mkdtempSync(join(tmpdir(), 'noburf-board-'));
execFileSync('kicad-cli', ['pcb', 'export', 'gerbers', '--layers', 'F.Cu,B.Cu,Edge.Cuts', '--no-protel-ext', '-o', `${dir}/`, board], { stdio: 'inherit' });
execFileSync('kicad-cli', ['pcb', 'export', 'drill', '--format', 'excellon', '--excellon-separate-th', '--excellon-units', 'mm', '-o', `${dir}/`, board], { stdio: 'inherit' });
const files = readdirSync(dir);
const pick = (re: RegExp) => { const f = files.find((n) => re.test(n)); if (!f) throw new Error(`no ${re} in ${files.join(', ')}`); return join(dir, f); };
const cell = h / Math.ceil(h / 0.3);
const air = Math.ceil(299.792458 / 2.44 / 10 / cell);
const pml = { type: 'pml', cells: 8 };
const template = {
  noburf_project: 1, name: 'noburf-whole-board', variables: {}, materials: {},
  stackup: [{ type: 'copper', name: 'bottom', material: 'pec' }, { type: 'dielectric', name: 'core', material: 'FR-4', thickness: `${h} mm` }, { type: 'copper', name: 'top', material: 'pec' }],
  board: { outline: [['0 mm', '0 mm'], ['1 mm', '0 mm'], ['1 mm', '1 mm'], ['0 mm', '1 mm']] },
  geometry: { bottom: [], top: [] },
  ports: [{ id: 'feed', x: `${fx} mm`, y: `${fy} mm`, between: ['bottom', 'top'], reference_impedance_ohm: 50 }],
  boundaries: { x_min: pml, x_max: pml, y_min: pml, y_max: pml, z_min: pml, z_max: pml },
  mesh: { cell: `${cell} mm`, air_margin_cells: { xy: air, below: air, above: air }, conformal: true },
  analysis: { f_min_ghz: 1.464, f_max_ghz: 3.416, n_freq: 201, loss_reference_ghz: 2.44, stop: { energy_decay_db: 40, max_steps: 30000 } },
  outputs: { zin_at_ghz: [2.44] },
};
writeFileSync(join(dir, 'template.json'), JSON.stringify(template));
const imported = join(dir, 'imported.json');
runImportCommand(['--stackup', join(dir, 'template.json'), '--layer', `top=${pick(/F_Cu/)}`, '--layer', `bottom=${pick(/B_Cu/)}`, '--outline', pick(/Edge_Cuts/), '--origin', 'outline-min', '--out', imported]);
const project = JSON.parse(readFileSync(imported, 'utf8'));
// The drill file is in the Gerbers' page frame; move it as the import moved the copper (its outline's lower-left).
const edge = readFileSync(pick(/Edge_Cuts/), 'utf8');
const { parseGerber, gerberOutline } = await import('../../../src/import/gerber');
const outline = gerberOutline(parseGerber(edge, 'Edge_Cuts'), 'Edge_Cuts');
const ox = Math.min(...outline.map((p) => p[0])), oy = Math.min(...outline.map((p) => p[1]));
const drill = parseExcellon(readFileSync(pick(/-PTH\.drl$/), 'utf8'), 'PTH');
for (const hole of drill.holes) { hole.x -= ox; hole.y -= oy; if (hole.to) hole.to = [hole.to[0] - ox, hole.to[1] - oy]; }
project.vias = drillVias(drill, ['bottom', 'top'], 2, 'PTH').vias;
writeFileSync(out, JSON.stringify(project));
console.log(`${out}: ${project.geometry.top.length} top and ${project.geometry.bottom.length} bottom shapes, ${project.vias.length} vias, origin moved by (${ox.toFixed(3)}, ${oy.toFixed(3)}) mm`);
