import { describe, expect, it } from 'vitest';
import { gradeCase, richardson, sMatrixChecks, type RefCase, type ResultFile, type ResultLevel } from '../src/verify/fem_grade';
import { blind, loadReferences, spectrumCountHint } from '../scripts/fem/references';

const { cases, bands } = loadReferences();
const byId = (id: string) => cases.find((c) => c.id === id)!;
const H = [0.4, 0.2, 0.1, 0.05];

/** A synthetic solver whose every number is the reference times (1 + c h^2): what a correct h^2 method returns. */
function synthetic(ref: RefCase, c = 0.02, tweak: (l: ResultLevel, h: number) => void = () => {}): ResultFile {
  const levels = H.map((h, i) => {
    const values: Record<string, unknown> = {};
    for (const q of ref.quantities) {
      // Homogeneous-fill eps_eff is exact on any mesh for a correct formulation.
      const cq = q.band_override === 'homogeneous_eps_eff' ? 0 : c;
      const s = (x: number) => x * (1 + cq * h * h) ** (q.units?.includes('mm^-2') ? 2 : 1);
      if (q.kind === 'spectrum') values[q.name] = [...(q.skip_lowest ? [0.5 * (q.values![0].value as number)] : []), ...q.values!.map((v) => s(v.value as number))];
      else if (typeof q.value === 'number') values[q.name] = s(q.value);
    }
    const level: ResultLevel = { h_mm: h, is_default: i === 1, values };
    tweak(level, h);
    return level;
  });
  return { solver: 'synthetic', case_id: ref.id, levels };
}

describe('frozen FEM reference set', () => {
  it('matches its manifest and has a source, band and independent cross-check for every value', () => {
    expect(cases.length).toBeGreaterThanOrEqual(26);
    for (const c of cases) {
      expect((c as unknown as { sources: string[] }).sources?.length, c.id).toBeGreaterThan(0);
      expect(bands[c.band], c.id).toBeDefined();
      for (const q of c.quantities) {
        for (const v of q.values ?? []) {
          const cc = (v as unknown as { cross_check: { rel_diff?: number } }).cross_check;
          expect(cc, `${c.id} ${q.name}`).toBeDefined();
          expect(cc.rel_diff ?? 0, `${c.id} ${q.name}`).toBeLessThan(1e-3);
        }
      }
    }
  });

  it('blinds cases: an adapter never sees an expected value', () => {
    for (const c of cases) {
      const text = JSON.stringify(blind(c));
      expect(text, c.id).not.toMatch(/"value"|cross_check|"S11"|"S21"|sigma_/);
    }
  });

  it('blinds the completeness count: each spectrum count hint is shared by several listed counts', () => {
    for (const c of cases) for (const q of c.quantities.filter((x) => x.values)) {
      const hint = blind(c).report.find((r) => r.name === q.name)!.count_hint!;
      const countsWithSameHint = Array.from({ length: 100 }, (_, n) => n + 1).filter((n) => spectrumCountHint(n) === hint);
      expect(countsWithSameHint.length, `${c.id} ${q.name}`).toBeGreaterThanOrEqual(5);
      expect(hint, `${c.id} ${q.name}`).toBeGreaterThanOrEqual(2 * q.values!.length);
    }
  });
});

