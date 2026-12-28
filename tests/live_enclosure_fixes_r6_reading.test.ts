/**
 * Live 0.3.1 fix round 6, reading case files: one or more tests for each finding of
 * docs/research/live-enclosure/FIX-BRIEF-6.md Part A that a probe reproduced (A/P1-1, A/P1-2, A/P2-1 to A/P2-4, K1, K2,
 * A/P3-1, A/P3-4), each failing on 1f483c8 and passing after its fix. The cases are watertight solids round the board
 * from the corpus (tests/fixtures/live/enclosure/realistic_cases.ts caseAround), as CAD tools export box cases, with
 * the feature each finding is about added: never numbers tuned to pass.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import * as device from '../src/live/device/device';
import { demoDevice, type Device } from '../src/live/device/device';
import { importMesh, MAX_SOLID_TRIANGLES, weldCorners } from '../src/live/device/meshes';
import { meshRegistry, sliceEnclosure, type EnclosureSlice } from '../src/live/device/enclosure';
import { importKicad } from '../src/live/device/kicad';
import { sceneToJson } from '../src/live/device/scene_file';
import {
  boxyQuads, caseAround, scaledBy, stlFile, threeMfFile, TinyDomParser, trianglesOf, turnedAboutZ, upsideDown, wallCut,
  type Block, type CaseAround, type Triangle, type Wall,
} from './fixtures/live/enclosure/realistic_cases';

const kicad = (file: string): Device => importKicad(readFileSync(new URL(`./fixtures/live/kicad/${file}`, import.meta.url), 'utf8'), demoDevice()).device;
const sliceOf = (d: Device): EnclosureSlice => sliceEnclosure(meshRegistry.get(d.enclosure!.meshId)!, { ...d.board, tallestPartMm: device.tallestPartMm(d) }, device.airCellMm(d));
const openingsOf = (d: Device) => device.caseOpenings(d).map((o) => ({ wall: o.wall, centerMm: o.centerMm, widthMm: o.widthMm }));
/** The board's own case shape for its size, and a cut through one wall at board mm along it (from the wall's start). */
const around = (d: Device, extra: Partial<CaseAround> = {}): CaseAround => ({ L: d.board.lengthMm, W: d.board.widthMm, ...extra });
const cutAtBoardMm = (c: CaseAround, wall: Wall, fromMm: number, toMm: number, z0: number, z1: number): Block =>
  wallCut(c, wall, (fromMm + toMm) / 2 - (wall === 'xMin' || wall === 'xMax' ? c.W : c.L) / 2, toMm - fromMm, z0, z1);
/** Vents run up the wall from below the board to well over it, as a printed case's slots do. */
const VENT_Z: [number, number] = [6, 18];

/** Expect each wanted opening (wall, center and width in board mm, within an air cell), and no others. */
function expectOpenings(d: Device, notes: string[], wanted: Array<[Wall, number, number]>) {
  expect(device.surroundingsOf(d), notes.join(' ')).toBe('own_case');
  const found = openingsOf(d);
  const tolerance = device.airCellMm(d) + 0.01;
  expect(found.length, JSON.stringify(found)).toBe(wanted.length);
  for (const [wall, centerMm, widthMm] of wanted) {
    expect(found.some((o) => o.wall === wall && Math.abs(o.centerMm - centerMm) <= tolerance && Math.abs(o.widthMm - widthMm) <= tolerance), `${wall}@${centerMm}/${widthMm} in ${JSON.stringify(found)}`).toBe(true);
  }
}

/** A binary STL, as most CAD tools write one. */
function binaryStl(name: string, tris: Triangle[]): File {
  const buf = new ArrayBuffer(84 + 50 * tris.length), view = new DataView(buf);
  view.setUint32(80, tris.length, true);
  tris.forEach((tri, f) => tri.forEach((p, c) => p.forEach((v, a) => view.setFloat32(84 + 50 * f + 12 + 12 * c + 4 * a, v, true))));
  return new File([buf], `${name}.stl`);
}

beforeAll(() => { (globalThis as { DOMParser?: unknown }).DOMParser = TinyDomParser; });
afterAll(() => { delete (globalThis as { DOMParser?: unknown }).DOMParser; });

