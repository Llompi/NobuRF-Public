import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BENCH_CASE_MARGIN_MM, demoDevice } from '../src/live/device/device';
import { buildDevice, emptyDesign } from '../src/live/device/formats/board_design';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { importMesh, meshRegistry, unitScale } from '../src/live/device/meshes';

// Solids in tests/fixtures/live/solids/: a 10 x 10 x 5 mm box as ASCII STL, binary STL (both z-up),
// OBJ (y-up) in mm and in meters, and a 300 x 20 x 300 mm OBJ plate that is far too roomy to be a case.
const solid = (name: string) => new File([readFileSync(new URL(`./fixtures/live/solids/${name}`, import.meta.url))], name);

/** A y-up OBJ box: x long, y tall, z deep, mm, centered on the origin. */
function objBox(name: string, x: number, y: number, z: number): File {
  const v = [-1, 1].flatMap((i) => [-1, 1].flatMap((j) => [-1, 1].map((k) => `v ${(i * x) / 2} ${(j * y) / 2} ${(k * z) / 2}`)));
  // Corners numbered 1 to 8 as (x, y, z) sign bits 4, 2, 1; two triangles a face.
  const faces = [[1, 2, 4, 3], [5, 7, 8, 6], [1, 5, 6, 2], [3, 4, 8, 7], [1, 3, 7, 5], [2, 6, 8, 4]].flatMap(([a, b, c, d]) => [`f ${a} ${b} ${c}`, `f ${a} ${c} ${d}`]);
  return new File([[...v, ...faces].join('\n')], name);
}

async function place(name: string) {
  const r = await importMesh(solid(name), demoDevice());
  return { ...r, part: r.device.parts.find((p) => p.id === r.partId)! };
}

describe('unitScale', () => {
  it('reads a solid under 1 unit across as meters', () => {
    expect(unitScale(0.01).factor).toBe(1000);
    expect(unitScale(0.01).note).not.toBeNull();
  });
  it('keeps a solid of 1 unit or more as millimeters', () => {
    expect(unitScale(10)).toEqual({ factor: 1, note: null });
    expect(unitScale(1)).toEqual({ factor: 1, note: null });
  });
});

describe('importMesh', () => {
  it.each(['box_mm_ascii.stl', 'box_mm_binary.stl', 'box_mm.obj'])('%s: a 10 x 10 footprint, 5 mm tall, no unit change', async (name) => {
    const { part, notes } = await place(name);
    expect(part.kind).toBe('mesh');
    expect(part.wMm).toBeCloseTo(10, 3);
    expect(part.dMm).toBeCloseTo(10, 3);
    expect(part.heightMm).toBeCloseTo(5, 3);
    expect(notes.some((n) => /meters|Scaled/.test(n))).toBe(false);
  });

  it('reads the meters box as meters, the same size', async () => {
    const { part, notes } = await place('box_m.obj');
    expect(notes.some((n) => n.includes('meters'))).toBe(true);
    expect(part.wMm).toBeCloseTo(10, 3);
    expect(part.dMm).toBeCloseTo(10, 3);
    expect(part.heightMm).toBeCloseTo(5, 3);
  });

  it('keeps a 300 mm plate a part, scaled to fit, not a case', async () => {
    const { part, notes } = await place('big_300mm.obj');
    expect(notes.some((n) => n.startsWith('Scaled to'))).toBe(true);
    expect(part.wMm).toBeLessThanOrEqual(0.6 * 90 + 1e-6);
    // Scaled uniformly: still 15 times wider than tall.
    expect(part.wMm / part.heightMm).toBeCloseTo(15, 3);
  });

  it('takes a snug case, one that reaches round the board with thin walls, with the least air room and a note saying so', async () => {
    const r = await importMesh(objBox('snug.obj', 92, 20, 58), demoDevice());
    expect(r.partId).toBeNull();
    expect(r.device.caseMarginMm).toBe(1);
    expect(r.notes.join(' ')).toMatch(/fits the board snugly/);
  });

  it('keeps a solid a part when it is shorter than the board, however wide', async () => {
    const r = await importMesh(objBox('tray.obj', 80, 20, 70), demoDevice());
    expect(r.partId).not.toBeNull();
    expect(r.device.enclosure ?? null).toBeNull();
  });

  it('scales a solid too long for the board to fit, with a note', async () => {
    // 80 mm long, 20 mm deep: longer than 60 % of the 90 mm board, and too narrow to reach round it as a case.
    const r = await importMesh(objBox('bar.obj', 80, 10, 20), demoDevice());
    const part = r.device.parts.find((p) => p.id === r.partId)!;
    expect(r.notes.some((n) => n.startsWith('Scaled to'))).toBe(true);
    expect(part.wMm).toBeLessThanOrEqual(0.6 * 90 + 1e-6);
    // Scaled uniformly: still 8 times longer than tall.
    expect(part.wMm / part.heightMm).toBeCloseTo(8, 3);
  });

  it.each(['box_mm_ascii.stl', 'box_mm_binary.stl', 'box_mm.obj', 'box_m.obj', 'big_300mm.obj'])('%s: never lands on the antenna', async (name) => {
    const { part, device: d } = await place(name);
    const a = d.antenna;
    const overlaps = part.xMm < a.xMm + a.lMm && part.xMm + part.wMm > a.xMm && part.yMm < a.yMm + a.wMm && part.yMm + part.dMm > a.yMm;
    expect(overlaps).toBe(false);
  });
});

