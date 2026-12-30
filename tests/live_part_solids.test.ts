import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest'
import * as THREE from 'three';
import { clipMeetsCase } from '../src/live/device/case_clearance';;
import { swapPart } from '../src/live/device/catalog';
import { demoDevice, standoffHeightMm, type Device } from '../src/live/device/device';
import { upFrontDevice, withUpFrontMarks } from '../src/live/device/demo_board';
import { boardArt, type BoardArt } from '../src/live/device/formats/board_design';
import { CLEAR_MM, clipsMm, boardSolids, overlapMm, partShapes, type PartShape, type Solid } from '../src/live/device/part_solids';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';

/** Every pair of solids from different owners that run into each other by more than a hundredth of a millimeter. */
function clashes(solids: Solid[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
    const a = solids[i], b = solids[j];
    if (a.owner === b.owner) continue;
    const mm = overlapMm(a, b);
    if (mm > 0.01) out.push(`${a.owner} ${a.what} runs ${mm.toFixed(2)} mm into ${b.owner} ${b.what}`);
  }
  return out;
}
const clipsOf = (d: Device, postHeightMm = standoffHeightMm(d)) => clipsMm(d, partShapes(d, boardArt(d.art)), boardArt(d.art), postHeightMm);
const solidsOf = (d: Device) => boardSolids(d, boardArt(d.art), standoffHeightMm(d));

