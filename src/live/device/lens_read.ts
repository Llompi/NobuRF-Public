/**
 * What a target reads in the lens you are looking through. A part reads its
 * temperature in Heat, the air that reaches it in Air, the strain under it in
 * Flex and how it sits with the antenna in Radio; a vent reads the air through
 * it. The callout cards, the part card and the hover read all use these, so the
 * lens you picked owns every number on screen.
 */
import { antennaBoxMm, antennaShownAsCopper, type Device, type DeviceFields, type DeviceReadings, type Part } from './device';
import { traceLengthMm } from './traces';
import { fmtA } from './catalog';
import { TRACE_RISE_LIMIT_C, traceCapacityA, traceCurrent, traceRiseC } from './trace_current';
import { RADIO_BAND } from './moves';
import { pourReading } from './pour';

/** The lenses that look for one thing. The rest (All, and a plain device view) let the screen choose. */
export type FocusLens = 'radio' | 'heat' | 'air' | 'flex';
const FOCUS: readonly string[] = ['radio', 'heat', 'air', 'flex'];
export const focusLens = (lens: string | null | undefined): FocusLens | null => (lens && FOCUS.includes(lens) ? lens as FocusLens : null);

type Rect = { xMm: number; yMm: number; wMm: number; dMm: number };
export type AirField = DeviceFields['air'];
export type BoardField = DeviceFields['board'];

/** Peak strain over a footprint, µε, from the live bend field (0 with no press). */
export function strainUnder(d: Device, p: Rect, strain: Float32Array, nx: number, ny: number, dMm: number): number {
  let max = 0;
  for (let j = Math.floor(p.yMm / dMm); j < Math.ceil((p.yMm + p.dMm) / dMm); j++)
    for (let i = Math.floor(p.xMm / dMm); i < Math.ceil((p.xMm + p.wMm) / dMm); i++)
      if (i >= 0 && j >= 0 && i < nx && j < ny) max = Math.max(max, strain[j * nx + i]);
  return d.press ? max : 0;
}

/** Hottest board cell under a footprint, °C. */
export function tempUnder(p: Rect, b: BoardField): number {
  let max = -Infinity;
  for (let j = Math.floor(p.yMm / b.dMm); j < Math.ceil((p.yMm + p.dMm) / b.dMm); j++)
    for (let i = Math.floor(p.xMm / b.dMm); i < Math.ceil((p.xMm + p.wMm) / b.dMm); i++)
      if (i >= 0 && j >= 0 && i < b.nx && j < b.ny) max = Math.max(max, b.tempC[j * b.nx + i]);
  return max;
}

/**
 * The air that reaches a part, m/s: the fastest moving air in a ring a couple
 * of mm around and over its footprint (a tall part is solid to the air, so its
 * own cells read nothing).
 */
export function airNear(p: Rect, a: AirField, padMm = 2): number {
  let max = 0;
  const i0 = Math.floor((p.xMm - padMm - a.originMm[0]) / a.dMm), i1 = Math.ceil((p.xMm + p.wMm + padMm - a.originMm[0]) / a.dMm);
  const j0 = Math.floor((p.yMm - padMm - a.originMm[1]) / a.dMm), j1 = Math.ceil((p.yMm + p.dMm + padMm - a.originMm[1]) / a.dMm);
  for (let j = Math.max(0, j0); j < Math.min(a.ny, j1); j++)
    for (let i = Math.max(0, i0); i < Math.min(a.nx, i1); i++) {
      const k = j * a.nx + i;
      if (!a.solid[k] && Number.isFinite(a.speed[k])) max = Math.max(max, a.speed[k]);
    }
  return max;
}

/** Mean air speed through a vent's opening, m/s (0 when it is closed). */
export function airThroughVent(d: Device, a: AirField, which: 'inlet' | 'outlet'): number {
  if (!d[which]) return 0;
  const cols = which === 'inlet' ? [0, 1] : [a.nx - 1, a.nx - 2];
  let sum = 0, n = 0;
  for (let j = 1; j < a.ny - 1; j++) {
    if (a.solid[j * a.nx + cols[0]]) continue; // the wall, outside the opening
    for (const i of cols) { const k = j * a.nx + i; if (!a.solid[k] && Number.isFinite(a.speed[k])) { sum += a.speed[k]; n++; } }
  }
  return n ? sum / n : 0;
}

