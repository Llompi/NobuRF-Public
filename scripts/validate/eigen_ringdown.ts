/**
 * Independent cross-check of the finite-element eigenmode solver (src/fem)
 * by FDTD ring-down on NobuRF's own CPU engine (src/verify/cavity_ringdown.ts).
 *
 *   npx tsx scripts/validate/eigen_ringdown.ts [--fem-finest]
 *     -> docs/validation/data/eigenmode_ringdown.json
 *     -> docs/validation/eigenmode-ringdown.md
 *
 * The cavity is a closed PEC box of 22.86 x 10.16 x 30 mm (the WR-90
 * cross-section, 30 mm long). For each mode the script reports:
 *   exact  the continuum resonance: c/2 sqrt((m/a)^2 + (n/b)^2 + (p/d)^2)
 *          for the empty box; for the box with a dielectric board on its
 *          floor, the root of the transverse resonance condition of the
 *          LSE/LSM modes (slabModes below), which is exact for a layered box.
 *   yee    the exact discrete resonance of the Yee lattice on a uniform
 *          mesh, from its dispersion relation with the engine's real dt:
 *          (2 / c dt)^2 sin^2(w dt / 2) = sum_i (2 / h_i)^2 sin^2(k_i h_i / 2).
 *   fdtd   the ring-down of CpuFdtd, harmonic-inverted (matrix pencil).
 *   fem    solveEigenmodes on the same node lines.
 *
 * What to expect. The Yee scheme is the edge element with its mass matrix
 * lumped onto the diagonal: on a uniform mesh it reads low, and the FDTD
 * ring-down must reproduce the Yee prediction to the precision of the
 * harmonic inversion and of float32 fields. The finite element with its
 * consistent mass reads high. Both converge to exact at second order. On a
 * graded mesh or with a dielectric layer there is no closed-form discrete
 * prediction; there FDTD and FEM should agree with the exact value, and with
 * each other, to their discretisation error. No tolerance here is a pass or
 * fail: every number is reported as it comes out.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { C0 } from '../../src/engine/config';
import { uniformLines, type MeshLines } from '../../src/shared/mesh_lines';
import { BOX_FACES, cellId, layoutOf, pecWalls, uniformTensor, type BrickModel } from '../../src/fem/brick3d';
import { solveEigenmodes } from '../../src/fem/eigenmode';
import { ringDownCavity, type CavitySpec } from '../../src/verify/cavity_ringdown';
import type { DampedSinusoid } from '../../src/verify/ringdown';

const BOX_MM = { a: 22.86, b: 10.16, d: 30 };
/** Distinct resonances reported per case (the TE111/TM111 pair of the empty box counts once). */
const MODES_REPORTED = 8;
/** Board on the floor (y = 0) of the dielectric case: one 2 mm cell thick at h = 2, so every mesh has a line on its top face. */
const BOARD = { epsR: 2.2, thicknessMm: BOX_MM.b / 5 };
/** Ring-down record and analysis band. 20 ns is about 165 periods of the lowest mode. */
const RING_DOWN = { durationSec: 20e-9, passHz: 18e9, stopHz: 21e9 };
/** A pencil mode counts as seen when its amplitude is at least this fraction of the strongest (below it: noise poles). */
const SEEN_AMPLITUDE = 1e-3;
const NOMINAL_H_MM = [2, 1, 0.5];
/**
 * FEM runs on meshes down to this nominal cell by default. At 0.5 mm the
 * box has 156,000 unknowns and the sparse direct factorization plus
 * shift-invert Arnoldi take about 13 minutes on one CPU core (3.7 GB), per
 * case, past the script's 10-minute budget; --fem-finest adds it.
 */
const FEM_FINEST_DEFAULT_MM = 1;

const C0_MM_PER_S = C0 * 1e3;

interface ReferenceMode {
  label: string;
  exactGHz: number;
  multiplicity: number;
  /** Mode indices of the empty box, for the Yee prediction. */
  indices?: [number, number, number];
}

/* ------------------------------------------------------------------ references */

