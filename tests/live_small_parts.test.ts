import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim, type Device, type Part } from '../src/live/device/device';
import { boardArt, buildDevice, emptyDesign, type BoardDesign, type DesignPart } from '../src/live/device/formats/board_design';
import { eagleDesign } from '../src/live/device/formats/eagle';
import { kicadDesign } from '../src/live/device/kicad';
import { printedName, readingOf } from '../src/live/device/part_models';
import { partShapes, type PartShape } from '../src/live/device/part_solids';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { ledColor, resistorCode, smallLookOf, smallPartRect, type SmallPart } from '../src/live/device/small_parts';

const real = new URL('./fixtures/live/boards/real/', import.meta.url);
const text = (file: string) => { const raw = new Uint8Array(readFileSync(new URL(file, real))); return new TextDecoder().decode(file.endsWith('.gz') ? gunzipSync(raw) : raw); };
const opened = (file: string): Device => buildDevice((file.includes('.brd') ? eagleDesign : kicadDesign)(text(file)), demoDevice()).device;
const smallOn = (d: Device): SmallPart[] => boardArt(d.art)?.face?.smallParts ?? [];

/** A board 30 by 20 mm with a chip, and one small part on two pads 1.5 mm apart at (10, 10). */
function boardWith(part: Partial<DesignPart>, { padTurn = 0, drilled = false } = {}): BoardDesign {
  const design = emptyDesign('KiCad'), face = design.art.face;
  design.outline = { x0: 0, y0: 0, x1: 30, y1: 20 };
  const dx = 0.75 * Math.cos(padTurn), dy = 0.75 * Math.sin(padTurn);
  design.art.pads.push(10 - dx, 10 - dy, 0.9, 0.95, padTurn, 1, 10 + dx, 10 + dy, 0.9, 0.95, padTurn, 1);
  if (drilled) for (const s of [-1, 1]) face.holes.push(10 + s * dx, 10 + s * dy, 10 + s * dx, 10 + s * dy, 0.8);
  design.parts.push({ ref: 'U1', value: 'CHIP', pkg: 'QFN', box: { x0: 18, y0: 5, x1: 25, y1: 12 }, bottom: false } as DesignPart);
  design.parts.push({ ref: 'R1', value: '10k', pkg: 'R_0603_1608Metric', box: { x0: 8.4, y0: 8.4, x1: 11.6, y1: 11.6 }, bottom: false, ...part } as DesignPart);
  return design;
}
const builtWith = (...a: Parameters<typeof boardWith>) => buildDevice(boardWith(...a), demoDevice());

