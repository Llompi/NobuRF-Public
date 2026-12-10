import { describe, expect, it } from 'vitest';
import { lowPassDecimate, matrixPencil, realEigenvalues, type DampedSinusoid } from '../src/verify/ringdown';

interface Component { fHz: number; decayPerSec: number; amplitude: number; phase: number }

/** sum of a e^{-alpha t} cos(2 pi f t + phase), plus Gaussian noise of standard deviation `noise`, at t = n dt. */
function synthesize(components: Component[], samples: number, dt: number, noise = 0, seed = 1): Float64Array {
  let state = seed;
  // xorshift32 and Box-Muller: a fixed, reproducible noise sequence.
  const uniform = () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return ((state >>> 0) + 0.5) / 2 ** 32;
  };
  const gaussian = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  return Float64Array.from({ length: samples }, (_, n) => {
    const t = n * dt;
    let y = 0;
    for (const c of components) y += c.amplitude * Math.exp(-c.decayPerSec * t) * Math.cos(2 * Math.PI * c.fHz * t + c.phase);
    return y + noise * gaussian();
  });
}

function nearest(modes: DampedSinusoid[], fHz: number): DampedSinusoid {
  return modes.reduce((best, m) => (Math.abs(m.frequencyHz - fHz) < Math.abs(best.frequencyHz - fHz) ? m : best));
}

describe('real eigenvalues', () => {
  it('finds a complex pair and real roots of a companion matrix', () => {
    // (x - 2)(x + 1)(x^2 - 2x + 5): roots 2, -1, 1 +- 2j.
    // x^4 - 3x^3 + 5x^2 - x - 10, whose companion matrix has -coefficients on its first row.
    const companion = [
      [3, -5, 1, 10],
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
    ];
    // Sort on rounded real parts: the pair 1 +- 2j differs in its real parts only by round-off.
    const roots = realEigenvalues(companion).sort((a, b) => Math.round(a[0] * 1e6) - Math.round(b[0] * 1e6) || a[1] - b[1]);
    const expected = [[-1, 0], [1, -2], [1, 2], [2, 0]];
    roots.forEach((r, n) => {
      expect(r[0]).toBeCloseTo(expected[n][0], 12);
      expect(r[1]).toBeCloseTo(expected[n][1], 12);
    });
  });
});

