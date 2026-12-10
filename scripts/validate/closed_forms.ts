/** Closed-form microstrip references shared by the validation scripts. */

export { hammerstadJensenStatic, kirschningJansenEpsEff } from '../../src/shared/microstrip';

/**
 * Conductor loss of a microstrip of thickness t, strip and ground, in Np/m:
 * Pucel, Massé and Hartwig, "Losses in microstrip," IEEE Trans. MTT 16(6),
 * 1968, pp. 342-350, in the form of Gupta, Garg, Bahl and Bhartia,
 * "Microstrip Lines and Slotlines." The ln(2h/t) term is the current crowding
 * at the strip edges; it grows without bound as t -> 0. The narrow branch
 * (W/h < 1/(2 pi)) is not implemented. The two fits meet at W/h = 2 with a
 * step of about 12 %. Lengths in mm.
 */
export function pucelConductorLossNpPerM(widthMm: number, heightMm: number, thicknessMm: number, z0Ohm: number, rsOhm: number): number {
  const w = widthMm, h = heightMm, t = thicknessMm;
  if (w / h < 1 / (2 * Math.PI)) throw new Error('pucelConductorLossNpPerM: W/h below 1/(2 pi) is not implemented');
  const we = w + (t / Math.PI) * (1 + Math.log((2 * h) / t));
  const edge = 1 + h / we + (h / (Math.PI * we)) * (Math.log((2 * h) / t) - t / h);
  const shape = w / h <= 2
    ? (1 / (2 * Math.PI)) * (1 - (we / (4 * h)) ** 2)
    : (we / h + we / (Math.PI * h) / (we / (2 * h) + 0.94)) / (we / h + (2 / Math.PI) * Math.log(2 * Math.PI * Math.E * (we / (2 * h) + 0.94))) ** 2;
  return (shape * edge * rsOhm) / (z0Ohm * h * 1e-3);
}
