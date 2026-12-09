/**
 * Grades FEM solver results against the frozen reference set in
 * validation/fem/references (see validation/fem/README.md).
 *
 * A result file reports one case on one or more mesh levels. The level marked
 * `is_default` (or else the coarsest) is graded against the "default" band. With
 * three or more levels the finest three give a Richardson extrapolation that is
 * graded against the "converged" band, and the observed order on the finest two
 * levels (from the errors against the reference) must fall in the band's order
 * window. Pass = inside the band, close = inside twice the band, else fail.
 *
 * The reference set and the bands are frozen; this file only reads them.
 */

export type Verdict = 'pass' | 'close' | 'fail' | 'missing';
type C = [number, number];

export interface Band {
  default_rel?: number; converged_rel?: number;
  default_abs?: number; converged_abs?: number;
  default_phase_deg?: number; converged_phase_deg?: number; default_phase_rel?: number; converged_phase_rel?: number;
  unitarity_discrete_ports?: number; unitarity_analytic_ports?: number;
  matched_floor_db?: number; order?: [number, number] | null;
  /** Order window for second-order (and higher) elements; absent: `order` applies to every element order (amendment 4, signed off by J). */
  order_second_order?: [number, number];
  order_tolerance?: number; patch_test_rel?: number;
}

export interface RefValue { label?: string; value: number | C; uncertainty_rel?: number }
export interface RefQuantity {
  name: string; kind?: 'spectrum' | 'sweep'; units?: string; band_override?: string; skip_lowest?: number;
  /** Stated reference uncertainty (relative): widens the bands and sets the floor below which errors carry no order information. */
  uncertainty_rel?: number;
  value?: number | C; values?: RefValue[]; rows?: Record<string, unknown>[]; order?: string;
  expected_lowest_order_nedelec?: number; expected_second_order_nedelec?: number;
}
export interface RefCase {
  id: string; stage: string; kind: string; band: string; quantities: RefQuantity[];
  complete_below?: Record<string, number | string>; spurious_check?: boolean; lossless?: boolean;
}

export interface ResultLevel {
  h_mm?: number; dofs?: number; is_default?: boolean;
  /** Scalars, spectra (full computed list), or sweep rows, keyed by the reference quantity name. */
  values: Record<string, unknown>;
  /** Eigenvalues the solver classed as the discrete gradient null space (same units as the spectrum). */
  zero_eigenvalues?: number[];
}
export interface ResultFile {
  solver: string; solver_commit?: string; case_id: string;
  /** Nedelec order used, for the manufactured-solution expectation (default 1). */
  element_order?: number;
  /** Driven runs: 'discrete' = ports use the solver's own port eigenmodes, 'analytic' = textbook mode shapes projected on the mesh. */
  port_modes?: 'discrete' | 'analytic';
  levels: ResultLevel[];
}

export interface Row {
  quantity: string; label: string; expected: number; got: number | null;
  error: number | null; band: number; verdict: Verdict;
  converged?: { value: number; error: number; band: number; verdict: Verdict } | null;
  order?: { observed: number; window: [number, number]; verdict: Verdict } | null;
  note?: string;
}
export interface CaseGrade { case_id: string; solver: string; verdict: Verdict; rows: Row[] }

/** A fail outranks a missing value, so an omitted quantity can never hide a failed one. */
const worst = (vs: Verdict[]): Verdict =>
  vs.includes('fail') ? 'fail' : vs.includes('missing') ? 'missing' : vs.includes('close') ? 'close' : 'pass';

/** The worst of a row's default-mesh, converged and order verdicts. */
export const rowVerdict = (row: Row): Verdict =>
  worst([row.verdict, row.converged?.verdict, row.order?.verdict].filter((v): v is Verdict => !!v));

/**
 * Limits the grader applies to every case. The first three are stated in prose under generic_checks in the frozen
 * tolerances.json; the rest decide between "close" and "fail" and when an order is measured. Each one is traced in
 * validation/fem/tolerance-trace.json and checked by tests/fem_tolerance_trace.test.ts.
 */
export const GENERIC_LIMITS = {
  passivity: 1e-6,
  reciprocity: 1e-5,
  null_space_fraction: 1e-6,
  close_factor: 2,
  order_close_margin: 0.3,
  matched_close_db: 6,
  richardson_ratio_tolerance: 1e-3,
  order_floor_factor: 10,
} as const;

const judge = (error: number, band: number): Verdict => (error <= band ? 'pass' : error <= GENERIC_LIMITS.close_factor * band ? 'close' : 'fail');

