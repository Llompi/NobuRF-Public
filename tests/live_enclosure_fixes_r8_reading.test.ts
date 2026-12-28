/**
 * Live 0.3.1 fix round 8, reading small solids: one or more tests for each finding of
 * docs/research/live-enclosure/FIX-BRIEF-8.md Part A (P1-1, P3-3, P3-4), each failing on b4d113e and passing after its
 * fix, plus guards that pass on both. The small parts are the reviewer's shapes (a wedge, a pyramid, a finned heatsink)
 * drawn as the watertight solids CAD tools export; the cases are the corpus's (tests/fixtures/live/enclosure/
 * realistic_cases.ts), scaled to the unit a file with no unit of its own may really be in.
 */
import { describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { demoDevice, type Device } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { boxyQuads, caseAround, scaledBy, slopedLidCase, trianglesOf, wallCut, type CaseAround, type Point, type Triangle } from './fixtures/live/enclosure/realistic_cases';

/** Triangles as one binary STL, its 80-byte header starting with header. */
function binaryStlBytes(tris: Triangle[], header = ''): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(84 + 50 * tris.length);
  bytes.set(new TextEncoder().encode(header.slice(0, 80)), 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, tris.length, true);
  tris.forEach((tri, n) => tri.forEach((p, c) => p.forEach((v, a) => view.setFloat32(84 + 50 * n + 12 + 12 * c + 4 * a, v, true))));
  return bytes;
}
const binaryStl = (name: string, tris: Triangle[]) => new File([binaryStlBytes(tris)], `${name.replace(/[^A-Za-z0-9]+/g, '-')}.stl`);

/** A convex solid from its faces (each a loop of corners), every triangle turned to face away from its middle. */
function convexSolid(faces: Point[][]): Triangle[] {
  const corners = faces.flat();
  const middle = [0, 1, 2].map((a) => corners.reduce((sum, p) => sum + p[a], 0) / corners.length);
  return faces.flatMap((face) => face.slice(2).map((_, k): Triangle => {
    const [a, b, c] = [face[0], face[k + 1], face[k + 2]];
    const u = [0, 1, 2].map((i) => b[i] - a[i]), v = [0, 1, 2].map((i) => c[i] - a[i]);
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const outward = normal.reduce((sum, n, i) => sum + n * (a[i] - middle[i]), 0) > 0;
    return outward ? [a, b, c] : [a, c, b];
  }));
}

/** A 10 × 8 × 6 mm wedge: a box whose top slopes from 6 mm high at one end to nothing at the other. */
const wedge = (): Triangle[] => convexSolid([
  [[-5, -4, 0], [5, -4, 0], [5, 4, 0], [-5, 4, 0]],
  [[-5, -4, 0], [-5, 4, 0], [-5, 4, 6], [-5, -4, 6]],
  [[-5, -4, 6], [-5, 4, 6], [5, 4, 0], [5, -4, 0]],
  [[-5, -4, 0], [-5, -4, 6], [5, -4, 0]],
  [[-5, 4, 0], [5, 4, 0], [-5, 4, 6]],
]);

/** A pyramid 6 mm high on a 10 × 8 mm base. */
const pyramid = (): Triangle[] => {
  const apex: Point = [0, 0, 6];
  const base: Point[] = [[-5, -4, 0], [5, -4, 0], [5, 4, 0], [-5, 4, 0]];
  return convexSolid([base, ...base.map((p, k) => [p, base[(k + 1) % 4], apex])]);
};

/** A 20 × 20 mm heatsink: a 2 mm base plate and five fins 1.2 mm thick standing 8 mm over it, as one solid. */
const finnedHeatsink = (): Triangle[] => {
  const fins = [-8, -4, 0, 4, 8];
  const finEdges = fins.flatMap((c) => [c - 0.6, c + 0.6]);
  return trianglesOf(boxyQuads([-10, 10, ...finEdges], [-10, 10], [0, 2, 10],
    (x, y, z) => Math.abs(x) < 10 && Math.abs(y) < 10 && z > 0 && (z < 2 || (z < 10 && fins.some((c) => Math.abs(x - c) < 0.6)))));
};

