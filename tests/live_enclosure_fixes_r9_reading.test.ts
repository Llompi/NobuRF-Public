/**
 * Live 0.3.1 fix round 9, reading small solids: one or more tests for each finding of
 * docs/research/live-enclosure/FIX-BRIEF-9.md (P1-1, P3-1), each failing on fe8300e and passing after its fix, plus
 * guards that pass on both. The small parts are the reviewer's open solids (an extruded heatsink with its outer fins
 * flush with its base, a USB-A shell, a tube, a shield can, a U channel), drawn as the watertight solids CAD tools
 * export, in a file with no unit; the cases are the corpus's (tests/fixtures/live/enclosure/realistic_cases.ts), scaled
 * to the unit a file with no unit of its own may really be in.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { demoDevice, type Device } from '../src/live/device/device';
import { importKicad } from '../src/live/device/kicad';
import { importMesh } from '../src/live/device/meshes';
import { boxyQuads, caseAround, scaledBy, trianglesOf, wallCut, type CaseAround, type Triangle } from './fixtures/live/enclosure/realistic_cases';

/** Triangles as one binary STL, its triangle count as given (the true count unless it is to be damaged). */
function binaryStlBytes(tris: Triangle[], statedCount = tris.length): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(84 + 50 * tris.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, statedCount, true);
  tris.forEach((tri, n) => tri.forEach((p, c) => p.forEach((v, a) => view.setFloat32(84 + 50 * n + 12 + 12 * c + 4 * a, v, true))));
  return bytes;
}
const binaryStl = (name: string, tris: Triangle[]) => new File([binaryStlBytes(tris)], `${name.replace(/[^A-Za-z0-9]+/g, '-')}.stl`);

const within = (v: number, lo: number, hi: number) => v > lo && v < hi;

/**
 * An extruded heatsink W mm square: a base plate W / 10 thick and fins W / 20 thick standing to W / 2 high, its outer
 * fins flush with the base's edges (the usual extrusion), or inset that far in from them.
 */
function extrudedHeatsink(widthMm: number, fins: number, insetMm = 0): Triangle[] {
  const half = widthMm / 2, finHalf = widthMm / 40, base = widthMm / 10, height = widthMm / 2;
  const middles = Array.from({ length: fins }, (_, k) => -half + insetMm + finHalf + (k * (widthMm - 2 * insetMm - 2 * finHalf)) / (fins - 1));
  return trianglesOf(boxyQuads([-half, half, ...middles.flatMap((c) => [c - finHalf, c + finHalf])], [-half, half], [0, base, height],
    (x, y, z) => within(x, -half, half) && within(y, -half, half) && z > 0 && (z < base || (z < height && middles.some((c) => Math.abs(x - c) < finHalf)))));
}

/**
 * A thin-walled box, outside ±halfX × ±halfY × 0..height, its walls wall thick, with the faces named left off: 'y-' is
 * its front, 'z-' its bottom, 'z+' its top.
 */
function openShell(halfX: number, halfY: number, height: number, wall: number, open: Array<'y-' | 'y+' | 'z-' | 'z+'>): Triangle[] {
  const insideY = (y: number) => within(y, open.includes('y-') ? -halfY - 1 : -halfY + wall, open.includes('y+') ? halfY + 1 : halfY - wall);
  const insideZ = (z: number) => within(z, open.includes('z-') ? -1 : wall, open.includes('z+') ? height + 1 : height - wall);
  return trianglesOf(boxyQuads([-halfX, -halfX + wall, halfX - wall, halfX], [-halfY, -halfY + wall, halfY - wall, halfY], [0, wall, height - wall, height],
    (x, y, z) => within(x, -halfX, halfX) && within(y, -halfY, halfY) && within(z, 0, height) && !(within(x, -halfX + wall, halfX - wall) && insideY(y) && insideZ(z))));
}

const kicadBoard = (name: string): Device => importKicad(readFileSync(new URL(`./fixtures/live/kicad/${name}.kicad_pcb`, import.meta.url), 'utf8'), demoDevice()).device;
const partOf = (r: { device: Device; partId: string | null }) => r.device.parts.find((p) => p.id === r.partId) ?? null;
const sizeOf = (r: { device: Device; partId: string | null }) => {
  const p = partOf(r);
  return p ? [p.wMm, p.dMm, p.heightMm].map((v) => Math.round(v * 10) / 10).sort((a, b) => b - a) : null;
};

