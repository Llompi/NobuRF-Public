import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim } from '../src/live/device/device';
import { importKicad } from '../src/live/device/kicad';

// Eight boards from KiCad's demos folder (CC BY-SA 4.0, see fixtures/live/kicad/SOURCES.md).
const dir = new URL('./fixtures/live/kicad/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.kicad_pcb')).sort();
const load = (file: string) => importKicad(readFileSync(new URL(file, dir), 'utf8'), demoDevice()).device;

describe('KiCad corpus import', () => {
  it('has the eight demo boards', () => expect(files).toHaveLength(8));

  it.each(files)('%s: a board of sane size, parts on it', (file) => {
    const d = load(file);
    const { lengthMm: L, widthMm: W } = d.board;
    expect(L).toBeGreaterThan(0);
    expect(L).toBeLessThan(500);
    expect(W).toBeGreaterThan(0);
    expect(W).toBeLessThan(500);
    for (const p of d.parts) {
      if (p.kind === 'connector') {
        // Edge-mount connectors (the D-subs on pic_programmer and sonde_xilinx) overhang the edge by design; they must still touch the board.
        expect(p.xMm < L && p.xMm + p.wMm > 0 && p.yMm < W && p.yMm + p.dMm > 0, `${p.id} misses the board`).toBe(true);
      } else {
        expect(p.xMm, p.id).toBeGreaterThanOrEqual(-2);
        expect(p.yMm, p.id).toBeGreaterThanOrEqual(-2);
        expect(p.xMm + p.wMm, p.id).toBeLessThanOrEqual(L + 2);
        expect(p.yMm + p.dMm, p.id).toBeLessThanOrEqual(W + 2);
      }
    }
  });

  const finiteAfterTicks = (file: string) => {
    const sim = new DeviceSim(load(file));
    for (let i = 0; i < 20; i++) sim.tick();
    const r = sim.readings();
    for (const [k, v] of Object.entries({ ...r.partTempC, hottestC: r.hottest.c, hottestX: r.hottest.xMm, hottestY: r.hottest.yMm, strain: r.maxStrainMicro, deflect: r.maxDeflectMm, air: r.airPeakMps })) {
      expect(Number.isFinite(v), k).toBe(true);
    }
  };
  // On sonde_xilinx the edge-mount D-sub J1 (y -5.7..48.4 mm) stands across the inlet vent, leaving the fan a gap a
  // few mm wide: on the case's default 1.8 mm air cells the flow breaks down there, and DeviceSim must halve its cells.
  const BLOCKED_INLET = 'sonde_xilinx.kicad_pcb';
  it.each(files.filter((f) => f !== BLOCKED_INLET))('%s: 20 ticks of the live sim give finite readings', finiteAfterTicks, 60000);
  it(`${BLOCKED_INLET}: 20 ticks of the live sim give finite readings with an edge connector across the inlet`, () => finiteAfterTicks(BLOCKED_INLET), 60000);
});