/** A cylinder 8 mm across and 10 mm high, faceted every 15°. */
const cylinder = (): Triangle[] => {
  const ring = (z: number) => Array.from({ length: 24 }, (_, k): Point => [4 * Math.cos((k * Math.PI) / 12), 4 * Math.sin((k * Math.PI) / 12), z]);
  const [bottom, top] = [ring(0), ring(10)];
  return convexSolid([bottom, top, ...bottom.map((p, k) => [p, bottom[(k + 1) % 24], top[(k + 1) % 24], top[k]])]);
};

/** A 10 × 8 × 6 mm box with its top edges chamfered 2 mm. */
const chamferedBox = (): Triangle[] => convexSolid([
  [[-5, -4, 0], [5, -4, 0], [5, 4, 0], [-5, 4, 0]],
  [[-3, -2, 6], [3, -2, 6], [3, 2, 6], [-3, 2, 6]],
  [[-5, -4, 0], [5, -4, 0], [5, -4, 4], [-5, -4, 4]], [[-5, 4, 0], [5, 4, 0], [5, 4, 4], [-5, 4, 4]],
  [[-5, -4, 0], [-5, 4, 0], [-5, 4, 4], [-5, -4, 4]], [[5, -4, 0], [5, 4, 0], [5, 4, 4], [5, -4, 4]],
  [[-5, -4, 4], [5, -4, 4], [3, -2, 6], [-3, -2, 6]], [[-5, 4, 4], [5, 4, 4], [3, 2, 6], [-3, 2, 6]],
  [[-5, -4, 4], [-5, 4, 4], [-3, 2, 6], [-3, -2, 6]], [[5, -4, 4], [5, 4, 4], [3, 2, 6], [3, -2, 6]],
]);

/** A ball 8 mm across, faceted every 30°. */
const sphere = (): Triangle[] => {
  const at = (i: number, j: number): Point => {
    const [theta, phi] = [(i * Math.PI) / 6, (j * Math.PI) / 6];
    return [4 * Math.sin(theta) * Math.cos(phi), 4 * Math.sin(theta) * Math.sin(phi), 4 + 4 * Math.cos(theta)];
  };
  const faces: Point[][] = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 12; j++) {
    const loop = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
    faces.push(loop.filter((p, k) => loop.findIndex((q) => q.every((v, a) => Math.abs(v - p[a]) < 1e-9)) === k));
  }
  return convexSolid(faces);
};

const partOf = (r: { device: Device; partId: string | null }) => r.device.parts.find((p) => p.id === r.partId) ?? null;
const sizeOf = (r: { device: Device; partId: string | null }) => {
  const p = partOf(r);
  return p ? [p.wMm, p.dMm, p.heightMm].map((v) => Math.round(v * 10) / 10) : null;
};

describe('Fix round 8, reading small solids: a part that is not a box stays a part', () => {
  it.each([['wedge', wedge(), [10, 8, 6]], ['pyramid', pyramid(), [10, 8, 6]], ['finned heatsink', finnedHeatsink(), [20, 20, 10]]] as const)(
    'P1-1 a %s in a file with no unit reads as a part in millimeters, as 0.3.0 reads it, never as a case in centimeters or inches',
    async (name, tris, size) => {
      const d = demoDevice();
      const r = await importMesh(binaryStl(name, tris), d);
      const said = r.notes.join(' ');
      expect(r.partId, said).not.toBeNull();
      expect(sizeOf(r)).toEqual(size);
      expect(device.surroundingsOf(r.device)).toBe(device.surroundingsOf(d));
      expect(r.device.enclosure).toBe(d.enclosure);
      expect(said).not.toMatch(/read in (centimeters|inches)|no lid over the board|case round the board/);
    },
  );

  it('P1-1 guard: a cylinder, a chamfered box and a ball read as parts too', async () => {
    for (const [name, tris] of [['cylinder', cylinder()], ['chamfered box', chamferedBox()], ['ball', sphere()]] as const) {
      const r = await importMesh(binaryStl(name, tris), demoDevice());
      expect(r.partId, `${name}: ${r.notes.join(' ')}`).not.toBeNull();
    }
  });

  it('P1-1 guard: a real case drawn in centimeters or inches, with a flat or a sloped lid, still reads as the case with both vents', async () => {
    const shape: CaseAround = { L: 90, W: 56 };
    const flatLid = caseAround({ ...shape, cuts: [wallCut(shape, 'xMin', 0, 20, 6, 16), wallCut(shape, 'xMax', 0, 20, 6, 16)] });
    for (const [lid, tris] of [['flat', flatLid], ['sloped 6 degrees', slopedLidCase(6, 'x')]] as const) {
      for (const [unit, mmPerUnit] of [['centimeters', 10], ['inches', 25.4]] as const) {
        const r = await importMesh(binaryStl(`case in ${unit}`, scaledBy(tris, 1 / mmPerUnit)), demoDevice());
        const said = r.notes.join(' ');
        expect(device.surroundingsOf(r.device), `${lid} lid in ${unit}: ${said}`).toBe('own_case');
        expect(said).toMatch(new RegExp(`read in ${unit}`));
        expect(device.caseOpenings(r.device).map((o) => [o.wall, Math.round(o.widthMm)]), `${lid} lid in ${unit}`).toEqual([['xMin', 20], ['xMax', 20]]);
      }
    }
  });
});

