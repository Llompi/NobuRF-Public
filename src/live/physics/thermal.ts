/**
 * Heat spreading in a circuit board: a thin plate that conducts in its own
 * plane and loses heat from both faces to the air. Per unit area,
 *
 *   k t ∇²T − (h_top + h_bottom)(T − T_air) + q = 0
 *
 * with k t the board's sheet conductance (laminate plus copper), h the film
 * coefficients (which the airflow sets), q the parts' dissipation. Edges are
 * adiabatic (a thin board loses little through them). Solved on a uniform grid
 * by red-black over-relaxation, warm-started from the last answer so a drag
 * costs a few sweeps. A real solve of this model, kept coarse to run live.
 */

export interface ThermalBoard {
  /** Board size, mm. */
  lengthMm: number;
  widthMm: number;
  /** Sheet conductance k·t, W/K (laminate and copper together; see sheetConductance). */
  sheetConductanceWPerK: number;
  /** Air temperature, °C. */
  airC: number;
  /**
   * Extra sheet conductance per cell, W/K (named traces; see traceConductance).
   * Two neighbours link through the harmonic mean of their totals, so a trace
   * conducts along its path and only the board's own sheet carries heat off its side.
   */
  extraG?: Float32Array;
  /**
   * Air temperature each cell's faces see, °C, row-major (both faces together, weighted by their film
   * coefficients; see air_heat.ts). Absent: every cell sees airC.
   */
  ambientC?: Float32Array;
}

/** A rectangular heat source on the board, mm from the board's lower-left corner. */
export interface HeatSource { xMm: number; yMm: number; wMm: number; hMm: number; watts: number }

export interface ThermalGrid {
  nx: number;
  ny: number;
  /** Cell size, mm. */
  dMm: number;
  /** Temperature per cell, °C, row-major from the lower-left corner. */
  t: Float32Array;
}

/** FR-4 through-plane conductivity and copper's, W/(m·K). */
export const K_FR4 = 0.3;
export const K_COPPER = 385;

/**
 * Sheet conductance of a laminated board, W/K: conductances of the layers in
 * parallel. copperMm is each copper layer's thickness (35 µm = 1 oz), coverage
 * the share of each layer that is copper.
 */
export function sheetConductance(boardMm: number, copperLayers: number, copperMm = 0.035, coverage = 0.6): number {
  const laminateMm = boardMm - copperLayers * copperMm;
  return (K_FR4 * laminateMm + K_COPPER * copperMm * coverage * copperLayers) * 1e-3;
}

/**
 * Film coefficient of a flat plate in air, W/(m²·K): still air about 6, and
 * laminar forced flow by the common engineering fit h = 3.9·√(v / L) (v in
 * m/s, L the plate length along the flow in m). The larger of the two holds.
 */
export function airFilmCoefficient(speedMps: number, lengthAlongFlowMm: number): number {
  return Math.max(6, forcedPlateFilm(speedMps, lengthAlongFlowMm));
}

/** The laminar flat plate's forced film alone, W/(m²·K): 3.9·√(v / L), 0 in still air. */
export function forcedPlateFilm(speedMps: number, lengthAlongFlowMm: number): number {
  return speedMps > 0 ? 3.9 * Math.sqrt(speedMps / (lengthAlongFlowMm * 1e-3)) : 0;
}

export interface StillPlateConstants {
  L: number;
  L3: number;
  Tinf: number;
  Tinf2: number;
  topConvZero: number;
  bottomConvZero: number;
  radZero: number;
}

const STEFAN_BOLTZMANN = 5.670374419e-8;
const SOLDER_MASK_EPS = 0.9;

/** Precompute board-level constants for stillPlateFilmCoefficients so cell loops avoid repeated setup. */
export function stillPlateConstants(lengthMm: number, widthMm: number, ambientC: number): StillPlateConstants {
  const lengthM = lengthMm * 1e-3;
  const widthM = widthMm * 1e-3;
  const area = lengthM * widthM;
  const L = area / (2 * (lengthM + widthM));
  const L3 = L * L * L;
  const Tinf = ambientC + 273.15;
  const Tinf2 = Tinf * Tinf;
  const r = Tinf / 300;
  const k = 0.0263 * r ** 0.85;
  const base = (10 * k) / L; // Ra^0.25 at Ra = 1e4 is 10.
  const radZero = SOLDER_MASK_EPS * STEFAN_BOLTZMANN * (4 * Tinf2 * Tinf);
  return { L, L3, Tinf, Tinf2, topConvZero: 0.54 * base, bottomConvZero: 0.27 * base, radZero };
}

