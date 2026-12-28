/**
 * Live 0.3.1 enclosures, fix round 4, part A (file formats and placement): one check (or more) per finding of
 * docs/research/live-enclosure/FIX-BRIEF-4.md part A, each failing on 4bd9029 and passing after its fix. The cases are
 * watertight solids built from cells (tests/fixtures/live/enclosure/realistic_cases.ts), written out the way CAD tools
 * and slicers write them: binary STL, OBJ and 3MF, in the axes and units each format uses. Case frame: z up, mm, the
 * demo case 106 × 72 × 18.5 mm with 2 mm walls round the 90 × 56 mm demo board (file x = board x − 45, file y = board
 * y − 28), with a 20 mm vent through each end wall at board height unless a check says otherwise.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { demoDevice, type Device } from '../src/live/device/device';
import * as meshes from '../src/live/device/meshes';
import { importMesh } from '../src/live/device/meshes';
import { meshRegistry, sliceEnclosure } from '../src/live/device/enclosure';
import { importKicad } from '../src/live/device/kicad';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { boxyQuads, roundCase, threeMfFile, TinyDomParser, trianglesOf, type Point, type Triangle } from './fixtures/live/enclosure/realistic_cases';

const slow = process.env.SKIP_SLOW ? it.skip : it;

// ---- cases --------------------------------------------------------------------------------------------------------

type Block = [x0: number, x1: number, y0: number, y1: number, z0: number, z1: number];
const inBlock = ([x0, x1, y0, y1, z0, z1]: Block, x: number, y: number, z: number) => x > x0 && x < x1 && y > y0 && y < y1 && z > z0 && z < z1;

/**
 * A shelled case as one watertight solid: outside `outside`, walls, floor and lid 2 mm, less the `cuts` (vents and
 * cutouts), plus the `adds` (a divider, an ear). `step`, when given, adds grid lines that far apart, so every face is
 * made of many small ones, as a fine STL export has it.
 */
function shelledCase(outside: Block, cuts: Block[], adds: Block[] = [], step = 0): Triangle[] {
  const t = 2;
  const [x0, x1, y0, y1, z0, z1] = outside;
  const cavity: Block = [x0 + t, x1 - t, y0 + t, y1 - t, z0 + t, z1 - t];
  const blocks = [outside, cavity, ...cuts, ...adds];
  const lines = (axis: 0 | 1 | 2) => {
    const at = blocks.flatMap((b) => [b[2 * axis], b[2 * axis + 1]]);
    if (step > 0) for (let v = outside[2 * axis]; v < outside[2 * axis + 1]; v += step) at.push(v);
    return at;
  };
  const solidAt = (x: number, y: number, z: number) =>
    adds.some((b) => inBlock(b, x, y, z)) || (inBlock(outside, x, y, z) && !inBlock(cavity, x, y, z) && !cuts.some((b) => inBlock(b, x, y, z)));
  return trianglesOf(boxyQuads(lines(0), lines(1), lines(2), solidAt));
}

const DEMO_OUTSIDE: Block = [-53, 53, -36, 36, 0, 18.5];
/** The 20 mm vents through the demo case's end walls at board height (board y 18 to 38). */
const END_VENTS: Block[] = [[-54, -50.5, -10, 10, 5, 15], [50.5, 54, -10, 10, 5, 15]];
const ventedDemoCase = (): Triangle[] => shelledCase(DEMO_OUTSIDE, END_VENTS);

const mapPoints = (tris: Triangle[], f: (p: Point) => Point): Triangle[] => tris.map(([a, b, c]) => [f(a), f(b), f(c)]);
const scaled = (tris: Triangle[], s: number) => mapPoints(tris, ([x, y, z]) => [x * s, y * s, z * s]);
/** Turned about the vertical (file z) by this many degrees. */
const turnedAboutZ = (tris: Triangle[], deg: number) => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return mapPoints(tris, ([x, y, z]) => [c * x - s * y, s * x + c * y, z]);
};
/** As a y-up tool writes the same solid: its up along y, its depth along −z. */
const yUp = (tris: Triangle[]) => mapPoints(tris, ([x, y, z]) => [x, z, -y]);

function binaryStl(name: string, tris: Triangle[]): File {
  const buf = new ArrayBuffer(84 + 50 * tris.length), view = new DataView(buf);
  view.setUint32(80, tris.length, true);
  tris.forEach((tri, f) => tri.forEach((p, c) => p.forEach((v, a) => view.setFloat32(84 + 50 * f + 12 + 12 * c + 4 * a, v, true))));
  return new File([buf], `${name}.stl`);
}

