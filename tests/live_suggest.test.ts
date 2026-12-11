import { describe, expect, it } from 'vitest';
import { demoDevice, type DeviceReadings } from '../src/live/device/device';
import { applyMove } from '../src/live/device/moves';
import { menuFor, offerMove, sourceFix, suggestionFor, targetId } from '../src/live/device/suggest';
import { swapPart } from '../src/live/device/catalog';

const readings = (over: Partial<DeviceReadings>): DeviceReadings => ({ partTempC: {}, traceStrainMicro: {}, maxStrainMicro: 0, ...over } as DeviceReadings);

describe('suggestions as you point', () => {
  const d = demoDevice();
  it('a hot part offers more copper first, then the fan once copper is in', () => {
    const r = readings({ partTempC: { reg: 75 } });
    expect(suggestionFor(d, r, 2.44, { kind: 'part', id: 'reg' })).toEqual({ move: 'copper_pour', label: expect.any(String) });
    const poured = applyMove(structuredClone(d), { kind: 'copper_pour' });
    expect(suggestionFor(poured, r, 2.44, { kind: 'part', id: 'reg' })).toMatchObject({ move: 'fan' });
  });
  it('a cool part offers nothing', () => {
    expect(suggestionFor(d, readings({ partTempC: { reg: 40 } }), 2.44, { kind: 'part', id: 'reg' })).toBeNull();
  });
  it('the antenna offers a retune only when it is out of band', () => {
    expect(suggestionFor(d, null, 2.44, { kind: 'antenna' })).toBeNull();
    expect(suggestionFor(d, null, 2.377, { kind: 'antenna' })).toMatchObject({ move: 'retune_antenna' });
  });
  it('a strained trace under a press gets a hint to drag it away', () => {
    const pressed = { ...d, press: { xMm: 56, yMm: 39, newtons: 24 } };
    expect(suggestionFor(pressed, readings({ traceStrainMicro: { 'reg-mcu': 990 } }), 2.44, { kind: 'trace', id: 'reg-mcu' })).toEqual({ hint: 'Drag it away from the press' });
    expect(suggestionFor(d, readings({ traceStrainMicro: { 'reg-mcu': 990 } }), 2.44, { kind: 'trace', id: 'reg-mcu' })).toBeNull();
  });
  it('the strained board offers a screw, and the menu lists it first without repeats', () => {
    const pressed = { ...d, press: { xMm: 56, yMm: 39, newtons: 24 } };
    const r = readings({ maxStrainMicro: 1500 });
    const t = { kind: 'board' as const, xMm: 56, yMm: 39 };
    expect(suggestionFor(pressed, r, 2.44, t)).toMatchObject({ move: 'add_screw' });
    const menu = menuFor(pressed, r, 2.44, t).map((m) => m.move);
    expect(menu[0]).toBe('add_screw');
    expect(new Set(menu).size).toBe(menu.length);
  });
  it('targets map to the ids cards pin to', () => {
    expect(targetId({ kind: 'antenna' })).toBe('antenna');
    expect(targetId({ kind: 'board', xMm: 1, yMm: 1 })).toBe('press');
    expect(targetId({ kind: 'part', id: 'reg' })).toBe('reg');
    expect(targetId(null)).toBeNull();
  });
});

describe('fix the heat at its source', () => {
  const lib = () => {
    let d = demoDevice();
    d = swapPart(d, 'mcu', 'esp32-c3', 'tx')!; d = swapPart(d, 'reg', 'ams1117-3.3')!;
    return d;
  };
  it('a hot regulator is never offered a different part: picking parts is the designer\'s call', () => {
    const d = lib();
    const r = { partTempC: { reg: 67, mcu: 74 } } as unknown as DeviceReadings;
    expect(sourceFix(d, 'reg')).toBeNull();
    expect(menuFor(d, r, 2.44, { kind: 'part', id: 'reg' }, 'heat').some((o) => o.move === 'swap_part')).toBe(false);
  });
  it('a radio sending nonstop is offered its lowest-power mode, and the menu leads with it', () => {
    const d = lib();
    const r = { partTempC: { reg: 67, mcu: 74 } } as unknown as DeviceReadings;
    expect(suggestionFor(d, r, 2.44, { kind: 'part', id: 'mcu' }, 'heat')).toMatchObject({ move: 'set_mode', label: 'Switch to Wi-Fi listening', args: { mode: 'rx' } });
    expect(menuFor(d, r, 2.44, { kind: 'part', id: 'mcu' }, 'heat')[0].move).toBe('set_mode');
    const quiet = applyMove(d, { kind: 'set_mode', part: 'mcu', mode: 'rx' });
    expect(sourceFix(quiet, 'mcu')).toBeNull();
    expect(offerMove({ move: 'set_mode', label: '', args: { part: 'mcu', mode: 'rx' } })).toEqual({ kind: 'set_mode', part: 'mcu', mode: 'rx' });
  });
  it('parts not from the library get no source fix', () => {
    expect(sourceFix(demoDevice(), 'reg')).toBeNull();
  });
});
