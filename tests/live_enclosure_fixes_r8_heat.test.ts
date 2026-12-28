/**
 * Live 0.3.1 enclosures, fix round 8, part B (heat): one check (or more) per item of
 * docs/research/live-enclosure/FIX-BRIEF-8.md this part fixed (P2-1, P3-2, P3-5), each failing on b4d113e and passing
 * after its fix. The cases are plain hollow boxes of cuboids round the board, 8 mm of air round it, with slots cut
 * through the side walls, built the way the frozen acceptance file builds them: never numbers tuned to pass. Case files
 * here are z-up STL in mm, centered on the board. Some checks read the sim's sealed twin from its private fields, since
 * the floor is defined on it.
 */
import { describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { DeviceSim, demoDevice, NEW_FAN, type Device, type DeviceReadings } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { applyMove } from '../src/live/device/moves';
import * as thermal from '../src/live/physics/thermal';
import type { ThermalBoard, ThermalGrid } from '../src/live/physics/thermal';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];
// This round's names, read loosely so a name missing on b4d113e fails its own test rather than the whole file.
const api = device as unknown as {
  withFan: (d: Device, fan: object | null) => Device;
  sealedReadingNote: (d: Device, r: DeviceReadings) => string;
  airInWords: (d: Device, r?: DeviceReadings | null) => string;
};
const relaxTimeConstantSweeps = (thermal as unknown as { relaxTimeConstantSweeps?: (g: ThermalGrid, b: ThermalBoard, h: number) => number }).relaxTimeConstantSweeps;
type Readings = DeviceReadings & { partsHeldAtSealed?: string[]; flowGaveUp?: boolean };
/** The sim's private sealed twin and its settled flag. */
type SimInside = {
  sealedTwin: { board: ThermalBoard; grid: ThermalGrid } | null;
  sealedTwinSettled: boolean;
  flowGaveUp: boolean;
  partMaxima: (g: ThermalGrid) => Record<string, number>;
};
const inside = (sim: DeviceSim) => sim as unknown as SimInside;