/** Resonances of the empty box below upToGHz, one entry per (m, n, p), with TE and TM counted together when all three are nonzero. */
function emptyBoxModes(upToGHz: number): ReferenceMode[] {
  const { a, b, d } = BOX_MM;
  const out: ReferenceMode[] = [];
  for (let m = 0; m < 8; m++) for (let n = 0; n < 8; n++) for (let p = 0; p < 8; p++) {
    const zeros = [m, n, p].filter((v) => v === 0).length;
    if (zeros >= 2) continue;
    const fGHz = (C0_MM_PER_S / 2) * Math.hypot(m / a, n / b, p / d) / 1e9;
    if (fGHz > upToGHz) continue;
    // Named with z (length d) as the axis: TE_mnp needs p >= 1, TM_mnp needs m, n >= 1, so with one index zero only one
    // exists (TM_mn0, or TE_m0p / TE_0np); with none zero, TE and TM are degenerate.
    const label = zeros === 0 ? `TE/TM${m}${n}${p}` : p === 0 ? `TM${m}${n}${p}` : `TE${m}${n}${p}`;
    out.push({ label, exactGHz: fGHz, multiplicity: zeros === 0 ? 2 : 1, indices: [m, n, p] });
  }
  return out.sort((x, y) => x.exactGHz - y.exactGHz);
}

/** sin(k L) / k and cos(k L) for k^2 = q, continued to imaginary k (q < 0) as sinh and cosh. */
function sinOverK(q: number, length: number): number {
  if (q > 0) return Math.sin(Math.sqrt(q) * length) / Math.sqrt(q);
  if (q < 0) return Math.sinh(Math.sqrt(-q) * length) / Math.sqrt(-q);
  return length;
}
function cosK(q: number, length: number): number {
  if (q > 0) return Math.cos(Math.sqrt(q) * length);
  if (q < 0) return Math.cosh(Math.sqrt(-q) * length);
  return 1;
}

/**
 * Resonances of the box with a board of eps_r and thickness t on its floor
 * (y from 0 to t), air above. Along x and z the fields stay sin/cos of
 * m pi x / a and p pi z / d, so k_t^2 = (m pi / a)^2 + (p pi / d)^2 and
 * k_y^2 = eps k0^2 - k_t^2 in each layer. Matching the tangential fields at
 * y = t (Harrington, Time-Harmonic Electromagnetic Fields, 4.7-4.8):
 *   LSE (TE to y, H_y potential, zero at both walls; H_y and dH_y/dy continuous):
 *     cos(k1 t) sin(k2 h2)/k2 + sin(k1 t)/k1 cos(k2 h2) = 0,           (m, p) not both 0
 *   LSM (TM to y, E_y potential, zero slope at both walls; eps E_y and dE_y/dy continuous):
 *     eps2 k1^2 sin(k1 t)/k1 cos(k2 h2) + eps1 k2^2 cos(k1 t) sin(k2 h2)/k2 = 0,   m, p >= 1
 * with h2 = b - t. Both are written with sin(kL)/k so they are entire in k^2
 * and have no poles or spurious roots at k = 0; roots are bracketed on a fine
 * frequency scan and bisected.
 */
function slabModes(epsR: number, thicknessMm: number, upToGHz: number): ReferenceMode[] {
  const { a, b, d } = BOX_MM;
  const h2 = b - thicknessMm;
  const out: ReferenceMode[] = [];
  const k0Of = (fGHz: number) => (2 * Math.PI * fGHz * 1e9) / C0_MM_PER_S;
  for (let m = 0; m < 8; m++) for (let p = 0; p < 8; p++) {
    if (m === 0 && p === 0) continue;
    const kt2 = (m * Math.PI / a) ** 2 + (p * Math.PI / d) ** 2;
    const families: Array<{ name: string; residual: (fGHz: number) => number }> = [{
      name: 'LSE',
      residual: (f) => {
        const [q1, q2] = [epsR * k0Of(f) ** 2 - kt2, k0Of(f) ** 2 - kt2];
        return cosK(q1, thicknessMm) * sinOverK(q2, h2) + sinOverK(q1, thicknessMm) * cosK(q2, h2);
      },
    }];
    if (m >= 1 && p >= 1) families.push({
      name: 'LSM',
      residual: (f) => {
        const [q1, q2] = [epsR * k0Of(f) ** 2 - kt2, k0Of(f) ** 2 - kt2];
        return q1 * sinOverK(q1, thicknessMm) * cosK(q2, h2) + epsR * q2 * cosK(q1, thicknessMm) * sinOverK(q2, h2);
      },
    });
    for (const { name, residual } of families) {
      let order = 0;
      const stepGHz = 1e-3;
      for (let f = stepGHz; f < upToGHz; f += stepGHz) {
        const [r0, r1] = [residual(f), residual(f + stepGHz)];
        if (r0 === 0 || Math.sign(r0) === Math.sign(r1)) continue;
        let [lo, hi] = [f, f + stepGHz];
        for (let it = 0; it < 80 && hi - lo > 1e-15 * hi; it++) {
          const mid = (lo + hi) / 2;
          if (Math.sign(residual(mid)) === Math.sign(r0)) lo = mid; else hi = mid;
        }
        out.push({ label: `${name} m${m} p${p} #${order++}`, exactGHz: (lo + hi) / 2, multiplicity: 1 });
      }
    }
  }
  return out.sort((x, y) => x.exactGHz - y.exactGHz);
}

