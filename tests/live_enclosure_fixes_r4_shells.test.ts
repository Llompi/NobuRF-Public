/**
 * Live 0.3.1 enclosures, fix round 4, part B (shells, seat and openings): one check (or more) per finding of
 * docs/research/live-enclosure/FIX-BRIEF-4.md this part fixes (a/P1-3, a/P1-5, a/P2-2, a/P2-3 with b/P2-4, a/P2-4,
 * and the a/P3 lid and floor notes), each failing on 4bd9029 and passing after its fix. The cases are plain hollow
 * boxes of cuboids round the board, built the way the frozen acceptance file builds them (a soup of closed boxes, as
 * many exporters write them), with the feature each finding is about added: never numbers tuned to pass.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { DeviceSim, demoDevice, NEW_FAN, type Device } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { importKicad } from '../src/live/device/kicad';
import { meshRegistry, sliceEnclosure, type EnclosureSlice } from '../src/live/device/enclosure';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];

/** Closed cuboids as one ASCII STL (the frozen acceptance file's writer), every facet twice over when doubled. */
function stl(name: string, boxes: Box[], doubled = false): File {
  const tri = (a: number[], b: number[], c: number[]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`;
  const facets: string[] = [];
  for (const [x0, y0, z0, x1, y1, z1] of boxes) {
    const p = (i: number, j: number, k: number) => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
    const quads = [[p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
      [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]];
    for (const [a, b, c, d] of quads) facets.push(tri(a, b, c), tri(a, c, d));
  }
  const all = doubled ? [...facets, ...facets] : facets;
  return new File([`solid ${name}\n${all.join('\n')}\nendsolid ${name}\n`], `${name}.stl`);
}

/** A hole through one side wall: from..to along it and z0..z1 up it, file mm (full wall height when z is left out). */
interface Hole { wall: Wall; from: number; to: number; z0?: number; z1?: number }

/** A plate x0..x1 by y0..y1 by z0..z1 with a rectangular hole hx0..hx1 by hy0..hy1 through it, as four strips. */
function plateWithHole([x0, y0, z0, x1, y1, z1]: Box, [hx0, hy0, hx1, hy1]: [number, number, number, number]): Box[] {
  return [[x0, y0, z0, hx0, y1, z1], [hx1, y0, z0, x1, y1, z1], [hx0, y0, z0, hx1, hy0, z1], [hx0, hy1, z0, hx1, y1, z1]];
}

/**
 * A hollow case round a board centered on the file's origin: ix by iy of inside half size (mm), walls t thick, h tall,
 * with holes through its side walls and extra boxes (standoffs, posts) inside. floor and lid replace the plain plates.
 */
function hollowCase(opts: { ix: number; iy: number; h?: number; t?: number; holes?: Hole[]; extra?: Box[]; floor?: Box[]; lid?: Box[] }): Box[] {
  const { ix, iy, h = 18.5, t = 2, holes = [], extra = [] } = opts;
  const ox = ix + t, oy = iy + t;
  const boxes: Box[] = [...(opts.floor ?? [[-ox, -oy, 0, ox, oy, t]]), ...(opts.lid ?? [[-ox, -oy, h - t, ox, oy, h]])];
  for (const wall of ['xMin', 'xMax', 'yMin', 'yMax'] as Wall[]) {
    const alongY = wall === 'xMin' || wall === 'xMax';
    const [r0, r1] = alongY ? [-oy, oy] : [-ix, ix];
    const make = (a0: number, a1: number, z0: number, z1: number): Box => (wall === 'xMin' ? [-ox, a0, z0, -ix, a1, z1] : wall === 'xMax' ? [ix, a0, z0, ox, a1, z1]
      : wall === 'yMin' ? [a0, -oy, z0, a1, -iy, z1] : [a0, iy, z0, a1, oy, z1]);
    let at = r0;
    for (const hole of holes.filter((o) => o.wall === wall).sort((a, b) => a.from - b.from)) {
      const z0 = hole.z0 ?? t, z1 = hole.z1 ?? h - t;
      boxes.push(make(at, hole.from, t, h - t));
      if (z0 > t) boxes.push(make(hole.from, hole.to, t, z0));
      if (z1 < h - t) boxes.push(make(hole.from, hole.to, z1, h - t));
      at = hole.to;
    }
    boxes.push(make(at, r1, t, h - t));
  }
  return [...boxes, ...extra];
}

/** The demo board's case (6 mm of air round its 90 x 56 mm board), with the starter box's two 20 mm end vents. */
const DEMO = { ix: 51, iy: 34 };
const END_VENTS: Hole[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }];
/** Four spots under the demo board's corners, file mm (the board spans x -45..45, y -28..28). */
const UNDER_CORNERS: Array<[number, number]> = [[-41, -24], [41, -24], [-41, 24], [41, 24]];
/** A square column of half size r round (x, y), from z0 to z1. */
const column = ([x, y]: [number, number], r: number, z0: number, z1: number): Box => [x - r, y - r, z0, x + r, y + r, z1];

const read = (name: string, boxes: Box[], base: Device = demoDevice(), doubled = false) => importMesh(stl(name, boxes, doubled), base);
/** The case's slice as the device reads it. */
const sliceOf = (d: Device): EnclosureSlice =>
  sliceEnclosure(meshRegistry.get(d.enclosure!.meshId)!, { ...d.board, tallestPartMm: Math.max(0, ...d.parts.map((p) => p.heightMm)) }, device.airCellMm(d));
const kicad = (file: string) => importKicad(readFileSync(new URL(`./fixtures/live/kicad/${file}`, import.meta.url), 'utf8'), demoDevice()).device;

/** Mass in and out through the openings after the flow has settled, m³/s. */
function settledFlows(d: Device, ticks = 600) {
  const sim = new DeviceSim(d);
  for (let n = 0; n < ticks; n++) sim.tick(20, 30);
  const flows = sim.openingFlows();
  return {
    inM3s: flows.filter((f) => f.inM3s > 0).reduce((s, f) => s + f.inM3s, 0),
    outM3s: -flows.filter((f) => f.inM3s < 0).reduce((s, f) => s + f.inM3s, 0),
  };
}

describe('Fix round 4, shells, seat and openings: P1', () => {
  it('a/P1-3 six unjoined plates that overlap at every edge read as one sealed box', async () => {
    const [ox, oy, h, t] = [53, 36, 18.5, 2];
    const plates: Box[] = [[-ox, -oy, 0, ox, oy, t], [-ox, -oy, h - t, ox, oy, h], [-ox, -oy, 0, ox, -oy + t, h], [-ox, oy - t, 0, ox, oy, h], [-ox, -oy, 0, -ox + t, oy, h], [ox - t, -oy, 0, ox, oy, h]];
    const r = await read('six plates', plates);
    expect(device.surroundingsOf(r.device)).toBe('own_case');
    expect(device.caseOpenings(r.device)).toEqual([]);
    const notes = r.notes.join(' ');
    expect(notes).not.toMatch(/turned round/);
    expect(notes).not.toMatch(/thin wall/);
    expect(notes).not.toMatch(/lid or floor has openings/);
  });

  it('a/P1-3 unjoined plates round two vents read the two vents and nothing else', async () => {
    const [ox, oy, h, t] = [53, 36, 18.5, 2];
    // Floor, lid and the long walls are whole plates; each end wall is two plates either side of its 20 mm vent.
    const plates: Box[] = [[-ox, -oy, 0, ox, oy, t], [-ox, -oy, h - t, ox, oy, h], [-ox, -oy, 0, ox, -oy + t, h], [-ox, oy - t, 0, ox, oy, h],
      [-ox, -oy, 0, -ox + t, -10, h], [-ox, 10, 0, -ox + t, oy, h], [ox - t, -oy, 0, ox, -10, h], [ox - t, 10, 0, ox, oy, h]];
    const r = await read('unjoined plates', plates);
    expect(device.caseOpenings(r.device).map((o) => [o.wall, Math.round(o.widthMm)])).toEqual([['xMin', 20], ['xMax', 20]]);
  });

  it('a/P1-3 a case with every triangle exported twice reads as the case once', async () => {
    const r = await read('doubled', hollowCase({ ...DEMO, holes: END_VENTS }), demoDevice(), true);
    expect(device.surroundingsOf(r.device)).toBe('own_case');
    expect(device.caseOpenings(r.device).map((o) => [o.wall, Math.round(o.widthMm)])).toEqual([['xMin', 20], ['xMax', 20]]);
  });

  it('a/P1-5 the board rests on its standoffs, not on the tips of the locating pins through its holes', async () => {
    const extra = [...UNDER_CORNERS.map((c) => column(c, 3, 2, 6)), ...UNDER_CORNERS.map((c) => column(c, 1.2, 6, 9.5))];
    const r = await read('standoffs with pins', hollowCase({ ...DEMO, holes: END_VENTS, extra }));
    expect(device.surroundingsOf(r.device)).toBe('own_case');
    const s = sliceOf(r.device);
    expect(s.boardSeat).toBe('standoffs');
    expect(s.boardAboveFloorMm).toBeCloseTo(4, 1);
  });

  it('a/P1-5 screw posts that run from the floor to the lid seat the board on their shoulders', async () => {
    const extra = [...UNDER_CORNERS.map((c) => column(c, 3, 2, 5)), ...UNDER_CORNERS.map((c) => column(c, 1.3, 5, 16.5))];
    const r = await read('posts with shoulders', hollowCase({ ...DEMO, holes: END_VENTS, extra }));
    const s = sliceOf(r.device);
    expect(s.boardSeat).toBe('standoffs');
    expect(s.boardAboveFloorMm).toBeCloseTo(3, 1);
    expect(r.notes.join(' ')).not.toMatch(/No standoffs were found/);
  });

  it('a/P1-5 posts to the lid with no shoulder say the seat is assumed because of them, not that none were found', async () => {
    const r = await read('plain posts', hollowCase({ ...DEMO, holes: END_VENTS, extra: UNDER_CORNERS.map((c) => column(c, 2, 2, 16.5)) }));
    const s = sliceOf(r.device);
    expect(s.boardSeat).toBe('assumed');
    const notes = r.notes.join(' ');
    expect(notes).toMatch(/posts under the board run from the floor to the lid/i);
    expect(notes).not.toMatch(/No standoffs were found/);
  });
});

describe('Fix round 4, shells, seat and openings: P2', () => {
  it('a/P2-2 a USB cutout at board height, under the slice, is named in the notes by wall and height', async () => {
    // The board sits 5.7 mm over the 2 mm floor (its top face 9.3 mm up the file); the slice is 4.5 mm over that.
    const usb: Hole = { wall: 'xMax', from: -4.5, to: 4.5, z0: 9.3, z1: 12.8 };
    const r = await read('usb cutout', hollowCase({ ...DEMO, holes: [END_VENTS[0], usb] }));
    expect(device.caseOpenings(r.device).map((o) => o.wall)).toEqual(['xMin']);
    const s = sliceOf(r.device);
    expect(s.offSliceOpenings).toHaveLength(1);
    const [seen] = s.offSliceOpenings;
    expect(seen.wall).toBe('xMax');
    expect(Math.abs(seen.widthMm - 9)).toBeLessThanOrEqual(1);
    // Its height over the 2 mm floor, 7.3 to 10.8 mm, to within the 1 mm the walls are read at.
    expect(Math.abs(seen.lowMm - 7.3)).toBeLessThanOrEqual(1);
    expect(Math.abs(seen.highMm - 10.8)).toBeLessThanOrEqual(1);
    expect(r.notes.join(' ')).toMatch(/outside the air layer.*9 mm opening on its right wall/);
  });

  it('a/P2-2 a vent high on a wall, over the slice, is named in the notes', async () => {
    const r = await read('high vent', hollowCase({ ...DEMO, holes: [END_VENTS[0], { wall: 'xMax', from: -10, to: 10, z0: 15, z1: 16.3 }] }));
    expect(sliceOf(r.device).offSliceOpenings.map((o) => o.wall)).toEqual(['xMax']);
    expect(r.notes.join(' ')).toMatch(/20 mm opening on its right wall/);
  });

  it('a/P2-2 a case lying open side down in its file is turned over, says so, and reads as the open-top base it is', async () => {
    // An open-top base with two end vents, written upside down: (x, y, z) to (x, -y, h - z), a turn about x.
    const h = 18.5;
    const base = hollowCase({ ...DEMO, holes: END_VENTS.map((v) => ({ ...v, z1: h })), lid: [] }).map(([x0, y0, z0, x1, y1, z1]) => [x0, -y1, h - z1, x1, -y0, h - z0] as Box);
    const r = await read('cover open side down', base);
    expect(r.notes.join(' ')).toMatch(/open side down.*turned over/);
    // Turned up, it is a base with no lid, which fix round 6 (A/P2-2) opens in open air with a note, as the same base
    // written open side up does: never as a closed box.
    expect(device.surroundingsOf(r.device)).toBe('open_air');
    expect(r.notes.join(' ')).toMatch(/has no lid over the board/);
    const upright = await read('open-top base', hollowCase({ ...DEMO, holes: END_VENTS.map((v) => ({ ...v, z1: h })), lid: [] }));
    expect(device.surroundingsOf(upright.device)).toBe('open_air');
  });

  it('a/P2-3 and b/P2-4 mass in equals mass out on narrow slots and on KiCad boards, read on the solver\'s own cells', async () => {
    // Four 4 mm slots on the right wall, the fan blowing in on the left vent.
    const slots: Hole[] = [-15, -5, 5, 15].map((y) => ({ wall: 'xMax', from: y - 2, to: y + 2 }));
    const narrow = await read('four slots', hollowCase({ ...DEMO, holes: [END_VENTS[0], ...slots] }));
    expect(device.caseOpenings(narrow.device)).toHaveLength(5);
    const onSlots = settledFlows(device.withFan(narrow.device, { ...NEW_FAN, sizeMm: 40, onOpening: 0 }));
    expect(Math.abs(onSlots.inM3s - onSlots.outM3s) / onSlots.inM3s).toBeLessThan(0.01);

    // A KiCad board on its finer air cells, in a case with 12 mm of air round it, a 50 mm fan drawing air out.
    for (const file of ['ecc83-pp.kicad_pcb', 'sonde_xilinx.kicad_pcb']) {
      const board = { ...kicad(file), fan: null };
      const r = await read(file, hollowCase({ ix: board.board.lengthMm / 2 + 12, iy: board.board.widthMm / 2 + 12, holes: END_VENTS }), board);
      expect(device.surroundingsOf(r.device), file).toBe('own_case');
      const flows = settledFlows(device.withFan(r.device, { ...NEW_FAN, sizeMm: 50, onOpening: 1, blows: 'out' }));
      expect(Math.abs(flows.inM3s - flows.outM3s) / flows.inM3s, file).toBeLessThan(0.01);
    }
  }, 300_000);

  it('a/P2-4 a grille too narrow for the usual air cells gets finer cells, within S11\'s cost limit', async () => {
    // A 200 x 150 mm board, where a grid fine enough for 3.5 mm slots stays within 1.6 x the starter box's cells.
    const big: Device = { ...demoDevice(), board: { ...demoDevice().board, lengthMm: 200, widthMm: 150 } };
    const slots: Hole[] = [-12, -6, 0, 6, 12].map((y) => ({ wall: 'xMax', from: y - 1.75, to: y + 1.75 }));
    const r = await read('grille', hollowCase({ ix: 106, iy: 81, holes: [END_VENTS[0], ...slots] }), big);
    const openings = device.caseOpenings(r.device);
    expect(openings.filter((o) => o.wall === 'xMax')).toHaveLength(5);
    expect(r.notes.join(' ')).toMatch(/finer air cells than usual/);
    const own = new DeviceSim(device.withFan(r.device, { ...NEW_FAN, onOpening: 0 })).fields().air;
    const box = new DeviceSim({ ...r.device, surroundings: 'starter_box', enclosure: null }).fields().air;
    expect(own.dMm).toBeLessThan(box.dMm);
    expect(own.nx * own.ny).toBeLessThanOrEqual(1.6 * box.nx * box.ny);
  });

  it('a/P2-4 where the cost limit stops it, the note names the openings too narrow to model', async () => {
    const slots: Hole[] = [-11, -5.5, 0, 5.5, 11].map((y) => ({ wall: 'xMax', from: y - 1.5, to: y + 1.5 }));
    const r = await read('demo grille', hollowCase({ ...DEMO, holes: [END_VENTS[0], ...slots] }));
    expect(device.caseOpenings(r.device).map((o) => o.wall)).toEqual(['xMin']);
    expect(r.notes.join(' ')).toMatch(/too small to move air.*right wall's 3\.0 mm openings \(5\)/);
  });
});

describe('Fix round 4, shells, seat and openings: P3', () => {
  it('a/P3-1 a label recess, feet round the floor and a screw hole in an ear are not holes into the case; a lid vent is', async () => {
    const [ox, oy, h, t] = [53, 36, 18.5, 2];
    const lidNote = /lid or floor has openings/;
    // A 0.6 mm label recess on top of the lid.
    const label = await read('label recess', hollowCase({ ...DEMO, holes: END_VENTS, lid: [[-ox, -oy, h - t, ox, oy, h - 0.6], ...plateWithHole([-ox, -oy, h - 0.6, ox, oy, h], [-20, -12, 20, 12])] }));
    expect(label.notes.join(' ')).not.toMatch(lidNote);
    // A 1 mm rim of feet round the underside, recessed inside it.
    const feet = await read('rim feet', hollowCase({ ...DEMO, holes: END_VENTS, floor: [[-ox, -oy, 0, ox, oy, t], ...plateWithHole([-ox, -oy, -1, ox, oy, 0], [-ox + 3, -oy + 3, ox - 3, oy - 3])] }));
    expect(feet.notes.join(' ')).not.toMatch(lidNote);
    // A mounting ear off the left end with a screw hole through it.
    const ear = await read('ear', hollowCase({ ...DEMO, holes: END_VENTS, extra: plateWithHole([-ox - 12, -8, 0, -ox, 8, 3], [-ox - 8, -2, -ox - 4, 2]) }));
    expect(ear.notes.join(' ')).not.toMatch(lidNote);
    // A real vent through the lid.
    const vent = await read('lid vent', hollowCase({ ...DEMO, holes: END_VENTS, lid: plateWithHole([-ox, -oy, h - t, ox, oy, h], [-10, -10, 10, 10]) }));
    expect(vent.notes.join(' ')).toMatch(lidNote);
  });
});
