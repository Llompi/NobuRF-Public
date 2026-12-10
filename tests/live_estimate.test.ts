import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { farField, fieldMap, inputImpedance, patchModel, resistancePeakGHz, type PatchGeometry } from '../src/live/patch_estimate';
import { compareWithChang, OUTPUT, worstErrorUpTo } from '../scripts/live/estimate_vs_measured';

/** A 2.4 GHz-ish FR-4 patch, probe 8 mm in from the radiating edge on the centerline. */
const FR4: PatchGeometry = { lMm: 28.5, wMm: 38, hMm: 1.6, epsR: 4.4, tanDelta: 0.02, feedXMm: 8, feedYMm: 0 };

describe('NobuRF Live patch estimate', () => {
  it('matches the transmission-line resonance it is built on', () => {
    const m = patchModel(FR4);
    // Balanis eq. 14-7: f = c / (2 (L + 2 dL) sqrt(eps_eff)), with the same eps_eff and dL.
    expect(m.f10GHz).toBeCloseTo(299.792458 / (2 * (FR4.lMm + 2 * m.dLxMm) * Math.sqrt(m.epsEff)), 9);
    // The probe-driven Re Z peak sits within 1 % of TM10 on a thin board.
    const peak = resistancePeakGHz(m, m.f10GHz * 0.8, m.f10GHz * 1.2);
    expect(Math.abs(peak / m.f10GHz - 1)).toBeLessThan(0.01);
  });

  it('is inductive below resonance and capacitive above, like a parallel RLC', () => {
    const m = patchModel({ ...FR4, tanDelta: 0 });
    expect(inputImpedance(m, m.f10GHz * 0.97).im).toBeGreaterThan(0);
    expect(inputImpedance(m, m.f10GHz * 1.03).im).toBeLessThan(inputImpedance(m, m.f10GHz * 0.97).im);
  });

  it('moves the probe toward the center to lower the input resistance (cos^2 law, Balanis 14-20a)', () => {
    const atEdge = patchModel({ ...FR4, feedXMm: 1 });
    const inset = patchModel({ ...FR4, feedXMm: 8 });
    const rEdge = inputImpedance(atEdge, atEdge.f10GHz).re;
    const rInset = inputImpedance(inset, inset.f10GHz).re;
    expect(rInset).toBeLessThan(rEdge);
    // Within 20 % of the cos^2 scaling of the TM10 term between the two probe positions.
    const le = inset.leMm, d = inset.dLxMm;
    const ratio = Math.cos((Math.PI * (d + 8)) / le) ** 2 / Math.cos((Math.PI * (d + 1)) / le) ** 2;
    expect(rInset / rEdge).toBeGreaterThan(ratio * 0.8);
    expect(rInset / rEdge).toBeLessThan(ratio * 1.2);
  });

  it('draws the TM10 near field: strongest at the radiating edges, null across the middle', () => {
    const m = patchModel(FR4);
    const map = fieldMap(m, m.f10GHz, 64, 64);
    const row = 32 * map.nx; // centerline across y = 0
    const edge = Math.max(map.ez[row], map.ez[row + map.nx - 1]);
    const middle = map.ez[row + map.nx / 2];
    expect(edge).toBeGreaterThan(0.8);
    expect(middle).toBeLessThan(0.2);
    // The two radiating edges are out of phase, as the cos(pi x / L) mode says.
    expect(Math.sign(map.ezSigned[row])).toBe(-Math.sign(map.ezSigned[row + map.nx - 1]));
    // Current peaks mid-patch and runs along the length.
    expect(map.j[row + map.nx / 2]).toBeGreaterThan(0.8);
    expect(Math.abs(map.jx[row + map.nx / 2])).toBeGreaterThan(Math.abs(map.jy[row + map.nx / 2]) * 10);
  });

  it('radiates broadside with the directivity of a patch', () => {
    const m = patchModel(FR4);
    const ff = farField(m, m.f10GHz);
    expect(ff.peakThetaDeg).toBeLessThan(10);
    // Textbook range for a single patch over a large ground: about 6 to 9 dBi (Balanis 14.2.5).
    expect(ff.peakDbi).toBeGreaterThan(5);
    expect(ff.peakDbi).toBeLessThan(9);
  });

  it('refuses a probe off the patch', () => {
    expect(() => patchModel({ ...FR4, feedXMm: 40 })).toThrow(/probe/);
    expect(() => patchModel({ ...FR4, hMm: 0 })).toThrow(/positive/);
  });
});