/** Expects the solid, dropped on the board, to be added as a part of this size (largest first), the case left as it was. */
async function expectAPart(name: string, tris: Triangle[], d: Device, size: number[]): Promise<void> {
  const r = await importMesh(binaryStl(name, tris), d);
  const said = r.notes.join(' ');
  expect(r.partId, `${name}: ${said}`).not.toBeNull();
  expect(sizeOf(r), name).toEqual(size);
  expect(device.surroundingsOf(r.device), name).toBe(device.surroundingsOf(d));
  expect(r.device.enclosure, name).toBe(d.enclosure);
  expect(said, name).not.toMatch(/read in (centimeters|inches)|case round the board/);
}

describe('Fix round 9, reading small solids: an open small solid stays a part in a guessed unit', () => {
  it('P1-1 a 20 mm extruded heatsink with its outer fins flush reads as a part on the demo board, as 0.3.0 reads it', async () => {
    await expectAPart('heatsink 20 flush', extrudedHeatsink(20, 5), demoDevice(), [20, 20, 10]);
  }, 120_000);

  it('P1-1 a 25 mm extruded heatsink with its outer fins flush reads as a part on sonde_xilinx', async () => {
    await expectAPart('heatsink 25 flush', extrudedHeatsink(25, 8), kicadBoard('sonde_xilinx'), [25, 25, 12.5]);
  }, 120_000);

  it.each([
    ['USB-A shell open at its front', openShell(7, 6.5, 7, 0.8, ['y-']), [14, 13, 7]],
    ['tube open at both ends', openShell(6, 10, 8, 1, ['y-', 'y+']), [20, 12, 8]],
    ['shield can open at its bottom', openShell(7.5, 7.5, 3, 0.6, ['z-']), [15, 15, 3]],
    ['U channel open at its top', openShell(5, 15, 8, 1, ['z+']), [30, 10, 8]],
  ] as const)('P1-1 a %s, in a file with no unit, reads as a part on the demo board, never as a case in centimeters or inches', async (name, tris, size) => {
    await expectAPart(name, [...tris], demoDevice(), [...size]);
  }, 120_000);

  it('P1-1 guard: a heatsink with its outer fins 1 mm in reads as a part, as it did', async () => {
    await expectAPart('heatsink 20 inset', extrudedHeatsink(20, 5, 1), demoDevice(), [20, 20, 10]);
  }, 120_000);

  it('P1-1 guard: a real case drawn in centimeters or inches still reads as the case with both vents, on the demo board and sonde_xilinx', async () => {
    for (const [boardName, d] of [['demo', demoDevice()], ['sonde_xilinx', kicadBoard('sonde_xilinx')]] as const) {
      const shape: CaseAround = { L: d.board.lengthMm, W: d.board.widthMm };
      const vented = caseAround({ ...shape, cuts: [wallCut(shape, 'xMin', 0, 20, 6, 16), wallCut(shape, 'xMax', 0, 20, 6, 16)] });
      for (const [unit, mmPerUnit] of [['centimeters', 10], ['inches', 25.4]] as const) {
        const r = await importMesh(binaryStl(`case in ${unit}`, scaledBy(vented, 1 / mmPerUnit)), d);
        const said = r.notes.join(' ');
        expect(device.surroundingsOf(r.device), `${boardName} in ${unit}: ${said}`).toBe('own_case');
        expect(said).toMatch(new RegExp(`read in ${unit}`));
        expect(device.caseOpenings(r.device).map((o) => [o.wall, Math.round(o.widthMm)]), `${boardName} in ${unit}`).toEqual([['xMin', 20], ['xMax', 20]]);
      }
    }
  }, 240_000);
});

describe('Fix round 9, reading small solids: damaged files', () => {
  it('P3-1 a binary STL whose triangle count is damaged is refused as a damaged count, not as a file cut short', async () => {
    const tris = extrudedHeatsink(20, 5).slice(0, 12);
    await expect(importMesh(new File([binaryStlBytes(tris, 4_294_967_295)], 'damaged.stl'), demoDevice())).rejects.toThrow(
      /^damaged\.stl is not an STL file this can read: it does not start as a text STL does, and as a binary STL its header's triangle count is damaged, giving 4,294,967,295 triangles, which would need 214,748,364,834 bytes, in a file of 684 bytes\.$/,
    );
  });

  it('P3-1 guard: a binary STL a few triangles short is still refused as cut short', async () => {
    const tris = extrudedHeatsink(20, 5).slice(0, 12);
    const whole = binaryStlBytes(tris);
    await expect(importMesh(new File([whole.subarray(0, whole.length - 10)], 'cut.stl'), demoDevice())).rejects.toThrow(
      /^cut\.stl is not an STL file this can read: it does not start as a text STL does, and as a binary STL it is cut short, with 674 bytes where the 12 triangles its header gives need 684\.$/,
    );
  });
});