describe('Fix round 6, reading case files: which way round a case goes', () => {
  it('A/P1-1 plain vents never turn a case: an asymmetric case reads as its file has it, and says nothing settled the way round', async () => {
    // A 20 mm vent in the left end at board y 20 and a 12 mm vent in the back at board x 65. Turned half round, the left
    // vent would face the demo board's USB connector (board y 36 to 45 at its right edge), but it is no cutout for it.
    const board = demoDevice();
    const shape = around(board);
    const r = await importMesh(binaryStl('asymmetric vents', caseAround({ ...shape, cuts: [cutAtBoardMm(shape, 'xMin', 10, 30, ...VENT_Z), cutAtBoardMm(shape, 'yMax', 59, 71, ...VENT_Z)] })), board);
    expectOpenings(r.device, r.notes, [['xMin', 20, 20], ['yMax', 65, 12]]);
    expect(r.notes.join(' ')).not.toMatch(/turned half round/);
    expect(r.notes.join(' ')).toMatch(/placed the way round its file has it, since nothing settles which way round it goes/);
  });

  it('A/P1-1 a cutout fitted to a connector settles the way round; vents of about its width that run on up the wall do not', async () => {
    // ecc83-pp: P1 IN at its right edge (board y 28.4 to 38.9), P2 OUT and P3 POWER at its left edge. The case has a
    // cutout for P1 IN low in its right wall, under the air layer, and a 12 mm vent at board y 14 in each end, which
    // turned half round would lie over P1 IN and P3 POWER.
    const board = kicad('ecc83-pp.kicad_pcb');
    const inlet = board.parts.find((p) => p.label === 'P1 IN')!;
    const shape = around(board);
    const triangles = caseAround({ ...shape, cuts: [cutAtBoardMm(shape, 'xMin', 8, 20, ...VENT_Z), cutAtBoardMm(shape, 'xMax', 8, 20, ...VENT_Z), cutAtBoardMm(shape, 'xMax', inlet.yMm, inlet.yMm + inlet.dMm, 7, 13)] });
    for (const deg of [0, 180]) {
      const r = await importMesh(binaryStl(`cutout case turned ${deg}`, turnedAboutZ(triangles, deg)), board);
      expectOpenings(r.device, r.notes, [['xMin', 14, 12], ['xMax', 14, 12]]);
      const cutout = sliceOf(r.device).offSliceOpenings;
      expect(cutout.map((o) => o.wall), `${deg}°`).toEqual(['xMax']);
      expect(Math.abs(cutout[0].centerMm - (inlet.yMm + inlet.dMm / 2)), `${deg}°`).toBeLessThanOrEqual(1);
      if (deg === 180) expect(r.notes.join(' ')).toMatch(/turned half round, so that the opening on its right side lines up with the board's P1 IN, as its cutout/);
      else expect(r.notes.join(' ')).not.toMatch(/turned half round/);
    }
  }, 60_000);
});

describe('Fix round 6, reading case files: units and size', () => {
  it('A/P1-2 a centimeter file for a narrow board reads in centimeters, standing upright, with its vents', async () => {
    // 68 × 62 × 22 mm round the 52 × 46 mm ecc83-pp board, written in cm. In inches it would reach round the board
    // only on its side.
    const board = kicad('ecc83-pp.kicad_pcb');
    const shape = around(board);
    const inMm = caseAround({ ...shape, cuts: [wallCut(shape, 'xMin', 0, 20, ...VENT_Z), wallCut(shape, 'xMax', 0, 20, ...VENT_Z)] });
    const r = await importMesh(binaryStl('case in cm', scaledBy(inMm, 0.1)), board);
    expect(r.notes.join(' ')).toMatch(/so it was read in centimeters/);
    expect(r.notes.join(' ')).not.toMatch(/on its side/);
    expect(r.device.enclosure!.heightMm).toBeCloseTo(22, 3);
    expectOpenings(r.device, r.notes, [['xMin', board.board.widthMm / 2, 20], ['xMax', board.board.widthMm / 2, 20]]);
  });

  it('A/P2-1 a hollow case roomier than the air solve takes opens in open air saying why: never a shrunken part, never stood on its side', async () => {
    const board = demoDevice();
    // A 200 × 165 × 40 box with two end vents: about 53 mm of air round the board.
    const roomy: CaseAround = { L: 196, W: 161, margin: 0, h: 40 };
    const fromRoomy = await importMesh(binaryStl('roomy box', caseAround({ ...roomy, cuts: [wallCut(roomy, 'xMin', 0, 20, ...VENT_Z), wallCut(roomy, 'xMax', 0, 20, ...VENT_Z)] })), board);
    // A 296 × 196 × 60 rack box, which on its side would read as a snug 60 mm slot round the board.
    const rack: CaseAround = { L: 280, W: 180, h: 60 };
    const fromRack = await importMesh(binaryStl('rack box', caseAround(rack)), board);
    for (const r of [fromRoomy, fromRack]) {
      expect(r.partId, r.notes.join(' ')).toBeNull();
      expect(device.surroundingsOf(r.device), r.notes.join(' ')).toBe('open_air');
      expect(r.notes.join(' ')).toMatch(/reaches round the board as a hollow case, but it would leave about \d+ mm of air round the board, more than the 50 mm a side the air view takes for a case, so it opens in open air/);
      expect(r.notes.join(' ')).not.toMatch(/can't reach round the board|Scaled to/);
    }
  });

  it('A/P2-2 a base exported without its lid opens in open air with a note, never as a sealed closed case', async () => {
    // A 14 mm base with 20 mm vents through both ends: read as closed under its rim, the board sat low and the vents fell
    // under the slice, so it started sealed.
    const board = demoDevice();
    const shape = around(board, { h: 14, openTop: true });
    const r = await importMesh(binaryStl('base without its lid', caseAround({ ...shape, cuts: [wallCut(shape, 'xMin', 0, 20, 6, 12), wallCut(shape, 'xMax', 0, 20, 6, 12)] })), board);
    expect(device.surroundingsOf(r.device), r.notes.join(' ')).toBe('open_air');
    expect(r.device.enclosure).toBeNull();
    expect(r.notes.join(' ')).toMatch(/has no lid over the board .* so it opens in open air/);
    expect(r.notes.join(' ')).not.toMatch(/starts sealed/);
  });
});

describe('Fix round 6, reading case files: damaged and large files', () => {
  it('A/P2-3 empty files, flat files and corners that are not numbers are refused at import with a plain message', async () => {
    const flat: Triangle[] = [[[0, 0, 0], [10, 0, 0], [10, 10, 0]], [[0, 0, 0], [10, 10, 0], [0, 10, 0]]];
    const files: Array<[File, RegExp]> = [
      [binaryStl('empty binary', []), /empty binary\.stl has no triangles in it/],
      [new File(['solid empty\nendsolid empty\n'], 'empty text.stl'), /empty text\.stl has no triangles in it/],
      [binaryStl('flat sheet', flat), /flat sheet\.stl is flat/],
      [binaryStl('damaged', [[[0, 0, 0], [Number.NaN, 0, 0], [0, 10, 5]]]), /damaged\.stl has a corner that is not a number/],
    ];
    for (const [file, message] of files) await expect(importMesh(file, demoDevice()), file.name).rejects.toThrow(message);
  });

  it('A/P2-4 corners on a round CAD grid weld in time near to that of corners anywhere, and a fine box case saves in well under a second', async () => {
    // 28,800 triangles on a 1 mm grid, each corner shared by up to six of them, against as many corners scattered at
    // random (a fixed sequence, so every run welds the same ones).
    const onGrid: number[] = [];
    for (let i = 0; i < 120; i++) for (let j = 0; j < 120; j++) for (const z of [0, 10]) onGrid.push(i, j, z, i + 1, j, z, i, j + 1, z);
    let seed = 12345;
    const scattered = onGrid.map(() => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed / 2 ** 32) * 120; });
    const timed = (positions: number[]) => { const corners = new Float32Array(positions), start = performance.now(); weldCorners(corners); return performance.now() - start; };
    timed(scattered);
    expect(timed(onGrid)).toBeLessThan(10 * timed(scattered) + 50);

    // The demo board's vented case with every face cut into 1 mm squares, as a fine export from CAD has it (86 thousand
    // triangles on round millimeters).
    const shape = around(demoDevice(), { gridStepMm: 1 });
    const fine = caseAround({ ...shape, cuts: [wallCut(shape, 'xMin', 0, 20, ...VENT_Z), wallCut(shape, 'xMax', 0, 20, ...VENT_Z)] });
    expect(fine.length).toBeGreaterThan(80_000);
    const r = await importMesh(binaryStl('fine case', fine), demoDevice());
    expect(device.surroundingsOf(r.device)).toBe('own_case');
    const start = performance.now();
    sceneToJson(r.device);
    expect(performance.now() - start).toBeLessThan(1000);
  }, 120_000);

  it('K1 a part imported under a name a deleted part had gets a fresh id, so undo brings back the deleted part with its own shape', async () => {
    const block = (size: number) => stlFile('widget', trianglesOf(boxyQuads([0, size], [0, size], [0, 3], () => true)));
    const first = await importMesh(block(5), demoDevice());
    const firstShape = meshRegistry.get(first.partId!)!;
    // Deleting the part takes it off the board; its shape stays kept for undo.
    const afterDelete: Device = { ...first.device, parts: first.device.parts.filter((p) => p.id !== first.partId) };
    const second = await importMesh(block(8), afterDelete);
    expect(second.partId).not.toBe(first.partId);
    expect(meshRegistry.get(first.partId!)).toBe(firstShape);
  });

  it('K2 a file over the triangle limit is refused before its loader builds it', async () => {
    // An OBJ with one face more than the limit, every face on the same three corners: its loader is never run.
    const faces = MAX_SOLID_TRIANGLES + 1;
    const obj = new File([`v 0 0 0\nv 1 0 0\nv 0 1 0\n${'f 1 2 3\n'.repeat(faces)}`], 'huge.obj');
    const parse = vi.spyOn(OBJLoader.prototype, 'parse').mockImplementation(() => { throw new Error('the loader ran'); });
    try {
      await expect(importMesh(obj, demoDevice())).rejects.toThrow(/huge\.obj has 2,500,001 triangles, more than the 2,500,000 a saved board can hold/);
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  }, 60_000);
});

describe('Fix round 6, reading case files: notes', () => {
  it('A/P3-1 a case whose standoffs hang from its top says which way up it was read', async () => {
    // Four 6 mm standoffs 5 mm tall on the floor at the board's mounting holes, then the case written upside down.
    const shape = around(demoDevice());
    const standoffs: Block[] = [[-41, -24], [41, -24], [-41, 24], [41, 24]].map(([x, y]) => [x - 3, x + 3, y - 3, y + 3, 1, 7]);
    const upright = caseAround({ ...shape, cuts: [wallCut(shape, 'xMin', 0, 20, ...VENT_Z), wallCut(shape, 'xMax', 0, 20, ...VENT_Z)], adds: standoffs });
    const onItsStandoffs = await importMesh(binaryStl('standoffs upright', upright), demoDevice());
    expect(sliceOf(onItsStandoffs.device).boardSeat).toBe('standoffs');
    expect(onItsStandoffs.notes.join(' ')).not.toMatch(/hang from its lid/);
    const r = await importMesh(binaryStl('standoffs upside down', upsideDown(upright)), demoDevice());
    expect(r.notes.join(' ')).toMatch(/Posts or bosses hang from its lid over the board, and none stand on its floor\. It is read the way up its file has it/);
  });

  it('A/P3-4 a 3MF with no unit attribute but inch-sized numbers says its unit may have been left out', async () => {
    const shape = around(demoDevice());
    const inMm = caseAround({ ...shape, cuts: [wallCut(shape, 'xMin', 0, 20, ...VENT_Z), wallCut(shape, 'xMax', 0, 20, ...VENT_Z)] });
    const r = await importMesh(threeMfFile('case in inches no unit', scaledBy(inMm, 1 / 25.4)), demoDevice());
    expect(r.notes.join(' ')).toMatch(/Its 3MF file gives no unit, so it is read in millimeters, as the 3MF spec has it\. Read in inches it would be a hollow case round the board/);
  });
});
