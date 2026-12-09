/**
 * Writes validation/fem/TOLERANCES.md from validation/fem/tolerance-trace.json: for every FEM pass/fail limit,
 * what it means, where it came from, when it was set (before or after the first result), who signed it off,
 * which cases it grades and how close the latest scorecard comes to it. The checks that keep the trace honest
 * are tests/fem_tolerance_trace.test.ts (against the files and the grader) and a history test in the
 * development repository, where the commits named here live (against git).
 *
 *   npx tsx scripts/fem/tolerance_trace.ts          write TOLERANCES.md
 *   npx tsx scripts/fem/tolerance_trace.ts --check  exit 1 if TOLERANCES.md is stale
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadReferences } from './references';

export const FEM_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'validation', 'fem');

export interface TraceEntry {
  value: number | number[] | null;
  means: string;
  origin: 'judgement' | 'rule';
  why?: string;
  cites?: string;
  rule?: string;
  p?: number;
  set_in: string;
  set_utc: string;
  before_results: boolean;
  signed_off_by?: string;
  amendment?: number;
  decided_utc?: string;
  evidence?: { file: string; contains: string };
}

export interface Trace {
  schema_version: number;
  frozen_commit: string;
  first_results: { commit: string; utc: string };
  rules: Record<string, { formula: string; stated_in: string; why: string; cites: string }>;
  limits: Record<string, TraceEntry>;
  generic: Record<string, TraceEntry>;
}

export const loadTrace = (): Trace => JSON.parse(readFileSync(join(FEM_DIR, 'tolerance-trace.json'), 'utf8')) as Trace;

/** The order window for elements of order p, as stated under rules.order_window. */
export const orderWindow = (p: number): [number, number] => [2 * p - 0.4, 2 * p + 0.6];

/** How a limit is written in the frozen text and the grader: 1e-6 rather than 0.000001. */
export const literal = (v: number) => (v !== 0 && Math.abs(v) < 0.01 ? v.toExponential() : String(v));
export const evidenceText = (e: TraceEntry) => e.evidence!.contains.replaceAll('{value}', literal(e.value as number));

/**
 * The per-case choices that set a case's effective limits: which band each case and quantity is graded under, the
 * reference uncertainty that widens a band (uncertainty_rel, per value or per quantity), and skip_lowest. Keyed
 * case|quantity|field. These live in the frozen reference files, so the trace computes them rather than listing them.
 */
export function caseLimits(cases: { id: string; band: string; quantities: { name: string; band_override?: string; uncertainty_rel?: number; skip_lowest?: number; values?: { uncertainty_rel?: number }[] }[] }[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of cases) {
    out[`${c.id}||band`] = c.band;
    for (const q of c.quantities) {
      if (q.band_override !== undefined) out[`${c.id}|${q.name}|band_override`] = q.band_override;
      if (q.uncertainty_rel !== undefined) out[`${c.id}|${q.name}|uncertainty_rel`] = q.uncertainty_rel;
      if (q.skip_lowest !== undefined) out[`${c.id}|${q.name}|skip_lowest`] = q.skip_lowest;
      (q.values ?? []).forEach((v, i) => { if (v.uncertainty_rel !== undefined) out[`${c.id}|${q.name}|uncertainty_rel[${i}]`] = v.uncertainty_rel; });
    }
  }
  return out;
}

/** Every value in tolerances.json bands, keyed band.field ("why" text excluded). */
export function flattenBands(bands: Record<string, Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [band, fields] of Object.entries(bands)) for (const [k, v] of Object.entries(fields)) if (k !== 'why') out[`${band}.${k}`] = v;
  return out;
}

export type Amendment = { reason: string; signed_off_by?: string; before_any_fem_result: boolean };

/**
 * Everything wrong with a trace against the limits it describes; empty when it holds. A limit set after the first
 * result passes only as a rule-derived value, signed off by J, named with its value in a MANIFEST.json amendment
 * that was made after results, where the rule also reproduces a limit frozen before any result.
 */
