import { describe, expect, it } from 'vitest';

/** The video's mechanical beat: a USB cable plugged in pushes on the connector; a screw by it or a thicker board holds it. */
describe('a USB cable pushing on the port', () => {
  const run = async (edit: (d: import('../src/live/device/device').Device) => import('../src/live/device/device').Device) => {
    const { demoDevice, DeviceSim } = await import('../src/live/device/device');
    const usb = demoDevice().parts.find((p) => p.id === 'usb')!;
    const d = edit({ ...demoDevice(), press: { xMm: usb.xMm + usb.wMm / 2, yMm: usb.yMm + usb.dMm / 2, newtons: 10, by: 'usb' } });
    const s = new DeviceSim(d, 1);
    for (let i = 0; i < 60; i++) s.tick(1, 1, 1e9);
    return s.readings().maxStrainMicro;
  };
  it('bends the board, and a screw by the connector or a thicker board each lower the peak strain', async () => {
    const { applyMove } = await import('../src/live/device/moves');
    const plain = await run((d) => d);
    const screw = await run((d) => applyMove(d, { kind: 'add_screw' }));
    const thick = await run((d) => applyMove(d, { kind: 'thicker_board' }));
    expect(plain).toBeGreaterThan(0);
    expect(screw).toBeLessThan(plain * 0.8);
    expect(thick).toBeLessThan(plain * 0.8);
  }, 120_000);
  it('puts its screw just inboard of the connector, not through it, and names it so', async () => {
    const { demoDevice } = await import('../src/live/device/device');
    const { applyMove, moveLabel } = await import('../src/live/device/moves');
    const base = demoDevice();
    const usb = base.parts.find((p) => p.id === 'usb')!;
    const d = applyMove({ ...base, press: { xMm: 86, yMm: 40.5, newtons: 10, by: 'usb' } }, { kind: 'add_screw' });
    const s = d.screws[d.screws.length - 1];
    expect(s.xMm).toBeLessThan(usb.xMm);
    expect(s.yMm).toBeCloseTo(usb.yMm + usb.dMm / 2);
    expect(moveLabel('add_screw', d)).toBe('Add a screw by the connector');
    expect(moveLabel('add_screw', base)).toBe('Add a screw by the press');
  });
  it('asks about the cable, not a thumb, and offers both fixes by name', async () => {
    const { gestureAsk } = await import('../src/live/device/gestures');
    const { demoDevice } = await import('../src/live/device/device');
    const { caption, ask } = gestureAsk({ kind: 'plug', id: 'usb', newtons: 10 }, demoDevice(), 'flex');
    expect(caption).toBe('Plugged in a USB cable: it pushes the port, 10 N');
    expect(ask).toMatch(/USB cable/);
    expect(ask).toMatch(/screw by the connector or a thicker board/);
    expect(ask).not.toMatch(/thumb/i);
  });
});
