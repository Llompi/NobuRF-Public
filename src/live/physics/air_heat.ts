/**
 * The air in the case carries heat: the layer of air over the board (the
 * plane the 2D flow models, layerMm deep) picks up heat from the board's top
 * face and carries it with the flow, so a part downstream of a hot one sits in
 * warmer air, and air trapped in a still pocket behind a tall part warms up.
 * Per cell, steady state of
 *
 *   ρ c_p H (u·∇T) = k_air H ∇²T + h_top (T_board − T)
 *
 * by finite volumes on the flow grid, first-order conservative upwind for the flow term,
 * solved by Gauss-Seidel sweeps that follow the flow (one sweep along the
 * flow carries the inlet air all the way to the outlet), warm-started so a
 * move costs a few sweeps. Air enters through the inlet at the room
 * temperature and leaves through the outlet with what it picked up; the case
 * walls and the parts standing in the air are insulated. A part standing in
 * the air layer hands the heat from the board under it to the open cells
 * around its outline, so no heat is lost from the books. The first-order
 * upwind scheme's energy balance and its warm wake are checked in
 * tests/live_air_heat.test.ts.
 */

/** Air near room temperature: density kg/m³, specific heat J/(kg·K), conductivity W/(m·K). */
export const AIR_RHO = 1.18;
export const AIR_CP = 1006;
export const AIR_K = 0.026;

export interface AirHeatGrid {
  nx: number;
  ny: number;
  /** Cell size, m. */
  dM: number;
  /** Depth of the air layer over the board, m. */
  layerM: number;
  /** Solid cells (case walls, parts in the air layer), row-major. */
  solid: Uint8Array;
  /** Open inlet cells on the left wall: the rows [j0, j1). */
  inlet: [number, number];
  /** Open outlet cells on the right wall: the rows [j0, j1). */
  outlet: [number, number];
  /** Case wall cells kept separate from parts in outlineOwners, so a part touching a wall never shares its rim. */
  wall?: Uint8Array;
  /** When true, every outer edge of the grid acts as an open room boundary (outflow zero-gradient, inflow roomC). */
  openEdges?: boolean;
  /** Optional mask of cells forced to roomC (incoming fan or open-air inlet edge). */
  inletCells?: Uint8Array;
}

export interface AirHeatState {
  grid: AirHeatGrid;
  /** Air temperature per cell, °C. */
  t: Float32Array;
  /** Where each cell's heat from the board goes: itself if open, the open cells around its part's outline if solid. */
  owners: { start: Int32Array; cells: Int32Array };
}

export function startAirHeat(grid: AirHeatGrid, roomC: number, warm?: AirHeatState | null): AirHeatState {
  const n = grid.nx * grid.ny;
  const t = new Float32Array(n).fill(roomC);
  if (warm && warm.t.length === n) for (let k = 0; k < n; k++) if (!grid.solid[k]) t[k] = warm.t[k];
  return { grid, t, owners: outlineOwners(grid) };
}

/**
 * Each solid cell's share list: a part standing in the air hands its heat to the open cells around its outline,
 * evenly (its sides face that air). owners[ownerStart[k] .. ownerStart[k + 1]) are the cells for solid cell k;
 * an open cell owns itself.
 */
function outlineOwners(g: AirHeatGrid): { start: Int32Array; cells: Int32Array } {
  const { nx, ny, solid } = g;
  const n = nx * ny;
  const part = new Int32Array(n).fill(-1);
  const rims: number[][] = [];
  // The case walls (the grid's outer ring, plus any explicit wall mask) belong to no part: a part touching a wall
  // must not hand its heat to the air all round the case.
  const isWall = (k: number) => {
    if (g.wall && g.wall[k]) return true;
    const i = k % nx, j = (k - i) / nx;
    return i === 0 || j === 0 || i === nx - 1 || j === ny - 1;
  };
  for (let k0 = 0; k0 < n; k0++) {
    if (!solid[k0] || part[k0] >= 0 || isWall(k0)) continue;
    const id = rims.length, rim = new Set<number>(), stack = [k0];
    part[k0] = id;
    while (stack.length) {
      const k = stack.pop()!, i = k % nx, j = (k - i) / nx;
      for (const m of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, j > 0 ? k - nx : -1, j < ny - 1 ? k + nx : -1]) {
        if (m < 0) continue;
        if (!solid[m]) rim.add(m);
        else if (part[m] < 0 && !isWall(m)) { part[m] = id; stack.push(m); }
      }
    }
    rims.push([...rim]);
  }
  const start = new Int32Array(n + 1), cells: number[] = [];
  for (let k = 0; k < n; k++) {
    start[k] = cells.length;
    if (!solid[k]) cells.push(k);
    else if (part[k] >= 0) cells.push(...rims[part[k]]);
  }
  start[n] = cells.length;
  return { start, cells: Int32Array.from(cells) };
}