/** The Yee lattice's own resonance of mode (m, n, p) on uniform per-axis cells, for the time step dt. */
function yeeResonanceGHz(indices: [number, number, number], cellMm: [number, number, number], dtSec: number): number {
  const counts = [BOX_MM.a, BOX_MM.b, BOX_MM.d].map((length, axis) => Math.round(length / cellMm[axis]));
  // k_i h_i = index pi / cells: the discrete sine modes of a PEC box are exact lattice eigenvectors.
  const spatial = indices.reduce((s, index, axis) => s + (2 / cellMm[axis]) ** 2 * Math.sin((index * Math.PI) / (2 * counts[axis])) ** 2, 0);
  const sinHalf = ((C0_MM_PER_S * dtSec) / 2) * Math.sqrt(spatial);
  return (2 / dtSec) * Math.asin(sinHalf) / (2 * Math.PI) / 1e9;
}

/* ------------------------------------------------------------------ meshes */

function uniformBox(nominalHmm: number): MeshLines {
  const lines = (length: number) => {
    const cells = Math.round(length / nominalHmm);
    return uniformLines(cells + 1, 0, length / cells);
  };
  return { x: lines(BOX_MM.a), y: lines(BOX_MM.b), z: lines(BOX_MM.d) };
}

/**
 * A smoothly graded axis of about `nominalHmm` cells: widths fall from
 * 1.4 to 0.6 times their mean along the axis (a cosine profile), then the
 * last cell repeats the one below it, as the FDTD engine requires
 * (cavity_ringdown.ts).
 */
function gradedLines(length: number, nominalHmm: number): Float64Array {
  const cells = Math.round(length / nominalHmm);
  const profile = Array.from({ length: cells }, (_, i) => 1 + 0.4 * Math.cos((Math.PI * Math.min(i, cells - 2)) / (cells - 2)));
  const scale = length / profile.reduce((s, w) => s + w, 0);
  const lines = new Float64Array(cells + 1);
  for (let i = 0; i < cells; i++) lines[i + 1] = lines[i] + profile[i] * scale;
  lines[cells] = length;
  return lines;
}

const emptyBox = () => 1;
const boardOnFloor = (_x: number, y: number) => (y < BOARD.thicknessMm ? BOARD.epsR : 1);

/* ------------------------------------------------------------------ solvers */

function femModel(spec: CavitySpec): BrickModel {
  const { mesh } = spec;
  const l = layoutOf(mesh);
  const eps = uniformTensor(l.cells, 1);
  for (let k = 0; k < l.nz - 1; k++) for (let j = 0; j < l.ny - 1; j++) for (let i = 0; i < l.nx - 1; i++) {
    const value = spec.relativePermittivity((mesh.x[i] + mesh.x[i + 1]) / 2, (mesh.y[j] + mesh.y[j + 1]) / 2, (mesh.z[k] + mesh.z[k + 1]) / 2);
    for (let axis = 0; axis < 3; axis++) eps.re[axis][cellId(l, i, j, k)] = value;
  }
  return { mesh, eps, nu: uniformTensor(l.cells, 1), pec: pecWalls(l, new Uint8Array(l.edges), BOX_FACES) };
}

interface ModeRow {
  label: string;
  multiplicity: number;
  exactGHz: number;
  yeeGHz: number | null;
  fdtdGHz: number | null;
  fdtdQ: number | null;
  /** FDTD pencil amplitude relative to the strongest mode. */
  fdtdRelativeAmplitude: number | null;
  /** One FEM frequency per member of the (possibly degenerate) reference. */
  femGHz: number[];
}