/** Spectra in mm^-2 (lambda = k^2) are graded on sqrt(lambda) so that bands mean the same as on frequency. */
const isSquared = (q: RefQuantity) => (q.units ?? '').includes('mm^-2');

function orderedLevels(result: ResultFile): { def: ResultLevel; fine: ResultLevel[] } {
  const marked = result.levels.filter((l) => l.is_default);
  if (marked.length > 1) throw new Error(`${result.case_id}: ${marked.length} levels marked is_default`);
  const coarseToFine = result.levels.filter((l) => typeof l.h_mm === 'number').sort((a, b) => b.h_mm! - a.h_mm!);
  return { def: marked[0] ?? coarseToFine[0] ?? result.levels[0], fine: coarseToFine };
}

/** q(h) = q* + A h^p from three levels; null when the sequence is not monotone (oscillating or flat). */
export function richardson(h: number[], v: number[]): { value: number; p: number } | null {
  const [h1, h2, h3] = h.slice(-3), [v1, v2, v3] = v.slice(-3);
  const d1 = v1 - v2, d2 = v2 - v3;
  if (d2 === 0 || d1 / d2 <= 1) return null;
  const r12 = h1 / h2, r23 = h2 / h3;
  if (Math.abs(r12 - r23) > GENERIC_LIMITS.richardson_ratio_tolerance * r12) return null; // needs a constant refinement ratio
  const p = Math.log(d1 / d2) / Math.log(r23);
  return { value: v3 - d2 / (r23 ** p - 1), p };
}

function scalarRows(name: string, label: string, expected: number, rel: boolean, band: Band, get: (l: ResultLevel) => number | null,
  levels: { def: ResultLevel; fine: ResultLevel[] }, extraUncertainty = 0): Row {
  const err = (x: number) => (rel ? Math.abs(x - expected) / Math.abs(expected) : Math.abs(x - expected));
  const defaultTolerance = rel ? band.default_rel : band.default_abs, convergedTolerance = rel ? band.converged_rel : band.converged_abs;
  if (defaultTolerance === undefined || convergedTolerance === undefined) {
    // A band with no tolerance of this kind would grade against 0 and fail every non-exact answer.
    return { quantity: name, label, expected, got: null, error: null, band: Number.NaN, verdict: 'missing',
      note: `band has no ${rel ? 'relative' : 'absolute'} tolerance for this quantity: ungradable until a new case id adds a band_override` };
  }
  const bDef = Math.max(defaultTolerance, extraUncertainty);
  const bConv = Math.max(convergedTolerance, extraUncertainty);
  const got = get(levels.def);
  if (got === null || !Number.isFinite(got)) return { quantity: name, label, expected, got: null, error: null, band: bDef, verdict: 'missing' };
  const row: Row = { quantity: name, label, expected, got, error: err(got), band: bDef, verdict: judge(err(got), bDef) };
  const seq = levels.fine.map((l) => ({ h: l.h_mm!, v: get(l) })).filter((s): s is { h: number; v: number } => s.v !== null && Number.isFinite(s.v));
  if (seq.length >= 3) {
    const ext = richardson(seq.map((s) => s.h), seq.map((s) => s.v));
    const conv = ext ? ext.value : seq[seq.length - 1].v;
    row.converged = { value: conv, error: err(conv), band: bConv, verdict: judge(err(conv), bConv) };
    if (!ext) row.note = 'no Richardson extrapolation (finest three levels not monotone or not at a constant ratio): finest level graded as converged';
  }
  if (seq.length >= 2 && band.order) {
    const [a, b] = seq.slice(-2);
    const e1 = err(a.v), e2 = err(b.v);
    if (e1 > 0 && e2 > 0 && a.h !== b.h) {
      const observed = Math.log(e1 / e2) / Math.log(a.h / b.h);
      // Errors at round-off or at the reference uncertainty carry no order information.
      const floor = Math.max(1e-12, extraUncertainty) * (rel ? 1 : Math.abs(expected) || 1);
      if (e2 > GENERIC_LIMITS.order_floor_factor * floor) {
        const [lo, hi] = band.order;
        row.order = { observed, window: band.order, verdict: observed >= lo && observed <= hi ? 'pass' : observed >= lo - GENERIC_LIMITS.order_close_margin && observed <= hi + GENERIC_LIMITS.order_close_margin ? 'close' : 'fail' };
      }
    }
  }
  return row;
}

