/**
 * Live 0.3.1 enclosures, fix rounds 1 and 2: one check (or more) per P1 and P2 finding of
 * docs/research/live-enclosure/FIX-BRIEF-1.md (F1 to F26, failing on c3a1cd3) and FIX-BRIEF-2.md (R1 to R12, failing on
 * abfda21), each passing after its fix, plus the own-case versions of two newcomer checks (F25). Cases are generic:
 * hollow boxes, slots, ribs, bosses and recesses built from cuboids (the frozen acceptance file's generator), never
 * numbers tuned to pass.
 * Case files here are z-up STL in mm, centered on the board: file x = board x − length/2, file y = board y − width/2.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { AIR_LAYER_MM, DeviceSim, demoDevice, FAN_SIZES_MM, fanFastestMps, fanFreeAirCfm, fanOpeningNote, fanShareOf, NEW_FAN, type Device } from '../src/live/device/device';
import { applyMove, moveBlocked } from '../src/live/device/moves';
import { importKicad } from '../src/live/device/kicad';
import { importMesh } from '../src/live/device/meshes';
import { buildDevice, emptyDesign } from '../src/live/device/formats/board_design';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { runTool, snapshot, type AgentEnv } from '../src/live/agent/actions';
import { deviceStore } from '../src/live/device/state';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Opening = { wall: Wall; centerMm: number; widthMm: number };
type Surroundings = 'open_air' | 'starter_box' | 'own_case';
// The 0.3.1 names, read loosely as the acceptance file reads them.
const api = device as unknown as {
  surroundingsOf: (d: Device) => Surroundings;
  withSurroundings: (d: Device, s: Surroundings) => Device;
  caseOpenings: (d: Device) => Opening[];
  withFan: (d: Device, fan: object | null) => Device;
};
const SURROUNDINGS: Surroundings[] = ['open_air', 'starter_box', 'own_case'];
const WALLS: Wall[] = ['xMin', 'xMax', 'yMin', 'yMax'];
const CFM_TO_M3_PER_S = 4.719e-4;
const relErr = (got: number, want: number) => Math.abs(got - want) / Math.max(Math.abs(want), 1e-9);
const settle = (d: Device, ticks: number) => { const sim = new DeviceSim(d); for (let n = 0; n < ticks; n++) sim.tick(20, 40); return sim; };
const demoFanned = () => applyMove(demoDevice(), { kind: 'fan' }) as Device;
const kicad = (file: string, base: Device) => importKicad(readFileSync(new URL(`./fixtures/live/kicad/${file}`, import.meta.url), 'utf8'), base);

// ---- case files -------------------------------------------------------------------------------------------------

type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];
type Point = [number, number, number];

/** Triangles as one ASCII STL. */
function stlOf(name: string, triangles: Array<[Point, Point, Point]>): File {
  const facets = triangles.map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`);
  return new File([`solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`], `${name}.stl`);
}

/** A closed cuboid's twelve triangles, facing out, turned by angleDeg about the vertical line through (cx, cy). */
function cuboid([x0, y0, z0, x1, y1, z1]: Box, angleDeg = 0, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2): Array<[Point, Point, Point]> {
  const c = Math.cos((angleDeg * Math.PI) / 180), s = Math.sin((angleDeg * Math.PI) / 180);
  const p = (i: number, j: number, k: number): Point => {
    const x = (i ? x1 : x0) - cx, y = (j ? y1 : y0) - cy;
    return [cx + c * x - s * y, cy + s * x + c * y, k ? z1 : z0];
  };
  const quads = [[p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]];
  return quads.flatMap(([a, b, cc, d]) => [[a, b, cc], [a, cc, d]] as Array<[Point, Point, Point]>);
}
const stl = (name: string, boxes: Box[]) => stlOf(name, boxes.flatMap((b) => cuboid(b)));

/** A slot through one wall from..to along it (file mm), over the wall's whole height or z0..z1. */
interface Slot { wall: Wall; from: number; to: number; z0?: number; z1?: number }

/**
 * A hollow case: inside 2·ix by 2·iy, walls t thick, h tall, floor and lid t thick, slots cut through its side walls
 * (each wall split into cuboids that touch, as many exported cases are), and any extra boxes (ribs, overlaps).
 */
function hollowCase(name: string, o: { ix?: number; iy?: number; t?: number; h?: number; slots?: Slot[]; extra?: Box[]; skipWalls?: Wall[]; lidHole?: [number, number, number, number] } = {}): File {
  const { ix = 51, iy = 34, t = 2, h = 18.5, slots = [], extra = [], skipWalls = [], lidHole } = o;
  const ox = ix + t, oy = iy + t;
  const boxes: Box[] = [[-ox, -oy, 0, ox, oy, t], ...extra];
  // The lid, or four strips round a hole in it.
  if (!lidHole) boxes.push([-ox, -oy, h - t, ox, oy, h]);
  else {
    const [hx0, hy0, hx1, hy1] = lidHole;
    boxes.push([-ox, -oy, h - t, hx0, oy, h], [hx1, -oy, h - t, ox, oy, h], [hx0, -oy, h - t, hx1, hy0, h], [hx0, hy1, h - t, hx1, oy, h]);
  }
  for (const w of ['xMin', 'xMax', 'yMin', 'yMax'] as Wall[]) {
    if (skipWalls.includes(w)) continue;
    const run = w === 'xMin' || w === 'xMax' ? [-oy, oy] : [-ix, ix];
    const make = (a0: number, a1: number, z0: number, z1: number): Box => (w === 'xMin' ? [-ox, a0, z0, -ix, a1, z1] : w === 'xMax' ? [ix, a0, z0, ox, a1, z1]
      : w === 'yMin' ? [a0, -oy, z0, a1, -iy, z1] : [a0, iy, z0, a1, oy, z1]);
    const cuts = slots.filter((s) => s.wall === w).sort((a, b) => a.from - b.from);
    let at = run[0];
    for (const c of cuts) {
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

/** The demo's 0.3.0 vents as slots, and a third on the back wall: the acceptance file's three-opening case. */
const THREE_SLOTS: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -14, to: 6 }, { wall: 'yMax', from: 10, to: 22 }];
const ownCase = async (file: File, base = demoDevice()) => {
  const r = await importMesh(file, base);
  expect(api.surroundingsOf(r.device)).toBe('own_case');
  return r;
};
const openingOn = (d: Device, wall: Wall) => api.caseOpenings(d).findIndex((o) => o.wall === wall);
const openAirDemo = () => api.withSurroundings(demoDevice(), 'open_air');

function agentEnv(): AgentEnv {
  return {
    point: async () => {}, pointEl: async () => false, click() {}, hold() {},
    frame: () => new Promise((r) => setTimeout(r, 16)), settle: async () => true, aborted: () => false,
    cardLanguage: () => 'root = Bench(...)', checkScreen: () => [], fixButton: () => null, lensButton: () => null, screenTitle: () => null,
  } as unknown as AgentEnv;
}

/**
 * The air speed the solve sets at the middle of the fan's edge of the open-air grid (an inlet cell), m/s, after one
 * tick, and the length of that edge, mm.
 */
function fanEdgeSpeedMps(d: Device): { mps: number; ux: number; edgeMm: number } {
  const sim = new DeviceSim(d);
  sim.tick(1, 1);
  const a = sim.fields().air, side = d.fan!.fromSide!;
  const i = side === 'xMin' ? 0 : side === 'xMax' ? a.nx - 1 : Math.floor(a.nx / 2);
  const j = side === 'yMin' ? 0 : side === 'yMax' ? a.ny - 1 : Math.floor(a.ny / 2);
  return { mps: a.speed[j * a.nx + i], ux: a.ux[j * a.nx + i], edgeMm: (side === 'xMin' || side === 'xMax' ? a.ny : a.nx) * a.dMm };
}
/** An open-air fan's speed as R3 sets it: its free-air flow over the grid's edge on its side times the air layer. */
// Round 3 (T5): the open-air breeze is the slowest of the flow spread over the blown edge, the flow over the fan's own
// face (taken as 0.75 of its square frame), and the fastest the fan can push at all.
const freeAirBreezeMps = (sizeMm: number, edgeMm: number) => {
  const flowM3s = fanFreeAirCfm(sizeMm) * CFM_TO_M3_PER_S;
  const spreadMps = flowM3s / (edgeMm * 1e-3 * AIR_LAYER_MM * 1e-3);
  const faceMps = flowM3s / (0.75 * (sizeMm * 1e-3) ** 2);
  return Math.min(spreadMps, faceMps, fanFastestMps(sizeMm));
};
/** The demo board with every part this tall, mm: a low board, for cases with little room under the lid. */
const lowPartsDemo = (heightMm: number): Device => ({ ...demoDevice(), parts: demoDevice().parts.map((p) => ({ ...p, heightMm })) });
/** The demo's two end vents, 20 mm wide, centered on the end walls. */
const END_SLOTS: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }];

// ---- P1 ---------------------------------------------------------------------------------------------------------------

describe('P1', () => {
  it('F1 own case fan to starter box, and every other pair, survives the switch, the agent look and save and reload', async () => {
    const { device: cased } = await ownCase(hollowCase('three', { slots: THREE_SLOTS }));
    const fanned: Record<Surroundings, Device> = {
      own_case: api.withFan(cased, { ...NEW_FAN, onOpening: openingOn(cased, 'xMin') }),
      starter_box: api.withFan(api.withSurroundings(cased, 'starter_box'), NEW_FAN),
      open_air: api.withFan(api.withSurroundings(cased, 'open_air'), { ...NEW_FAN, fromSide: 'xMin' }),
    };
    for (const from of SURROUNDINGS) for (const to of SURROUNDINGS) {
      if (from === to) continue;
      const d = api.withSurroundings(fanned[from], to);
      expect(api.surroundingsOf(d), `${from} to ${to}`).toBe(to);
      expect(d.fan, `${from} to ${to} keeps the fan`).toBeTruthy();
      expect(() => fanShareOf(d), `${from} to ${to}`).not.toThrow();
      new DeviceSim(d).tick(2, 2);
      const back = sceneFromJson(sceneToJson(d)).device;
      expect(api.surroundingsOf(back)).toBe(to);
      deviceStore.load(d, 'switched', true);
      expect(() => snapshot(), `${from} to ${to}`).not.toThrow();
    }
  }, 60_000);

  it('F1 a fan switched into a sealed own case comes off with a note', async () => {
    deviceStore.reset();
    const { device: sealed } = await ownCase(hollowCase('sealed'));
    deviceStore.load(api.withFan(api.withSurroundings(sealed, 'starter_box'), NEW_FAN), 'fanned box', true);
    const r = await runTool('set_case', { surroundings: 'own_case' }, agentEnv()) as { did: string };
    expect(deviceStore.get().device.fan ?? null).toBeNull();
    expect(r.did).toMatch(/fan came off/i);
  }, 20_000);

  it('F2 importing a new board while an own case has a fan never throws, and keeps or drops the fan by its opening', async () => {
    // The back slot runs only from 9 to 14 mm up the case: a thin board's air layer crosses it, a thick board's doesn't.
    const slots: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -14, to: 6 }, { wall: 'yMax', from: 10, to: 22, z0: 9, z1: 14 }];
    const { device: cased } = await ownCase(hollowCase('part-height', { slots }));
    expect(api.caseOpenings(cased)).toHaveLength(3);
    const onBack = api.withFan(cased, { ...NEW_FAN, onOpening: openingOn(cased, 'yMax') });
    const thick = { ...emptyDesign('KiCad board'), outline: { x0: 0, y0: 0, x1: 90, y1: 56 }, thicknessMm: 6 };
    const r = buildDevice(thick, onBack);
    expect(api.surroundingsOf(r.device)).toBe('own_case');
    expect(api.caseOpenings(r.device).some((o) => o.wall === 'yMax')).toBe(false);
    expect(r.device.fan ?? null).toBeNull();
    expect(r.report.skipped.join(' ')).toMatch(/fan came off/i);
    // On an opening the new board still has, the fan stays on that same opening.
    const onLeft = api.withFan(cased, { ...NEW_FAN, onOpening: openingOn(cased, 'xMin') });
    const kept = buildDevice(thick, onLeft).device;
    expect(api.caseOpenings(kept)[kept.fan!.onOpening!].wall).toBe('xMin');
  }, 30_000);

  it('F3 in open air a small fan only adds cooling: never hotter than still air, and the top film never below it', () => {
    const still = settle(openAirDemo(), 1500);
    const stillC = still.readings().hottest.c, stillFilm = still.meanTopFilmWm2K();
    for (const sizeMm of [25, 30]) {
      const blown = settle(api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm, fromSide: 'xMin' }), 1500);
      expect(blown.readings().hottest.c, `${sizeMm} mm fan`).toBeLessThan(stillC);
      expect(blown.meanTopFilmWm2K(), `${sizeMm} mm fan`).toBeGreaterThanOrEqual(stillFilm);
      expect(blown.heatBooks().lossesW.topRadiation, 'radiation stays on the top face').toBeGreaterThan(0);
    }
  }, 180_000);

  it('F4 overlapping solids in the case file are all wall: no openings that do not exist', async () => {
    // The left wall as two bodies that overlap by 10 mm (y -5 to 5), and the right wall doubled by a body inside it.
    const leftInTwo: Box[] = [[-53, -36, 2, -51, 5, 16.5], [-53, -5, 2, -51, 36, 16.5]];
    const sealed = await ownCase(hollowCase('overlapping', { skipWalls: ['xMin'], extra: [...leftInTwo, [50, -20, 2, 52.5, 20, 16.5]] }));
    expect(api.caseOpenings(sealed.device)).toEqual([]);
    const slotted = await ownCase(hollowCase('overlapping-slotted', { skipWalls: ['xMin'], extra: leftInTwo, slots: [{ wall: 'xMax', from: -14, to: 6 }, { wall: 'yMax', from: 10, to: 22 }] }));
    expect(api.caseOpenings(slotted.device).map((o) => o.wall).sort()).toEqual(['xMax', 'yMax']);
  });
});

// ---- P2 ---------------------------------------------------------------------------------------------------------------

describe('P2', () => {
  beforeEach(() => deviceStore.reset());

  it('F5 (widened in R11) an open-air fan blows at one speed for its size, however it got there', async () => {
    // A tall case loaded but not used.
    const { device: tall } = await ownCase(hollowCase('tall', { h: 40, slots: THREE_SLOTS }));
    for (const sizeMm of FAN_SIZES_MM) {
      const placed = api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm, fromSide: 'xMin' });
      const carried = api.withSurroundings(api.withFan(demoDevice(), { ...NEW_FAN, sizeMm }), 'open_air');
      const besideTallCase = api.withFan(api.withSurroundings(tall, 'open_air'), { ...NEW_FAN, sizeMm, fromSide: 'xMin' });
      const want = fanEdgeSpeedMps(placed);
      expect(relErr(want.mps, freeAirBreezeMps(sizeMm, want.edgeMm)), `${sizeMm} mm placed`).toBeLessThan(1e-4);
      for (const [how, d] of [['carried', carried], ['beside a tall case', besideTallCase]] as const) {
        expect(relErr(fanEdgeSpeedMps(d).mps, want.mps), `${sizeMm} mm ${how}`).toBeLessThan(1e-4);
      }
    }
  });

  it('F6 a fan carried between open air and the starter box keeps blowing out, and its side follows the vent it is on', () => {
    const out = api.withFan(demoDevice(), { ...NEW_FAN, blows: 'out' });
    const aired = api.withSurroundings(out, 'open_air');
    expect(aired.fan!.blows).toBe('out');
    // Blowing out at the left edge, the air at that edge leaves the grid (moves toward -x).
    expect(fanEdgeSpeedMps(aired).ux).toBeLessThan(0);
    // From the right in open air, into the box (on its right vent), moved to the left vent there, and back out.
    const fromRight = api.withFan(openAirDemo(), { ...NEW_FAN, fromSide: 'xMax' });
    const boxed = api.withSurroundings(fromRight, 'starter_box');
    expect(boxed.fan!.onVent).toBe('outlet');
    const movedLeft = api.withFan(boxed, { ...boxed.fan!, onVent: 'inlet' });
    expect(api.withSurroundings(movedLeft, 'open_air').fan!.fromSide).toBe('xMin');
  });

  it('F7 the agent sets the fan on an opening of your case, or the side it blows from in open air, and is refused what does not fit', async () => {
    const { device: cased } = await ownCase(hollowCase('agent-three', { slots: THREE_SLOTS }));
    deviceStore.load(cased, 'case', true);
    const back = openingOn(cased, 'yMax');
    await runTool('set_fan', { size_mm: 30, on_opening: back }, agentEnv());
    expect(deviceStore.get().device.fan!.onOpening).toBe(back);
    await expect(runTool('set_fan', { on_opening: 7 }, agentEnv())).rejects.toThrow(/on_opening/);
    await expect(runTool('set_fan', { on: 'outlet' }, agentEnv())).rejects.toThrow(/on_opening/);
    deviceStore.load(openAirDemo(), 'open air', true);
    await runTool('set_fan', { size_mm: 40, from_side: 'yMin' }, agentEnv());
    expect(deviceStore.get().device.fan!.fromSide).toBe('yMin');
    await expect(runTool('set_fan', { on_opening: 0 }, agentEnv())).rejects.toThrow(/from_side/);
  }, 30_000);

  it('F8 the agent reads what your own case really does, and is refused venting it cannot pick', async () => {
    const { device: cased } = await ownCase(hollowCase('agent-twin', { slots: THREE_SLOTS.slice(0, 2) }));
    // A fan put on and taken off again: the natural draft is what moves the air.
    const draft = api.withFan(api.withFan(cased, { ...NEW_FAN, onOpening: 0 }), null);
    deviceStore.load(api.withFan(draft, { ...NEW_FAN, onOpening: 0 }), 'fanned case', true);
    const fanned = snapshot().case as { venting: string | null; openings: Opening[]; fan: { onOpening: number } | null };
    expect(fanned.venting).not.toBe('sealed');
    expect(fanned.openings).toHaveLength(2);
    expect(fanned.fan!.onOpening).toBe(0);
    deviceStore.load(draft, 'draft', true);
    expect((snapshot().case as { airInMps: number }).airInMps).toBeCloseTo(0.3, 6);
    await expect(runTool('set_case', { venting: 'open' }, agentEnv())).rejects.toThrow(/venting/);
    deviceStore.load(openAirDemo(), 'open air', true);
    await expect(runTool('set_case', { venting: 'open' }, agentEnv())).rejects.toThrow(/open air/i);
  }, 20_000);

  it('F9 openings are read from the slice, not its hull: a slot behind an outside recess, and a slot between outside ribs', async () => {
    // A 6 mm slot (file y -3 to 3) through the left wall, at the back of an 18 mm wide recess in a 6 mm thick outside block.
    const recess = await ownCase(hollowCase('recessed', {
      slots: [{ wall: 'xMin', from: -3, to: 3 }, { wall: 'xMax', from: -14, to: 6 }],
      extra: [[-59, -36, 2, -53, -9, 16.5], [-59, 9, 2, -53, 36, 16.5]],
    }));
    const left = api.caseOpenings(recess.device).find((o) => o.wall === 'xMin')!;
    expect(Math.abs(left.widthMm - 6)).toBeLessThanOrEqual(1);
    // A 10 mm slot (file y -5 to 5) through the right wall, with ribs standing 6 mm out of it 18 mm either side.
    const ribbed = await ownCase(hollowCase('ribbed', {
      slots: [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -5, to: 5 }],
      extra: [[53, -19, 2, 59, -17, 16.5], [53, 17, 2, 59, 19, 16.5]],
    }));
    const right = api.caseOpenings(ribbed.device).find((o) => o.wall === 'xMax')!;
    expect(Math.abs(right.widthMm - 10)).toBeLessThanOrEqual(1);
  });

  it('F10 a vent through a corner is found, and the import counts no openings too small that are not there', async () => {
    // The back-left corner left open: the left wall stops 10 mm short of the back, the back wall 10 mm short of the left.
    const r = await ownCase(hollowCase('corner', {
      skipWalls: ['xMin', 'yMax'],
      slots: [{ wall: 'xMax', from: -14, to: 6 }],
      extra: [[-53, -36, 2, -51, 26, 16.5], [-41, 34, 2, 53, 36, 16.5]],
    }));
    expect(api.caseOpenings(r.device)).toHaveLength(2);
    expect(r.notes.join(' ')).not.toMatch(/too small/i);
  });

  it('F11 an opening through a slanted wall is one opening, not one-cell pieces sealed away', async () => {
    // The right wall slanted 12°, in two pieces with a 14 mm gap between them; the long walls run on to meet it. It
    // stands far enough out that the board (centered on the case's outside box) stays clear of it (R5).
    const slanted = (from: number, to: number) => cuboid([from, -1, 2, to, 1, 16.5], 90 + 12, 0, 0).map((tri) => tri.map(([x, y, z]) => [x + 70, y, z]) as [Point, Point, Point]);
    const shell = hollowCase('slanted-base', { skipWalls: ['xMax'], slots: [{ wall: 'xMin', from: -10, to: 10 }], extra: [[-51, -36, 2, 75, -34, 16.5], [-51, 34, 2, 75, 36, 16.5], [-53, -36, 0, 75, 36, 2], [-53, -36, 16.5, 75, 36, 18.5]] });
    const text = await shell.text();
    const triangles = [...slanted(-40, -7), ...slanted(7, 40)];
    const extraFacets = triangles.map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`).join('\n');
    const file = new File([text.replace(/endsolid/, `${extraFacets}\nendsolid`)], 'slanted.stl');
    const r = await ownCase(file);
    const onRight = api.caseOpenings(r.device).filter((o) => o.wall === 'xMax');
    expect(onRight).toHaveLength(1);
    expect(Math.abs(onRight[0].widthMm - 14)).toBeLessThanOrEqual(2);
  });

  it('F12 vent widths are read to a fraction of an air cell, and a slot two cells wide is kept wherever it falls', async () => {
    for (const [widthMm, offsets] of [[6.6, [0]], [10, [0, 0.4, 0.8, 1.2, 1.6]], [4.3, [0, 0.4, 0.8, 1.2, 1.6]]] as const) {
      for (const at of offsets) {
        const from = -20 + at;
        const r = await ownCase(hollowCase(`slot-${widthMm}-${at}`, { slots: [{ wall: 'yMax', from, to: from + widthMm }] }));
        const openings = api.caseOpenings(r.device);
        expect(openings, `${widthMm} mm slot at +${at} mm`).toHaveLength(1);
        expect(Math.abs(openings[0].widthMm - widthMm), `${widthMm} mm slot at +${at} mm`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it('F13 a low case is read in the air layer under its lid, with a note, so vents level with the board are found', async () => {
    // 12 mm tall: vents through both end walls from 8 to 10 mm up, level with the air over the board. The lid's
    // underside is 0.7 mm over the board's top face, so the board's parts are kept lower than that (R7).
    const r = await ownCase(hollowCase('low', { h: 12, slots: [{ wall: 'xMin', from: -10, to: 10, z0: 8, z1: 10 }, { wall: 'xMax', from: -10, to: 10, z0: 8, z1: 10 }] }), lowPartsDemo(0.5));
    expect(api.caseOpenings(r.device).map((o) => o.wall).sort()).toEqual(['xMax', 'xMin']);
    expect(r.notes.join(' ')).toMatch(/underside of its lid/i);
  });

  it('F14 a closed solid case is no working own case: it stands as the starter box sized to it, and says so', async () => {
    const r = await importMesh(stl('solid-block', [[-53, -36, 0, 53, 36, 18.5]]), demoDevice());
    expect(api.surroundingsOf(r.device)).toBe('starter_box');
    expect(r.device.enclosure).toBeTruthy();
    expect(r.notes.join(' ')).toMatch(/solid/i);
    expect(r.notes.join(' ')).toMatch(/starter box/i);
    expect(() => api.withSurroundings(r.device, 'own_case')).toThrow(/solid/i);
  });

  it('F15 a fan over a narrow vent of your case is held back by the vent: never faster than the fan can push', async () => {
    const { device: cased } = await ownCase(hollowCase('narrow', { slots: [{ wall: 'xMin', from: -5, to: 5 }, { wall: 'xMax', from: -20, to: 20 }, { wall: 'yMax', from: -20, to: 20 }] }));
    const d = api.withFan(cased, { ...NEW_FAN, sizeMm: 30, onOpening: openingOn(cased, 'xMin') });
    expect(d.inletMps).toBeLessThanOrEqual(fanFastestMps(30));
    deviceStore.load(d, 'narrow', true);
    expect((snapshot().case as { fan: { heldBackBy?: string } }).fan.heldBackBy).toMatch(/wider than the 10 mm opening/);
  });

  it('F16 a fan dropped by importing a case says so', async () => {
    const r = await importMesh(hollowCase('new-case', { slots: THREE_SLOTS }), demoFanned());
    expect(r.device.fan ?? null).toBeNull();
    expect(r.notes.join(' ')).toMatch(/fan came off/i);
  });

  it('F17 the three surroundings run the flow at the starter box\'s lattice Reynolds number (open air stops on S5, see the log)', async () => {
    const { device: cased } = await ownCase(hollowCase('lattice', { slots: THREE_SLOTS }));
    const lattice = (d: Device) => { const sim = new DeviceSim(d); return { uIn: sim.fields().air.uIn, tau: (sim as unknown as { flow: { setup: { tau: number } } }).flow.setup.tau }; };
    const box = lattice(demoFanned());
    expect(lattice(api.withFan(cased, { ...NEW_FAN, onOpening: openingOn(cased, 'xMin') }))).toEqual(box);
  });

  it('F18 a big board in open air keeps every tall part in the air\'s way, on the air cell the board takes', () => {
    const d = api.withFan(api.withSurroundings(kicad('pic_programmer.kicad_pcb', demoDevice()).device, 'open_air'), { ...NEW_FAN, fromSide: 'xMin' });
    const a = new DeviceSim(d).fields().air;
    expect(a.dMm).toBeCloseTo(device.airCellMm(d), 9);
    for (const p of d.parts) {
      if (p.heightMm < device.BLOCKS_AIR_MM) continue;
      let solid = 0;
      for (let j = 0; j < a.ny; j++) for (let i = 0; i < a.nx; i++) {
        const x = a.originMm[0] + (i + 0.5) * a.dMm, y = a.originMm[1] + (j + 0.5) * a.dMm;
        if (x >= p.xMm - a.dMm / 2 && x <= p.xMm + p.wMm + a.dMm / 2 && y >= p.yMm - a.dMm / 2 && y <= p.yMm + p.dMm + a.dMm / 2 && a.solid[j * a.nx + i]) solid++;
      }
      expect(solid, `${p.id} (${p.heightMm} mm tall)`).toBeGreaterThan(0);
    }
  });
});

// ---- F25: the newcomer's snug case, as your own case -------------------------------------------------------------

describe('F25 the newcomer checks in your own case', () => {
  // The weather widget (60 x 42 mm, its USB-C plug at the left end, y 13 to 23) in a hollow case printed for it:
  // 68 x 50 x 22 mm, 2 mm walls, so 2 mm of air round the board; vents through both end walls.
  const widget = () => importKicad(readFileSync(new URL('./fixtures/live/weather-widget.kicad_pcb', import.meta.url), 'utf8'), demoDevice()).device;
  const snugCase = (rightVent: [number, number]) => hollowCase('snug-widget', { ix: 32, iy: 23, h: 22, slots: [{ wall: 'xMin', from: -11, to: 5 }, { wall: 'xMax', from: rightVent[0], to: rightVent[1] }] });

  it('keeps the air solve running in the snug case with the draft or a fan, though the USB plug sits 2 mm from the vent', async () => {
    const { device: cased } = await ownCase(snugCase([-7, 7]), widget());
    const left = openingOn(cased, 'xMin');
    for (const d of [cased, api.withFan(cased, { ...NEW_FAN, onOpening: left }), api.withFan(cased, { ...NEW_FAN, onOpening: left, blows: 'out' })]) {
      const sim = settle(d, 300);
      expect(sim.fields().air.ux.every(Number.isFinite)).toBe(true);
      expect(sim.readings().airPeakMps).toBeGreaterThan(d.fan ? d.inletMps : 0.3);
    }
  }, 120_000);

  it('holds a big fan back where the far vent is small, and shows no air faster than the fan can push', async () => {
    const { device: cased } = await ownCase(snugCase([-4, 4]), widget());
    const d = api.withFan(cased, { ...NEW_FAN, sizeMm: 40, onOpening: openingOn(cased, 'xMin'), blows: 'out' });
    expect(fanShareOf(d)).toBeLessThan(0.95);
    const r = settle(d, 300).readings();
    expect(r.airPeakMps).toBeLessThanOrEqual(fanFastestMps(40));
  }, 120_000);
});

// ---- P3 ---------------------------------------------------------------------------------------------------------------

describe('P3', () => {
  it('F20 a scene file with the fan on an opening the case does not have is damaged, not clamped', async () => {
    const { device: cased } = await ownCase(hollowCase('saved-three', { slots: THREE_SLOTS }));
    const file = JSON.parse(sceneToJson(api.withFan(cased, { ...NEW_FAN, onOpening: 2 })));
    file.device.fan.onOpening = 5;
    expect(() => sceneFromJson(JSON.stringify(file))).toThrow(/damaged.*opening 5/);
  });

  it('F21 a finer air grid after a breakdown keeps the same openings in the same order', async () => {
    const { device: cased } = await ownCase(hollowCase('finer', { slots: [...THREE_SLOTS, { wall: 'yMin', from: -30, to: -27 }] }));
    const { sliceEnclosure, meshRegistry } = await import('../src/live/device/enclosure');
    const wanted = api.caseOpenings(cased);
    const finer = sliceEnclosure(meshRegistry.get(cased.enclosure!.meshId)!, cased.board, device.airCellMm(cased) / 2, wanted);
    expect(finer.openings.map((o) => o.wall)).toEqual(wanted.map((o) => o.wall));
  });

  it('F23 the lid and floor note comes only with holes in the lid or floor', async () => {
    const sealed = await ownCase(hollowCase('lidded', { slots: THREE_SLOTS.slice(0, 2) }));
    expect(sealed.notes.join(' ')).not.toMatch(/lid or floor/i);
    const vented = await ownCase(hollowCase('lid-vented', { slots: THREE_SLOTS.slice(0, 2), lidHole: [-5, -5, 5, 5] }));
    expect(vented.notes.join(' ')).toMatch(/lid or floor/i);
  });

  it('F26 a scene file missing its case shape and a board the case does not fit both open in open air the same way, fan and all', async () => {
    const { device: cased } = await ownCase(hollowCase('lost-shape', { slots: THREE_SLOTS }));
    const fanned = api.withFan(cased, { ...NEW_FAN, onOpening: openingOn(cased, 'xMin') });
    const file = JSON.parse(sceneToJson(fanned));
    delete file.enclosureMesh;
    const lost = sceneFromJson(JSON.stringify(file));
    const big = buildDevice({ ...emptyDesign('KiCad board'), outline: { x0: 0, y0: 0, x1: 150, y1: 100 } }, fanned);
    for (const [how, d, notes] of [['scene file', lost.device, lost.notes], ['bigger board', big.device, big.report.skipped]] as const) {
      expect(api.surroundingsOf(d), how).toBe('open_air');
      expect(d.fan?.fromSide, how).toBe('xMin');
      expect(notes.join(' '), how).toMatch(/opens in open air/);
    }
  });
});

// ---- Fix round 2 (FIX-BRIEF-2.md) -------------------------------------------------------------------------------------

describe('Fix round 2, P1', () => {
  it('R1 in open air a fan never makes the board hotter than still air, from any side, blowing in or out', () => {
    const stillC = settle(openAirDemo(), 1500).readings().hottest.c;
    // The smallest fan, whose breeze is the weakest and whose wake warms the air over the board the most.
    for (const fromSide of WALLS) for (const blows of ['in', 'out'] as const) {
      const blownC = settle(api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm: 25, blows, fromSide }), 1500).readings().hottest.c;
      expect(blownC, `25 mm fan from ${fromSide}, blowing ${blows}`).toBeLessThanOrEqual(stillC);
    }
  }, 600_000);

  it('R2 a hollow case with a thick lid and a low inside is read as hollow, from its lid\'s real underside', async () => {
    // A low board (parts 1 mm tall), so the board fits under each lid and only the lid's thickness is in question.
    for (const [h, t] of [[14, 2.5], [15, 3], [16, 3]] as const) {
      const r = await importMesh(hollowCase(`thick-lid-${h}`, { h, t, slots: END_SLOTS }), lowPartsDemo(1));
      expect(api.surroundingsOf(r.device), `${h} mm case, ${t} mm lid`).toBe('own_case');
      expect(api.caseOpenings(r.device).map((o) => o.wall).sort(), `${h} mm case, ${t} mm lid`).toEqual(['xMax', 'xMin']);
    }
  });
});

describe('Fix round 2, P2', () => {
  beforeEach(() => deviceStore.reset());

  it('R3 a bigger fan never blows softer in open air: its free-air flow as a uniform breeze over the front the solve blows', () => {
    for (const fromSide of WALLS) {
      let slower = 0;
      for (const sizeMm of FAN_SIZES_MM) {
        const d = api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm, fromSide });
        const edge = fanEdgeSpeedMps(d);
        expect(relErr(edge.mps, freeAirBreezeMps(sizeMm, edge.edgeMm)), `${sizeMm} mm from ${fromSide}`).toBeLessThan(1e-4);
        expect(edge.mps, `${sizeMm} mm from ${fromSide} blows at least as hard as the size below it`).toBeGreaterThanOrEqual(slower * (1 - 1e-6));
        slower = edge.mps;
      }
    }
    const { notes } = device.surroundingsChange(demoFanned(), 'open_air');
    expect(notes.join(' ')).toMatch(/uniform breeze/);
  });

  it('R4 a boss just inside a vent leaves it one opening, measured across the vent', async () => {
    // A 6 mm screw boss against the left wall's inside face, in front of its 20 mm vent.
    const r = await ownCase(hollowCase('boss', { slots: END_SLOTS, extra: [[-51, -3, 2, -45, 3, 16.5]] }));
    const left = api.caseOpenings(r.device).filter((o) => o.wall === 'xMin');
    expect(left).toHaveLength(1);
    expect(Math.abs(left[0].widthMm - 20)).toBeLessThanOrEqual(1);
    expect(Math.abs(left[0].centerMm - 28)).toBeLessThanOrEqual(1);
    const fanned = api.withFan(r.device, { ...NEW_FAN, sizeMm: 30, onOpening: openingOn(r.device, 'xMin') });
    expect(fanOpeningNote(fanned) ?? '', 'a 30 mm fan is not narrowed to a 7 mm piece').not.toMatch(/7 mm opening/);
  });

  it('R5 a case wall crossing the board makes no phantom opening: the board sits in the part of the case that holds it', async () => {
    // An L-shaped case: its back wall runs across the board's footprint where the board starts (the middle of the
    // outside), with a wing behind it at the right end. Fix round 5 (N8) puts the board in the case's main body, which
    // holds it, so its openings are the case's own: the left vent and the gap in the wing's back wall, none on the wall
    // the board started across. A wall the board can't be put clear of still opens it in open air (the T3 guard).
    const r = await importMesh(stl('l-wing', [
      [-57, -36, 0, 57, 62, 2], [-57, -36, 16.5, 57, 62, 18.5],
      [-57, -36, 2, -55, -10, 16.5], [-57, 10, 2, -55, 36, 16.5], [-57, -36, 2, 57, -34, 16.5], [55, -36, 2, 57, 62, 16.5],
      [-57, 34, 2, 20, 36, 16.5], [18, 34, 2, 20, 62, 16.5], [20, 60, 2, 30, 62, 16.5], [42, 60, 2, 55, 62, 16.5],
    ]), demoDevice());
    expect(api.surroundingsOf(r.device)).toBe('own_case');
    expect(api.caseOpenings(r.device).map((o) => [o.wall, Math.round(o.widthMm)])).toEqual([['xMin', 20], ['yMax', 12]]);
  });

  it('R6 the Live AI is told the air speed the solve takes in and the surroundings', () => {
    expect(device.airInWords(openAirDemo())).toBe('open air, air in 0.00 m/s');
    expect(device.airInWords(demoDevice())).toMatch(/^starter box, air in 0\.30 m\/s$/);
  });

  it('R7 a case too low for the board opens it in open air: the board would poke through the lid', async () => {
    for (const [h, t] of [[7, 1.5], [10, 2]] as const) {
      const r = await importMesh(hollowCase(`low-${h}`, { h, t, slots: END_SLOTS }), demoDevice());
      expect(api.surroundingsOf(r.device), `${h} mm case`).toBe('open_air');
      expect(r.notes.join(' '), `${h} mm case`).toMatch(/doesn't fit under the lid/);
    }
  });

  it('R8 "Widen the vents" is not offered outside the starter box, and does nothing there', async () => {
    const { device: cased } = await ownCase(hollowCase('vented', { slots: END_SLOTS }));
    for (const d of [openAirDemo(), cased]) {
      expect(moveBlocked(d, 'wider_vents'), api.surroundingsOf(d)).toBeTruthy();
      expect(applyMove(d, { kind: 'wider_vents' })).toEqual(d);
    }
    expect(moveBlocked(demoDevice(), 'wider_vents')).toBeNull();
  });
});

