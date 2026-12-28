/**
 * Live 0.3.1 enclosures, fix round 5, part A (flow and state): one check (or more) per item of
 * docs/research/live-enclosure/FIX-BRIEF-5.md this part fixed (the grille merge failure, N1, N2, K1, Q5, K4 with N6
 * and Q13, N3, N9, N10), each failing on f353540 and passing after its fix. The cases are plain hollow boxes of cuboids
 * round the board, built the way the frozen acceptance file builds them, with the feature each finding is about added:
 * never numbers tuned to pass. Case files here are z-up STL in mm, centered on the board.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { DeviceSim, demoDevice, NEW_FAN, type Device } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { meshRegistry, sliceEnclosure } from '../src/live/device/enclosure';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';

type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];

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

/** A hole through one side wall: from..to along it and z0..z1 up it, file mm (full wall height when z is left out). */
interface Hole { wall: Wall; from: number; to: number; z0?: number; z1?: number }

/** A hollow case round a board centered on the file's origin: ix by iy of inside half size (mm), walls 2 mm, 18.5 mm tall. */
function hollowCase(ix: number, iy: number, holes: Hole[] = []): Box[] {
  const h = 18.5, t = 2, ox = ix + t, oy = iy + t;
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
  return boxes;
}

/** The demo board's case (6 mm of air round its 90 x 56 mm board), and the starter box's two 20 mm end vents. */
const DEMO = { ix: 51, iy: 34 };
const END_VENTS: Hole[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -10, to: 10 }];
/** Five 3.5 mm slots on the right wall: narrower than two of the usual 2 mm air cells. */
const GRILLE: Hole[] = [-12, -6, 0, 6, 12].map((y) => ({ wall: 'xMax', from: y - 1.75, to: y + 1.75 }));

const read = (name: string, boxes: Box[], base: Device = demoDevice()) => importMesh(stl(name, boxes), base);
/** A board of this size, otherwise the demo's. */
const boardOf = (lengthMm: number, widthMm: number): Device => ({ ...demoDevice(), board: { ...demoDevice().board, lengthMm, widthMm } });
const cellsOf = (d: Device) => { const air = new DeviceSim(d).fields().air; return air.nx * air.ny; };

