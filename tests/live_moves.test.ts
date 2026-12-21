import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim } from '../src/live/device/device';
import { antennaGHz, applyMove, moveIsMade, placePart, RADIO_BAND, RADIO_CENTER_GHZ } from '../src/live/device/moves';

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
  it('a ground pour close to the patch pulls the antenna down, and fades past a few substrate heights (physics in tests/live_pour.test.ts)', () => {
    const d = demoDevice();
    const at = (gapMm: number | null) => antennaGHz({ ...d, antennaPour: gapMm === null ? null : { gapMm } });
    expect(at(0.3)).toBeLessThan(at(0.6));
    expect(at(0.6)).toBeLessThan(at(null));
    expect(Math.abs(at(10 * d.antenna.hMm) - at(null))).toBeLessThan(0.003);
  });
  it('retuning with a pour nearby lands the antenna back in the band', () => {
    const near = { ...demoDevice(), antennaPour: { gapMm: 0.2 } };
    expect(antennaGHz(near)).toBeLessThan(RADIO_BAND[0]);
    const tuned = antennaGHz(applyMove(near, { kind: 'retune_antenna' }));
    expect(tuned).toBeGreaterThan(RADIO_BAND[0]);
    expect(tuned).toBeLessThan(RADIO_BAND[1]);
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
    expect(applyMove(d, { kind: 'set_power', part: 'reg', watts: 1.2345 }).parts.find((p) => p.id === 'reg')!.watts).toBe(1.235);
    // A datasheet's 25 mW stays 25 mW.
    expect(applyMove(d, { kind: 'set_power', part: 'reg', watts: 0.025 }).parts.find((p) => p.id === 'reg')!.watts).toBe(0.025);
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

describe('moveIsMade', () => {
  it('tells a made move from one still to make, without rerunning the retune', () => {
    const d = demoDevice();
    expect(moveIsMade(d, 'fan')).toBe(false);
    expect(moveIsMade(applyMove(d, { kind: 'fan' }), 'fan')).toBe(true);
    const tuned = applyMove(applyMove(d, { kind: 'thicker_board' }), { kind: 'retune_antenna' });
    expect(moveIsMade(tuned, 'retune_antenna')).toBe(true);
    // A later change to the antenna makes the retune worth doing again.
    expect(moveIsMade({ ...tuned, antenna: { ...tuned.antenna, hMm: 1.6 } }, 'retune_antenna')).toBe(false);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) moveIsMade(tuned, 'retune_antenna');
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe('a press is a thumb that lets go', () => {
  it('retune is refused while pressed and the device is unchanged', async () => {
    const { moveBlocked } = await import('../src/live/device/moves');
    const d = { ...applyMove(demoDevice(), { kind: 'thicker_board' }), press: { xMm: 50, yMm: 30, newtons: 20 } };
    expect(moveBlocked(d, 'retune_antenna')).toBe('Let go of the press first');
    expect(JSON.stringify(applyMove(structuredClone(d), { kind: 'retune_antenna' }))).toBe(JSON.stringify(d));
    expect(moveBlocked({ ...d, press: null }, 'retune_antenna')).toBeNull();
  });
  it('the antenna suggestion says let go while pressed', async () => {
    const { suggestionFor, menuFor } = await import('../src/live/device/suggest');
    const d = { ...demoDevice(), press: { xMm: 50, yMm: 30, newtons: 20 } };
    expect(suggestionFor(d, null, 2.0, { kind: 'antenna' })).toEqual({ hint: 'Let go of the press first' });
    expect(menuFor(d, null, 2.0, { kind: 'antenna' })).toEqual([]);
  });
  it('the Flex lens adds no press of its own; a press the person made stays across views', async () => {
    const { deviceStore } = await import('../src/live/device/state');
    deviceStore.reset();
    deviceStore.setLens('flex');
    expect(deviceStore.get().device.press).toBeNull();
    deviceStore.update((d) => ({ ...d, press: { xMm: 30, yMm: 20, newtons: 12 } }));
    deviceStore.setLens('heat');
    expect(deviceStore.get().device.press).toEqual({ xMm: 30, yMm: 20, newtons: 12 });
  });
});
