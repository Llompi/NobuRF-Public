import type { ExcitationConfig } from './types';

/**
 * Gaussian-modulated sine:  vs(t) = exp(-((t - t0)/tau)^2) * sin(2 pi fc (t - t0))
 *
 * The pulse spectrum is a Gaussian centered on fc with 1/e half-width
 * 1/(pi*tau), minus its mirror image at -fc (bandDriveDb). We make it as wide
 * as the whole analysis band, so a band away from DC gets -2.2 dB of drive at
 * its edges, while keeping the pulse short in time. A short pulse leaves more
 * of the step budget for ring-down, which is what actually limits S11 accuracy
 * on a resonant patch. A band reaching toward DC gets far less at f_min (the
 * pulse has no DC content): lowDriveWarning says so, tests/source.test.ts
 * measures what it costs.
 */
export interface SourceParams {
  fcHz: number;
  tauSec: number;
  t0Sec: number;
  amplitude: number;
}

export function sourceParams(exc: ExcitationConfig): SourceParams {
  const fc = ((exc.fMinGHz + exc.fMaxGHz) / 2) * 1e9;
  const span = (exc.fMaxGHz - exc.fMinGHz) * 1e9;
  const tau = 1 / (Math.PI * span);
  return { fcHz: fc, tauSec: tau, t0Sec: 3.5 * tau, amplitude: 1 };
}

export function sourceValue(p: SourceParams, tSec: number): number {
  const u = (tSec - p.t0Sec) / p.tauSec;
  return p.amplitude * Math.exp(-u * u) * Math.sin(2 * Math.PI * p.fcHz * (tSec - p.t0Sec));
}

/** Steps after which the source is effectively off (|vs| < 1e-6). */
export function sourceEndStep(p: SourceParams, dtSec: number): number {
  return Math.ceil((p.t0Sec + 3.72 * p.tauSec) / dtSec);
}

/**
 * Drive at fGHz relative to the strongest drive in the band, in dB: the pulse's spectrum is
 * exp(-((f - fc)/span)^2) - exp(-((f + fc)/span)^2), its Gaussian and the mirror image at -fc.
 */
export function bandDriveDb(fMinGHz: number, fMaxGHz: number, fGHz: number): number {
  const fc = (fMinGHz + fMaxGHz) / 2;
  const span = fMaxGHz - fMinGHz;
  const spectrum = (f: number) => Math.exp(-(((f - fc) / span) ** 2)) - Math.exp(-(((f + fc) / span) ** 2));
  // The peak sits at or just above fc; the mirror term only pulls the low side down.
  let peak = 0;
  for (let n = 0; n <= 200; n++) peak = Math.max(peak, spectrum(fMinGHz + (span * n) / 200));
  return 20 * Math.log10(spectrum(fGHz) / peak);
}

/**
 * Drive below this, relative to the band's peak, counts as low. Not a sharp edge: at a 40 dB stop the line template's
 * S21 phase error grows smoothly with the deficit, about 0.5 degree near -20 dB (a probe in the Dec 4 review), and
 * 0.55 GHz on its 0.05 to 10 GHz band (-19 dB) reads no worse than full drive (tests/source.test.ts).
 */
export const LOW_DRIVE_DB = -20;
/**
 * The line template's f_min, 0.05 GHz on a 0.05 to 10 GHz band, gets 39 dB less drive than the band's peak. At a
 * 60 dB energy stop its S21 phase there is within 0.5 degree, at 40 dB over 3 degrees off (tests/source.test.ts;
 * energy is checked every 100 steps, so those runs reached about 65 and 44 dB). Deeper deficits are not measured.
 */
export const LOW_DRIVE_STOP_DB = 60;
export const LOW_DRIVE_MEASURED_DB = -40;

/**
 * A warning when the band's weakest frequency gets under LOW_DRIVE_DB of drive, unless the energy stop reaches
 * LOW_DRIVE_STOP_DB and the deficit is no deeper than the measured one. The truncation residue a stopped run leaves
 * is spread over the band, so a frequency the pulse barely drives carries more of it against its own signal: on the
 * line template at 40 dB, over 15 dB more at 0.05 GHz than at the worst full-drive frequency (19 dB measured).
 */
export function lowDriveWarning(fMinGHz: number, fMaxGHz: number, energyDecayDb: number): string | null {
  const weakest = [fMinGHz, fMaxGHz].map((f) => ({ f, db: bandDriveDb(fMinGHz, fMaxGHz, f) })).sort((a, b) => a.db - b.db)[0]!;
  if (weakest.db >= LOW_DRIVE_DB) return null;
  const deficit = Math.round(-weakest.db);
  const head = `analysis: the source pulse has no DC content, so ${weakest.f} GHz gets ${deficit} dB less drive than the band's peak, ` +
    'and the residue left when the run stops weighs more there than elsewhere in the band.';
  if (weakest.db < LOW_DRIVE_MEASURED_DB) {
    return `${head} No stop has been measured to cover a deficit this deep (a 39 dB one needed 60 dB): ` +
      'check that frequency at a higher analysis.stop.energy_decay_db, or start the band higher';
  }
  if (energyDecayDb >= LOW_DRIVE_STOP_DB) return null;
  return `${head} A line driven 39 dB down at f_min read S21 phase there over 3 degrees off at a 40 dB stop and within ` +
    `0.5 degree at ${LOW_DRIVE_STOP_DB} dB. Raise analysis.stop.energy_decay_db to ${LOW_DRIVE_STOP_DB}, or start the band higher`;
}
