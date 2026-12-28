/**
 * Live 0.3.1 fix round 12 (docs/research/live-enclosure/FIX-BRIEF-12.md): the unit buttons on a solid whose file names
 * no unit also offer the unit guessed where the guess chose how the solid stands (P2-1 of the round 11 verification
 * review), the note after a pick and then Z (P3-1), a part scaled far down (P3-4) and the picked unit said once (P3-5).
 * Each test fails on f34a129 and passes after the fix. The boxes are drawn upright in a file with no unit, a vent 10 mm
 * tall through each end wall, as the round 11 tests draw them.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { madeUpSensorOnBench } from './live_made_up_sensor';
import * as device from '../src/live/device/device';
import { demoDevice, type Device } from '../src/live/device/device';
import { importKicad } from '../src/live/device/kicad';
import { importMesh } from '../src/live/device/meshes';
import { openFiles, readSolidAgainIn, solidNoteOnBench, type Opened } from '../src/live/device/open_file';
import { solidNoteReplaces, SolidUnitPicks } from '../src/live/device/solid_unit_picks';
import { deviceStore } from '../src/live/device/state';
import { boxyQuads, threeMfFile, TinyDomParser, trianglesOf, type Triangle } from './fixtures/live/enclosure/realistic_cases';

beforeAll(() => { (globalThis as { DOMParser?: unknown }).DOMParser = TinyDomParser; });
beforeEach(madeUpSensorOnBench);

const kicadBoard = (name: string): Device => importKicad(readFileSync(new URL(`./fixtures/live/kicad/${name}.kicad_pcb`, import.meta.url), 'utf8'), demoDevice()).device;

/** Triangles as one binary STL (no unit of its own). */
function binaryStl(name: string, tris: Triangle[]): File {
  const bytes = new Uint8Array(84 + 50 * tris.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, tris.length, true);
  tris.forEach((tri, n) => tri.forEach((p, c) => p.forEach((v, a) => view.setFloat32(84 + 50 * n + 12 + 12 * c + 4 * a, v, true))));
  return new File([bytes], `${name}.stl`);
}

/**
 * A closed box of outside length by width by height mm, its walls, floor and lid wallMm thick, centered on the origin
 * with its floor at z 0, and a vent 10 mm tall, from 3 mm over the floor, up to 16 mm wide (0.4 of its inside width)
 * through each end wall.
 */
function ventedBox(lengthMm: number, widthMm: number, heightMm: number, wallMm = 2.5): Triangle[] {
  const ox = lengthMm / 2, oy = widthMm / 2, ix = ox - wallMm, iy = oy - wallMm;
  const ventMm = Math.min(16, 0.4 * (widthMm - 2 * wallMm)), vent0 = wallMm + 3, vent1 = wallMm + 13;
  return trianglesOf(boxyQuads([-ox, -ix, ix, ox], [-oy, -iy, -ventMm / 2, ventMm / 2, iy, oy], [0, wallMm, vent0, vent1, heightMm - wallMm, heightMm], (x, y, z) => {
    if (Math.abs(x) < ix && Math.abs(y) < iy && z > wallMm && z < heightMm - wallMm) return false;
    if (Math.abs(x) > ix && Math.abs(y) < ventMm / 2 && z > vent0 && z < vent1) return false;
    return true;
  }));
}
const scaled = (tris: Triangle[], factor: number): Triangle[] => tris.map((tri) => tri.map((p) => p.map((v) => v * factor)) as Triangle);
const inCentimeters = (tris: Triangle[]) => scaled(tris, 0.1);

/** The surroundings and, in a case, its outside length by width by height, mm, rounded, and how many openings it has. */
function caseRead(d: Device) {
  const e = d.enclosure;
  return { surroundings: device.surroundingsOf(d), sizeMm: e ? [e.lengthMm, e.widthMm, e.heightMm].map((v) => Math.round(v)) : null, openings: e ? device.caseOpenings(d).length : 0 };
}

