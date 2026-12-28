import { describe, expect, it } from 'vitest';
import { addSolid, boxSetup, startFlow, stepFlow } from '../src/live/physics/airflow';
import { outletHeatW, startAirHeat, sweepAirHeat, type AirHeatGrid } from '../src/live/physics/air_heat';
import { airCellMm, caseAirC, DeviceSim, demoDevice, type Device } from '../src/live/device/device';
import { applyMove } from '../src/live/device/moves';
import { importKicad } from '../src/live/device/kicad';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * A straight channel (inlet and outlet full height) at 1 m/s, a hot board patch in the middle, and optionally a part
 * standing in the air over the patch: the air's velocity comes from the lattice Boltzmann solve itself.
 */
function channel(withBlock: boolean) {
  const nx = 60, ny = 20;
  const setup = boxSetup(nx, ny, 1, [1, ny - 1], [1, ny - 1], 0.05, 0.6);
  if (withBlock) addSolid(setup, 20, 8, 24, 12);
  const flow = startFlow(setup);
  stepFlow(flow, 6000);
  const grid: AirHeatGrid = { nx, ny, dM: 1e-3, layerM: 9e-3, solid: setup.solid, inlet: setup.inlet, outlet: setup.outlet };
  const ux = Float32Array.from(flow.ux, (v) => v / 0.05), uy = Float32Array.from(flow.uy, (v) => v / 0.05);
  // A board patch at 60 °C under the middle, film coefficient 20 W/(m²·K), one board cell per air cell.
  const board = new Float32Array(nx * ny).fill(NaN), h = new Float32Array(nx * ny), g = new Float32Array(nx * ny), gT = new Float32Array(nx * ny);
  for (let j = 5; j < 15; j++) for (let i = 15; i < 30; i++) { const k = j * nx + i; board[k] = 60; h[k] = 20; g[k] = 20e-6; gT[k] = 20e-6 * 60; }
  return { grid, ux, uy, board, h, g, gT };
}

describe('air carries heat (air_heat.ts)', () => {
  it.each([false, true])('heat the board gives the air leaves through the outlet (part in the stream: %s)', (withBlock) => {
    const c = channel(withBlock);
    const s = startAirHeat(c.grid, 25);
    sweepAirHeat(s, c.ux, c.uy, c.g, c.gT, 25, 400);
    // Each cell's board heat goes to the air of its owners (itself if open, its part's outline if solid), shared evenly.
    let inW = 0;
    const { start, cells } = s.owners;
    for (let k = 0; k < c.board.length; k++) {
      if (Number.isNaN(c.board[k])) continue;
      const m = start[k + 1] - start[k];
      for (let q = start[k]; q < start[k + 1]; q++) inW += (c.h[k] * 1e-6 * (c.board[k] - s.t[cells[q]])) / m;
    }
    expect(inW).toBeGreaterThan(0);
        // The scheme is conservative, so only unconverged sweeps and float rounding are left.
    expect(Math.abs(outletHeatW(s, c.ux, 25) - inW) / inW).toBeLessThan(0.005);
  });

  it('air stays between the room and the hottest board (no overshoot, no cold spots)', () => {
    const c = channel(true);
    const s = startAirHeat(c.grid, 25);
    sweepAirHeat(s, c.ux, c.uy, c.g, c.gT, 25, 400);
    for (const t of s.t) { expect(t).toBeGreaterThanOrEqual(25 - 1e-4); expect(t).toBeLessThanOrEqual(60 + 1e-4); }
  });

  it('air warms downstream of the hot patch, not upstream', () => {
    const c = channel(false);
    const s = startAirHeat(c.grid, 25);
    sweepAirHeat(s, c.ux, c.uy, c.g, c.gT, 25, 400);
    expect(s.t[10 * 60 + 10]).toBeCloseTo(25, 3);
    expect(s.t[10 * 60 + 45]).toBeGreaterThan(25.5);
  });
});

describe('board and air together keep the books', () => {
  // A board size whose 1 mm cells do not nest in the air grid's (air cells 0.82 mm, case margin 6.5 mm): what the
  // parts dissipate must leave through the underside to the room or through the outlet with the air.
  it.each([
    ['demo board', (d: Device) => d],
    ['30 x 20 board, 6.5 mm margin', (d: Device) => ({ ...d, board: { ...d.board, lengthMm: 30, widthMm: 20 }, caseMarginMm: 6.5, traces: [], hasAntenna: false,
      parts: [{ id: 'reg', kind: 'regulator', label: 'Regulator', xMm: 12, yMm: 8, wMm: 6, dMm: 5, heightMm: 2.5, watts: 1 }], inlet: { yMm: 10, openMm: 10 }, outlet: { yMm: 10, openMm: 10 } } as Device)],
  ])('%s: watts in = underside loss + heat out of the outlet (within 0.5%)', (_name, shape) => {
    const d = shape(applyMove(demoDevice(), { kind: 'fan' } as never) as Device);
    const sim = new DeviceSim(d);
    for (let n = 0; n < 1500; n++) sim.tick(20, 40);
    const s = sim as unknown as { thermal: { grid: { nx: number; ny: number; dMm: number; t: Float32Array } }; airHeat: Parameters<typeof outletHeatW>[0]; flow: { ux: Float32Array; setup: { uIn: number } } };
    const g = s.thermal.grid, area = (g.dMm * 1e-3) ** 2;
    let underside = 0;
    for (const t of g.t) underside += 6 * area * (t - d.airC);
    const ux = Float32Array.from(s.flow.ux, (v) => (v * d.inletMps) / s.flow.setup.uIn);
    const watts = d.parts.reduce((w, p) => w + p.watts, 0);
    expect(Math.abs(underside + outletHeatW(s.airHeat, ux, d.airC) - watts) / watts).toBeLessThan(0.005);
  }, 60000);
});

