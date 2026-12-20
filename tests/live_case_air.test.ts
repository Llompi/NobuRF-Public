import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { caseAirC, caseOutsideMm, demoDevice, DeviceSim, fanShareOf, settingOf, ventingOf, withSetting, withVenting, type Device } from '../src/live/device/device';
import { applyMove } from '../src/live/device/moves';
import { openFiles } from '../src/live/device/open_file';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { deviceStore } from '../src/live/device/state';

const settle = (d: Device) => { const sim = new DeviceSim(d); for (let n = 0; n < 600; n++) sim.tick(20, 30); return sim.readings(); };
const watts = (d: Device) => d.parts.reduce((s, p) => s + p.watts, 0);

describe('how the case vents', () => {
  it('reads the demo as a few vents, and each pick as itself', () => {
    const d = demoDevice();
    expect(ventingOf(d)).toBe('vents');
    for (const v of ['sealed', 'vents', 'open'] as const) expect(ventingOf(withVenting(d, v))).toBe(v);
    expect(withVenting(d, 'sealed')).toMatchObject({ inlet: null, outlet: null });
  });

  it('keeps a fan blowing when the vents change', () => {
    const fanned = applyMove(demoDevice(), { kind: 'fan' });
    const opened = withVenting(fanned, 'open');
    expect(opened.fan).toEqual(fanned.fan);
    // The same air, but for what the far vent held back: entry speed times entry width, over the fan's share.
    expect((opened.inletMps * opened.inlet!.openMm) / fanShareOf(opened)).toBeCloseTo((fanned.inletMps * fanned.inlet!.openMm) / fanShareOf(fanned), 9);
    expect(fanShareOf(opened)).toBeGreaterThanOrEqual(fanShareOf(fanned));
  });

  it('warms a sealed case by the board\'s heat through its skin, and a vented one not at all', () => {
    const d = demoDevice();
    const c = caseOutsideMm(d);
    const skinM2 = 2 * (c.lengthMm * c.widthMm + c.lengthMm * c.heightMm + c.widthMm * c.heightMm) * 1e-6;
    expect(caseAirC(withVenting(d, 'sealed'))).toBeCloseTo(d.airC + watts(d) / (10 * skinM2), 9);
    expect(caseAirC(withVenting(d, 'open'))).toBe(d.airC);
  });

  it('runs the board hotter sealed than with a few vents, and hotter with a few vents than open', () => {
    const d = demoDevice();
    const [sealed, vents, open] = (['sealed', 'vents', 'open'] as const).map((v) => settle(withVenting(d, v)).hottest.c);
    expect(sealed).toBeGreaterThan(vents);
    expect(vents).toBeGreaterThan(open);
  });
});

describe('where it stands', () => {
  it('outside is hotter air with the sun on the lid; indoors goes back to a still room', () => {
    const out = withSetting(demoDevice(), 'outdoors');
    expect(settingOf(out)).toBe('outdoors');
    expect(out.airC).toBe(35);
    const c = caseOutsideMm(out);
    const skinWPerK = 10 * 2 * (c.lengthMm * c.widthMm + c.lengthMm * c.heightMm + c.widthMm * c.heightMm) * 1e-6;
    const sunW = 800 * 0.6 * c.lengthMm * c.widthMm * 1e-6;
    // Sealed, only the skin takes the sun's heat away; open, the air going out the vents takes some too.
    expect(caseAirC(withVenting(withSetting(demoDevice(), 'outdoors'), 'sealed')) - watts(out) / skinWPerK).toBeCloseTo(35 + sunW / skinWPerK, 9);
    const open = withVenting(out, 'open');
    expect(caseAirC(open)).toBeCloseTo(35 + sunW / (skinWPerK + 1.2 * 1005 * 0.3 * open.inlet!.openMm * 9 * 1e-6), 9);
    expect(withSetting(out, 'indoors')).toMatchObject({ airC: 25, sunWm2: 0 });
    expect(settleHottest(out)).toBeGreaterThan(settleHottest(demoDevice()) + 10);
  });

  it('saves and reopens with the sun and the venting', () => {
    const d = withVenting(withSetting(demoDevice(), 'outdoors'), 'sealed');
    const back = sceneFromJson(sceneToJson(d)).device;
    expect([ventingOf(back), settingOf(back), back.sunWm2]).toEqual(['sealed', 'outdoors', 800]);
  });

  it('the newcomer\'s sealed weather widget on a sunny sill runs well above the room but stays believable', async () => {
    await openFiles([new File([readFileSync(new URL('./fixtures/live/weather-widget.kicad_pcb', import.meta.url))], 'weather-widget.kicad_pcb'), new File([readFileSync(new URL('./fixtures/live/weather-case.stl', import.meta.url))], 'weather-case.stl')]);
    const d = withSetting(withVenting(deviceStore.get().device, 'sealed'), 'outdoors');
    const r = settle(d);
    expect(r.caseAirC).toBeGreaterThan(d.airC + 5);
    expect(r.hottest.c).toBeGreaterThan(r.caseAirC);
    expect(r.hottest.c).toBeLessThan(90);
  });
});

function settleHottest(d: Device): number { return settle(d).hottest.c; }
