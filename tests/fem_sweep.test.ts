import { describe, expect, it } from 'vitest';
import { adaptiveSweep, evaluate, interpolant, type Complex } from '../src/fem/sweep';

/** S11 of a series RLC across a 50 ohm line: a rational function of degree 2, with a sharp resonance. */
function rlc(fHz: number): Complex[] {
  const w = 2 * Math.PI * fHz;
  const [r, l, c] = [5, 10e-9, 0.5e-12];
  const z: Complex = [r, w * l - 1 / (w * c)];
  // S11 = Z / (Z + 2 Z0) for a series element between two Z0 ports; S21 = 2 Z0 / (Z + 2 Z0)
  const den: Complex = [z[0] + 100, z[1]];
  const d2 = den[0] ** 2 + den[1] ** 2;
  return [
    [(z[0] * den[0] + z[1] * den[1]) / d2, (z[1] * den[0] - z[0] * den[1]) / d2],
    [(100 * den[0]) / d2, (-100 * den[1]) / d2],
  ];
}

describe('interpolating sweep', () => {
  it('matches its samples and recovers a rational response from few solves', async () => {
    const result = await adaptiveSweep(rlc, { fMinHz: 1e9, fMaxHz: 4e9, gridPoints: 301, tolerance: 1e-6 });
    const fit = interpolant(result.samples);
    for (const s of result.samples) {
      const v = evaluate(fit, s.fHz);
      expect(Math.hypot(v[0][0] - s.values[0][0], v[0][1] - s.values[0][1])).toBeLessThan(1e-9);
    }
    let worst = 0;
    result.grid.forEach((f, g) => {
      const exact = rlc(f);
      for (let j = 0; j < 2; j++) worst = Math.max(worst, Math.hypot(result.gridValues[g][j][0] - exact[j][0], result.gridValues[g][j][1] - exact[j][1]));
    });
    expect(worst).toBeLessThan(1e-6);
    expect(result.samples.length).toBeLessThan(12);
    expect(result.converged).toBe(true);
  });

  it('settles on samples carrying solver noise (no spurious poles from overfitting)', async () => {
    let seed = 1;
    const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 1e-8; };
    const result = await adaptiveSweep((f) => {
      const x = f / 1e9;
      // a resonance at 5.3 GHz (Q about 20) and a weak one at 7.2 GHz
      const term = (p: number, g: number, a: number) => { const d = (x - p) ** 2 + g * g; return [(a * (x - p)) / d, (-a * g) / d]; };
      const [t1, t2] = [term(5.3, 0.13, 0.1), term(7.2, 0.02, 0.005)];
      return [[0.9 - 0.02 * x + t1[0] + t2[0] + noise(), t1[1] + t2[1] + noise()]];
    }, { fMinHz: 4.5e9, fMaxHz: 7.5e9, gridPoints: 121 });
    expect(result.converged).toBe(true);
    expect(result.samples.length).toBeLessThan(25);
  });
});