describe('what the bench draws on the demo board stands clear of everything else', () => {
  it('no part, lead, screw head, standoff or clip runs into another', () => {
    expect(clashes(solidsOf(upFrontDevice()))).toEqual([]);
  });

  it('nothing pokes through the board, and only a connector\'s mouth and the clips reach past its edge', () => {
    const d = upFrontDevice(), t = d.board.thicknessMm / 2, L = d.board.lengthMm, W = d.board.widthMm;
    for (const s of solidsOf(d)) {
      if (s.what === 'clip') { expect(overlapMm(s, { owner: 'board', what: 'body', x0: 0, x1: L, y0: 0, y1: W, z0: -t, z1: t }), `${s.owner} clip in the board`).toBeLessThanOrEqual(1e-9); continue; }
      expect(s.z0 >= t - 1e-9 || s.z1 <= -t + 1e-9, `${s.owner} ${s.what} goes through the board`).toBe(true);
      const past = Math.max(-s.x0, s.x1 - L, -s.y0, s.y1 - W);
      const kind = d.parts.find((p) => p.id === s.owner)?.kind;
      expect(past, `${s.owner} ${s.what} past the edge`).toBeLessThanOrEqual(kind === 'connector' ? 0.25 : 1e-9);
    }
  });

  it('the ESP32 Thing has no mounting holes, so its corner screws are guessed: posts under it, no heads through it, and a clip from each over the nearest edge', () => {
    const d = upFrontDevice();
    expect(d.screws).toHaveLength(4);
    expect(d.screws.every((s) => s.guessed)).toBe(true);
    const solids = solidsOf(d);
    expect(solids.filter((s) => s.what === 'head')).toEqual([]);
    expect(solids.filter((s) => s.what === 'standoff')).toHaveLength(4);
    const clips = clipsOf(d);
    expect(clips.every((c) => c !== null)).toBe(true);
    // Each hook reaches in over the board, and its wall stands outside it.
    for (const c of clips) { expect(c!.inMm).toBeCloseTo(3, 6); expect(c!.wallMm).toBeGreaterThan(0.5); }
  });

  it('a clip is only for a guessed screw, and gives way to a part, a socket\'s plug, a near case wall and a board with no room under it', () => {
    const d = upFrontDevice(), L = d.board.lengthMm;
    expect(clipsOf({ ...d, screws: d.screws.map((s) => ({ ...s, guessed: undefined })) })).toEqual([null, null, null, null]);
    expect(clipsOf(d, 0.2)).toEqual([null, null, null, null]);
    const wall = (roomMm: number) => clipsMm(d, partShapes(d, boardArt(d.art)), boardArt(d.art), 4, (c) => c.wallMm > roomMm);
    expect(wall(0.5)).toEqual([null, null, null, null]);
    expect(wall(1)[0]!.wallMm).toBe(0.9);
    // The USB socket stands by the front edge at the first corner, so its clip takes the side edge.
    expect(clipsOf(d)[0]!.edge).toBe('xMin');
    // A part on the board's side edge there leaves that corner no edge.
    const blocker = { ...d.parts.find((p) => p.id === 'U4')!, id: 'blocker', xMm: 0, yMm: 1.5, wMm: 2, dMm: 3 };
    expect(clipsOf({ ...d, parts: [...d.parts, blocker] })[0]).toBeNull();
    // A screw far in from every edge is out of a clip's reach.
    expect(clipsOf({ ...d, screws: [{ xMm: L / 2, yMm: 30, guessed: true }] })).toEqual([null]);
  });

  it('a clip keeps clear of an added screw, and of another clip on a tiny board', () => {
    const d = upFrontDevice();
    const added: Device = { ...d, screws: [...d.screws, { xMm: 20, yMm: 57.4 }] };
    expect(solidsOf(added).some((s) => s.what === 'head')).toBe(true);
    expect(clashes(solidsOf(added)).filter((c) => JSON.stringify(c).includes('clip'))).toEqual([]);
    const tiny: Device = { ...d, art: undefined, parts: [], board: { ...d.board, lengthMm: 9, widthMm: 20 }, screws: [3, 17].flatMap((yMm) => [3, 6].map((xMm) => ({ xMm, yMm, guessed: true as const }))) };
    const clips = solidsOf(tiny).filter((s) => s.what === 'clip');
    expect(clips.length).toBeGreaterThan(0);
    expect(clashes(clips)).toEqual([]);
  });

  it('a clip keeps clear of an own case\'s walls, one it touches or one with a ledge under it included, and goes thinner before it goes', () => {
    const d = upFrontDevice(), { lengthMm: L, widthMm: W } = d.board;
    /** A case roomMm round the board with 2 mm walls, a floor 6 mm under it and, if asked, a ledge under its edges. */
    const clipsIn = (roomMm: number, ledge = false) => {
      const boxes = [new THREE.BoxGeometry(L + 2 * roomMm, 20, W + 2 * roomMm), new THREE.BoxGeometry(L + 2 * roomMm + 4, 24, W + 2 * roomMm + 4)];
      if (ledge) boxes.push(new THREE.BoxGeometry(L - 4, 1, W - 4).translate(0, -9 + 5, 0));
      const at = boxes.flatMap((b) => [...b.toNonIndexed().getAttribute('position').array]);
      const shape = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
      return clipsMm(d, partShapes(d, boardArt(d.art)), boardArt(d.art), 4, clipMeetsCase(shape, d, 9.8, CLEAR_MM));
    };
    expect(clipsIn(3).map((c) => c!.wallMm)).toEqual([1.2, 1.2, 1.2, 1.2]);
    expect(clipsIn(1.2).map((c) => c!.wallMm)).toEqual([0.9, 0.9, 0.9, 0.9]);
    for (const roomMm of [0.5, 0, -0.05, -0.5]) expect(clipsIn(roomMm)).toEqual([null, null, null, null]);
    expect(clipsIn(3, true)).toEqual([null, null, null, null]);
  });

  it('draws its micro USB at the receptacle\'s size, mouth at the board\'s front edge, and the JST as SparkFun outlines it', () => {
    const d = upFrontDevice(), shapes = partShapes(d, boardArt(d.art));
    const usb = shapes.get('JP15')!.body, jst = shapes.get('JP2')!.body;
    expect(usb.x1 - usb.x0).toBeCloseTo(7.5, 6);
    expect(usb.y1 - usb.y0).toBeCloseTo(5.0, 6);
    expect(usb.y0).toBeCloseTo(-0.2, 6);
    expect((usb.x0 + usb.x1) / 2).toBeCloseTo(7.62, 1);
    expect(shapes.get('JP15')!.heightMm).toBe(2.5);
    expect(jst.x1 - jst.x0).toBeCloseTo(5.9, 6);
    expect(jst.y1 - jst.y0).toBeCloseTo(7.6, 6);
  });

  it('draws leads on their pads: SOT-23s and the SSOP across x, the SOIC and SC-70 across y, LEDs with end caps, the QFN leadless', () => {
    const d = upFrontDevice(), shapes = partShapes(d, boardArt(d.art));
    const look = (id: string) => shapes.get(id)!.look, across = (id: string) => { const s = shapes.get(id)!, l = s.leads[0]; return l.x1 - l.x0 > l.y1 - l.y0 ? 'x' : 'y'; };
    expect(['U3', 'U1', 'U4', 'Q1', 'U5', 'Q2'].map(look)).toEqual(Array(6).fill('leaded'));
    expect(['U3', 'U1', 'U4', 'U5', 'Q2'].map(across)).toEqual(['x', 'x', 'x', 'y', 'y']);
    expect(['D1', 'D3', 'D4', 'D2'].map(look)).toEqual(Array(4).fill('two_ended'));
    expect(look('U2')).toBe('leadless');
    expect(shapes.get('U4')!.leads).toHaveLength(20);
    // A SOT-23's body is 1.6 mm across between its rows (AP2112K datasheet: 1.50 to 1.70).
    const u3 = shapes.get('U3')!.body;
    expect(u3.x1 - u3.x0).toBeGreaterThan(1.5);
    expect(u3.x1 - u3.x0).toBeLessThan(1.7);
  });
});

