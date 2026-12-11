/**
 * How far NobuRF Live's closed-form patch estimate (src/live/patch_estimate.ts)
 * lands from measurement: every patch of Chang, Long and Richards 1986, Table I.
 *
 * Sources, so each number traces back:
 * - measured f_r: the chang('name', MHz) rows of scripts/validate/benchmarks.ts,
 *   read from that file's text (one copy of the paper's numbers);
 * - geometry, substrate and probe: examples/benchmarks/graded/<name>.json,
 *   the same files NobuRF's own solve is graded on (docs/validation.md 7.4);
 * - f_r is read as the paper defines it: the peak of Re(Z_in), here in a
 *   band of +-25 % around the estimate's own TM10 resonance.
 *
 * Run: npx tsx scripts/live/estimate_vs_measured.ts   (writes validation/live/estimate-vs-measured.json)
 * tests/live_estimate.test.ts recomputes the table and fails if the file is stale.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseProject } from '../../src/project/schema';
import { resolveProject } from '../../src/project/resolve';
import { patchModel, resistancePeakGHz, type PatchGeometry } from '../../src/live/patch_estimate';

const ROOT = new URL('../../', import.meta.url);
export const OUTPUT = new URL('validation/live/estimate-vs-measured.json', ROOT);

export interface Row {
  name: string;
  w_mm: number;
  l_mm: number;
  h_mm: number;
  eps_r: number;
  /** Substrate thickness over the dielectric wavelength at the measured f_r. */
  h_over_lambda_d: number;
  measured_ghz: number;
  estimate_ghz: number;
  error_percent: number;
}

/** The measured rows, from the one place the paper's numbers live. */
export function changMeasured(): Array<{ name: string; measuredGHz: number }> {
  const text = readFileSync(new URL('scripts/validate/benchmarks.ts', ROOT), 'utf8');
  const rows = [...text.matchAll(/chang\('([^']+)', (\d+)\)/g)].map((m) => ({ name: m[1], measuredGHz: Number(m[2]) / 1000 }));
  if (rows.length !== 11) throw new Error(`expected Chang's 11 rows in benchmarks.ts, found ${rows.length}`);
  return rows;
}

/** Patch, substrate and probe from a benchmark project: x along the patch's resonant length. */
export function geometryFromProject(name: string): PatchGeometry {
  const project = parseProject(JSON.parse(readFileSync(new URL(`examples/benchmarks/graded/${name}.json`, ROOT), 'utf8')));
  const r = resolveProject(project);
  const patch = r.copper.top?.find((s) => s.id === 'patch');
  if (!patch) throw new Error(`${name}: no top-layer shape with id "patch"`);
  const xs = patch.polygon.map((p) => p[0]);
  const ys = patch.polygon.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const dielectric = r.stackup.filter((l) => l.type === 'dielectric');
  if (dielectric.length !== 1 || dielectric[0].type !== 'dielectric') throw new Error(`${name}: expected one dielectric layer`);
  const port = r.ports[0];
  // These projects put the resonant length L along the board's y and the probe near y0.
  return {
    lMm: y1 - y0,
    wMm: x1 - x0,
    hMm: dielectric[0].thicknessMm,
    epsR: dielectric[0].epsR,
    tanDelta: dielectric[0].tanDelta,
    feedXMm: port.yMm - y0,
    feedYMm: port.xMm - (x0 + x1) / 2,
  };
}

export function compareWithChang(): Row[] {
  return changMeasured().map(({ name, measuredGHz }) => {
    const g = geometryFromProject(name);
    const m = patchModel(g);
    const estimate = resistancePeakGHz(m, m.f10GHz * 0.75, m.f10GHz * 1.25);
    const lambdaDMm = 299.792458 / (measuredGHz * Math.sqrt(g.epsR));
    const round = (x: number, d: number) => Number(x.toFixed(d));
    return {
      name, w_mm: g.wMm, l_mm: g.lMm, h_mm: g.hMm, eps_r: g.epsR,
      h_over_lambda_d: round(g.hMm / lambdaDMm, 3),
      measured_ghz: measuredGHz,
      estimate_ghz: round(estimate, 4),
      error_percent: round((100 * (estimate - measuredGHz)) / measuredGHz, 2),
    };
  }).sort((a, b) => a.h_over_lambda_d - b.h_over_lambda_d);
}

/** The worst |error| on boards up to a thickness, for the copy the app shows. */
export function worstErrorUpTo(rows: Row[], hOverLambdaD: number): { maxAbsPercent: number; rows: number } {
  const inBand = rows.filter((r) => r.h_over_lambda_d <= hOverLambdaD);
  return { maxAbsPercent: Math.max(...inBand.map((r) => Math.abs(r.error_percent))), rows: inBand.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = compareWithChang();
  writeFileSync(OUTPUT, JSON.stringify({
    generated_by: 'scripts/live/estimate_vs_measured.ts',
    estimate: 'src/live/patch_estimate.ts (cavity model, Hammerstad-Jensen + Kirschning-Jansen, no probe inductance)',
    reference: 'Chang, Long, Richards, IEEE T-AP 34(6), 1986, Table I, measured f_r (peak of Re Z_in)',
    rows,
  }, null, 2) + '\n');
  for (const r of rows) console.log(`${r.name.padEnd(24)} h/λd ${r.h_over_lambda_d.toFixed(3)}  measured ${r.measured_ghz.toFixed(2)}  estimate ${r.estimate_ghz.toFixed(3)}  ${r.error_percent >= 0 ? '+' : ''}${r.error_percent.toFixed(1)} %`);
}
