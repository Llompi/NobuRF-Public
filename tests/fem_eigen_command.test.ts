import { describe, expect, it } from 'vitest';
import { meshCheckRows, parseEigenArgs } from '../src/node/eigen_command';
import type { ProjectMode } from '../src/fem/from_project';

const mode = (fGHz: number): ProjectMode => ({ fGHz, q: Infinity, qDielectric: Infinity, qConductor: Infinity, qRadiation: Infinity, pmlFraction: 0, residual: 0 });

/** One mode converging as f0 (1 + c h^p), h = 1 / refine, solved at the refine factors given. */
const sequence = (f0: number, c: number, p: number, factors: number[]) => factors.map((r) => [mode(f0 * (1 + c * r ** -p))]);

describe('noburf eigen --mesh-check error band (audit F3)', () => {
  // Staircased copper and sheet edges give observed orders of 1 to 1.6, not the elements' formal 2.
  for (const p of [1, 1.3, 1.6, 2]) for (const c of [-0.03, 0.02]) {
    it(`covers the true error of the finest level at order ${p} (two levels and three, error ${c > 0 ? 'high' : 'low'})`, () => {
      const f0 = 5;
      for (const factors of [[1, 1.5], [1, 1.5, 2]]) {
        const [row] = meshCheckRows(sequence(f0, c, p, factors), factors);
        const finest = row.f_ghz[row.f_ghz.length - 1];
        const trueErrorPercent = (100 * Math.abs(finest - f0)) / f0;
        expect(row.uncertainty_of_finest_percent).toBeGreaterThanOrEqual(trueErrorPercent * 0.999);
        // Not a useless band either. Two levels assume order 1 with safety factor 3, so up to about
        // 3 (r^2 - 1) / (r - 1) = 7.5 times the true error at order 2; three levels measure the order.
        expect(row.uncertainty_of_finest_percent).toBeLessThan((factors.length === 2 ? 8 : 1.5) * trueErrorPercent);
        if (factors.length === 3) expect(row.observed_order!).toBeCloseTo(p, 2);
      }
    });
  }

  it('reads --mesh-check with and without a level count', () => {
    expect(parseEigenArgs(['p.json', '--mesh-check']).options.meshCheck).toBe(2);
    expect(parseEigenArgs(['p.json', '--mesh-check', '3', '--modes', '2']).options).toMatchObject({ meshCheck: 3, count: 2 });
    expect(parseEigenArgs(['p.json']).options.meshCheck).toBe(0);
  });

  it('refuses a refined level with no modes', () => {
    expect(() => meshCheckRows([[mode(5)], []], [1, 1.5])).toThrow(/no modes/);
  });
});
