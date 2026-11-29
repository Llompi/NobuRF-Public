/**
 * Solid copper (stackup copper `solid: true`) against a 2D field solve.
 *
 * Pozar Ex. 3.7's 50 ohm line (W/h = 1 on 0.5 mm of eps_r 9.9, lossless),
 * its strip drawn as a sheet and as solids of 35, 100 and 200 um. A 20 mm
 * line between 10 mm feeds is solved and de-embedded; the kit's line
 * impedance (low-frequency limit) and effective permittivity at 2 GHz are
 * compared with the quasi-static values of the same cross-section from a
 * 2D Laplace solve of the strip with its real thickness
 * (wheeler_strip2d.ts stripCapacitance), which shares nothing with the FDTD
 * grid. At 2 GHz the line's dispersion is under 0.3 % (Kirschning-Jansen),
 * which the comparison states rather than corrects.
 *
 * pair: a tight edge-coupled pair on 0.2 mm of eps_r 4.4 (W 0.3 mm, gap
 * 0.15 mm, lossless), sheet and 35 um solid, lumped ports at the four line
 * ends: the differential and common-mode impedance along the middle of the
 * line from the mixed-mode TDR (differential.ts), against 2 Z_odd and
 * Z_even / 2 from the 2D solve of the pair.
 *
 * loss: the same line with copper strip and ground (5.8e7 S/m, smooth), the
 * strip a 35 um sheet and a 35 um solid: the kit's attenuation against
 * Wheeler's incremental-inductance loss of the real thick strip on a 2D
 * solve (wheelerConductorLoss), which the sheet's edge-loss factor was
 * derived to reproduce.
 *
 *   node --import tsx --import ./src/node/register_raw_imports.mjs scripts/validate/solid_copper.ts line|line-fine|pair|loss|reference|pair-reference [--cpu]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { C0 } from '../../src/engine/config';
import { analyseDifferential } from '../../src/engine/differential';
import { solveProjectText } from '../noburf';
import { deembeddedSolver, microstrip } from './microstrip_project';
import { surfaceResistanceOhm } from '../../src/engine/voxelize';
import { stripCapacitance, wheelerConductorLoss } from './wheeler_strip2d';

const DATA = 'docs/validation/data/solid_copper.json';
const ETA0 = 4e-7 * Math.PI * C0;
const SUB = { epsR: 9.9, hMm: 0.5 };
const W_MM = 0.5;
const FEED_MM = 10;
const LINE_MM = 20;
const MESH = { cell: 0.5, edge: 0.05, dielectricCells: 6 };

/**
 * Quasi-static Z0 and eps_eff of the strip in a grounded box W + 16 box h
 * wide (8 box h either side) and 10 box h tall, on `fineMm` cells at the
 * strip. Box 8 (64 h either side, 80 h tall) stands for open space: box 4
 * is within 0.07 % of it (box_halved in the data).
 */
function reference(thicknessMm: number, box: number, fineMm = 0.005) {
  const s = { widthMm: W_MM, thicknessMm, heightMm: SUB.hMm, boxWidthMm: W_MM + 16 * box * SUB.hMm, boxHeightMm: 10 * box * SUB.hMm };
  const [air, filled] = [stripCapacitance(s, 1, fineMm), stripCapacitance(s, SUB.epsR, fineMm)];
  return { z0Ohm: ETA0 / Math.sqrt(air * filled), epsEff: filled / air };
}

/** reference at box 8 on 0.005 and 0.0025 mm cells, extrapolated to zero cell (first order, as observed: reference_convergence). */
function referenceLimit(thicknessMm: number) {
  const [coarse, fine] = [reference(thicknessMm, 8), reference(thicknessMm, 8, 0.0025)];
  return { z0Ohm: 2 * fine.z0Ohm - coarse.z0Ohm, epsEff: 2 * fine.epsEff - coarse.epsEff };
}

const round = (x: number, digits = 5) => Number(x.toPrecision(digits));

function existing(key: string): unknown {
  try {
    return JSON.parse(readFileSync(DATA, 'utf8'))[key];
  } catch {
    return undefined;
  }
}

function record(key: string, value: unknown) {
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(readFileSync(DATA, 'utf8'));
  } catch {
    // first case
  }
  all[key] = value;
  writeFileSync(DATA, `${JSON.stringify(all, null, 2)}\n`);
}

