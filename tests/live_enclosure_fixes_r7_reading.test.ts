/**
 * Live 0.3.1 fix round 7, reading case files: one or more tests for each finding of
 * docs/research/live-enclosure/FIX-BRIEF-7.md Part A (P1-1, P2-3, P3-1, P3-2, the reading half of P3-7, P3-8), each
 * failing on 7787652 and passing after its fix, plus guards that pass on both. The cases are watertight solids round the
 * board from the corpus (tests/fixtures/live/enclosure/realistic_cases.ts), as CAD tools export box cases, with the
 * feature each finding is about added: never numbers tuned to pass.
 */
import { describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { demoDevice, type Device } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { meshRegistry, sliceEnclosure, type EnclosureSlice } from '../src/live/device/enclosure';
import {
  caseAround, domedLidCase, slopedLidCase, turnedAboutZ, wallCut, withLidRaised, type Block, type CaseAround, type Triangle, type Wall,
} from './fixtures/live/enclosure/realistic_cases';

const sliceOf = (d: Device): EnclosureSlice => sliceEnclosure(meshRegistry.get(d.enclosure!.meshId)!, { ...d.board, tallestPartMm: device.tallestPartMm(d) }, device.airCellMm(d));
const openingsOf = (d: Device) => device.caseOpenings(d).map((o) => [o.wall, Math.round(o.centerMm), Math.round(o.widthMm)]);
const demoShape: CaseAround = { L: 90, W: 56 };
/** Vents run up the wall from below the board to well over it, as a printed case's slots do. */
const VENT_Z: [number, number] = [6, 16];
const endVents = (c: CaseAround, along = 0, width = 20): Block[] => [wallCut(c, 'xMin', along, width, ...VENT_Z), wallCut(c, 'xMax', along, width, ...VENT_Z)];

/** Triangles as one binary STL, with extra bytes after its last triangle and its 80-byte header starting with header. */
function binaryStl(name: string, tris: Triangle[], trailingBytes = 0, header = ''): File {
  const bytes = new Uint8Array(84 + 50 * tris.length + trailingBytes);
  bytes.set(new TextEncoder().encode(header.slice(0, 80)), 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, tris.length, true);
  tris.forEach((tri, n) => tri.forEach((p, c) => p.forEach((v, a) => view.setFloat32(84 + 50 * n + 12 + 12 * c + 4 * a, v, true))));
  return new File([bytes], `${name.replace(/[^A-Za-z0-9]+/g, '-')}.stl`);
}

/** A 10 × 8 × 6 mm box's six faces, each as its four corners in order round it, facing out. */
const BOX_FACES: Array<[number, number, number][]> = (() => {
  const p = (i: number, j: number, k: number): [number, number, number] => [10 * i, 8 * j, 6 * k];
  return [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)],
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)],
  ];
})();
const BOX_CORNERS = BOX_FACES.flat().filter((p, n, all) => all.findIndex((q) => q.join() === p.join()) === n);
const cornerOf = (p: [number, number, number]) => BOX_CORNERS.findIndex((q) => q.join() === p.join());

/** The box as a .glb whose every face is one primitive of mode 5 (a strip of two triangles) or 6 (a fan of two). */
function stripOrFanGlb(mode: 5 | 6): File {
  // A quad a b c d is the strip a b d c, or the fan a b c d.
  const order = mode === 5 ? [0, 1, 3, 2] : [0, 1, 2, 3];
  const corners = new Float32Array(BOX_FACES.flatMap((face) => order.flatMap((k) => face[k])));
  const json = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }], scene: 0, nodes: [{ mesh: 0 }],
    buffers: [{ byteLength: corners.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: corners.byteLength }],
    accessors: BOX_FACES.map((_, n) => ({ bufferView: 0, byteOffset: 48 * n, componentType: 5126, count: 4, type: 'VEC3' })),
    meshes: [{ primitives: BOX_FACES.map((_, n) => ({ attributes: { POSITION: n }, mode })) }],
  };
  const pad = (b: Uint8Array, fill: number) => { const out = new Uint8Array(Math.ceil(b.length / 4) * 4).fill(fill); out.set(b); return out; };
  const jsonChunk = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const binChunk = pad(new Uint8Array(corners.buffer), 0);
  const glb = new Uint8Array(12 + 8 + jsonChunk.length + 8 + binChunk.length);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, glb.length, true);
  view.setUint32(12, jsonChunk.length, true); view.setUint32(16, 0x4e4f534a, true); glb.set(jsonChunk, 20);
  view.setUint32(20 + jsonChunk.length, binChunk.length, true); view.setUint32(24 + jsonChunk.length, 0x004e4942, true); glb.set(binChunk, 28 + jsonChunk.length);
  return new File([glb], `box-mode-${mode}.glb`);
}