/** A shape's body and leads together, as one rectangle. */
const extent = (s: PartShape) => [s.body, ...s.leads].reduce((m, r) => ({ x0: Math.min(m.x0, r.x0), y0: Math.min(m.y0, r.y0), x1: Math.max(m.x1, r.x1), y1: Math.max(m.y1, r.y1) }));
const moved = (d: Device, id: string, dx: number, dy: number): Device => ({ ...d, parts: d.parts.map((p) => (p.id === id ? { ...p, xMm: p.xMm + dx, yMm: p.yMm + dy } : p)) });

describe('a part keeps its look when it is moved or swapped, since the copper under it stays where it is', () => {
  it('every demo part dragged 0.6 mm keeps its look and its leads, moved along with it', () => {
    const d = upFrontDevice(), art = boardArt(d.art), before = partShapes(d, art);
    for (const p of d.parts) {
      const after = partShapes(moved(d, p.id, 0.6, 0.6), art).get(p.id)!, was = before.get(p.id)!;
      expect(after.look, p.id).toBe(was.look);
      expect(after.leads, p.id).toHaveLength(was.leads.length);
      if (p.kind === 'connector') continue;
      // Every lead and the body move exactly as far as the part.
      [[after.body, was.body], ...after.leads.map((l, i) => [l, was.leads[i]])].forEach(([a, b]) => {
        expect(a.x0 - b.x0, p.id).toBeCloseTo(0.6, 9);
        expect(a.y0 - b.y0, p.id).toBeCloseTo(0.6, 9);
        expect(a.x1 - a.x0, p.id).toBeCloseTo(b.x1 - b.x0, 9);
      });
    }
    expect(partShapes(moved(d, 'U4', 0.6, 0), art).get('U4')!.leads).toHaveLength(20);
  });

  it('a part swapped for a library part, or resized, is drawn in its own footprint', () => {
    let d = upFrontDevice();
    d = swapPart(d, 'Q1', 'nrf52840')!;
    d = swapPart(d, 'U2', 'esp32-c3')!;
    const shapes = partShapes(d, boardArt(d.art));
    for (const id of ['Q1', 'U2']) {
      const p = d.parts.find((q) => q.id === id)!;
      expect(p.importedFootprint, id).toBeUndefined();
      const e = extent(shapes.get(id)!);
      expect([e.x0, e.y0, e.x1, e.y1], id).toEqual([p.xMm, p.yMm, p.xMm + p.wMm, p.yMm + p.dMm].map((v) => expect.closeTo(v, 9)));
    }
    const resized = { ...upFrontDevice(), parts: upFrontDevice().parts.map((p) => (p.id === 'U4' ? { ...p, wMm: p.wMm + 1 } : p)) };
    const u4 = resized.parts.find((p) => p.id === 'U4')!, e = extent(partShapes(resized, boardArt(resized.art)).get('U4')!);
    expect(e.x1 - e.x0).toBeCloseTo(u4.wMm, 9);
  });

  it('a swapped-in USB-C is drawn no bigger than its footprint reached out to the board\'s edge', () => {
    const d = swapPart(upFrontDevice(), 'JP15', 'usb4105')!, p = d.parts.find((q) => q.id === 'JP15')!;
    const body = partShapes(d, boardArt(d.art)).get('JP15')!.body;
    expect(body.x0).toBeGreaterThanOrEqual(p.xMm - 1e-9);
    expect(body.x1).toBeLessThanOrEqual(p.xMm + p.wMm + 1e-9);
    expect(body.y0).toBeCloseTo(-0.2, 9);
    expect(body.y1).toBeLessThanOrEqual(p.yMm + p.dMm + 1e-9);
  });

  it('knows a KiCad USB-C by its footprint name, and leaves other connectors in their footprints', () => {
    const board = { lengthMm: 40, widthMm: 30, thicknessMm: 1.6, copperLayers: 2 };
    const at = (pkg: string): Device => ({ ...upFrontDevice(), board, parts: [{ id: 'J1', kind: 'connector', label: 'J1', pkg, xMm: 15, yMm: 0.5, wMm: 9.5, dMm: 7.6, heightMm: 3.2, watts: 0 }], art: undefined });
    const usb = partShapes(at('USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal'), undefined).get('J1')!;
    expect(usb.body.x1 - usb.body.x0).toBeCloseTo(8.94, 9);
    expect(usb.body.y0).toBeCloseTo(-0.2, 9);
    expect(partShapes(at('USB_Connector_Shield'), undefined).get('J1')!.body).toEqual({ x0: 15, y0: 0.5, x1: 24.5, y1: 8.1 });
  });

  it('two pads on top of each other make a small leadless package, not a part of no length', () => {
    const board = { lengthMm: 20, widthMm: 20, thicknessMm: 1.6, copperLayers: 2 };
    const at = { xMm: 9, yMm: 9, wMm: 2, dMm: 2 };
    const d: Device = { ...upFrontDevice(), board, parts: [{ id: 'U9', kind: 'chip', label: 'U9', ...at, importedFootprint: at, heightMm: 1, watts: 0 }], art: undefined };
    const art: BoardArt = { traces: new Float32Array(), vias: new Float32Array(), pours: [], pads: new Float32Array([10, 10, 0.3, 0.3, 0, 0, 10, 10, 0.3, 0.3, 0, 0]) };
    const s = partShapes(d, art).get('U9')!;
    expect(s.look).toBe('leadless');
    expect(s.body.x1 - s.body.x0).toBeGreaterThan(0);
    expect(s.body.y1 - s.body.y0).toBeGreaterThan(0);
  });
});