async function line(useGpu: boolean, key: string, edgeMm: number, thicknesses: Array<number | null>) {
  const solve = deembeddedSolver(useGpu);
  const rows: unknown[] = [];
  for (const t of thicknesses) {
    const top = t === null ? {} : { thickness: `${t} mm`, solid: true };
    const name = t === null ? 'solid-copper-sheet' : `solid-copper-${t * 1000}um`;
    const project = microstrip(name, SUB, [[-LINE_MM / 2 - FEED_MM, -W_MM / 2, LINE_MM / 2 + FEED_MM, W_MM / 2]], FEED_MM, [1, 8, 71], { ...MESH, edge: edgeMm }, top);
    const dut = await solve(project);
    const p = dut.ports[0];
    const m2 = dut.s.fGHz.findIndex((f) => Math.abs(f - 2) < 1e-6);
    const ref = referenceLimit(t ?? 0);
    const [box8, smaller] = [reference(t ?? 0, 8), reference(t ?? 0, 4)];
    const row = {
      copper: t === null ? 'sheet' : `solid ${t} mm`, edge_cell_mm: edgeMm,
      z_line_ohm: round(p.zLineOhm), eps_eff_2ghz: p.epsEff[m2] === null ? null : round(p.epsEff[m2]!),
      reference: { z0_ohm: round(ref.z0Ohm), eps_eff: round(ref.epsEff), cell_0_005: { z0_ohm: round(box8.z0Ohm), eps_eff: round(box8.epsEff) }, box_halved_cell_0_005: { z0_ohm: round(smaller.z0Ohm), eps_eff: round(smaller.epsEff) } },
      z_error_pct: round((p.zLineOhm / ref.z0Ohm - 1) * 100, 3),
      eps_error_pct: p.epsEff[m2] === null ? null : round((p.epsEff[m2]! / ref.epsEff - 1) * 100, 3),
      steps: dut.steps, warnings: dut.warnings,
    };
    console.log('RESULT', JSON.stringify(row));
    rows.push(row);
  }
  const kept = ((existing(key) as { rows?: Array<{ copper: string; edge_cell_mm: number }> } | undefined)?.rows ?? [])
    .filter((old) => old.edge_cell_mm === edgeMm && !rows.some((row) => (row as { copper: string }).copper === old.copper));
  const order = (row: unknown) => { const c = (row as { copper: string }).copper; return c === 'sheet' ? 0 : parseFloat(c.slice(6)); };
  rows.splice(0, rows.length, ...[...kept, ...rows].sort((a, b) => order(a) - order(b)));
  record(key, { what: `Pozar Ex. 3.7 line (W/h = 1, 0.5 mm alumina eps_r 9.9, lossless, PEC strip) on ${edgeMm} mm edge cells, sheet and solid strips, against a 2D Laplace solve of the same cross-section (box 8, extrapolated to zero cell)`, rows });
}

const PAIR = { widthMm: 0.3, gapMm: 0.15, hMm: 0.2, epsR: 4.4, lengthMm: 15 };

function pairProject(thicknessMm: number | null) {
  const mm = (v: number) => `${v} mm`;
  const rect = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => [mm(x), mm(y)]);
  const { widthMm: w, gapMm: g, lengthMm: l } = PAIR;
  const xc = (g + w) / 2;
  const board = rect(-3, -l / 2, 3, l / 2);
  const port = (id: string, x: number, y: number) => ({ id, x: mm(x), y: mm(y), between: ['gnd', 'top'], reference_impedance_ohm: 50 });
  return {
    noburf_project: 1,
    name: thicknessMm === null ? 'solid-copper-pair-sheet' : `solid-copper-pair-${thicknessMm * 1000}um`,
    variables: {},
    materials: { substrate: { eps_r: PAIR.epsR, tan_delta: 0 } },
    stackup: [
      { type: 'copper', name: 'gnd', material: 'pec' },
      { type: 'dielectric', name: 'core', material: 'substrate', thickness: mm(PAIR.hMm) },
      { type: 'copper', name: 'top', material: 'pec', ...(thicknessMm === null ? {} : { thickness: mm(thicknessMm), solid: true }) },
    ],
    board: { outline: board },
    geometry: { gnd: [{ id: 'ground', op: 'add', polygon: board }], top: [{ id: 'p', op: 'add', polygon: rect(-xc - w / 2, -l / 2, -xc + w / 2, l / 2) }, { id: 'n', op: 'add', polygon: rect(xc - w / 2, -l / 2, xc + w / 2, l / 2) }] },
    ports: [port('p1', -xc, -l / 2), port('n1', xc, -l / 2), port('p2', -xc, l / 2), port('n2', xc, l / 2)],
    boundaries: Object.fromEntries(['x_min', 'x_max', 'y_min', 'y_max', 'z_min', 'z_max'].map((f) => [f, { type: 'pml', cells: 8 }])),
    mesh: { cell: '0.5 mm', air_margin_cells: { xy: 4, below: 3, above: 8 }, graded: { edge_cell: '0.05 mm', dielectric_cells: 4, max_growth: 1.3 } },
    analysis: { f_min_ghz: 0.1, f_max_ghz: 20, n_freq: 201, loss_reference_ghz: 5, stop: { energy_decay_db: 60, max_steps: 400000 } },
    outputs: { zin_at_ghz: [], differential_pairs: [{ id: 'D1', positive: 'p1', negative: 'n1' }, { id: 'D2', positive: 'p2', negative: 'n2' }] },
  };
}

