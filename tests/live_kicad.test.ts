import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim } from '../src/live/device/device';
import { importKicad, parseSExpr } from '../src/live/device/kicad';

const text = readFileSync(new URL('./fixtures/live/sensor.kicad_pcb', import.meta.url), 'utf8');

describe('KiCad import', () => {
  it('parses s-expressions with quoted strings', () => {
    expect(parseSExpr('(a "b c" (d 1.5))')).toEqual(['a', 'b c', ['d', '1.5']]);
    expect(() => parseSExpr('(a (b)')).toThrow();
  });
  it('reads the outline, layers, parts and holes', () => {
    const { device: d, notes } = importKicad(text, demoDevice());
    expect(d.board).toEqual({ lengthMm: 60, widthMm: 40, thicknessMm: 1.6, copperLayers: 2 });
    expect(d.parts.map((p) => p.id).sort()).toEqual(['J1', 'U1', 'U2']); // R1 skipped
    const u1 = d.parts.find((p) => p.id === 'U1')!;
    // Courtyard 18 x 25.5 rotated 90 degrees: 25.5 along x, 18 along y, centered at (40, 20) on the bench.
    expect(u1.wMm).toBeCloseTo(25.5, 6);
    expect(u1.dMm).toBeCloseTo(18, 6);
    expect(u1.xMm + u1.wMm / 2).toBeCloseTo(40, 6);
    expect(u1.yMm + u1.dMm / 2).toBeCloseTo(20, 6);
    expect(d.parts.find((p) => p.id === 'U2')!.kind).toBe('regulator');
    expect(d.parts.find((p) => p.id === 'J1')!.kind).toBe('connector');
    expect(d.screws).toEqual([{ xMm: 3, yMm: 37 }, { xMm: 57, yMm: 37 }]);
    expect(notes.join(' ')).toMatch(/guess/);
  });
  it('the imported board runs in the sim', () => {
    const s = new DeviceSim(importKicad(text, demoDevice()).device);
    for (let i = 0; i < 40; i++) s.tick(10, 30);
    expect(s.readings().partTempC.U2).toBeGreaterThan(26);
  });
  it('turns the radio off without an antenna footprint and on with one', () => {
    expect(importKicad(text, demoDevice()).device.hasAntenna).toBe(false);
    const withAnt = text.replace(/\)\s*$/, '(footprint "RF_Antenna:Patch" (layer "F.Cu") (at 115 70) (property "Reference" "AE1" (at 0 0 0) (layer "F.SilkS"))))');
    const d = importKicad(withAnt, demoDevice()).device;
    expect(d.hasAntenna).toBe(true);
    expect(d.antenna.xMm + d.antenna.lMm / 2).toBeCloseTo(15, 6);
  });
  it('rejects other files', () => {
    expect(() => importKicad('(kicad_sch (version 1))', demoDevice())).toThrow(/not a KiCad board/);
  });
});

describe('importKicad limits', () => {
  it('refuses a board too large to solve live', () => {
    const big = '(kicad_pcb (version 20240108) (gr_rect (start 0 0) (end 2000 50) (layer "Edge.Cuts")))';
    expect(() => importKicad(big, demoDevice())).toThrow(/up to/);
  });
});

describe('KiCad copper art', () => {
  it('keeps the board\'s tracks, vias and pads, in bench mm on the board', async () => {
    const { boardArt } = await import('../src/live/device/kicad');
    const text = readFileSync('tests/fixtures/live/kicad/pic_programmer.kicad_pcb', 'utf8');
    const { device } = importKicad(text, demoDevice());
    const art = boardArt(device.art)!;
    expect(art.traces.length / 6).toBe((text.match(/\(segment\b/g) ?? []).length);
    expect(art.vias.length / 4).toBe((text.match(/\(via\b/g) ?? []).length);
    expect(art.pads.length / 6).toBeGreaterThan(200);
    const { lengthMm: L, widthMm: W } = device.board;
    for (let i = 0; i < art.traces.length; i += 6) for (const [x, y] of [[art.traces[i], art.traces[i + 1]], [art.traces[i + 2], art.traces[i + 3]]]) {
      expect(x).toBeGreaterThanOrEqual(-0.5); expect(x).toBeLessThanOrEqual(L + 0.5);
      expect(y).toBeGreaterThanOrEqual(-0.5); expect(y).toBeLessThanOrEqual(W + 0.5);
    }
    // The device itself stays small: the art is looked up by id, not carried in it.
    expect(JSON.stringify(device).length).toBeLessThan(20_000);
  });
});
