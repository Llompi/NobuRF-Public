import { describe, expect, it } from 'vitest';
import { coverage, fixesFor, matchedBand, sensitivities, toleranceCorners, MATCH_DB } from '../src/live/analysis';
import { patchModel, sweep } from '../src/live/patch_estimate';
import { DEFAULT_GEOMETRY, seedGeometry } from '../src/live/store';

const wifi = seedGeometry({ epsR: 4.4, hMm: 1.6, tanDelta: 0.02, targetGHz: 2.44 }, DEFAULT_GEOMETRY);

describe('matched band', () => {
  it('edges sit on the -10 dB line and the band holds the deepest dip', () => {
    const m = patchModel(wifi);
    const b = matchedBand(m);
    expect(b.loGHz).not.toBeNull();
    const at = (f: number) => sweep(m, f, f, 1).s11Db[0];
    expect(at(b.loGHz!)).toBeCloseTo(MATCH_DB, 1);
    expect(at(b.hiGHz!)).toBeCloseTo(MATCH_DB, 1);
    expect(b.deepestGHz).toBeGreaterThan(b.loGHz!);
    expect(b.deepestGHz).toBeLessThan(b.hiGHz!);
  });
  it('a band wider than the match fails, a band inside it passes', () => {
    const m = patchModel(wifi);
    const b = matchedBand(m);
    expect(coverage(m, b.loGHz! - 0.05, b.hiGHz! + 0.05).pass).toBe(false);
    expect(coverage(m, b.loGHz! + 0.001, b.hiGHz! - 0.001).pass).toBe(true);
  });
});

describe('sensitivities', () => {
  it('a longer patch or a higher permittivity tunes lower; the probe inset barely moves the tuning', () => {
    const s = Object.fromEntries(sensitivities(wifi).map((x) => [x.dimension, x]));
    expect(s.lMm.dfMHz).toBeLessThan(0);
    expect(s.epsR.dfMHz).toBeLessThan(0);
    expect(Math.abs(s.feedXMm.dfMHz)).toBeLessThan(Math.abs(s.lMm.dfMHz) / 10);
  });
  it('a 0.1 mm change of L matches the textbook df/dL = -f/L_eff to within 15 %', () => {
    const m = patchModel(wifi);
    const s = sensitivities(wifi).find((x) => x.dimension === 'lMm')!;
    const textbook = (-m.f10GHz / m.leMm) * 0.1 * 1000;
    expect(Math.abs(s.dfMHz / textbook - 1)).toBeLessThan(0.15);
  });
});

describe('fixes and tolerance', () => {
  it('every passing fix really covers the band by the same estimate, and passing fixes come first', () => {
    const fixes = fixesFor(wifi, 2.4, 2.4835);
    const firstFail = fixes.findIndex((f) => !f.coverage.pass);
    for (const [i, f] of fixes.entries()) {
      if (firstFail >= 0 && i >= firstFail) expect(f.coverage.pass).toBe(false);
      if (f.coverage.pass) expect(coverage(patchModel(f.geometry), 2.4, 2.4835).covered).toBeGreaterThan(0.99);
    }
  }, 20000);
  it('higher permittivity and wider copper both tune lower at the corners', () => {
    const [lowLow, lowHigh, highLow, highHigh] = toleranceCorners(wifi, 0.2, 0.05).map((c) => c.model.f10GHz);
    expect(lowLow).toBeGreaterThan(lowHigh);
    expect(highLow).toBeGreaterThan(highHigh);
    expect(lowLow).toBeGreaterThan(highLow);
  });
});
