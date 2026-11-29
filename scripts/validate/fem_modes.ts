/**
 * Validation of the 2D finite-element port-mode solver (src/fem/line_section.ts)
 * against independent references (fem_references.ts): exact waveguide and
 * stripline results, an exact transcendental slab-loaded guide, an
 * independent finite-difference Laplace solve for boxed microstrip, and the
 * Kirschning-Jansen dispersion fit (a comparison, not an exact reference).
 *
 * Each case is solved at mesh refine 0 and 1 (every cell size halved). The
 * table gives the reference, both FEM values, the refine-1 error and the
 * observed convergence |err0| / |err1| (about 2^p for order p; 4 for a
 * second-order quantity). References are never tuned to the solver.
 *
 *   npx tsx scripts/validate/fem_modes.ts [--quick]
 *
 * --quick skips refine 1 and uses a coarser Laplace reference.
 * Writes docs/validation/data/fem_modes.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { solveLineSection, type LineSection, type LineSolution } from '../../src/fem/line_section';
import {
  boxedMicrostripLaplace, centredSlabGuideBeta, cohnStriplineZ0, microstripDispersion, rectWaveguideSpectrum,
  slabLoadedGuideBeta, temDielectricAttenuationDbPerMm, type BoxedMicrostrip, type LaplaceResult,
} from './fem_references';

const QUICK = process.argv.includes('--quick');
const REFINES = QUICK ? [0] : [0, 1];
const LAPLACE_FINES = QUICK ? [0.02, 0.01, 0.005] : [0.01, 0.005, 0.0025];

type Mode = LineSolution['modes'][number];

interface Quantity {
  quantity: string;
  reference: number;
  /** 'exact': an exact or converged-numerical reference; 'comparison': a fitted or approximate one. */
  kind: 'exact' | 'comparison';
  /** Reference's own uncertainty (absolute), when it has one. */
  referenceUncertainty?: number;
  /** Pull the value out of the solution's modes at one frequency. */
  pick: (modes: Mode[]) => number;
  note?: string;
}

interface Case {
  name: string;
  section: LineSection;
  frequencyGHz: number;
  count?: number;
  mesh?: { fineMm?: number; maxMm?: number; growth?: number };
  quantities: Quantity[];
}

interface Row {
  case: string;
  quantity: string;
  kind: 'exact' | 'comparison';
  reference: number;
  referenceUncertainty?: number;
  fem: Array<number | null>;
  errorPct: Array<number | null>;
  convergenceRatio: number | null;
  note?: string;
}

interface Run { case: string; refine: number; seconds: number; unknowns?: number; cells?: { x: number; y: number }; error?: string; betas?: number[] }

// --------------------------------------------------------------------------- geometry

const WR90 = { a: 22.86, b: 10.16 };
const hollow = (dielectrics: LineSection['dielectrics'] = []): LineSection => ({ widthMm: WR90.a, heightMm: WR90.b, dielectrics, conductors: [] });

function stripline(w: number, b: number, epsR: number, tanDelta = 0): LineSection {
  const width = 10 * b;
  return {
    widthMm: width, heightMm: b,
    dielectrics: [{ x0: 0, y0: 0, x1: width, y1: b, epsR, tanDelta }],
    conductors: [{ name: 'strip', x0: (width - w) / 2, x1: (width + w) / 2, y0: b / 2, y1: b / 2 }],
  };
}

function microstrip(m: BoxedMicrostrip): LineSection {
  const pair = m.gapMm !== undefined;
  const x0 = pair ? (m.boxWidthMm - 2 * m.widthMm - m.gapMm!) / 2 : (m.boxWidthMm - m.widthMm) / 2;
  const h = m.substrateMm;
  const conductors = pair
    ? [
      { name: 'left', x0, x1: x0 + m.widthMm, y0: h, y1: h },
      { name: 'right', x0: x0 + m.widthMm + m.gapMm!, x1: x0 + 2 * m.widthMm + m.gapMm!, y0: h, y1: h },
    ]
    : [{ name: 'strip', x0, x1: x0 + m.widthMm, y0: h, y1: h }];
  return { widthMm: m.boxWidthMm, heightMm: m.boxHeightMm, dielectrics: [{ x0: 0, y0: 0, x1: m.boxWidthMm, y1: h, epsR: m.epsR }], conductors };
}

// --------------------------------------------------------------------------- mode pickers

