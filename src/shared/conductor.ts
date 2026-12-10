/** Skin depth and foil roughness of a conductor, shared by the FDTD engine and the FEM solvers. */
const MU0 = 4e-7 * Math.PI;

/** Skin depth sqrt(1 / (pi f mu0 sigma)) in metres. */
export function skinDepthM(conductivitySPerM: number, fHz: number): number {
  return 1 / Math.sqrt(Math.PI * fHz * MU0 * conductivitySPerM);
}

/**
 * Surface roughness of a copper foil:
 *  - hammerstad: Hammerstad and Jensen, "Accurate models for microstrip
 *    computer-aided design", IEEE MTT-S Digest 1980, 407-409:
 *    K = 1 + (2 / pi) atan(1.4 (rms / delta)^2). Saturates at 2.
 *  - groisse: Groisse, Bardi, Biro, Preis and Richter, "Parameters of lossy
 *    cavity resonators calculated by the finite element method", IEEE Trans.
 *    Magnetics 32(3), 894-897, 1996: K = 1 + exp(-(delta / (2 rms))^1.6).
 *    Saturates at 2.
 *  - huray: Huray et al., "Impact of copper surface texture on loss: a
 *    model that works", DesignCon 2010, with one sphere size (the
 *    "cannonball" form of Simonovich, DesignCon 2015):
 *    K = 1 + (3 / 2) SR / (1 + delta / a + delta^2 / (2 a^2)),
 *    a the sphere radius and SR = N 4 pi a^2 / A_flat the spheres' surface
 *    over the flat area they sit on. Grows past 2 for rough foils.
 */
export type Roughness =
  | { model: 'hammerstad'; rmsUm: number }
  | { model: 'groisse'; rmsUm: number }
  | { model: 'huray'; radiusUm: number; surfaceRatio: number };

export function roughnessFactor(r: Roughness | null, conductivitySPerM: number, fHz: number): number {
  if (!r) return 1;
  const delta = skinDepthM(conductivitySPerM, fHz);
  switch (r.model) {
    case 'hammerstad': return 1 + (2 / Math.PI) * Math.atan(1.4 * (r.rmsUm * 1e-6 / delta) ** 2);
    case 'groisse': return 1 + Math.exp(-((delta / (2 * r.rmsUm * 1e-6)) ** 1.6));
    case 'huray': {
      const a = r.radiusUm * 1e-6;
      return 1 + (1.5 * r.surfaceRatio) / (1 + delta / a + (delta * delta) / (2 * a * a));
    }
  }
}