describe('the small parts read from a board file', () => {
  it('puts a named size on its pads, turned as they are, with its code on top', () => {
    const [r] = smallOn(builtWith({}, { padTurn: Math.PI / 6 }).device);
    expect(r).toMatchObject({ ref: 'R1', look: 'resistor', marking: '103', lengthMm: 1.6, widthMm: 0.8 });
    expect([r.xMm, r.yMm, r.angleRad]).toEqual([expect.closeTo(10, 5), expect.closeTo(10, 5), expect.closeTo(Math.PI / 6, 5)]);
  });
  it('leaves bare the pads of a part not fitted, underneath, drilled through, or of no look it knows, and says so', () => {
    const cases: Array<Parameters<typeof boardWith>> = [[{ notFitted: true }], [{ value: 'DNP' }], [{ value: 'NA/R0402' }], [{ value: 'NA(2.2k/R0402)' }], [{ bottom: true }], [{}, { drilled: true }], [{ ref: 'JP1' }], [{ ref: 'TP1' }]];
    for (const c of cases) {
      const { device, report } = builtWith(...c);
      expect(smallOn(device), JSON.stringify(c)).toEqual([]);
      expect(report.read.join(' ')).toMatch(/left off/);
    }
  });
  it('knows a part by its reference, never a chip or a jumper', () => {
    expect(['R1', 'C2', 'FB3', 'L4', 'LED5', 'Y6', 'SW7', 'F8'].map((ref) => smallLookOf(ref, ''))).toEqual(['resistor', 'capacitor', 'inductor', 'inductor', 'led', 'crystal', 'button', 'fuse']);
    expect(['U1', 'JP1', 'TP1', 'FID1', 'H1', 'R'].map((ref) => smallLookOf(ref, ''))).toEqual([null, null, null, null, null, null]);
    expect(smallLookOf('C1', 'CP_Elec_6.3x5.4')).toBe('can');
    expect([smallLookOf('X1', 'JSTPH2'), smallLookOf('X2', '2X05_1.27MM', '2x5 SWD'), smallLookOf('X1', 'Crystal_SMD_3225'), smallLookOf('X3', '', '12 MHz')]).toEqual([null, null, 'crystal', 'crystal']);
  });
  it('writes a resistor the way makers do', () => {
    expect([10e3, 330, 27, 1e6, 4.7, 0.22, 0, NaN, -1].map(resistorCode)).toEqual(['103', '331', '270', '105', '4R7', 'R22', '0', '', '']);
    // Never rounded to a value the part doesn't have.
    expect([715, 4990, 49.9e3, 99.9, 0.005, 9.96, 1234, 1 / 3].map(resistorCode)).toEqual(['7150', '4991', '4992', '99R9', 'R005', '9R96', '', '']);
  });
  it('squares a part with pads at its corners to them, not to two of them across', () => {
    const turn = Math.PI / 6, design = boardWith({ ref: 'LED1', pkg: 'WS2812B', value: 'RGB', box: { x0: 6, y0: 6, x1: 14, y1: 14 } });
    design.art.pads.length = 0;
    for (const [u, v] of [[-2.4, -1.6], [2.4, -1.6], [2.4, 1.6], [-2.4, 1.6]]) design.art.pads.push(10 + u * Math.cos(turn) - v * Math.sin(turn), 10 + u * Math.sin(turn) + v * Math.cos(turn), 1.5, 1, turn, 0);
    const [led] = smallOn(buildDevice(design, demoDevice()).device);
    expect(led.angleRad).toBeCloseTo(turn, 5);
    expect([led.lengthMm, led.widthMm]).toEqual([expect.closeTo(0.9 * 6.3, 5), expect.closeTo(0.9 * 4.2, 5)]);
  });
  it('leaves off a part parked beside the board', () => {
    const design = boardWith({ box: { x0: -11.6, y0: 8.4, x1: -8.4, y1: 11.6 } });
    design.art.pads[0] -= 20; design.art.pads[6] -= 20;
    expect(smallOn(buildDevice(design, demoDevice()).device)).toEqual([]);
  });
  it('takes a small hole in a pad for a via, not a lead', () => {
    const design = boardWith({});
    design.art.face.holes.push(10 - 0.75, 10, 10 - 0.75, 10, 0.3);
    expect(smallOn(buildDevice(design, demoDevice()).device)).toHaveLength(1);
  });
  it('tints an LED by the color the file names', () => {
    expect(ledColor('D4 BLUE')).not.toBe(ledColor('RED'));
    expect(ledColor('Infrared 3 mm')).not.toBe(undefined);
  });
  it('keeps every small part of every real board on the board, at a real size', () => {
    let seen = 0;
    for (const file of readdirSync(real).filter((f) => /\.(brd|kicad_pcb)\.gz$/.test(f))) {
      const d = opened(file);
      for (const s of smallOn(d)) {
        const r = smallPartRect(s), at = `${file} ${s.ref}`;
        seen++;
        expect(Math.min(r.x0, r.y0, d.board.lengthMm - r.x1, d.board.widthMm - r.y1), at).toBeGreaterThan(-1);
        expect(s.lengthMm, at).toBeGreaterThan(0.3); expect(s.lengthMm, at).toBeLessThan(13);
        expect(s.heightMm, at).toBeLessThan(11);
      }
    }
    expect(seen).toBeGreaterThan(500);
  }, 60000);
});

describe('the small parts and the solves', () => {
  it('are not parts of the device, and change no reading', () => {
    const d = opened('sparkfun-esp32-thing.kicad_pcb.gz'), art = boardArt(d.art)!, readings = () => { const sim = new DeviceSim(d); for (let i = 0; i < 20; i++) sim.tick(); return sim.readings(); };
    const small = art.face!.smallParts!;
    expect(small.length).toBeGreaterThan(40);
    expect(d.parts.filter((p) => small.some((s) => s.ref === p.id))).toEqual([]);
    const drawn = readings();
    delete art.face!.smallParts;
    expect(readings()).toEqual(drawn);
  });
});