const betaOf = (index: number) => (modes: Mode[]) => {
  if (modes.length <= index) throw new Error(`only ${modes.length} modes returned`);
  return modes[index].betaPerMm[0];
};
/**
 * The quasi-TEM mode of a strip: the one carrying the most strip current per
 * watt (smallest |Z_PI|). Box and surface-wave modes carry little. This choice
 * uses the solution only, never the reference.
 */
const quasiTem = (modes: Mode[], parity?: 'even' | 'odd'): Mode => {
  // A strip's quasi-TEM mode is slower than light in vacuum (eps_eff > 1); this drops evanescent box modes.
  const candidates = modes.filter((m) => m.zPiOhm && m.epsEff > 1 && (!parity || m.parity === parity));
  if (!candidates.length) throw new Error(`no ${parity ?? 'strip'} mode among ${modes.length}`);
  return candidates.reduce((best, m) => (Math.abs(m.zPiOhm![0]) < Math.abs(best.zPiOhm![0]) ? m : best));
};
const re = (c: [number, number] | null) => (c ? c[0] : NaN);

function lineQuantities(z0: number, epsEff: number, kind: 'exact' | 'comparison', parity?: 'even' | 'odd', unc?: { z0: number; eps: number }): Quantity[] {
  const suffix = parity ? ` (${parity})` : '';
  return [
    { quantity: `eps_eff${suffix}`, reference: epsEff, kind, referenceUncertainty: unc?.eps, pick: (ms) => quasiTem(ms, parity).epsEff },
    { quantity: `Z_PI${suffix} ohm`, reference: z0, kind, referenceUncertainty: unc?.z0, pick: (ms) => re(quasiTem(ms, parity).zPiOhm) },
    { quantity: `Z_PV${suffix} ohm`, reference: z0, kind, referenceUncertainty: unc?.z0, pick: (ms) => re(quasiTem(ms, parity).zPvOhm) },
    { quantity: `Z_VI${suffix} ohm`, reference: z0, kind, referenceUncertainty: unc?.z0, pick: (ms) => re(quasiTem(ms, parity).zViOhm) },
  ];
}

// --------------------------------------------------------------------------- cases