/**
 * Natural convection and radiation film coefficients for a horizontal plate in still room air, W/(m²·K): Incropera's
 * horizontal-plate correlations (hot face up 0.54 Ra^¼ k/L, hot face down 0.27 Ra^¼ k/L) with L = area / perimeter,
 * solder-mask emissivity 0.9, and air properties at the film temperature. Below Ra = 1e4 the 1e4 value is used.
 */
export function stillPlateFilmCoefficients(
  surfaceC: number,
  ambientC: number,
  lengthMm: number,
  widthMm: number,
  precomputed?: StillPlateConstants,
): { topConv: number; bottomConv: number; rad: number } {
  const c = precomputed ?? stillPlateConstants(lengthMm, widthMm, ambientC);
  const dT = surfaceC - ambientC;
  if (dT <= 0) return { topConv: c.topConvZero, bottomConv: c.bottomConvZero, rad: c.radZero };
  const Ts = c.Tinf + dT;
  const Tf = 0.5 * (Ts + c.Tinf);
  const r = Tf / 300;
  const r085 = r ** 0.85;
  const r17 = r085 * r085;
  const k = 0.0263 * r085;
  const nuAlpha = (1.589e-5 * 2.25e-5) * r17 * r17;
  const raRaw = (9.81 * dT * c.L3) / (Tf * nuAlpha);
  const raRoot = raRaw > 1e4 ? Math.sqrt(Math.sqrt(raRaw)) : 10;
  const topConv = (0.54 * raRoot * k) / c.L;
  const bottomConv = (0.27 * raRoot * k) / c.L;
  const rad = SOLDER_MASK_EPS * STEFAN_BOLTZMANN * (Ts * Ts + c.Tinf2) * (Ts + c.Tinf);
  return { topConv, bottomConv, rad };
}

export function emptyGrid(board: ThermalBoard, dMm: number): ThermalGrid {
  const nx = Math.max(3, Math.round(board.lengthMm / dMm));
  const ny = Math.max(3, Math.round(board.widthMm / dMm));
  return { nx, ny, dMm: board.lengthMm / nx, t: new Float32Array(nx * ny).fill(board.airC) };
}

/** Over-relaxation factor of relax's red-black sweeps. */
const RELAX_OMEGA = 1.9;

/**
 * The board's time constant in relax's heat sweeps: how many sweeps the relaxation's slowest-settling pattern of
 * temperatures takes to shrink e-fold. A board that conducts well along itself against what its films shed (copper,
 * thickness) spreads a change slowly in sweeps; this is how many it takes.
 *
 * Bounded from the board itself: the plain sweep's (Jacobi's) rate is at most the largest share of a cell's conductance
 * that goes to its neighbors rather than to its films, max over cells of Σg / (Σg + h·A), and for red-black sweeps over
 * relaxed by ω the rate follows from it by Young's relation, ((ωρ + √(ω²ρ² − 4(ω − 1))) / 2)², or ω − 1 once ω is past
 * the best factor for that ρ. Both rates only grow with ρ, so the bound holds for the board's slowest pattern.
 */
export function relaxTimeConstantSweeps(grid: ThermalGrid, board: ThermalBoard, hBoth: number | Float32Array): number {
  const { nx, ny } = grid;
  const area = (grid.dMm * 1e-3) ** 2;
  const g = board.sheetConductanceWPerK;
  const e = board.extraG && board.extraG.length === nx * ny ? board.extraG : null;
  const sheetOf = (k: number) => g + (e ? e[k] : 0);
  const between = (a: number, b: number) => (2 * a * b) / (a + b);
  let jacobiRate = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i, a = sheetOf(k);
      let gsum = 0;
      if (i > 0) gsum += between(a, sheetOf(k - 1));
      if (i < nx - 1) gsum += between(a, sheetOf(k + 1));
      if (j > 0) gsum += between(a, sheetOf(k - nx));
      if (j < ny - 1) gsum += between(a, sheetOf(k + nx));
      const filmWPerK = (typeof hBoth === 'number' ? hBoth : hBoth[k]) * area;
      jacobiRate = Math.max(jacobiRate, gsum / (gsum + filmWPerK));
    }
  }
  const w = RELAX_OMEGA, discriminant = w * w * jacobiRate * jacobiRate - 4 * (w - 1);
  const sweepRate = discriminant >= 0 ? ((w * jacobiRate + Math.sqrt(discriminant)) / 2) ** 2 : w - 1;
  return -1 / Math.log(sweepRate);
}