interface CaseResult {
  name: string;
  mesh: string;
  cells: [number, number, number];
  nominalHmm: number;
  dtSec: number;
  courant: number;
  steps: number;
  pencilOrder: number;
  /** Seen FDTD resonances below the cut halfway past the last reported reference; equals MODES_REPORTED when none is missed or extra. */
  fdtdSeenBelowCut: number;
  cutGHz: number;
  /** null when FEM was not run on this mesh (the finest, without --fem-finest). */
  femUnknowns: number | null;
  seconds: { fdtd: number; pencil: number; fem: number | null };
  modes: ModeRow[];
}

/**
 * The resonances the ring-down saw: pencil modes with a real share of the
 * amplitude, above the static part. A divergent initial E leaves a static
 * charge field (the lattice's zero-frequency gradient modes), which the
 * pencil reports near 0 Hz; no cavity mode lies below a tenth of the lowest.
 */
function seenResonances(modes: DampedSinusoid[], lowestGHz: number): DampedSinusoid[] {
  const strongest = Math.max(...modes.map((m) => m.rmsAmplitude));
  return modes.filter((m) => m.rmsAmplitude >= SEEN_AMPLITUDE * strongest && m.frequencyHz / 1e9 > 0.1 * lowestGHz);
}

const nearestTo = (modes: DampedSinusoid[], fGHz: number) =>
  modes.reduce((best, m) => (Math.abs(m.frequencyHz / 1e9 - fGHz) < Math.abs(best.frequencyHz / 1e9 - fGHz) ? m : best));

/**
 * Pairs each reference with an FDTD and a FEM resonance. Where the Yee
 * prediction exists (uniform empty box) the FDTD mode is the seen one
 * nearest it: the prediction is exact for the lattice, so this is an
 * identification, not a fit. Elsewhere both solvers are paired by order,
 * the k-th lowest with the k-th lowest reference: nearest-to-exact would
 * pair two references with one mode wherever the discretisation shift
 * exceeds the spacing (it does at h = 2 mm). A degenerate reference takes
 * one FDTD pole (the lattice keeps TE and TM of one (m, n, p) exactly
 * degenerate, so the pencil sees one frequency) and `multiplicity` FEM modes.
 */
function pairModes(wanted: ReferenceMode[], seen: DampedSinusoid[], femSorted: number[], yee: Array<number | null>) {
  let fdtdNext = 0;
  let femNext = 0;
  return wanted.map((ref, n) => {
    const fdtd = yee[n] !== null ? nearestTo(seen, yee[n]!) : (seen[fdtdNext++] ?? null);
    const fem = femSorted.slice(femNext, femNext + ref.multiplicity);
    femNext += ref.multiplicity;
    return { fdtd, fem };
  });
}

