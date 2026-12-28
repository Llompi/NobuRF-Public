/**
 * Live 0.3.1 enclosures, fix round 7, part B (heat): one check (or more) per item of
 * docs/research/live-enclosure/FIX-BRIEF-7.md this part fixed (P2-1, P2-2, P3-3 to P3-6, and the heat half of P3-7),
 * each failing on 7787652 and passing after its fix. The cases are plain hollow boxes of cuboids round the board, built
 * the way the frozen acceptance file builds them, 8 mm of air round the board, with slots cut through the side walls:
 * never numbers tuned to pass. Case files here are z-up STL in mm, centered on the board. Some checks read the sim's
 * two solves (the moving one and the sealed twin) from its private fields, since the floor is defined on them.
 */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { DeviceSim, demoDevice, NEW_FAN, type Device, type DeviceReadings } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { CaseAirPicks } from '../src/live/device/case_air';
import { snapshot } from '../src/live/agent/actions';
import { deviceStore, heldReadings } from '../src/live/device/state';
import type { ThermalGrid } from '../src/live/physics/thermal';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];
// This round's names, read loosely so a name missing on 7787652 fails its own test rather than the whole file.
const api = device as unknown as {
  caseOpenings: (d: Device) => Array<{ wall: Wall; centerMm: number; widthMm: number }>;
  withFan: (d: Device, fan: object | null) => Device;
  sealedReadingNote: (d: Device, r: DeviceReadings) => string;
  airInWords: (d: Device, r?: DeviceReadings | null) => string;
};
type Readings = DeviceReadings & { partsHeldAtSealed?: string[]; flowGaveUp?: boolean };
/** The sim's private solves: the moving board, the sealed twin, and the twin's settled flag. */
type SimInside = {
  thermal: { grid: ThermalGrid };
  sealedTwin: { grid: ThermalGrid } | null;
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
/** A 20 mm slot centered in each end wall, and one in the front wall: the draft takes the near front slot. */
const THREE_SLOTS: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }, { wall: 'yMin', from: -10, to: 10 }];
/**
 * A 20 mm slot in the middle of the front wall and one in the back: the draft runs across the board, cooling the part
 * near the front slot's way in below the same case sealed but leaving the parts beyond it hotter (a mixed case).
 */
const FRONT_AND_BACK: Slot[] = [{ wall: 'yMin', from: -10, to: 10 }, { wall: 'yMax', from: -10, to: 10 }];
const TWO_ENDS: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }];

const settle = (d: Device, ticks: number) => { const sim = new DeviceSim(d); for (let n = 0; n < ticks; n++) sim.tick(20, 40); return sim; };
const openingOn = (d: Device, wall: Wall) => api.caseOpenings(d).findIndex((o) => o.wall === wall);

/** The case panel as it renders for the device in the store, after the store's sim has run ticks. */
function panelAfter(d: Device, ticks: number): string {
  deviceStore.load(d, 'panel');
  for (let n = 0; n < ticks; n++) deviceStore.sim.tick(20, 40);
  deviceStore.ticked(true);
  return renderToString(createElement(CaseAirPicks)).replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'");
}