function buildCases(): Case[] {
  const cases: Case[] = [];

  // (a) Hollow WR-90: pair FEM modes (largest beta first) with the analytic spectrum.
  const wg = (f: number, names: string[], count: number) => {
    const spectrum = rectWaveguideSpectrum(WR90.a, WR90.b, f);
    cases.push({
      name: `WR-90 ${f} GHz`, section: hollow(), frequencyGHz: f, count,
      quantities: names.map((n) => {
        const index = spectrum.findIndex((m) => m.name === n);
        if (index < 0) throw new Error(`${n} is not propagating at ${f} GHz`);
        return { quantity: `beta ${n} rad/mm`, reference: spectrum[index].betaPerMm, kind: 'exact' as const, pick: betaOf(index), note: `mode ${index + 1} of ${spectrum.length} propagating` };
      }),
    });
  };
  wg(8, ['TE10'], 1);
  wg(10, ['TE10'], 1);
  wg(12, ['TE10'], 1);
  wg(15, ['TE10', 'TE20', 'TE01'], 3);
  wg(16, ['TE20', 'TE01'], 3);
  // TE11 and TM11 are degenerate: both FEM modes compared with the same beta.
  wg(18, ['TE11', 'TM11'], 5);

  // (b) Slab-loaded WR-90.
  const er = 2.55;
  cases.push({
    name: 'WR-90 + slab eps 2.55, x in [0, a/2], 10 GHz', frequencyGHz: 10, count: 1,
    section: hollow([{ x0: 0, y0: 0, x1: WR90.a / 2, y1: WR90.b, epsR: er }]),
    quantities: [{ quantity: 'beta LSE10 rad/mm', reference: slabLoadedGuideBeta(WR90.a, WR90.a / 2, er, 10), kind: 'exact', pick: betaOf(0) }],
  });
  cases.push({
    name: 'WR-90 + centred slab eps 2.55, width a/2, 10 GHz', frequencyGHz: 10, count: 1,
    section: hollow([{ x0: WR90.a / 4, y0: 0, x1: (3 * WR90.a) / 4, y1: WR90.b, epsR: er }]),
    quantities: [{ quantity: 'beta LSE10 rad/mm', reference: centredSlabGuideBeta(WR90.a, WR90.a / 2, er, 10), kind: 'exact', pick: betaOf(0) }],
  });

  // (c) Stripline b = 2 mm, eps 2.2.
  for (const w of [0.5, 1, 2]) {
    cases.push({
      name: `stripline W ${w}, b 2, eps 2.2, 1 GHz`, section: stripline(w, 2, 2.2), frequencyGHz: 1,
      quantities: [
        ...lineQuantities(cohnStriplineZ0(w, 2, 2.2), 2.2, 'exact'),
        (() => {
          // Cross-check of the Cohn reference itself: FD Laplace of the same finite box, all air, scaled by 1/sqrt(eps_r).
          const lap = laplace({ widthMm: w, substrateMm: 1, epsR: 1, boxWidthMm: 20, boxHeightMm: 2 }, 'single');
          const z = lap.z0Ohm / Math.sqrt(2.2);
          return { quantity: 'Z_PI ohm vs FD Laplace (boxed)', reference: z, kind: 'exact' as const, referenceUncertainty: lap.z0Uncertainty / Math.sqrt(2.2), pick: (ms: Mode[]) => re(quasiTem(ms).zPiOhm), note: `FD Laplace of the 20 x 2 mm box; Cohn (infinite width) ${cohnStriplineZ0(w, 2, 2.2).toFixed(4)} ohm` };
        })(),
      ],
    });
  }
  const att = temDielectricAttenuationDbPerMm(2.2, 0.002, 1);
  cases.push({
    name: 'stripline W 1, b 2, eps 2.2, tan_d 0.002, 1 GHz', section: stripline(1, 2, 2.2, 0.002), frequencyGHz: 1,
    quantities: [
      { quantity: 'alpha_d dB/mm', reference: att.exact, kind: 'exact', pick: (ms) => quasiTem(ms).attenuationDbPerMm },
      { quantity: 'eps_eff', reference: 2.2, kind: 'exact', pick: (ms) => quasiTem(ms).epsEff },
      { quantity: 'Z_PI ohm', reference: cohnStriplineZ0(1, 2, 2.2), kind: 'exact', pick: (ms) => re(quasiTem(ms).zPiOhm), note: 'lossy: Re Z' },
    ],
  });

  // (f) Microstrip FR-4, boxed: the Laplace reference uses the same box.
  const h = 1.6;
  for (const w of [3.0, 0.5]) {
    const m: BoxedMicrostrip = { widthMm: w, substrateMm: h, epsR: 4.4, boxWidthMm: 20 * h + w, boxHeightMm: 12 * h };
    const lap = laplace(m, 'single');
    cases.push({
      name: `microstrip W ${w}, h 1.6, FR-4, 0.1 GHz`, section: microstrip(m), frequencyGHz: 0.1,
      quantities: lineQuantities(lap.z0Ohm, lap.epsEff, 'exact', undefined, { z0: lap.z0Uncertainty, eps: lap.epsEffUncertainty }),
    });
    for (const f of [1, 5, 10, 20]) {
      const kj = microstripDispersion(w, h, 4.4, lap.epsEff, f);
      cases.push({
        name: `microstrip W ${w}, h 1.6, FR-4, ${f} GHz`, section: microstrip(m), frequencyGHz: f, count: f >= 5 ? 3 : 1,
        quantities: [{
          quantity: 'eps_eff vs Kirschning-Jansen', reference: kj.kjFromStatic, kind: 'comparison', pick: (ms) => quasiTem(ms).epsEff,
          note: `KJ dispersing the boxed Laplace static value (KJ with Hammerstad-Jensen static: ${kj.kjFromHammerstad.toFixed(4)}); open-line fit, ~0.6 %${f * h > 13 ? `; f h = ${(f * h).toFixed(0)} GHz mm is outside KJ's validated range` : ''}`,
        }],
      });
    }
  }
  const pair: BoxedMicrostrip = { widthMm: 1, gapMm: 0.5, substrateMm: h, epsR: 4.4, boxWidthMm: 20 * h + 2.5, boxHeightMm: 12 * h };
  const even = laplace(pair, 'even');
  const odd = laplace(pair, 'odd');
  cases.push({
    name: 'coupled microstrip W 1, gap 0.5, h 1.6, FR-4, 0.1 GHz', section: microstrip(pair), frequencyGHz: 0.1, count: 2,
    quantities: [
      ...lineQuantities(even.z0Ohm, even.epsEff, 'exact', 'even', { z0: even.z0Uncertainty, eps: even.epsEffUncertainty }),
      ...lineQuantities(odd.z0Ohm, odd.epsEff, 'exact', 'odd', { z0: odd.z0Uncertainty, eps: odd.epsEffUncertainty }),
    ],
  });
  return cases;
}