/**
 * Relax the board toward steady state. hPerCell gives each cell's total film
 * coefficient (both faces), W/(m²·K); a single number applies everywhere.
 * Returns the largest change in the last sweep, °C, so callers can stop when
 * it is small.
 */
export function relax(grid: ThermalGrid, board: ThermalBoard, sources: HeatSource[], hBoth: number | Float32Array, sweeps: number): number {
  const { nx, ny, t } = grid;
  const d = grid.dMm * 1e-3;
  const area = d * d;
  const g = board.sheetConductanceWPerK; // conductance between neighbors: k t · (d / d)
  const e = board.extraG && board.extraG.length === nx * ny ? board.extraG : null;
  const amb = board.ambientC && board.ambientC.length === nx * ny ? board.ambientC : null;
  const q = new Float32Array(nx * ny);
  for (const s of sources) {
    // Spread each source's watts over the cells its footprint covers (at least one).
    const i0 = clampInt(Math.floor(s.xMm / grid.dMm), 0, nx - 1), i1 = clampInt(Math.ceil((s.xMm + s.wMm) / grid.dMm) - 1, i0, nx - 1);
    const j0 = clampInt(Math.floor(s.yMm / grid.dMm), 0, ny - 1), j1 = clampInt(Math.ceil((s.yMm + s.hMm) / grid.dMm) - 1, j0, ny - 1);
    const per = s.watts / ((i1 - i0 + 1) * (j1 - j0 + 1));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) q[j * nx + i] += per;
  }
  const omega = RELAX_OMEGA;
  let maxChange = 0;
  for (let sweep = 0; sweep < sweeps; sweep++) {
    maxChange = 0;
    for (let color = 0; color < 2; color++) {
      for (let j = 0; j < ny; j++) {
        for (let i = (j + color) % 2; i < nx; i += 2) {
          const k = j * nx + i;
          const hk = (typeof hBoth === 'number' ? hBoth : hBoth[k]) * area;
          let sum = 0, gsum = 0;
          if (e) {
            // Harmonic mean of the two cells' sheet conductances, inlined (this loop runs every frame).
            const a = g + e[k];
            let b: number, gl: number;
            if (i > 0) { b = g + e[k - 1]; gl = (2 * a * b) / (a + b); sum += gl * t[k - 1]; gsum += gl; }
            if (i < nx - 1) { b = g + e[k + 1]; gl = (2 * a * b) / (a + b); sum += gl * t[k + 1]; gsum += gl; }
            if (j > 0) { b = g + e[k - nx]; gl = (2 * a * b) / (a + b); sum += gl * t[k - nx]; gsum += gl; }
            if (j < ny - 1) { b = g + e[k + nx]; gl = (2 * a * b) / (a + b); sum += gl * t[k + nx]; gsum += gl; }
          } else {
            if (i > 0) { sum += t[k - 1]; gsum += g; }
            if (i < nx - 1) { sum += t[k + 1]; gsum += g; }
            if (j > 0) { sum += t[k - nx]; gsum += g; }
            if (j < ny - 1) { sum += t[k + nx]; gsum += g; }
            sum *= g;
          }
          const target = (sum + hk * (amb ? amb[k] : board.airC) + q[k]) / (gsum + hk);
          const next = t[k] + omega * (target - t[k]);
          maxChange = Math.max(maxChange, Math.abs(next - t[k]));
          t[k] = next;
        }
      }
    }
  }
  return maxChange;
}

/** Relax until the largest change per sweep is under tolC, or maxSweeps run out. */
export function solveSteady(grid: ThermalGrid, board: ThermalBoard, sources: HeatSource[], hBoth: number | Float32Array, tolC = 1e-4, maxSweeps = 4000): number {
  let used = 0;
  while (used < maxSweeps) {
    const change = relax(grid, board, sources, hBoth, 20);
    used += 20;
    if (change < tolC) break;
  }
  return used;
}

export function hottest(grid: ThermalGrid): { c: number; xMm: number; yMm: number } {
  let best = 0;
  for (let k = 1; k < grid.t.length; k++) if (grid.t[k] > grid.t[best]) best = k;
  return { c: grid.t[best], xMm: ((best % grid.nx) + 0.5) * grid.dMm, yMm: (Math.floor(best / grid.nx) + 0.5) * grid.dMm };
}

const clampInt = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
