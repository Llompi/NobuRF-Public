/**
 * How much current each named trace carries and how much its copper can take, for the heat view. The current comes
 * from what the trace feeds: the supply's draw on the USB line, a chip's draw on the 3.3 V line to it, the radio's
 * output on the RF feed. The copper's capacity is IPC-2221's chart for outer-layer traces, the classic one: IPC-2152,
 * which replaced it, usually lets a trace on a board with copper planes carry more, so this errs on the safe side.
 */
import { assumedLoads, radioCurrentA, radioOutW, railRegulator, supplyConnector, supplyCurrentA } from './catalog';
import type { Device } from './device';
import type { Trace } from './traces';
import { RF_MATCH_OHMS } from './trace_signal';

/** The 3.3 V rail the regulator feeds the chips on. */
const RAIL_V = 3.3;
/** A radio not from the library is taken to send about this much into its antenna, W (20 dBm, Wi-Fi's usual top). */
const RF_OUT_GUESS_W = 0.1;
/** IPC-2221, outer layers: I = k × ΔT^0.44 × A^0.725, with A the copper's cross-section in mil². */
const IPC2221_OUTER_K = 0.048;
const MIL_PER_MM = 1000 / 25.4;
/** The temperature rise a trace is checked against, °C: a common design limit. */
export const TRACE_RISE_LIMIT_C = 10;

export interface TraceCurrent {
  /** What the trace carries, A. */
  amps: number;
  /** In words: what that current is. */
  what: string;
  /** True when it rests on a guess (a part whose power is not from a datasheet, or a radio's output guessed). */
  guessed: boolean;
}

/** The current a named trace carries, or null when the bench can't tell (it joins parts it doesn't know the roles of). */
export function traceCurrent(d: Device, t: Trace): TraceCurrent | null {
  const part = (id: string) => d.parts.find((p) => p.id === id);
  const from = part(t.from), to = part(t.to);
  if (t.to === 'antenna' || t.from === 'antenna') {
    if (d.hasAntenna === false) return null;
    const radio = t.to === 'antenna' ? from : to;
    const libraryOut = radio ? radioOutW(radio) : null;
    const outW = libraryOut ?? RF_OUT_GUESS_W;
    return { amps: Math.sqrt(outW / RF_MATCH_OHMS), what: `the radio's ${(outW * 1000).toFixed(0)} mW into ${RF_MATCH_OHMS} Ω`, guessed: libraryOut === null };
  }
  // Only the board's supply connector and its rail regulator carry the board's power (the others carry none).
  const supply = supplyConnector(d), rail = railRegulator(d);
  const joins = (a: string | undefined, b: string | undefined) => !!a && !!b && ((t.from === a && t.to === b) || (t.from === b && t.to === a));
  if (joins(supply?.id, rail?.id)) return { amps: supplyCurrentA(d), what: 'the whole board\'s draw from USB', guessed: assumedLoads(d).length > 0 };
  const battery = [from, to].find((p) => p?.kind === 'battery');
  // The coin cell only keeps the clock while USB runs the board.
  if (battery && supply && joins(battery.id, rail?.id)) return { amps: 0, what: 'nothing while USB runs the board', guessed: false };
  const chip = [from, to].find((p) => p?.kind === 'chip');
  if (chip && joins(chip.id, rail?.id)) {
    const libraryA = radioCurrentA(chip);
    return { amps: libraryA ?? chip.watts / RAIL_V, what: `${chip.label}'s draw`, guessed: assumedLoads(d).some((p) => p.id === chip.id) };
  }
  return null;
}

/** The copper's cross-section, mil². */
const areaMil2 = (t: Trace) => t.wMm * MIL_PER_MM * t.cuMm * MIL_PER_MM;

/** The current this trace's copper carries for a given temperature rise, A (IPC-2221, outer layer). */
export const traceCapacityA = (t: Trace, riseC = TRACE_RISE_LIMIT_C) => IPC2221_OUTER_K * riseC ** 0.44 * areaMil2(t) ** 0.725;

/** How far this much current warms the trace above the board, °C (IPC-2221, outer layer, turned round). */
export const traceRiseC = (t: Trace, amps: number) => (amps / (IPC2221_OUTER_K * areaMil2(t) ** 0.725)) ** (1 / 0.44);

/** The width this trace's copper needs to carry this current within the rise limit, mm (IPC-2221, outer layer). */
export function traceWidthNeededMm(t: Trace, amps: number, riseC = TRACE_RISE_LIMIT_C): number {
  const areaNeededMil2 = (amps / (IPC2221_OUTER_K * riseC ** 0.44)) ** (1 / 0.725);
  return areaNeededMil2 / (t.cuMm * MIL_PER_MM) / MIL_PER_MM;
}
