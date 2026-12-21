import { describe, expect, it } from 'vitest';
import { besselJ0, besselY0, fieldLineSlice, fieldSheet, fieldVolume, type NearFieldPatch } from '../src/live/near_field';

const patch: NearFieldPatch = { xMm: 10, yMm: 20, lMm: 29, wMm: 38, fGHz: 2.4 };

describe('the field near a patch antenna, estimated from its two radiating edges', () => {
  it('uses Bessel functions that match their tables', () => {
    expect(besselJ0(1)).toBeCloseTo(0.7651976866, 7);
    expect(besselY0(1)).toBeCloseTo(0.0882569642, 7);
    expect(besselJ0(10)).toBeCloseTo(-0.2459357645, 7);
    expect(besselY0(10)).toBeCloseTo(0.0556711673, 7);
    expect(() => besselY0(0)).toThrow();
  });

  it('points straight across the patch above its middle, and is mirrored either side of it', () => {
    const cx = patch.xMm + patch.lMm / 2, cy = patch.yMm + patch.wMm / 2;
    const s = fieldSheet(patch, cx - 10, cy, cx + 10, cy, 4, 10);
    expect(s.nx).toBe(3);
    const node = (i: number) => s.values.subarray(i * 6, i * 6 + 6);
    const [exP, , , , ezP] = node(1);
    expect(Math.abs(exP)).toBeGreaterThan(0.01);
    expect(Math.abs(ezP)).toBeLessThan(1e-6);
    // Ex mirrors as itself, Ez with its sign flipped.
    expect(node(0)[0]).toBeCloseTo(node(2)[0], 5);
    expect(node(0)[4]).toBeCloseTo(-node(2)[4], 5);
  });

  it('scales every view so the strongest point is 1, with nothing undefined', () => {
    for (const values of [fieldSheet(patch, 0, 0, 60, 80, 4, 5).values, fieldVolume(patch, 40, 30, 3).values, fieldLineSlice(patch, 40, 30, 1).values]) {
      expect(values.every(Number.isFinite)).toBe(true);
      let peak = 0;
      for (let i = 0; i < values.length; i += 2) peak = Math.max(peak, Math.hypot(values[i], values[i + 1]));
      expect(peak).toBeGreaterThan(0.5);
      expect(peak).toBeLessThanOrEqual(1.0001);
    }
  });

  it('refuses a patch with no frequency instead of drawing nothing', () => {
    expect(() => fieldSheet({ ...patch, fGHz: 0 }, 0, 0, 10, 10, 4, 5)).toThrow();
  });
});
