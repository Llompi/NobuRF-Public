import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim } from '../src/live/device/device';
import { antennaGHz, applyMove, placePart, RADIO_BAND, RADIO_CENTER_GHZ } from '../src/live/device/moves';

const settle = (d: ReturnType<typeof demoDevice>) => { const s = new DeviceSim(d); for (let i = 0; i < 120; i++) s.tick(20, 40); return s.readings(); };

describe('device moves', () => {
  it('a fan cools the regulator', () => {
    const d = demoDevice();
    expect(settle(applyMove(d, { kind: 'fan' })).partTempC.reg).toBeLessThan(settle(d).partTempC.reg - 2);
  });
  it('a thicker board detunes the antenna and retuning brings it back into the band', () => {
    const thick = applyMove(demoDevice(), { kind: 'thicker_board' });
    const before = antennaGHz(demoDevice()), drifted = antennaGHz(thick);
    expect(Math.abs(drifted - before)).toBeGreaterThan(0.02);
    const tuned = antennaGHz(applyMove(thick, { kind: 'retune_antenna' }));
    expect(Math.abs(tuned - RADIO_CENTER_GHZ)).toBeLessThan(RADIO_BAND[1] - RADIO_BAND[0]);
  });
  it('a screw by the press cuts the deflection', () => {
    const d = { ...demoDevice(), press: { xMm: 50, yMm: 28, newtons: 20 } };
    expect(settle(applyMove(d, { kind: 'add_screw' })).maxDeflectMm).toBeLessThan(settle(d).maxDeflectMm * 0.6);
  });
  it('parts cannot land on the antenna or each other', () => {
    const d = demoDevice();
    const reg = d.parts.find((p) => p.id === 'reg')!;
    expect(placePart(d, reg, d.antenna.xMm + 5, d.antenna.yMm + 5)).toBeNull();
    expect(placePart(d, reg, 45, 23)).toBeNull();
    expect(applyMove(d, { kind: 'move_part', part: 'reg', xMm: 40, yMm: 44 }).parts.find((p) => p.id === 'reg')!.xMm).toBe(40);
  });
});

describe('set_power', () => {
  it('sets a part\'s watts and refuses nonsense', () => {
    const d = demoDevice();
    expect(applyMove(d, { kind: 'set_power', part: 'reg', watts: 1.234 }).parts.find((p) => p.id === 'reg')!.watts).toBe(1.23);
    expect(applyMove(d, { kind: 'set_power', part: 'reg', watts: -1 })).toBe(d);
    expect(applyMove(d, { kind: 'set_power', part: 'nope', watts: 1 })).toBe(d);
  });
});

describe('press force', () => {
  it('scales the bend linearly without a new solve, and matches a fresh solve', () => {
    const a = new DeviceSim(demoDevice());
    a.set({ ...a.device, press: { xMm: 30, yMm: 25, newtons: 10 } });
    a.tick(1, 1);
    a.set({ ...a.device, press: { xMm: 30, yMm: 25, newtons: 30 } });
    a.tick(1, 1);
    const b = new DeviceSim(demoDevice());
    b.set({ ...b.device, press: { xMm: 30, yMm: 25, newtons: 30 } });
    b.tick(1, 1);
    const sa = a.fields().board.strainMicro, sb = b.fields().board.strainMicro;
    let peakA = 0, peakB = 0;
    for (let k = 0; k < sa.length; k++) { peakA = Math.max(peakA, sa[k]); peakB = Math.max(peakB, sb[k]); }
    expect(peakA).toBeGreaterThan(0);
    expect(Math.abs(peakA / peakB - 1)).toBeLessThan(0.01);
  });
});