describe('Fix round 5, flow and state', () => {
  it('merge a/P2-4 an imported grille is read on the finer air cells its device solves on, notes included', async () => {
    // The import's notes and the device's own openings come from the same reading of the new case.
    const r = await read('grille', hollowCase(106, 81, [END_VENTS[0], ...GRILLE]), { ...boardOf(200, 150), surroundings: 'open_air' });
    const found = device.caseOpenings(r.device).length;
    expect(found).toBe(6);
    expect(r.notes.join(' ')).toMatch(/finer air cells than usual/);
    expect(r.notes.join(' ')).toContain(`Found ${found} side-wall openings at board height.`);
    expect(r.notes.join(' ')).not.toMatch(/too small to move air/);
  });

  it('N1 a roomy case\'s grille is refined only within 1.6 x the bench starter box\'s cells (S11), not its own room\'s', async () => {
    // 40 mm of air round the demo board: its grid on the usual cells is already past S11's budget, so no finer cells.
    const r = await read('roomy grille', hollowCase(85, 68, [END_VENTS[0], ...GRILLE]));
    expect(r.device.caseMarginMm).toBeCloseTo(40, 6);
    expect(device.airCellMm(r.device)).toBe(device.usualAirCellMm(r.device));
    expect(device.caseOpenings(r.device).map((o) => o.wall)).toEqual(['xMin']);
    expect(r.notes.join(' ')).toMatch(/too small to move air.*right wall's 3\.5 mm openings \(5\)/);
    // A case snug enough that the finer cells fit the budget still gets them, within it.
    const snug = await read('snug grille', hollowCase(106, 81, [END_VENTS[0], ...GRILLE]), boardOf(200, 150));
    expect(device.airCellMm(snug.device)).toBeLessThan(device.usualAirCellMm(snug.device));
    expect(cellsOf(snug.device)).toBeLessThanOrEqual(1.6 * cellsOf(boardOf(200, 150)));
  });

  it('N2 open air sizes its air cells as a board opened in open air does, whatever case it was in before', async () => {
    const small: Device = { ...boardOf(40, 30), parts: [], surroundings: 'open_air' };
    const r = await read('roomy case', hollowCase(60, 55, END_VENTS), small);
    expect(device.surroundingsOf(r.device)).toBe('own_case');
    for (const back of [device.withSurroundings(r.device, 'open_air'), device.ownCaseRechecked({ ...r.device, parts: [{ id: 'tall', kind: 'chip', label: 'tall', xMm: 10, yMm: 10, wMm: 5, dMm: 5, heightMm: 30, watts: 0.1 }] }).device]) {
      expect(device.surroundingsOf(back)).toBe('open_air');
      expect(device.airCellMm(back)).toBe(device.airCellMm(small));
      expect(new DeviceSim(back).fields().air.dMm).toBe(new DeviceSim(small).fields().air.dMm);
    }
  });

  it('K1 a thicker board in your case re-reads the walls and openings the solve runs on', async () => {
    // A slot on the front wall just above the slice: a thicker board lifts the slice into it.
    const plain = await read('plain', hollowCase(DEMO.ix, DEMO.iy, END_VENTS));
    const slice = sliceEnclosure(meshRegistry.get(plain.device.enclosure!.meshId)!, { ...plain.device.board, tallestPartMm: device.tallestPartMm(plain.device) }, device.airCellMm(plain.device));
    const sliceZ = 2 + slice.sliceAboveFloorMm;
    const r = await read('slot above the slice', hollowCase(DEMO.ix, DEMO.iy, [...END_VENTS, { wall: 'yMin', from: -15, to: 15, z0: sliceZ + 0.6, z1: sliceZ + 3 }]));
    const thin = device.withFan(r.device, { ...NEW_FAN, onOpening: 0 });
    const thick: Device = { ...thin, board: { ...thin.board, thicknessMm: 3.2 } };
    expect(device.caseOpenings(thin)).toHaveLength(2);
    expect(device.caseOpenings(thick)).toHaveLength(3);
    const sim = new DeviceSim(thin);
    sim.tick(20, 30);
    sim.set(thick);
    sim.tick(20, 30);
    const fresh = new DeviceSim(thick);
    fresh.tick(20, 30);
    expect(Array.from(sim.fields().air.solid)).toEqual(Array.from(fresh.fields().air.solid));
    expect(sim.openingFlows().map((o) => o.wall)).toEqual(fresh.openingFlows().map((o) => o.wall));
  });

  it('Q5 a scene file whose fan sits on an opening its case lacks fails as damaged, also when the case turns the board away', async () => {
    const r = await read('vented', hollowCase(DEMO.ix, DEMO.iy, END_VENTS));
    const fanned = device.withFan(r.device, { ...NEW_FAN, onOpening: 1 });
    // A part taller than the case's lid sends the board to open air as the file is read.
    const tall: Device = { ...fanned, parts: fanned.parts.map((p, i) => (i === 0 ? { ...p, heightMm: 30 } : p)) };
    const withFanOn = (d: Device, opening: number) => { const file = JSON.parse(sceneToJson(d)); file.device.fan.onOpening = opening; return JSON.stringify(file); };
    expect(() => sceneFromJson(withFanOn(tall, 7))).toThrow(/damaged.*opening 7/);
    // The same file with the fan on a real opening still opens, in open air, and says why.
    const opened = sceneFromJson(withFanOn(tall, 1));
    expect(device.surroundingsOf(opened.device)).toBe('open_air');
    expect(opened.notes.join(' ')).toMatch(/open air/);
  });

  it('K4, N6 and Q13 a fan on a grille\'s 65th opening or later saves and opens again', async () => {
    // A 250 x 160 mm board in a case with 5 mm slots every 9 mm along its front, back and right walls.
    const slots = (wall: Wall, halfRunMm: number): Hole[] => {
      const out: Hole[] = [];
      for (let at = -halfRunMm + 6; at + 5 <= halfRunMm - 6; at += 9) out.push({ wall, from: at, to: at + 5 });
      return out;
    };
    const r = await read('grille all round', hollowCase(131, 86, [{ wall: 'xMin', from: -10, to: 10 }, ...slots('yMin', 131), ...slots('yMax', 131), ...slots('xMax', 86)]), boardOf(250, 160));
    const openings = device.caseOpenings(r.device);
    expect(openings.length).toBeGreaterThan(65);
    const onOpening = openings.length - 1;
    const fanned = device.withFan(r.device, { ...NEW_FAN, onOpening });
    const opened = sceneFromJson(sceneToJson(fanned));
    expect(device.surroundingsOf(opened.device)).toBe('own_case');
    expect(opened.device.fan?.onOpening).toBe(onOpening);
  });

  it('N3 a part shape from a scene file never replaces the shape of a part already on the bench under that id', async () => {
    const small = await read('widget', [[0, 0, 0, 5, 5, 5]]);
    const benchShape = meshRegistry.get(small.partId!)!;
    // Another bench's widget, bigger, saved with a trace to it; the bench's own widget goes back into place after.
    const big = await read('widget', [[0, 0, 0, 9, 9, 9]]);
    const saved = sceneToJson({ ...big.device, traces: [{ id: 'feed', label: 'feed', from: big.partId!, to: 'antenna', bends: [], wMm: 0.5, cuMm: 0.035 }] });
    meshRegistry.set(small.partId!, benchShape);
    const opened = sceneFromJson(saved);
    expect(meshRegistry.get(small.partId!)).toBe(benchShape);
    const part = opened.device.parts.find((p) => p.kind === 'mesh')!;
    expect(part.id).not.toBe(small.partId);
    meshRegistry.get(part.id)!.computeBoundingBox();
    expect(meshRegistry.get(part.id)!.boundingBox!.getSize(new THREE.Vector3()).x).toBeCloseTo(big.device.parts.find((p) => p.kind === 'mesh')!.wMm, 3);
    expect(opened.device.traces?.[0].from).toBe(part.id);
  });

  it('N9 a shape the scene file can\'t read is taken as missing: a box for a part, open air for a case, each with a note', async () => {
    const part = await read('widget', [[0, 0, 0, 5, 5, 5]]);
    const partFile = JSON.parse(sceneToJson(part.device));
    partFile.meshes[part.partId!] = { corners: 'not base64 at all!', triangles: 'AAAA' };
    const openedPart = sceneFromJson(JSON.stringify(partFile));
    expect(openedPart.device.parts.some((p) => p.kind === 'mesh')).toBe(true);
    expect(openedPart.notes.join(' ')).toMatch(/widget: its shape in the file could not be read, so it shows as a box/);

    const cased = await read('vented', hollowCase(DEMO.ix, DEMO.iy, END_VENTS));
    const caseFile = JSON.parse(sceneToJson(cased.device));
    caseFile.enclosureMesh = { corners: 'AAAA', triangles: 'AAAAAAAAAAAAAAAA' };
    const openedCase = sceneFromJson(JSON.stringify(caseFile));
    expect(device.surroundingsOf(openedCase.device)).toBe('open_air');
    expect(openedCase.notes.join(' ')).toMatch(/shape in the file could not be read.*open air/);
  });

  it('N10 saving a shape kept through an index fails, rather than writing other triangles than it has', async () => {
    const part = await read('widget', [[0, 0, 0, 5, 5, 5]]);
    meshRegistry.set(part.partId!, new THREE.BoxGeometry(5, 5, 5));
    expect(() => sceneToJson(part.device)).toThrow(/index/);
  });
});
