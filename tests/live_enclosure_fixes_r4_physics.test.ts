/**
 * Live 0.3.1 enclosures, fix round 4, physics and state: one check (or more) per item of
 * docs/research/live-enclosure/FIX-BRIEF-4.md that Part C owns (b/P1-1, b/P1-2, b/P1-3, b/P2-1, c/P2-2, c/P2-4 and
 * the b/P3 items), each failing on 4bd9029 and passing after its fix. Cases are generic: hollow boxes built from
 * touching cuboids (the frozen acceptance file's generator), never numbers tuned to pass.
 * Case files here are z-up STL in mm, centered on the board: file x = board x − length/2, file y = board y − width/2.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { DeviceSim, demoDevice, fanFreeAirCfm, NEW_FAN, withSetting, withVenting, type Device } from '../src/live/device/device';
import { moveBlocked } from '../src/live/device/moves';
import { importMesh } from '../src/live/device/meshes';
import { buildDevice, emptyDesign } from '../src/live/device/formats/board_design';
import { runTool, snapshot, type AgentEnv } from '../src/live/agent/actions';
import { deviceStore } from '../src/live/device/state';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Opening = { wall: Wall; centerMm: number; widthMm: number };
type Surroundings = 'open_air' | 'starter_box' | 'own_case';
// The 0.3.1 names, and this round's, read loosely as the acceptance file reads them, so a name missing on 4bd9029
// fails its own test rather than the whole file.
const api = device as unknown as {
  surroundingsOf: (d: Device) => Surroundings;
  withSurroundings: (d: Device, s: Surroundings) => Device;
  caseOpenings: (d: Device) => Opening[];
  withFan: (d: Device, fan: object | null) => Device;
  airSpeedInMps: (d: Device) => number;
  fanShareOf: (d: Device) => number;
  fanOpeningNote: (d: Device) => string | null;
  surroundingsChange: (d: Device, s: Surroundings) => { device: Device; notes: string[] };
  openAirSunW?: (d: Device) => number;
};
const WALLS: Wall[] = ['xMin', 'xMax', 'yMin', 'yMax'];
const OPPOSITE: Record<Wall, Wall> = { xMin: 'xMax', xMax: 'xMin', yMin: 'yMax', yMax: 'yMin' };
const settle = (d: Device, ticks: number) => { const sim = new DeviceSim(d); for (let n = 0; n < ticks; n++) sim.tick(20, 40); return sim; };
const hottestPartC = (sim: DeviceSim) => Math.max(...Object.values(sim.readings().partTempC));
const openAirDemo = () => api.withSurroundings({ ...demoDevice(), fan: null }, 'open_air');
/** The case generator's wall thickness and height, mm. */
const t = 2, h = 18.5;

// ---- case files -------------------------------------------------------------------------------------------------

type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];
type Point = [number, number, number];