/** 2 Z_odd and Z_even / 2 of the pair from the 2D solve: box 8 (as the line), cells at the strips 0.005 and 0.0025 mm, extrapolated. */
function pairReference(thicknessMm: number) {
  const box = { widthMm: PAIR.widthMm, thicknessMm, heightMm: PAIR.hMm, boxWidthMm: 2 * PAIR.widthMm + PAIR.gapMm + 16 * 8 * PAIR.hMm, boxHeightMm: 10 * 8 * PAIR.hMm };
  const mode = (odd: boolean, fineMm: number) => {
    const q = (eps: number) => stripCapacitance({ ...box, pair: { gapMm: PAIR.gapMm, odd } }, eps, fineMm);
    return ETA0 / Math.sqrt(q(1) * q(PAIR.epsR));
  };
  const limit = (odd: boolean) => 2 * mode(odd, 0.0025) - mode(odd, 0.005);
  return { differentialOhm: 2 * limit(true), commonOhm: limit(false) / 2 };
}

async function pair(useGpu: boolean) {
  const rows: unknown[] = [];
  for (const t of [null, 0.035]) {
    const solved = await solveProjectText(JSON.stringify(pairProject(t)), `pair ${t ?? 'sheet'}`, useGpu, true);
    const report = analyseDifferential(solved.scattering!, [50, 50, 50, 50], [{ id: 'D1', positive: 0, negative: 1 }, { id: 'D2', positive: 2, negative: 3 }]);
    const end = report.ends[0];
    const { differentialOhm, commonOhm } = pairReference(t ?? 0);
    const [zOdd, zEven] = [differentialOhm / 2, 2 * commonOhm];
    const row = {
      copper: t === null ? 'sheet' : `solid ${t} mm`,
      differential_ohm: end.lineDifferentialOhm && round(end.lineDifferentialOhm.median), common_ohm: end.lineCommonOhm && round(end.lineCommonOhm.median),
      reference: { differential_ohm: round(2 * zOdd), common_ohm: round(zEven / 2) },
      differential_error_pct: end.lineDifferentialOhm && round((end.lineDifferentialOhm.median / (2 * zOdd) - 1) * 100, 3),
      common_error_pct: end.lineCommonOhm && round((end.lineCommonOhm.median / (zEven / 2) - 1) * 100, 3),
      steps: solved.steps, energy_decay_db: round(solved.energyDecayDb, 3), warnings: solved.warnings,
    };
    console.log('RESULT', JSON.stringify(row));
    rows.push(row);
  }
  record('pair', { what: 'edge-coupled pair (W 0.3 mm, gap 0.15 mm, 0.2 mm of eps_r 4.4, lossless, PEC), sheet and 35 um solid: line impedances from the mixed-mode TDR against the 2D solve', rows });
}