function runCase(name: string, spec: CavitySpec, nominalHmm: number, references: ReferenceMode[], meshKind: string, uniformCells: [number, number, number] | null): CaseResult {
  const withFem = nominalHmm >= FEM_FINEST_DEFAULT_MM || process.argv.includes('--fem-finest');
  const wanted = references.slice(0, MODES_REPORTED);
  const ring = ringDownCavity(spec, RING_DOWN);
  const strongest = Math.max(...ring.pencil.modes.map((m) => m.rmsAmplitude));
  const seen = seenResonances(ring.pencil.modes, wanted[0].exactGHz);
  const yee = wanted.map((ref) => (uniformCells && ref.indices ? yeeResonanceGHz(ref.indices, uniformCells, ring.dtSec) : null));

  const count = wanted.reduce((s, r) => s + r.multiplicity, 0);
  // Shift just below the lowest mode: shift-invert then returns the lowest `count` modes.
  const fem = withFem ? solveEigenmodes(femModel(spec), { count, nearGHz: 0.95 * wanted[0].exactGHz }) : null;
  const femSorted = fem ? fem.modes.map((m) => m.fGHz).sort((x, y) => x - y) : [];
  const pairs = pairModes(wanted, seen, femSorted, yee);

  const modes = wanted.map((ref, n): ModeRow => {
    const { fdtd: match, fem: femGHz } = pairs[n];
    return {
      label: ref.label,
      multiplicity: ref.multiplicity,
      exactGHz: ref.exactGHz,
      yeeGHz: yee[n],
      fdtdGHz: match ? match.frequencyHz / 1e9 : null,
      fdtdQ: match ? match.q : null,
      fdtdRelativeAmplitude: match ? match.rmsAmplitude / strongest : null,
      femGHz,
    };
  });
  // The order pairing is only sound if the ring-down saw exactly one resonance per distinct reference below the cut
  // halfway to the next reference; a different count means a missed or extra mode, and is reported.
  const cutGHz = (wanted[wanted.length - 1].exactGHz + references[MODES_REPORTED].exactGHz) / 2;
  const fdtdSeenBelowCut = seen.filter((m) => m.frequencyHz / 1e9 < cutGHz).length;
  const result: CaseResult = {
    name,
    mesh: meshKind,
    cells: ring.cells,
    nominalHmm,
    dtSec: ring.dtSec,
    courant: ring.courant,
    steps: ring.steps,
    pencilOrder: ring.pencil.order,
    fdtdSeenBelowCut,
    cutGHz,
    femUnknowns: fem?.unknowns ?? null,
    seconds: { fdtd: ring.seconds.fdtd, pencil: ring.seconds.analysis, fem: fem ? fem.seconds.assemble + fem.seconds.solve : null },
    modes,
  };
  console.log(`${name}: ${ring.cells.join('x')} cells, ${ring.steps} steps, pencil order ${ring.pencil.order}, ${fdtdSeenBelowCut} FDTD resonances below ${cutGHz.toFixed(2)} GHz, ${femSummary(result)}; ` +
    `${result.seconds.fdtd.toFixed(1)} s FDTD, ${result.seconds.pencil.toFixed(1)} s pencil`);
  for (const r of modes) {
    console.log(`  ${r.label.padEnd(16)} exact ${r.exactGHz.toFixed(6)}  yee ${r.yeeGHz?.toFixed(6) ?? '   -    '}  fdtd ${r.fdtdGHz?.toFixed(6) ?? 'missing'}  fem ${r.femGHz.map((f) => f.toFixed(6)).join(' / ')}`);
  }
  return result;
}

/* ------------------------------------------------------------------ report */

const femSummary = (c: CaseResult) => (c.femUnknowns === null ? 'FEM not run (pass --fem-finest)' : `FEM ${c.femUnknowns} unknowns in ${c.seconds.fem!.toFixed(1)} s`);

const ppm = (value: number, reference: number) => ((value - reference) / reference) * 1e6;
const fmtPpm = (value: number | null, reference: number) => (value === null ? 'n/a' : `${ppm(value, reference) >= 0 ? '+' : ''}${ppm(value, reference).toFixed(0)}`);
const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length;

function caseTable(c: CaseResult): string {
  const hasYee = c.modes.some((m) => m.yeeGHz !== null);
  const head = hasYee
    ? '| mode | exact GHz | Yee GHz | FDTD GHz | FEM GHz | Yee vs exact ppm | FDTD vs exact ppm | FEM vs exact ppm | FDTD vs Yee ppm | FDTD Q |\n|---|---|---|---|---|---|---|---|---|---|'
    : '| mode | exact GHz | FDTD GHz | FEM GHz | FDTD vs exact ppm | FEM vs exact ppm | FEM vs FDTD ppm | FDTD Q |\n|---|---|---|---|---|---|---|---|';
  const rows = c.modes.map((m) => {
    const fem = m.femGHz.length ? mean(m.femGHz) : null;
    const femText = m.femGHz.length ? m.femGHz.map((f) => f.toFixed(6)).join(' / ') : 'not run';
    const q = m.fdtdQ === null ? 'n/a' : Number.isFinite(m.fdtdQ) ? m.fdtdQ.toExponential(1) : 'inf';
    const fdtd = m.fdtdGHz?.toFixed(6) ?? 'not seen';
    if (hasYee) {
      return `| ${m.label} | ${m.exactGHz.toFixed(6)} | ${m.yeeGHz!.toFixed(6)} | ${fdtd} | ${femText} | ${fmtPpm(m.yeeGHz, m.exactGHz)} | ${fmtPpm(m.fdtdGHz, m.exactGHz)} | ${fmtPpm(fem, m.exactGHz)} | ${m.fdtdGHz === null ? 'n/a' : ppm(m.fdtdGHz, m.yeeGHz!).toFixed(2)} | ${q} |`;
    }
    return `| ${m.label} | ${m.exactGHz.toFixed(6)} | ${fdtd} | ${femText} | ${fmtPpm(m.fdtdGHz, m.exactGHz)} | ${fmtPpm(fem, m.exactGHz)} | ${fem === null || m.fdtdGHz === null ? 'n/a' : ppm(fem, m.fdtdGHz).toFixed(0)} | ${q} |`;
  });
  const cellsMm = `${c.cells.join(' x ')} cells`;
  return `### ${c.name}\n\n${cellsMm}, dt = ${(c.dtSec * 1e12).toFixed(4)} ps (Courant ${c.courant.toFixed(4)} on the smallest cell), ${c.steps} steps, ` +
    `pencil order ${c.pencilOrder}, ${c.fdtdSeenBelowCut} FDTD resonances seen below ${c.cutGHz.toFixed(2)} GHz (${MODES_REPORTED} expected), ${femSummary(c)}. Run time: FDTD ${c.seconds.fdtd.toFixed(1)} s, pencil ${c.seconds.pencil.toFixed(1)} s.\n\n${head}\n${rows.join('\n')}\n`;
}

