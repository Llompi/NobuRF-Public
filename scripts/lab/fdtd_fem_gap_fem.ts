/**
 * The FEM side of the FDTD / FEM gap on the workbench's default line template
 * (2.45 GHz, FR-4 1.6 mm): the workbench's own cut, then variants that change
 * one thing each (box size, the FDTD's finite board and ground, real copper,
 * Djordjevic-Sarkar values per frequency), with Z_PI, Z_VI and Z_PV, and
 * closed forms (Hammerstad-Jensen, Kirschning-Jansen) for scale.
 *   npx tsx scripts/lab/fdtd_fem_gap_fem.ts > out.json
 */
import { djordjevicSarkarExact, DS_DEFAULT_F_HIGH_HZ, DS_DEFAULT_F_LOW_HZ } from '../../src/engine/dispersion';
import { solveLineSection, type LineSection } from '../../src/fem/line_section';
import { crossSectionOfProject } from '../../src/fem/project_section';
import { newProject } from '../../src/workbench/new_project';

const F = [1.225, 2.45, 3.675];
const H = 1.6;
const EPS_R = 4.4;
const TAN = 0.02;
const project = newProject({ template: 'line', name: 'line', frequencyGHz: 2.45, substrate: 'FR-4', thicknessMm: H });
const W = Number.parseFloat(project.variables.line_w.value);

// Closed forms.
function hammerstadJensen(u: number, er: number) {
  const a = 1 + Math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) / 49 + Math.log(1 + (u / 18.1) ** 3) / 18.7;
  const b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053;
  const epsEff = (er + 1) / 2 + ((er - 1) / 2) * (1 + 10 / u) ** (-a * b);
  const fu = 6 + (2 * Math.PI - 6) * Math.exp(-((30.666 / u) ** 0.7528));
  const z01 = 60 * Math.log(fu / u + Math.sqrt(1 + 4 / u ** 2));
  return { epsEff, z0: z01 / Math.sqrt(epsEff) };
}
function kirschningJansen(u: number, er: number, e0: number, fGHz: number, hMm: number) {
  const fn = fGHz * hMm;
  const p1 = 0.27488 + (0.6315 + 0.525 / (1 + 0.0157 * fn) ** 20) * u - 0.065683 * Math.exp(-8.7513 * u);
  const p2 = 0.33622 * (1 - Math.exp(-0.03442 * er));
  const p3 = 0.0363 * Math.exp(-4.6 * u) * (1 - Math.exp(-((fn / 38.7) ** 4.97)));
  const p4 = 1 + 2.751 * (1 - Math.exp(-((er / 15.916) ** 8)));
  const p = p1 * p2 * ((0.1844 + p3 * p4) * fn) ** 1.5763;
  return er - (er - e0) / (1 + p);
}
const hj = hammerstadJensen(W / H, EPS_R);
const closed = { u: W / H, hjEpsEff: hj.epsEff, hjZ0: hj.z0, kj: F.map((f) => ({ f, epsEff: kirschningJansen(W / H, EPS_R, hj.epsEff, f, H) })) };

// Djordjevic-Sarkar values the 3D solve's material follows (resolve.ts / materials.ts: a loss tangent alone is D-S at loss_reference_ghz).
const ds = F.map((f) => {
  const [re, im] = djordjevicSarkarExact({ epsR: EPS_R, tanDelta: TAN, atHz: 2.45e9, fLowHz: DS_DEFAULT_F_LOW_HZ, fHighHz: DS_DEFAULT_F_HIGH_HZ }, f * 1e9);
  return { f, epsR: re, tanDelta: -im / re };
});

const mag = (c: [number, number] | null) => (c ? Math.hypot(c[0], c[1]) : NaN);
function solve(name: string, section: LineSection, perFrequency?: Array<{ epsR: number; tanDelta: number }>, refine = 0) {
  const rows = F.map((f, n) => {
    const s = perFrequency
      ? { ...section, dielectrics: section.dielectrics.map((d) => (d.epsR > 1 ? { ...d, epsR: perFrequency[n].epsR, tanDelta: perFrequency[n].tanDelta } : d)) }
      : section;
    const t0 = performance.now();
    const sol = solveLineSection(s, { frequenciesGHz: [f], count: 1, mesh: { refine } });
    const m = sol.modes[0];
    return { f, epsEff: m.epsEff, zPi: mag(m.zPiOhm), zVi: mag(m.zViOhm), zPv: mag(m.zPvOhm), alphaDbPerMm: m.attenuationDbPerMm, cells: sol.cells, ms: Math.round(performance.now() - t0) };
  });
  console.error(name, refine, rows.map((r) => `${r.f}: eps ${r.epsEff.toFixed(4)} Zpi ${r.zPi.toFixed(2)} Zvi ${r.zVi.toFixed(2)} Zpv ${r.zPv.toFixed(2)} (${r.ms} ms)`).join(' | '));
  return { name, refine, rows };
}

