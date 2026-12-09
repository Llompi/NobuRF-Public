/**
 * Complex scalar arithmetic on (re, im) pairs, for the few places outside the
 * sparse kernels that need it (the PML stretch, normalising a mode). The
 * kernels in sparse.ts keep theirs inline, where a returned tuple would cost.
 */

/** (ar + j ai) (br + j bi). */
export const cmul = (ar: number, ai: number, br: number, bi: number): [number, number] => [ar * br - ai * bi, ar * bi + ai * br];

/** (ar + j ai) / (br + j bi); the caller rules out a zero divisor. */
export function cdiv(ar: number, ai: number, br: number, bi: number): [number, number] {
  const d = br * br + bi * bi;
  return [(ar * br + ai * bi) / d, (ai * br - ar * bi) / d];
}
