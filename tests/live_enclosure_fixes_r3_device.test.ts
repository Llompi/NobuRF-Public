/**
 * Live 0.3.1 enclosures, fix round 3, fans, saves and drawing: one check (or more) per item of
 * docs/research/live-enclosure/FIX-BRIEF-3.md that this half of the round owns (T4, T5, T8, T9, T10), each failing on
 * a754cb8 and passing after its fix. Cases are generic: hollow boxes built from touching cuboids (the frozen acceptance
 * file's generator) and a round case built from wall sectors, never numbers tuned to pass.
 * Case files here are z-up STL in mm, centered on the board: file x = board x − length/2, file y = board y − width/2.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as device from '../src/live/device/device';
import { AIR_LAYER_MM, DeviceSim, demoDevice, FAN_SIZES_MM, fanFastestMps, fanFreeAirCfm, NEW_FAN, type Device } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { runTool, type AgentEnv } from '../src/live/agent/actions';
import { deviceStore } from '../src/live/device/state';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Opening = { wall: Wall; centerMm: number; widthMm: number };
type Surroundings = 'open_air' | 'starter_box' | 'own_case';
// The 0.3.1 names, and this round's, read loosely as the acceptance file reads them, so a name missing on a754cb8
// fails its own test rather than the whole file.
const api = device as unknown as {
  surroundingsOf: (d: Device) => Surroundings;
  withSurroundings: (d: Device, s: Surroundings) => Device;
  caseOpenings: (d: Device) => Opening[];
  withFan: (d: Device, fan: object | null) => Device;
  fanEntryMps: (d: Device) => number;
  ownCaseFanSpot?: (d: Device) => { wall: Wall; xMm: number; yMm: number };
};
const WALLS: Wall[] = ['xMin', 'xMax', 'yMin', 'yMax'];
const CFM_TO_M3_PER_S = 4.719e-4;
const relErr = (got: number, want: number) => Math.abs(got - want) / Math.max(Math.abs(want), 1e-9);

// ---- case files -------------------------------------------------------------------------------------------------

type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];
type Point = [number, number, number];
type Triangle = [Point, Point, Point];

/** Triangles as one ASCII STL. */
function stlOf(name: string, triangles: Triangle[]): File {
  const facets = triangles.map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`);
  return new File([`solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`], `${name}.stl`);
}

/**
 * A closed prism, facing out, standing on a convex outline given counterclockwise seen from above, from z0 to z1: a
 * cuboid's outline is its four corners, a round case's wall sector the four corners of its piece of ring.
 */
function prism(outline: Array<[number, number]>, z0: number, z1: number): Triangle[] {
  const top = outline.map(([x, y]): Point => [x, y, z1]), bottom = outline.map(([x, y]): Point => [x, y, z0]);
  const out: Triangle[] = [];
  for (let i = 1; i + 1 < outline.length; i++) {
    out.push([top[0], top[i], top[i + 1]]);
    out.push([bottom[0], bottom[i + 1], bottom[i]]);
  }
  for (let i = 0; i < outline.length; i++) {
    const j = (i + 1) % outline.length;
    out.push([bottom[i], bottom[j], top[j]], [bottom[i], top[j], top[i]]);
  }
  return out;
}
const cuboid = ([x0, y0, z0, x1, y1, z1]: Box) => prism([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], z0, z1);
const stl = (name: string, boxes: Box[]) => stlOf(name, boxes.flatMap(cuboid));

/** A slot through one wall from..to along it (file mm), over the wall's whole height. */
interface Slot { wall: Wall; from: number; to: number }

/**
 * A hollow case: inside 2·ix by 2·iy, walls t thick, h tall, floor and lid t thick, slots cut through its side walls
 * (each wall split into cuboids that touch, as many exported cases are).
 */
function hollowCase(name: string, o: { ix?: number; iy?: number; t?: number; h?: number; slots?: Slot[] } = {}): File {
  const { ix = 51, iy = 34, t = 2, h = 18.5, slots = [] } = o;
  const ox = ix + t, oy = iy + t;
  const boxes: Box[] = [[-ox, -oy, 0, ox, oy, t], [-ox, -oy, h - t, ox, oy, h]];
  for (const w of WALLS) {
    const run = w === 'xMin' || w === 'xMax' ? [-oy, oy] : [-ix, ix];
    const make = (a0: number, a1: number): Box => (w === 'xMin' ? [-ox, a0, t, -ix, a1, h - t] : w === 'xMax' ? [ix, a0, t, ox, a1, h - t]
      : w === 'yMin' ? [a0, -oy, t, a1, -iy, h - t] : [a0, iy, t, a1, oy, h - t]);
    let at = run[0];
    for (const c of slots.filter((s) => s.wall === w).sort((a, b) => a.from - b.from)) {
      boxes.push(make(at, c.from));
      at = c.to;
    }
    boxes.push(make(at, run[1]));
  }
  return stl(name, boxes);
}

/**
 * A round case: a ring of wall sectors from inner radius r to r + t, h tall, on a round floor and under a round lid,
 * with vents where sectors are left out (each vent a range of angles in degrees, 0 along +x, counterclockwise).
 */
function roundCase(name: string, vents: Array<[number, number]>, o: { r?: number; t?: number; h?: number; sectors?: number } = {}): File {
  const { r = 62, t = 2, h = 18.5, sectors = 36 } = o;
  const at = (radius: number, deg: number): [number, number] => [radius * Math.cos((deg * Math.PI) / 180), radius * Math.sin((deg * Math.PI) / 180)];
  const disc = Array.from({ length: sectors }, (_, k) => at(r + t, (360 * k) / sectors));
  const triangles: Triangle[] = [...prism(disc, 0, t), ...prism(disc, h - t, h)];
  for (let k = 0; k < sectors; k++) {
    const a0 = (360 * k) / sectors, a1 = (360 * (k + 1)) / sectors, middle = (a0 + a1) / 2;
    if (vents.some(([from, to]) => middle > from && middle < to)) continue;
    triangles.push(...prism([at(r, a0), at(r + t, a0), at(r + t, a1), at(r, a1)], t, h - t));
  }
  return stlOf(name, triangles);
}

/** The demo's two end vents, 20 mm wide, centered on the end walls. */
const END_SLOTS: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }];
/** The demo board with every part this tall, mm: a low board, for cases with little room under the lid. */
const lowPartsDemo = (heightMm: number): Device => ({ ...demoDevice(), parts: demoDevice().parts.map((p) => ({ ...p, heightMm })) });
const ownCase = async (file: File, base = demoDevice()) => {
  const r = await importMesh(file, base);
  expect(api.surroundingsOf(r.device), r.notes.join(' ')).toBe('own_case');
  return r;
};
const openingOn = (d: Device, wall: Wall) => api.caseOpenings(d).findIndex((o) => o.wall === wall);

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
function fanEdgeSpeedMps(d: Device): { mps: number; edgeMm: number } {
  const sim = new DeviceSim(d);
  sim.tick(1, 1);
  const a = sim.fields().air, side = d.fan!.fromSide!;
  const i = side === 'xMin' ? 0 : side === 'xMax' ? a.nx - 1 : Math.floor(a.nx / 2);
  const j = side === 'yMin' ? 0 : side === 'yMax' ? a.ny - 1 : Math.floor(a.ny / 2);
  return { mps: a.speed[j * a.nx + i], edgeMm: (side === 'xMin' || side === 'xMax' ? a.ny : a.nx) * a.dMm };
}

/** A board this long and wide with one small warm chip near a corner, in open air. */
function smallBoardInOpenAir(lengthMm: number, widthMm: number): Device {
  const demo = demoDevice();
  const board: Device = {
    ...demo,
    board: { ...demo.board, lengthMm, widthMm },
    parts: [{ ...demo.parts[0], id: 'chip', label: 'chip', xMm: 2, yMm: 2, wMm: 4, dMm: 4, heightMm: 1, watts: 0.3, catalogId: undefined }],
    traces: [],
    hasAntenna: false,
  };
  return api.withSurroundings(board, 'open_air');
}

describe('Fix round 3, fans, saves and drawing', () => {
  beforeEach(() => deviceStore.reset());

  it('T4 a part made taller after the case is in lets the case go: the board opens in open air with a note, and the scene saves and reloads', async () => {
    // A 14 mm case with a 2.5 mm lid round a board whose parts stand 1 mm: room under the lid for them, not for 6 mm.
    const r = await ownCase(hollowCase('low14', { h: 14, t: 2.5, slots: END_SLOTS }), lowPartsDemo(1));
    const fanned = api.withFan(r.device, { ...NEW_FAN, onOpening: openingOn(r.device, 'xMax') });
    deviceStore.load(fanned, 'low14 with a fan');
    expect(api.surroundingsOf(deviceStore.get().device)).toBe('own_case');
    // A 6 mm tall block dropped on the board from a file.
    const tall = await importMesh(stl('tallblock', [[0, 0, 0, 10, 10, 6]]), deviceStore.get().device);
    const notes = deviceStore.load(tall.device, 'Added tallblock.stl') as unknown as string[] | undefined;
    const now = deviceStore.get().device;
    expect(api.surroundingsOf(now), 'a 6 mm part under a lid this low can not stand in the case').toBe('open_air');
    expect((notes ?? []).join(' ')).toMatch(/lid.*tallest part.*open air/);
    expect(deviceStore.get().log[0].label).toMatch(/open air/);
    // The case stays loaded, and the fan keeps to the side of the opening it sat on.
    expect(now.enclosure?.label).toBe('low14');
    expect(now.fan?.fromSide).toBe('xMax');
    const back = sceneFromJson(sceneToJson(now));
    expect(api.surroundingsOf(back.device)).toBe('open_air');
  });

  it('T4 a thicker board in a case with little room lets the case go too, and the move list and the agent say so', async () => {
    // A 15 mm case with a 3 mm lid over 4 mm parts: room for them on a 1.6 mm board where the bench seats it, not on
    // a 2.4 mm one, whose top face stands higher.
    const r = await ownCase(hollowCase('low15', { h: 15, t: 3, slots: END_SLOTS }), lowPartsDemo(4));
    deviceStore.load(r.device, 'low15');
    const { did } = await runTool('make_move', { move: 'thicker_board' }, agentEnv()) as { did: string };
    const now = deviceStore.get().device;
    expect(now.board.thicknessMm).toBe(2.4);
    expect(device.ownCaseRefusal({ ...now, surroundings: 'own_case' }), 'the lid check turns the thicker board away').not.toBeNull();
    expect(api.surroundingsOf(now)).toBe('open_air');
    expect(deviceStore.get().log[0].label).toMatch(/lid.*open air/);
    expect(did).toMatch(/lid.*open air/);
  });

  it('T4 a scene file whose case fails the lid check opens in open air with a note, not as damaged', async () => {
    const r = await ownCase(hollowCase('low14', { h: 14, t: 2.5, slots: END_SLOTS }), lowPartsDemo(1));
    const fanned = api.withFan(r.device, { ...NEW_FAN, onOpening: openingOn(r.device, 'xMin') });
    // As a scene saved with a part this version can't fit under the lid (one made taller in an older version).
    const saved: Device = { ...fanned, parts: fanned.parts.map((p, i) => (i === 0 ? { ...p, heightMm: 6 } : p)) };
    let back: { device: Device; notes: string[] } | null = null;
    expect(() => { back = sceneFromJson(sceneToJson(saved)); }).not.toThrow();
    const loaded = back! as { device: Device; notes: string[] };
    expect(api.surroundingsOf(loaded.device)).toBe('open_air');
    expect(loaded.notes.join(' ')).toMatch(/lid.*open air/);
    expect(loaded.device.fan?.fromSide).toBe('xMin');
    const sim = new DeviceSim(loaded.device);
    for (let n = 0; n < 20; n++) sim.tick(20, 40);
    expect(Number.isFinite(sim.readings().hottest.c)).toBe(true);
  });

  it('T5 an open-air fan never blows faster than the air leaving its face, nor its top speed, on a small board or the demo board', () => {
    // The fan's face, the share of its square frame its air leaves through (the bore, less the hub), and the most
    // its free-air flow can make of the breeze over the edge times the air layer.
    const FACE_SHARE_OF_FRAME = 0.75;
    const freeAirM3s = (sizeMm: number) => fanFreeAirCfm(sizeMm) * CFM_TO_M3_PER_S;
    const boards: Array<[string, Device]> = [['40 x 30', smallBoardInOpenAir(40, 30)], ['20 x 15', smallBoardInOpenAir(20, 15)], ['demo', api.withSurroundings(demoDevice(), 'open_air')]];
    for (const [name, board] of boards) {
      for (const fromSide of WALLS) {
        let slower = 0;
        for (const sizeMm of FAN_SIZES_MM) {
          const at = `${sizeMm} mm from ${fromSide} on the ${name} board`;
          const d = api.withFan(board, { ...NEW_FAN, sizeMm, fromSide });
          const edge = fanEdgeSpeedMps(d);
          const faceMps = freeAirM3s(sizeMm) / (FACE_SHARE_OF_FRAME * (sizeMm * 1e-3) ** 2);
          const spreadMps = freeAirM3s(sizeMm) / (edge.edgeMm * 1e-3 * AIR_LAYER_MM * 1e-3);
          expect(edge.mps, at).toBeLessThanOrEqual(fanFastestMps(sizeMm) * (1 + 1e-6));
          expect(edge.mps, at).toBeLessThanOrEqual(faceMps * (1 + 1e-6));
          expect(relErr(edge.mps, Math.min(spreadMps, faceMps, fanFastestMps(sizeMm))), at).toBeLessThan(1e-4);
          // A bigger fan never blows slower: its breeze grows with its size until its face holds it back.
          expect(edge.mps, at).toBeGreaterThanOrEqual(slower * (1 - 1e-6));
          slower = edge.mps;
        }
      }
    }
  });

  it('T8 set_fan on a sealed case of your own says the case has no openings', async () => {
    const r = await ownCase(hollowCase('sealed'));
    expect(api.caseOpenings(r.device)).toHaveLength(0);
    deviceStore.load(r.device, 'sealed');
    for (const args of [{ size_mm: 30, on_opening: 0 }, { on_opening: 0 }]) {
      const said = await runTool('set_fan', args, agentEnv()).then(() => 'no refusal', (e: Error) => e.message);
      expect(said).toMatch(/no side openings/);
      expect(said, 'no range of openings that runs backwards').not.toMatch(/0 to -1/);
    }
  });

  it('T10 the fan on a round case stands on its opening, not at the case\'s bounding box', async () => {
    // Two 20 degree vents on opposite sides, 30 degrees off the board's long axis: on a round case they sit well inside
    // the case's bounding box, where 0.3.1 round 2 drew the fan.
    const r = await ownCase(roundCase('round', [[20, 40], [200, 220]]));
    const openings = api.caseOpenings(r.device);
    expect(openings.map((o) => o.wall).sort()).toEqual(['xMax', 'xMin']);
    const L = r.device.board.lengthMm, W = r.device.board.widthMm;
    for (const wall of ['xMax', 'xMin'] as Wall[]) {
      const d = api.withFan(r.device, { ...NEW_FAN, onOpening: openingOn(r.device, wall) });
      expect(typeof api.ownCaseFanSpot, 'ownCaseFanSpot gives the fan its place on the case').toBe('function');
      const spot = api.ownCaseFanSpot!(d);
      expect(spot.wall).toBe(wall);
      // The vent's middle on the ring's outside face, in board mm (file x + L/2, file y + W/2).
      const middleDeg = wall === 'xMax' ? 30 : 210, outsideMm = 64;
      const ventX = outsideMm * Math.cos((middleDeg * Math.PI) / 180) + L / 2, ventY = outsideMm * Math.sin((middleDeg * Math.PI) / 180) + W / 2;
      expect(Math.hypot(spot.xMm - ventX, spot.yMm - ventY), `${wall} fan stands on its vent`).toBeLessThan(3);
      // The bounding box face is where the fan used to stand: well off this vent.
      const boxFaceX = wall === 'xMax' ? L / 2 + r.device.enclosure!.lengthMm / 2 : L / 2 - r.device.enclosure!.lengthMm / 2;
      expect(Math.abs(boxFaceX - ventX), 'the vent sits inside the bounding box face').toBeGreaterThan(5);
    }
  });
});

describe('Fix round 3, the challenge card', () => {
  // The card's module draws with three.js and reads the page's address and screen size as it loads, so the check
  // gives it a page with nothing on it; the device code the other checks use is already loaded by then.
  afterAll(() => vi.unstubAllGlobals());

  it('T9 the challenge card offers "Widen the vents" only in the starter box', async () => {
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('window', Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }));
    const card = (await import('../src/live/device/challenge')) as unknown as { libraryBoard: () => Device; fixesOffered?: (d: Device) => Array<{ fix: { id: string } }> };
    expect(typeof card.fixesOffered, 'fixesOffered lists the fixes the card shows').toBe('function');
    const offered = (d: Device) => card.fixesOffered!(d).map((x) => x.fix.id);
    const boxed = card.libraryBoard();
    expect(api.surroundingsOf(boxed)).toBe('starter_box');
    expect(offered(boxed)).toContain('vents');
    expect(offered(api.withSurroundings(boxed, 'open_air'))).not.toContain('vents');
    const r = await ownCase(hollowCase('cased', { slots: END_SLOTS }), boxed);
    expect(offered(r.device)).not.toContain('vents');
    // The other fixes stay on the card in every surroundings.
    expect(offered(r.device)).toContain('copper');
  });
});