/** The unit buttons' words on a note, in order. */
const buttonWords = (solidUnit: NonNullable<Opened['solidUnit']>) => renderToStaticMarkup(createElement(SolidUnitPicks, { solidUnit, onRead: async () => {} }))
  .match(/<button[^>]*>[^<]*<\/button>/g)!.map((b) => b.replace(/<[^>]+>/g, ''));

/** StickHub's tight printed case: 2 mm walls, 1 mm clear of the board each side, 22 mm tall. */
const stickHubTightCase = () => {
  const board = kicadBoard('StickHub').board;
  return ventedBox(board.lengthMm + 6, board.widthMm + 6, 22, 2);
};

describe('Fix round 12, P2-1: a guess that chose how the solid stands offers its own unit, read as a file naming it', () => {
  it('StickHub\'s tight case drawn upright in centimeters, guessed on its end and sealed, reads upright with both vents by "Centimeters, as if its file named it", as a centimeter 3MF does', async () => {
    deviceStore.load(kicadBoard('StickHub'), 'StickHub', true);
    const [dropped] = await openFiles([binaryStl('tight case', inCentimeters(stickHubTightCase()))]);
    // The guess itself is as before: on its end, its vents in the floor and lid.
    expect(caseRead(deviceStore.get().device)).toEqual({ surroundings: 'own_case', sizeMm: [22, 46, 23], openings: 0 });
    const solidUnit = dropped.opened!.solidUnit!;
    expect(solidUnit.reading).toEqual({ readIn: 'centimeter', picked: false, canReadIn: ['millimeter', 'centimeter', 'inch'] });
    expect(buttonWords(solidUnit)).toEqual(['Centimeters', 'Millimeters', 'Inches', 'Centimeters, as if its file named it']);

    const opened = await readSolidAgainIn('centimeter');
    const named = await importMesh(threeMfFile('tight case', inCentimeters(stickHubTightCase()), 'centimeter'), kicadBoard('StickHub'));
    expect(caseRead(named.device)).toEqual({ surroundings: 'own_case', sizeMm: [23, 46, 22], openings: 2 });
    expect(caseRead(deviceStore.get().device)).toEqual(caseRead(named.device));
    expect(opened.solidUnit!.reading).toEqual({ readIn: 'centimeter', picked: true, canReadIn: ['millimeter', 'inch'] });
  }, 300_000);

  it('a 1590XX box (145 × 121 × 39 mm) drawn upright in centimeters round StickHub, guessed on its end and sealed, reads by its own unit as a centimeter 3MF does: too roomy, in open air', async () => {
    const box = () => inCentimeters(ventedBox(145, 121, 39));
    deviceStore.load(kicadBoard('StickHub'), 'StickHub', true);
    const [dropped] = await openFiles([binaryStl('1590XX', box())]);
    expect(caseRead(deviceStore.get().device)).toEqual({ surroundings: 'own_case', sizeMm: [39, 121, 145], openings: 0 });
    expect(dropped.opened!.solidUnit!.reading.canReadIn).toContain('centimeter');
    const opened = await readSolidAgainIn('centimeter');
    const named = await importMesh(threeMfFile('1590XX', box(), 'centimeter'), kicadBoard('StickHub'));
    expect(device.surroundingsOf(named.device)).toBe('open_air');
    expect(caseRead(deviceStore.get().device)).toEqual(caseRead(named.device));
    expect(opened.report.guessed.join(' ')).toMatch(/more than the \d+ mm a side the air view takes for a case/);
  }, 300_000);

  it('a guess that kept the file\'s own up (the demo box upright in centimeters) offers no button for its own unit, which would read it the same', async () => {
    // Paired with the cases above so the test fails where the unit guessed is never offered.
    deviceStore.load(kicadBoard('StickHub'), 'StickHub', true);
    const [tight] = await openFiles([binaryStl('tight case', inCentimeters(stickHubTightCase()))]);
    expect(tight.opened!.solidUnit!.reading.canReadIn).toContain('centimeter');
    madeUpSensorOnBench();
    const [upright] = await openFiles([binaryStl('demo box', inCentimeters(ventedBox(104, 70, 24)))]);
    expect(caseRead(deviceStore.get().device)).toEqual({ surroundings: 'own_case', sizeMm: [104, 70, 24], openings: 2 });
    expect(upright.opened!.solidUnit!.reading).toEqual({ readIn: 'centimeter', picked: false, canReadIn: ['millimeter', 'inch'] });
    expect(buttonWords(upright.opened!.solidUnit!)).toEqual(['Centimeters', 'Millimeters', 'Inches']);
  }, 300_000);
});