/**
 * Sweep the air temperature toward steady state.
 * ux, uy: air velocity per cell, m/s. boardG: per air cell, the conductance from the board's top face into it, W/K
 * (film coefficient times the board area under it); boardGT: the same times the board's temperature there, W.
 * Passing conductances rather than a temperature and an area keeps the books exact whatever the board's grid.
 * Returns the largest change in the last sweep, °C.
 */
export function sweepAirHeat(s: AirHeatState, ux: Float32Array, uy: Float32Array, boardG: Float32Array, boardGT: Float32Array, roomC: number, sweeps: number): number {
  const { nx, ny, dM, layerM, solid, inlet, outlet, openEdges, inletCells } = s.grid;
  const t = s.t, { start, cells } = s.owners;
  const F = AIR_RHO * AIR_CP * layerM * dM; // W/K per m/s through one cell face
  const D = AIR_K * layerM; // W/K between neighbors (face area layer·d over distance d)
  // Heat from the board under each solid cell goes to the air around its part's outline, shared evenly.
  const hA = new Float32Array(nx * ny), hAT = new Float32Array(nx * ny);
  for (let k = 0; k < nx * ny; k++) {
    if (!(boardG[k] > 0)) continue;
    const m = start[k + 1] - start[k];
    for (let c = start[k]; c < start[k + 1]; c++) { const o = cells[c]; hA[o] += boardG[k] / m; hAT[o] += boardGT[k] / m; }
  }
  let hottestC = roomC;
  for (let k = 0; k < nx * ny; k++) if (boardG[k] > 0) hottestC = Math.max(hottestC, boardGT[k] / boardG[k]);
  // Face velocity between two open cells is their mean; a face onto a solid cell carries nothing.
  const face = (a: number, b: number, v: Float32Array) => (solid[b] ? 0 : 0.5 * (v[a] + v[b]));
  let maxChange = 0;
  /** One sweep's update of an open cell with open or solid cells on all four sides, the same in every grid. */
  const relaxCell = (k: number) => {
    const fe = F * face(k, k + 1, ux), fw = F * face(k, k - 1, ux);
    const fn = F * face(k, k + nx, uy), fs = F * face(k, k - nx, uy);
    const aE = (solid[k + 1] ? 0 : D) + Math.max(-fe, 0), aW = (solid[k - 1] ? 0 : D) + Math.max(fw, 0);
    const aN = (solid[k + nx] ? 0 : D) + Math.max(-fn, 0), aS = (solid[k - nx] ? 0 : D) + Math.max(fs, 0);
    // Conservative upwind: what leaves a cell is its own warmth times every outflow, what enters is each upwind
    // neighbor's. Written in the warmth above the room, so where the lattice flow's small divergence has more
    // leaving than entering, the difference is drawn in at room temperature (not at 0 °C).
    const out = Math.max(fe, 0) + Math.max(-fw, 0) + Math.max(fn, 0) + Math.max(-fs, 0);
    const aP = aE + aW + aN + aS - Math.max(-fe, 0) - Math.max(fw, 0) - Math.max(-fn, 0) - Math.max(fs, 0) + out + hA[k];
    if (aP <= 0) return;
    let next = roomC + (aE * (t[k + 1] - roomC) + aW * (t[k - 1] - roomC) + aN * (t[k + nx] - roomC) + aS * (t[k - nx] - roomC) + hAT[k] - hA[k] * roomC) / aP;
    // Where more air enters a cell than leaves it (while the flow settles after a change, a cell can be nearly a
    // dead end), the scheme alone would pile warmth up without bound. Heated only by the board, air can be no colder
    // than the room and no hotter than the hottest board under it: hold it there. Settled flow never reaches the
    // bounds (the energy-balance tests close to 0.5%), so this acts only on the transient.
    next = Math.min(hottestC, Math.max(roomC, next));
    maxChange = Math.max(maxChange, Math.abs(next - t[k]));
    t[k] = next;
  };
  /**
   * A cell on an open outer edge of the grid, inward the step to the cell inside it, v the velocity across the edge
   * and outward its sign out of the grid. Room air stands there where the air comes in (a forced inlet cell, or flow
   * into the grid) or where a solid cell is behind it; air leaving carries the warmth of the cell inside it.
   */
  const openEdgeCell = (k: number, inward: number, v: Float32Array, outward: number) => {
    if (solid[k]) return;
    if (inletCells && inletCells[k]) t[k] = roomC;
    else if (solid[k + inward]) t[k] = roomC;
    else t[k] = outward * 0.5 * (v[k] + v[k + inward]) >= 0 ? t[k + inward] : roomC;
  };
  for (let sweep = 0; sweep < sweeps; sweep++) {
    maxChange = 0;
    const up = sweep % 2 === 0;
    if (openEdges) {
      // The four outer edges first, so the interior loop has no edge checks; rows and columns both alternate, since
      // air may cross an open grid any way.
      for (let i = 1; i < nx - 1; i++) {
        openEdgeCell(i, nx, uy, -1);
        openEdgeCell((ny - 1) * nx + i, -nx, uy, 1);
      }
      for (let j = 1; j < ny - 1; j++) {
        openEdgeCell(j * nx, 1, ux, -1);
        openEdgeCell(j * nx + nx - 1, -1, ux, 1);
      }
      for (const [kc, hx, hy] of [[0, 1, nx], [nx - 1, -1, nx], [(ny - 1) * nx, 1, -nx], [ny * nx - 1, -1, -nx]]) {
        if (solid[kc]) continue;
        if (inletCells && inletCells[kc]) { t[kc] = roomC; continue; }
        let sum = 0, cnt = 0;
        if (!solid[kc + hx]) { sum += t[kc + hx]; cnt++; }
        if (!solid[kc + hy]) { sum += t[kc + hy]; cnt++; }
        t[kc] = cnt ? sum / cnt : roomC;
      }
      const right = (sweep & 2) === 0;
      for (let jj = 1; jj < ny - 1; jj++) {
        const j = up ? jj : ny - 1 - jj;
        for (let ii = 1; ii < nx - 1; ii++) {
          const k = j * nx + (right ? ii : nx - 1 - ii);
          if (solid[k]) continue;
          if (inletCells && inletCells[k]) { t[k] = roomC; continue; }
          relaxCell(k);
        }
      }
      continue;
    }
    // Alternate the row order; columns always run with the flow.
    for (let jj = 0; jj < ny; jj++) {
      const j = up ? jj : ny - 1 - jj;
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if (solid[k]) continue;
        if (i === 0) { if (j >= inlet[0] && j < inlet[1]) t[k] = roomC; continue; }
        if (i === nx - 1) { if (j >= outlet[0] && j < outlet[1]) t[k] = t[k - 1]; continue; }
        relaxCell(k);
      }
    }
  }
  // Solid cells read the mean of the air around their part (for drawing and for the board's faces under them).
  for (let k = 0; k < nx * ny; k++) {
    if (!solid[k] || start[k + 1] === start[k]) continue;
    let sum = 0;
    for (let c = start[k]; c < start[k + 1]; c++) sum += t[cells[c]];
    t[k] = sum / (start[k + 1] - start[k]);
  }
  return maxChange;
}

