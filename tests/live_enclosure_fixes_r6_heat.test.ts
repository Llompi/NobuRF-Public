/**
 * Live 0.3.1 enclosures, fix round 6, part B (heat and state): one check (or more) per item of
 * docs/research/live-enclosure/FIX-BRIEF-6.md this part fixed (B/P1-1, B/P1-2, B/P2-1, K3, B/P3-2 to B/P3-5), each
 * failing on 1f483c8 and passing after its fix, plus the brief's sweep across boards, cases and fans. The cases are
 * plain hollow boxes of cuboids round the board, built the way the frozen acceptance file builds them, 8 mm of air
 * round the board, with slots cut through the side walls: never numbers tuned to pass. The KiCad boards carry
 * milliwatts as imported, so their three largest parts get 0.4 W each, as round 5's review B did, so the board warms
 * enough to compare. Case files here are z-up STL in mm, centered on the board.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { DeviceSim, demoDevice, NEW_FAN, type Device } from '../src/live/device/device';
import { importKicad } from '../src/live/device/kicad';
import { importMesh } from '../src/live/device/meshes';
import { CaseAirPicks } from '../src/live/device/case_air';
import { runTool, snapshot, type AgentEnv } from '../src/live/agent/actions';
import { deviceStore } from '../src/live/device/state';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];
// This round's names, read loosely so a name missing on 1f483c8 fails its own test rather than the whole file.
const api = device as unknown as {
  caseOpenings: (d: Device) => Array<{ wall: Wall; centerMm: number; widthMm: number }>;
  withFan: (d: Device, fan: object | null) => Device;
  withSurroundings: (d: Device, s: 'open_air' | 'starter_box' | 'own_case') => Device;
  fanOpeningNote: (d: Device) => string | null;
  FAN_RATING_WORDS?: string;
};
type Readings = ReturnType<DeviceSim['readings']> & { sealedReadingShown?: boolean };
type Books = { partsW: number; sunW: number; lossesW: Record<string, number> };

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

/**
 * The cases the checks run, each with 8 mm of air round the board: sealed; a 20 mm slot centered in each end wall
 * (narrower on a narrow board); those and a slot in the front wall; and a 20 mm left slot with a 6 mm right one.
 */
type CaseKind = 'sealed' | 'two_slots' | 'three_slots' | 'small_far_slot';
async function ownCase(board: Device, kind: CaseKind): Promise<Device> {
  const ix = board.board.lengthMm / 2 + 8, iy = board.board.widthMm / 2 + 8;
  const w = Math.min(20, iy * 0.8), front = Math.min(10, ix * 0.4);
  const ends: Slot[] = [{ wall: 'xMin', from: -w / 2, to: w / 2 }, { wall: 'xMax', from: -w / 2, to: w / 2 }];
  const slots: Slot[] = kind === 'sealed' ? []
    : kind === 'small_far_slot' ? [ends[0], { wall: 'xMax', from: -3, to: 3 }]
      : kind === 'three_slots' ? [...ends, { wall: 'yMin', from: -front, to: front }] : ends;
  const r = await importMesh(stl(`${kind}-round-board`, hollowCase(ix, iy, slots)), board);
  expect(device.surroundingsOf(r.device), `${kind}: ${r.notes.join(' ')}`).toBe('own_case');
  return r.device;
}

/** A KiCad fixture board on the demo's bench, its three largest parts at 0.4 W each. */
function kicadBoard(name: string): Device {
  const d = importKicad(readFileSync(new URL(`./fixtures/live/kicad/${name}.kicad_pcb`, import.meta.url), 'utf8'), { ...demoDevice(), fan: null }).device;
  const largest = [...d.parts].sort((a, b) => b.wMm * b.dMm - a.wMm * a.dMm).slice(0, 3).map((p) => p.id);
  return { ...d, parts: d.parts.map((p) => (largest.includes(p.id) ? { ...p, watts: 0.4 } : p)) };
}
const demoBoard = (): Device => ({ ...demoDevice(), fan: null });

const settle = (d: Device, ticks: number) => { const sim = new DeviceSim(d); for (let n = 0; n < ticks; n++) sim.tick(20, 40); return sim; };
const partsC = (d: Device, ticks: number) => settle(d, ticks).readings().partTempC;
const openingOn = (d: Device, wall: Wall) => api.caseOpenings(d).findIndex((o) => o.wall === wall);
const fanOn = (d: Device, wall: Wall, sizeMm: number, blows: 'in' | 'out') => api.withFan(d, { ...NEW_FAN, sizeMm, blows, directionKnown: true, onOpening: openingOn(d, wall) });
/** Every part of got no hotter than in than, within the solves' settling noise. */
function noneHotter(got: Record<string, number>, than: Record<string, number>, what: string) {
  for (const id of Object.keys(than)) expect(got[id], `${id}: ${what}`).toBeLessThanOrEqual(than[id] + 0.05);
}