export function traceProblems(trace: Trace, leaves: Record<string, unknown>, amendments: Record<number, Amendment[]>, grader: Record<string, number>, genericText: Record<string, string>): string[] {
  const out: string[] = [];
  const rule = trace.rules.order_window;
  if (rule?.formula !== '[2p - 0.4, 2p + 0.6] for elements of order p' || JSON.stringify([orderWindow(1), orderWindow(2)]) !== '[[1.6,2.6],[3.6,4.6]]') out.push('order_window: the code and its stated formula disagree');
  for (const k of Object.keys(leaves)) if (!(k in trace.limits)) out.push(`${k}: no trace entry`);
  for (const k of Object.keys(trace.limits)) if (!(k in leaves)) out.push(`${k}: traced but not in tolerances.json`);
  for (const k of Object.keys(grader)) if (!(k in trace.generic)) out.push(`${k}: grader limit with no trace entry`);
  for (const k of Object.keys(trace.generic)) if (!(k in grader)) out.push(`${k}: traced but not a grader limit`);
  const entries = [...Object.entries(trace.limits), ...Object.entries(trace.generic).map(([k, e]) => [`generic.${k}`, e] as const)];
  for (const [k, e] of entries) {
    const current = k.startsWith('generic.') ? grader[k.slice(8)] : leaves[k];
    if (current !== undefined && JSON.stringify(e.value) !== JSON.stringify(current)) out.push(`${k}: ${k.startsWith('generic.') ? 'the grader' : 'tolerances.json'} has ${JSON.stringify(current)}, trace says ${JSON.stringify(e.value)}`);
    if (e.before_results !== e.set_utc < trace.first_results.utc) out.push(`${k}: before_results disagrees with set_utc`);
    if (e.origin === 'rule') {
      if (e.rule !== 'order_window' || e.p === undefined) out.push(`${k}: unknown rule ${e.rule}`);
      else {
        const want = orderWindow(e.p), got = e.value as number[];
        if (!Array.isArray(got) || got.length !== 2 || got.some((v, i) => Math.abs(v - want[i]) > 1e-12)) out.push(`${k}: rule gives [${want}], value is ${JSON.stringify(e.value)}`);
      }
    } else if ((e.why ?? '').length <= 10) out.push(`${k}: a judgement needs its reason`);
    if (k.startsWith('generic.') && e.evidence?.file.endsWith('.json')) {
      const name = Object.keys(genericText).find((g) => genericText[g].includes(evidenceText(e)));
      if (!name) out.push(`${k}: the frozen generic_checks text does not state ${evidenceText(e)}`);
    }
    if (!e.before_results) {
      if (k.startsWith('generic.')) out.push(`${k}: a grader limit set after the first result`);
      if (e.origin !== 'rule') out.push(`${k}: set after the first result, so it must be computed by a rule`);
      if (e.signed_off_by !== 'J') out.push(`${k}: set after the first result without J's sign-off`);
      const frozenByRule = Object.values(trace.limits).some((x) => x.before_results && e.rule === 'order_window' && JSON.stringify(x.value) === JSON.stringify(orderWindow(1)));
      if (!frozenByRule) out.push(`${k}: its rule reproduces no limit frozen before the first result`);
      const listed = (amendments[e.amendment ?? -1] ?? []).some((a) => !a.before_any_fem_result && a.signed_off_by === 'J' && a.reason.includes(k.split('.')[0]) && a.reason.includes(`${k.split('.')[1]} ${JSON.stringify(e.value).replace(',', ', ')}`));
      if (!listed) out.push(`${k}: MANIFEST.json amendment ${e.amendment} does not name it and its value`);
    }
  }
  return out;
}

interface ScoreRow { quantity: string; label: string; error: number | null; band: number; verdict: string; converged?: { error: number | null; band: number } }
interface Grade { case_id: string; rows: ScoreRow[] }

/** Value rows only: mode counts and the null-space row are graded by count or cut, not by a band. */
const isValueRow = (r: ScoreRow) => !/^(?:mode count|propagating mode count|null space)/.test(r.label);

