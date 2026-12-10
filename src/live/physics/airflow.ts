/**
 * Air moving through a case, in the plane just above the board: a 2D lattice
 * Boltzmann solve (D2Q9, BGK collision with a Smagorinsky eddy viscosity so a
 * coarse grid stays stable at case-sized Reynolds numbers). Air enters through
 * an inlet on the left wall at a set speed, leaves through the right wall, and
 * flows around solid parts. It steps in real time; a frame runs a few steps.
 * A real solve of a coarse 2D model: it shows where air goes and how fast,
 * not the 3D flow over every part.
 */

/** Lattice directions: rest, 4 axis, 4 diagonal. */
const EX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
const EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
const W = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
const OPP = [0, 3, 4, 1, 2, 7, 8, 5, 6];

export interface FlowSetup {
  nx: number;
  ny: number;
  /** Lattice cell size, mm. */
  dMm: number;
  /** Inlet on the left wall, rows [j0, j1), and the right-wall outlet rows. */
  inlet: [number, number];
  outlet: [number, number];
  /** Inlet speed in lattice units (keep ≤ 0.1 for low compressibility). */
  uIn: number;
  /** Relaxation time; viscosity ν = (τ − ½)/3 in lattice units. */
  tau: number;
  /** Solid cells (walls and parts), row-major. */
  solid: Uint8Array;
}

export interface FlowState {
  setup: FlowSetup;
  f: Float32Array;
  next: Float32Array;
  rho: Float32Array;
  ux: Float32Array;
  uy: Float32Array;
  steps: number;
}

/** A closed box with an inlet and outlet, solid walls everywhere else. */
export function boxSetup(nx: number, ny: number, dMm: number, inlet: [number, number], outlet: [number, number], uIn: number, tau = 0.56): FlowSetup {
  const solid = new Uint8Array(nx * ny);
  for (let i = 0; i < nx; i++) { solid[i] = 1; solid[(ny - 1) * nx + i] = 1; }
  for (let j = 0; j < ny; j++) {
    if (j < inlet[0] || j >= inlet[1]) solid[j * nx] = 1;
    if (j < outlet[0] || j >= outlet[1]) solid[j * nx + nx - 1] = 1;
  }
  return { nx, ny, dMm, inlet, outlet, uIn, tau, solid };
}

/** Mark a rectangle of cells solid (a part), in cell indices. */
export function addSolid(setup: FlowSetup, i0: number, j0: number, i1: number, j1: number): void {
  for (let j = Math.max(1, j0); j < Math.min(setup.ny - 1, j1); j++)
    for (let i = Math.max(1, i0); i < Math.min(setup.nx - 1, i1); i++) setup.solid[j * setup.nx + i] = 1;
}

export function startFlow(setup: FlowSetup): FlowState {
  const n = setup.nx * setup.ny;
  const f = new Float32Array(n * 9);
  for (let k = 0; k < n; k++) for (let q = 0; q < 9; q++) f[k * 9 + q] = W[q];
  return { setup, f, next: new Float32Array(n * 9), rho: new Float32Array(n).fill(1), ux: new Float32Array(n), uy: new Float32Array(n), steps: 0 };
}

const CS = 0.1; // Smagorinsky constant (lattice units, as in Hou et al. 1996)

/** Advance the flow by `steps` lattice steps. */
const feq = new Float64Array(9);

export function stepFlow(s: FlowState, steps: number): void {
  const { nx, ny, solid, tau, uIn, inlet } = s.setup;
  for (let step = 0; step < steps; step++) {
    let f = s.f;
    const next = s.next;
    // Collide (with local eddy viscosity) and stream, bouncing back off solids.
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if (solid[k]) continue;
        const b = k * 9;
        let rho = 0, mx = 0, my = 0;
        for (let q = 0; q < 9; q++) { const v = f[b + q]; rho += v; mx += v * EX[q]; my += v * EY[q]; }
        let ux = mx / rho, uy = my / rho;
        s.rho[k] = rho; s.ux[k] = ux; s.uy[k] = uy;
        const usq = ux * ux + uy * uy;
        let pxx = 0, pyy = 0, pxy = 0;
        for (let q = 0; q < 9; q++) {
          const eu = EX[q] * ux + EY[q] * uy;
          feq[q] = W[q] * rho * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * usq);
          const neq = f[b + q] - feq[q];
          pxx += EX[q] * EX[q] * neq; pyy += EY[q] * EY[q] * neq; pxy += EX[q] * EY[q] * neq;
        }
        const qn = Math.sqrt(pxx * pxx + pyy * pyy + 2 * pxy * pxy);
        const tauEff = 0.5 * (tau + Math.sqrt(tau * tau + 18 * CS * CS * qn / rho));
        for (let q = 0; q < 9; q++) {
          const post = f[b + q] - (f[b + q] - feq[q]) / tauEff;
          const ti = i + EX[q], tj = j + EY[q];
          if (ti < 0 || ti >= nx || tj < 0 || tj >= ny) continue;
          const tk = tj * nx + ti;
          if (solid[tk]) next[b + OPP[q]] = post; else next[tk * 9 + q] = post;
        }
      }
    }
    // Inlet: the set velocity, at the density just inside. Outlet: ambient pressure
    // (density 1), at the velocity just inside. Both as equilibria (Guo-style).
    const setEq = (k: number, rho: number, ux: number, uy: number) => {
      const usq = ux * ux + uy * uy;
      for (let q = 0; q < 9; q++) { const eu = EX[q] * ux + EY[q] * uy; next[k * 9 + q] = W[q] * rho * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * usq); }
    };
    const moments = (k: number) => {
      let rho = 0, mx = 0, my = 0;
      for (let q = 0; q < 9; q++) { const v = next[k * 9 + q]; rho += v; mx += v * EX[q]; my += v * EY[q]; }
      return { rho, ux: mx / rho, uy: my / rho };
    };
    for (let j = inlet[0]; j < inlet[1]; j++) setEq(j * nx, moments(j * nx + 1).rho, uIn, 0);
    for (let j = s.setup.outlet[0]; j < s.setup.outlet[1]; j++) {
      const m = moments(j * nx + nx - 2);
      setEq(j * nx + nx - 1, 1, m.ux, m.uy);
    }
    s.f = next; s.next = f; f = s.f;
    s.steps++;
  }
}

/** Air speed per cell in m/s, given the real inlet speed the lattice's uIn stands for. */
export function speedMps(s: FlowState, inletMps: number): Float32Array {
  const out = new Float32Array(s.ux.length);
  const scale = inletMps / s.setup.uIn;
  for (let k = 0; k < out.length; k++) out[k] = s.setup.solid[k] ? 0 : Math.hypot(s.ux[k], s.uy[k]) * scale;
  return out;
}