describe('matrix pencil', () => {
  const dt = 10e-12;

  it('recovers frequency, decay, Q and amplitude of noiseless damped sinusoids to round-off', () => {
    const truth: Component[] = [
      { fHz: 3.1e9, decayPerSec: 2e7, amplitude: 1, phase: 0.3 },
      { fHz: 7.45e9, decayPerSec: 5e7, amplitude: 0.4, phase: -1.1 },
      { fHz: 12.2e9, decayPerSec: 0, amplitude: 0.05, phase: 2 },
    ];
    const signal = synthesize(truth, 600, dt);
    const result = matrixPencil([signal], { sampleIntervalSec: dt, relativeSingularValueFloor: 1e-10 });
    expect(result.order).toBe(6);
    for (const c of truth) {
      const m = nearest(result.modes, c.fHz);
      expect(Math.abs(m.frequencyHz - c.fHz) / c.fHz).toBeLessThan(1e-10);
      expect(Math.abs(m.decayPerSec - c.decayPerSec)).toBeLessThan(1e-3 * Math.max(c.decayPerSec, 1e5));
      expect(m.amplitudes[0]).toBeCloseTo(c.amplitude, 8);
      if (c.decayPerSec > 0) expect(Math.abs(m.q / ((Math.PI * c.fHz) / c.decayPerSec) - 1)).toBeLessThan(1e-6);
    }
  });

  it('keeps frequencies and Q accurate in white noise', () => {
    const truth: Component[] = [
      { fHz: 2.5e9, decayPerSec: 1e7, amplitude: 1, phase: 0.5 },
      { fHz: 6.0e9, decayPerSec: 3e7, amplitude: 0.7, phase: 1.5 },
      { fHz: 9.3e9, decayPerSec: 6e7, amplitude: 0.5, phase: -0.4 },
    ];
    const noise = 1e-3;
    const signal = synthesize(truth, 1500, dt, noise, 7);
    // Six poles: the three pairs. Fixing the order is the usual practice when the count is known.
    const result = matrixPencil([signal], { sampleIntervalSec: dt, order: 6 });
    for (const c of truth) {
      const m = nearest(result.modes, c.fHz);
      // Cramer-Rao scale: sigma_f ~ noise / (a T^{3/2}) sqrt(dt)/(2 pi) is ~1e3 Hz here; 1e-5 relative is a wide margin.
      expect(Math.abs(m.frequencyHz - c.fHz) / c.fHz).toBeLessThan(1e-5);
      const qTrue = (Math.PI * c.fHz) / c.decayPerSec;
      expect(Math.abs(m.q - qTrue) / qTrue).toBeLessThan(0.02);
      expect(Math.abs(m.amplitudes[0] - c.amplitude) / c.amplitude).toBeLessThan(0.01);
    }
  });

  it('separates two frequencies closer than the Fourier resolution 1 / T', () => {
    const samples = 800;
    const record = samples * dt;
    const f1 = 5e9;
    // 0.4 / T apart: one blended peak in a DFT of the whole record.
    const f2 = f1 + 0.4 / record;
    const truth: Component[] = [
      { fHz: f1, decayPerSec: 5e6, amplitude: 1, phase: 0 },
      { fHz: f2, decayPerSec: 8e6, amplitude: 0.6, phase: 1.2 },
    ];
    const signal = synthesize(truth, samples, dt, 1e-5, 3);
    const result = matrixPencil([signal], { sampleIntervalSec: dt, order: 4 });
    expect(result.modes.length).toBe(2);
    const [low, high] = result.modes;
    expect(Math.abs(low.frequencyHz - f1)).toBeLessThan(0.01 / record);
    expect(Math.abs(high.frequencyHz - f2)).toBeLessThan(0.01 / record);
    expect(low.amplitudes[0]).toBeCloseTo(1, 2);
    expect(high.amplitudes[0]).toBeCloseTo(0.6, 2);
  });

  it('pools several records of one system, so a mode with a node at one probe still comes out', () => {
    const shared = [{ fHz: 4e9, decayPerSec: 1e7, phase: 0.2 }, { fHz: 8.8e9, decayPerSec: 2e7, phase: -0.7 }];
    // Probe 0 sits on a node of the second mode, probe 1 on a node of the first.
    const probe0 = synthesize([{ ...shared[0], amplitude: 1 }, { ...shared[1], amplitude: 0 }], 500, dt, 1e-6, 11);
    const probe1 = synthesize([{ ...shared[0], amplitude: 0 }, { ...shared[1], amplitude: 0.3 }], 500, dt, 1e-6, 12);
    const result = matrixPencil([probe0, probe1], { sampleIntervalSec: dt, relativeSingularValueFloor: 1e-4 });
    expect(result.order).toBe(4);
    const second = nearest(result.modes, shared[1].fHz);
    expect(Math.abs(second.frequencyHz - shared[1].fHz) / shared[1].fHz).toBeLessThan(1e-7);
    expect(second.amplitudes[0]).toBeLessThan(1e-4);
    expect(second.amplitudes[1]).toBeCloseTo(0.3, 4);
  });
});

describe('low-pass decimation', () => {
  it('keeps the in-band frequencies and decays while removing content that would alias', () => {
    const fine = 1e-12;
    const inBand: Component[] = [
      { fHz: 6e9, decayPerSec: 2e7, amplitude: 1, phase: 0.1 },
      { fHz: 9.5e9, decayPerSec: 1e7, amplitude: 0.5, phase: 0.9 },
    ];
    // 70 GHz would alias to 10 GHz after decimating to a 40 GHz sample rate.
    const outOfBand: Component = { fHz: 70e9, decayPerSec: 0, amplitude: 2, phase: 0 };
    const signal = synthesize([...inBand, outOfBand], 40_000, fine);
    const factor = 25;
    const decimated = lowPassDecimate(signal, fine, { factor, passHz: 12e9, stopHz: 18e9 });
    const result = matrixPencil([decimated], { sampleIntervalSec: factor * fine, order: 4 });
    for (const c of inBand) {
      const m = nearest(result.modes, c.fHz);
      expect(Math.abs(m.frequencyHz - c.fHz) / c.fHz).toBeLessThan(1e-9);
      expect(Math.abs(m.decayPerSec - c.decayPerSec) / c.decayPerSec).toBeLessThan(1e-5);
    }
  });
});
