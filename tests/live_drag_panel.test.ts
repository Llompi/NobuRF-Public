import { describe, expect, it } from 'vitest';
import { clampOffset } from '../src/live/device/drag_panel';
import { whyItMatters } from '../src/live/device/part_info';
import { demoDevice } from '../src/live/device/device';

describe('rail panels', () => {
  const home = { left: 1000, top: 76, width: 280, height: 300 };
  it('stay inside the window with a margin', () => {
    expect(clampOffset({ x: 0, y: 0 }, home, 1920, 1080)).toEqual({ x: 0, y: 0 });
    expect(clampOffset({ x: 5000, y: 5000 }, home, 1920, 1080)).toEqual({ x: 1920 - 8 - 280 - 1000, y: 1080 - 8 - 300 - 76 });
    expect(clampOffset({ x: -5000, y: -5000 }, home, 1920, 1080)).toEqual({ x: 8 - 1000, y: 8 - 76 });
  });
  it('a panel taller than the window sticks to the top edge instead of flipping', () => {
    expect(clampOffset({ x: 0, y: 200 }, { ...home, height: 2000 }, 1920, 1080).y).toBe(8 - 76);
  });
});

describe('part card lines', () => {
  const d = demoDevice();
  const reg = d.parts.find((p) => p.id === 'reg')!;
  it('the air-blocking line belongs to Air and All, not Heat', () => {
    expect(whyItMatters(d, reg, 50, 0, 'heat').some((l) => /blocks the air/.test(l))).toBe(false);
    expect(whyItMatters(d, reg, 50, 0, 'air').some((l) => /blocks the air/.test(l))).toBe(true);
    expect(whyItMatters(d, reg, 50, 0, 'all').some((l) => /blocks the air/.test(l))).toBe(true);
  });
});
