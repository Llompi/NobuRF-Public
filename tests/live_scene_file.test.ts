import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim, type Device } from '../src/live/device/device';
import { applyMove, antennaGHz } from '../src/live/device/moves';
import { readingsCsv, readingsJson, sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import * as THREE from 'three';
import { meshRegistry } from '../src/live/device/meshes';
import { composeBenchOffline } from '../src/live/device/offline';
import { gestureAsk } from '../src/live/device/gestures';

const edited = (): Device => {
  let d = demoDevice();
  d = applyMove(d, { kind: 'swap_part', part: 'reg', catalogId: 'ams1117-3.3' });
  d = applyMove(d, { kind: 'swap_part', part: 'mcu', catalogId: 'esp32-c3', mode: 'rx' });
  d = applyMove(d, { kind: 'thicker_board' });
  return { ...d, press: { xMm: 50, yMm: 30, newtons: 20 }, name: 'Sensor, rev "B"' };
};

describe('scene file', () => {
  it('a saved scene loads back as the same device', () => {
    const d = edited();
    const { device, notes } = sceneFromJson(sceneToJson(d));
    expect(device).toEqual(d);
    expect(notes).toEqual([]);
  });

  it('an imported solid comes back with its shape', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 4, 0, 0, 0, 3, 0]), 3));
    meshRegistry.set('bracket', g);
    const d: Device = { ...demoDevice(), parts: [...demoDevice().parts, { id: 'bracket', kind: 'mesh', label: 'bracket', xMm: 30, yMm: 40, wMm: 4, dMm: 3, heightMm: 3, watts: 0 }] };
    const text = sceneToJson(d);
    meshRegistry.delete('bracket');
    const { notes } = sceneFromJson(text);
    expect(notes).toEqual([]);
    expect(Array.from(meshRegistry.get('bracket')!.getAttribute('position').array)).toEqual([0, 0, 0, 4, 0, 0, 0, 3, 0]);
    const f = JSON.parse(text); delete f.meshes;
    expect(sceneFromJson(JSON.stringify(f)).notes[0]).toMatch(/shows as a box/);
  });

  it('refuses files that are not scenes or are damaged, with a reason', () => {
    expect(() => sceneFromJson('not json')).toThrow(/not JSON/);
    expect(() => sceneFromJson('{"format":"other"}')).toThrow(/not a NobuRF Live scene/);
    const big = JSON.parse(sceneToJson(demoDevice()));
    big.device.board.lengthMm = 5000;
    expect(() => sceneFromJson(JSON.stringify(big))).toThrow(/larger than the bench/);
    const bad = JSON.parse(sceneToJson(demoDevice()));
    bad.device.parts[0].watts = 'hot';
    expect(() => sceneFromJson(JSON.stringify(bad))).toThrow(/bad watts/);
    const newer = JSON.parse(sceneToJson(demoDevice()));
    newer.version = 99;
    expect(() => sceneFromJson(JSON.stringify(newer))).toThrow(/newer/);
  });

  it('a crafted file that would break the live solve is refused before it reaches the screen', () => {
    const tamper = (fn: (f: { device: Device }) => void) => { const f = JSON.parse(sceneToJson(edited())); fn(f); return () => sceneFromJson(JSON.stringify(f)); };
    expect(tamper((f) => { f.device.traces![0].bends = [5 as unknown as [number, number]]; })).toThrow(/bad traces/);
    expect(tamper((f) => { f.device.traces![0].to = 'nowhere'; })).toThrow(/bad traces/);
    expect(tamper((f) => { f.device.antenna.epsR = -1; })).toThrow(/bad antenna/);
    expect(tamper((f) => { f.device.parts[2].watts = 1e300; })).toThrow(/bad watts/);
    expect(tamper((f) => { f.device.board.copperLayers = 0; })).toThrow(/layers/);
    expect(tamper((f) => { f.device.parts[2].catalogId = 'esp32-c3'; })).toThrow(/does not match its library part/);
    expect(tamper((f) => { (f.device as unknown as { name: number }).name = 7; })).toThrow(/bad name/);
    expect(tamper((f) => { f.device.parts[0].xMm = 900; })).toThrow(/off the board/);
    expect(tamper((f) => { (f as unknown as { art: unknown }).art = { traces: [], vias: [], pads: [] }; })).toThrow(/bad board copper/);
    // A screw the import guessed is marked true; any other mark is no scene this Live wrote.
    const screwMarked = (guessed: unknown) => tamper((f) => { (f.device.screws[0] as { guessed?: unknown }).guessed = guessed; });
    expect(screwMarked(true)).not.toThrow();
    for (const junk of [false, 'yes', 1, null]) expect(screwMarked(junk)).toThrow(/bad screws/);
    // Where a part sat in its board file: a place on the board, or nothing.
    const placed = (at: unknown) => tamper((f) => { (f.device.parts[0] as { importedFootprint?: unknown }).importedFootprint = at; });
    expect(placed({ xMm: 10, yMm: 10, wMm: 4, dMm: 3 })).not.toThrow();
    for (const junk of [null, 'here', { xMm: 10, yMm: 10, wMm: 0, dMm: 3 }, { xMm: 900, yMm: 10, wMm: 4, dMm: 3 }, { xMm: 10, yMm: 10, wMm: 4 }]) expect(placed(junk)).toThrow(/bad place in its board file/);
    // An unreleased 0.3.1 build wrote an antenna marked by hand inside a module; Live no longer reads one.
    const marked = { ref: 'mcu', label: "mcu's antenna (estimate)", footprint: '', x0Mm: 40, y0Mm: 20, x1Mm: 50, y1Mm: 30, pads: [], unsolvableBecause: null,
      marked: { part: 'mcu', module: { x0Mm: 40, y0Mm: 20, x1Mm: 50, y1Mm: 30 }, antennaEnd: 'yMax', feedAt: 'high' } };
    expect(tamper((f) => { (f.device as unknown as { ownAntenna: unknown }).ownAntenna = marked; })).toThrow(/marks an antenna by hand/);
  });

  it('a library part this version does not know keeps its saved power and says so', () => {
    const f = JSON.parse(sceneToJson(edited()));
    f.device.parts.find((p: { id: string }) => p.id === 'reg').catalogId = 'future-part';
    const { device, notes } = sceneFromJson(JSON.stringify(f));
    expect(device.parts.find((p) => p.id === 'reg')!.catalogId).toBeUndefined();
    expect(notes[0]).toMatch(/not in this version's library/);
  });

  it('readings export lists each part with how its heat was worked out and the datasheets behind it', () => {
    const d = edited();
    const s = new DeviceSim(d);
    for (let i = 0; i < 20; i++) s.tick(20, 40);
    const r = s.readings();
    const csv = readingsCsv(d, r, antennaGHz(d));
    // A byte-order mark first, so Excel reads °C and µε.
    expect(csv.startsWith('\uFEFFwhat,name,')).toBe(true);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('what,name,value,unit,how,caveats,sources');
    const reg = lines.find((l) => l.startsWith('part heat,AMS1117-3.3'))!;
    expect(reg).toMatch(/quiescent/);
    expect(reg).toMatch(/https:\/\//);
    expect(csv).toMatch(/full duty/);
    expect(csv).toMatch(/antenna best match/);
    expect(csv).toMatch(/trace peak strain/);
    const json = JSON.parse(readingsJson(d, r, antennaGHz(d)));
    expect(json.assumptions.supplyV).toBe(5);
    expect(json.readings.find((x: { name: string; what: string }) => x.what === 'part heat' && x.name === 'ESP32-C3').value).toBeCloseTo(3.3 * 0.084, 3);
  });
});

describe('a tap on a part without a model', () => {
  it('shows the card about that part, in the lens the tap was made in', () => {
    const d = demoDevice();
    const { ask } = gestureAsk({ kind: 'tap', id: 'reg' }, d, 'heat');
    const screen = composeBenchOffline(ask, d.parts);
    expect(screen).toMatch(/PartInfo\("reg"\)/);
    expect(screen).toMatch(/Bench\("How hot the regulator runs", "heat"/);
    expect(composeBenchOffline(gestureAsk({ kind: 'tap', id: 'antenna' }, d, 'heat').ask, d.parts)).not.toMatch(/PartInfo/);
    expect(composeBenchOffline(gestureAsk({ kind: 'tap', id: 'feed' }, d, 'all').ask, d.parts)).not.toMatch(/PartInfo/);
  });
});
