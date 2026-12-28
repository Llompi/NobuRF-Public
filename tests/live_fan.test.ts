import { describe, expect, it } from 'vitest';
import { airEntersRight, demoDevice, DeviceSim, fanFreeAirCfm, ventingOf, withFan, withVenting, type Device, type Fan } from '../src/live/device/device';
import { buildDevice, emptyDesign } from '../src/live/device/formats/board_design';
import { applyMove } from '../src/live/device/moves';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';

const fan = (f: Partial<Fan> = {}): Fan => ({ onVent: 'inlet', blows: 'in', sizeMm: 30, directionKnown: true, ...f });
const settle = (d: Device) => { const sim = new DeviceSim(d); for (let n = 0; n < 600; n++) sim.tick(20, 30); return sim; };
/** Which way the drawn air goes on the whole: +1 left to right, -1 right to left. */
const drawnDirection = (sim: DeviceSim) => { const u = sim.fields().air.ux; let s = 0; for (const v of u) if (Number.isFinite(v)) s += v; return Math.sign(s); };

describe('a fan over a vent', () => {
  it('rates its airflow by frame size, about 0.0055 CFM per mm²', () => {
    expect(fanFreeAirCfm(25)).toBeCloseTo(3.44, 2);
    expect(fanFreeAirCfm(40)).toBeCloseTo(8.8, 2);
  });

  it('sends all its air through the entry vent: the same air whichever end the fan is on', () => {
    const d = demoDevice();
    const pushing = withFan(d, fan({ onVent: 'inlet', blows: 'in' }));
    const pulling = withFan(d, fan({ onVent: 'outlet', blows: 'out' }));
    // Air per unit of the air layer's height: entry speed times entry width.
    expect(pulling.inletMps * pulling.inlet!.openMm).toBeCloseTo(pushing.inletMps * pushing.inlet!.openMm, 9);
    expect(pushing.inlet!.openMm).toBeGreaterThanOrEqual(30);
  });

  it('runs the air the way the arrow says, and draws it that way', () => {
    for (const [onVent, blows, right] of [['inlet', 'in', false], ['inlet', 'out', true], ['outlet', 'in', true], ['outlet', 'out', false]] as const) {
      const d = withFan(demoDevice(), fan({ onVent, blows }));
      expect(airEntersRight(d)).toBe(right);
      const sim = settle(d);
      expect(drawnDirection(sim)).toBe(right ? -1 : 1);
      // Parts are mirrored with the air: what blocks the air is drawn in the same place whichever way it goes.
      expect(Array.from(sim.fields().air.solid)).toEqual(Array.from(new DeviceSim(withFan(demoDevice(), fan({ onVent }))).fields().air.solid));
    }
  }, 120_000);

  it('cools the board, and a bigger fan cools it more', () => {
    const d = demoDevice();
    const [none, small, big] = [d, withFan(d, fan({ sizeMm: 25 })), withFan(d, fan({ sizeMm: 50 }))].map((x) => settle(x).readings().hottest.c);
    expect(small).toBeLessThan(none - 5);
    expect(big).toBeLessThan(small);
  }, 120_000);

  it('opens a sealed case to let the air through, and goes when the case is sealed again', () => {
    const sealed = withVenting(demoDevice(), 'sealed');
    const fanned = withFan(sealed, fan());
    expect(ventingOf(fanned)).not.toBe('sealed');
    expect(withVenting(fanned, 'sealed').fan).toBeNull();
    expect(withFan(fanned, null).fan).toBeNull();
  });

  it('leaves the vent pick as it was when the fan moves ends or comes off', () => {
    const weatherLike = withVenting(demoDevice(), 'vents');
    const fanned = withFan(weatherLike, fan({ sizeMm: 50 }));
    expect(ventingOf(fanned)).toBe('vents');
    const moved = withFan(fanned, fan({ sizeMm: 50, onVent: 'outlet' }));
    expect(ventingOf(moved)).toBe('vents');
    expect(moved.inlet).toEqual(weatherLike.inlet);
    const off = withFan(moved, null);
    expect([off.inlet, off.outlet]).toEqual([weatherLike.inlet, weatherLike.outlet]);
    expect(ventingOf(off)).toBe('vents');
  });

  it('is what the card\'s fan move adds, and saves with the scene', () => {
    const d = applyMove(demoDevice(), { kind: 'fan' });
    expect(d.fan).toEqual(fan());
    const turned = applyMove(d, { kind: 'set_fan', fan: fan({ blows: 'out' }) });
    expect(sceneFromJson(sceneToJson(turned)).device.fan).toEqual(fan({ blows: 'out' }));
  });
});

describe('a fan found on an imported board', () => {
  const board = (ref: string, value: string, x: number) => ({
    ...emptyDesign('KiCad board'), outline: { x0: 0, y0: 0, x1: 60, y1: 40 },
    parts: [{ ref, value, pkg: 'Connector_JST:JST_XH_B2B-XH-A_1x02_P2.50mm_Vertical', box: { x0: x - 3, y0: 18, x1: x + 3, y1: 22 }, sizeFrom: 'courtyard' as const, bottom: false }],
  });

  it('sits over the vent at its end, takes its size from its name, and asks which way it blows', () => {
    const { device, report } = buildDevice(board('J4', '40mm FAN', 52), demoDevice());
    // A new board opens in open air, where the fan blows across from the side of the board it sits at.
    expect(device.fan).toEqual({ onVent: 'outlet', blows: 'in', sizeMm: 40, directionKnown: false, fromSide: 'xMax' });
    expect(report.read.join(' ')).toMatch(/Which way it blows isn't in the file/);
  });

  it('guesses 30 mm when the name gives no size, and takes a FAN reference', () => {
    const { device, report } = buildDevice(board('FAN1', 'Blower', 6), demoDevice());
    expect(device.fan).toMatchObject({ onVent: 'inlet', sizeMm: 30, directionKnown: false });
    expect(report.guessed.join(' ')).toMatch(/Fan size: 30 mm/);
  });

  it('leaves a board without a fan alone, a fan controller chip included', () => {
    expect(buildDevice(board('J4', 'Power', 52), demoDevice()).device.fan ?? null).toBeNull();
    expect(buildDevice(board('U3', 'EMC2101 fan controller', 52), demoDevice()).device.fan ?? null).toBeNull();
  });

  it('takes KiCad\'s own fan footprint names, and no pitch for a size', () => {
    const { device } = buildDevice({ ...board('M1', 'Fan', 52), parts: [{ ...board('M1', 'Fan', 52).parts[0], pkg: 'Fan:Fan_3pin P2.50mm ' }] }, demoDevice());
    expect(device.fan).toMatchObject({ sizeMm: 30 });
  });

  it('drops an unanswered fan when the next board has none', () => {
    const first = buildDevice(board('FAN1', 'Blower', 6), demoDevice()).device;
    expect(buildDevice(board('J4', 'Power', 52), first).device.fan ?? null).toBeNull();
    const answered = { ...first, fan: { ...first.fan!, directionKnown: true } };
    expect(buildDevice(board('J4', 'Power', 52), answered).device.fan).toMatchObject({ directionKnown: true });
  });
});
