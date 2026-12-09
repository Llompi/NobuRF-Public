/**
 * Mesh convergence of the 2D FEM on stripline Z0 against Cohn's exact value
 * (docs/fem.md section 3): b = 2 mm, eps_r 2.2, W/b 0.5, 1 and 2, at refine
 * 0, 1 and 2 (each halving every cell). Writes
 * docs/validation/data/fem_convergence.json.
 *
 *   npx tsx scripts/validate/fem_convergence.ts     (~8 min, one CPU core)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { solveLineSection } from '../../src/fem/line_section';
import { cohnStriplineZ0 } from './fem_references';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs/validation/data/fem_convergence.json');
const GROUND_SPACING_MM = 2;
const EPS_R = 2.2;

const lines = [0.5, 1, 2].map((widthOverSpacing) => {
  const stripMm = widthOverSpacing * GROUND_SPACING_MM;
  const boxMm = stripMm + 16;
  const exactOhm = cohnStriplineZ0(stripMm, GROUND_SPACING_MM, EPS_R);
  const runs = [0, 1, 2].map((refine) => {
    const started = performance.now();
    const solved = solveLineSection({
      widthMm: boxMm, heightMm: GROUND_SPACING_MM,
      dielectrics: [{ x0: 0, y0: 0, x1: boxMm, y1: GROUND_SPACING_MM, epsR: EPS_R }],
      conductors: [{ name: 's', x0: boxMm / 2 - stripMm / 2, x1: boxMm / 2 + stripMm / 2, y0: GROUND_SPACING_MM / 2, y1: GROUND_SPACING_MM / 2 }],
    }, { frequenciesGHz: [1], count: 1, mesh: { refine } });
    const z0Ohm = solved.modes[0].zPiOhm![0];
    const run = { refine, unknowns: solved.unknowns, seconds: (performance.now() - started) / 1000, z0Ohm, errorPct: 100 * (z0Ohm / exactOhm - 1) };
    console.log(`W/b ${widthOverSpacing} refine ${refine}: ${run.unknowns} unknowns, ${run.seconds.toFixed(1)} s, error ${run.errorPct.toFixed(4)} %`);
    return run;
  });
  const [z0, z1, z2] = runs.map((r) => r.z0Ohm);
  const order = Math.log2((z1 - z0) / (z2 - z1));
  const extrapolatedOhm = z2 + (z2 - z1) / (2 ** order - 1);
  return { widthOverSpacing, exactOhm, runs, observedOrder: order, extrapolatedErrorPct: 100 * (extrapolatedOhm / exactOhm - 1) };
});

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), case: 'stripline, b 2 mm, eps_r 2.2, 1 GHz, box 16 mm wider than the strip', lines }, null, 2) + '\n');
console.log(`wrote ${OUT}`);
