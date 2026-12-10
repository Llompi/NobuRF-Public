import { describe, expect, it } from 'vitest';
import { boxSetup, startFlow, stepFlow } from '../src/live/physics/airflow';

describe('airflow (D2Q9 lattice Boltzmann)', () => {
  it('flow in a straight channel settles to the Poiseuille parabola, peak 1.5 × mean', () => {
    const nx = 240, ny = 34;
    const setup = boxSetup(nx, ny, 1, [1, ny - 1], [1, ny - 1], 0.05, 0.8);
    const s = startFlow(setup);
    stepFlow(s, 12000);
    const i = Math.round(nx * 0.75);
    const H = ny - 2; // walls sit halfway between the solid rows and the first fluid rows
    let worst = 0, mean = 0;
    for (let j = 1; j < ny - 1; j++) mean += s.ux[j * nx + i] / H;
    for (let j = 1; j < ny - 1; j++) {
      const y = j - 0.5; // distance from the lower wall
      const parabola = 6 * mean * (y / H) * (1 - y / H);
      worst = Math.max(worst, Math.abs(s.ux[j * nx + i] - parabola) / (1.5 * mean));
    }
    expect(worst).toBeLessThan(0.03);
    expect(mean).toBeCloseTo(0.05, 2); // mass in = mass through
  }, 60000);
  it('air goes around a solid part, not through it', async () => {
    const { addSolid } = await import('../src/live/physics/airflow');
    const setup = boxSetup(120, 60, 1, [10, 50], [10, 50], 0.05);
    addSolid(setup, 50, 20, 70, 40);
    const s = startFlow(setup);
    stepFlow(s, 2000);
    expect(s.ux[30 * 120 + 60]).toBe(0);
    expect(s.ux[10 * 120 + 60]).toBeGreaterThan(0.02);
  }, 30000);
});
