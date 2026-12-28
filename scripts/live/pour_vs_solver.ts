/**
 * NobuRF Live's pour estimate (src/live/physics/pour.ts) against the full
 * solver's reference runs (scripts/validate/live_pour.ts ->
 * docs/validation/data/live_pour.json). The comparison is of the shift the
 * pour causes, f_pour / f_no_pour - 1, in each family, so the cavity model's
 * own no-pour error (checked elsewhere) does not mix in.
 *
 *   npx tsx scripts/live/pour_vs_solver.ts
 *
 * Writes validation/live/pour-vs-solver.json, which tests/live_pour.test.ts reads.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { patchModel } from '../../src/live/patch_estimate';
import { pourCost, pourEffect, type PourLayout } from '../../src/live/physics/pour';
import { CASES, MAX_GAP_MM, POUR_MM, RUNG_DOWN_DB, TAN_DELTA, type PourCase } from '../validate/live_pour';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

/** The estimate for a reference case: f with the pour over f without, and loaded Q with over without. */
export function estimateFor(c: PourCase): { factor: number; qRatio: number } {
  if (c.gapMm === null) return { factor: 1, qRatio: 1 };
  const g = { lMm: c.lMm, wMm: c.wMm, hMm: c.hMm, epsR: c.epsR, tanDelta: TAN_DELTA, feedXMm: c.feedXMm, feedYMm: 0 };
  // The reference board's pour runs from the gap out to the board's edge.
  const side = { gapMm: c.gapMm, widthMm: MAX_GAP_MM + POUR_MM - c.gapMm };
  const layout: PourLayout = c.sides === 'ring' ? { left: side, right: side, bottom: side, top: side }
    : c.sides === 'radiating' ? { left: side, right: side, bottom: null, top: null } : { left: null, right: null, bottom: side, top: side };
  const m = patchModel(g);
  const e = pourEffect(g, m.leMm, layout);
  const cost = pourCost(m, e);
  return { factor: e.factor, qRatio: cost.qTotal[1] / cost.qTotal[0] };
}

export function hOverLambdaD(c: PourCase): number {
  const m = patchModel({ lMm: c.lMm, wMm: c.wMm, hMm: c.hMm, epsR: c.epsR, tanDelta: TAN_DELTA, feedXMm: c.feedXMm, feedYMm: 0 });
  return (c.hMm * m.f10GHz * Math.sqrt(c.epsR)) / 299.792458;
}

function main(): void {
  const ref = JSON.parse(readFileSync(new URL('../../docs/validation/data/live_pour.json', import.meta.url), 'utf8')) as { cases: Record<string, PourCase & { peakGHz: number | null; q: number | null; energyDecayDb: number }> };
  const excluded: Array<{ id: string; why: string }> = [];
  const rows = [];
  for (const c of CASES) {
    const solved = ref.cases[c.id];
    // The no-pour base of the same family on the same mesh settings (a variant's suffix, e.g. -fine, carries over;
    // a fence variant has no pour-free twin, the fence only exists with a pour).
    const family = c.id.split('-')[0];
    const fine = c.id.endsWith('-fine');
    const base = ref.cases[`${family}-none${fine ? '-fine' : ''}`];
    if (!solved || !base || solved.peakGHz === null || base.peakGHz === null || c.gapMm === null) continue;
    const short = [solved, base].find((r) => r.energyDecayDb < RUNG_DOWN_DB);
    if (short) { excluded.push({ id: c.id, why: `the run stopped at ${short.energyDecayDb} dB of energy decay, short of ${RUNG_DOWN_DB} dB` }); continue; }
    const solverShift = solved.peakGHz / base.peakGHz - 1;
    const est = estimateFor(c);
    const estimateShift = est.factor - 1;
    const solverQRatio = solved.q && base.q ? solved.q / base.q : null;
    rows.push({
      id: c.id, gapMm: c.gapMm, sides: c.sides, gapOverH: c.gapMm / c.hMm,
      // Substrate height over the wavelength in it at the estimate's no-pour resonance (what the app can compute).
      hOverLambdaD: +hOverLambdaD(c).toFixed(4),
      solverGHz: solved.peakGHz, solverNoPourGHz: base.peakGHz,
      solverShiftPct: +(100 * solverShift).toFixed(3), estimateShiftPct: +(100 * estimateShift).toFixed(3),
      differencePct: +(100 * (estimateShift - solverShift)).toFixed(3),
      // Loaded Q with the pour over without (bandwidth goes as its inverse). The solver's Q is read off Re(Z_in).
      solverQRatio: solverQRatio === null ? null : +solverQRatio.toFixed(4), estimateQRatio: +est.qRatio.toFixed(4),
      // PEC copper in the reference, so 1/Q = 1/Q_rad + tan d (all the field in the substrate): efficiency = 1 - Q tan d.
      solverEfficiency: solved.q ? +(1 - solved.q * TAN_DELTA).toFixed(3) : null, solverNoPourEfficiency: base.q ? +(1 - base.q * TAN_DELTA).toFixed(3) : null,
    });
  }
  const out = new URL('../../validation/live/pour-vs-solver.json', import.meta.url);
  mkdirSync(new URL('.', out), { recursive: true });
  const prior = existsSync(out) ? readFileSync(out, 'utf8') : '';
  const text = JSON.stringify({ source: 'scripts/live/pour_vs_solver.ts', reference: 'docs/validation/data/live_pour.json', rows, excluded }, null, 2) + '\n';
  if (text !== prior) writeFileSync(out, text);
  if (excluded.length) console.log('excluded:', excluded);
  console.table(rows.map(({ id, solverShiftPct, estimateShiftPct, differencePct, solverQRatio, estimateQRatio }) => ({ id, solverShiftPct, estimateShiftPct, differencePct, solverQRatio, estimateQRatio })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