describe('Fix round 12, the note', () => {
  it('P3-1 after a pick and Z, the note of the guessed reading, with its buttons, is the one to show again', async () => {
    const [dropped] = await openFiles([binaryStl('demo box', inCentimeters(ventedBox(104, 70, 24)))]);
    const guessedNote = dropped.opened!;
    const pickedNote = await readSolidAgainIn('inch');
    expect(solidNoteOnBench()).toBe(pickedNote);
    expect(deviceStore.undo()).toBe(true);
    // The guessed reading is back on the bench, and so is its note: it takes the place of the picked one shown.
    expect(solidNoteOnBench()).toBe(guessedNote);
    expect(solidNoteReplaces(pickedNote, solidNoteOnBench())).toBe(true);
    expect(buttonWords(guessedNote.solidUnit!)).toEqual(['Centimeters', 'Millimeters', 'Inches']);
    expect(renderToStaticMarkup(createElement(SolidUnitPicks, { solidUnit: guessedNote.solidUnit!, onRead: async () => {} }))).toContain('Read in centimeters, a guess: its file names no unit.');
    // The note already showing that reading, a note dismissed, and a note on another file stay as they are.
    expect(solidNoteReplaces(guessedNote, solidNoteOnBench())).toBe(false);
    expect(solidNoteReplaces(null, solidNoteOnBench())).toBe(false);
    expect(solidNoteReplaces({}, solidNoteOnBench())).toBe(false);
    // Z once more takes the drop back: no solid reading is on the bench, so nothing replaces the note.
    expect(deviceStore.undo()).toBe(true);
    expect(solidNoteOnBench()).toBeNull();
  }, 300_000);

  it('P3-4 a box drawn in micrometers read in millimeters says how far it was scaled down, never "Scaled to 0 %"; a part scaled less says its percent as before', async () => {
    const inMicrometers = binaryStl('micron box', scaled(ventedBox(104, 70, 24), 1000));
    const far = await importMesh(inMicrometers, demoDevice(), 'millimeter');
    const said = far.notes.join(' ');
    expect(said).not.toMatch(/Scaled to 0 %/);
    // 104,000 by 70,000 mm, brought down to 60 % of the demo board's length or width, whichever takes it further.
    const { lengthMm, widthMm } = demoDevice().board;
    const times = Math.round(Math.max(104_000 / (0.6 * lengthMm), 70_000 / (0.6 * widthMm)));
    expect(said).toMatch(new RegExp(`Scaled down (${times - 1}|${times}|${times + 1}) times to fit on the board\\.`));
    const near = await importMesh(binaryStl('long part', trianglesOf(boxyQuads([0, 200], [0, 10], [0, 5], () => true))), demoDevice());
    expect(near.notes.join(' ')).toMatch(/Scaled to \d+ % to fit on the board\./);
  }, 120_000);

  it('P3-5 after a pick, "as you picked" is said once on the note: in what it read, not again over the buttons', async () => {
    await openFiles([binaryStl('demo box', inCentimeters(ventedBox(104, 70, 24)))]);
    const picked = await readSolidAgainIn('inch');
    const picks = renderToStaticMarkup(createElement(SolidUnitPicks, { solidUnit: picked.solidUnit!, onRead: async () => {} }));
    const wholeNote = [...picked.report.read, ...picked.report.guessed, ...picked.report.skipped, picks].join(' ');
    expect(wholeNote.match(/as you picked/g)).toHaveLength(1);
    expect(picked.report.guessed.join(' ')).toMatch(/Read in inches, as you picked\./);
    expect(picks).toContain('Read it in:');
    expect(buttonWords(picked.solidUnit!)).toEqual(['Inches', 'Millimeters', 'Centimeters']);
  }, 300_000);
});