function objFile(name: string, tris: Triangle[]): File {
  const lines = [`# ${name}`];
  tris.forEach((tri) => tri.forEach((p) => lines.push(`v ${p.join(' ')}`)));
  tris.forEach((_, f) => lines.push(`f ${3 * f + 1} ${3 * f + 2} ${3 * f + 3}`));
  return new File([lines.join('\n')], `${name}.obj`);
}

// ---- readings -----------------------------------------------------------------------------------------------------

const openingsOf = (d: Device) => device.caseOpenings(d);
const sliceOf = (d: Device) => sliceEnclosure(meshRegistry.get(d.enclosure!.meshId)!, { ...d.board, tallestPartMm: device.tallestPartMm(d) }, device.airCellMm(d));

/** Air cells from the board's middle to the case's inner wall, left and right, along a row at this board y. */
function airCellsToTheEndWalls(d: Device, boardYMm: number): [number, number] {
  const s = sliceOf(d);
  const j = Math.floor((boardYMm - s.originMm[1]) / s.dMm), i0 = Math.floor((d.board.lengthMm / 2 - s.originMm[0]) / s.dMm);
  const run = (step: number) => { let n = 0; for (let i = i0 + step; i >= 0 && i < s.nx && !s.wall[j * s.nx + i]; i += step) n++; return n; };
  return [run(-1), run(1)];
}

/** Expect the demo case's two 20 mm end vents, both at board y 28. */
function expectEndVents(d: Device, notes: string[]) {
  expect(device.surroundingsOf(d), notes.join(' ')).toBe('own_case');
  const openings = openingsOf(d);
  expect(openings.map((o) => o.wall), JSON.stringify(openings)).toEqual(['xMin', 'xMax']);
  for (const o of openings) {
    expect(Math.abs(o.centerMm - 28), JSON.stringify(o)).toBeLessThanOrEqual(2);
    expect(Math.abs(o.widthMm - 20), JSON.stringify(o)).toBeLessThanOrEqual(2);
  }
}

beforeAll(() => { (globalThis as { DOMParser?: unknown }).DOMParser = TinyDomParser; });
afterAll(() => { delete (globalThis as { DOMParser?: unknown }).DOMParser; });

// ---- P1 -----------------------------------------------------------------------------------------------------------