/** Observed order between two meshes of nominal cells h1 > h2: log(e1 / e2) / log(h1 / h2), on signed relative errors. */
function observedOrder(e1: number, e2: number, h1: number, h2: number): number {
  return Math.log(Math.abs(e1 / e2)) / Math.log(h1 / h2);
}

function convergenceTable(title: string, series: CaseResult[]): string {
  const lines = [`### ${title}`, '', 'Observed order p = log(e_h / e_h/2) / log 2 from the signed relative errors against exact, per refinement (nominal h ratio 2; the cell counts are rounded per axis, so the true ratio is within 5 % of 2). Richardson extrapolation assumes p = 2: f_inf = (4 f_h/2 - f_h) / 3, from the two finest meshes.', '',
    '| mode | FDTD p (2->1) | FDTD p (1->0.5) | FEM p (2->1) | FEM p (1->0.5) | FDTD extrapolated vs exact ppm | FEM extrapolated vs exact ppm |', '|---|---|---|---|---|---|---|'];
  series[0].modes.forEach((m, n) => {
    const exact = m.exactGHz;
    const fd = series.map((c) => c.modes[n].fdtdGHz);
    const fe = series.map((c) => (c.modes[n].femGHz.length ? mean(c.modes[n].femGHz) : null));
    const err = (f: number | null) => (f === null ? null : (f - exact) / exact);
    const order = (x: Array<number | null>, i: number) => {
      const [e1, e2] = [err(x[i]), err(x[i + 1])];
      return e1 === null || e2 === null ? 'n/a' : observedOrder(e1, e2, NOMINAL_H_MM[i], NOMINAL_H_MM[i + 1]).toFixed(2);
    };
    const extrapolated = (x: Array<number | null>) => (x[1] === null || x[2] === null ? 'n/a' : fmtPpm((4 * x[2] - x[1]) / 3, exact));
    lines.push(`| ${m.label} | ${order(fd, 0)} | ${order(fd, 1)} | ${order(fe, 0)} | ${order(fe, 1)} | ${extrapolated(fd)} | ${extrapolated(fe)} |`);
  });
  return lines.join('\n') + '\n';
}

