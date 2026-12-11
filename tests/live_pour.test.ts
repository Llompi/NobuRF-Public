import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoDevice } from '../src/live/device/device';
import { importKicad } from '../src/live/device/kicad';
import { antennaGHz, pourLayout, pourReport, pourShift } from '../src/live/device/moves';
import { patchModel } from '../src/live/patch_estimate';
import { pourCost, pourEffect, sectionCapacitance, type PourLayout } from '../src/live/physics/pour';
import { hammerstadJensenStatic } from '../src/shared/microstrip';

const C0 = 299_792_458;
const demo = demoDevice().antenna;
const le = patchModel(demo).leMm;
const ring = (gapMm: number, widthMm = 10): PourLayout => { const s = { gapMm, widthMm }; return { left: s, right: s, bottom: s, top: s }; };
const ends = (gapMm: number, widthMm = 10): PourLayout => { const s = { gapMm, widthMm }; return { left: s, right: s, bottom: null, top: null }; };

describe('the 2D field solve under the pour estimate', () => {
  // The same solver, with no pour, must give a microstrip line's textbook numbers (Hammerstad and Jensen 1980,
  // the formulas the cavity estimate itself uses). Wide strips (the patch's case) agree closest.
  it.each([
    [38, 1.6, 4.4, 0.015],
    [10, 1, 9.8, 0.025],
    [3, 1.6, 4.4, 0.05],
  ])('a %s mm strip on %s mm, eps %s matches Hammerstad-Jensen', (w, h, er, tol) => {
    const c = sectionCapacitance({ stripMm: [0, w], pours: [], hMm: h, epsR: er });
    const ca = sectionCapacitance({ stripMm: [0, w], pours: [], hMm: h, epsR: 1 });
    const hj = hammerstadJensenStatic(w / h, er);
    expect(Math.abs(1 / (C0 * Math.sqrt(c * ca)) / hj.z0Ohm - 1)).toBeLessThan(tol);
    expect(Math.abs(c / ca / hj.epsEff - 1)).toBeLessThan(0.01);
  });
  it('a finer grid moves the answer by little: the default grid is converged enough for an estimate', () => {
    const coarse = pourEffect(demo, le, ring(0.5)).factor;
    const fine = pourEffect(demo, le, ring(0.5), { perH: 16, growth: 1.2, far: 3 }).factor;
    expect(Math.abs(coarse - fine)).toBeLessThan(0.002);
  });
});

describe('pour effect', () => {
  it('copper facing the radiating edges reads as extra length: lower, the closer it gets, fading with distance', () => {
    const f = [0.3, 0.5, 1, 2, 4].map((g) => pourEffect(demo, le, ends(g)).factor);
    for (let i = 1; i < f.length; i++) expect(f[i]).toBeGreaterThan(f[i - 1]);
    expect(f[0]).toBeLessThan(0.98);
    expect(Math.abs(pourEffect(demo, le, ends(10 * demo.hMm)).factor - 1)).toBeLessThan(0.0015);
  });
  it('a pour reports its parts', () => {
    const e = pourEffect(demo, le, ring(1));
    expect(e.dLendsMm).toBeGreaterThan(0);
    expect(e.epsEffRatio).toBeLessThan(1);
    expect(e.factor).toBeCloseTo(Math.sqrt(1 / e.epsEffRatio) * (le / (le + e.dLendsMm)), 12);
  });
});

describe('what a pour costs', () => {
  it('the closer the copper, the higher the Q: narrower band, lower efficiency', () => {
    const m = patchModel(demo);
    const cost = (g: number) => pourCost(m, pourEffect(demo, m.leMm, ring(g)));
    const near = cost(0.3), far = cost(2);
    expect(near.qRad[1]).toBeGreaterThan(near.qRad[0]);
    expect(near.bandwidthMHz[1]).toBeLessThan(far.bandwidthMHz[1]);
    expect(near.efficiency[1]).toBeLessThan(far.efficiency[1]);
    // The "without" side is the cavity estimate's own Q.
    expect(near.qTotal[0]).toBeCloseTo(m.qTotal, 9);
    expect(near.efficiency[0]).toBeCloseTo(m.qTotal / m.qRad, 9);
  });
  it('the app shows the cost only on boards as thin as the solver comparison backs, and otherwise says why', async () => {
    const { pourCostLimit } = await import('../src/live/claims');
    const r = pourReport({ ...demoDevice(), antennaPour: { gapMm: 0.5 } })!;
    expect(r.shiftMHz).toBeLessThan(0);
    const m = patchModel(demo);
    const hOverLd = (demo.hMm * m.f10GHz * Math.sqrt(demo.epsR)) / 299.792458;
    expect('qRad' in r).toBe(hOverLd <= pourCostLimit());
    if (!('qRad' in r)) expect(r.why).toMatch(/not estimated/);
    expect(pourReport(demoDevice())).toBeNull();
  });
});