function agentEnv(): AgentEnv {
  return {
    point: async () => {}, pointEl: async () => false, click() {}, hold() {},
    frame: () => new Promise((r) => setTimeout(r, 16)), settle: async () => true, aborted: () => false,
    cardLanguage: () => 'root = Bench(...)', checkScreen: () => [], fixButton: () => null, lensButton: () => null, screenTitle: () => null,
  } as unknown as AgentEnv;
}

/** The case panel as it renders for the device in the store, with the readings the store holds now. */
function casePanelText(d?: Device): string {
  if (d) deviceStore.load(d, 'panel');
  return renderToString(createElement(CaseAirPicks)).replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'");
}

const slow = process.env.SKIP_SLOW ? it.skip : it;

describe('Fix round 6, heat and state, P1: your own case never reads hotter for more air', () => {
  beforeEach(() => deviceStore.reset());

  it('B/P1-1 a third vent, or a vent at each end of a long board, never reads hotter than the same case sealed', async () => {
    for (const [name, board, kind] of [['demo', demoBoard(), 'three_slots'], ['sonde_xilinx', kicadBoard('sonde_xilinx'), 'two_slots']] as const) {
      const sealed = partsC(await ownCase(board, 'sealed'), 1500);
      noneHotter(partsC(await ownCase(board, kind), 1500), sealed, `${name}, ${kind}, no fan, against the case sealed`);
    }
  }, 600_000);

  it('B/P1-2 a fan in your own case never reads hotter than no fan, where its air is weak', async () => {
    const d = await ownCase(kicadBoard('pic_programmer'), 'small_far_slot');
    const noFan = partsC(d, 1200);
    for (const [wall, blows] of [['xMin', 'in'], ['xMax', 'out']] as const) {
      noneHotter(partsC(fanOn(d, wall, 25, blows), 1200), noFan, `25 mm fan on the ${wall} slot blowing ${blows}, against no fan`);
    }
  }, 600_000);

  it('B/P1 where the sealed case reads cooler, the shown reading is that sealed solve, it says so, and its books close', async () => {
    const board = demoBoard();
    const sealedSim = settle(await ownCase(board, 'sealed'), 600);
    const vented = await ownCase(board, 'three_slots');
    const sim = settle(vented, 600), r = sim.readings() as Readings, sealed = sealedSim.readings();
    expect(r.sealedReadingShown, 'the sealed reading decides').toBe(true);
    for (const [id, c] of Object.entries(sealed.partTempC)) expect(Math.abs(r.partTempC[id] - c), id).toBeLessThan(0.01);
    expect(Math.abs(r.caseAirC - sealed.caseAirC), 'the case air the sealed reading sees').toBeLessThan(0.01);
    // The drawn board is the same solve as the readings.
    expect(Math.max(...sim.fields().board.tempC)).toBeCloseTo(r.hottest.c, 6);
    const books = (sim as unknown as { heatBooks: () => Books }).heatBooks();
    const out = Object.values(books.lossesW).reduce((s, w) => s + w, 0);
    expect(Math.abs(out - books.partsW) / books.partsW, JSON.stringify(books.lossesW)).toBeLessThan(0.01);
    // The person and the Live AI are told the sealed reading decided it.
    deviceStore.load(vented, 'three slots');
    for (let n = 0; n < 600; n++) deviceStore.sim.tick(20, 40);
    deviceStore.ticked(true);
    const look = snapshot().case as Record<string, unknown>;
    expect(String(look.sealedReadingShown ?? ''), JSON.stringify(look)).toMatch(/solved sealed/);
    expect(casePanelText()).toMatch(/the readings shown are the same case solved sealed/);
  }, 600_000);

  it('B/P1 where the moving air beats the walls, the moving solve is shown, not the sealed one', async () => {
    const r = settle(await ownCase(demoBoard(), 'two_slots'), 1500).readings() as Readings;
    expect(r.sealedReadingShown).toBe(false);
  }, 600_000);

  slow('B/P1 sweep: no part hotter with a fan than without, and none hotter without a fan than sealed, on three boards', async () => {
    for (const [name, board] of [['demo', demoBoard()], ['pic_programmer', kicadBoard('pic_programmer')], ['sonde_xilinx', kicadBoard('sonde_xilinx')]] as const) {
      const sealed = partsC(await ownCase(board, 'sealed'), 1200);
      for (const kind of ['two_slots', 'three_slots', 'small_far_slot'] as const) {
        const d = await ownCase(board, kind);
        const noFan = partsC(d, 1200);
        noneHotter(noFan, sealed, `${name}, ${kind}, no fan, against the case sealed`);
        for (const sizeMm of [25, 30, 40, 50]) for (const blows of ['in', 'out'] as const) {
          noneHotter(partsC(fanOn(d, 'xMin', sizeMm, blows), 1200), noFan, `${name}, ${kind}, ${sizeMm} mm fan on the left slot blowing ${blows}, against no fan`);
        }
      }
    }
  }, 7_200_000);
});

