/**
 * Live 0.3.1 fix round 11 (docs/research/live-enclosure/FIX-BRIEF-11.md): the better guess for a solid whose file names
 * no unit (P1-1, P1-2, P2-1 of the round 10 verification review), and the unit buttons on its note with the Live
 * agent's read_solid_in, which read the file again in the unit the person picks. Each test fails on 1744658 and passes
 * after the fix. The boxes are project boxes and printed cases with two 16 × 10 mm vents, one in each end wall, drawn
 * upright in a file with no unit, as the reviewer's probe (g/repro.ts) draws them.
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
import { openFiles, readSolidAgainIn, solidUnitOnBench } from '../src/live/device/open_file';
import { SolidUnitPicks } from '../src/live/device/solid_unit_picks';
import { deviceStore } from '../src/live/device/state';
import { runTool, ToolError, type AgentEnv } from '../src/live/agent/actions';
import { boxyQuads, threeMfFile, TinyDomParser, trianglesOf, type Triangle } from './fixtures/live/enclosure/realistic_cases';

beforeAll(() => { (globalThis as { DOMParser?: unknown }).DOMParser = TinyDomParser; });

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
 * with its floor at z 0, and an opening 10 mm tall, from 3 mm over the floor, through each end wall: startWideMm wide
 * at its start (x least) and endWideMm at its end.
 */
function boxWithEndOpenings(lengthMm: number, widthMm: number, heightMm: number, wallMm: number, startWideMm: number, endWideMm: number): Triangle[] {
  const ox = lengthMm / 2, oy = widthMm / 2, ix = ox - wallMm, iy = oy - wallMm;
  const vent0 = wallMm + 3, vent1 = wallMm + 13;
  return trianglesOf(boxyQuads([-ox, -ix, ix, ox], [-oy, -iy, -startWideMm / 2, startWideMm / 2, -endWideMm / 2, endWideMm / 2, iy, oy].sort((a, b) => a - b), [0, wallMm, vent0, vent1, heightMm - wallMm, heightMm], (x, y, z) => {
    if (Math.abs(x) < ix && Math.abs(y) < iy && z > wallMm && z < heightMm - wallMm) return false;
    if (x < -ix && Math.abs(y) < startWideMm / 2 && z > vent0 && z < vent1) return false;
    if (x > ix && Math.abs(y) < endWideMm / 2 && z > vent0 && z < vent1) return false;
    return true;
  }));
}

/** The box with a vent up to 16 mm wide (0.4 of its inside width) through each end wall. */
function ventedBox(lengthMm: number, widthMm: number, heightMm: number, wallMm = 2.5): Triangle[] {
  const ventMm = Math.min(16, 0.4 * (widthMm - 2 * wallMm));
  return boxWithEndOpenings(lengthMm, widthMm, heightMm, wallMm, ventMm, ventMm);
}
const scaled = (tris: Triangle[], factor: number): Triangle[] => tris.map((tri) => tri.map((p) => p.map((v) => v * factor)) as Triangle);
const inCentimeters = (tris: Triangle[]) => scaled(tris, 0.1);

/** The case's outside, length by width by height, mm, rounded, and how many openings it has. */
function caseRead(d: Device) {
  const e = d.enclosure!;
  return { surroundings: device.surroundingsOf(d), sizeMm: [e.lengthMm, e.widthMm, e.heightMm].map((v) => Math.round(v)), openings: device.caseOpenings(d).length };
}

describe('Fix round 11, the guess: the unit by its closest fit, the file\'s own up axis whenever it leaves room', () => {
  it('P1-1 a 1591B-size box (112 × 62 × 31 mm) drawn upright in centimeters stands upright round StickHub with both vents, and no note says it lies on its side', async () => {
    const r = await importMesh(binaryStl('1591B', inCentimeters(ventedBox(112, 62, 31))), kicadBoard('StickHub'));
    const said = r.notes.join(' ');
    expect(caseRead(r.device), said).toEqual({ surroundings: 'own_case', sizeMm: [62, 112, 31], openings: 2 });
    expect(said).toMatch(/read in centimeters/);
    expect(said).not.toMatch(/lies on its side|stood on its file/);
  }, 120_000);

  it('P1-1 a 1591E-size box (192 × 112 × 60 mm) drawn upright in centimeters stands upright round ecc83-pp with both vents', async () => {
    const r = await importMesh(binaryStl('1591E', inCentimeters(ventedBox(192, 112, 60))), kicadBoard('ecc83-pp'));
    expect(caseRead(r.device), r.notes.join(' ')).toEqual({ surroundings: 'own_case', sizeMm: [192, 112, 60], openings: 2 });
  }, 120_000);

  it.each([
    ['demo', 94.2, 60.2],
    ['sonde_xilinx', 84.6, 47.4],
  ] as const)('P1-2 a tight printed case (1.6 mm walls) round %s, drawn in centimeters, reads in centimeters with both vents, not in inches', async (boardName, lengthMm, widthMm) => {
    const d = boardName === 'demo' ? demoDevice() : kicadBoard(boardName);
    const r = await importMesh(binaryStl('tight case', inCentimeters(ventedBox(lengthMm, widthMm, 22, 1.6))), d);
    const said = r.notes.join(' ');
    expect(said).toMatch(/read in centimeters/);
    expect(caseRead(r.device), said).toEqual({ surroundings: 'own_case', sizeMm: [Math.round(lengthMm), Math.round(widthMm), 22], openings: 2 });
  }, 120_000);
});