describe('Fix round 2, P3', () => {
  it('R10 an opening through a wall too thick to cut through is sealed for that reason, not as too small', async () => {
    // 30 mm thick end walls; a 5 mm slot through the left one, off the air grid's cells by 0.7 mm.
    const o = 81;
    const r = await importMesh(stl('thick-walls', [
      [-o, -36, 0, o, 36, 2], [-o, -36, 16.5, o, 36, 18.5], [-51, -36, 2, 51, -34, 16.5], [-51, 34, 2, 51, 36, 16.5],
      [-o, -36, 2, -51, -1.8, 16.5], [-o, 3.2, 2, -51, 36, 16.5], [51, -36, 2, o, -10, 16.5], [51, 10, 2, o, 36, 16.5],
    ]), demoDevice());
    expect(api.caseOpenings(r.device).map((x) => x.wall)).toEqual(['xMax']);
    expect(r.notes.join(' ')).toMatch(/thicker than 12 mm/);
    expect(r.notes.join(' ')).not.toMatch(/too small/);
  });

  it('R11 (F3 widened) every open-air fan size only adds cooling and keeps the top film at least still air\'s', () => {
    const still = settle(openAirDemo(), 1500);
    for (const sizeMm of FAN_SIZES_MM) {
      const blown = settle(api.withFan(openAirDemo(), { ...NEW_FAN, sizeMm, fromSide: 'xMin' }), 1500);
      expect(blown.readings().hottest.c, `${sizeMm} mm fan`).toBeLessThan(still.readings().hottest.c);
      expect(blown.meanTopFilmWm2K(), `${sizeMm} mm fan`).toBeGreaterThanOrEqual(still.meanTopFilmWm2K());
    }
  }, 300_000);

  it('R12 a body with triangles facing both ways, or facing inward, still fills as wall where it overlaps another', async () => {
    // The left wall in two bodies overlapping from y -5 to 5: the first with one face's triangles turned round, or
    // with all its triangles turned round.
    const first = cuboid([-53, -36, 2, -51, 5, 16.5]);
    const oneFaceTurned = first.map((tri, n) => (n === 8 || n === 9 ? [tri[0], tri[2], tri[1]] as [Point, Point, Point] : tri));
    const allTurned = first.map((tri) => [tri[0], tri[2], tri[1]] as [Point, Point, Point]);
    const rest = (name: string) => hollowCase(name, { skipWalls: ['xMin'], slots: [{ wall: 'xMax', from: -14, to: 6 }, { wall: 'yMax', from: 10, to: 22 }] }).text();
    for (const [how, turned] of [['one face turned', oneFaceTurned], ['all turned', allTurned]] as const) {
      const extra = [...turned, ...cuboid([-53, -5, 2, -51, 36, 16.5])];
      const facets = extra.map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`).join('\n');
      const file = new File([(await rest(how)).replace(/endsolid/, `${facets}\nendsolid`)], `${how}.stl`);
      const r = await ownCase(file);
      expect(api.caseOpenings(r.device).map((o) => o.wall).sort(), how).toEqual(['xMax', 'yMax']);
    }
  });
});
