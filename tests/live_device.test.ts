import { describe, expect, it } from 'vitest';
import { DeviceSim, demoDevice, NEW_FAN, withFan } from '../src/live/device/device';

describe('device simulation', () => {
  it('a fan cools the parts, and a press bends the board only between its screws', () => {
    const still = new DeviceSim({ ...demoDevice(), inletMps: 0 });
    const fan = new DeviceSim(withFan(demoDevice(), NEW_FAN));
    for (let i = 0; i < 120; i++) { still.tick(20, 30); fan.tick(20, 30); }
    expect(fan.readings().partTempC.reg).toBeLessThan(still.readings().partTempC.reg - 3);
    const pressed = new DeviceSim({ ...demoDevice(), press: { xMm: 45, yMm: 28, newtons: 20 } });
    pressed.tick(1, 1);
    const f = pressed.fields().board;
    expect(Math.abs(f.deflectMm[4 * f.nx + 4])).toBe(0);
    expect(Math.abs(f.deflectMm[28 * f.nx + 45])).toBeGreaterThan(0.05);
  }, 60000);

  it('a thicker board never reads more strain while its bend is still settling', () => {
    const d = { ...demoDevice(), press: { xMm: 45, yMm: 28, newtons: 20 } };
    const sim = new DeviceSim(d);
    sim.tick(1, 1);
    const before = sim.readings().maxStrainMicro;
    expect(before).toBeGreaterThan(100);
    sim.set({ ...d, board: { ...d.board, thicknessMm: 2.4 }, antenna: { ...d.antenna, hMm: 2.4 } });
    for (let i = 0; i < 6; i++) {
      sim.tick(1, 1, 1); // one short slice of the solve at a time
      expect(sim.readings().maxStrainMicro).toBeLessThanOrEqual(before * 1.02);
    }
  }, 60000);
});