describe('Fix round 4, formats: P1', () => {
  it('a/P1-1 a 3MF (z-up by its spec) reads as the case, and a case its file stands on its side is stood on its largest flat face, with a note', async () => {
    const fromSlicer = await importMesh(threeMfFile('slicer case', ventedDemoCase()), demoDevice());
    expect(fromSlicer.partId).toBeNull();
    expectEndVents(fromSlicer.device, fromSlicer.notes);
    expect(fromSlicer.notes.join(' ')).not.toMatch(/stood on its file/);

    // An STL written y-up (as three.js and some mesh tools write it) and an OBJ written z-up (as CAD tools export it).
    for (const file of [binaryStl('y-up case', yUp(ventedDemoCase())), objFile('z-up case', ventedDemoCase())]) {
      const r = await importMesh(file, demoDevice());
      expect(r.partId, `${file.name}: ${r.notes.join(' ')}`).toBeNull();
      expectEndVents(r.device, r.notes);
      expect(r.notes.join(' '), file.name).toMatch(/lies on its side .* so it was stood on its file's [yz] axis instead, its largest flat face down/);
    }

    // Read the way its format has it, a case gets no such note.
    const asUsual = await importMesh(binaryStl('z-up case', ventedDemoCase()), demoDevice());
    expectEndVents(asUsual.device, asUsual.notes);
    expect(asUsual.notes.join(' ')).not.toMatch(/stood on its file/);
  }, 60_000);

  it('a/P1-2 a case of 300 000 triangles saves and reopens, and a solid over the shared limit is refused when it is dropped', async () => {
    // The vented demo case with every face cut into 0.5 mm squares, as a fine export has it.
    const fine = shelledCase(DEMO_OUTSIDE, END_VENTS, [], 0.5);
    expect(fine.length).toBeGreaterThan(250_000);
    const r = await importMesh(binaryStl('fine case', fine), demoDevice());
    expectEndVents(r.device, r.notes);
    const back = sceneFromJson(sceneToJson(r.device));
    expect(device.surroundingsOf(back.device), back.notes.join(' ')).toBe('own_case');
    expect(openingsOf(back.device)).toEqual(openingsOf(r.device));
    // The shape comes back exactly, corner for corner.
    const saved = meshRegistry.get(r.device.enclosure!.meshId)!.getAttribute('position').array;
    const reopened = meshRegistry.get(back.device.enclosure!.meshId)!.getAttribute('position').array;
    expect(reopened.length).toBe(saved.length);
    expect(reopened.every((v, k) => v === saved[k])).toBe(true);

    // One triangle over the limit (every triangle empty: only the count matters here) is refused at import, naming it.
    const limit = (meshes as unknown as { MAX_SOLID_TRIANGLES?: number }).MAX_SOLID_TRIANGLES ?? 2_500_000;
    const over = new ArrayBuffer(84 + 50 * (limit + 1));
    new DataView(over).setUint32(80, limit + 1, true);
    await expect(importMesh(new File([over], 'too fine.stl'), demoDevice())).rejects.toThrow(/more than the 2,500,000/);
  }, 180_000);

  slow('a/P1-2 a 2.2 million triangle case saves and reopens', async () => {
    // The vented demo case cut into 0.38 mm squares, each triangle then split in four at its edges' middles: over
    // 2.2 million triangles, as a very fine export has them, still closed (neighbours split their shared edge alike).
    const fine = shelledCase(DEMO_OUTSIDE, END_VENTS, [], 0.38).flatMap(([a, b, c]): Triangle[] => {
      const mid = (p: Point, q: Point): Point => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]];
    });
    expect(fine.length).toBeGreaterThan(2_200_000);
    const r = await importMesh(binaryStl('very fine case', fine), demoDevice());
    expectEndVents(r.device, r.notes);
    const back = sceneFromJson(sceneToJson(r.device));
    expect(device.surroundingsOf(back.device), back.notes.join(' ')).toBe('own_case');
    expect(openingsOf(back.device)).toEqual(openingsOf(r.device));
  }, 600_000);

  it('a/P1-4 the board sits in the middle of the air it is in: behind a battery bay\'s divider, and in a case with a mounting ear on one end', async () => {
    // A case 30 mm longer at its right end, with a divider shutting off that end as a battery bay. The board's room is
    // the 102 mm on the left of the divider; its front vent is cut at that room's middle, board x 45.
    const bay = shelledCase([-53, 83, -36, 36, 0, 18.5], [[-54, -50.5, -10, 10, 5, 15], [-7, 7, -37, -33.5, 5, 15]], [[51, 53, -34, 34, 2, 16.5]]);
    const inBay = await importMesh(binaryStl('battery bay case', bay), demoDevice());
    expect(device.surroundingsOf(inBay.device), inBay.notes.join(' ')).toBe('own_case');
    const front = openingsOf(inBay.device).find((o) => o.wall === 'yMin');
    expect(front, JSON.stringify(openingsOf(inBay.device))).toBeDefined();
    expect(Math.abs(front!.centerMm - 45), JSON.stringify(front)).toBeLessThanOrEqual(2);
    expect(inBay.notes.join(' ')).toMatch(/put in the middle of the air inside it, 1[456] mm from the middle of its outside/);

    // A 12 mm mounting ear on the left end, at the floor: the outside's middle moves 6 mm, the air inside doesn't.
    const ear = shelledCase(DEMO_OUTSIDE, END_VENTS, [[-65, -52.5, -8, 8, 0, 3]]);
    const eared = await importMesh(binaryStl('case with an ear', ear), demoDevice());
    expectEndVents(eared.device, eared.notes);
    // Along a row clear of the vents (board y 43), as much air left of the board's middle as right of it.
    const [left, right] = airCellsToTheEndWalls(eared.device, 43);
    expect(Math.abs(left - right), `${left} cells left, ${right} right`).toBeLessThanOrEqual(1);
    expect(eared.notes.join(' ')).toMatch(/put in the middle of the air inside it, [567] mm/);

    // A case the same all round keeps the board in the middle of its outside, with no note.
    const plain = await importMesh(binaryStl('plain case', ventedDemoCase()), demoDevice());
    expect(plain.notes.join(' ')).not.toMatch(/middle of the air inside it/);
  }, 60_000);
});

// ---- P2 -----------------------------------------------------------------------------------------------------------