/**
 * The box as a PLY: its faces as tristrips (one row holding every face's strip, split by -1, as scanners write it),
 * or as faces of more than four corners (each side face's quad with a fifth corner at the middle of its first edge).
 */
function plyBox(kind: 'tristrips' | 'pentagons', format: 'ascii' | 'binary_little_endian'): File {
  const strips = BOX_FACES.flatMap((face, n) => [...(n ? [-1] : []), ...[0, 1, 3, 2].map((k) => cornerOf(face[k]))]);
  const corners = BOX_CORNERS.map((p) => [...p]);
  const faces = BOX_FACES.map((face) => face.map(cornerOf));
  if (kind === 'pentagons') {
    // A corner in the middle of each face's first edge makes it a pentagon; the faces beside it share that edge, so
    // each gets the same corner on its edge too, and the solid stays closed.
    for (const face of faces) {
      const [a, b] = [face[0], face[1]];
      const mid = corners.findIndex((p) => p.join() === corners[a].map((v, k) => (v + corners[b][k]) / 2).join());
      const at = mid >= 0 ? mid : corners.push(corners[a].map((v, k) => (v + corners[b][k]) / 2)) - 1;
      face.splice(1, 0, at);
    }
    for (const face of faces) {
      for (let k = 0; k < face.length; k++) {
        const [a, b] = [face[k], face[(k + 1) % face.length]];
        const mid = corners.findIndex((p) => p.join() === corners[a].map((v, n) => (v + corners[b][n]) / 2).join());
        if (mid >= 0 && !face.includes(mid)) face.splice(k + 1, 0, mid);
      }
    }
  }
  const header = ['ply', `format ${format} 1.0`, 'comment a 10 x 8 x 6 mm box', `element vertex ${corners.length}`, 'property float x', 'property float y', 'property float z',
    ...(kind === 'tristrips' ? ['element tristrips 1', 'property list int int vertex_indices'] : [`element face ${faces.length}`, 'property list uchar int vertex_indices']), 'end_header', ''].join('\n');
  if (format === 'ascii') {
    const body = [...corners.map((p) => p.join(' ')), ...(kind === 'tristrips' ? [`${strips.length} ${strips.join(' ')}`] : faces.map((f) => `${f.length} ${f.join(' ')}`))].join('\n');
    return new File([`${header}${body}\n`], `box-${kind}.ply`);
  }
  const listBytes = kind === 'tristrips' ? 4 + 4 * strips.length : faces.reduce((sum, f) => sum + 1 + 4 * f.length, 0);
  const body = new DataView(new ArrayBuffer(12 * corners.length + listBytes));
  let at = 0;
  for (const p of corners) for (const v of p) { body.setFloat32(at, v, true); at += 4; }
  if (kind === 'tristrips') { body.setInt32(at, strips.length, true); at += 4; for (const k of strips) { body.setInt32(at, k, true); at += 4; } }
  else for (const f of faces) { body.setUint8(at++, f.length); for (const k of f) { body.setInt32(at, k, true); at += 4; } }
  return new File([new TextEncoder().encode(header), body.buffer], `box-${kind}-binary.ply`);
}

/** The imported part's size, mm, rounded to a tenth. */
const partSize = (r: { device: Device; partId: string | null }) => {
  const p = r.device.parts.find((q) => q.id === r.partId);
  return p ? [p.wMm, p.dMm, p.heightMm].map((v) => Math.round(v * 10) / 10) : null;
};

