/**
 * Answers built on the estimate: what moves the tuning, whether a band is
 * covered, which changes would cover it, and how far board tolerances push
 * it. All of it is the cavity-model estimate (patch_estimate.ts) evaluated
 * again with one thing changed; nothing here is a solve.
 */
import { patchModel, sweep, type PatchGeometry, type PatchModel } from './patch_estimate';
import { clampGeometry, insetFor50, lengthForGHz, widthForGHz, type Dimension } from './store';

export type { Dimension };

export const DIMENSION_LABEL: Record<Dimension, string> = {
  lMm: 'Length L',
  wMm: 'Width W',
  hMm: 'Substrate h',
  epsR: 'Permittivity εr',
  feedXMm: 'Probe inset',
};

/** -10 dB is the usual "matched" line for a 50 ohm antenna port. */
export const MATCH_DB = -10;

export interface Band {
  /** Lowest and highest frequency where |S11| stays under MATCH_DB around the deepest dip, GHz; null when it never does. */
  loGHz: number | null;
  hiGHz: number | null;
  deepestDb: number;
  deepestGHz: number;
}

/** The matched band around the deepest dip, from a fine sweep of ±25 % around f10. */
export function matchedBand(m: PatchModel, n = 1201): Band {
  const sw = sweep(m, m.f10GHz * 0.75, m.f10GHz * 1.25, n);
  let best = 0;
  for (let i = 1; i < n; i++) if (sw.s11Db[i] < sw.s11Db[best]) best = i;
  const deepestDb = sw.s11Db[best], deepestGHz = sw.fGHz[best];
  if (deepestDb > MATCH_DB) return { loGHz: null, hiGHz: null, deepestDb, deepestGHz };
  // Walk out from the dip to where the curve crosses MATCH_DB, then interpolate the crossing.
  const cross = (i: number, j: number) => {
    const t = (MATCH_DB - sw.s11Db[i]) / (sw.s11Db[j] - sw.s11Db[i]);
    return sw.fGHz[i] + t * (sw.fGHz[j] - sw.fGHz[i]);
  };
  let lo = best; while (lo > 0 && sw.s11Db[lo - 1] <= MATCH_DB) lo--;
  let hi = best; while (hi < n - 1 && sw.s11Db[hi + 1] <= MATCH_DB) hi++;
  return {
    loGHz: lo > 0 ? cross(lo, lo - 1) : sw.fGHz[0],
    hiGHz: hi < n - 1 ? cross(hi, hi + 1) : sw.fGHz[n - 1],
    deepestDb, deepestGHz,
  };
}

export interface Coverage {
  band: Band;
  /** Share of [fLo, fHi] the matched band covers, 0..1. */
  covered: number;
  pass: boolean;
  /** Width of the matched band, and of the asked band, as % of the asked band's center. */
  matchedPct: number;
  neededPct: number;
}

export function coverage(m: PatchModel, fLoGHz: number, fHiGHz: number, n = 1201): Coverage {
  const band = matchedBand(m, n);
  const fc = (fLoGHz + fHiGHz) / 2;
  const neededPct = ((fHiGHz - fLoGHz) / fc) * 100;
  if (band.loGHz === null || band.hiGHz === null) return { band, covered: 0, pass: false, matchedPct: 0, neededPct };
  const overlap = Math.max(0, Math.min(band.hiGHz, fHiGHz) - Math.max(band.loGHz, fLoGHz));
  const covered = fHiGHz > fLoGHz ? overlap / (fHiGHz - fLoGHz) : 0;
  return { band, covered, pass: covered >= 0.999, matchedPct: ((band.hiGHz - band.loGHz) / fc) * 100, neededPct };
}

/** Share of the power that leaves as radiation rather than heat in the board and copper. */
export function radiationEfficiency(m: PatchModel): number {
  return m.qTotal / m.qRad;
}