/** A page-less agent env: the cursor goes nowhere, frames are short ticks. */
const agentEnv = (): AgentEnv => ({
  point: async () => {}, pointEl: async () => false, click() {}, hold() {},
  frame: () => new Promise((r) => setTimeout(r, 16)), settle: async () => true, aborted: () => false,
  cardLanguage: () => '', checkScreen: () => [], fixButton: () => null, lensButton: () => null, screenTitle: () => null,
});

/** The demo board's own vented box drawn in centimeters, in a file with no unit: read in centimeters by the guess. */
const demoBoxInCm = () => binaryStl('demo box', inCentimeters(ventedBox(104, 70, 24)));

describe('Fix round 11, the correction: a guessed unit can be read again in another, in one undo step', () => {
  beforeEach(madeUpSensorOnBench);

  it('a guessed-unit drop offers the other units; each press reads the file in that unit as a file naming it would, and one undo restores the reading before', async () => {
    const [dropped] = await openFiles([demoBoxInCm()]);
    const guessed = deviceStore.get().device;
    expect(caseRead(guessed)).toEqual({ surroundings: 'own_case', sizeMm: [104, 70, 24], openings: 2 });
    expect(dropped.opened!.solidUnit!.reading).toEqual({ readIn: 'centimeter', picked: false, canReadIn: ['millimeter', 'inch'] });
    expect(solidUnitOnBench()).toEqual(dropped.opened!.solidUnit!.reading);

    for (const unit of ['inch', 'millimeter'] as const) {
      const opened = await readSolidAgainIn(unit);
      const now = deviceStore.get().device;
      // The same reading a 3MF file naming that unit gets, onto the board as it was before the drop.
      const named = await importMesh(threeMfFile('demo box', inCentimeters(ventedBox(104, 70, 24)), unit), demoDevice());
      expect(device.surroundingsOf(now)).toBe(device.surroundingsOf(named.device));
      expect(now.parts.length).toBe(named.device.parts.length);
      expect(now.enclosure ? caseRead(now) : null).toEqual(named.device.enclosure ? caseRead(named.device) : null);
      expect(opened.report.guessed.join(' ')).toMatch(new RegExp(`Read in ${unit === 'inch' ? 'inches' : 'millimeters'}, as you picked`));
      expect(opened.solidUnit!.reading).toEqual({ readIn: unit, picked: true, canReadIn: ['millimeter', 'centimeter', 'inch'].filter((u) => u !== unit) });
      // One undo takes the new reading back to the guessed one, which can be read again.
      expect(deviceStore.undo()).toBe(true);
      expect(deviceStore.get().device).toBe(guessed);
      expect(solidUnitOnBench()).toEqual(dropped.opened!.solidUnit!.reading);
    }
    // Read in inches the box is far too roomy for a case, so it opens in open air; in millimeters it is a small part.
    await readSolidAgainIn('millimeter');
    expect(deviceStore.get().device.parts.some((p) => p.kind === 'mesh')).toBe(true);
    expect(deviceStore.get().device.enclosure).toBeFalsy();
  }, 300_000);

  it('the note shows a button for each other unit while the reading is on the bench, and none once the board changes', async () => {
    const [dropped] = await openFiles([demoBoxInCm()]);
    const solidUnit = dropped.opened!.solidUnit!;
    const markup = renderToStaticMarkup(createElement(SolidUnitPicks, { solidUnit, onRead: async () => {} }));
    expect(markup).toContain('Read in centimeters, a guess: its file names no unit.');
    expect(markup.match(/<button[^>]*>[^<]*<\/button>/g)!.map((b) => b.replace(/<[^>]+>/g, ''))).toEqual(['Centimeters', 'Millimeters', 'Inches']);
    expect(markup).toMatch(/aria-checked="true"[^>]*>Centimeters/);
    deviceStore.checkpoint();
    deviceStore.update((d) => ({ ...d, airC: d.airC + 1 }));
    expect(renderToStaticMarkup(createElement(SolidUnitPicks, { solidUnit, onRead: async () => {} }))).toBe('');
    expect(solidUnitOnBench()).toBeNull();
    await expect(readSolidAgainIn('inch')).rejects.toThrow(/nothing to read again/);
  }, 120_000);

  it('a file that names its unit, and one read in millimeters with no guess, show no unit buttons', async () => {
    const [named] = await openFiles([threeMfFile('named', inCentimeters(ventedBox(104, 70, 24)), 'centimeter')]);
    expect(device.surroundingsOf(deviceStore.get().device)).toBe('own_case');
    expect(named.opened!.solidUnit).toBeUndefined();
    expect(solidUnitOnBench()).toBeNull();
    madeUpSensorOnBench();
    const [inMm] = await openFiles([binaryStl('mm box', ventedBox(104, 70, 24))]);
    expect(device.surroundingsOf(deviceStore.get().device)).toBe('own_case');
    expect(inMm.opened!.solidUnit).toBeUndefined();
    expect(solidUnitOnBench()).toBeNull();
    madeUpSensorOnBench();
    // A 3 mm block is no case round the board in centimeters or inches either, so millimeters are no guess.
    const [part] = await openFiles([binaryStl('small part', trianglesOf(boxyQuads([0, 3], [0, 3], [0, 3], () => true)))]);
    expect(deviceStore.get().device.parts.some((p) => p.kind === 'mesh')).toBe(true);
    expect(part.opened!.solidUnit).toBeUndefined();
    await expect(readSolidAgainIn('centimeter')).rejects.toThrow(/nothing to read again/);
  }, 120_000);

  it('a centimeter case with one end cut away over half its width, a part in millimeters by the guess, offers centimeters, which read it as the case with both openings', async () => {
    const endCutAway = inCentimeters(boxWithEndOpenings(104, 70, 24, 2, 0.55 * 66, 20));
    const [dropped] = await openFiles([binaryStl('end cut away', endCutAway)]);
    expect(deviceStore.get().device.parts.some((p) => p.kind === 'mesh')).toBe(true);
    expect(dropped.opened!.solidUnit!.reading).toEqual({ readIn: 'millimeter', picked: false, canReadIn: ['centimeter', 'inch'] });
    await readSolidAgainIn('centimeter');
    expect(caseRead(deviceStore.get().device)).toEqual({ surroundings: 'own_case', sizeMm: [104, 70, 24], openings: 2 });
    expect(device.caseOpenings(deviceStore.get().device).map((o) => Math.round(o.widthMm)).sort((a, b) => a - b)).toEqual([20, 36]);
  }, 120_000);

  it('the Live agent reads the case again in the unit asked for (read_solid_in), look says which units it can, and undo takes it back', async () => {
    await openFiles([demoBoxInCm()]);
    const guessed = deviceStore.get().device;
    expect((await runTool('look', {}, agentEnv()) as { solidUnit: unknown }).solidUnit).toEqual({ readIn: 'centimeter', picked: false, canReadIn: ['millimeter', 'inch'] });
    await expect(runTool('read_solid_in', { unit: 'centimeter' }, agentEnv())).rejects.toThrow(ToolError);
    await expect(runTool('read_solid_in', { unit: 'foot' }, agentEnv())).rejects.toThrow(/unit must be one of millimeter, centimeter, inch, micron/);
    const out = await runTool('read_solid_in', { unit: 'millimeter' }, agentEnv()) as { did: string; notes: string[] };
    expect(out.did).toBe('Read demo box.stl in millimeters');
    expect(out.notes.join(' ')).toMatch(/Read in millimeters, as you picked/);
    expect(deviceStore.get().device.parts.some((p) => p.kind === 'mesh')).toBe(true);
    expect((await runTool('look', {}, agentEnv()) as { solidUnit: unknown }).solidUnit).toEqual({ readIn: 'millimeter', picked: true, canReadIn: ['centimeter', 'inch'] });
    await runTool('undo', {}, agentEnv());
    expect(deviceStore.get().device).toBe(guessed);
    madeUpSensorOnBench();
    await expect(runTool('read_solid_in', { unit: 'inch' }, agentEnv())).rejects.toThrow(/nothing to read again/);
  }, 300_000);
});
