/**
 * Live 0.3.1 fix round 10, reading a solid in a guessed unit: one or more tests for each finding of
 * docs/research/live-enclosure/FIX-BRIEF-10.md (P1-1, P2-1, P2-2, P3-1), each failing on 6389223 and passing after its
 * fix, plus guards that pass on both. The cases are the corpus's box case (tests/fixtures/live/enclosure/realistic_cases.ts)
 * with the vents, grilles and port cutouts real cases have, scaled to the unit a file with no unit of its own may really
 * be in; the small parts are open shells whose opening starts above an inside lip, as connector shells and battery
 * holders are drawn.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { demoDevice, type Device } from '../src/live/device/device';
import { importKicad } from '../src/live/device/kicad';
import { importMesh } from '../src/live/device/meshes';
import { boxyQuads, caseAround, caseAroundSizes, scaledBy, trianglesOf, wallCut, type Block, type CaseAround, type Point, type Triangle, type Wall } from './fixtures/live/enclosure/realistic_cases';

/** Triangles as one binary STL. */
function binaryStlBytes(tris: Triangle[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(84 + 50 * tris.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, tris.length, true);
  tris.forEach((tri, n) => tri.forEach((p, c) => p.forEach((v, a) => view.setFloat32(84 + 50 * n + 12 + 12 * c + 4 * a, v, true))));
  return bytes;
}
const binaryStl = (name: string, tris: Triangle[]) => new File([binaryStlBytes(tris)], `${name.replace(/[^A-Za-z0-9]+/g, '-')}.stl`);

/** Triangles as an OBJ file, its corners as they are: OBJ is read y-up, so a z-up solid lies on its side in it. */
function objFile(name: string, tris: Triangle[]): File {
  const lines = [`# ${name}`];
  tris.forEach((tri) => tri.forEach((p) => lines.push(`v ${p.join(' ')}`)));
  tris.forEach((_, f) => lines.push(`f ${3 * f + 1} ${3 * f + 2} ${3 * f + 3}`));
  return new File([lines.join('\n')], `${name.replace(/[^A-Za-z0-9]+/g, '-')}.obj`);
}

const movedPoints = (tris: Triangle[], move: (p: Point) => Point): Triangle[] => tris.map((tri) => tri.map(move) as Triangle);

const kicadBoard = (name: string): Device => importKicad(readFileSync(new URL(`./fixtures/live/kicad/${name}.kicad_pcb`, import.meta.url), 'utf8'), demoDevice()).device;

/** A case 24 mm tall round the board, its walls, floor and lid 2 mm thick, 6 mm of air round the board. */
const caseShapeFor = (d: Device): CaseAround => ({ L: d.board.lengthMm, W: d.board.widthMm, h: 24 });

/** An opening through a side wall from 6 to 17 mm over the case's bottom, from along0 to along1 (file mm). */
const ventFrom = (shape: CaseAround, wall: Wall, along0: number, along1: number): Block => wallCut(shape, wall, (along0 + along1) / 2, along1 - along0, 6, 17);

/** 20 mm vents in both ends of the case. */
const endVents = (shape: CaseAround): Block[] => [ventFrom(shape, 'xMin', -10, 10), ventFrom(shape, 'xMax', -10, 10)];

/** A grille of slots slotMm wide with barMm bars between, centered on a long side, over share of its inside length. */
function grille(shape: CaseAround, wall: 'yMin' | 'yMax', share: number, slotMm: number, barMm: number): Block[] {
  const span = 2 * caseAroundSizes(shape).ix * share;
  const slots = Math.floor((span + barMm) / (slotMm + barMm));
  const first = -(slots * slotMm + (slots - 1) * barMm) / 2;
  return Array.from({ length: slots }, (_, k) => ventFrom(shape, wall, first + k * (slotMm + barMm), first + k * (slotMm + barMm) + slotMm));
}

/**
 * A case cut as a Raspberry Pi's is: three port cutouts in one end with bars between, a card slot in the other, and
 * three cutouts in a long side.
 */
function portCase(shape: CaseAround): Triangle[] {
  const { ix, iy } = caseAroundSizes(shape);
  return caseAround({
    ...shape,
    cuts: [
      ventFrom(shape, 'xMax', -iy + 3, -iy + 18), ventFrom(shape, 'xMax', -iy + 20, -iy + 35), ventFrom(shape, 'xMax', -iy + 37, -iy + 54),
      ventFrom(shape, 'xMin', -6, 6),
      ventFrom(shape, 'yMin', -ix + 8, -ix + 18), ventFrom(shape, 'yMin', -ix + 24, -ix + 32), ventFrom(shape, 'yMin', -ix + 38, -ix + 46),
    ],
  });
}

/** Expects the file to read as the case round the board, in this unit, with openings this wide on these walls. */
async function expectTheCase(label: string, file: File, d: Device, unitWord: string, openings: Array<[Wall, number]>): Promise<void> {
  const r = await importMesh(file, d);
  const said = r.notes.join(' ');
  expect(device.surroundingsOf(r.device), `${label}: ${said}`).toBe('own_case');
  expect(said, label).toMatch(new RegExp(`read in ${unitWord}`));
  expect(device.caseOpenings(r.device).map((o) => [o.wall, Math.round(o.widthMm)]), `${label}: ${said}`).toEqual(openings);
}

/** Expects the solid to be added as a part, the case left as it was, never read as a case in a guessed unit. */
async function expectAPart(label: string, tris: Triangle[], d: Device): Promise<void> {
  const r = await importMesh(binaryStl(label, tris), d);
  const said = r.notes.join(' ');
  expect(r.partId, `${label}: ${said}`).not.toBeNull();
  expect(r.device.enclosure, label).toBe(d.enclosure);
  expect(said, label).not.toMatch(/read in (centimeters|inches)|case round the board/);
}

const within = (v: number, lo: number, hi: number) => v > lo && v < hi;
/** A solid box from lo to hi, file mm. */
const inBox = (lo: Point, hi: Point) => (x: number, y: number, z: number) => within(x, lo[0], hi[0]) && within(y, lo[1], hi[1]) && within(z, lo[2], hi[2]);

/**
 * A sheet-metal RJ45 jack shield, 16 × 21 × 14 mm, 0.5 mm sheet: its plug opening, 12 mm wide and 9 mm tall, starts
 * lipMm over its bottom, above the lip the sheet leaves under it.
 */
function rj45SheetShell(lipMm: number): Triangle[] {
  const outside = inBox([-8, -10.5, 0], [8, 10.5, 14]), inside = inBox([-7.5, -10, 0.5], [7.5, 10, 13.5]), plugOpening = inBox([-6, -12, lipMm], [6, -9, lipMm + 9]);
  return trianglesOf(boxyQuads([-8, -7.5, -6, 6, 7.5, 8], [-10.5, -10, 10, 10.5], [0, 0.5, lipMm, lipMm + 9, 13.5, 14],
    (x, y, z) => outside(x, y, z) && !inside(x, y, z) && !plugOpening(x, y, z)));
}

/** A D-sub 9 shell, 31 × 13 × 12 mm: a 19 × 8 mm front opening from 2 mm up, into a 25 × 10 × 9 mm inside from 1 mm up. */
function dSubShell(): Triangle[] {
  const outside = inBox([-15.5, -6.5, 0], [15.5, 6.5, 12]), inside = inBox([-12.5, -5.5, 1], [12.5, 5.5, 10]), front = inBox([-9.5, -7, 2], [9.5, -5, 10]);
  return trianglesOf(boxyQuads([-15.5, -12.5, -9.5, 9.5, 12.5, 15.5], [-6.5, -5.5, 5.5, 6.5], [0, 1, 2, 10, 12],
    (x, y, z) => outside(x, y, z) && !inside(x, y, z) && !front(x, y, z)));
}

/** An 18650 cell holder, 22 × 80 × 20 mm, open at its top but for retaining lips 3 mm wide along both long edges. */
function holder18650WithLips(): Triangle[] {
  const lipMm = 3;
  const outside = inBox([-11, -40, 0], [11, 40, 20]);
  return trianglesOf(boxyQuads([-11, -10, -10 + lipMm, 10 - lipMm, 10, 11], [-40, -38, 38, 40], [0, 1, 19, 20],
    (x, y, z) => outside(x, y, z) && !(z > 1 && Math.abs(y) < 38 && Math.abs(x) < 10 && (z < 19 || Math.abs(x) < 10 - lipMm))));
}

/** Stood on its side: the file's x axis up. */
const onItsSide = (tris: Triangle[]) => movedPoints(tris, ([x, y, z]) => [z, y, -x]);

/**
 * The demo board's case with 20 mm end vents and grilles of 5 mm slots and 3 mm bars over 60 % of both long sides, and
 * the openings it has.
 */
function grilledDemoCase(): { tris: Triangle[]; openings: Array<[Wall, number]> } {
  const shape = caseShapeFor(demoDevice());
  const slots = { yMin: grille(shape, 'yMin', 0.6, 5, 3), yMax: grille(shape, 'yMax', 0.6, 5, 3) };
  return {
    tris: caseAround({ ...shape, cuts: [...endVents(shape), ...slots.yMin, ...slots.yMax] }),
    openings: [['xMin', 20], ['xMax', 20], ...slots.yMin.map((): [Wall, number] => ['yMin', 5]), ...slots.yMax.map((): [Wall, number] => ['yMax', 5])],
  };
}

describe('Fix round 10, reading in a guessed unit: vented cases read as the case in their own unit', () => {
  it.each([
    ['centimeters', 10],
    ['inches', 25.4],
  ] as const)('P1-1 a demo-board case with 5 mm slots and 3 mm bars over 60 percent of both long sides, drawn in %s, reads in its unit with all 18 openings', async (unitWord, mmPerUnit) => {
    const { tris, openings } = grilledDemoCase();
    expect(openings).toHaveLength(18);
    await expectTheCase(`grille in ${unitWord}`, binaryStl(`grille in ${unitWord}`, scaledBy(tris, 1 / mmPerUnit)), demoDevice(), unitWord, openings);
  }, 180_000);

  it('P1-1 a case with Raspberry Pi-like port cutouts, drawn in centimeters, reads in centimeters with its 7 cutouts on the demo board and sonde_xilinx', async () => {
    for (const [boardName, d] of [['demo', demoDevice()], ['sonde_xilinx', kicadBoard('sonde_xilinx')]] as const) {
      await expectTheCase(`${boardName} port case in cm`, binaryStl('port case', scaledBy(portCase(caseShapeFor(d)), 0.1)), d, 'centimeters',
        [['xMin', 12], ['xMax', 15], ['xMax', 15], ['xMax', 17], ['yMin', 10], ['yMin', 8], ['yMin', 8]]);
    }
  }, 240_000);

  it('P1-1 a case whose best fit is turned down (an end cutout over half its end, in centimeters) stays a part, never read in inches', async () => {
    const d = demoDevice();
    const shape = caseShapeFor(d);
    const { iy } = caseAroundSizes(shape);
    const wideEnd = caseAround({ ...shape, cuts: [ventFrom(shape, 'xMin', -0.55 * iy, 0.55 * iy), ventFrom(shape, 'xMax', -10, 10)] });
    await expectAPart('wide end cutout in cm', scaledBy(wideEnd, 0.1), d);
  }, 120_000);

  it('P1-1 guard: the grille case drawn in millimeters reads as it did, with all 18 openings', async () => {
    const { tris, openings } = grilledDemoCase();
    const r = await importMesh(binaryStl('grille in mm', tris), demoDevice());
    expect(device.surroundingsOf(r.device)).toBe('own_case');
    expect(r.notes.join(' ')).not.toMatch(/read in/);
    expect(device.caseOpenings(r.device).map((o) => [o.wall, Math.round(o.widthMm)])).toEqual(openings);
  }, 120_000);
});

describe('Fix round 10, reading in a guessed unit: open shells above an inside lip stay parts', () => {
  it.each([
    ['an RJ45 sheet shell, 1.5 mm lip', rj45SheetShell(1.5)],
    ['an RJ45 sheet shell, 3 mm lip', rj45SheetShell(3)],
    ['a D-sub 9 shell', dSubShell()],
  ] as const)('P2-1 %s, in a file with no unit, reads as a part on the demo board and sonde_xilinx, as 0.3.0 reads it', async (name, tris) => {
    await expectAPart(name, [...tris], demoDevice());
    await expectAPart(name, [...tris], kicadBoard('sonde_xilinx'));
  }, 240_000);

  it('P2-1 an 18650 holder with retaining lips, upright and on its side, reads as a part on pic_programmer', async () => {
    const d = kicadBoard('pic_programmer');
    await expectAPart('18650 holder', holder18650WithLips(), d);
    await expectAPart('18650 holder on its side', onItsSide(holder18650WithLips()), d);
  }, 240_000);
});

describe('Fix round 10, reading in a guessed unit: the best fit first, the file\'s up axis only between equal fits', () => {
  it.each([
    ['stood on its long side (file y up)', (tris: Triangle[]) => movedPoints(tris, ([x, y, z]) => [x, z, -y])],
    ['stood on its end (file x up)', onItsSide],
  ] as const)('P2-2 a centimeter case with 20 mm end vents %s reads in centimeters with both vents on the demo board and sonde_xilinx', async (way, stood) => {
    for (const [boardName, d] of [['demo', demoDevice()], ['sonde_xilinx', kicadBoard('sonde_xilinx')]] as const) {
      const shape = caseShapeFor(d);
      const vented = caseAround({ ...shape, cuts: endVents(shape) });
      await expectTheCase(`${boardName} ${way}`, binaryStl('case on its side', stood(scaledBy(vented, 0.1))), d, 'centimeters', [['xMin', 20], ['xMax', 20]]);
    }
  }, 300_000);

  it('P2-2 a z-up OBJ of a centimeter case reads in centimeters with both vents on the demo board', async () => {
    const d = demoDevice();
    const shape = caseShapeFor(d);
    await expectTheCase('z-up OBJ in cm', objFile('z-up case', scaledBy(caseAround({ ...shape, cuts: endVents(shape) }), 0.1)), d, 'centimeters', [['xMin', 20], ['xMax', 20]]);
  }, 120_000);
});

describe('Fix round 10, reading damaged files', () => {
  it('P3-1 a binary STL cut to a twentieth of its length, mid-triangle, is refused as cut short, not as a damaged count', async () => {
    const tris = Array.from({ length: 200 }, () => caseAround({ L: 10, W: 8 }).slice(0, 12)).flat();
    const whole = binaryStlBytes(tris);
    const cut = whole.subarray(0, Math.floor(whole.length * 0.05));
    await expect(importMesh(new File([cut], 'cut.stl'), demoDevice())).rejects.toThrow(
      /^cut\.stl is not an STL file this can read: it does not start as a text STL does, and as a binary STL it is cut short, with 6,004 bytes where the 2,400 triangles its header gives need 120,084\.$/,
    );
  });
});
