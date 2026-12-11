/**
 * How a board bends under a load: a thin (Kirchhoff) plate,
 *
 *   E = ½ ∫ D [ (w,xx + w,yy)² − 2(1−ν)(w,xx w,yy − w,xy²) ] dA − ∫ p w dA,
 *
 * minimized over the deflection w on a uniform grid, with w = 0 at pinned
 * cells (screws, or the edges of a clamped frame). Free edges need no special
 * treatment: they are what the energy leaves unconstrained. Curvatures are
 * central differences at interior nodes; the minimum is found by conjugate
 * gradients, warm-started from the last answer. Surface strain is
 * ε = (h/2)·curvature, the number solder joints and parts care about.
 */

export interface Plate {
  nx: number;
  ny: number;
  dMm: number;
  /** Board thickness, mm; Young's modulus, GPa; Poisson's ratio. */
  hMm: number;
  eGPa: number;
  nu: number;
  /** Pinned nodes (w = 0). */
  pinned: Uint8Array;
}

/** FR-4 in-plane: E about 22 GPa, ν about 0.15 (typical laminate datasheet values). */
export const FR4_PLATE = { eGPa: 22, nu: 0.15 };

export function flexuralRigidity(p: Plate): number {
  const e = p.eGPa * 1e9, h = p.hMm * 1e-3;
  return (e * h ** 3) / (12 * (1 - p.nu ** 2)); // N·m
}

/** Apply the stiffness operator K (energy Hessian) to w: out = K w. Units: N/m per node area. */
function applyK(p: Plate, w: Float64Array, out: Float64Array): void {
  const { nx, ny, nu } = p;
  const d = p.dMm * 1e-3, d2 = d * d;
  const D = flexuralRigidity(p);
  out.fill(0);
  const a = d2; // area per interior node
  for (let j = 1; j < ny - 1; j++) {
    for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i;
      const kxx = (w[k + 1] - 2 * w[k] + w[k - 1]) / d2;
      const kyy = (w[k + nx] - 2 * w[k] + w[k - nx]) / d2;
      const kxy = (w[k + nx + 1] - w[k + nx - 1] - w[k - nx + 1] + w[k - nx - 1]) / (4 * d2);
      // Moments (per unit length): the energy density's derivatives with respect to each curvature.
      const mxx = D * (kxx + nu * kyy) * a, myy = D * (kyy + nu * kxx) * a, mxy = 2 * D * (1 - nu) * kxy * a;
      // Scatter back through the transpose of the curvature stencils.
      out[k + 1] += mxx / d2; out[k] -= 2 * mxx / d2; out[k - 1] += mxx / d2;
      out[k + nx] += myy / d2; out[k] -= 2 * myy / d2; out[k - nx] += myy / d2;
      const t = mxy / (4 * d2);
      out[k + nx + 1] += t; out[k + nx - 1] -= t; out[k - nx + 1] -= t; out[k - nx - 1] += t;
    }
  }
  for (let k = 0; k < out.length; k++) if (p.pinned[k]) out[k] = 0;
}

/**
 * Deflection under a pressure map (Pa per node; a point force F on one node is
 * F / d² there). Returns w in mm. warm is a previous answer to start from.
 */
export function solveFlex(p: Plate, pressurePa: Float64Array, warm?: Float64Array, tol = 1e-10, maxIter = 6000): Float64Array {
  const job = startFlex(p, pressurePa, warm, tol, maxIter);
  job.run(Infinity);
  return job.deflectMm();
}

/** A plate solve that can stop and resume, so a page can spread it over frames instead of freezing on it. */
export interface FlexJob {
  /** Runs conjugate-gradient iterations until converged or the time budget (ms) is spent; true once converged. */
  run(budgetMs: number): boolean;
  /** The current deflection, mm (the converged answer once run has returned true). */
  deflectMm(): Float64Array;
}

export function startFlex(p: Plate, pressurePa: Float64Array, warm?: Float64Array, tol = 1e-10, maxIter = 6000): FlexJob {
  const n = p.nx * p.ny, a = (p.dMm * 1e-3) ** 2;
  const w = warm ? Float64Array.from(warm, (v) => v * 1e-3) : new Float64Array(n);
  const b = new Float64Array(n);
  for (let k = 0; k < n; k++) b[k] = p.pinned[k] ? 0 : pressurePa[k] * a;
  for (let k = 0; k < n; k++) if (p.pinned[k]) w[k] = 0;
  const r = new Float64Array(n), z = new Float64Array(n), q = new Float64Array(n);
  applyK(p, w, q);
  for (let k = 0; k < n; k++) r[k] = b[k] - q[k];
  z.set(r);
  let rr = dot(r, r), it = 0;
  const bb = Math.max(dot(b, b), 1e-300);
  const done = () => it >= maxIter || rr / bb <= tol * tol;
  return {
    run(budgetMs: number) {
      const until = performance.now() + budgetMs;
      while (!done()) {
        applyK(p, z, q);
        const alpha = rr / dot(z, q);
        for (let k = 0; k < n; k++) { w[k] += alpha * z[k]; r[k] -= alpha * q[k]; }
        const rr2 = dot(r, r);
        const beta = rr2 / rr;
        rr = rr2;
        for (let k = 0; k < n; k++) z[k] = r[k] + beta * z[k];
        it++;
        // Checking the clock every few iterations keeps its cost out of the loop.
        if (it % 8 === 0 && performance.now() > until) break;
      }
      return done();
    },
    deflectMm: () => w.map((v) => v * 1e3),
  };
}

/** Largest surface strain per node (microstrain) from the deflection, ε = (h/2)·|principal curvature|. */
export function surfaceStrain(p: Plate, wMm: Float64Array): Float32Array {
  const { nx, ny } = p;
  const d2 = (p.dMm * 1e-3) ** 2, half = (p.hMm * 1e-3) / 2;
  const out = new Float32Array(nx * ny);
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i;
    const w = (kk: number) => wMm[kk] * 1e-3;
    const kxx = (w(k + 1) - 2 * w(k) + w(k - 1)) / d2;
    const kyy = (w(k + nx) - 2 * w(k) + w(k - nx)) / d2;
    const kxy = (w(k + nx + 1) - w(k + nx - 1) - w(k - nx + 1) + w(k - nx - 1)) / (4 * d2);
    const mean = (kxx + kyy) / 2, rad = Math.hypot((kxx - kyy) / 2, kxy);
    out[k] = half * Math.max(Math.abs(mean + rad), Math.abs(mean - rad)) * 1e6;
  }
  return out;
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += a[k] * b[k];
  return s;
}