describe('a case of your own', () => {
  it('reads a solid that reaches round the board as its case, turned to lie along it, with the air room inside', async () => {
    // 74 deep, 30 tall, 110 long, dropped turned: it is turned to lie along the 90 x 56 mm board.
    const r = await importMesh(objBox('weather-case.obj', 74, 30, 110), demoDevice());
    expect(r.partId).toBeNull();
    expect(r.device.parts).toHaveLength(demoDevice().parts.length);
    expect(r.device.enclosure).toMatchObject({ label: 'weather-case', heightMm: 30 });
    expect(r.device.enclosure!.lengthMm).toBeCloseTo(110, 3);
    expect(r.device.enclosure!.widthMm).toBeCloseTo(74, 3);
    // Half the spare room (min of 20 and 18 mm) less a 2 mm wall.
    expect(r.device.caseMarginMm).toBeCloseTo(7, 6);
    expect(r.notes.join(' ')).toMatch(/Read as the case round the board/);
    expect(meshRegistry.get(r.device.enclosure!.meshId)).toBeDefined();
  });

  it('keeps each case its own shape, so going back to an earlier case draws that case', async () => {
    const first = await importMesh(objBox('first.obj', 110, 30, 74), demoDevice());
    const second = await importMesh(objBox('second.obj', 120, 40, 80), first.device);
    expect(second.device.enclosure!.meshId).not.toBe(first.device.enclosure!.meshId);
    meshRegistry.get(first.device.enclosure!.meshId)!.computeBoundingBox();
    expect(meshRegistry.get(first.device.enclosure!.meshId)!.boundingBox!.getSize(new THREE.Vector3()).y).toBeCloseTo(30, 3);
  });

  it('saves and reopens with the case, and drops it for a board it no longer fits round', async () => {
    const r = await importMesh(objBox('weather-case.obj', 110, 30, 74), demoDevice());
    const saved = sceneToJson(r.device);
    // Read back from the file alone, not from the shape still held from the import.
    meshRegistry.delete(r.device.enclosure!.meshId);
    const back = sceneFromJson(saved);
    expect(back.device.enclosure).toEqual({ ...r.device.enclosure, meshId: back.device.enclosure!.meshId });
    expect(back.device.caseMarginMm).toBeCloseTo(7, 6);
    expect(meshRegistry.get(back.device.enclosure!.meshId)!.getAttribute('position').count).toBe(36);
    // A damaged file leaves the shapes on the bench as they were.
    const damaged = JSON.parse(saved);
    damaged.device.board.thicknessMm = -1;
    const before = new Map(meshRegistry);
    expect(() => sceneFromJson(JSON.stringify(damaged))).toThrow(/damaged/);
    expect(new Map(meshRegistry)).toEqual(before);
    // A saved file without the shape falls back to the bench's box, and says so.
    const file = JSON.parse(saved);
    delete file.enclosureMesh;
    const lost = sceneFromJson(JSON.stringify(file));
    expect(lost.device.enclosure).toBeNull();
    expect(lost.device.caseMarginMm).toBe(BENCH_CASE_MARGIN_MM);
    expect(lost.notes.join(' ')).toMatch(/case's shape was not in the file/);
    // A bigger board than the case: the bench's own box comes back.
    const big = buildDevice({ ...emptyDesign('KiCad board'), outline: { x0: 0, y0: 0, x1: 150, y1: 100 } }, r.device);
    expect(big.device.enclosure).toBeNull();
    expect(big.device.caseMarginMm).toBe(BENCH_CASE_MARGIN_MM);
    expect(big.report.skipped.join(' ')).toMatch(/doesn't reach round this board/);
  });
});