describe('FEM grader', () => {
  it('Richardson recovers the limit and the order of a clean h^2 sequence', () => {
    const r = richardson([0.4, 0.2, 0.1], [1 + 0.16, 1 + 0.04, 1 + 0.01]);
    expect(r!.value).toBeCloseTo(1, 12);
    expect(r!.p).toBeCloseTo(2, 10);
  });

  it('passes a correct second-order solver on every spectrum and scalar case', () => {
    for (const c of cases.filter((x) => x.kind !== 'manufactured' && x.quantities.every((q) => q.kind === 'spectrum' || typeof q.value === 'number'))) {
      const g = gradeCase(c, bands, synthetic(c));
      const bad = g.rows.filter((r) => r.verdict !== 'pass' || (r.order && r.order.verdict !== 'pass'));
      expect(bad.map((r) => `${r.quantity} ${r.label} ${r.error}`), c.id).toEqual([]);
      expect(g.verdict, c.id).toBe('pass');
    }
  });

  it('fails a solver that is 1.5 % off on the first cavity mode', () => {
    const ref = byId('E01-rect-cavity');
    const g = gradeCase(ref, bands, synthetic(ref, 0.02, (l) => { (l.values.resonance_spectrum_GHz as number[])[0] *= 1.015; }));
    expect(g.verdict).toBe('fail');
  });

  it('fails a spurious mode below the completeness bound, and a leaky null space', () => {
    const ref = byId('E05-slab-loaded-cavity');
    const spurious = gradeCase(ref, bands, synthetic(ref, 0.02, (l) => { (l.values.resonance_spectrum_GHz as number[]).push(12.5); }));
    expect(spurious.verdict).toBe('fail');
    const leaky = gradeCase(ref, bands, synthetic(ref, 0.02, (l) => { l.zero_eigenvalues = [1e-12, 0.5]; }));
    expect(leaky.rows.find((r) => r.label.startsWith('null space'))!.verdict).toBe('fail');
  });

  it('flags first-order convergence on a smooth case even when the default mesh is inside the band', () => {
    const ref = byId('M01-wr90-empty');
    const first = synthetic(ref, 0);
    for (const l of first.levels) for (const q of ref.quantities) {
      const s = (x: number) => x * (1 + 0.002 * l.h_mm!);
      l.values[q.name] = q.kind === 'spectrum' ? q.values!.map((v) => s(v.value as number)) : s(q.value as number);
    }
    const g = gradeCase(ref, bands, first);
    expect(g.rows.some((r) => r.order?.verdict === 'fail')).toBe(true);
  });

  it('grades exact S-parameters and catches a non-reciprocal or active result', () => {
    const ref = byId('D02-wr90-dielectric-slab');
    const rows = (ref.quantities[0].rows as { f_GHz: number; S11: { value: [number, number] }; S21: { value: [number, number] } }[])
      .map((r) => ({ f_GHz: r.f_GHz, S11: r.S11.value, S22: r.S11.value, S21: r.S21.value, S12: r.S21.value }));
    const ok = gradeCase(ref, bands, { solver: 's', case_id: ref.id, port_modes: 'discrete', levels: [{ is_default: true, values: { s_parameters: rows } }] });
    expect(ok.verdict).toBe('pass');
    const broken = rows.map((r) => ({ ...r, S12: [r.S12[0] * 1.01, r.S12[1] * 1.01] as [number, number] }));
    const bad = gradeCase(ref, bands, { solver: 's', case_id: ref.id, port_modes: 'discrete', levels: [{ is_default: true, values: { s_parameters: broken } }] });
    expect(bad.rows.find((r) => r.quantity === 'reciprocity')!.verdict).toBe('fail');
  });

  it('requires the matched straight guide to sit below -40 dB', () => {
    const ref = byId('D01-wr90-straight');
    const rows = (ref.quantities[0].rows as { f_GHz: number; S21: { value: [number, number] } }[])
      .map((r) => ({ f_GHz: r.f_GHz, S11: [0.02, 0] as [number, number], S22: [0.02, 0] as [number, number], S21: r.S21.value, S12: r.S21.value }));
    const g = gradeCase(ref, bands, { solver: 's', case_id: ref.id, port_modes: 'discrete', levels: [{ is_default: true, values: { s_parameters: rows } }] });
    expect(g.rows.find((r) => r.label.includes('matched'))!.verdict).not.toBe('pass');
  });

  it('grades a second-order run against the second-order window where a band has one (amendment 4)', () => {
    const ref = byId('E01-rect-cavity');
    const exact = (ref.quantities[0].values ?? []).map((v) => Math.sqrt(v.value as number));
    // Errors falling as h^4 from h = 1 to 0.5 to 0.25.
    const levels = [1, 0.5, 0.25].map((h) => ({ h_mm: h, values: { [ref.quantities[0].name]: exact.map((k) => (k * (1 + 1e-3 * h ** 4)) ** 2) } }));
    const grade = (order: number) => gradeCase(ref, bands, { solver: 's', case_id: ref.id, element_order: order, levels });
    const orders = (order: number) => grade(order).rows.flatMap((r) => (r.order ? [r.order.verdict] : []));
    expect(orders(2).length).toBeGreaterThan(0);
    expect(orders(2).every((v) => v === 'pass')).toBe(true);
    expect(orders(1).every((v) => v === 'fail')).toBe(true);
  });

  it('grades manufactured-solution orders against the element order', () => {
    const ref = byId('X01-manufactured-solutions');
    const values = { order_L2_E_2d: 1.02, order_L2_E_3d: 0.97, order_L2_curlE_2d: 1.0, order_L2_curlE_3d: 1.01, patch_test_rel_error: 1e-13 };
    expect(gradeCase(ref, bands, { solver: 's', case_id: ref.id, levels: [{ values }] }).verdict).toBe('pass');
    expect(gradeCase(ref, bands, { solver: 's', case_id: ref.id, element_order: 2, levels: [{ values }] }).verdict).toBe('fail');
  });

  const sRows = (id: string) => (byId(id).quantities[0].rows as { f_GHz: number; S11: { value: [number, number] }; S21: { value: [number, number] } }[])
    .map((r) => ({ f_GHz: r.f_GHz, S11: r.S11.value, S22: r.S11.value, S21: r.S21.value, S12: r.S21.value }));

  it('grades a scalar whose case band has no relative tolerance as ungradable, not as a fail against 0', () => {
    const base = byId('D03-coax-bead');
    const ref: RefCase = { ...base, quantities: [...base.quantities, { name: 'Z0_air_ohm', units: 'ohm', value: 49.93997 }] };
    const g = gradeCase(ref, bands, { solver: 's', case_id: ref.id, port_modes: 'discrete', levels: [{ is_default: true, values: { s_parameters: sRows(ref.id), Z0_air_ohm: 49.94 } }] });
    const z0 = g.rows.find((r) => r.quantity === 'Z0_air_ohm')!;
    expect(z0.verdict).toBe('missing');
    expect(z0.note).toMatch(/band_override/);
  });

  it('skips the order row when errors sit at a stated scalar reference uncertainty (M08b)', () => {
    const ref = byId('M08b-microstrip-boxed-uncertainty');
    const exp = ref.quantities[0].value as number;
    const levels = [0.4, 0.2, 0.1].map((h, i) => ({ h_mm: h, is_default: i === 0, values: { eps_eff_static: exp * (1 + 1.4e-5 * (i === 0 ? -1 : 1)), Z0_ohm_static: ref.quantities[1].value as number } }));
    const g = gradeCase(ref, bands, { solver: 's', case_id: ref.id, levels });
    const row = g.rows.find((r) => r.quantity === 'eps_eff_static')!;
    expect(row.order ?? null).toBeNull();
    expect(row.verdict).toBe('pass');
  });

  it('grades lossless unitarity by port model and requires the port model to be stated', () => {
    const ref = byId('D02-wr90-dielectric-slab');
    // Scale |S| by 1 - 5e-4: |S^H S - I| ~ 1e-3, what analytic port profiles give on a correct mesh.
    const rows = sRows(ref.id).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? [v[0] * (1 - 5e-4), v[1] * (1 - 5e-4)] : v])));
    const unit = (port_modes?: 'discrete' | 'analytic') =>
      gradeCase(ref, bands, { solver: 's', case_id: ref.id, port_modes, levels: [{ is_default: true, values: { s_parameters: rows } }] }).rows.find((r) => r.quantity === 'unitarity')!;
    expect(unit('analytic').verdict).toBe('pass');
    expect(unit('discrete').verdict).toBe('fail');
    expect(unit(undefined).verdict).toBe('missing');
  });

  it('does not pass passivity, reciprocity or unitarity on rows without a full 2x2 S matrix', () => {
    const twoEntryRows = sRows('D02-wr90-dielectric-slab').map(({ f_GHz, S11, S21 }) => ({ f_GHz, S11, S21 }));
    expect(sMatrixChecks(twoEntryRows, 1e-5).map((r) => r.verdict)).toEqual(['missing', 'missing', 'missing']);
    expect(sMatrixChecks([], null).map((r) => r.verdict)).toEqual(['missing', 'missing']);
  });

  it('reports a case with a failed row and a missing row as failed', () => {
    const ref = byId('E01-rect-cavity');
    const spectrum = ref.quantities[0].values!.map((v) => v.value as number);
    const g = gradeCase(ref, bands, { solver: 's', case_id: ref.id, levels: [{ is_default: true, values: { resonance_spectrum_GHz: [spectrum[0] * 1.2, ...spectrum.slice(1, -1)] } }] });
    expect(g.rows.some((r) => r.verdict === 'missing')).toBe(true);
    expect(g.verdict).toBe('fail');
  });

  it('grades the coarsest level as default when none is marked, whatever the level order', () => {
    const ref = byId('E01-rect-cavity');
    const fineToCoarse = synthetic(ref, 0.2);
    for (const l of fineToCoarse.levels) delete l.is_default;
    fineToCoarse.levels.reverse();
    const g = gradeCase(ref, bands, fineToCoarse);
    // c h^2 = 0.2 * 0.4^2 = 3.2 % on the coarsest mesh: outside twice the 0.5 % default band.
    expect(g.rows[0].got).toBeCloseTo((ref.quantities[0].values![0].value as number) * 1.032, 9);
    expect(g.rows[0].verdict).toBe('fail');
  });

  it('ignores null-space eigenvalues left in a spectrum instead of shifting every mode by one', () => {
    const ref = byId('E05-slab-loaded-cavity');
    const g = gradeCase(ref, bands, synthetic(ref, 0.02, (l) => { (l.values.resonance_spectrum_GHz as number[]).unshift(1e-9, 0); }));
    expect(g.verdict).toBe('pass');
  });
});