/** Facts read off the results, stated as counts, so the summary cannot drift from the tables. */
function observations(uniform: CaseResult[], graded: CaseResult, board: CaseResult[]): string[] {
  const out: string[] = [];
  const all = uniform.flatMap((c) => c.modes);
  const seen = all.filter((m) => m.fdtdGHz !== null);
  const maxFdtdVsYee = Math.max(...seen.map((m) => Math.abs(ppm(m.fdtdGHz!, m.yeeGHz!))));
  out.push(`Uniform meshes: FDTD ring-down matches the Yee dispersion prediction within ${maxFdtdVsYee.toFixed(2)} ppm over all ${seen.length} mode readings (${all.length - seen.length} not seen).`);
  const fdtdLow = seen.filter((m) => m.fdtdGHz! < m.exactGHz).length;
  const withFem = all.filter((m) => m.femGHz.length);
  const femHigh = withFem.filter((m) => m.femGHz.every((f) => f > m.exactGHz)).length;
  out.push(`Uniform meshes: FDTD reads below exact in ${fdtdLow} of ${seen.length} readings; FEM reads above exact in ${femHigh} of ${withFem.length}.`);
  const split = all.filter((m) => m.multiplicity === 2 && m.femGHz.length === 2).map((m) => Math.abs(ppm(m.femGHz[1], m.femGHz[0])));
  if (split.length) out.push(`The TE/TM degenerate pair stays degenerate in FEM to ${Math.max(...split).toExponential(1)} ppm.`);
  const gradedSeen = graded.modes.filter((m) => m.fdtdGHz !== null && m.femGHz.length);
  out.push(`Graded mesh: largest |FDTD - exact| ${Math.max(...gradedSeen.map((m) => Math.abs(ppm(m.fdtdGHz!, m.exactGHz)))).toFixed(0)} ppm, largest |FEM - exact| ${Math.max(...gradedSeen.map((m) => Math.abs(ppm(mean(m.femGHz), m.exactGHz)))).toFixed(0)} ppm.`);
  for (const c of board) {
    if (c.femUnknowns === null) continue;
    const both = c.modes.filter((m) => m.fdtdGHz !== null && m.femGHz.length);
    out.push(`${c.name}: largest |FDTD - exact| ${Math.max(...both.map((m) => Math.abs(ppm(m.fdtdGHz!, m.exactGHz)))).toFixed(0)} ppm, largest |FEM - exact| ${Math.max(...both.map((m) => Math.abs(ppm(mean(m.femGHz), m.exactGHz)))).toFixed(0)} ppm, largest |FEM - FDTD| ${Math.max(...both.map((m) => Math.abs(ppm(mean(m.femGHz), m.fdtdGHz!)))).toFixed(0)} ppm.`);
  }
  return out;
}

/* ------------------------------------------------------------------ main */

const started = performance.now();
const emptyReferences = emptyBoxModes(RING_DOWN.passHz / 1e9);
const boardReferences = slabModes(BOARD.epsR, BOARD.thicknessMm, RING_DOWN.passHz / 1e9);

// The layered solver with eps_r = 1 must give back the empty box: a check of slabModes itself, not of either solver.
const slabWithAir = slabModes(1, BOARD.thicknessMm, RING_DOWN.passHz / 1e9).slice(0, MODES_REPORTED);
const emptyExpanded = emptyReferences.flatMap((r) => Array<number>(r.multiplicity).fill(r.exactGHz)).slice(0, MODES_REPORTED);
slabWithAir.forEach((r, n) => {
  if (Math.abs(r.exactGHz - emptyExpanded[n]) > 1e-9 * emptyExpanded[n]) throw new Error(`slabModes with eps_r 1 gives ${r.exactGHz} GHz, empty box ${emptyExpanded[n]} GHz`);
});

const uniform = NOMINAL_H_MM.map((h) => {
  const mesh = uniformBox(h);
  const cells: [number, number, number] = [mesh.x[1] - mesh.x[0], mesh.y[1] - mesh.y[0], mesh.z[1] - mesh.z[0]];
  return runCase(`Empty box, uniform h = ${h} mm`, { mesh, relativePermittivity: emptyBox }, h, emptyReferences, 'uniform', cells);
});
const gradedMesh: MeshLines = { x: gradedLines(BOX_MM.a, 1), y: gradedLines(BOX_MM.b, 1), z: gradedLines(BOX_MM.d, 1) };
const graded = runCase('Empty box, graded mesh (~1 mm, cells 0.6 to 1.4 x mean)', { mesh: gradedMesh, relativePermittivity: emptyBox }, 1, emptyReferences, 'graded', null);
const board = NOMINAL_H_MM.map((h) => runCase(`Board eps_r ${BOARD.epsR}, ${BOARD.thicknessMm.toFixed(3)} mm on the floor, uniform h = ${h} mm`, { mesh: uniformBox(h), relativePermittivity: boardOnFloor }, h, boardReferences, 'uniform', null));
const totalSeconds = (performance.now() - started) / 1e3;

const OUT_DATA = new URL('../../docs/validation/data/', import.meta.url);
const OUT_DOC = new URL('../../docs/validation/', import.meta.url);
mkdirSync(OUT_DATA, { recursive: true });
writeFileSync(new URL('eigenmode_ringdown.json', OUT_DATA), JSON.stringify({
  box_mm: BOX_MM,
  board: BOARD,
  ring_down: RING_DOWN,
  seen_amplitude: SEEN_AMPLITUDE,
  total_seconds: totalSeconds,
  cases: [...uniform, graded, ...board],
}, null, 1));

