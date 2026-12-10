/**
 * Frequency-domain material values for the driven FEM, from a resolved
 * project's layers: the same models the FDTD path uses (materials.ts,
 * dispersion.ts), evaluated exactly at each frequency instead of fitted
 * to a time-domain update.
 */
import { relativeValue } from '../shared/medium_response';
import { roughnessFactor, skinDepthM } from '../shared/conductor';
import type { ResolvedLayer } from '../project/resolve';

export type Complex = [number, number];

/**
 * Relative eps and mu of a dielectric layer at fHz (e^{j omega t}: loss is a
 * negative imaginary part). Without a permittivity response a loss tangent is
 * a conductivity exact at the loss reference, as in the FDTD solver.
 */
export function layerMedium(layer: Extract<ResolvedLayer, { type: 'dielectric' }>, fHz: number, lossReferenceHz: number): { eps: Complex; mu: Complex } {
  const eps: Complex = layer.responses.permittivity
    ? relativeValue(layer.responses.permittivity, fHz)
    : [layer.epsR, -layer.epsR * layer.tanDelta * (lossReferenceHz / fHz)];
  const mu: Complex = layer.responses.permeability ? relativeValue(layer.responses.permeability, fHz) : [1, 0];
  return { eps, mu };
}

/** Foils thinner than this many skin depths fail the Leontovich condition (the field reaches through to the other face). */
export const THICK_FOIL_SKIN_DEPTHS = 3;

/** A note when a copper layer is thinner than THICK_FOIL_SKIN_DEPTHS skin depths at fHz (the lowest frequency solved), else null. */
export function thinFoilNote(layer: Extract<ResolvedLayer, { type: 'copper' }>, fHz: number): string | null {
  if (layer.conductivitySPerM === null) return null;
  const deltaMm = skinDepthM(layer.conductivitySPerM, fHz) * 1e3;
  if (layer.thicknessMm >= THICK_FOIL_SKIN_DEPTHS * deltaMm) return null;
  return `copper loss: layer ${layer.name} is ${layer.thicknessMm} mm thick, under ${THICK_FOIL_SKIN_DEPTHS} skin depths (${deltaMm.toPrecision(3)} mm at ${(fHz / 1e9).toPrecision(4)} GHz); its surface impedance assumes a thick conductor, so its loss is off at the low end of the band`;
}

/**
 * Surface impedance (ohm) of a good conductor, (1 + j) R_s with
 * R_s = K_rough / (sigma delta): the Leontovich condition for a conductor many
 * skin depths thick, with the foil's roughness factor.
 */
export function surfaceImpedance(layer: Extract<ResolvedLayer, { type: 'copper' }>, fHz: number): Complex {
  if (layer.conductivitySPerM === null) return [0, 0];
  const sigma = layer.conductivitySPerM;
  const rs = roughnessFactor(layer.roughness, sigma, fHz) / (sigma * skinDepthM(sigma, fHz));
  return [rs, rs];
}
