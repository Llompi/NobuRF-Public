// Solve one feed-probe project on NobuRF's CPU reference (the same rasteriser and update as Live's GPU path) and write
// its two-port S over the band.
//
//   npx tsx validation/live/esp32thing-candidate/mesh-check/feed-probe/solve_cpu.ts core<N>
//
// Writes core<N>/s.json beside this script.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { solveWorkbenchProject } from '../../../../../src/workbench/solve';

const HERE = dirname(fileURLToPath(import.meta.url));
const folder = join(HERE, process.argv[2]);
const text = readFileSync(join(folder, 'project.json'), 'utf8');
const t0 = Date.now();
const r = await solveWorkbenchProject(text, 'cpu', {
  onStart: (s) => console.log(`${process.argv[2]}: ${s.nx} x ${s.ny} x ${s.nz} = ${(s.nx * s.ny * s.nz / 1e6).toFixed(2)} M cells, up to ${s.maxSteps} steps`),
  onProgress: () => undefined,
} as Parameters<typeof solveWorkbenchProject>[2], 'off');
const list = (a: Float64Array | null) => (a ? Array.from(a, (v) => Number(v.toFixed(6))) : null);
writeFileSync(join(folder, 's.json'), JSON.stringify({
  seconds: (Date.now() - t0) / 1e3, grid: r.grid, portIds: r.portIds,
  runs: r.runs.map((run) => ({ steps: run.steps, stoppedOnEnergy: run.stoppedOnEnergy, energyDecayDb: run.energyDecayDb })),
  method: r.s.method, fGHz: Array.from(r.s.fGHz), re: r.s.re.map((row) => row.map(list)), im: r.s.im.map((row) => row.map(list)),
}) + '\n');
console.log(`${process.argv[2]}: ${((Date.now() - t0) / 1e3).toFixed(0)} s, runs ${r.runs.map((run) => `${run.steps} steps, ${run.energyDecayDb?.toFixed(1)} dB`).join('; ')}`);