describe('pour on the device', () => {
  it('no pour, or no antenna, changes nothing', () => {
    const d = demoDevice();
    expect(pourLayout(d)).toBeNull();
    expect(pourShift(d)).toBe(1);
    expect(pourShift({ ...d, hasAntenna: false, antennaPour: { gapMm: 0.2 } })).toBe(1);
  });
  it('the pour stops at the board edge: the demo patch sits 4 mm from the left edge', () => {
    const l = pourLayout({ ...demoDevice(), antennaPour: { gapMm: 1 } })!;
    expect(l.left).toEqual({ gapMm: 1, widthMm: 3 });
    expect(l.right).toEqual({ gapMm: 1, widthMm: 7 });
    expect(pourLayout({ ...demoDevice(), antennaPour: { gapMm: 5 } })!.left).toBeNull();
  });
  it('per-side gaps from a real board override the single gap', () => {
    const sides = { left: null, right: { gapMm: 2, reachMm: 12 }, bottom: null, top: null };
    const d = { ...demoDevice(), antennaPour: { gapMm: 2, sides } };
    expect(pourLayout(d)).toEqual({ left: null, right: { gapMm: 2, widthMm: 12 }, bottom: null, top: null });
    expect(antennaGHz(d)).not.toBe(antennaGHz(demoDevice()));
  });
});

describe('pours read from a KiCad board', () => {
  const base = readFileSync(new URL('./fixtures/live/sensor.kicad_pcb', import.meta.url), 'utf8');
  const antenna = '(footprint "RF_Antenna:Patch" (layer "F.Cu") (at 115 70) (property "Reference" "AE1" (at 0 0 0) (layer "F.SilkS")))';
  // Board edge x 100..160, y 50..90 (KiCad, y down). The bench patch lands at x 0.5..29.5, y 1..39 (bench mm).
  const zone = (layer: string) => `(zone (net 1) (net_name "GND") (layer "${layer}") (filled_polygon (layer "${layer}") (pts (xy 131.5 50) (xy 160 50) (xy 160 90) (xy 131.5 90))))`;
  const withParts = (...extra: string[]) => base.replace(/\)\s*$/, `${extra.join(' ')})`);
  it('finds the front pour 2 mm right of the patch and nothing on the other sides', () => {
    const { device: d, notes } = importKicad(withParts(antenna, zone('F.Cu')), demoDevice());
    expect(d.antenna.xMm + d.antenna.lMm).toBeCloseTo(29.5, 6);
    const s = d.antennaPour!.sides!;
    expect(s.right!.gapMm).toBeCloseTo(2, 1);
    expect(s.left).toBeNull();
    expect(s.bottom).toBeNull();
    expect(s.top).toBeNull();
    expect(notes.join(' ')).toMatch(/pours/);
    expect(pourShift(d)).toBeLessThan(1);
  });
  it('a pour on the back copper is not on the patch\'s layer', () => {
    expect(importKicad(withParts(antenna, zone('B.Cu')), demoDevice()).device.antennaPour).toBeNull();
  });
  it('no antenna footprint: no pour reading', () => {
    expect(importKicad(withParts(zone('F.Cu')), demoDevice()).device.antennaPour).toBeNull();
  });
});

describe('the pour estimate against the full solver', () => {
  // validation/live/pour-vs-solver.json is written by scripts/live/pour_vs_solver.ts from the reference runs in
  // docs/validation/data/live_pour.json. Its estimate columns must be what the code says now, so a change to the
  // model cannot keep an old comparison (or the claim worded from it).
  it('the comparison on file is the current model\'s', async () => {
    const { estimateFor } = await import('../scripts/live/pour_vs_solver');
    const { CASES } = await import('../scripts/validate/live_pour');
    const table = JSON.parse(readFileSync(new URL('../validation/live/pour-vs-solver.json', import.meta.url), 'utf8')) as { rows: Array<{ id: string; estimateShiftPct: number; estimateQRatio: number }> };
    expect(table.rows.length).toBeGreaterThan(0);
    for (const r of table.rows) {
      const e = estimateFor(CASES.find((c) => c.id === r.id)!);
      expect(r.estimateShiftPct).toBeCloseTo(100 * (e.factor - 1), 2);
      expect(r.estimateQRatio).toBeCloseTo(e.qRatio, 3);
    }
  });
  it('a board thicker than the comparison backs gets the shift but no cost, and says why', () => {
    const d = demoDevice();
    const thick = { ...d, antenna: { ...d.antenna, hMm: 3.2 }, antennaPour: { gapMm: 0.5 } };
    const r = pourReport(thick)!;
    expect(r.shiftMHz).toBeLessThan(0);
    expect('qRad' in r).toBe(false);
    expect('why' in r && r.why).toMatch(/not estimated/);
  });
  it('the app words its claim from that comparison', async () => {
    const { pourClaim } = await import('../src/live/claims');
    expect(pourClaim()).toMatch(/full NobuRF solver on \d+ stitched pours/);
  });
});

describe('pour edge cases', () => {
  it('a thickness that does not land on the line grid (an imported 1/3 mm step) still gives a finite shift', () => {
    const d = demoDevice();
    for (const h of [1.5999999, 1.6 + 1 / 3]) {
      const odd = { ...d, board: { ...d.board, thicknessMm: h }, antenna: { ...d.antenna, hMm: h }, antennaPour: { gapMm: 1 } };
      expect(Number.isFinite(pourShift(odd))).toBe(true);
    }
  });
  it('copper closer than 0.1 mm is held at 0.1 mm: touching copper is not a gap', () => {
    const d = { ...demoDevice(), antennaPour: { gapMm: 0 } };
    const l = pourLayout(d)!;
    for (const s of [l.left, l.right, l.bottom, l.top]) if (s) expect(s.gapMm).toBeGreaterThanOrEqual(0.1);
  });
});
