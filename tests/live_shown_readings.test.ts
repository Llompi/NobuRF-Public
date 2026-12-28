import { describe, expect, it } from 'vitest';
import { deviceStore, heldReadings, readingsMoved } from '../src/live/device/state';

describe('the numbers on screen hold still while the solves settle', () => {
  it('ignores changes under 1% and shows bigger ones', () => {
    expect(readingsMoved({ c: 40 }, { c: 40.3 })).toBe(false);
    expect(readingsMoved({ c: 40 }, { c: 40.5 })).toBe(true);
  });
  it('looks inside nested readings and notices a part coming or going', () => {
    expect(readingsMoved({ hottest: { c: 40, xMm: 10 } }, { hottest: { c: 40, xMm: 12 } })).toBe(true);
    expect(readingsMoved({ partTempC: { a: 30 } }, { partTempC: { a: 30, b: 31 } })).toBe(true);
  });
  it('treats a reading of zero, or one that is not finite, as moved by any change', () => {
    expect(readingsMoved(0, 0.001)).toBe(true);
    expect(readingsMoved(-Infinity, 25)).toBe(true);
    expect(readingsMoved(Number.NaN, Number.NaN)).toBe(false);
  });
  it('can use a tighter share to tell when the solves have settled', () => {
    expect(readingsMoved(40, 40.01, 0.0005)).toBe(false);
    expect(readingsMoved(40, 40.1, 0.0005)).toBe(true);
  });
  it('holds each reading on its own, so a wandering air speed leaves the temperatures alone', () => {
    const shown = { airPeakMps: 0.61, partTempC: { mcu: 40 } };
    const next = heldReadings(shown, { airPeakMps: 0.64, partTempC: { mcu: 40.2 } });
    expect(next).toBe(shown);
    const moved = heldReadings(shown, { airPeakMps: 0.61, partTempC: { mcu: 41 } });
    expect(moved.partTempC.mcu).toBe(41);
    expect(moved.airPeakMps).toBe(0.61);
  });
});

describe('a move is credited only with what happened before the next change', () => {
  it('ends the newest move where a part is dragged by hand, and not where a thumb presses', () => {
    deviceStore.reset();
    // A move the up-front board can take as it opens (it opens with its fan on, in its sample case).
    deviceStore.apply({ kind: 'copper_pour' });
    const id = deviceStore.get().device.parts[0].id;
    deviceStore.update((d) => ({ ...d, press: { xMm: 10, yMm: 10, newtons: 12 } }));
    expect(deviceStore.get().log[0].after).toBeUndefined();
    deviceStore.update((d) => ({ ...d, parts: d.parts.map((p) => (p.id === id ? { ...p, xMm: p.xMm + 2 } : p)) }));
    expect(deviceStore.get().log[0].after).not.toBeUndefined();
  });
});