describe('estimate vs measurement (Chang 1986, Table I)', () => {
  const rows = compareWithChang();

  it('the committed table is current', () => {
    const committed = JSON.parse(readFileSync(OUTPUT, 'utf8')) as { rows: unknown };
    expect(committed.rows).toEqual(rows);
  });

  it('reads high, and more so on thick boards, as a model without probe inductance should', () => {
    // Not a pass mark: the recorded behavior the app's copy describes (src/live/claims.ts).
    for (const r of rows) expect(r.error_percent).toBeGreaterThan(0);
    expect(worstErrorUpTo(rows, 0.07).maxAbsPercent).toBeLessThan(6);
  });
});

describe('Live patch project for the real solve', () => {
  it('builds a project NobuRF parses, with the patch and probe where the estimate has them', async () => {
    const { patchProject } = await import('../src/live/patch_project');
    const { parseProject } = await import('../src/project/schema');
    const { resolveProject } = await import('../src/project/resolve');
    
    const m = patchModel(FR4);
    const r = resolveProject(parseProject(patchProject(FR4, m.f10GHz)));
    const patch = r.copper.top.find((s) => s.id === 'patch')!;
    const ys = patch.polygon.map((p) => p[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(FR4.lMm, 6);
    expect(r.ports[0].yMm - Math.min(...ys)).toBeCloseTo(FR4.feedXMm, 6);
  });
});

describe('Live accuracy copy', () => {
  it('quotes the measured table and nothing else', async () => {
    const { estimateClaim } = await import('../src/live/claims');
    const text = estimateClaim(0.2);
    expect(text).toContain('11 measured patches');
    expect(text).toMatch(/\+2 to \+5 % on boards up to 0\.07/);
    expect(text).toMatch(/\+6 to \+14 % on thicker/);
    expect(text).toContain('thick range');
  });
});

describe('Live project matches the graded benchmark it copies', () => {
  it('rebuilds Chang 57 x 38 with the same patch, probe, substrate and mesh rule as the graded file', async () => {
    const { patchProject } = await import('../src/live/patch_project');
    const { parseProject } = await import('../src/project/schema');
    const { resolveProject } = await import('../src/project/resolve');
    const { geometryFromProject } = await import('../scripts/live/estimate_vs_measured');
    const g = geometryFromProject('chang1986-57x38');
    const ours = resolveProject(parseProject(patchProject(g, 2.31)));
    const bench = resolveProject(parseProject(JSON.parse(readFileSync(new URL('../examples/benchmarks/graded/chang1986-57x38.json', import.meta.url), 'utf8'))));
    const box = (r: typeof ours) => { const p = r.copper.top.find((s) => s.id === 'patch')!.polygon; return [Math.min(...p.map((q) => q[0])), Math.max(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[1]))]; };
    box(ours).forEach((v, i) => expect(v).toBeCloseTo(box(bench)[i], 6));
    expect(ours.ports[0].xMm).toBeCloseTo(bench.ports[0].xMm, 6);
    expect(ours.ports[0].yMm).toBeCloseTo(bench.ports[0].yMm, 6);
    expect(ours.stackup.map((l) => l.thicknessMm)).toEqual(bench.stackup.map((l) => l.thicknessMm));
    expect(ours.graded?.dielectricCells).toBe(bench.graded?.dielectricCells);
    expect(ours.graded!.edgeCellMm).toBeLessThanOrEqual(bench.graded!.edgeCellMm);
  });
});

describe('best match', () => {
  it('sits at the deepest |S11| of a fine sweep, near the resistance peak', async () => {
    const { patchModel, bestMatchGHz, sweep } = await import('../src/live/patch_estimate');
    const m = patchModel({ lMm: 28.5, wMm: 38, hMm: 1.6, epsR: 4.4, tanDelta: 0.02, feedXMm: 8.1, feedYMm: 0 });
    const f = bestMatchGHz(m);
    const sw = sweep(m, f * 0.99, f * 1.01, 201);
    const deepest = Math.min(...sw.s11Db);
    expect(sw.s11Db[100]).toBeLessThanOrEqual(deepest + 0.5);
    expect(Math.abs(f / m.f10GHz - 1)).toBeLessThan(0.05);
  });
});