/** A binary little-endian PLY of one triangle, whose header claims vertexRows corners. */
function plyClaiming(vertexRows: number): File {
  const header = ['ply', 'format binary_little_endian 1.0', `element vertex ${vertexRows}`, 'property float x', 'property float y', 'property float z',
    'element face 1', 'property list uchar int vertex_indices', 'end_header', ''].join('\n');
  const body = new DataView(new ArrayBuffer(12 * 3 + 1 + 12));
  [[0, 0, 0], [10, 0, 0], [0, 8, 6]].flat().forEach((v, k) => body.setFloat32(4 * k, v, true));
  body.setUint8(36, 3);
  [0, 1, 2].forEach((k) => body.setInt32(37 + 4 * k, k, true));
  return new File([new TextEncoder().encode(header), body.buffer], 'claims.ply');
}

describe('Fix round 8, reading small solids: damaged files', () => {
  it('P3-3 a PLY whose header claims more corners than the file holds is refused in plain words, before any allocation', async () => {
    for (const rows of [200_000_000, 4_000_000_000]) {
      await expect(importMesh(plyClaiming(rows), demoDevice()), `${rows} rows`).rejects.toThrow(
        new RegExp(`claims\\.ply is not a PLY file this can read: its header gives more rows \\(${rows.toLocaleString('en-US')} vertex, 1 face\\) than its 49-byte body can hold \\(the file may be cut short or its header damaged\\)\\.`),
      );
    }
  });

  it('P3-4 a binary STL cut short is refused as cut short, whatever its header starts with, and a file shorter than the header too', async () => {
    const tris = wedge();
    expect(tris.length).toBe(8);
    const whole = binaryStlBytes(tris, 'solid written by a binary exporter');
    await expect(importMesh(new File([whole.subarray(0, whole.length - 50)], 'cut.stl'), demoDevice())).rejects.toThrow(
      /^cut\.stl is not an STL file this can read: it starts as a text STL does but has no facets, and as a binary STL it is cut short, with 434 bytes where the 8 triangles its header gives need 484\.$/,
    );
    await expect(importMesh(new File([new Uint8Array(72)], 'tiny.stl'), demoDevice())).rejects.toThrow(
      /^tiny\.stl is not an STL file this can read: it does not start as a text STL does, and as a binary STL it is cut short, with 72 bytes where a binary STL's header alone takes 84\.$/,
    );
  });

  it('P3-3 and P3-4 guard: the same PLY and STL whole still read as the part', async () => {
    expect(sizeOf(await importMesh(plyClaiming(3), demoDevice()))).not.toBeNull();
    expect(sizeOf(await importMesh(new File([binaryStlBytes(chamferedBox(), 'solid written by a binary exporter')], 'whole.stl'), demoDevice()))).toEqual([10, 8, 6]);
  });
});
