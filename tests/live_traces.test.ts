import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim, type Device } from '../src/live/device/device';
import { controlPath, grabBend, nearestTrace, routeLeg, traceConductance, traceLengthMm, tracePath } from '../src/live/device/traces';
import { K_COPPER } from '../src/live/physics/thermal';

// Still air (no flow steps) keeps the heat runs quick; the traces' effect is in the board's conduction either way.
const settle = (d: Device, press = false) => {
  const s = new DeviceSim(press ? { ...d, inletMps: 0, press: { xMm: 50, yMm: 30, newtons: 20 } } : { ...d, inletMps: 0 });
  for (let i = 0; i < (press ? 2 : 100); i++) s.tick(0, 60);
  return s.readings();
};

describe('traces the physics reads', () => {
  it('the power traces carry heat off the regulator, and a wider one carries more', () => {
    const d = demoDevice();
    const with_ = settle(d).partTempC.reg, without = settle({ ...d, traces: [] }).partTempC.reg;
    const wide = structuredClone(d);
    wide.traces!.find((t) => t.id === 'bat-reg')!.wMm = 3;
    expect(with_).toBeLessThan(without - 0.5);
    expect(settle(wide).partTempC.reg).toBeLessThan(with_ - 0.3);
  });
  it('the extra conductance is k t w / d along the path and zero off it', () => {
    const d = demoDevice();
    const g = traceConductance(d, 90, 56, 1)!;
    const usb = d.traces!.find((t) => t.id === 'usb-reg')!;
    const [a, b] = tracePath(d, usb)!;
    const mid = [Math.floor((a[0] + b[0]) / 2), Math.floor((a[1] + b[1]) / 2)];
    expect(g[mid[1] * 90 + mid[0]]).toBeCloseTo(K_COPPER * 0.035e-3 * 1.0, 6);
    expect(g[2 * 90 + 2]).toBe(0);
  });
  it('traces follow a moved part, and the bend solve reports strain along each one', () => {
    const d = demoDevice();
    const before = traceLengthMm(d, d.traces![1]);
    const moved = { ...d, parts: d.parts.map((p) => (p.id === 'reg' ? { ...p, yMm: p.yMm + 10 } : p)) };
    expect(traceLengthMm(moved, moved.traces![1])).not.toBeCloseTo(before, 1);
    const r = settle(d, true);
    for (const t of d.traces!) expect(r.traceStrainMicro[t.id]).toBeGreaterThan(0);
    expect(Math.max(...Object.values(r.traceStrainMicro))).toBeLessThanOrEqual(r.maxStrainMicro + 1e-3);
  });
  it('grabbing a trace finds it, takes a bend nearby or adds one where grabbed', () => {
    const d = demoDevice();
    const t = d.traces!.find((x) => x.id === 'usb-reg')!;
    const [a, b] = tracePath(d, t)!;
    expect(controlPath(d, t)!).toHaveLength(2);
    const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
    const hit = nearestTrace(d, x, y + 0.4, 1.2)!;
    expect(hit.id).toBe('usb-reg');
    expect(grabBend(d, hit.id, hit.seg, x, y)).toBe(0);
    expect(t.bends).toHaveLength(1);
    expect(grabBend(d, hit.id, 0, x + 1, y)).toBe(0); // next to the new bend: takes it
    expect(t.bends).toHaveLength(1);
    expect(nearestTrace(d, 2, 2, 1.2)).toBeNull();
  });
  it('copper runs straight or at 45°, never at other angles', () => {
    const d = demoDevice();
    for (const t of d.traces!) {
      const p = tracePath(d, t)!;
      for (let i = 0; i + 1 < p.length; i++) {
        const deg = (Math.atan2(p[i + 1][1] - p[i][1], p[i + 1][0] - p[i][0]) * 180) / Math.PI;
        expect(Math.abs(((deg % 45) + 45) % 45 - 22.5)).toBeGreaterThan(22.5 - 0.5);
      }
    }
    expect(routeLeg([0, 0], [10, 4])).toEqual([[0, 0], [6, 0], [10, 4]]);
    expect(routeLeg([0, 0], [3, 3])).toEqual([[0, 0], [3, 3]]);
  });
});

describe('routing never makes a hairpin', () => {
  const interior = (p: Array<[number, number]>) => {
    const out: number[] = [];
    for (let i = 1; i + 1 < p.length; i++) {
      const ux = p[i - 1][0] - p[i][0], uy = p[i - 1][1] - p[i][1], vx = p[i + 1][0] - p[i][0], vy = p[i + 1][1] - p[i][1];
      out.push((Math.acos((ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy))) * 180) / Math.PI);
    }
    return out;
  };
  const check = (p: Array<[number, number]>) => {
    for (let i = 0; i + 1 < p.length; i++) {
      const deg = (Math.atan2(p[i + 1][1] - p[i][1], p[i + 1][0] - p[i][0]) * 180) / Math.PI;
      expect(Math.abs(((deg % 45) + 45) % 45 - 22.5)).toBeGreaterThan(22.5 - 0.5);
    }
    for (const a of interior(p)) expect(a).toBeGreaterThanOrEqual(90 - 0.01);
  };
  it('the demo traces dragged to several spots keep every interior angle at 90° or more', () => {
    const spots: Array<[number, number]> = [[46, 44], [46, 30], [40, 40], [60, 20], [50, 50], [30, 44], [56, 36.5], [20, 15], [70, 45], [45, 33]];
    for (const id of ['reg-mcu', 'bat-reg', 'usb-reg', 'feed']) {
      for (const [x, y] of spots) {
        const d = demoDevice();
        const t = d.traces!.find((q) => q.id === id)!;
        t.bends = [[x, y]];
        try { check(tracePath(d, t)!); } catch (e) { throw new Error(`${id} ${x},${y} ${JSON.stringify(controlPath(d, t))} ${JSON.stringify(tracePath(d, t))}`); }
      }
    }
  });
  it('reg-mcu dragged to (46, 44) does not double back', () => {
    const d = demoDevice();
    const t = d.traces!.find((q) => q.id === 'reg-mcu')!;
    t.bends = [[46, 44]];
    const p = tracePath(d, t)!;
    check(p);
    expect(p[Math.floor(p.length / 2)]).toBeDefined();
  });
});
