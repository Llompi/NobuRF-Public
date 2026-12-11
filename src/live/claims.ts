/**
 * What the app may say about the estimate's accuracy: worded from the
 * measured comparison in validation/live/estimate-vs-measured.json, which
 * tests/live_estimate.test.ts keeps current. No number here is typed by hand.
 */
import table from '../../validation/live/estimate-vs-measured.json';
import pourTable from '../../validation/live/pour-vs-solver.json';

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

interface PourRow { gapOverH: number; hOverLambdaD: number; differencePct: number; solverQRatio: number | null; estimateQRatio: number }
const pourRows = (pourTable as { rows: PourRow[] }).rows;

/**
 * What the app may say about the pour estimate: worded from the full-solver comparison in
 * validation/live/pour-vs-solver.json, which tests/live_pour.test.ts keeps current.
 */
export function pourClaim(): string {
  const f = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}`;
  const shift = pourRows.map((r) => r.differencePct);
  const q = pourRows.flatMap((r) => (r.solverQRatio ? [100 * (r.estimateQRatio / r.solverQRatio - 1)] : []));
  const gaps = pourRows.map((r) => r.gapOverH);
  return `Estimate from 2D field solves across the patch's edges, not a 3D solve. Against the full NobuRF solver on ${pourRows.length} stitched pours ` +
    `(gaps ${Math.min(...gaps).toFixed(2)} to ${Math.max(...gaps).toFixed(1)} substrate heights), its frequency landed ${f(Math.min(...shift))} to ${f(Math.max(...shift))} % from the solver's ` +
    `and its Q (bandwidth) ${f(Math.min(...q))} to ${f(Math.max(...q))} %. ` +
    (pourCostLimit() > 0
      ? `Bandwidth and efficiency are shown only on boards up to ${pourCostLimit().toFixed(3)} λ thick, where the Q stayed within ${100 * POUR_COST_TOLERANCE} %.`
      : `Bandwidth and efficiency are not shown: on some compared board the Q came out more than ${100 * POUR_COST_TOLERANCE} % off.`);
}

/** How far the pour's cost estimate (its Q, so bandwidth and efficiency) may be off and still be shown. */
export const POUR_COST_TOLERANCE = 0.1;

/**
 * The thickest board (substrate height over the wavelength in it) up to which every compared pour's Q came within
 * POUR_COST_TOLERANCE of the solver's; past it the cost is not estimated. Read from the comparison on file.
 */
export function pourCostLimit(): number {
  const rows = pourRows.filter((r) => r.solverQRatio !== null);
  const off = (r: PourRow) => Math.abs(r.estimateQRatio / (r.solverQRatio as number) - 1) > POUR_COST_TOLERANCE;
  // Any row off at a thickness rules out that thickness and every thicker one, whatever order the rows come in.
  const firstOff = Math.min(...rows.filter(off).map((r) => r.hOverLambdaD));
  return Math.max(0, ...rows.filter((r) => !off(r) && r.hOverLambdaD < firstOff).map((r) => r.hOverLambdaD));
}