const num = (x: unknown): number | null => (typeof x === 'number' ? x : null);

function spectrumRows(c: RefCase, q: RefQuantity, band: Band, levels: { def: ResultLevel; fine: ResultLevel[] }): Row[] {
  const sq = isSquared(q);
  const descending = q.order === 'descending beta';
  const zeroCut = nullSpaceCut(q);
  const pick = (l: ResultLevel, i: number): number | null => {
    const raw = l.values[q.name];
    if (!Array.isArray(raw)) return null;
    // The same zero cut as the completeness count, so null-space eigenvalues left in the list do not shift the modes.
    const sorted = (raw as unknown[]).filter((x): x is number => typeof x === 'number' && x > zeroCut).sort((a, b) => (descending ? b - a : a - b));
    const v = sorted[i + (q.skip_lowest ?? 0)];
    return v === undefined ? null : sq ? Math.sqrt(v) : v;
  };
  const rows = q.values!.map((rv, i) => {
    const exp = rv.value as number;
    return scalarRows(q.name, `${i + 1}: ${rv.label ?? ''}`, sq ? Math.sqrt(exp) : exp, true, band, (l) => pick(l, i), levels,
      rv.uncertainty_rel ? (sq ? rv.uncertainty_rel / 2 : rv.uncertainty_rel) : 0);
  });
  rows.push(...completenessRows(c, q, levels.def));
  return rows;
}


/** Eigenvalues below 1e-6 of the smallest listed mode count as the discrete gradient null space. */
const nullSpaceCut = (q: RefQuantity) => GENERIC_LIMITS.null_space_fraction * Math.min(...q.values!.map((v) => v.value as number));

/** Spurious-mode test: the solver must find exactly the listed number of modes below the case's bound. */
function completenessRows(c: RefCase, q: RefQuantity, def: ResultLevel): Row[] {
  if (!c.spurious_check || !c.complete_below) return [];
  const raw = def.values[q.name];
  if (!Array.isArray(raw)) return [];
  const cb = c.complete_below;
  if (q.name.startsWith('beta_spectrum')) {
    // Every propagating mode at the stated frequency, no more.
    const count = q.values!.length;
    const got = (raw as number[]).filter((x) => x > 0).length;
    return [{ quantity: q.name, label: 'propagating mode count', expected: count, got, error: Math.abs(got - count), band: 0, verdict: got === count ? 'pass' : 'fail' }];
  }
  const bound = num(cb.f_GHz) ?? num(cb.kc2_per_mm2) ?? num(cb.lambda_per_mm2);
  const countKey = q.name.startsWith('te_') ? 'count_te' : q.name.startsWith('union_') ? 'count_union' : q.name.startsWith('tm_') ? undefined : 'count';
  const count = countKey ? num(cb[countKey]) : null;
  if (bound === null || count === null) return [];
  const zeroCut = nullSpaceCut(q);
  const got = (raw as number[]).filter((x) => x > zeroCut && x < bound).length;
  const rows: Row[] = [{ quantity: q.name, label: `mode count below ${bound}`, expected: count, got, error: Math.abs(got - count), band: 0, verdict: got === count ? 'pass' : 'fail' }];
  if (def.zero_eigenvalues?.length) {
    const maxZero = Math.max(...def.zero_eigenvalues.map(Math.abs));
    rows.push({ quantity: q.name, label: 'null space below 1e-6 of first mode', expected: zeroCut, got: maxZero, error: maxZero, band: zeroCut, verdict: maxZero <= zeroCut ? 'pass' : 'fail' });
  }
  return rows;
}

const cAbs = (z: C) => Math.hypot(z[0], z[1]);
const cArgDeg = (z: C) => (Math.atan2(z[1], z[0]) * 180) / Math.PI;
const wrapDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const refC = (x: unknown): C => (Array.isArray(x) ? (x as C) : ((x as { value: C }).value));