describe('Fix round 4, formats: P2', () => {
  it('a/P2-1 a 3MF reads in the unit it names, and a file with no unit drawn in inches or centimeters reads as the case, with a note', async () => {
    const inches = await importMesh(threeMfFile('case in inches', scaled(ventedDemoCase(), 1 / 25.4), 'inch'), demoDevice());
    expectEndVents(inches.device, inches.notes);
    expect(inches.notes.join(' ')).toMatch(/Read in inches, as its file says/);
    expect(inches.device.enclosure!.lengthMm).toBeCloseTo(106, 1);

    for (const [unit, perMm, words] of [['inch', 1 / 25.4, 'inches'], ['cm', 1 / 10, 'centimeters']] as const) {
      const r = await importMesh(binaryStl(`case in ${unit}`, scaled(ventedDemoCase(), perMm)), demoDevice());
      expect(r.partId, r.notes.join(' ')).toBeNull();
      expectEndVents(r.device, r.notes);
      expect(r.device.enclosure!.lengthMm).toBeCloseTo(106, 1);
      expect(r.notes.join(' ')).toMatch(new RegExp(`names no unit, .* far too small to be a case round this board, so it was read in ${words}`));
    }

    // A small solid part in millimeters stays a small part: in inches it would be a solid block, not a hollow case.
    const block = trianglesOf(boxyQuads([-5, 5], [-4, 4], [0, 3], () => true));
    const part = await importMesh(binaryStl('small block', block), demoDevice());
    expect(part.partId).not.toBeNull();
    expect(part.notes.join(' ')).not.toMatch(/read in/i);
  }, 60_000);

  it('a/P2-5 a case turned in its file opens on the same board side: its cutout at the board\'s USB connector, turned either way', async () => {
    // The demo board's USB connector sits at its right edge, board y 36 to 45. The case has a 13 mm cutout for it in its
    // right end (board y 34 to 47) and a 20 mm vent in its left end.
    const usbCase = shelledCase(DEMO_OUTSIDE, [[-54, -50.5, -10, 10, 5, 15], [50.5, 54, 6, 19, 5, 15]]);
    for (const deg of [0, 90, -90, 180]) {
      const r = await importMesh(binaryStl(`usb case turned ${deg}`, turnedAboutZ(usbCase, deg)), demoDevice());
      expect(device.surroundingsOf(r.device), `${deg}°: ${r.notes.join(' ')}`).toBe('own_case');
      const cutout = openingsOf(r.device).find((o) => Math.abs(o.widthMm - 13) <= 2);
      expect(cutout?.wall, `${deg}°: ${JSON.stringify(openingsOf(r.device))}`).toBe('xMax');
      expect(Math.abs(cutout!.centerMm - 40.5)).toBeLessThanOrEqual(2);
      if (deg === 180) expect(r.notes.join(' ')).toMatch(/turned half round, so that the opening on its right side lines up with the board's USB/);
    }
  }, 60_000);

  it('a/P2-6 a case at an angle in its file is turned square by its longest straight wall, with a note; a round case is left as it is', async () => {
    for (const deg of [30, 45, 12]) {
      const r = await importMesh(binaryStl(`case at ${deg}`, turnedAboutZ(ventedDemoCase(), deg)), demoDevice());
      expectEndVents(r.device, r.notes);
      expect(r.device.enclosure!.lengthMm).toBeCloseTo(106, 0);
      expect(r.device.enclosure!.widthMm).toBeCloseTo(72, 0);
      expect(r.notes.join(' ')).toMatch(new RegExp(`turned ${deg}° in its file, so it was turned square by its longest straight wall`));
    }
    const round = await importMesh(binaryStl('round case', roundCase([0, 180])), demoDevice());
    expect(device.surroundingsOf(round.device)).toBe('own_case');
    expect(round.notes.join(' ')).not.toMatch(/turned square/);
  }, 60_000);
});

// ---- P3 -----------------------------------------------------------------------------------------------------------

describe('Fix round 4, formats: P3', () => {
  it('a/P3-3 a base and its lid laid out side by side, as on a print plate, open in open air and say what they look like', async () => {
    // A 12 mm open-top base and, beside it, its 6.5 mm lid upside down, as a slicer lays them out to print.
    const base = trianglesOf(boxyQuads([-53, -51, 51, 53], [-36, -34, -10, 10, 34, 36], [0, 2, 6, 11, 12],
      (x, y, z) => x > -53 && x < 53 && y > -36 && y < 36 && z > 0 && z < 12 && !(x > -51 && x < 51 && y > -34 && y < 34 && z > 2) && !(Math.abs(x) > 51 && Math.abs(y) < 10 && z > 6 && z < 11)));
    const lid = trianglesOf(boxyQuads([-53, -51, 51, 53], [41, 43, 111, 113], [0, 2, 6.5],
      (x, y, z) => x > -53 && x < 53 && y > 41 && y < 113 && z > 0 && z < 6.5 && !(x > -51 && x < 51 && y > 43 && y < 111 && z > 2)));
    const ecc83 = importKicad(readFileSync(new URL('./fixtures/live/kicad/ecc83-pp.kicad_pcb', import.meta.url), 'utf8'), demoDevice()).device;
    for (const board of [demoDevice(), ecc83]) {
      const r = await importMesh(binaryStl('base and lid on a plate', [...base, ...lid]), board);
      expect(device.surroundingsOf(r.device), r.notes.join(' ')).toBe('open_air');
      expect(r.notes.join(' ')).toMatch(/looks like a case's parts laid out side by side \(as on a print plate\)/);
    }
  }, 60_000);
});