/** Per band: the cases it grades, the latest scorecard's largest error / limit, and how many rows went over. */
function usage(): Map<string, { cases: string[]; worst?: { ratio: number; where: string }; over: number; rows: number }> {
  const { cases } = loadReferences();
  const grades = JSON.parse(readFileSync(join(FEM_DIR, 'scorecard.json'), 'utf8')) as Grade[];
  const use = new Map<string, { cases: string[]; worst?: { ratio: number; where: string }; over: number; rows: number }>();
  const bandOf = new Map<string, string>();
  for (const c of cases) {
    for (const q of c.quantities) {
      const b = q.band_override ?? c.band;
      bandOf.set(`${c.id}|${q.name}`, b);
      const u = use.get(b) ?? { cases: [], over: 0, rows: 0 };
      if (!u.cases.includes(c.id)) u.cases.push(c.id);
      use.set(b, u);
    }
  }
  for (const g of grades) {
    for (const r of g.rows.filter(isValueRow)) {
      const b = bandOf.get(`${g.case_id}|${r.quantity}`);
      if (!b) continue;
      const u = use.get(b)!;
      for (const [err, lim, which] of [[r.error, r.band, 'default'], [r.converged?.error, r.converged?.band, 'refined']] as const) {
        if (typeof err !== 'number' || typeof lim !== 'number' || lim <= 0) continue;
        const ratio = err / lim;
        u.rows++;
        if (ratio > 1) u.over++;
        if (!u.worst || ratio > u.worst.ratio) u.worst = { ratio, where: `${g.case_id}, ${r.quantity} ${r.label}, ${which} mesh` };
      }
    }
  }
  return use;
}

const fmt = (v: TraceEntry['value']) => (v === null ? 'none' : Array.isArray(v) ? `[${v.join(', ')}]` : String(v));
const utc = (s: string) => `${s.slice(0, 16).replace('T', ' ')} UTC`;

function entryLines(key: string, e: TraceEntry, rules: Trace['rules']): string[] {
  const origin = e.origin === 'rule'
    ? `Computed by the rule ${rules[e.rule!].formula}, with p = ${e.p}. ${e.why ?? ''}`
    : `A judgement made when the limit was set: ${e.why}`;
  const evidence = e.evidence ? ` Stated as "${evidenceText(e)}" in ${e.evidence.file} at that commit.` : '';
  const decided = e.decided_utc ? ` (decided ${utc(e.decided_utc)}, committed later)` : '';
  return [
    `### ${key} = ${fmt(e.value)}`,
    '',
    `- **Means:** ${e.means}`,
    `- **Origin:** ${origin.trim()}${e.cites ? ` Source: ${e.cites}.` : ''}`,
    `- **Set:** ${utc(e.set_utc)}, commit ${e.set_in}${decided}, ${e.before_results ? '**before** the first FEM result' : '**after** the first FEM result'}${e.signed_off_by ? `, signed off by ${e.signed_off_by}${e.amendment ? ` (amendment ${e.amendment})` : ''}` : ''}.${evidence}`,
    '',
  ];
}

/** Cases added after the first result, from MANIFEST.json additions. */
export function addedAfterResults(): Set<string> {
  const m = JSON.parse(readFileSync(join(FEM_DIR, 'MANIFEST.json'), 'utf8')) as { additions?: { case: string; after_first_results: boolean }[] };
  return new Set((m.additions ?? []).filter((a) => a.after_first_results).map((a) => a.case));
}

