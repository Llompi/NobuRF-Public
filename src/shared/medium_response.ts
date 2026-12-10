/**
 * Frequency response of a dispersive medium (constant part, conduction loss and
 * Debye/Lorentz poles), shared by the FDTD engine and the FEM solvers.
 */
export type Pole =
  | { type: 'debye'; delta: number; fRelaxHz: number }
  | { type: 'lorentz'; delta: number; fResHz: number; dampingHz: number };

export interface MediumResponse {
  inf: number;
  /** sigma / eps0 (E) or sigma_m / mu0 (H), in 1/s. */
  lossRate: number;
  poles: Pole[];
}

export type Complex = [re: number, im: number];

export const constantResponse = (value: number, lossRate = 0): MediumResponse => ({ inf: value, lossRate, poles: [] });
export const VACUUM_RESPONSE: MediumResponse = constantResponse(1);

export function poleSusceptibility(pole: Pole, fHz: number): Complex {
  const w = 2 * Math.PI * fHz;
  if (pole.type === 'debye') {
    const wt = fHz / pole.fRelaxHz;
    const den = 1 + wt * wt;
    return [pole.delta / den, (-pole.delta * wt) / den];
  }
  const w0 = 2 * Math.PI * pole.fResHz;
  const g = 2 * Math.PI * pole.dampingHz;
  const re = w0 * w0 - w * w;
  const im = w * g;
  const den = re * re + im * im;
  const scale = pole.delta * w0 * w0;
  return [(scale * re) / den, (-scale * im) / den];
}

/** The relative permittivity or permeability at fHz. */
export function relativeValue(r: MediumResponse, fHz: number): Complex {
  let re = r.inf;
  let im = -r.lossRate / (2 * Math.PI * fHz);
  for (const pole of r.poles) {
    const [cr, ci] = poleSusceptibility(pole, fHz);
    re += cr;
    im += ci;
  }
  return [re, im];
}
