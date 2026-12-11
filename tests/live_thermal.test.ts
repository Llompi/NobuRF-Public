import { describe, expect, it } from 'vitest';
import { airFilmCoefficient, emptyGrid, sheetConductance, solveSteady, type ThermalBoard } from '../src/live/physics/thermal';

/** Modified Bessel K0 by its integral K0(x) = ∫₀^∞ exp(−x cosh s) ds. */
function besselK0(x: number): number {
  let sum = 0; const ds = 1e-3;
  for (let s = ds / 2; s < 20; s += ds) { const v = Math.exp(-x * Math.cosh(s)); sum += v * ds; if (v < 1e-14) break; }
  return sum;
}

describe('board heat spreading', () => {
  it('a small source in a wide board falls off as the fin solution P/(2π k t) K0(r/λ), λ = √(k t / h)', () => {
    const kt = sheetConductance(1.6, 2);
    const h = 12; // both faces
    const board: ThermalBoard = { lengthMm: 400, widthMm: 400, sheetConductanceWPerK: kt, airC: 25 };
    const grid = emptyGrid(board, 2);
    const watts = 1;
    solveSteady(grid, board, [{ xMm: 199, yMm: 199, wMm: 2, hMm: 2, watts }], h, 1e-6, 20000);
    const lambdaMm = Math.sqrt(kt / h) * 1e3;
    for (const rMm of [20, 40, 60]) {
      const i = Math.round((200 + rMm) / grid.dMm - 0.5), j = Math.round(200 / grid.dMm - 0.5);
      const rCell = ((i + 0.5) * grid.dMm - 200);
      const analytic = (watts / (2 * Math.PI * kt)) * besselK0(rCell / lambdaMm);
      expect(Math.abs((grid.t[j * grid.nx + i] - 25) / analytic - 1)).toBeLessThan(0.03);
    }
  }, 30000);
  it('with no loss to the air the board heats without bound, so the film coefficient never drops below still air', () => {
    expect(airFilmCoefficient(0, 50)).toBe(6);
    expect(airFilmCoefficient(2, 50)).toBeCloseTo(3.9 * Math.sqrt(2 / 0.05), 6);
  });
  it('energy balance: heat lost to the air equals the watts put in', () => {
    const board: ThermalBoard = { lengthMm: 80, widthMm: 60, sheetConductanceWPerK: sheetConductance(1.6, 2), airC: 25 };
    const grid = emptyGrid(board, 1);
    solveSteady(grid, board, [{ xMm: 30, yMm: 20, wMm: 8, hMm: 8, watts: 1.5 }], 15, 1e-7, 40000);
    let lost = 0;
    for (const t of grid.t) lost += 15 * (t - 25) * (grid.dMm * 1e-3) ** 2;
    expect(lost).toBeCloseTo(1.5, 2);
  }, 30000);
});