export function render(): string {
  const t = loadTrace();
  const use = usage();
  const after = Object.entries(t.limits).filter(([, e]) => !e.before_results);
  const cl = caseLimits(loadReferences().cases as never);
  const late = addedAfterResults();
  const lateKeys = Object.keys(cl).filter((k) => late.has(k.split('|')[0]));
  const lines = [
    '# Where the FEM pass/fail limits came from',
    '',
    'Generated from `tolerance-trace.json` and the reference files by `npx tsx scripts/fem/tolerance_trace.ts`. Do not edit by hand.',
    '',
    `The reference set was frozen in commit ${t.frozen_commit}. The first FEM result was committed in ${t.first_results.commit} at ${utc(t.first_results.utc)}.`,
    '',
    'Two tests keep this page honest. `tests/fem_tolerance_trace.test.ts` fails if a band limit or a grader limit differs from this trace, has no entry, or was set after the first result other than as a rule-derived value that J signed off and MANIFEST.json names with its value. Planted edits of each kind are part of the test. A history test in the development repository, where the commits named here live, reads the git history: every value must equal its value at the commit named here, every date must match that commit, and every per-case limit must equal its value just before the first result, unless its case is listed as added after.',
    '',
    '## Summary',
    '',
    `- ${Object.keys(t.limits).length} band limits, ${Object.keys(t.generic).length} limits the grader applies to every case, and ${Object.keys(cl).length} per-case choices (the band each case uses, overrides, stated reference uncertainties).`,
    `- ${Object.keys(t.limits).length - after.length} band limits and all ${Object.keys(t.generic).length} grader limits were set before any FEM result existed.`,
    `- ${after.length} band limits were set after: ${after.map(([k]) => k).join(', ')}. J chose them on Nov 30 (amendment 4), after the first order-2 driven result failed only its order row. They follow the rule 2p - 0.4 to 2p + 0.6, which gives the first-order windows frozen before any result; the rule itself was first written down in amendment 4.`,
    `- ${lateKeys.length} per-case choices belong to cases added after the first result (${[...late].join(', ')}). Each copies a frozen case under a new name with its stated reference uncertainty, and the original keeps its grade.`,
    '',
    '## What a result file chooses',
    '',
    'Two limits are picked by what a result says about itself, and the trace cannot check that claim: `element_order` (2 or more selects the second-order window) and `port_modes` (`analytic` selects the looser 2e-3 unitarity limit, `discrete` the 1e-5 one). The adapters in `scripts/fem/` set both, not the solvers. The frozen `symmetry` text (|S11 - S22| within default_abs) is not graded as written: the grader checks S11 and S22 each against the reference, which allows a difference up to twice that.',
    '',
    '## Rules',
    '',
    ...Object.entries(t.rules).map(([name, r]) => `- **${name}:** ${r.formula}, stated in ${r.stated_in}. ${r.why} Source: ${r.cites}.`),
    '',
  ];
  const bands = [...new Set(Object.keys(t.limits).map((k) => k.split('.')[0]))];
  for (const b of bands) {
    const u = use.get(b);
    lines.push(`## Band ${b}`, '');
    lines.push(`- **Grades:** ${u?.cases.length ? u.cases.join(', ') : 'no case yet'}.`);
    lines.push(`- **In the latest scorecard:** ${u?.worst ? `${u.rows} graded values; ${u.over} over their limit. Largest error relative to its limit: ${(100 * u.worst.ratio).toFixed(1)} % (${u.worst.where}).` : 'no graded result in scorecard.json.'}`, '');
    for (const [k, e] of Object.entries(t.limits).filter(([k]) => k.startsWith(`${b}.`))) lines.push(...entryLines(k, e, t.rules));
  }
  lines.push('## Limits the grader applies to every case', '');
  for (const [k, e] of Object.entries(t.generic)) lines.push(...entryLines(k, e, t.rules));
  lines.push('## Per-case choices', '', 'Read from the reference files. `uncertainty_rel` widens a band to the reference\'s own stated uncertainty (halved where the grade is on a square root).', '', '| case | quantity | choice | value | set |', '|---|---|---|---|---|');
  for (const [k, v] of Object.entries(cl)) {
    const [c, q, f] = k.split('|');
    lines.push(`| ${c} | ${q || '(whole case)'} | ${f} | ${typeof v === 'number' ? Number(v.toPrecision(3)) : v} | ${late.has(c) ? 'after the first result' : 'before the first result'} |`);
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = join(FEM_DIR, 'TOLERANCES.md');
  const text = render();
  if (process.argv.includes('--check')) {
    if (readFileSync(out, 'utf8') !== text) { console.error('validation/fem/TOLERANCES.md is stale: run npx tsx scripts/fem/tolerance_trace.ts'); process.exit(1); }
  } else writeFileSync(out, text);
}
