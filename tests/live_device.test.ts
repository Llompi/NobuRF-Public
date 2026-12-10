import { describe, expect, it } from 'vitest';
import { DeviceSim, demoDevice } from '../src/live/device/device';

describe('device simulation', () => {
  it('a fan cools the parts, and a press bends the board only between its screws', () => {
    const still = new DeviceSim({ ...demoDevice(), inletMps: 0 });
    const fan = new DeviceSim({ ...demoDevice(), inletMps: 2 });
    for (let i = 0; i < 120; i++) { still.tick(20, 30); fan.tick(20, 30); }
    expect(fan.readings().partTempC.reg).toBeLessThan(still.readings().partTempC.reg - 3);
    const pressed = new DeviceSim({ ...demoDevice(), press: { xMm: 45, yMm: 28, newtons: 20 } });
    pressed.tick(1, 1);
    const f = pressed.fields().board;
    expect(Math.abs(f.deflectMm[4 * f.nx + 4])).toBe(0);
    expect(Math.abs(f.deflectMm[28 * f.nx + 45])).toBeGreaterThan(0.05);
  }, 60000);
});