/** Shortest gap between a part's footprint and the patch, mm. */
export function gapToAntenna(d: Device, p: Rect): number {
  const a = d.antenna;
  const dx = Math.max(a.xMm - (p.xMm + p.wMm), p.xMm - (a.xMm + a.lMm), 0);
  const dy = Math.max(a.yMm - (p.yMm + p.dMm), p.yMm - (a.yMm + a.wMm), 0);
  return Math.hypot(dx, dy);
}

/** Closer than this to the patch, metal starts to pull its tuning (about a twentieth of a wavelength at 2.4 GHz). */
export const NEAR_ANTENNA_MM = 6;

/** Whether this part drives the antenna: a trace runs from it to the antenna's feed, or, with no traces drawn, it is the first chip. */
export function feedsAntenna(d: Device, p: Part): boolean {
  if (d.hasAntenna === false) return false;
  if (d.traces?.length) return d.traces.some((t) => (t.from === p.id && t.to === 'antenna') || (t.to === p.id && t.from === 'antenna'));
  return d.parts.find((x) => x.kind === 'chip')?.id === p.id;
}

/**
 * state colors a reading good or bad, and only where a published limit says so (today: the 2.4 GHz band). The coarse
 * solves give no sourced limit for board temperature, strain, air or spacing, so those read neutral.
 */
export type LensReading = { label: string; value: number; unit: string; digits: number; state?: 'good' | 'bad' };

export const inBand = (ghz: number) => ghz >= RADIO_BAND[0] && ghz <= RADIO_BAND[1];
/** The patch's band. Where the board has its own antenna, the patch drawn there is a stand-in, so it isn't judged in band or out. */
export const bandReading = (d: Device, ghz: number): LensReading => (d.ownAntenna
  ? { label: 'stand-in patch, not your antenna', value: ghz, unit: 'GHz', digits: 2 }
  : { label: inBand(ghz) ? 'estimate in band' : 'estimate out of band', value: ghz, unit: 'GHz', digits: 2, state: inBand(ghz) ? 'good' : 'bad' });

/**
 * A part's reading in a lens that looks for one thing, or null to keep the
 * default (its temperature). Same units and words as the hover read.
 */
export function partLensReading(lens: FocusLens, d: Device, p: Part, f: { board: BoardField; air: AirField }, ghz: number): LensReading | null {
  if (lens === 'air') {
    // The air solved is the layer over the board's top, which a part on the underside stands clear of.
    if (p.underside) return null;
    const v = airNear(p, f.air);
    return { label: v < 0.05 ? 'still air around it' : 'air reaching it', value: v, unit: 'm/s', digits: 2 };
  }
  if (lens === 'flex') {
    const s = strainUnder(d, p, f.board.strainMicro, f.board.nx, f.board.ny, f.board.dMm);
    return { label: d.press ? 'strain under it' : 'strain (no press now)', value: s, unit: 'µε', digits: 0 };
  }
  if (lens === 'radio') {
    if (d.hasAntenna === false) return null;
    // The stand-in patch's frequency is no reading of the board's own antenna, so its driver keeps its default reading.
    if (feedsAntenna(d, p)) return d.ownAntenna ? null : { ...bandReading(d, ghz), label: `drives the antenna, ${bandReading(d, ghz).label}` };
    const gap = gapToAntenna(d, p);
    return { label: gap < NEAR_ANTENNA_MM ? 'near the antenna' : 'clear of the antenna', value: gap, unit: 'mm from antenna', digits: 0 };
  }
  return null;
}

