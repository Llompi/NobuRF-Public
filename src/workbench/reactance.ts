/**
 * The port's reactance read as one lossless part, the way a loop or via
 * tool reports it: X = w L above zero, X = -1 / (w C) below. This holds
 * while the structure is electrically small, well below its first
 * resonance; near one, X / w grows without bound and is no longer an
 * inductance of anything. Shunt capacitance across the port (between
 * planes, say) pulls X / w up by about w^2 L C.
 */
export type ReactancePart = { kind: 'inductance'; nH: number } | { kind: 'capacitance'; pF: number } | { kind: 'none' };

export function reactanceAsPart(xOhm: number, fGHz: number): ReactancePart {
  if (!(fGHz > 0)) throw new Error(`reactanceAsPart: frequency must be positive, got ${fGHz} GHz`);
  if (!Number.isFinite(xOhm)) throw new Error(`reactanceAsPart: reactance ${xOhm} Ω is not a number`);
  const omega = 2 * Math.PI * fGHz * 1e9;
  if (xOhm > 0) return { kind: 'inductance', nH: (xOhm / omega) * 1e9 };
  if (xOhm < 0) return { kind: 'capacitance', pF: (-1 / (omega * xOhm)) * 1e12 };
  return { kind: 'none' };
}

const VALIDITY = 'lossless series model; holds well below the first resonance';

/** The part in words for the results' facts. */
export function reactancePartText(part: ReactancePart): string {
  if (part.kind === 'inductance') return `${part.nH.toPrecision(4)} nH (X / ω, ${VALIDITY})`;
  if (part.kind === 'capacitance') return `${part.pF.toPrecision(4)} pF (−1 / (ωX), ${VALIDITY})`;
  return 'no reactance';
}
