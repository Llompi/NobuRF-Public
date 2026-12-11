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
  const forced = speedMps > 0 ? 3.9 * Math.sqrt(speedMps / (lengthAlongFlowMm * 1e-3)) : 0;
  return Math.max(6, forced);
}

export function emptyGrid(board: ThermalBoard, dMm: number): ThermalGrid {
  const nx = Math.max(3, Math.round(board.lengthMm / dMm));
  const ny = Math.max(3, Math.round(board.widthMm / dMm));
  return { nx, ny, dMm: board.lengthMm / nx, t: new Float32Array(nx * ny).fill(board.airC) };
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
  const omega = 1.9;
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
