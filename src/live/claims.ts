/**
 * What the app may say about the estimate's accuracy: worded from the
 * measured comparison in validation/live/estimate-vs-measured.json, which
 * tests/live_estimate.test.ts keeps current. No number here is typed by hand.
 */
import table from '../../validation/live/estimate-vs-measured.json';

interface Row { h_over_lambda_d: number; error_percent: number }
const rows = (table as { rows: Row[] }).rows;

/** The thickness where the thin-board wording stops: the measured rows split there. */
export const THIN_BOARD_LIMIT = 0.07;

function range(selected: Row[]): string {
  const e = selected.map((r) => r.error_percent);
  const lo = Math.min(...e), hi = Math.max(...e);
  const f = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(0)}`;
  return `${f(lo)} to ${f(hi)} %`;
}

export function estimateClaim(hOverLambdaD?: number): string {
  const thin = rows.filter((r) => r.h_over_lambda_d <= THIN_BOARD_LIMIT);
  const thick = rows.filter((r) => r.h_over_lambda_d > THIN_BOARD_LIMIT);
  const base = `Estimate from the cavity model, not a solve. Against ${rows.length} measured patches (Chang 1986) its resonance read ${range(thin)} on boards up to ${THIN_BOARD_LIMIT} λ thick and ${range(thick)} on thicker ones.`;
  if (hOverLambdaD !== undefined && hOverLambdaD > THIN_BOARD_LIMIT) return `${base} This board is in the thick range: check it with NobuRF.`;
  return base;
}