describe('a board saved before the import marked its guessed screws', () => {
  /** The scene as a build before this one saved it: no screw marked guessed, no part's place in its file kept. */
  const asSavedBefore = (d: Device) => {
    const file = JSON.parse(sceneToJson(d));
    file.device.screws = file.device.screws.map(({ xMm, yMm }: { xMm: number; yMm: number }) => ({ xMm, yMm }));
    for (const p of file.device.parts) delete p.importedFootprint;
    delete file.art.face;
    return file;
  };

  it('an older copy of the ESP32 Thing, U3 dragged 1 mm, opens with its corner screws guessed and U3 on its pads', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/live/saved_boards/esp32-thing-open-air-0db850cb.json', import.meta.url), 'utf8'));
    const scene = typeof fixture.scene === 'string' ? fixture.scene : JSON.stringify(fixture.scene);
    expect(JSON.parse(scene).device.screws.some((s: { guessed?: true }) => s.guessed)).toBe(false);
    const d = withUpFrontMarks(sceneFromJson(scene).device);
    expect(d.screws.every((s) => s.guessed)).toBe(true);
    expect(boardSolids(d, boardArt(d.art), standoffHeightMm(d)).filter((s) => s.what === 'head')).toEqual([]);
    const now = upFrontDevice(), u3 = partShapes(d, boardArt(d.art)).get('U3')!, u3Now = partShapes(now, boardArt(now.art)).get('U3')!;
    expect(u3.look).toBe('leaded');
    expect(u3.leads).toHaveLength(u3Now.leads.length);
    expect(u3.body.x0 - u3Now.body.x0).toBeCloseTo(1, 6);
  });

  it('another imported board with the import\'s four corner screws reads them as guessed; with copper at a corner, or not imported, as real', () => {
    const renamed = { ...upFrontDevice(), name: 'My board' };
    expect(sceneFromJson(JSON.stringify(asSavedBefore(renamed))).device.screws.every((s) => s.guessed)).toBe(true);
    // A round pad a screw could pass, at a corner screw, is a plated mounting hole there: kept as real.
    const withPad = asSavedBefore(renamed);
    withPad.art.pads.push(3, 3, 3, 3, 0, 1);
    withPad.art.padSides.push(2);
    expect(sceneFromJson(JSON.stringify(withPad)).device.screws.some((s) => s.guessed)).toBe(false);
    // The made-up sensor has no copper from a board file: its corner screws are its own.
    expect(sceneFromJson(sceneToJson(demoDevice())).device.screws.some((s) => s.guessed)).toBe(false);
  });
});