/** Triangles as one ASCII STL. */
function stlOf(name: string, triangles: Array<[Point, Point, Point]>): File {
  const facets = triangles.map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`);
  return new File([`solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`], `${name}.stl`);
}

/** A closed cuboid's twelve triangles, facing out. */
function cuboid([x0, y0, z0, x1, y1, z1]: Box): Array<[Point, Point, Point]> {
  const p = (i: number, j: number, k: number): Point => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
  const quads = [[p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]];
  return quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as Array<[Point, Point, Point]>);
}
const stl = (name: string, boxes: Box[]) => stlOf(name, boxes.flatMap(cuboid));

/** A slot through one wall from..to along it (file mm), over the wall's whole height or z0..z1. */
interface Slot { wall: Wall; from: number; to: number; z0?: number; z1?: number }

/**
 * A hollow case: inside 2·ix by 2·iy, walls t thick, h tall, floor and lid t thick, slots cut through its side walls
 * (each wall split into cuboids that touch, as many exported cases are), and any extra boxes inside.
 */
function hollowCase(name: string, o: { ix?: number; iy?: number; t?: number; h?: number; slots?: Slot[]; extra?: Box[] } = {}): File {
  const { ix = 51, iy = 34, t = 2, h = 18.5, slots = [], extra = [] } = o;
  const ox = ix + t, oy = iy + t;
  const boxes: Box[] = [[-ox, -oy, 0, ox, oy, t], [-ox, -oy, h - t, ox, oy, h], ...extra];
  for (const w of WALLS) {
    const run = w === 'xMin' || w === 'xMax' ? [-oy, oy] : [-ix, ix];
    const make = (a0: number, a1: number, z0: number, z1: number): Box => (w === 'xMin' ? [-ox, a0, z0, -ix, a1, z1] : w === 'xMax' ? [ix, a0, z0, ox, a1, z1]
      : w === 'yMin' ? [a0, -oy, z0, a1, -iy, z1] : [a0, iy, z0, a1, oy, z1]);
    let at = run[0];
    for (const c of slots.filter((s) => s.wall === w).sort((a, b) => a.from - b.from)) {
      boxes.push(make(at, c.from, t, h - t));
      // A slot over part of the wall's height leaves wall above and below it.
      if (c.z0 !== undefined && c.z0 > t) boxes.push(make(c.from, c.to, t, c.z0));
      if (c.z1 !== undefined && c.z1 < h - t) boxes.push(make(c.from, c.to, c.z1, h - t));
      at = c.to;
    }
    boxes.push(make(at, run[1], t, h - t));
  }
  return stl(name, boxes);
}

const ownCase = async (file: File, base: Device = { ...demoDevice(), fan: null }) => {
  const r = await importMesh(file, base);
  expect(api.surroundingsOf(r.device), r.notes.join(' ')).toBe('own_case');
  return r;
};
const openingOn = (d: Device, wall: Wall, centerMm?: number) => api.caseOpenings(d).findIndex((o) => o.wall === wall && (centerMm === undefined || Math.abs(o.centerMm - centerMm) < 2));

function agentEnv(): AgentEnv {
  return {
    point: async () => {}, pointEl: async () => false, click() {}, hold() {},
    frame: () => new Promise((r) => setTimeout(r, 16)), settle: async () => true, aborted: () => false,
    cardLanguage: () => 'root = Bench(...)', checkScreen: () => [], fixButton: () => null, lensButton: () => null, screenTitle: () => null,
  } as unknown as AgentEnv;
}

/** The mean and the fastest air speed over the board's outline, m/s, from the drawn air field. */
function airOverBoard(sim: DeviceSim, d: Device): { meanMps: number; peakMps: number } {
  const a = sim.fields().air;
  let sum = 0, n = 0, peak = 0;
  for (let j = 0; j < a.ny; j++) for (let i = 0; i < a.nx; i++) {
    const k = j * a.nx + i;
    if (a.solid[k]) continue;
    const x = a.originMm[0] + (i + 0.5) * a.dMm, y = a.originMm[1] + (j + 0.5) * a.dMm;
    if (x <= 0 || x >= d.board.lengthMm || y <= 0 || y >= d.board.widthMm) continue;
    sum += a.speed[k]; n++; peak = Math.max(peak, a.speed[k]);
  }
  return { meanMps: sum / n, peakMps: peak };
}

describe('Fix round 4, physics and state, P1', () => {
  beforeEach(() => deviceStore.reset());

  it('b/P1-1 in open air a fan drawing air toward it is a breeze in from the far edge: the same solve as blowing in from there', () => {
    // Per the ruling, drawing air toward the fan is room air coming in across the far edge at the same speed. The two
    // must be the same solve, so they agree to rounding after any number of ticks.
    for (const fromSide of WALLS) {
      const drawing = api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm: 25, blows: 'out', fromSide });
      const blowing = api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm: 25, blows: 'in', fromSide: OPPOSITE[fromSide] });
      expect(api.airSpeedInMps(drawing), fromSide).toBeCloseTo(api.airSpeedInMps(blowing), 9);
      const a = settle(drawing, 150).readings(), b = settle(blowing, 150).readings();
      for (const id of Object.keys(a.partTempC)) expect(a.partTempC[id], `${id}, drawing toward ${fromSide}`).toBeCloseTo(b.partTempC[id], 6);
    }
    // The note on a fan carried into open air says what the solve does with it.
    const { notes } = api.surroundingsChange(api.withFan(demoDevice(), { ...NEW_FAN, blows: 'out' }), 'open_air');
    expect(notes.join(' ')).toMatch(/draws room air .* coming in along the whole right edge/);
  }, 300_000);

  it('b/P1-1 a fan drawing air toward it settles in open air, at no more than its set speed over the board', () => {
    // From the far end of the board, where 4bd9029's outflow edge swung the flow every 1400 ticks or so.
    const d = api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm: 25, blows: 'out', fromSide: 'xMax' });
    const sim = new DeviceSim(d);
    for (let n = 0; n < 800; n++) sim.tick(20, 40);
    const at800 = hottestPartC(sim), air800 = airOverBoard(sim, d);
    for (let n = 0; n < 800; n++) sim.tick(20, 40);
    expect(Math.abs(hottestPartC(sim) - at800), 'the hottest part holds still from 800 to 1600 ticks').toBeLessThan(0.1);
    const air1600 = airOverBoard(sim, d);
    expect(Math.abs(air1600.meanMps - air800.meanMps) / air800.meanMps, 'the air over the board holds still').toBeLessThan(0.01);
    // Parts slow the breeze over the board; nowhere does the mean run faster than the breeze that comes in.
    expect(air1600.meanMps).toBeLessThanOrEqual(api.airSpeedInMps(d) * 1.001);
    const books = sim.heatBooks(), lost = Object.values(books.lossesW).reduce((sum, w) => sum + w, 0);
    expect(Math.abs(lost - books.partsW) / books.partsW, 'the heat books close').toBeLessThan(0.01);
  }, 300_000);

  it('b/P1-2 outside in the sun, the sun heats a board in open air through its top face, and the books and the agent say so', () => {
    expect(typeof api.openAirSunW, 'openAirSunW gives the sun the board takes in').toBe('function');
    const indoors = openAirDemo();
    // The same room air both ways, so only the sun differs.
    const sunny: Device = { ...withSetting(indoors, 'outdoors'), airC: indoors.airC };
    const boardM2 = (sunny.board.lengthMm * sunny.board.widthMm) * 1e-6;
    // The share the starter box takes for its lid (0.6), by the ruling.
    expect(api.openAirSunW!(sunny)).toBeCloseTo((sunny.sunWm2 ?? 0) * 0.6 * boardM2, 9);
    expect(api.openAirSunW!(indoors)).toBe(0);
    expect(api.openAirSunW!(api.withSurroundings(sunny, 'starter_box')), 'a case\'s lid takes the sun instead').toBe(0);
    const shade = settle(indoors, 1500), sun = settle(sunny, 1500);
    const riseShade = shade.readings().hottest.c - indoors.airC, riseSun = sun.readings().hottest.c - sunny.airC;
    // About 2.4 W of sun on top of 1.5 W of parts: well above the shade's rise.
    expect(riseSun, 'the sun raises the board over the room').toBeGreaterThan(1.3 * riseShade);
    const books = sun.heatBooks() as { partsW: number; sunW?: number; lossesW: Record<string, number> };
    const lost = Object.values(books.lossesW).reduce((sum, w) => sum + w, 0);
    expect(books.sunW).toBeCloseTo(api.openAirSunW!(sunny), 9);
    expect(Math.abs(lost - books.partsW - books.sunW!) / (books.partsW + books.sunW!), 'the sun is in the books').toBeLessThan(0.01);
    deviceStore.load(sunny, 'sunny open air', true);
    const c = snapshot().case as Record<string, unknown>;
    expect(c.sunTakenInByBoardW).toBeCloseTo(api.openAirSunW!(sunny), 2);
    expect(c.sunOnLidWm2, 'open air has no lid').toBeUndefined();
  }, 300_000);

  // A case whose right wall has a full-height slot and a window open only from 10 to 14 mm up: the window crosses the
  // air layer over the demo's 1.6 mm board, not over a 2.4 mm board (seated at the same height, so its layer is higher).
  const windowCase = (name: string) => hollowCase(name, {
    slots: [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -30, to: -14 }, { wall: 'xMax', from: 0, to: 20, z0: 10, z1: 14 }],
  });

  it('b/P1-3 a thicker board that loses the fan\'s opening moves the fan to the nearest opening left on that wall, and says so', async () => {
    const r = await ownCase(windowCase('window'));
    const windowIndex = api.caseOpenings(r.device).findIndex((o) => o.wall === 'xMax' && o.centerMm > 30);
    expect(windowIndex, 'the window is an opening over the 1.6 mm board').toBeGreaterThanOrEqual(0);
    const window = api.caseOpenings(r.device)[windowIndex];
    const fanned = api.withFan(r.device, { ...NEW_FAN, onOpening: windowIndex });
    deviceStore.load(fanned, 'window case with a fan');
    const said = await runTool('make_move', { move: 'thicker_board' }, agentEnv()) as { did: string };
    const now = deviceStore.get().device;
    expect(now.board.thicknessMm).toBe(2.4);
    expect(api.surroundingsOf(now)).toBe('own_case');
    const openings = api.caseOpenings(now);
    expect(openings.some((o) => Math.abs(o.centerMm - window.centerMm) < 2 && o.wall === 'xMax'), 'the window is gone over the 2.4 mm board').toBe(false);
    const on = openings[now.fan!.onOpening!];
    expect(on.wall, 'the fan stays on the right wall').toBe('xMax');
    expect(deviceStore.get().log[0].label).toMatch(/fan moves to its right 16 mm opening/);
    expect(said.did).toMatch(/fan moves to/);
    // Nothing the case panel or the agent reads throws on the new state, and the solve runs.
    expect(() => [api.fanShareOf(now), api.fanOpeningNote(now), api.airSpeedInMps(now), snapshot()]).not.toThrow();
    const sim = new DeviceSim(now);
    sim.tick(5, 5);
    expect(Number.isFinite(sim.readings().hottest.c)).toBe(true);
  }, 120_000);

  it('b/P1-3 a thicker board that loses the only opening on the fan\'s wall takes the fan off, with a note, never leaving it on a missing opening', async () => {
    // The reviewer's case: the right wall's only opening is the window.
    const r = await ownCase(hollowCase('window-only', { slots: [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10, z0: 10, z1: 14 }] }));
    expect(api.caseOpenings(r.device)).toHaveLength(2);
    deviceStore.load(api.withFan(r.device, { ...NEW_FAN, onOpening: openingOn(r.device, 'xMax') }), 'window-only with a fan');
    await runTool('make_move', { move: 'thicker_board' }, agentEnv());
    const now = deviceStore.get().device;
    expect(api.caseOpenings(now)).toHaveLength(1);
    expect(now.fan ?? null).toBeNull();
    expect(deviceStore.get().log[0].label).toMatch(/fan came off/);
    expect(() => [api.fanShareOf(now), api.fanOpeningNote(now), api.airSpeedInMps(now), snapshot()]).not.toThrow();
  }, 120_000);

  it('b/P1-3 a thicker board that finds a new opening ahead of the fan\'s keeps the fan on its own opening', async () => {
    // The left wall has a full-height slot, and a window from 14.2 mm up that only the 2.4 mm board's air layer crosses:
    // it comes ahead of the right wall's opening in the case's order.
    const r = await ownCase(hollowCase('new-window', { slots: [{ wall: 'xMin', from: -30, to: -10 }, { wall: 'xMin', from: 10, to: 30, z0: 14.2, z1: h - t }, { wall: 'xMax', from: -10, to: 10 }] }));
    expect(api.caseOpenings(r.device)).toHaveLength(2);
    deviceStore.load(api.withFan(r.device, { ...NEW_FAN, onOpening: openingOn(r.device, 'xMax') }), 'new-window with a fan');
    await runTool('make_move', { move: 'thicker_board' }, agentEnv());
    const now = deviceStore.get().device;
    expect(api.caseOpenings(now), 'the window opens over the 2.4 mm board').toHaveLength(3);
    expect(api.caseOpenings(now)[now.fan!.onOpening!].wall, 'the fan is still on the right wall\'s opening').toBe('xMax');
  }, 120_000);
});

describe('Fix round 4, physics and state, P2', () => {
  beforeEach(() => deviceStore.reset());

  it('b/P2-1 in your case a fan never reads hotter than no fan, and no fan never hotter than the case sealed, across far vent sizes', async () => {
    // A 60 mm slot on the left wall and a far slot on the right wall, from a narrow 4.5 mm vent to a 20 mm one.
    const sealed = (await ownCase(hollowCase('wide-only', { slots: [{ wall: 'xMin', from: -30, to: 30 }] }))).device;
    expect(api.caseOpenings(sealed)).toHaveLength(1);
    const sealedC = hottestPartC(settle(sealed, 900));
    for (const farMm of [4.5, 8, 20]) {
      const { device: d } = await ownCase(hollowCase(`far-${farMm}`, { slots: [{ wall: 'xMin', from: -30, to: 30 }, { wall: 'xMax', from: -farMm / 2, to: farMm / 2 }] }));
      expect(api.caseOpenings(d), `${farMm} mm far vent`).toHaveLength(2);
      const noFan = settle(d, 900).readings().partTempC;
      expect(Math.max(...Object.values(noFan)), `no fan, ${farMm} mm far vent, against the case sealed`).toBeLessThanOrEqual(sealedC + 0.05);
      for (const [on, blows] of [['xMin', 'in'], ['xMin', 'out'], ['xMax', 'in']] as const) {
        const fanned = api.withFan(d, { ...NEW_FAN, sizeMm: 25, blows, onOpening: openingOn(d, on) });
        const withFanC = settle(fanned, 900).readings().partTempC;
        for (const id of Object.keys(noFan)) expect(withFanC[id], `${id}: 25 mm fan on ${on} blowing ${blows}, ${farMm} mm far vent`).toBeLessThanOrEqual(noFan[id] + 0.05);
      }
    }
  }, 900_000);

  it('c/P2-2 a fan move in your case with fewer than two openings says why it can\'t be made', async () => {
    const r = await ownCase(hollowCase('one-slot', { slots: [{ wall: 'xMin', from: -10, to: 10 }] }));
    expect(moveBlocked(r.device, 'fan')).toMatch(/one side opening at board height, and a fan needs two/);
    deviceStore.load(r.device, 'one slot');
    const said = await runTool('make_move', { move: 'fan' }, agentEnv()).then((x) => JSON.stringify(x), (e: Error) => e.message);
    expect(said).toMatch(/a fan needs two/);
    expect(said).not.toMatch(/already made/);
  }, 60_000);

  it('c/P2-4 a new board the carried case is solid round goes to the starter box sized to it, as the refusal says', async () => {
    // A hollow case round the demo board with a solid block in its middle, standing floor to lid: the demo board's air
    // goes round it, but a 40 x 30 mm board sits wholly over it.
    const r = await ownCase(hollowCase('block', { slots: [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }], extra: [[-22, -17, t, 22, 17, h - t]] }));
    const small = buildDevice({ ...emptyDesign('KiCad board'), outline: { x0: 0, y0: 0, x1: 40, y1: 30 } }, r.device);
    expect(api.surroundingsOf(small.device)).toBe('starter_box');
    expect(small.device.enclosure?.label).toBe('block');
    expect(small.report.skipped.join(' ')).toMatch(/solid at board height.*starter box sized to it/);
  }, 60_000);
});

describe('Fix round 4, physics and state, P3', () => {
  beforeEach(() => deviceStore.reset());

  it('b/P3 the agent reports an open-air fan\'s breeze, not an in-case flow', () => {
    const d = api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm: 40, fromSide: 'xMin' });
    deviceStore.load(d, 'open air fan', true);
    const fan = (snapshot().case as unknown as { fan: Record<string, number | undefined> }).fan;
    expect(fan.thisCaseCfm, 'no case holds an open-air fan back').toBeUndefined();
    expect(fan.inCaseCfm).toBeUndefined();
    // The breeze over the edge times the air layer: here the fan's face holds it back below its free-air rating.
    expect(fan.breezeCfm).toBeGreaterThan(0);
    expect(fan.breezeCfm).toBeLessThanOrEqual(fanFreeAirCfm(40) + 0.05);
  });

  it('b/P3 sealing the starter box takes its fan off with a note', async () => {
    deviceStore.load(api.withFan(withVenting(demoDevice(), 'vents'), NEW_FAN), 'vented box with a fan', true);
    const said = await runTool('set_case', { venting: 'sealed' }, agentEnv()) as { did: string };
    expect(deviceStore.get().device.fan ?? null).toBeNull();
    expect(said.did).toMatch(/fan came off/);
    expect(deviceStore.get().log[0].label).toMatch(/fan came off/);
  });

  it('b/P3 a fan on the front or back keeps its side through the starter box and back', async () => {
    for (const side of ['yMin', 'yMax'] as const) {
      const open = api.withFan(openAirDemo(), { ...NEW_FAN, fromSide: side });
      const back = api.withSurroundings(api.withSurroundings(open, 'starter_box'), 'open_air');
      expect(back.fan?.fromSide, `open air from ${side}, to the starter box and back`).toBe(side);
    }
    const r = await ownCase(hollowCase('four', { slots: WALLS.map((wall) => ({ wall, from: -10, to: 10 })) }));
    for (const side of ['yMin', 'yMax'] as const) {
      const cased = api.withFan(r.device, { ...NEW_FAN, onOpening: openingOn(r.device, side) });
      const back = api.withSurroundings(api.withSurroundings(cased, 'starter_box'), 'own_case');
      expect(api.caseOpenings(back)[back.fan!.onOpening!].wall, `your case's ${side} opening, to the starter box and back`).toBe(side);
    }
  }, 60_000);
});