const doc = `# Eigenmode cross-check: FEM against FDTD ring-down

Generated by \`npx tsx scripts/validate/eigen_ringdown.ts${process.argv.includes('--fem-finest') ? ' --fem-finest' : ''}\` (${(totalSeconds / 60).toFixed(0)} min on one CPU core; without \`--fem-finest\` FEM skips the 0.5 mm meshes and the run takes a few minutes); raw numbers in
[data/eigenmode_ringdown.json](data/eigenmode_ringdown.json). Do not edit the tables by hand.

## What is compared

A closed, lossless PEC box of ${BOX_MM.a} x ${BOX_MM.b} x ${BOX_MM.d} mm, its ${MODES_REPORTED} lowest distinct resonances, four ways:

- **exact**: the continuum answer. Empty box: c/2 sqrt((m/a)^2 + (n/b)^2 + (p/d)^2). Box with a board of
  eps_r ${BOARD.epsR}, ${BOARD.thicknessMm.toFixed(3)} mm thick, on its floor (y = 0): the roots of the LSE/LSM transverse
  resonance conditions, exact for a layered box (the script checks that they give back the empty box at eps_r 1).
- **Yee** (uniform meshes only): the exact resonance of the discrete Yee lattice, from its dispersion relation
  (2 / c dt)^2 sin^2(w dt / 2) = sum_i (2 / h_i)^2 sin^2(k_i h_i / 2), with k_i h_i = index pi / cells and the time step the engine uses.
- **FDTD**: NobuRF's CPU engine (\`CpuFdtd\`, the oracle for the GPU kernels), on the same node lines, no port, no source,
  no absorber. The field starts from two smooth asymmetric Gaussian blobs of E and rings for ${RING_DOWN.durationSec * 1e9} ns;
  six interior E edges are recorded every step, low-pass filtered (Kaiser FIR, ${RING_DOWN.passHz / 1e9} to ${RING_DOWN.stopHz / 1e9} GHz
  transition, 120 dB), decimated, and harmonic-inverted together by the matrix pencil (src/verify/ringdown.ts). A pencil
  mode counts as seen when its amplitude is at least ${SEEN_AMPLITUDE} of the strongest.
- **FEM**: \`solveEigenmodes\` (src/fem, Nedelec brick elements, consistent mass) on the same node lines and cells.

Each edge of the FDTD model takes the area-weighted mean eps_r of the cells around it, the rule rasterise.ts uses at a
layer interface; that is the diagonal ("lumped") version of the FEM mass matrix of the same cells.

Expected: on a uniform mesh FDTD (lumped mass) reads low and equals the Yee prediction to the precision of the
inversion and float32 fields; FEM (consistent mass) reads high; both converge to exact at second order. On the graded
mesh and with the board there is no discrete closed form; FDTD and FEM should each approach exact, and agree with
each other, to their discretisation error. No number here is a pass/fail threshold.

## Observations

${observations(uniform, graded, board).map((s) => `- ${s}`).join('\n')}

## Empty box, uniform meshes

ppm = (value - reference) / reference x 10^6. "FDTD vs Yee" is in ppm with two decimals: it measures the ring-down
and the inversion, not the discretisation. FEM lists both members of the degenerate TE/TM pair. The box is lossless,
so a finite FDTD Q is the floor of the inversion (float32 fields, a finite record), not a loss.

${uniform.map(caseTable).join('\n')}
${convergenceTable('Empty box: convergence', uniform)}
## Empty box, graded mesh

${caseTable(graded)}
## Board on the floor

Modes are named LSE/LSM (transverse electric / magnetic to y, the board normal), with m and p the half-wave counts
along x and z and #k the k-th root of that family. The FDTD count of resonances is taken below a cut placed on the
exact frequencies, so on a coarse mesh that reads a few percent low the next mode can fall under it.

${board.map(caseTable).join('\n')}
${convergenceTable('Board: convergence', board)}`;
writeFileSync(new URL('eigenmode-ringdown.md', OUT_DOC), doc);
console.log(`done in ${totalSeconds.toFixed(0)} s`);