describe('a tall part in the fan stream (the Live airflow beat)', () => {
  const fan = applyMove(demoDevice(), { kind: 'fan' } as never) as Device;
  // The battery moved from the outlet end into the fan's stream, just upstream of the regulator (the hottest part).
  const blocked: Device = { ...fan, parts: fan.parts.map((p) => (p.id === 'bat' ? { ...p, xMm: 36, yMm: 31 } : p)) };
  const settle = (d: Device) => { const sim = new DeviceSim(d); for (let n = 0; n < 300; n++) sim.tick(20, 30); return sim; };
  /** Mean air speed and temperature over the board region just behind the battery's new spot (x 57-80, y 33-50 mm). */
  const wake = (sim: DeviceSim) => {
    const a = sim.fields().air;
    let v = 0, t = 0, n = 0;
    for (let j = 0; j < a.ny; j++) for (let i = 0; i < a.nx; i++) {
      const x = a.originMm[0] + (i + 0.5) * a.dMm, y = a.originMm[1] + (j + 0.5) * a.dMm, k = j * a.nx + i;
      if (x < 57 || x > 80 || y < 33 || y > 50 || a.solid[k]) continue;
      v += a.speed[k]; t += a.tempC[k]; n++;
    }
    return { v: v / n, t: t / n };
  };

  it('slows the air behind it, warms that air, and warms the regulator in its shadow', () => {
    const free = settle(fan), shade = settle(blocked);
    const w0 = wake(free), w1 = wake(shade);
    expect(w1.v).toBeLessThan(0.6 * w0.v);
    expect(w1.t).toBeGreaterThan(w0.t);
    expect(shade.readings().partTempC.reg).toBeGreaterThan(free.readings().partTempC.reg + 1);
  }, 60000);

  it('the wake has mostly formed 2 s after the move at the Air lens frame rate (6 flow steps, 12 heat sweeps a frame)', () => {
    const sim = settle(fan), before = wake(sim).v;
    sim.set(blocked);
    for (let frame = 0; frame < 120; frame++) sim.tick(6, 12);
    const at2s = wake(sim).v, settled = wake(settle(blocked)).v;
    expect((before - at2s) / (before - settled)).toBeGreaterThan(0.8);
  }, 60000);

  it('the demo case gets 2 mm air cells; a small board gets finer ones', () => {
    expect(airCellMm(demoDevice())).toBeCloseTo(2, 6);
    expect(airCellMm({ ...demoDevice(), board: { ...demoDevice().board, lengthMm: 20 } })).toBeLessThan(1);
  });

  it('with the vents shut the board sees the sealed case\'s air, one temperature warmed by its own heat through the skin', () => {
    const shut = { ...demoDevice(), inlet: null, outlet: null };
    const sim = new DeviceSim(shut);
    for (let n = 0; n < 5; n++) sim.tick();
    const insideC = caseAirC(shut);
    expect(insideC).toBeGreaterThan(shut.airC);
    expect(sim.fields().air.tempC.every((t) => Math.abs(t - insideC) < 1e-4)).toBe(true);
  });
});

describe('dropping a KiCad board onto a running fan', () => {
  // The flow settles for hundreds of steps after a new board lands; while it does, a cell can take in more air than it
  // passes on. On pic_programmer that once grew the air to 4e9 °C within a second (Dec 11 2026).
  const dir = new URL('./fixtures/live/kicad/', import.meta.url);
  const boards = readdirSync(dir).filter((f) => f.endsWith('.kicad_pcb')).sort();
  it.each(boards)('%s: air stays between the room and the hottest board on every frame', (file) => {
    const fan = applyMove(demoDevice(), { kind: 'fan' } as never) as Device;
    const sim = new DeviceSim(fan);
    for (let n = 0; n < 30; n++) sim.tick(6, 12);
    const d = importKicad(readFileSync(new URL(file, dir), 'utf8'), fan).device;
    sim.set(d);
    const boardMax = () => { let hi = d.airC; for (const t of sim.fields().board.tempC) hi = Math.max(hi, t); return hi; };
    for (let frame = 0; frame < 150; frame++) {
      // The air is held under the board as it stood when the tick began (the board then relaxes): bound by both.
      const before = boardMax();
      sim.tick(6, 12);
      const f = sim.fields(), boardHi = Math.max(before, boardMax());
      for (let k = 0; k < f.air.tempC.length; k++) {
        if (f.air.solid[k]) continue;
        expect(f.air.tempC[k]).toBeGreaterThanOrEqual(d.airC - 1e-3);
        expect(f.air.tempC[k]).toBeLessThanOrEqual(boardHi + 1e-3);
      }
      expect(Number.isFinite(sim.readings().hottest.c)).toBe(true);
      expect(sim.readings().hottest.c).toBeLessThan(1000);
    }
  }, 120000);
});
