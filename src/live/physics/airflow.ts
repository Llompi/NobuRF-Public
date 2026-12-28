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

export interface VelocityCell {
  k: number;
  neighbor: number;
  ux: number;
  uy: number;
}

export interface PressureCell {
  k: number;
  neighbor: number;
}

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
  /** Optional general velocity boundary cells (for open air and own-case openings). */
  velocityCells?: VelocityCell[];
  /** Optional general ambient-pressure boundary cells (for open edges). */
  pressureCells?: PressureCell[];
  /** Optional initial fluid velocity [ux, uy] in lattice units for uniform open-air starts. */
  initVelocity?: [number, number];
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
  const ux = new Float32Array(n);
  const uy = new Float32Array(n);
  const init = setup.initVelocity;
  if (init && (init[0] !== 0 || init[1] !== 0)) {
    const [ix, iy] = init;
    const usq = ix * ix + iy * iy;
    for (let k = 0; k < n; k++) {
      if (setup.solid[k]) {
        for (let q = 0; q < 9; q++) f[k * 9 + q] = W[q];
      } else {
        ux[k] = ix;
        uy[k] = iy;
        for (let q = 0; q < 9; q++) {
          const eu = EX[q] * ix + EY[q] * iy;
          f[k * 9 + q] = W[q] * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * usq);
        }
      }
    }
  } else {
    for (let k = 0; k < n; k++) for (let q = 0; q < 9; q++) f[k * 9 + q] = W[q];
  }
  return { setup, f, next: new Float32Array(n * 9), rho: new Float32Array(n).fill(1), ux, uy, steps: 0 };
}

const CS = 0.1; // Smagorinsky constant (lattice units, as in Hou et al. 1996)