function sParamRows(q: RefQuantity, band: Band, levels: { def: ResultLevel; fine: ResultLevel[] }): Row[] {
  const rows: Row[] = [];
  const at = (l: ResultLevel, f: number) => ((l.values[q.name] as Record<string, unknown>[] | undefined) ?? []).find((r) => Math.abs((r.f_GHz as number) - f) < 1e-9);
  for (const r of q.rows!) {
    const f = r.f_GHz as number;
    const s11 = refC(r.S11), s21 = refC(r.S21);
    for (const [key, ref] of [['S11', s11], ['S21', s21], ['S22', s11], ['S12', s21]] as const) {
      rows.push(scalarRows(q.name, `${f} GHz |${key}|`, cAbs(ref), false, band, (l) => { const g = at(l, f)?.[key]; return Array.isArray(g) ? cAbs(g as C) : null; }, levels));
    }
    // Phase of S21 (convention-dependent: e^{+j omega t}).
    // Phase band grows with electrical length (signed off by J, amendment 2): max(fixed degrees, relative band x length).
    const lengthDeg = typeof r.electrical_length_deg === 'number' ? Math.abs(r.electrical_length_deg) : 0;
    const phaseBand: Band = {
      default_abs: Math.max(band.default_phase_deg ?? 0, (band.default_phase_rel ?? 0) * lengthDeg),
      converged_abs: Math.max(band.converged_phase_deg ?? 0, (band.converged_phase_rel ?? 0) * lengthDeg),
      order: band.order,
    };
    rows.push(scalarRows(q.name, `${f} GHz arg S21 (deg)`, 0, false, phaseBand, (l) => { const g = at(l, f)?.S21; return Array.isArray(g) ? wrapDeg(cArgDeg(g as C) - cArgDeg(s21)) : null; }, levels));
    if (cAbs(s11) === 0 && band.matched_floor_db !== undefined) {
      const g = at(levels.def, f)?.S11;
      const db = Array.isArray(g) ? 20 * Math.log10(Math.max(cAbs(g as C), 1e-30)) : null;
      rows.push({ quantity: q.name, label: `${f} GHz |S11| dB (matched)`, expected: band.matched_floor_db, got: db, error: db, band: band.matched_floor_db,
        verdict: db === null ? 'missing' : db <= band.matched_floor_db ? 'pass' : db <= band.matched_floor_db + GENERIC_LIMITS.matched_close_db ? 'close' : 'fail' });
    }
  }
  return rows;
}

function rcsRows(q: RefQuantity, band: Band, levels: { def: ResultLevel; fine: ResultLevel[] }): Row[] {
  const rows: Row[] = [];
  for (const r of q.rows!) {
    for (const key of ['sigma_back_over_pi_a2', 'sigma_total_over_pi_a2']) {
      const exp = (r[key] as { value: number }).value;
      const at = (l: ResultLevel) => {
        const row = ((l.values[q.name] as Record<string, unknown>[] | undefined) ?? []).find((x) => x.sphere === r.sphere && Math.abs((x.ka as number) - (r.ka as number)) < 1e-9);
        return row ? num(row[key]) : null;
      };
      rows.push(scalarRows(q.name, `${r.sphere} ka ${r.ka} ${key}`, exp, true, band, at, levels));
    }
  }
  return rows;
}

function manufacturedRows(q: RefQuantity, band: Band, result: ResultFile, def: ResultLevel): Row[] {
  if (q.name === 'patch_test') {
    const got = num(def.values.patch_test_rel_error);
    const b = band.patch_test_rel;
    if (b === undefined) throw new Error('patch test graded under a band with no patch_test_rel');
    return [{ quantity: q.name, label: 'constant field reproduced', expected: 0, got, error: got, band: b, verdict: got === null ? 'missing' : got <= b ? 'pass' : 'fail' }];
  }
  const expected = (result.element_order ?? 1) >= 2 ? q.expected_second_order_nedelec! : q.expected_lowest_order_nedelec!;
  const tol = band.order_tolerance;
  if (tol === undefined) throw new Error(`${q.name}: manufactured case graded under a band with no order_tolerance`);
  return ['2d', '3d'].map((dim) => {
    const got = num(def.values[`${q.name}_${dim}`]);
    const err = got === null ? null : Math.abs(got - expected);
    return { quantity: q.name, label: dim, expected, got, error: err, band: tol, verdict: err === null ? 'missing' : judge(err, tol) } as Row;
  });
}

/**
 * Physics checks on driven results with full 2x2 S rows: passivity, reciprocity and, when
 * `unitarityLimit` is a number (lossless case), lossless unitarity |S^H S - I|.
 */