export interface Sensitivity {
  dimension: Dimension;
  /** The nudge used, in the dimension's own unit (mm, or εr). */
  step: number;
  unit: string;
  /** Change of the estimated resonance for one step up, MHz. */
  dfMHz: number;
  /** Change of the matched bandwidth for one step up, percentage points. */
  dBandwidthPts: number;
  /** Change of the deepest |S11| for one step up, dB (negative = deeper match). */
  dMatchDb: number;
}

/** Nudges that a person can make by hand and a board shop can hold. */
export const STEPS: Record<Dimension, { step: number; unit: string }> = {
  lMm: { step: 0.1, unit: 'mm' },
  wMm: { step: 0.1, unit: 'mm' },
  hMm: { step: 0.1, unit: 'mm' },
  epsR: { step: 0.1, unit: '' },
  feedXMm: { step: 0.1, unit: 'mm' },
};

/** Central differences of the estimate for each dimension, largest resonance shift first. */
export function sensitivities(g: PatchGeometry): Sensitivity[] {
  const measure = (geo: PatchGeometry) => {
    const m = patchModel(geo);
    const b = matchedBand(m, 801);
    const bw = b.loGHz !== null && b.hiGHz !== null ? ((b.hiGHz - b.loGHz) / m.f10GHz) * 100 : 0;
    return { f: m.f10GHz, bw, db: b.deepestDb };
  };
  const out: Sensitivity[] = (Object.keys(STEPS) as Dimension[]).map((dimension) => {
    const { step, unit } = STEPS[dimension];
    const up = measure(clampGeometry({ ...g, [dimension]: g[dimension] + step }));
    const down = measure(clampGeometry({ ...g, [dimension]: g[dimension] - step }));
    return {
      dimension, step, unit,
      dfMHz: ((up.f - down.f) / 2) * 1000,
      dBandwidthPts: (up.bw - down.bw) / 2,
      dMatchDb: (up.db - down.db) / 2,
    };
  });
  return out.sort((a, b) => Math.abs(b.dfMHz) - Math.abs(a.dfMHz));
}

export interface Substrate { name: string; epsR: number; tanDelta: number; hMm: number }

/** Common boards a person can buy: thickness options a fab stocks. */
export const SUBSTRATES: Substrate[] = [
  { name: 'FR-4 1.6 mm', epsR: 4.4, tanDelta: 0.02, hMm: 1.6 },
  { name: 'FR-4 3.2 mm', epsR: 4.4, tanDelta: 0.02, hMm: 3.2 },
  { name: 'RO4003C 1.524 mm', epsR: 3.55, tanDelta: 0.0027, hMm: 1.524 },
  { name: 'RO4003C 3.048 mm', epsR: 3.55, tanDelta: 0.0027, hMm: 3.048 },
  { name: 'RT/duroid 5880 1.575 mm', epsR: 2.2, tanDelta: 0.0009, hMm: 1.575 },
  { name: 'RT/duroid 5880 3.175 mm', epsR: 2.2, tanDelta: 0.0009, hMm: 3.175 },
];

/**
 * A patch on another board, re-centered on fGHz and re-matched: the width from
 * Balanis 14-6, the length from the estimate, the probe where the estimate
 * reads 50 ohm. widthScale widens the patch beyond the textbook width.
 */
export function redesign(base: PatchGeometry, board: { epsR: number; tanDelta: number; hMm: number }, fGHz: number, widthScale = 1, band?: [number, number]): PatchGeometry {
  let g = clampGeometry({ ...base, ...board, wMm: widthForGHz(fGHz, board.epsR) * widthScale, feedYMm: 0 });
  // The matched band's center sits a little above f10 (the probe's reactance), so center the band, not f10.
  for (let i = 0; i < 3; i++) {
    const m = patchModel(g);
    const b = matchedBand(m, 401);
    const center = b.loGHz !== null && b.hiGHz !== null ? (b.loGHz + b.hiGHz) / 2 : b.deepestGHz;
    const aim = (fGHz * m.f10GHz) / center;
    g = clampGeometry({ ...g, lMm: lengthForGHz(g, aim) ?? g.lMm });
    g = clampGeometry({ ...g, feedXMm: band ? insetForBand(g, band) : insetFor50(g) });
  }
  return g;
}