describe('Fix round 6, heat and state, P2 and the smaller items', () => {
  beforeEach(() => deviceStore.reset());

  it('B/P2-1 the starter box panel says its vents and fan are a rough guide', () => {
    expect(casePanelText(demoDevice())).toMatch(/rough guide/);
    expect(casePanelText(api.withSurroundings(demoDevice(), 'open_air'))).not.toMatch(/rough guide/);
  });

  it('K3 once the open-air flow gives up, neither the flow view nor the peak speed shows fan air', () => {
    const d = api.withFan(api.withSurroundings(demoBoard(), 'open_air'), { ...NEW_FAN, sizeMm: 40, fromSide: 'xMin' });
    const sim = new DeviceSim(d);
    // A breakdown at the finest cells and slowest lattice can't be made to order on a plain board, so the sim is put
    // where tick puts it then: given up, cooled as in still air.
    (sim as unknown as { flowGaveUp: boolean }).flowGaveUp = true;
    for (let n = 0; n < 5; n++) sim.tick(20, 40);
    expect(Math.max(...sim.fields().air.speed)).toBe(0);
    expect(sim.readings().airPeakMps).toBe(0);
  });

  it('B/P3-2 the agent\'s set_fan keeps the front side a fan brought into the starter box', async () => {
    const env = agentEnv();
    await runTool('set_case', { surroundings: 'open_air' }, env);
    await runTool('set_fan', { size_mm: 30, from_side: 'yMin' }, env);
    await runTool('set_case', { surroundings: 'starter_box' }, env);
    await runTool('set_fan', { size_mm: 40 }, env);
    await runTool('set_case', { surroundings: 'open_air' }, env);
    expect(deviceStore.get().device.fan?.fromSide).toBe('yMin');
  }, 120_000);

  it('B/P3-3 in your case a fan on a front opening takes the board\'s width as the forced film\'s length', async () => {
    const board = demoBoard();
    const ix = board.board.lengthMm / 2 + 8, iy = board.board.widthMm / 2 + 8;
    const r = await importMesh(stl('front-and-back', hollowCase(ix, iy, [{ wall: 'yMin', from: -10, to: 10 }, { wall: 'yMax', from: -10, to: 10 }])), board);
    const d = fanOn(r.device, 'yMin', 40, 'in');
    const sim = settle(d, 300), air = sim.fields().air, g = sim.fields().board;
    // The laminar flat plate over each board cell at the air speed above it, along y (the board's width), as the film
    // map takes it: h = max(6, 3.9 √(v / L)).
    const filmAlong = (lengthMm: number) => {
      let sum = 0;
      for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
        const ia = Math.min(air.nx - 1, Math.max(0, Math.floor(((i + 0.5) * g.dMm - air.originMm[0]) / air.dMm)));
        const ja = Math.min(air.ny - 1, Math.max(0, Math.floor(((j + 0.5) * g.dMm - air.originMm[1]) / air.dMm)));
        sum += Math.max(6, 3.9 * Math.sqrt(air.speed[ja * air.nx + ia] / (lengthMm * 1e-3)));
      }
      return sum / (g.nx * g.ny);
    };
    const mean = (sim as unknown as { meanTopFilmWm2K: () => number }).meanTopFilmWm2K();
    expect(Math.abs(filmAlong(board.board.lengthMm) - filmAlong(board.board.widthMm)) / mean, 'the two lengths give films far enough apart to tell').toBeGreaterThan(0.05);
    expect(Math.abs(mean - filmAlong(board.board.widthMm)) / mean).toBeLessThan(0.01);
  }, 300_000);

  it('B/P3-4 the fan note says its rating is the top of the range for its size', () => {
    const words = api.FAN_RATING_WORDS ?? 'FAN_RATING_WORDS is missing';
    expect(words).toMatch(/top of the range/);
    expect(casePanelText({ ...demoDevice(), fan: { ...NEW_FAN } })).toContain(words);
  });

  it('B/P3-5 the held-back note names what really holds the fan back', async () => {
    const board = demoBoard();
    // A 30 mm fan on the 20 mm left slot with only a 6 mm slot on the right: the far slot holds it back, not its own.
    const farHolds = fanOn(await ownCase(board, 'small_far_slot'), 'xMin', 30, 'in');
    const farNote = api.fanOpeningNote(farHolds) ?? '';
    expect(farNote).not.toMatch(/opening it sits on|fan sits on/);
    expect(farNote).toMatch(/other openings/);
    // A 50 mm fan on a 6 mm slot, with a 40 mm slot at the far end: its own slot holds it back.
    const ix = board.board.lengthMm / 2 + 8, iy = board.board.widthMm / 2 + 8;
    const r = await importMesh(stl('narrow-fan-slot', hollowCase(ix, iy, [{ wall: 'xMin', from: -3, to: 3 }, { wall: 'xMax', from: -20, to: 20 }])), board);
    expect(api.fanOpeningNote(fanOn(r.device, 'xMin', 50, 'in')) ?? '').toMatch(/wider than the 6 mm opening it sits on/);
  }, 120_000);
});