const cut = { at: [0, 0] as [number, number], along: 'y' as const };
const wb = crossSectionOfProject(project, cut);
const real = crossSectionOfProject(project, { ...cut, thickness: 'real' });

/** A strip over a ground and substrate `boardMm` wide (finite, as the 3D board) or the whole box, in a PEC box. */
function manual(boxW: number, airBelow: number, airAbove: number, boardMm: number | null): LineSection {
  const cx = boxW / 2;
  const [b0, b1] = boardMm === null ? [0, boxW] : [cx - boardMm / 2, cx + boardMm / 2];
  const z0 = boardMm === null ? 0 : airBelow;
  return {
    widthMm: boxW, heightMm: z0 + H + airAbove,
    dielectrics: [{ x0: b0, x1: b1, y0: z0, y1: z0 + H, epsR: EPS_R, tanDelta: TAN }],
    conductors: [
      { name: 'gnd', x0: b0, x1: b1, y0: z0, y1: z0, ground: true },
      { name: 'strip', x0: cx - W / 2, x1: cx + W / 2, y0: z0 + H, y1: z0 + H },
    ],
  };
}

const out: any = { W, H, closed, ds, workbenchSection: { widthMm: wb.section.widthMm, heightMm: wb.section.heightMm, notes: wb.notes }, runs: [] };
out.runs.push(solve('workbench cut (const 4.4/0.02)', wb.section, undefined, 0));
out.runs.push(solve('workbench cut (const 4.4/0.02)', wb.section, undefined, 1));
out.runs.push(solve('workbench cut, D-S per frequency', wb.section, ds, 0));
out.runs.push(solve('workbench cut, real 35 um copper', real.section, undefined, 0));
out.runs.push(solve('workbench cut, lossless (tan 0)', { ...wb.section, dielectrics: wb.section.dielectrics.map((d) => ({ ...d, tanDelta: 0 })) }, undefined, 0));
// Box size: the workbench box is 2 x 9.53 mm wide, 6 stack heights (9.6 mm) of air above, PEC all round.
for (const [bw, above] of [[19.06, 9.6], [19.06, 30], [60, 9.6], [60, 30], [100, 50]] as const) {
  out.runs.push(solve(`full-width substrate, box ${bw} x air ${above}`, manual(bw, 0, above, null), undefined, 0));
}
// The FDTD's finite board: 23 mm of ground and substrate, air 3 mm (2 cells) beside and below, 16.5 mm above inside the PML.
out.runs.push(solve('FDTD-like: 23 mm board, box 29 x (3 + 1.6 + 16.5)', manual(29, 3, 16.5, 23), undefined, 0));
out.runs.push(solve('FDTD-like: 23 mm board, box 60 x (10 + 1.6 + 30)', manual(60, 10, 30, 23), undefined, 0));
out.runs.push(solve('FDTD-like: 23 mm board, box 60 x (10 + 1.6 + 30), D-S per frequency', manual(60, 10, 30, 23), ds, 0));
out.runs.push(solve('FDTD-like: 23 mm board, box 60 x (10 + 1.6 + 30), lossless 4.4, refine 1', { ...manual(60, 10, 30, 23), dielectrics: manual(60, 10, 30, 23).dielectrics.map((d) => ({ ...d, tanDelta: 0 })) }, undefined, 1));
out.runs.push(solve('FDTD-like: 23 mm board, box 100 x (20 + 1.6 + 50)', manual(100, 20, 50, 23), undefined, 0));
out.runs.push(solve('big box 100 x 50, D-S per frequency', manual(100, 0, 50, null), ds, 0));
out.runs.push(solve('big box 100 x 50, refine 1', manual(100, 0, 50, null), undefined, 1));
console.log(JSON.stringify(out, null, 1));
