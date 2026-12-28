/**
 * Live 0.3.1 fix round 5, case reading: one or more tests for each finding of docs/research/live-enclosure/FIX-BRIEF-5.md
 * Part B that a probe reproduced (K2, K3, K5, K6, N4, N5, N7, N8 with Q12, Q3), each failing on f353540 and passing
 * after its fix. The cases are plain hollow boxes of cuboids round the board, built the way the frozen acceptance file
 * builds them, or corpus cases from tests/fixtures/live/enclosure/realistic_cases.ts, with the feature each finding is
 * about added: never numbers tuned to pass.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import * as device from '../src/live/device/device';
import { demoDevice, NEW_FAN, type Device } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { airCellForOpenings, meshRegistry, sliceEnclosure, type EnclosureSlice } from '../src/live/device/enclosure';
import { bayJoinedThroughGap, roomWithCorridor, stlFile } from './fixtures/live/enclosure/realistic_cases';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];

/** A closed cuboid's twelve triangles, file mm (z up), each facing out. */
function cuboidTriangles([x0, y0, z0, x1, y1, z1]: Box): number[][][] {
  const p = (i: number, j: number, k: number) => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
  const quads = [[p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]];
  return quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]);
}

/** Closed cuboids as one ASCII STL (the frozen acceptance file's writer). */
function stl(name: string, boxes: Box[]): File {
  const facets = boxes.flatMap(cuboidTriangles).map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`);
  return new File([`solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`], `${name}.stl`);
}

/** The same cuboids as a geometry in the scene's own axes (y up), file x along the board and file y across it. */
function sceneGeometry(boxes: Box[]): THREE.BufferGeometry {
  const positions = boxes.flatMap(cuboidTriangles).flatMap((tri) => tri.flatMap(([x, y, z]) => [x, z, -y]));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return g;
}

/** A hole through one side wall: from..to along it and z0..z1 up it, file mm (full wall height when z is left out). */
interface Hole { wall: Wall; from: number; to: number; z0?: number; z1?: number }

/**
 * A hollow case round a board centered on the file's origin: ix by iy of inside half size (mm), walls t thick, h tall,
 * with holes through its side walls and extra boxes inside or outside it.
 */
function hollowCase(opts: { ix: number; iy: number; h?: number; t?: number; holes?: Hole[]; extra?: Box[] }): Box[] {
  const { ix, iy, h = 18.5, t = 2, holes = [], extra = [] } = opts;
  const ox = ix + t, oy = iy + t;
  const boxes: Box[] = [[-ox, -oy, 0, ox, oy, t], [-ox, -oy, h - t, ox, oy, h]];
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
/** A 200 x 150 mm board, where a grid fine enough for 3.5 mm slots stays within 1.6 x the starter box's cells. */
const bigBoard = (): Device => ({ ...demoDevice(), board: { ...demoDevice().board, lengthMm: 200, widthMm: 150 } });
/** Its case, 6 mm of air round it. */
const BIG = { ix: 106, iy: 81 };
/** Slots across the right wall, mm wide, centered at these file y. */
const slotsAt = (ys: number[], widthMm: number): Hole[] => ys.map((y) => ({ wall: 'xMax', from: y - widthMm / 2, to: y + widthMm / 2 }));

const read = (name: string, boxes: Box[], base: Device = demoDevice()) => importMesh(stl(name, boxes), base);
const boardOf = (d: Device) => ({ ...d.board, tallestPartMm: device.tallestPartMm(d) });
/** The case's slice as the device reads it. */
const sliceOf = (d: Device): EnclosureSlice => sliceEnclosure(meshRegistry.get(d.enclosure!.meshId)!, boardOf(d), device.airCellMm(d));
/** Air grid cells over the board's outline (by their middles) that the case holds as wall. */
function wallCellsOverBoard(s: EnclosureSlice, d: Device): number {
  let count = 0;
  for (let k = 0; k < s.nx * s.ny; k++) {
    const x = s.originMm[0] + ((k % s.nx) + 0.5) * s.dMm, y = s.originMm[1] + (Math.floor(k / s.nx) + 0.5) * s.dMm;
    if (x >= 0 && x <= d.board.lengthMm && y >= 0 && y <= d.board.widthMm && s.wall[k]) count++;
  }
  return count;
}

describe('Fix round 5, case reading: the import grid', () => {
  it('K2 a grille case is read on import at the finer air cells its own slots need, and a plain case that replaces it at the usual cells', async () => {
    const grille = await read('grille', hollowCase({ ...BIG, holes: [END_VENTS[0], ...slotsAt([-12, -6, 0, 6, 12], 3.5)] }), bigBoard());
    const grilleNotes = grille.notes.join(' ');
    expect(device.caseOpenings(grille.device).filter((o) => o.wall === 'xMax')).toHaveLength(5);
    expect(grilleNotes).toMatch(/5 openings narrower than 2 of the usual air cells \(4\.0 mm\) are read on finer air cells than usual .*: the right wall's 3\.5 mm openings \(5\)/);
    expect(grilleNotes).not.toMatch(/too small to move air/);
    expect(grilleNotes).toMatch(/Found 6 side-wall openings/);

    // The plain case that replaces it is read at the usual cells, not at the cells the grille's slots needed.
    const plain = await read('plain', hollowCase({ ...BIG, holes: END_VENTS }), grille.device);
    expect(device.airCellMm(plain.device)).toBe(device.usualAirCellMm(plain.device));
    expect(plain.notes.join(' ')).not.toMatch(/finer air cells/);
    expect(device.caseOpenings(plain.device).map((o) => o.wall)).toEqual(['xMin', 'xMax']);
  });

  it('K5 a finer air cell counts only where it opens a narrow slot, not where it seals it as too deep to cut through', () => {
    // The demo case with its right wall 62 mm deep round a 3.5 mm slot (a duct), the slot off the air cells' lines, and
    // its usual 20 mm left vent.
    const slot: Hole = { wall: 'xMax', from: 0.6 - 1.75, to: 0.6 + 1.75 };
    const duct: Box[] = [[53, -20, 2, 113, slot.from, 16.5], [53, slot.to, 2, 113, 20, 16.5]];
    const g = sceneGeometry(hollowCase({ ...DEMO, holes: [END_VENTS[0], slot], extra: duct }));
    const board = { ...demoDevice().board, tallestPartMm: 6 };
    // Too narrow for the usual 2 mm cells; on 1.75 mm cells wide enough, but its line on the grid runs too deep to cut.
    expect(sliceEnclosure(g, board, 2).tooSmall.map((o) => o.wall)).toEqual(['xMax']);
    expect(sliceEnclosure(g, board, 1.75).tooThickCount).toBe(1);
    const cellMm = airCellForOpenings(g, board, 2, 0.5, Infinity);
    const chosen = sliceEnclosure(g, board, cellMm);
    expect(chosen.tooThickCount).toBe(0);
    expect(chosen.openings.map((o) => o.wall)).toEqual(['xMin', 'xMax']);
  });

  it('K6 where the cost limit leaves some narrow openings shut, the note on finer cells names only those it opened', async () => {
    const r = await read('mixed grille', hollowCase({ ...BIG, holes: [END_VENTS[0], ...slotsAt([-12, -6, 0], 3.5), ...slotsAt([20, 24], 1.2)] }), bigBoard());
    const finer = r.notes.find((n) => /finer air cells than usual/.test(n));
    expect(finer, r.notes.join(' ')).toMatch(/^3 openings narrower than 2 of the usual air cells .*: the right wall's 3\.5 mm openings \(3\)\.$/);
    expect(r.notes.join(' ')).toMatch(/2 openings are narrower than 2 air cells .* and too small to move air in this view.*: the right wall's 1\.\d mm openings \(2\)\./);
    expect(device.caseOpenings(r.device)).toHaveLength(4);
  });
});

describe('Fix round 5, case reading: placing the case round the board', () => {
  it('K3 a port cutout below the air layer lines the case up with the board\'s USB connector', async () => {
    // Narrow end vents at the middle of each end, and a USB cutout low in the left wall at file y -17 to -8 (board y 11
    // to 20): turned half round, it faces the demo board's USB connector (board y 36 to 45, at the right edge).
    const vents: Hole[] = [{ wall: 'xMin', from: -6, to: 6 }, { wall: 'xMax', from: -6, to: 6 }];
    const r = await read('usb cutout', hollowCase({ ...DEMO, holes: [...vents, { wall: 'xMin', from: -17, to: -8, z0: 7, z1: 12 }] }));
    expect(device.surroundingsOf(r.device)).toBe('own_case');
    const cutout = sliceOf(r.device).offSliceOpenings;
    expect(cutout.map((o) => o.wall)).toEqual(['xMax']);
    expect(Math.abs(cutout[0].centerMm - 40.5)).toBeLessThanOrEqual(1);
    expect(r.notes.join(' ')).toMatch(/turned half round, so that the opening on its right side lines up with the board's USB/);
  });

  it('N8 and Q12 the board sits in the room whose outline holds it, not across a wall where the air inside is not a plain box', async () => {
    // A corridor round a block beside the board's room, and a battery bay joined to the room through a gap in its
    // divider: in both the outline of the air inside reaches well past the board's room.
    for (const [name, triangles] of [['room with a corridor', roomWithCorridor()], ['bay joined through a gap', bayJoinedThroughGap()]] as const) {
      const r = await importMesh(stlFile(name, triangles), demoDevice());
      expect(device.surroundingsOf(r.device), `${name}: ${r.notes.join(' ')}`).toBe('own_case');
      expect(wallCellsOverBoard(sliceOf(r.device), r.device), name).toBe(0);
      expect(r.notes.join(' '), name).toMatch(/put in the middle of the air inside it, 3[16] mm from the middle of its outside/);
    }
    // The corridor case's front vent is cut at its room's middle, board x 45.
    const corridor = await importMesh(stlFile('room with a corridor', roomWithCorridor()), demoDevice());
    const front = device.caseOpenings(corridor.device).find((o) => o.wall === 'yMin');
    expect(Math.abs(front!.centerMm - 45), JSON.stringify(front)).toBeLessThanOrEqual(1);
  });

  it('N4 a case the board does not fit is kept loaded in open air, to be picked again once the board fits', async () => {
    const tall: Device = { ...demoDevice(), parts: demoDevice().parts.map((p) => (p.id === 'bat' ? { ...p, heightMm: 14 } : p)) };
    const r = await read('low lid', hollowCase({ ...DEMO, holes: END_VENTS }), tall);
    expect(device.surroundingsOf(r.device)).toBe('open_air');
    expect(r.device.enclosure?.label).toBe('low lid');
    expect(r.notes.join(' ')).toMatch(/doesn't fit under the lid, so it opens in open air\. The case stays loaded/);
    expect(r.notes.join(' ')).not.toMatch(/drawn in place of the bench's box/);
    expect(() => device.withSurroundings(r.device, 'own_case')).toThrow(/doesn't fit under the lid/);
    // With the battery back to its own height, the same case stands as your case.
    const cased = device.withSurroundings({ ...r.device, parts: demoDevice().parts }, 'own_case');
    expect(device.caseOpenings(cased).map((o) => o.wall)).toEqual(['xMin', 'xMax']);
  });
});

describe('Fix round 5, case reading: files and finer grids', () => {
  it('N5 a .gltf that keeps its triangles in a separate .bin is refused with a note to export a .glb', async () => {
    const triangle = new Float32Array([0, 0, 0, 20, 0, 0, 0, 0, 20]);
    const gltf = (uri: string) => JSON.stringify({
      asset: { version: '2.0' }, buffers: [{ uri, byteLength: triangle.byteLength }], bufferViews: [{ buffer: 0, byteLength: triangle.byteLength }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [20, 0, 20] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
    });
    await expect(importMesh(new File([gltf('case.bin')], 'case.gltf'), demoDevice())).rejects.toThrow(/case\.gltf keeps its triangles in a separate file \(case\.bin\).*Export it as a \.glb/);
  });

  it('N7 a finer grid takes each opening it is asked to keep once, and names one it can\'t find again', async () => {
    const r = await read('vented', hollowCase({ ...DEMO, holes: END_VENTS }));
    const g = meshRegistry.get(r.device.enclosure!.meshId)!;
    const openings = device.caseOpenings(r.device);
    expect(sliceEnclosure(g, boardOf(r.device), 1, openings).openings.map((o) => o.wall)).toEqual(['xMin', 'xMax']);
    expect(() => sliceEnclosure(g, boardOf(r.device), 1, [openings[0], openings[0], openings[1]])).toThrow(/20 mm opening on its left wall was not found again on the finer air grid/);
  });

  it('Q3 a boss off to one side of a vent leaves the vent one opening whose middle is the vent\'s, where its fan stands', async () => {
    // A 6 mm boss against the right wall's inside face, at file y 2 to 8, in front of its 20 mm vent (file y -10 to 10).
    const r = await read('boss to one side', hollowCase({ ...DEMO, holes: END_VENTS, extra: [[45, 2, 2, 51, 8, 16.5]] }));
    const right = sliceOf(r.device).openings.find((o) => o.wall === 'xMax')!;
    expect(Math.abs(right.widthMm - 20), JSON.stringify(right)).toBeLessThanOrEqual(1);
    expect(Math.abs(right.centerMm - 28), JSON.stringify(right)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(right.yMm - right.centerMm), JSON.stringify(right)).toBeLessThanOrEqual(0.25);
    // On the wall's own line (board x 96 to 98), as a plain vent's middle is.
    expect(right.xMm).toBeGreaterThanOrEqual(96);
    expect(right.xMm).toBeLessThanOrEqual(98);
    const onIt = device.withFan(r.device, { ...NEW_FAN, onOpening: device.caseOpenings(r.device).findIndex((o) => o.wall === 'xMax') });
    expect(device.ownCaseFanSpot(onIt).xMm).toBeGreaterThanOrEqual(97);
  });
});