const laplaceLog: Array<{ geometry: BoxedMicrostrip; mode: string; result: LaplaceResult; seconds: number }> = [];
function laplace(m: BoxedMicrostrip, mode: 'single' | 'even' | 'odd'): LaplaceResult {
  const t0 = performance.now();
  const result = boxedMicrostripLaplace(m, mode, LAPLACE_FINES);
  laplaceLog.push({ geometry: m, mode, result, seconds: (performance.now() - t0) / 1000 });
  return result;
}

// --------------------------------------------------------------------------- run

function main() {
  const tRef = performance.now();
  const cases = buildCases();
  console.error(`references ready in ${((performance.now() - tRef) / 1000).toFixed(1)} s`);
  const rows: Row[] = [];
  const runs: Run[] = [];
  for (const c of cases) {
    const values: Array<Array<number | null>> = c.quantities.map(() => []);
    for (const refine of REFINES) {
      const t0 = performance.now();
      const run: Run = { case: c.name, refine, seconds: 0 };
      try {
        const sol = solveLineSection(c.section, { frequenciesGHz: [c.frequencyGHz], count: c.count, mesh: { ...c.mesh, refine } });
        run.unknowns = sol.unknowns;
        run.cells = sol.cells;
        run.betas = sol.modes.map((m) => m.betaPerMm[0]);
        c.quantities.forEach((q, k) => {
          try { values[k].push(q.pick(sol.modes)); } catch (e) { values[k].push(null); run.error = (run.error ? run.error + '; ' : '') + (e as Error).message; }
        });
      } catch (e) {
        run.error = (e as Error).message;
        c.quantities.forEach((_, k) => values[k].push(null));
      }
      run.seconds = (performance.now() - t0) / 1000;
      runs.push(run);
      console.error(`${c.name} refine ${refine}: ${run.seconds.toFixed(1)} s, ${run.unknowns ?? '-'} unknowns${run.error ? `, ERROR ${run.error}` : ''}`);
    }
    c.quantities.forEach((q, k) => {
      const fem = values[k];
      const errorPct = fem.map((v) => (v === null || !Number.isFinite(v) ? null : (100 * (v - q.reference)) / q.reference));
      const [e0, e1] = errorPct;
      rows.push({
        case: c.name, quantity: q.quantity, kind: q.kind, reference: q.reference, referenceUncertainty: q.referenceUncertainty,
        fem, errorPct, convergenceRatio: e0 != null && e1 != null && e1 !== 0 ? Math.abs(e0) / Math.abs(e1) : null, note: q.note,
      });
    });
  }

  const fmt = (v: number | null | undefined, d = 5) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : Math.abs(v) < 1e-3 && v !== 0 ? v.toExponential(4) : v.toPrecision(d + 1));
  const last = (r: Row) => [...r.errorPct].reverse().find((e) => e !== null) ?? null;
  const lines = [
    `| case | quantity | kind | reference | FEM (refine 0) | FEM (refine 1) | error % (finest) | convergence |err0/err1| |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...rows.map((r) => `| ${r.case} | ${r.quantity} | ${r.kind} | ${fmt(r.reference)}${r.referenceUncertainty ? ` ± ${fmt(r.referenceUncertainty, 1)}` : ''} | ${fmt(r.fem[0])} | ${fmt(r.fem[1])} | ${last(r) === null ? '—' : last(r)!.toFixed(3)} | ${r.convergenceRatio === null ? '—' : r.convergenceRatio.toFixed(2)} |`),
  ];
  const timeLines = [
    '',
    `| case | refine | unknowns | cells | seconds | error |`,
    `| --- | --- | --- | --- | --- | --- |`,
    ...runs.map((r) => `| ${r.case} | ${r.refine} | ${r.unknowns ?? '—'} | ${r.cells ? `${r.cells.x} x ${r.cells.y}` : '—'} | ${r.seconds.toFixed(1)} | ${r.error ?? ''} |`),
  ];
  console.log(lines.join('\n'));
  console.log(timeLines.join('\n'));
  const notes = rows.filter((r) => r.note).map((r) => `- ${r.case}, ${r.quantity}: ${r.note}`);
  if (notes.length) console.log(['', 'Notes:', ...notes].join('\n'));

  const here = dirname(fileURLToPath(import.meta.url));
  const out = resolve(here, '../../docs/validation/data/fem_modes.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({
    generated: new Date().toISOString(), quick: QUICK, refines: REFINES, laplaceFinesMm: LAPLACE_FINES,
    rows, runs, laplace: laplaceLog,
  }, null, 2) + '\n');
  console.error(`wrote ${out}`);
}

main();
