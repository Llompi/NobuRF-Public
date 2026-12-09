/**
 * Every FEM pass/fail limit must be traceable: validation/fem/tolerance-trace.json says what it means, where it
 * came from and when it was set. This file checks the trace against the frozen tolerances.json, the grader's
 * limits (GENERIC_LIMITS) and MANIFEST.json, and plants the edits it must catch. A history test in the development repository, where the
 * commits the trace names live, checks values and dates against git.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FEM_DIR, flattenBands, loadTrace, render, traceProblems, type Amendment, type Trace } from '../scripts/fem/tolerance_trace';
import { GENERIC_LIMITS } from '../src/verify/fem_grade';

const tolerancesText = readFileSync(join(FEM_DIR, 'references', 'tolerances.json'), 'utf8');
const tolerances = JSON.parse(tolerancesText) as { bands: Record<string, Record<string, unknown>>; generic_checks: Record<string, string> };
const manifest = JSON.parse(readFileSync(join(FEM_DIR, 'MANIFEST.json'), 'utf8')) as Record<string, unknown> & { files: Record<string, string> };
const trace = loadTrace();
const leaves = flattenBands(tolerances.bands);
const grader: Record<string, number> = { ...GENERIC_LIMITS };
/** MANIFEST.json keeps amendment N under "amendments_N" (amendment 1 under "amendments"). */
const amendments: Record<number, Amendment[]> = Object.fromEntries(Object.entries(manifest).filter(([k]) => /^amendments(_\d+)?$/.test(k)).map(([k, v]) => [Number(k.split('_')[1] ?? 1), v as Amendment[]]));

const problems = (edit: (t: Trace, l: Record<string, unknown>, g: Record<string, number>, text: Record<string, string>) => void = () => {}) => {
  const t = structuredClone(trace), l = structuredClone(leaves), g = { ...grader }, text = { ...tolerances.generic_checks };
  edit(t, l, g, text);
  return traceProblems(t, l, amendments, g, text);
};

describe('FEM tolerance trace', () => {
  it('traces the tolerances.json that MANIFEST.json froze', () => {
    expect(createHash('sha256').update(tolerancesText).digest('hex')).toBe(manifest.files['tolerances.json']);
  });

  it('holds: every limit has an entry with the same value, a reason or a rule, and a date', () => {
    expect(problems()).toEqual([]);
    for (const [k, e] of [...Object.entries(trace.limits), ...Object.entries(trace.generic)]) {
      expect(e.means.length, k).toBeGreaterThan(20);
      expect(e.set_in, k).toMatch(/^[0-9a-f]{7}$/);
    }
  });

  it('catches a band limit loosened in tolerances.json without the trace', () => {
    expect(problems((_, l) => { l['straight_exact.default_rel'] = 0.01; })).toEqual([expect.stringContaining('straight_exact.default_rel: tolerances.json has 0.01')]);
  });

  it('catches a loosening written into both files after the first result', () => {
    const found = problems((t, l) => {
      l['straight_exact.default_rel'] = 0.01;
      Object.assign(t.limits['straight_exact.default_rel'], { value: 0.01, set_utc: '2026-12-05T00:00:00Z', before_results: false });
    });
    expect(found).toContain('straight_exact.default_rel: set after the first result, so it must be computed by a rule');
    expect(found).toContain("straight_exact.default_rel: set after the first result without J's sign-off");
  });

  it('catches a grader limit loosened in the code, in the code and trace, or after results', () => {
    expect(problems((_, __, g) => { g.passivity = 1e-3; })).toEqual(['generic.passivity: the grader has 0.001, trace says 0.000001']);
    expect(problems((t, _, g) => { g.passivity = 1e-3; t.generic.passivity.value = 1e-3; })).toEqual(['generic.passivity: the frozen generic_checks text does not state <= 1 + 1e-3']);
    expect(problems((t, _, g) => { g.close_factor = 3; Object.assign(t.generic.close_factor, { value: 3, set_utc: '2026-12-05T00:00:00Z', before_results: false }); })).toContain('generic.close_factor: a grader limit set after the first result');
    expect(problems((_, __, g) => { g.new_margin = 1; })).toEqual(['new_margin: grader limit with no trace entry']);
  });

  it('catches a rule-derived window that does not follow its rule, or a rule changed in code', () => {
    expect(problems((t, l) => { l['s_param_exact.order_second_order'] = [3.0, 4.6]; t.limits['s_param_exact.order_second_order'].value = [3.0, 4.6]; }))
      .toEqual(['s_param_exact.order_second_order: rule gives [3.6,4.6], value is [3,4.6]', 's_param_exact.order_second_order: MANIFEST.json amendment 4 does not name it and its value']);
    expect(problems((t) => { t.rules.order_window.formula = '[2p - 1.5, 2p + 1.5] for elements of order p'; })).toEqual(['order_window: the code and its stated formula disagree']);
  });

  it('catches a new limit with no entry, and a back-dated "before results" claim', () => {
    expect(problems((_, l) => { l['loss.new_limit'] = 1; })).toEqual(['loss.new_limit: no trace entry']);
    expect(problems((t) => { t.limits['s_param_exact.order_second_order'].before_results = true; })).toEqual(['s_param_exact.order_second_order: before_results disagrees with set_utc']);
  });

  it('keeps TOLERANCES.md generated from the trace', () => {
    expect(readFileSync(join(FEM_DIR, 'TOLERANCES.md'), 'utf8'), 'run npx tsx scripts/fem/tolerance_trace.ts').toBe(render());
  });
});
