// Solves a project file with Live's own solve code, the function its solve worker runs (solveWorkbenchProject in
// src/workbench/solve.ts, mesh check off), on the GPU through Dawn instead of Chrome. Same WGSL kernels, same project
// text, no page: for the mesh convergence runs, which the app can't build (it always takes 0.267 mm cells).
//
//   node --import tsx --import ./src/node/register_raw_imports.mjs validation/live/esp32thing-candidate/solve_gpu.ts <project.json> <out folder> [--cpu]
//
// --cpu runs the CPU reference instead (for a small test project where there is no GPU). Without it, a solve that
// doesn't run on the GPU is an error. Writes sweep.csv (f_GHz,Z_re_ohm,Z_im_ohm,S11_dB, the header the laptop runs
// use, so match_network.ts --plan reads it), summary.json and solve-log.txt to the out folder.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { solveWorkbenchProject } from '../../../src/workbench/solve';
import { installNodeWebGpu } from './node_webgpu';

const [projectPath, outDir, ...rest] = process.argv.slice(2);
if (!projectPath || !outDir || rest.some((a) => a !== '--cpu')) throw new Error('usage: solve_gpu.ts <project.json> <out folder> [--cpu]');
const onCpu = rest.includes('--cpu');
mkdirSync(outDir, { recursive: true });
const logFile = join(outDir, 'solve-log.txt');
writeFileSync(logFile, '');
const log = (line: string) => { console.log(line); appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`); };

const text = readFileSync(projectPath, 'utf8');
const projectSha256 = createHash('sha256').update(text).digest('hex');
log(`project ${projectPath}, sha256 ${projectSha256}`);
if (!onCpu) log(`adapter: ${await installNodeWebGpu()}`);

let lastReport = 0;
const t0 = performance.now();
const r = await solveWorkbenchProject(text, onCpu ? 'cpu' : 'auto', {
  onStart: (s) => log(`${s.solver}: ${s.nx} x ${s.ny} x ${s.nz} = ${s.nx * s.ny * s.nz} cells, ${s.smallestCellMm.toFixed(4)} mm, up to ${s.maxSteps} steps` +
    (s.warnings.length ? `; ${s.warnings.length} warnings (in summary.json)` : '')),
  onProgress: (p) => {
    if (p.stage !== 'solving' || performance.now() - lastReport < 10_000) return;
    lastReport = performance.now();
    log(`step ${p.step}/${p.maxSteps}, energy down ${p.decayDb?.toFixed(1) ?? '?'} of ${p.targetDb} dB`);
  },
}, 'off');
const seconds = (performance.now() - t0) / 1e3;
if (!onCpu && !r.solver.startsWith('WebGPU')) throw new Error(`the solve ran on "${r.solver}", not the GPU`);

const run = r.runs[0], sp = run.spectrum;
const rows = Array.from(sp.fGHz, (f, n) => [f, sp.zRe[n], sp.zIm[n], sp.s11Db[n]].map((v) => Number(v.toPrecision(8))).join(','));
writeFileSync(join(outDir, 'sweep.csv'), ['f_GHz,Z_re_ohm,Z_im_ohm,S11_dB', ...rows].join('\n') + '\n');
// The deepest dip against the port's own reference, refined on a parabola through it and its neighbours.
let best = 0;
sp.s11Db.forEach((v, n) => { if (v < sp.s11Db[best]) best = n; });
let bestGHz = sp.fGHz[best];
if (best > 0 && best < sp.fGHz.length - 1) {
  const [a, b, c] = [sp.s11Db[best - 1], sp.s11Db[best], sp.s11Db[best + 1]];
  if (a - 2 * b + c > 0) bestGHz += (0.5 * (a - c) / (a - 2 * b + c)) * (sp.fGHz[best + 1] - sp.fGHz[best]);
}
const summary = {
  project: projectPath, projectSha256, solver: r.solver, seconds: Number(seconds.toFixed(1)), solveMs: Math.round(r.solveMs), grid: r.grid,
  cells: r.grid.nx * r.grid.ny * r.grid.nz, steps: run.steps, stoppedOnEnergy: run.stoppedOnEnergy, energyDecayDb: run.energyDecayDb,
  referenceOhm: r.z0[0], bestMatch: { fGHz: Number(bestGHz.toFixed(4)), s11Db: Number(sp.s11Db[best].toFixed(2)), onGridGHz: sp.fGHz[best] },
  warnings: r.warnings,
};
writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
log(`done in ${summary.seconds} s: ${run.steps} steps${run.stoppedOnEnergy ? '' : ' (hit the step limit before the energy fell to the stop)'}, ` +
  `deepest S11 against ${r.z0[0]} ohm ${summary.bestMatch.s11Db} dB at ${summary.bestMatch.fGHz} GHz`);