/** What the Heat, Air or Flex lens reads over the antenna drawn on the board: the bench's patch or the board's own copper. */
export function antennaLensReading(lens: 'heat' | 'air' | 'flex', d: Device, f: { board: BoardField; air: AirField }): LensReading | null {
  const box = antennaBoxMm(d);
  if (!box) return null;
  const rect = { xMm: box.xMm, yMm: box.yMm, wMm: box.lMm, dMm: box.wMm }, called = antennaShownAsCopper(d) ? 'antenna' : 'patch';
  if (lens === 'heat') return { label: `${called} temperature`, value: tempUnder(rect, f.board), unit: '°C', digits: 1 };
  if (lens === 'air') return { label: `air over the ${called}`, value: airNear(rect, f.air, 0), unit: 'm/s', digits: 2 };
  const s = strainUnder(d, rect, f.board.strainMicro, f.board.nx, f.board.ny, f.board.dMm);
  return { label: d.press ? `strain under the ${called}` : 'strain (no press now)', value: s, unit: 'µε', digits: 0 };
}

/** A vent's reading: the air through it. */
export function ventReading(d: Device, a: AirField, which: 'inlet' | 'outlet'): LensReading {
  const v = airThroughVent(d, a, which);
  return { label: d[which] ? `air through the ${which}` : `${which} closed`, value: v, unit: 'm/s', digits: 2 };
}

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/**
 * What a callout card reads at its target in a lens: a part's temperature in
 * Heat and All, the air reaching it in Air, the strain under it in Flex, how it
 * sits with the antenna in Radio; the antenna's band in Radio and All, else
 * that lens's field over the patch; a vent the air through it; a press the peak
 * strain; a trace the current it carries against its copper in Heat, else its strain or length (the band for the
 * feed in Radio); a
 * copper pour by the antenna its gap and how far it pulls the antenna down.
 */
export function readingAt(target: string, lensIn: string, d: Device, r: DeviceReadings | null, f: { board: BoardField; air: AirField } | null, ghz: number): LensReading | null {
  const lens = focusLens(lensIn);
  if (target === 'antenna') {
    if (lens && lens !== 'radio' && f) return antennaLensReading(lens, d, f);
    return d.hasAntenna === false ? null : bandReading(d, ghz);
  }
  if (target === 'pour') return pourReading(d);
  if (!r || !f) return null;
  if (target === 'press') return { label: d.press ? 'peak strain' : 'strain (no press now)', value: r.maxStrainMicro, unit: 'µε', digits: 0 };
  if (target === 'inlet' || target === 'outlet') return ventReading(d, f.air, target);
  if (target === 'hottest') return { label: 'hottest spot', value: r.hottest.c, unit: '°C', digits: 1 };
  const trace = d.traces?.find((x) => x.id === target);
  if (trace) {
    if (lens === 'radio' && (trace.to === 'antenna' || trace.from === 'antenna')) return d.hasAntenna === false ? null : bandReading(d, ghz);
    const s = r.traceStrainMicro[trace.id] ?? 0;
    const current = lens === 'heat' && !d.press ? traceCurrent(d, trace) : null;
    if (current) {
      const rise = traceRiseC(trace, current.amps);
      return { label: `${lowerFirst(trace.label)}: ${fmtA(current.amps)} of the ${fmtA(traceCapacityA(trace))} it takes at a ${TRACE_RISE_LIMIT_C} °C rise`, value: rise, unit: '°C warmer', digits: 1, ...(rise > TRACE_RISE_LIMIT_C ? { state: 'bad' as const } : {}) };
    }
    return d.press || lens === 'flex'
      ? { label: d.press ? `strain on ${lowerFirst(trace.label)}` : 'strain (no press now)', value: s, unit: 'µε', digits: 0 }
      : { label: trace.label, value: traceLengthMm(d, trace), unit: 'mm long', digits: 0 };
  }
  const t = r.partTempC[target];
  if (t === undefined) return null;
  const part = d.parts.find((p) => p.id === target);
  // Heat (and All) read the temperature; Air, Flex and Radio read what they look for at the part.
  const own = part && lens ? partLensReading(lens, d, part, f, ghz) : null;
  // The card's own words name the part, so the reading says only what it measures there.
  if (own) return own;
  return { label: part?.label ?? target, value: t, unit: '°C', digits: 1 };
}
