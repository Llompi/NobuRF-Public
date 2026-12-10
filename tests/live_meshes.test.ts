import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoDevice } from '../src/live/device/device';
import { importMesh, unitScale } from '../src/live/device/meshes';

// Solids in tests/fixtures/live/solids/: a 10 x 10 x 5 mm box as ASCII STL, binary STL (both z-up),
// OBJ (y-up) in mm and in meters, and a 300 x 20 x 300 mm OBJ box that is too big for the board.
const solid = (name: string) => new File([readFileSync(new URL(`./fixtures/live/solids/${name}`, import.meta.url))], name);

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

  it('scales a 300 mm solid to fit, with a note', async () => {
    const { part, notes } = await place('big_300mm.obj');
    expect(notes.some((n) => n.startsWith('Scaled to'))).toBe(true);
    expect(part.wMm).toBeLessThanOrEqual(0.6 * 90 + 1e-6);
    expect(part.dMm).toBeLessThanOrEqual(0.6 * 56 + 1e-6);
    // Scaled uniformly: still 15 times wider than tall.
    expect(part.wMm / part.heightMm).toBeCloseTo(15, 3);
  });

  it.each(['box_mm_ascii.stl', 'box_mm_binary.stl', 'box_mm.obj', 'box_m.obj', 'big_300mm.obj'])('%s: never lands on the antenna', async (name) => {
    const { part, device: d } = await place(name);
    const a = d.antenna;
    const overlaps = part.xMm < a.xMm + a.lMm && part.xMm + part.wMm > a.xMm && part.yMm < a.yMm + a.wMm && part.yMm + part.dMm > a.yMm;
    expect(overlaps).toBe(false);
  });
});
