// Solve a NobuRF project on the CPU reference and write the port spectrum.
import { readFileSync, writeFileSync } from 'node:fs';
import { solveWorkbenchProject } from '../../../src/workbench/solve';
const [inp, out] = process.argv.slice(2);
const text = readFileSync(inp, 'utf8');
const t0 = Date.now();
let last = 0, start: any;
const r = await solveWorkbenchProject(text, 'cpu', {
  onStart: (s) => { start = s; console.log(`${inp}: ${s.nx}x${s.ny}x${s.nz} = ${(s.nx*s.ny*s.nz/1e6).toFixed(2)} M cells, cell ${s.smallestCellMm.toFixed(3)}..${s.largestCellMm.toFixed(3)} mm, up to ${s.maxSteps} steps; ${s.warnings.filter((w: string) => !/drill holds|acts at least/.test(w)).map((w: string) => w.slice(0, 160)).join(' | ')}`); },
  onProgress: (p) => { if (Date.now() - last > 600_000 && p.stage === 'solving') { last = Date.now(); console.log(`${inp}: step ${p.step}/${p.maxSteps} decay ${p.decayDb?.toFixed(1)}`); } },
} as any, 'off');
const run = r.runs[0], sp = run.spectrum;
const f = Array.from(sp.fGHz), s = Array.from(sp.s11Db);
let b = 0; for (let i = 0; i < s.length; i++) if (s[i] < s[b]) b = i;
// parabolic refine of the dip
let fb = f[b];
if (b > 0 && b < s.length - 1) { const y0 = s[b-1], y1 = s[b], y2 = s[b+1]; const d = (y0 - 2*y1 + y2); if (d > 0) fb = f[b] + 0.5 * (y0 - y2) / d * (f[1] - f[0]); }
const rec = { project: inp, seconds: (Date.now() - t0) / 1000, grid: r.grid, start, steps: run.steps, stoppedOnEnergy: run.stoppedOnEnergy, decay: run.energyDecayDb, warnings: r.warnings,
  best: { fGHz: fb, s11Db: s[b] }, fGHz: f, s11Db: s, zRe: sp.zRe ? Array.from(sp.zRe) : null, zIm: sp.zIm ? Array.from(sp.zIm) : null };
writeFileSync(out, JSON.stringify(rec));
console.log(`${inp}: best ${fb.toFixed(3)} GHz ${s[b].toFixed(2)} dB, ${run.steps} steps ${run.stoppedOnEnergy ? '' : '(limit)'} ${rec.seconds.toFixed(0)} s`);
