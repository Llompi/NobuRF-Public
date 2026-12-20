/**
 * Which named traces carry a signal fast enough that their length matters, and the rough impedance their width gives.
 * A trace longer than about a tenth of its signal's wavelength along the board acts like a transmission line: its
 * width then sets an impedance, and a mismatch with the 50 Ω the radio and antenna expect sends some of the signal back.
 * Power lines carry DC and have no such length. The impedance is Hammerstad and Jensen's static microstrip (1980, the
 * same the patch estimate uses) with Wheeler's copper-thickness correction; a real board's glass weave and solder mask
 * move it a few ohms.
 */
import { hammerstadJensenStatic } from '../../shared/microstrip';
import { groundGapAssumed, type Device } from './device';
import { RADIO_CENTER_GHZ } from './moves';
import { traceLengthMm, type Trace } from './traces';

/** Light's speed, mm per ns. */
const LIGHT_MM_PER_NS = 299.792458;
/** A trace longer than this share of its signal's wavelength along the board acts like a transmission line. */
const TRANSMISSION_LINE_SHARE = 0.1;
/** The impedance the radio and antenna are matched to, Ω. */
export const RF_MATCH_OHMS = 50;
/** On a four-layer board, the outer copper is taken to sit this far over the ground layer beneath it, mm (a common stack; assumed). */
const FOUR_LAYER_PREPREG_MM = 0.2;

/** How far the trace's copper sits over its ground: the board's thickness on two layers, the prepreg on four or more. */
export const groundGapMm = (d: Device) => (groundGapAssumed(d) ? FOUR_LAYER_PREPREG_MM : d.board.thicknessMm);

/** A microstrip's impedance, Ω, and the permittivity its signal sees, from width, height over ground, copper and εr. */
export function microstrip(wMm: number, hMm: number, cuMm: number, epsR: number): { ohms: number; epsEff: number } {
  if (!(wMm > 0 && hMm > 0 && cuMm > 0 && epsR >= 1)) throw new Error(`A microstrip needs a width, a height, copper and εr of at least 1 (got ${wMm}, ${hMm}, ${cuMm}, ${epsR})`);
  // Copper thickness widens the strip a little (Wheeler's correction, its narrow form below w/h = 1/2π).
  const wEff = wMm + (cuMm / Math.PI) * (1 + Math.log(wMm / hMm < 1 / (2 * Math.PI) ? (4 * Math.PI * wMm) / cuMm : (2 * hMm) / cuMm));
  const { z0Ohm, epsEff } = hammerstadJensenStatic(wEff / hMm, epsR);
  return { ohms: z0Ohm, epsEff };
}

/** The width that gives this impedance over this ground, mm (impedance falls as the strip widens). */
export function widthForOhms(ohms: number, hMm: number, cuMm: number, epsR: number): number {
  const LEAST_MM = 0.01, MOST_MM = 50;
  if (!(microstrip(LEAST_MM, hMm, cuMm, epsR).ohms > ohms && microstrip(MOST_MM, hMm, cuMm, epsR).ohms < ohms)) throw new Error(`No strip from ${LEAST_MM} to ${MOST_MM} mm gives ${ohms} Ω here`);
  let lo = LEAST_MM, hi = MOST_MM;
  for (let n = 0; n < 60; n++) { const mid = Math.sqrt(lo * hi); if (microstrip(mid, hMm, cuMm, epsR).ohms > ohms) lo = mid; else hi = mid; }
  return Math.sqrt(lo * hi);
}

export interface TraceSignal {
  /** The signal's frequency, GHz. */
  ghz: number;
  lengthMm: number;
  /** The signal's wavelength along this trace, mm. */
  wavelengthMm: number;
  /** True when the trace is long enough for its length to matter. */
  transmissionLine: boolean;
  ohms: number;
  /** The width that would give 50 Ω here, mm. */
  width50Mm: number;
}

/** The fast signal a named trace carries, or null when it carries DC (a power line). The RF feed carries the radio's band. */
export function traceSignal(d: Device, t: Trace): TraceSignal | null {
  if (t.to !== 'antenna' && t.from !== 'antenna') return null;
  if (d.hasAntenna === false) return null;
  const hMm = groundGapMm(d), epsR = d.antenna.epsR;
  const { ohms, epsEff } = microstrip(t.wMm, hMm, t.cuMm, epsR);
  const ghz = RADIO_CENTER_GHZ;
  const wavelengthMm = LIGHT_MM_PER_NS / ghz / Math.sqrt(epsEff);
  const lengthMm = traceLengthMm(d, t);
  return { ghz, lengthMm, wavelengthMm, transmissionLine: lengthMm > TRANSMISSION_LINE_SHARE * wavelengthMm, ohms, width50Mm: widthForOhms(RF_MATCH_OHMS, hMm, t.cuMm, epsR) };
}
