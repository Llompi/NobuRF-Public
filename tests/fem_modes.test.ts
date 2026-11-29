import { describe, expect, it } from 'vitest';
import { solveLineSection } from '../src/fem/line_section';
import { BelowLowestFrequencyError } from '../src/fem/port_modes';

const C_MM_PER_NS = 299.792458;
const coarse = { fineMm: 0.02, maxMm: 0.4 };

describe('2D FEM modes', () => {
  it('WR-90 TE10 propagation constant matches the exact value', () => {
    const r = solveLineSection({ widthMm: 22.86, heightMm: 10.16, dielectrics: [], conductors: [] }, { frequenciesGHz: [10], count: 1, mesh: { maxMm: 0.8 } });
    const k0 = (2 * Math.PI * 10) / C_MM_PER_NS;
    const exact = Math.sqrt(k0 * k0 - (Math.PI / 22.86) ** 2);
    expect(Math.abs(r.modes[0].betaPerMm[0] / exact - 1)).toBeLessThan(2e-4);
  });

  it('a homogeneous stripline is TEM: eps_eff = eps_r, and the three impedances agree', () => {
    const r = solveLineSection({
      widthMm: 16, heightMm: 2, dielectrics: [{ x0: 0, y0: 0, x1: 16, y1: 2, epsR: 2.2, tanDelta: 0.001 }],
      conductors: [{ name: 's', x0: 7.5, x1: 8.5, y0: 1, y1: 1 }],
    }, { frequenciesGHz: [1], mesh: coarse });
    const m = r.modes[0];
    expect(m.epsEff).toBeCloseTo(2.2, 5);
    // Dielectric loss of a TEM line: k0 sqrt(eps_r) tan_delta / 2.
    const alpha = ((2 * Math.PI) / C_MM_PER_NS) * Math.sqrt(2.2) * 0.001 / 2 * (20 / Math.LN10);
    expect(m.attenuationDbPerMm / alpha).toBeCloseTo(1, 4);
    expect(m.zPvOhm![0] / m.zPiOhm![0]).toBeCloseTo(1, 4);
    expect(m.zViOhm![0] / m.zPiOhm![0]).toBeCloseTo(1, 4);
    // Cohn's exact value is 67.71 ohm; this coarse mesh reads a few tenths of a percent low.
    expect(Math.abs(m.zPiOhm![0] / 67.7115 - 1)).toBeLessThan(0.02);
  });

  it('splits the two degenerate TEM modes of a coupled stripline into even and odd (Cohn Z0e 83.11, Z0o 52.75 ohm)', () => {
    const [b, w, gap, width] = [3.16, 1.5, 0.5, 31.6];
    const c = width / 2;
    const { modes } = solveLineSection({
      widthMm: width, heightMm: b,
      dielectrics: [{ x0: 0, y0: 0, x1: width, y1: b, epsR: 2.2 }],
      conductors: [
        { name: 'p', x0: c - gap / 2 - w, x1: c - gap / 2, y0: b / 2, y1: b / 2 },
        { name: 'n', x0: c + gap / 2, x1: c + gap / 2 + w, y0: b / 2, y1: b / 2 },
      ],
    }, { frequenciesGHz: [1], count: 2 });
    const even = modes.find((m) => m.parity === 'even')!;
    const odd = modes.find((m) => m.parity === 'odd')!;
    for (const m of [even, odd]) {
      const [v1, v2] = m.conductors.map((x) => x.volts[0]);
      expect(Math.abs(Math.abs(v1) - Math.abs(v2)) / Math.abs(v1)).toBeLessThan(1e-6);
    }
    expect(Math.abs(even.zPiOhm![0] / 83.1105 - 1)).toBeLessThan(0.003);
    expect(Math.abs(odd.zPiOhm![0] / 52.7536 - 1)).toBeLessThan(0.005);
  });

  it('a zero-thickness strip may overlap a thick conductor', () => {
    expect(() => solveLineSection({
      widthMm: 20, heightMm: 5, dielectrics: [],
      conductors: [{ name: 'a', x0: 9.5, x1: 10.5, y0: 0.5, y1: 0.5 }, { name: 'b', x0: 10.3, x1: 11, y0: 0.4, y1: 0.7, ground: true }],
    }, { frequenciesGHz: [5], count: 1, mesh: coarse })).not.toThrow();
  });
});

describe('2D FEM modes below cutoff', () => {
  it('finds evanescent modes below cutoff, with the decay constant of the exact mode', () => {
    // At 10 GHz only TE10 propagates in WR-90; TE20 is evanescent.
    const r = solveLineSection({ widthMm: 22.86, heightMm: 10.16, dielectrics: [], conductors: [] }, { frequenciesGHz: [10], count: 2, mesh: { maxMm: 0.8 } });
    const k0 = (2 * Math.PI * 10) / C_MM_PER_NS;
    expect(r.modes.length).toBe(2);
    expect(r.modes[1].betaPerMm[0]).toBeCloseTo(0, 8);
    expect(-r.modes[1].betaPerMm[1] / Math.sqrt((2 * Math.PI / 22.86) ** 2 - k0 * k0)).toBeCloseTo(1, 2);
  });
});

describe('2D FEM section geometry', () => {
  it('a dielectric outside the box does not widen the mesh', async () => {
    const { meshSection } = await import('../src/fem/line_section');
    const g = meshSection({ widthMm: 20, heightMm: 10, dielectrics: [{ x0: 30, x1: 40, y0: 0, y1: 1, epsR: 4 }], conductors: [] }, 10);
    expect(Math.max(...g.xLines)).toBe(20);
  });
});

describe('2D FEM modes at low frequency', () => {
  it('refuses a frequency below the mesh floor and names the lowest one it can solve', () => {
    const section = {
      widthMm: 17, heightMm: 2, dielectrics: [{ x0: 0, y0: 0, x1: 17, y1: 2, epsR: 2.2 }],
      conductors: [{ name: 's', x0: 8, x1: 9, y0: 1, y1: 1 }],
    };
    const mesh = { fineMm: 0.004 };
    let lowest = 0;
    try {
      solveLineSection(section, { frequenciesGHz: [0.001], mesh });
    } catch (e) {
      expect(e).toBeInstanceOf(BelowLowestFrequencyError);
      lowest = (e as BelowLowestFrequencyError).lowestFrequencyHz;
    }
    expect(lowest).toBeGreaterThan(1e6);
    // At the lowest frequency it names, the line still solves to its static values.
    const m = solveLineSection(section, { frequenciesGHz: [(lowest * 1.01) / 1e9], mesh }).modes[0];
    expect(m.epsEff).toBeCloseTo(2.2, 4);
  });
});