/** Heat the air carries out through the outlet, W, at the current temperatures. */
export function outletHeatW(s: AirHeatState, ux: Float32Array, roomC: number): number {
  const { nx, dM, layerM, outlet } = s.grid;
  let w = 0;
  for (let j = outlet[0]; j < outlet[1]; j++) {
    const k = j * nx + nx - 2;
    // Through the face between the last open column and the vent, as the sweep's upwind flux carries it.
    w += AIR_RHO * AIR_CP * layerM * dM * Math.max(0, 0.5 * (ux[k] + ux[k + 1])) * (s.t[k] - roomC);
  }
  return w;
}

/**
 * Total heat carried and conducted out across all open boundaries (outer edges and any forced inletCells), W,
 * using the exact discrete upwind and diffusive fluxes of sweepAirHeat so the energy balance closes.
 */
export function boundaryHeatOutW(s: AirHeatState, ux: Float32Array, uy: Float32Array, roomC: number): number {
  if (!s.grid.openEdges) return outletHeatW(s, ux, roomC);
  const { nx, ny, dM, layerM, solid, inletCells } = s.grid;
  const t = s.t;
  const F = AIR_RHO * AIR_CP * layerM * dM;
  const D = AIR_K * layerM;
  const isBoundary = (i: number, j: number, k: number) =>
    i === 0 || i === nx - 1 || j === 0 || j === ny - 1 || (inletCells ? inletCells[k] !== 0 : false);
  let w = 0;
  for (let j = 1; j < ny - 1; j++) {
    for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i;
      if (solid[k] || (inletCells && inletCells[k])) continue;
      // Check each of the four cardinal neighbors for a boundary face.
      const dirs: Array<[number, number, number, Float32Array, number]> = [
        [i + 1, j, k + 1, ux, 1],
        [i - 1, j, k - 1, ux, -1],
        [i, j + 1, k + nx, uy, 1],
        [i, j - 1, k - nx, uy, -1],
      ];
      for (const [ni, nj, nb, vel, sign] of dirs) {
        if (solid[nb] || !isBoundary(ni, nj, nb)) continue;
        const fOut = F * sign * 0.5 * (vel[k] + vel[nb]);
        w += D * (t[k] - t[nb]) + Math.max(fOut, 0) * (t[k] - roomC) - Math.max(-fOut, 0) * (t[nb] - roomC);
      }
    }
  }
  return w;
}