async function loss(useGpu: boolean) {
  const solve = deembeddedSolver(useGpu);
  const t = 0.035;
  const sigma = 5.8e7;
  const wheeler = wheelerConductorLoss({ widthMm: W_MM, thicknessMm: t, heightMm: SUB.hMm, boxWidthMm: W_MM + 16 * 8 * SUB.hMm, boxHeightMm: 10 * 8 * SUB.hMm }, SUB.epsR);
  const rows: unknown[] = [];
  for (const solid of [false, true]) {
    const top = { material: 'copper', thickness: `${t} mm`, ...(solid ? { solid: true } : {}) };
    const project = microstrip(solid ? 'solid-copper-loss-solid' : 'solid-copper-loss-sheet', SUB, [[-LINE_MM / 2 - FEED_MM, -W_MM / 2, LINE_MM / 2 + FEED_MM, W_MM / 2]], FEED_MM, [1, 8, 71], MESH, top, { material: 'copper' });
    const dut = await solve(project);
    const p = dut.ports[0];
    const at = (fGHz: number) => {
      const m = dut.s.fGHz.findIndex((f) => Math.abs(f - fGHz) < 1e-6);
      const reference = (8.686 * wheeler.alphaPerOhm * surfaceResistanceOhm(sigma, fGHz * 1e9)) / 1000;
      const got = p.lossDbPerMm[m];
      return { f_ghz: fGHz, db_per_mm: got === null ? null : round(got), wheeler_db_per_mm: round(reference), error_pct: got === null ? null : round((got / reference - 1) * 100, 3) };
    };
    const row = { copper: solid ? `solid ${t} mm` : `sheet, thickness ${t} mm`, z_line_ohm: round(p.zLineOhm), at: [2, 4, 6].map(at), steps: dut.steps, warnings: dut.warnings };
    console.log('RESULT', JSON.stringify(row));
    rows.push(row);
  }
  record('loss', { what: 'the line with copper strip and ground (smooth, 5.8e7 S/m), 35 um sheet and solid strip: conductor attenuation against Wheeler on a 2D solve of the thick strip', wheeler: { z0_ohm: round(wheeler.z0Ohm), alpha_np_per_m_per_ohm: round(wheeler.alphaPerOhm) }, rows });
}

/** How far the 2D solve's 0.005 mm cells are from its limit: halved, and extrapolated (first order, as observed). */
function referenceConvergence() {
  const rows = [0, 0.035, 0.1, 0.2].map((t) => {
    const [coarse, fine, limit] = [reference(t, 8), reference(t, 8, 0.0025), referenceLimit(t)];
    const row = {
      thickness_mm: t, cell_0_005: { z0_ohm: round(coarse.z0Ohm), eps_eff: round(coarse.epsEff) }, cell_0_0025: { z0_ohm: round(fine.z0Ohm), eps_eff: round(fine.epsEff) },
      extrapolated: { z0_ohm: round(limit.z0Ohm), eps_eff: round(limit.epsEff) },
    };
    console.log('RESULT', JSON.stringify(row));
    return row;
  });
  record('reference_convergence', { what: 'the 2D reference of the line on 0.005 mm and 0.0025 mm cells at the strip, and its first-order extrapolation', rows });
}

/** The pair's reference alone, so it can be checked without the FDTD runs. */
function pairReferenceOnly() {
  const rows = [0, 0.035].map((t) => ({ thickness_mm: t, ...Object.fromEntries(Object.entries(pairReference(t)).map(([k, v]) => [k, round(v)])) }));
  rows.forEach((row) => console.log('RESULT', JSON.stringify(row)));
  record('pair_reference', { what: 'the pair\'s 2D reference (box 8, cells at the strips 0.005 and 0.0025 mm, extrapolated)', rows });
}

async function main() {
  const useGpu = !process.argv.includes('--cpu');
  const args = process.argv.slice(2);
  // --only=0.1,0.2 (mm; 0 is the sheet) resumes a line run: the other rows are kept from the data file.
  const only = args.find((a) => a.startsWith('--only='))?.slice(7).split(',').map(Number);
  const lineCases = [null, 0.035, 0.1, 0.2].filter((t) => !only || only.includes(t ?? 0));
  if (args.includes('line')) await line(useGpu, 'line', MESH.edge, lineCases);
  // Half the edge cell: a first-order edge error halves, a converged result stays.
  if (args.includes('line-fine')) await line(useGpu, 'line_fine', MESH.edge / 2, [null, 0.1]);
  if (args.includes('pair')) await pair(useGpu);
  if (args.includes('loss')) await loss(useGpu);
  if (args.includes('reference')) referenceConvergence();
  if (args.includes('pair-reference')) pairReferenceOnly();
}

main().then(() => process.exit(0), (e) => {
  console.error(e);
  process.exit(1);
});