describe('Fix round 7, heat: the sealed floor holds each reading, not the whole board', () => {
  beforeEach(() => deviceStore.reset());

  it('P2-1 each part reads the cooler of its moving and sealed reading, so a part that really cools keeps its moving one', async () => {
    const sim = settle(await demoCase('front-and-back', FRONT_AND_BACK), 400);
    const s = inside(sim), r = sim.readings() as Readings;
    expect(s.sealedTwin, 'the sealed twin runs beside the moving solve').not.toBeNull();
    const moving = s.partMaxima(s.thermal.grid), sealed = s.partMaxima(s.sealedTwin!.grid);
    const cools = Object.keys(moving).filter((id) => moving[id] < sealed[id]), hotter = Object.keys(moving).filter((id) => moving[id] > sealed[id]);
    expect(cools.length, 'some part cools below the case sealed').toBeGreaterThan(0);
    expect(hotter.length, 'some part reads hotter moving than sealed').toBeGreaterThan(0);
    for (const id of cools) expect(r.partTempC[id], `${id} keeps its moving reading`).toBeCloseTo(moving[id], 9);
    for (const id of hotter) expect(r.partTempC[id], `${id} is held at its sealed reading`).toBeCloseTo(sealed[id], 9);
    expect([...(r.partsHeldAtSealed ?? [])].sort()).toEqual([...hotter].sort());
    expect(r.sealedReadingShown).toBe(true);
    // The drawn board is held cell by cell the same way, and the hottest point is the drawn board's.
    const drawn = sim.fields().board.tempC, m = s.thermal.grid.t, t = s.sealedTwin!.grid.t;
    let notTheCooler = 0;
    for (let k = 0; k < drawn.length; k++) if (drawn[k] !== Math.min(m[k], t[k])) notTheCooler++;
    expect(notTheCooler, 'drawn cells not the cooler of the two solves').toBe(0);
    expect(r.hottest.c).toBe(Math.max(...drawn));
    // Air comes in at the room's temperature: only where every reading is the sealed one is the case air the sealed case's.
    expect(r.caseAirC).toBeCloseTo(device.caseAirC(sim.device), 9);
  }, 300_000);

  it('P2-1 where every part reads hotter moving, every reading is the same case solved sealed', async () => {
    const sealed = settle(await demoCase('sealed', SEALED), 600).readings();
    const r = settle(await demoCase('three-slots', THREE_SLOTS), 600).readings() as Readings;
    expect([...(r.partsHeldAtSealed ?? [])].sort()).toEqual(Object.keys(sealed.partTempC).sort());
    for (const [id, c] of Object.entries(sealed.partTempC)) expect(Math.abs(r.partTempC[id] - c), id).toBeLessThan(0.01);
  }, 300_000);

  it('P2-1 the screen\'s held readings keep the held parts as a list when another part takes one\'s place', () => {
    const shown = { partTempC: { reg: 70 }, partsHeldAtSealed: ['reg', 'bat'] };
    const next = { partTempC: { reg: 70.01 }, partsHeldAtSealed: ['reg', 'usb'] };
    const held = heldReadings(shown, next);
    expect(Array.isArray(held.partsHeldAtSealed), JSON.stringify(held)).toBe(true);
    expect(held.partsHeldAtSealed).toEqual(['reg', 'usb']);
  });

  it('P2-2 the note says the view leaves out the walls\' heat once air moves, names the parts it holds, and not that the air is too little', async () => {
    const mixed = await demoCase('front-and-back', FRONT_AND_BACK);
    const panel = panelAfter(mixed, 400);
    expect(panel).toMatch(/leaves out the heat the case's walls shed once air moves/);
    expect(panel).toMatch(/readings for Regulator, Battery and USB are held at their values in the same case solved sealed; the real case is likely somewhat cooler there/);
    expect(panel).not.toMatch(/Radio chip/);
    expect(panel, 'air comes in, so the panel says so').toMatch(/Air coming in/);
    // The fan's wording names the case's gap, never the fan, the vents or the air as too little.
    const fanned = api.withFan(mixed, { ...NEW_FAN, sizeMm: 25, blows: 'in', directionKnown: true, onOpening: openingOn(mixed, 'yMin') });
    const allHeld = { partTempC: {}, sealedReadingShown: true, partsHeldAtSealed: mixed.parts.map((p) => p.id) } as unknown as DeviceReadings;
    for (const d of [mixed, fanned]) {
      const note = api.sealedReadingNote(d, allHeld);
      expect(note).toMatch(/leaves out the heat the case's walls shed once air moves/);
      expect(note).toMatch(/likely somewhat cooler/);
      expect(note).not.toMatch(/too little|carries off less|moves too/);
    }
    const look = snapshot().case as Record<string, unknown>;
    expect(String(look.sealedReadingShown ?? '')).toMatch(/held at their values in the same case solved sealed/);
  }, 300_000);
});

describe('Fix round 7, heat: the sealed twin from the first tick to settled, and after the flow gives up', () => {
  beforeEach(() => deviceStore.reset());

  it('P3-3 from a cold start no reading rises above where it settles, then drops back to the sealed one', async () => {
    const d = await demoCase('three-slots', THREE_SLOTS);
    const sim = new DeviceSim(d);
    const seen: Array<Record<string, number>> = [];
    for (let n = 0; n < 600; n++) { sim.tick(20, 40); if (n < 300) seen.push(sim.readings().partTempC); }
    const settled = sim.readings().partTempC;
    seen.forEach((r, n) => {
      for (const id of Object.keys(settled)) expect(r[id], `${id} at tick ${n + 1}`).toBeLessThanOrEqual(settled[id] + 0.05);
    });
  }, 300_000);

  it('P3-4 the sealed twin stops relaxing once it has settled, and wakes when the device changes', async () => {
    const d = await demoCase('two-ends', TWO_ENDS);
    const sim = settle(d, 400), s = inside(sim);
    expect(s.sealedTwinSettled, 'settled within 400 ticks').toBe(true);
    const before = s.sealedTwin!.grid.t.slice();
    for (let n = 0; n < 20; n++) sim.tick(20, 40);
    expect(s.sealedTwin!.grid.t, 'no sweep of a settled twin').toEqual(before);
    // Twice the regulator's watts: the twin wakes, and settles on the same case solved sealed with them.
    const hotter = (v: Device): Device => ({ ...v, parts: v.parts.map((p) => (p.id === 'reg' ? { ...p, watts: 2 * p.watts } : p)) });
    sim.set(hotter(d));
    expect(s.sealedTwinSettled).toBe(false);
    // Since fix round 8 the twin runs ten of the board's time constants after it wakes (about 2,200 sweeps here, 5 a
    // tick while it holds no reading) before it may count as settled.
    for (let n = 0; n < 600; n++) sim.tick(20, 40);
    expect(s.sealedTwinSettled).toBe(true);
    const sealed = settle(hotter(await demoCase('sealed', SEALED)), 600).readings().partTempC;
    const twin = s.partMaxima(s.sealedTwin!.grid);
    for (const [id, c] of Object.entries(sealed)) expect(Math.abs(twin[id] - c), id).toBeLessThan(0.02);
  }, 300_000);

  it('P3-5 once the air solve gives up in your case, the readings are the same case solved sealed, with a note', async () => {
    const sealed = settle(await demoCase('sealed', SEALED), 600).readings();
    const d = api.withFan(await demoCase('two-ends', TWO_ENDS), { ...NEW_FAN, sizeMm: 30, blows: 'in', directionKnown: true, onOpening: 0 });
    const sim = new DeviceSim(d);
    // A breakdown at the finest cells and slowest lattice can't be made to order on a plain case, so the sim is put
    // where tick puts it then: given up, the board cooled as in still air.
    inside(sim).flowGaveUp = true;
    for (let n = 0; n < 600; n++) sim.tick(20, 40);
    const r = sim.readings() as Readings;
    for (const [id, c] of Object.entries(sealed.partTempC)) expect(Math.abs(r.partTempC[id] - c), id).toBeLessThan(0.02);
    expect(r.sealedReadingShown).toBe(true);
    expect(r.flowGaveUp).toBe(true);
    expect(Math.abs(r.caseAirC - sealed.caseAirC), 'the sealed case air').toBeLessThan(0.01);
    expect(api.sealedReadingNote(d, r)).toMatch(/air solve could not carry the air through this case.*same case solved sealed/);
  }, 300_000);

  it('P3-6 the Live AI\'s line on the air says which readings are held at the sealed value', async () => {
    const d = await demoCase('front-and-back', FRONT_AND_BACK);
    const r = settle(d, 400).readings();
    expect(api.airInWords(d, r)).toBe('your case, air in 0.30 m/s, readings for reg, bat and usb held at their values in the same case solved sealed (the real case is likely somewhat cooler)');
    expect(api.airInWords(d)).toBe('your case, air in 0.30 m/s');
  }, 300_000);
});

describe('Fix round 7, heat: the opening flows', () => {
  it('P3-7 a grille whose webs are thinner than an air cell counts each cell once, so its air in and out balance', async () => {
    // A 20 mm slot at the left end, and four 5 mm slots with 1.2 mm webs at the right (the air cells are 2 mm).
    const grille: Slot[] = [0, 1, 2, 3].map((k) => ({ wall: 'xMax', from: -12 + 6.2 * k, to: -7 + 6.2 * k }));
    const d = await demoCase('grille', [{ wall: 'xMin', from: -10, to: 10 }, ...grille]);
    expect(api.caseOpenings(d).length).toBe(5);
    for (const blows of ['in', 'out'] as const) {
      const sim = settle(api.withFan(d, { ...NEW_FAN, sizeMm: 30, blows, directionKnown: true, onOpening: openingOn(d, 'xMin') }), 250);
      const flows = sim.openingFlows();
      const inM3s = flows.filter((f) => f.inM3s > 0).reduce((sum, f) => sum + f.inM3s, 0);
      const outM3s = -flows.filter((f) => f.inM3s < 0).reduce((sum, f) => sum + f.inM3s, 0);
      expect(Math.abs(inM3s - outM3s) / inM3s, `blowing ${blows}: ${flows.map((f) => (f.inM3s * 1e6).toFixed(1)).join(' ')} cm³/s`).toBeLessThan(0.02);
    }
  }, 300_000);
});