/** Closed cuboids as one ASCII STL (the frozen acceptance file's writer). */
function stl(name: string, boxes: Box[]): File {
  const tri = (a: number[], b: number[], c: number[]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`;
  const facets: string[] = [];
  for (const [x0, y0, z0, x1, y1, z1] of boxes) {
    const p = (i: number, j: number, k: number) => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
    const quads = [[p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
      [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]];
    for (const [a, b, c, d] of quads) facets.push(tri(a, b, c), tri(a, c, d));
  }
  return new File([`solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`], `${name}.stl`);
}

/** A slot through one side wall, from..to along it (file mm), over the wall's whole height. */
interface Slot { wall: Wall; from: number; to: number }

/** A hollow case with ix by iy of inside half size (mm), walls, floor and lid 2 mm, 18.5 mm tall, slots cut through. */
function hollowCase(ix: number, iy: number, slots: Slot[]): Box[] {
  const h = 18.5, t = 2, ox = ix + t, oy = iy + t;
  const boxes: Box[] = [[-ox, -oy, 0, ox, oy, t], [-ox, -oy, h - t, ox, oy, h]];
  for (const wall of ['xMin', 'xMax', 'yMin', 'yMax'] as Wall[]) {
    const run = wall === 'xMin' || wall === 'xMax' ? [-oy, oy] : [-ix, ix];
    const make = (a0: number, a1: number): Box => (wall === 'xMin' ? [-ox, a0, t, -ix, a1, h - t] : wall === 'xMax' ? [ix, a0, t, ox, a1, h - t]
      : wall === 'yMin' ? [a0, -oy, t, a1, -iy, h - t] : [a0, iy, t, a1, oy, h - t]);
    let at = run[0];
    for (const s of slots.filter((o) => o.wall === wall).sort((a, b) => a.from - b.from)) { boxes.push(make(at, s.from)); at = s.to; }
    boxes.push(make(at, run[1]));
  }
  return boxes;
}

const demoBoard = (): Device => ({ ...demoDevice(), fan: null });
/** The demo board in a case with 8 mm of air round it and these slots. */
async function demoCase(name: string, slots: Slot[]): Promise<Device> {
  const board = demoBoard();
  const r = await importMesh(stl(name, hollowCase(board.board.lengthMm / 2 + 8, board.board.widthMm / 2 + 8, slots)), board);
  expect(device.surroundingsOf(r.device), `${name}: ${r.notes.join(' ')}`).toBe('own_case');
  return r.device;
}
const SEALED: Slot[] = [];
/** A 20 mm slot centered in each end wall, and one in the front wall: the draft holds every demo reading at sealed. */
const THREE_SLOTS: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }, { wall: 'yMin', from: -10, to: 10 }];
const TWO_ENDS: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }];

const run = (sim: DeviceSim, ticks: number, flowSteps: number, heatSweeps: number) => { for (let n = 0; n < ticks; n++) sim.tick(flowSteps, heatSweeps); return sim; };

describe('Fix round 8, heat: the sealed twin runs long enough after a change for it to spread', () => {
  // Each change only moves heat about on the board (copper, thickness): the parts' watts are the same, so the twin's
  // books close from the first tick. At 4 heat sweeps a tick (the app's rate on a big board or a slow phone) and at the
  // tests' 40, the twin must not count as settled until the change has spread, and must then match a fresh solve.
  for (const [kind, flowSteps, heatSweeps] of [['copper_pour', 2, 4], ['thicker_board', 2, 4], ['thicker_board', 20, 40]] as const) {
    it(`P2-1 after ${kind} at ${heatSweeps} sweeps a tick the twin settles on the new board, and no reading is above the same case truly sealed`, async () => {
      const vented = await demoCase('three-slots', THREE_SLOTS);
      const changed = applyMove(vented, { kind } as never) as Device;
      const sim = run(new DeviceSim(vented), 800, 20, 40), s = inside(sim);
      expect(s.sealedTwinSettled, 'settled on the board before the change').toBe(true);
      sim.set(changed);
      const flags: boolean[] = [];
      for (let n = 0; n < 10; n++) { sim.tick(flowSteps, heatSweeps); flags.push(s.sealedTwinSettled); }
      expect(flags, 'not settled in the first ten ticks after the change').toEqual(Array(10).fill(false));
      let ticks = 0;
      while (!s.sealedTwinSettled && ticks < 20_000) { sim.tick(flowSteps, heatSweeps); ticks++; }
      expect(s.sealedTwinSettled, 'settles in the end').toBe(true);
      // A fresh twin on the changed board, from a cold start, run as long again past its own settling.
      const fresh = new DeviceSim(changed), f = inside(fresh);
      for (let n = 0; n < 5000 && !f.sealedTwinSettled; n++) fresh.tick(20, 40);
      expect(f.sealedTwinSettled, 'the fresh twin settles').toBe(true);
      run(fresh, 400, 20, 40);
      const twin = s.partMaxima(s.sealedTwin!.grid), freshTwin = f.partMaxima(f.sealedTwin!.grid);
      for (const [id, c] of Object.entries(freshTwin)) expect(Math.abs(twin[id] - c), `${id}: twin against a fresh sealed solve`).toBeLessThan(0.05);
      const trulySealed = run(new DeviceSim(applyMove(await demoCase('sealed', SEALED), { kind } as never) as Device), 1500, 20, 40).readings().partTempC;
      const shown = sim.readings().partTempC;
      for (const [id, c] of Object.entries(trulySealed)) expect(shown[id], `${id}: shown against the same case truly sealed`).toBeLessThanOrEqual(c + 0.01);
    }, 300_000);
  }

  it('P2-1 the time constant the twin waits on bounds how slowly the board really relaxes', () => {
    expect(relaxTimeConstantSweeps, 'thermal.relaxTimeConstantSweeps').toBeTypeOf('function');
    // The demo board on four copper layers, solved as the twin solves it: still films on both faces.
    const d = applyMove(demoBoard(), { kind: 'copper_pour' } as never) as Device;
    const board: ThermalBoard = { lengthMm: d.board.lengthMm, widthMm: d.board.widthMm, sheetConductanceWPerK: thermal.sheetConductance(d.board.thicknessMm, d.board.copperLayers), airC: 25 };
    const sources = d.parts.filter((p) => p.watts > 0).map((p) => ({ xMm: p.xMm, yMm: p.yMm, wMm: p.wMm, hMm: p.dMm, watts: p.watts }));
    const h = thermal.airFilmCoefficient(0, d.board.lengthMm) + 6;
    const steady = thermal.emptyGrid(board, 1);
    thermal.relax(steady, board, sources, h, 20_000);
    const grid = thermal.emptyGrid(board, 1);
    const errorAfter = (sweeps: number) => { thermal.relax(grid, board, sources, h, sweeps); return Math.max(...Array.from(grid.t, (t, k) => Math.abs(t - steady.t[k]))); };
    const early = errorAfter(400), late = errorAfter(400);
    const measured = 400 / Math.log(early / late);
    const bound = relaxTimeConstantSweeps!(grid, board, h);
    expect(bound, `bound ${bound.toFixed(0)} sweeps, measured ${measured.toFixed(0)}`).toBeGreaterThanOrEqual(measured);
    expect(bound, 'and not wildly above it').toBeLessThan(4 * measured);
  });
});

describe('Fix round 8, heat: the words on held readings', () => {
  it('P3-2 once the air solve gives up, the Live AI line names that and quotes no air speed', async () => {
    const d = api.withFan(await demoCase('two-ends', TWO_ENDS), { ...NEW_FAN, sizeMm: 30, blows: 'in', directionKnown: true, onOpening: 0 });
    const sim = new DeviceSim(d);
    // A breakdown at the finest cells and slowest lattice can't be made to order on a plain case, so the sim is put
    // where tick puts it then: given up.
    inside(sim).flowGaveUp = true;
    const r = run(sim, 50, 20, 40).readings() as Readings;
    expect(r.flowGaveUp).toBe(true);
    const line = api.airInWords(d, r);
    expect(line).not.toMatch(/m\/s/);
    expect(line).toBe('your case, the air solve gave up, every reading held at its value in the same case solved sealed (the real case is likely somewhat cooler)');
  }, 300_000);

  it('P3-5 the held note and the Live AI line say each part is held at its own sealed value, not at a case', async () => {
    const d = await demoCase('two-ends', TWO_ENDS);
    const held = (ids: string[]) => ({ partTempC: {}, sealedReadingShown: true, partsHeldAtSealed: ids }) as unknown as DeviceReadings;
    expect(api.sealedReadingNote(d, held(['reg', 'usb']))).toMatch(/the readings for Regulator and USB are held at their values in the same case solved sealed; the real case is likely somewhat cooler there\./);
    expect(api.sealedReadingNote(d, held(['reg']))).toMatch(/the reading for Regulator is held at its value in the same case solved sealed; the real case is likely somewhat cooler there\./);
    expect(api.airInWords(d, held(['reg', 'usb']))).toBe('your case, air in 0.30 m/s, readings for reg and usb held at their values in the same case solved sealed (the real case is likely somewhat cooler)');
    expect(api.airInWords(d, held(['reg']))).toBe('your case, air in 0.30 m/s, the reading for reg held at its value in the same case solved sealed (the real case is likely somewhat cooler)');
    expect(api.airInWords(d, held(d.parts.map((p) => p.id)))).toBe('your case, air in 0.30 m/s, every reading held at its value in the same case solved sealed (the real case is likely somewhat cooler)');
    for (const r of [held(['reg']), held(['reg', 'usb'])]) expect(api.sealedReadingNote(d, r) + api.airInWords(d, r)).not.toMatch(/held at the same case/);
  }, 300_000);
});