/**
 * The probe inset that covers most of a band. A patch matched a little past
 * 50 ohm at resonance trades dip depth for a wider -10 dB band (the usual
 * "over-coupled" trick), so this scans the inset rather than taking 50 ohm.
 */
export function insetForBand(g: PatchGeometry, [fLo, fHi]: [number, number]): number {
  const start = insetFor50(g);
  let best = start, bestScore = -1;
  for (let i = 0; i <= 12; i++) {
    const x = start * (0.6 + (0.8 * i) / 12);
    const c = coverage(patchModel(clampGeometry({ ...g, feedXMm: x })), fLo, fHi, 301);
    const score = c.covered + c.matchedPct * 1e-3; // ties go to the wider match
    if (score > bestScore) { bestScore = score; best = x; }
  }
  return best;
}

export interface Fix {
  label: string;
  geometry: PatchGeometry;
  coverage: Coverage;
  efficiency: number;
  /** Patch area against the current one, as a ratio. */
  areaRatio: number;
}

/**
 * Changes that could make the patch cover [fLo, fHi]: thicker or lower-loss
 * boards and a wider patch, each re-centered and re-matched by the estimate.
 * Passing ones first, then by how much of the band they cover.
 */
export function fixesFor(g: PatchGeometry, fLoGHz: number, fHiGHz: number): Fix[] {
  const fc = (fLoGHz + fHiGHz) / 2;
  const area = g.lMm * g.wMm;
  const candidates: Array<{ label: string; geometry: PatchGeometry }> = [];
  const band: [number, number] = [fLoGHz, fHiGHz];
  candidates.push({ label: 'Re-center and re-match it', geometry: redesign(g, g, fc, 1, band) });
  candidates.push({ label: 'Widen the patch 1.4×', geometry: redesign(g, g, fc, 1.4, band) });
  for (const s of SUBSTRATES) {
    if (Math.abs(s.epsR - g.epsR) < 1e-6 && Math.abs(s.hMm - g.hMm) < 1e-6) continue;
    candidates.push({ label: s.name, geometry: redesign(g, s, fc, 1, band) });
    candidates.push({ label: `${s.name}, 1.4× wider`, geometry: redesign(g, s, fc, 1.4, band) });
  }
  return candidates
    .map(({ label, geometry }) => {
      const m = patchModel(geometry);
      return { label, geometry, coverage: coverage(m, fLoGHz, fHiGHz), efficiency: radiationEfficiency(m), areaRatio: (geometry.lMm * geometry.wMm) / area };
    })
    .sort((a, b) => Number(b.coverage.pass) - Number(a.coverage.pass) || b.coverage.covered - a.coverage.covered);
}

export interface Corner { label: string; geometry: PatchGeometry; model: PatchModel }

/**
 * The patch at the corners of a board's tolerances: εr ± dEpsR and the copper
 * etched ± etchMm on every edge (L and W both change by 2 × etch).
 */
export function toleranceCorners(g: PatchGeometry, dEpsR: number, etchMm: number): Corner[] {
  const corners: Corner[] = [];
  for (const e of [-1, 1]) for (const k of [-1, 1]) {
    const geometry = clampGeometry({ ...g, epsR: g.epsR + e * dEpsR, lMm: g.lMm + k * 2 * etchMm, wMm: g.wMm + k * 2 * etchMm });
    corners.push({ label: `εr ${e > 0 ? '+' : '−'}${dEpsR}, copper ${k > 0 ? '+' : '−'}${etchMm} mm`, geometry, model: patchModel(geometry) });
  }
  return corners;
}