describe('Fix round 7, reading case files: lids that are not flat', () => {
  it('P1-1 a closed case with a sloped or domed lid reads as your case with both vents, never as a base with no lid', async () => {
    for (const [name, triangles] of [['lid sloped 6 degrees along', slopedLidCase(6, 'x')], ['lid sloped 8 degrees across', slopedLidCase(8, 'y')], ['domed lid', domedLidCase()]] as const) {
      const r = await importMesh(binaryStl(name, triangles), demoDevice());
      const notes = r.notes.join(' ');
      expect(device.surroundingsOf(r.device), `${name}: ${notes}`).toBe('own_case');
      expect(openingsOf(r.device), name).toEqual([['xMin', 28, 20], ['xMax', 28, 20]]);
      // Nothing of the room air over the lid's low side is read as a hole in the case.
      expect(notes, name).not.toMatch(/no lid over the board|lid or floor has openings|Side-wall openings outside the air layer/);
      // The lid's underside is read over the board, between its lowest and highest, not at the top of the shape.
      const slice = sliceOf(r.device);
      expect(slice.lidUndersideAboveBoardMm, name).toBeLessThan(r.device.enclosure!.heightMm - slice.boardMiddleAboveCaseBottomMm - 2);
    }
  }, 60_000);

  it('P1-1 (a guard) a base with no lid still opens in open air with its note, however its lid would have sloped', async () => {
    const tray = { ...demoShape, h: 14, openTop: true, cuts: endVents({ ...demoShape, h: 14 }) };
    const r = await importMesh(binaryStl('tray', caseAround(tray)), demoDevice());
    expect(device.surroundingsOf(r.device)).toBe('open_air');
    expect(r.notes.join(' ')).toMatch(/has no lid over the board/);
  });

  it('P3-2 the "posts hang from its lid" note is for posts: a lid rib or a vaulted lid never says the case may be upside down', async () => {
    const ribbed = { ...demoShape, cuts: endVents(demoShape), adds: [[-0.75, 0.75, -34.5, 34.5, 15, 21] as Block] };
    const vaulted = { ...demoShape, cuts: endVents(demoShape), gridStepMm: 4 };
    for (const [name, triangles] of [['lid rib wall to wall', caseAround(ribbed)], ['vaulted lid', withLidRaised(vaulted, (_x, y) => 4 * (1 - (y / 36) ** 2))]] as const) {
      const r = await importMesh(binaryStl(name, triangles), demoDevice());
      expect(device.surroundingsOf(r.device), name).toBe('own_case');
      expect(r.notes.join(' '), name).not.toMatch(/Posts or bosses hang from its lid/);
    }
    // Screw bosses from the lid down toward the board's mounting holes still say it (a guard: true before the fix too).
    const holes = [[-41, -24], [41, -24], [-41, 24], [41, 24]];
    const bossed = { ...demoShape, cuts: endVents(demoShape), adds: holes.map(([x, y]) => [x - 3, x + 3, y - 3, y + 3, 11, 21] as Block) };
    const r = await importMesh(binaryStl('lid bosses', caseAround(bossed)), demoDevice());
    expect(r.notes.join(' ')).toMatch(/Posts or bosses hang from its lid/);
  }, 60_000);

  it('P3-7 a lid rib right across the case opens in open air naming the rib, not saying the board sits outside the case', async () => {
    // A 1.5 mm rib from the lid down through the air layer, wall to wall, ending 1.7 mm over the board's top face.
    const rib = { ...demoShape, cuts: endVents(demoShape), adds: [[-0.75, 0.75, -34.5, 34.5, 11, 21] as Block] };
    const r = await importMesh(binaryStl('rib across', caseAround(rib)), demoDevice());
    expect(device.surroundingsOf(r.device)).toBe('open_air');
    const notes = r.notes.join(' ');
    expect(notes).toMatch(/has a rib from its lid right across the case over the board: ribs like it part the air over the board's outline in this view/);
    expect(notes).not.toMatch(/doesn't sit inside the case/);
  });
});

describe('Fix round 7, reading case files: file formats', () => {
  it('P2-3 a binary STL with bytes after its last triangle reads, as three reads it; one shorter than its count is refused', async () => {
    const box: Triangle[] = BOX_FACES.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as Triangle[]);
    for (const [trailing, header] of [[1, ''], [80, ''], [4, 'solid written by a binary exporter']] as const) {
      const r = await importMesh(binaryStl(`box +${trailing}`, box, trailing, header), demoDevice());
      expect(partSize(r), `${trailing} bytes after, header "${header}"`).toEqual([10, 8, 6]);
    }
    const whole = new Uint8Array(await binaryStl('box', box).arrayBuffer());
    await expect(importMesh(new File([whole.subarray(0, whole.length - 10)], 'cut.stl'), demoDevice())).rejects.toThrow(/cut\.stl is not an STL file this can read: it does not start as a text STL does, and as a binary STL it is cut short, with 674 bytes where the 12 triangles its header gives need 684\./);
  });

  it('P3-1 a glTF of triangle strips or fans reads as the solid it draws', async () => {
    for (const mode of [5, 6] as const) {
      const r = await importMesh(stripOrFanGlb(mode), demoDevice());
      // glTF is y-up: the box's file z (6 mm) is the board's width-wise depth, its file y (8 mm) its height.
      expect(partSize(r), `mode ${mode}`).toEqual([10, 6, 8]);
    }
  });

  it('P3-1 a PLY of tristrips, or of faces with more than four corners, reads as the solid it draws, text or binary', async () => {
    for (const kind of ['tristrips', 'pentagons'] as const) {
      for (const format of ['ascii', 'binary_little_endian'] as const) {
        const r = await importMesh(plyBox(kind, format), demoDevice());
        expect(partSize(r), `${kind}, ${format}`).toEqual([10, 8, 6]);
        // Every face is there: the solid closes, so its volume is the box's.
        const g = meshRegistry.get(r.partId!)!;
        const p = g.getAttribute('position').array as Float32Array;
        let volume = 0;
        for (let t = 0; t < p.length; t += 9) volume += (p[t] * (p[t + 4] * p[t + 8] - p[t + 5] * p[t + 7]) - p[t + 1] * (p[t + 3] * p[t + 8] - p[t + 5] * p[t + 6]) + p[t + 2] * (p[t + 3] * p[t + 7] - p[t + 4] * p[t + 6])) / 6;
        expect(Math.abs(volume), `${kind}, ${format}`).toBeCloseTo(480, 0);
      }
    }
  });
});

describe('Fix round 7, reading case files: which way round a case goes', () => {
  it('P3-8 a roomy cutout, or a notch from the port up to the lid, settles the way round when it is the only opening there', async () => {
    // The demo board's USB is at its right edge, board y 36 to 45 (file y 8 to 17), its top about 12.5 mm over the
    // case's bottom, the lid's underside at 20 mm. The case has a 12 mm vent at board y 14 in each end, and one cutout
    // for the USB.
    const cutouts: Array<[string, number, number, number, number]> = [
      ['3 mm clear of each end', 5, 20, 7, 13],
      ['a notch from the port up to the lid', 8, 17, 7, 20],
    ];
    const vents = endVents(demoShape, -14, 12);
    for (const [name, y0, y1, z0, z1] of cutouts) {
      const triangles = caseAround({ ...demoShape, cuts: [...vents, [50.5, 54, y0, y1, z0, z1]] });
      for (const deg of [0, 180]) {
        const r = await importMesh(binaryStl(`${name} ${deg}`, turnedAboutZ(triangles, deg)), demoDevice());
        const notes = r.notes.join(' ');
        // The right way round puts both vents at board y 14, the cutout's end at the USB.
        const vented = openingsOf(r.device).filter(([, , width]) => width === 12);
        expect(vented, `${name}, turned ${deg} in its file: ${notes}`).toEqual([['xMin', 14, 12], ['xMax', 14, 12]]);
        if (deg === 180) expect(notes, name).toMatch(/turned half round, so that the opening on its right side lines up with the board's USB, as its cutout/);
        else expect(notes, name).not.toMatch(/turned half round|nothing settles which way round/);
      }
    }
  }, 120_000);

  it('P3-8 (a guard) a vent of about a port\'s width that runs up the wall past it and stops short of the lid never settles the way round', async () => {
    // A 14 mm vent in the left end at board y 14 and a 20 mm one in the right end at its middle, both from under the
    // board to 16 mm: turned half round, the left one would lie over the USB with room to spare, but its shape is a
    // vent's, so the case reads as its file has it, and says so.
    const cuts = [wallCut(demoShape, 'xMin', -14, 14, ...VENT_Z), wallCut(demoShape, 'xMax', 0, 20, ...VENT_Z)];
    const r = await importMesh(binaryStl('vent over the port turned', caseAround({ ...demoShape, cuts })), demoDevice());
    expect(r.notes.join(' ')).not.toMatch(/turned half round/);
    expect(r.notes.join(' ')).toMatch(/placed the way round its file has it, since nothing settles which way round it goes/);
    expect(openingsOf(r.device).map(([wall, center]) => [wall, center])).toEqual([['xMin', 14], ['xMax', 28]] as Array<[Wall, number]>);
  });
});
