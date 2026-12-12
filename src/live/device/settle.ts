/**
 * When the live solves have settled after a change: three fresh readings in a
 * row agree (hottest spot within 0.5 °C, peak strain within 2 %, air within
 * 0.15 m/s). Counts readings as they arrive, not clock ticks, so a slow GPU
 * waits longer instead of reporting early.
 */
import { deviceStore } from './state';

/** Resolves true once settled, or false after maxMs. */
export function settled(maxMs = 6000): Promise<boolean> {
  return new Promise((resolve) => {
    const seen: Array<{ c: number; s: number; a: number }> = [];
    let last = deviceStore.get().readings;
    const done = (ok: boolean) => { off(); clearTimeout(timer); resolve(ok); };
    const off = deviceStore.subscribe(() => {
      const r = deviceStore.get().readings;
      if (!r || r === last) return;
      last = r;
      seen.push({ c: r.hottest.c, s: r.maxStrainMicro, a: r.airPeakMps });
      const k = seen.slice(-3);
      if (k.length === 3 && k.every((x) => Math.abs(x.c - k[2].c) < 0.5 && Math.abs(x.s - k[2].s) <= Math.max(10, k[2].s * 0.02) && Math.abs(x.a - k[2].a) < 0.15)) done(true);
    });
    const timer = setTimeout(() => done(false), maxMs);
  });
}
