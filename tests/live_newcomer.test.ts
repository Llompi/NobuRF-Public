import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim, fanFastestMps, fanInCaseCfm, fanShareOf, NEW_FAN, ventingOf, withFan, withVenting } from '../src/live/device/device';
import { classify, GUESSED_WATTS, regulatorLossWatts } from '../src/live/device/formats/board_design';
import { openFiles } from '../src/live/device/open_file';
import { deviceStore } from '../src/live/device/state';

// A first visit with a hobby build: a weather widget (ESP32 module, LIS3DH accelerometer, AP2112 regulator, e-paper FPC,
// USB-C, LiPo plug) on a 60 x 42 mm board, and the 68 x 50 x 22 mm case printed for it, dropped together, case first.
const fixture = (name: string) => new File([readFileSync(new URL(`./fixtures/live/${name}`, import.meta.url))], name);

describe('a newcomer drops their own board and its printed case', () => {
  it('reads the board, fits the case round it whichever comes first, and runs at a believable temperature', async () => {
    const opened = await openFiles([fixture('weather-case.stl'), fixture('weather-widget.kicad_pcb')]);
    expect(opened.map((o) => o.error)).toEqual([undefined, undefined]);
    // The board opens first, then the case is fitted round it.
    expect(opened.map((o) => o.title)).toEqual(['weather-widget.kicad_pcb', 'weather-case.stl']);
    const d = deviceStore.get().device;
    expect([d.board.lengthMm, d.board.widthMm]).toEqual([60, 42]);
    expect(d.enclosure).toMatchObject({ label: 'weather-case', heightMm: 22 });
    // Half of (68 - 60) less a 2 mm wall.
    expect(d.caseMarginMm).toBeCloseTo(2, 6);
    // Its holes aren't in the shape, so it starts sealed: no vents drawn on a closed box.
    expect(ventingOf(d)).toBe('sealed');
    expect(opened[1].opened!.report.guessed.join(' ')).toMatch(/starts sealed/);
    expect(d.screws).toHaveLength(4);

    const watts = Object.fromEntries(d.parts.map((p) => [p.id, p.watts]));
    expect(watts.U1).toBe(GUESSED_WATTS.wifiChip);
    expect(watts.U2).toBe(GUESSED_WATTS.smallChip);
    // The AP2112 is linear: it burns 5 V less 3.3 V of everything else's current.
    expect(watts.U3).toBeCloseTo((GUESSED_WATTS.wifiChip + GUESSED_WATTS.smallChip + GUESSED_WATTS.diodeOrLed) * (5 / 3.3 - 1), 3);

    const sim = new DeviceSim(d);
    for (let n = 0; n < 600; n++) sim.tick(20, 30);
    const hottestC = sim.readings().hottest.c;
    // An ESP32 board on Wi-Fi in a small case runs warm, not near boiling as the old peak-power guesses had it.
    expect(hottestC).toBeGreaterThan(d.airC + 3);
    expect(hottestC).toBeLessThan(60);
  });

  it('keeps the air solve running in the snug case with vents or a fan, though the USB plug sits 2 mm from the vent', async () => {
    await openFiles([fixture('weather-widget.kicad_pcb'), fixture('weather-case.stl')]);
    const d = deviceStore.get().device;
    for (const vented of [withVenting(d, 'vents'), withVenting(d, 'open'), withFan(withVenting(d, 'vents'), NEW_FAN), withFan(withVenting(d, 'vents'), { ...NEW_FAN, blows: 'out' })]) {
      const sim = new DeviceSim(vented);
      for (let n = 0; n < 300; n++) sim.tick(20, 30);
      expect(sim.fields().air.ux.every(Number.isFinite)).toBe(true);
      expect(sim.readings().airPeakMps).toBeGreaterThan(vented.inletMps);
    }
  }, 120_000);

  it('holds a big fan back where the far vent is small, and shows no air faster than the fan can push', async () => {
    await openFiles([fixture('weather-widget.kicad_pcb'), fixture('weather-case.stl')]);
    const fanned = withFan(withVenting(deviceStore.get().device, 'vents'), { ...NEW_FAN, sizeMm: 40, onVent: 'outlet', blows: 'out' });
    expect(fanShareOf(fanned)).toBeLessThan(0.95);
    const sim = new DeviceSim(fanned);
    for (let n = 0; n < 300; n++) sim.tick(20, 30);
    const r = sim.readings();
    expect(r.airPeakMps).toBeLessThanOrEqual(fanFastestMps(40));
    // The flat slice squeezes the air past the USB plug 2 mm inside the vent, faster than the fan can push.
    expect(r.airPeakAtFanLimit).toBe(true);
  }, 120_000);

  it('leaves a small fan all its air in the roomy demo case, opens up with wider vents, and holds back a big fan on a few vents', () => {
    const vented = withVenting(demoDevice(), 'vents'), open = withVenting(demoDevice(), 'open');
    for (const onVent of ['inlet', 'outlet'] as const) expect(fanShareOf(withFan(vented, { ...NEW_FAN, sizeMm: 25, onVent }))).toBe(1);
    const big = { ...NEW_FAN, sizeMm: 50 };
    expect(fanShareOf(withFan(vented, big))).toBeLessThan(0.95);
    expect(fanShareOf(withFan(open, big))).toBeGreaterThan(fanShareOf(withFan(vented, big)));
    // Held back, a 50 mm fan still moves more air than a 25 mm one.
    expect(fanInCaseCfm(50) * fanShareOf(withFan(vented, big))).toBeGreaterThan(fanInCaseCfm(25));
  });

});

describe('power guesses from common hobby part names', () => {
  it.each([
    ['U1', 'XC6206P332MR', 'SOT-23', 'regulator', 0],
    ['U2', 'HT7333', 'SOT-89', 'regulator', 0],
    ['U4', 'TP4056', 'SOP-8', 'chip', GUESSED_WATTS.charger],
    ['MOD1', 'ESP32-WROOM-32', 'RF_Module:ESP32-WROOM-32', 'chip', GUESSED_WATTS.wifiChip],
    ['U6', 'WiFi module', 'RF_Module:Generic', 'chip', GUESSED_WATTS.wifiChip],
    ['U7', 'BL602', 'QFN-32', 'chip', GUESSED_WATTS.wifiChip],
    ['D3', 'WiFi LED', 'LED_0603', 'chip', GUESSED_WATTS.diodeOrLed],
    ['U8', 'TPS2113A', 'TSSOP-8', 'chip', GUESSED_WATTS.smallChip],
    ['U11', 'LIS3DH', 'LGA-16', 'chip', GUESSED_WATTS.smallChip],
  ])('%s %s', (ref, value, lib, kind, watts) => expect(classify(ref, value, lib)).toMatchObject({ kind, watts }));

  it('takes switching regulators by name, and gives the rail regulator all the load', () => {
    expect(classify('U3', 'LM2596S-3.3', 'TO-263').buck).toBe(true);
    expect(classify('U10', 'TPS62203', 'SOT-23-5').buck).toBe(true);
    expect(classify('U9', 'TPS7A2033', 'SOT-23').buck).toBe(false);
    expect(regulatorLossWatts(0.2, true)).toBeCloseTo(0.2 * (1 / 0.88 - 1), 9);
    expect(regulatorLossWatts(0.2, false)).toBeCloseTo(0.2 * (5 / 3.3 - 1), 9);
  });
});