describe('every real board, saved', () => {
  it('opens again', () => {
    for (const file of readdirSync(real).filter((f) => /\.(brd|kicad_pcb)\.gz$/.test(f))) { const d = opened(file); expect(smallOn(sceneFromJson(sceneToJson(d)).device).length, file).toBe(smallOn(d).length); }
  }, 60000);
});

describe('a saved scene', () => {
  const scene = () => JSON.parse(sceneToJson(opened('sparkfun-esp32-thing.kicad_pcb.gz'))) as { art: { face: { smallParts: SmallPart[]; pinOnes: number[] } } };
  it('brings back the small parts and the pin 1 places', () => {
    const d = opened('sparkfun-esp32-thing.kicad_pcb.gz'), before = boardArt(d.art)!.face!, after = boardArt(sceneFromJson(sceneToJson(d)).device.art)!.face!;
    expect(after.smallParts!.map((s) => [s.ref, s.look, s.marking])).toEqual(before.smallParts!.map((s) => [s.ref, s.look, s.marking]));
    expect(after.pinOnes!.length).toBe(before.pinOnes!.length);
  });
  it('is refused with a small part no board could carry', () => {
    const spoil: Array<(s: SmallPart) => void> = [(s) => { (s as { look: string }).look = 'castle'; }, (s) => { s.lengthMm = -1; }, (s) => { s.marking = 'x'.repeat(1000); }, (s) => { (s as { xMm: unknown }).xMm = 'left'; }];
    for (const harm of spoil) { const j = scene(); harm(j.art.face.smallParts[0]); expect(() => sceneFromJson(JSON.stringify(j))).toThrow(); }
    const odd = scene(); odd.art.face.pinOnes.push(1); expect(() => sceneFromJson(JSON.stringify(odd))).toThrow();
  });
});

describe('what a part carries on top', () => {
  const part = (id: string, label: string, more: Partial<Part> = {}) => ({ id, label, ...more }) as Part;
  it('is its value from the file, and nothing for a made-up part', () => {
    expect(printedName(part('U2', 'U2 ESP3212'))).toBe('ESP3212');
    expect(printedName(part('U2', 'U2 ~'))).toBe('');
    expect(printedName(part('mcu', 'Processor'))).toBe('');
  });
  const rows = (leads: Array<[number, number]>): PartShape => ({ look: 'leaded', body: { x0: 0, y0: 0, x1: 4, y1: 5 }, heightMm: 1.5, leads: leads.map(([x, y]) => ({ x0: x, x1: x + 1, y0: y, y1: y + 0.4, heightMm: 0.8 })) });
  it('reads with pin 1 at its lower left, and shows no dot when the file does not say where pin 1 is', () => {
    const shape = rows([[-1, 1], [-1, 3], [4, 1], [4, 3]]);
    expect(readingOf(shape, null).dot).toBeNull();
    // Rows on the left and right, pin 1 at the upper left: turned upright so that row runs along the bottom, words run down.
    const { turn, dot } = readingOf(shape, { x: -0.5, y: 4 });
    expect(dot).toEqual({ x: -1, y: 1 });
    expect(Math.cos(turn)).toBeCloseTo(0, 6); expect(Math.sin(turn)).toBeCloseTo(-1, 6);
  });
  it('finds pin 1 of the chips on a real board', () => {
    const d = opened('sparkfun-esp32-thing.kicad_pcb.gz'), pins = boardArt(d.art)!.face!.pinOnes!, shapes = partShapes(d, boardArt(d.art));
    for (const p of d.parts.filter((x) => /^U\d/.test(x.id))) {
      const inside = Array.from({ length: pins.length / 2 }, (_, i) => [pins[2 * i], pins[2 * i + 1]]).filter(([x, y]) => x >= p.xMm && x <= p.xMm + p.wMm && y >= p.yMm && y <= p.yMm + p.dMm);
      expect(inside.length, p.id).toBeGreaterThan(0);
      expect(shapes.get(p.id)!.leads.every((l) => l.heightMm < shapes.get(p.id)!.heightMm), p.id).toBe(true);
    }
  });
});