/** Advance the flow by `steps` lattice steps. */
export function stepFlow(s: FlowState, steps: number): void {
  const { nx, ny, solid, tau, uIn, inlet } = s.setup;
  const cs2x18 = 18 * CS * CS, tau2 = tau * tau;
  const w0 = 4 / 9, w1 = 1 / 9, w2 = 1 / 36;
  // Where each direction streams to from cell k: k + OFF[q] (no wrap: edge cells are solid walls or set by the vents).
  const OFF = [0, 1, nx, -1, -nx, nx + 1, nx - 1, -nx - 1, -nx + 1];
  const { rho: R, ux: UX, uy: UY } = s;
  for (let step = 0; step < steps; step++) {
    let f = s.f;
    const next = s.next;
    // Collide (with local eddy viscosity) and stream, bouncing back off solids. The nine directions are written out:
    // this loop is most of a frame's physics, and the unrolled form runs about twice as fast as a loop over q (it sums in a
    // different order, so it matches that form to rounding, not bit for bit).
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if (solid[k]) continue;
        const b = k * 9;
        const f0 = f[b], f1 = f[b + 1], f2 = f[b + 2], f3 = f[b + 3], f4 = f[b + 4], f5 = f[b + 5], f6 = f[b + 6], f7 = f[b + 7], f8 = f[b + 8];
        const rho = f0 + f1 + f2 + f3 + f4 + f5 + f6 + f7 + f8;
        const ux = (f1 - f3 + f5 - f6 - f7 + f8) / rho, uy = (f2 - f4 + f5 + f6 - f7 - f8) / rho;
        R[k] = rho; UX[k] = ux; UY[k] = uy;
        const usq = 1.5 * (ux * ux + uy * uy);
        const e0 = w0 * rho * (1 - usq);
        const e1 = w1 * rho * (1 + 3 * ux + 4.5 * ux * ux - usq), e3 = w1 * rho * (1 - 3 * ux + 4.5 * ux * ux - usq);
        const e2 = w1 * rho * (1 + 3 * uy + 4.5 * uy * uy - usq), e4 = w1 * rho * (1 - 3 * uy + 4.5 * uy * uy - usq);
        const a = ux + uy, c = -ux + uy;
        const e5 = w2 * rho * (1 + 3 * a + 4.5 * a * a - usq), e7 = w2 * rho * (1 - 3 * a + 4.5 * a * a - usq);
        const e6 = w2 * rho * (1 + 3 * c + 4.5 * c * c - usq), e8 = w2 * rho * (1 - 3 * c + 4.5 * c * c - usq);
        const n0 = f0 - e0, n1 = f1 - e1, n2 = f2 - e2, n3 = f3 - e3, n4 = f4 - e4, n5 = f5 - e5, n6 = f6 - e6, n7 = f7 - e7, n8 = f8 - e8;
        const diag = n5 + n6 + n7 + n8;
        const pxx = n1 + n3 + diag, pyy = n2 + n4 + diag, pxy = n5 - n6 + n7 - n8;
        const qn = Math.sqrt(pxx * pxx + pyy * pyy + 2 * pxy * pxy);
        const g = 1 / (0.5 * (tau + Math.sqrt(tau2 + cs2x18 * qn / rho)));
        const post0 = f0 - n0 * g, post1 = f1 - n1 * g, post2 = f2 - n2 * g, post3 = f3 - n3 * g, post4 = f4 - n4 * g;
        const post5 = f5 - n5 * g, post6 = f6 - n6 * g, post7 = f7 - n7 * g, post8 = f8 - n8 * g;
        next[b] = post0;
        // Stream each direction to its neighbor, or bounce it back where the neighbor is solid. Interior fluid cells
        // have every neighbor on the grid (walls ring the box); a vent cell on the edge skips what would leave it.
        const edge = i === 0 || j === 0 || i === nx - 1 || j === ny - 1;
        if ((!edge || (i < nx - 1))) { const tk = k + OFF[1]; if (solid[tk]) next[b + 3] = post1; else next[tk * 9 + 1] = post1; }
        if ((!edge || (j < ny - 1))) { const tk = k + OFF[2]; if (solid[tk]) next[b + 4] = post2; else next[tk * 9 + 2] = post2; }
        if ((!edge || (i > 0))) { const tk = k + OFF[3]; if (solid[tk]) next[b + 1] = post3; else next[tk * 9 + 3] = post3; }
        if ((!edge || (j > 0))) { const tk = k + OFF[4]; if (solid[tk]) next[b + 2] = post4; else next[tk * 9 + 4] = post4; }
        if ((!edge || (i < nx - 1 && j < ny - 1))) { const tk = k + OFF[5]; if (solid[tk]) next[b + 7] = post5; else next[tk * 9 + 5] = post5; }
        if ((!edge || (i > 0 && j < ny - 1))) { const tk = k + OFF[6]; if (solid[tk]) next[b + 8] = post6; else next[tk * 9 + 6] = post6; }
        if ((!edge || (i > 0 && j > 0))) { const tk = k + OFF[7]; if (solid[tk]) next[b + 5] = post7; else next[tk * 9 + 7] = post7; }
        if ((!edge || (i < nx - 1 && j > 0))) { const tk = k + OFF[8]; if (solid[tk]) next[b + 6] = post8; else next[tk * 9 + 8] = post8; }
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
    // A vent cell with a solid cell just inside it (a part across the opening) has no air to take its state from:
    // it stays shut, as the part shuts it.
    if (s.setup.velocityCells || s.setup.pressureCells) {
      if (s.setup.velocityCells) {
        for (const c of s.setup.velocityCells) {
          if (solid[c.neighbor]) continue;
          setEq(c.k, moments(c.neighbor).rho, c.ux, c.uy);
        }
      }
      if (s.setup.pressureCells) {
        for (const c of s.setup.pressureCells) {
          if (solid[c.neighbor]) continue;
          const m = moments(c.neighbor);
          setEq(c.k, 1, m.ux, m.uy);
        }
      }
    } else {
      for (let j = inlet[0]; j < inlet[1]; j++) if (!solid[j * nx + 1]) setEq(j * nx, moments(j * nx + 1).rho, uIn, 0);
      for (let j = s.setup.outlet[0]; j < s.setup.outlet[1]; j++) {
        if (solid[j * nx + nx - 2]) continue;
        const m = moments(j * nx + nx - 2);
        setEq(j * nx + nx - 1, 1, m.ux, m.uy);
      }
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