export function sMatrixChecks(rows: Record<string, unknown>[], unitarityLimit: number | null): Row[] {
  const names: [string, string, number][] = [['passivity', 'sigma_max(S) - 1', GENERIC_LIMITS.passivity], ['reciprocity', 'max |S12 - S21|', GENERIC_LIMITS.reciprocity]];
  if (unitarityLimit !== null) names.push(['unitarity', 'max |S^H S - I|', unitarityLimit]);
  const matrices = rows.map((r) => [[r.S11, r.S12], [r.S21, r.S22]] as C[][]);
  if (!matrices.length || matrices.some((s) => s.flat().some((z) => !Array.isArray(z)))) {
    // A check over no complete 2x2 matrix proves nothing.
    return names.map(([quantity, label, band]) => ({ quantity, label, expected: 0, got: null, error: null, band, verdict: 'missing', note: 'needs S11, S12, S21 and S22 on every row' }));
  }
  let worstSigma = 0, worstRecip = 0, worstUnit = 0;
  for (const s of matrices) {
    // S^H S, 2x2 Hermitian; its largest eigenvalue is sigma_max^2.
    const g = [0, 1].map((i) => [0, 1].map((j) => {
      let re = 0, im = 0;
      for (let k = 0; k < 2; k++) { const [ar, ai] = s[k][i], [br, bi] = s[k][j]; re += ar * br + ai * bi; im += ar * bi - ai * br; }
      return [re, im] as C;
    }));
    const tr = g[0][0][0] + g[1][1][0], det = g[0][0][0] * g[1][1][0] - (g[0][1][0] ** 2 + g[0][1][1] ** 2);
    const lmax = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    worstSigma = Math.max(worstSigma, Math.sqrt(lmax));
    worstRecip = Math.max(worstRecip, Math.hypot(s[0][1][0] - s[1][0][0], s[0][1][1] - s[1][0][1]));
    worstUnit = Math.max(worstUnit, Math.abs(g[0][0][0] - 1), Math.abs(g[1][1][0] - 1), Math.hypot(...g[0][1]));
  }
  const got = [worstSigma - 1, worstRecip, worstUnit];
  return names.map(([quantity, label, band], i) => {
    const error = Math.max(0, got[i]);
    return { quantity, label, expected: 0, got: got[i], error, band, verdict: error <= band ? 'pass' : 'fail' };
  });
}

export function gradeCase(ref: RefCase, bands: Record<string, Band>, result: ResultFile | undefined): CaseGrade {
  if (!result) return { case_id: ref.id, solver: '-', verdict: 'missing', rows: [] };
  if (result.case_id !== ref.id) throw new Error(`result for ${result.case_id} graded against ${ref.id}`);
  if (!result.levels.length) throw new Error(`${ref.id}: result has no levels`);
  const levels = orderedLevels(result);
  const rows: Row[] = [];
  for (const q of ref.quantities) {
    const listed = bands[q.band_override ?? ref.band];
    if (!listed) throw new Error(`${ref.id}: unknown band ${q.band_override ?? ref.band}`);
    const band = (result.element_order ?? 1) >= 2 && listed.order_second_order ? { ...listed, order: listed.order_second_order } : listed;
    if (ref.kind === 'manufactured') rows.push(...manufacturedRows(q, band, result, levels.def));
    else if (q.kind === 'spectrum') rows.push(...spectrumRows(ref, q, band, levels));
    else if (q.name === 's_parameters') {
      rows.push(...sParamRows(q, band, levels));
      const got = levels.def.values[q.name];
      const sRows = Array.isArray(got) ? (got as Record<string, unknown>[]) : [];
      if (ref.lossless !== true) rows.push(...sMatrixChecks(sRows, null));
      else if (!result.port_modes) {
        // The unitarity limit depends on the port model (amendment 3), so a result must say which it used.
        rows.push(...sMatrixChecks(sRows, null));
        rows.push({ quantity: 'unitarity', label: 'max |S^H S - I|', expected: 0, got: null, error: null, band: 0, verdict: 'missing', note: "result must state port_modes: 'discrete' or 'analytic'" });
      } else {
        const limit = result.port_modes === 'discrete' ? band.unitarity_discrete_ports : band.unitarity_analytic_ports;
        if (limit === undefined) throw new Error(`${ref.id}: band has no unitarity limit for ${result.port_modes} ports`);
        rows.push(...sMatrixChecks(sRows, limit));
      }
    } else if (q.name === 'rcs') rows.push(...rcsRows(q, band, levels));
    else if (typeof q.value === 'number') rows.push(scalarRows(q.name, '', q.value, true, band, (l) => num(l.values[q.name]), levels, q.uncertainty_rel ?? 0));
    else throw new Error(`${ref.id}: cannot grade quantity ${q.name}`);
  }
  return { case_id: ref.id, solver: result.solver, verdict: worst(rows.map(rowVerdict)), rows };
}
