import { describe, expect, it } from 'vitest';
import { supplyCurrentA } from '../src/live/device/catalog';
import { demoDevice } from '../src/live/device/device';
import { applyMove } from '../src/live/device/moves';
import { readingAt } from '../src/live/device/lens_read';
import { TRACE_RISE_LIMIT_C, traceCapacityA, traceCurrent, traceRiseC, traceWidthNeededMm } from '../src/live/device/trace_current';
import type { Trace } from '../src/live/device/traces';

const trace = (wMm: number, cuMm = 0.035): Trace => ({ id: 't', label: 'T', from: 'reg', to: 'mcu', bends: [], wMm, cuMm });

describe('what a trace\'s copper carries (IPC-2221, outer layer)', () => {
  it('gives about 2.4 A for a 1 mm, 1 oz trace at a 10 °C rise, as the chart does', () => {
    expect(traceCapacityA(trace(1))).toBeCloseTo(2.39, 2);
    // Twice the copper carries 2^0.725 as much.
    expect(traceCapacityA(trace(2)) / traceCapacityA(trace(1))).toBeCloseTo(2 ** 0.725, 9);
  });

  it('turns round: the rise at its capacity is the limit, and the width needed for that current is its own', () => {
    const t = trace(0.8);
    expect(traceRiseC(t, traceCapacityA(t))).toBeCloseTo(TRACE_RISE_LIMIT_C, 9);
    expect(traceWidthNeededMm(t, traceCapacityA(t))).toBeCloseTo(0.8, 9);
  });
});

describe('what the demo\'s traces carry', () => {
  const d = demoDevice();
  const of = (id: string) => traceCurrent(d, d.traces!.find((t) => t.id === id)!)!;

  it('the USB line carries the whole board\'s draw; the coin cell carries nothing while USB runs it', () => {
    expect(of('usb-reg').amps).toBeCloseTo(supplyCurrentA(d), 12);
    expect(of('bat-reg').amps).toBe(0);
  });

  it('the 3.3 V line carries the radio chip\'s draw, and the RF feed the radio\'s output into 50 Ω', () => {
    const mcu = d.parts.find((p) => p.id === 'mcu')!;
    expect(of('reg-mcu').amps).toBeCloseTo(mcu.watts / 3.3, 12);
    expect(of('reg-mcu').guessed).toBe(true);
    expect(of('feed').amps).toBeCloseTo(Math.sqrt(0.1 / 50), 12);
    // A library radio: its datasheet current on the 3.3 V line, and its own output on the feed (ESP32-C3 sending, 21 dBm).
    const lib = applyMove(d, { kind: 'swap_part', part: 'mcu', catalogId: 'esp32-c3', mode: 'tx' });
    const libOf = (id: string) => traceCurrent(lib, lib.traces!.find((t) => t.id === id)!)!;
    expect(libOf('reg-mcu')).toMatchObject({ amps: 0.335, guessed: false });
    expect(libOf('feed').amps).toBeCloseTo(Math.sqrt(10 ** 2.1 / 1000 / 50), 12);
    // No antenna, no feed current.
    expect(traceCurrent({ ...d, hasAntenna: false }, d.traces!.find((t) => t.id === 'feed')!)).toBeNull();
  });

  it('reads in the heat view, and flags a line that runs hot with the width it needs', () => {
    const r = { partTempC: {}, caseAirC: 25, hottest: { c: 30, xMm: 0, yMm: 0 }, maxStrainMicro: 0, maxDeflectMm: 0, airPeakMps: 0, airPeakAtFanLimit: false, traceStrainMicro: {} };
    const f = { board: { nx: 1, ny: 1, dMm: 1, tempC: new Float32Array(1), deflectMm: new Float64Array(1), strainMicro: new Float32Array(1) }, air: { nx: 1, ny: 1, dMm: 1, originMm: [0, 0] as [number, number], uIn: 0.08, speed: new Float32Array(1), ux: new Float32Array(1), uy: new Float32Array(1), solid: new Uint8Array(1), tempC: new Float32Array(1) } };
    expect(readingAt('usb-reg', 'heat', d, r, f, 2.44)).toMatchObject({ unit: '°C warmer', label: expect.stringMatching(/^USB power in: \d+ mA of the 2\.\d\d A it takes at a 10 °C rise$/) });
    const hot = applyMove(d, { kind: 'set_power', part: 'mcu', watts: 10 });
    const line = hot.traces!.find((t) => t.id === 'reg-mcu')!;
    const c = traceCurrent(hot, line)!;
    expect(traceRiseC(line, c.amps)).toBeGreaterThan(TRACE_RISE_LIMIT_C);
    expect(traceWidthNeededMm(line, c.amps)).toBeGreaterThan(line.wMm);
    // Set by hand, not guessed from its name.
    expect(c.guessed).toBe(false);
    expect(readingAt('reg-mcu', 'heat', hot, r, f, 2.44)).toMatchObject({ state: 'bad' });
  });
});
