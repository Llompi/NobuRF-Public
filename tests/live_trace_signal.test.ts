import { describe, expect, it } from 'vitest';
import { demoDevice } from '../src/live/device/device';
import { applyMove } from '../src/live/device/moves';
import { groundGapMm, microstrip, traceSignal, widthForOhms } from '../src/live/device/trace_signal';

describe('a trace as a signal line', () => {
  it('gives the textbook microstrip figures: about 50 Ω for 3 mm on 1.6 mm FR4, near 100 Ω for 0.6 mm', () => {
    expect(microstrip(3.0, 1.6, 0.035, 4.4).ohms).toBeGreaterThan(47);
    expect(microstrip(3.0, 1.6, 0.035, 4.4).ohms).toBeLessThan(53);
    expect(microstrip(0.6, 1.6, 0.035, 4.4).ohms).toBeGreaterThan(90);
    expect(microstrip(0.6, 1.6, 0.035, 4.4).ohms).toBeLessThan(110);
    expect(microstrip(widthForOhms(50, 1.6, 0.035, 4.4), 1.6, 0.035, 4.4).ohms).toBeCloseTo(50, 6);
  });

  it('flags the demo\'s RF feed as a transmission line and leaves the power lines alone', () => {
    const d = demoDevice();
    const feed = traceSignal(d, d.traces!.find((t) => t.id === 'feed')!)!;
    expect(feed.transmissionLine).toBe(true);
    expect(feed.width50Mm).toBeGreaterThan(2.5);
    for (const id of ['usb-reg', 'reg-mcu', 'bat-reg']) expect(traceSignal(d, d.traces!.find((t) => t.id === id)!)).toBeNull();
    expect(traceSignal({ ...d, hasAntenna: false }, d.traces!.find((t) => t.id === 'feed')!)).toBeNull();
    expect(() => microstrip(1, 1.6, 0, 4.4)).toThrow(/needs a width/);
  });

  it('measures over the nearest ground: the whole board on two layers, the thin prepreg on four', () => {
    const d = demoDevice();
    expect(groundGapMm(d)).toBe(d.board.thicknessMm);
    const four = applyMove(d, { kind: 'copper_pour' });
    expect(groundGapMm(four)).toBe(0.2);
    expect(traceSignal(four, four.traces!.find((t) => t.id === 'feed')!)!.width50Mm).toBeLessThan(0.5);
  });
});
