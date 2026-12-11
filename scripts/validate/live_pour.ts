/**
 * Full-solver reference for NobuRF Live's "ground pour near the patch" estimate
 * (src/live/physics/pour.ts). Each case is a probe-fed rectangular patch with a
 * grounded copper pour on the patch's own layer, held `gap` back from the patch,
 * stitched to the ground plane by via fences 1 mm behind its inner edge (a pour
 * without stitching floats and is a different circuit). The case list was fixed
 * before the estimate was compared with it; nothing here is fitted. The substrate
 * has FR-4's loss (tan delta 0.02) so the ring-down, and the CPU run, stay short.
 *
 *   npx tsx scripts/validate/live_pour.ts [case-id ...]    (default: all cases)
 *
 * Writes docs/validation/data/live_pour.json: per case the lowest Re(Z_in) peak
 * (parabola through its three samples), solved on the CPU reference.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { solveProjectText } from '../noburf';

export interface PourCase {
  id: string;
  /** Patch along x (resonant length), along y, substrate height, mm. */
  lMm: number; wMm: number; hMm: number; epsR: number;
  /** Probe distance from the x = -L/2 radiating edge, mm (on the centerline). */
  feedXMm: number;
  /** Gap from patch to pour, mm; null = no pour. */
  gapMm: number | null;
  /** Which patch edges the pour faces: all four, or only the two non-radiating ones (y = +-W/2). */
  sides: 'ring' | 'non-radiating' | 'radiating';
  band: [number, number];
  /** Via fence pitch, mm (default VIA_PITCH_MM): a finer fence leaks less field into the pour's own substrate. */
  pitchMm?: number;
  /** Graded mesh's finest cell at copper edges, mm (default 0.35). */
  edgeCellMm?: number;
}

/** Pour width beyond the largest gap and board size are fixed per family, so only the gap changes in a sweep. */
export const POUR_MM = 10;
export const TAN_DELTA = 0.02;
export const MAX_GAP_MM = 8;
const VIA_BACK_MM = 1;
const VIA_PITCH_MM = 3;

const demo = { lMm: 29, wMm: 38, hMm: 1.6, epsR: 4.4, feedXMm: 8.1, band: [1.9, 2.8] as [number, number] };
// A shorter patch on the same board (higher frequency, so a little thicker in wavelengths): added after the thick
// family showed the cost estimate holds only on thin boards, to see how far "thin" reaches. Fixed before solving.
const short = { lMm: 26.5, wMm: 38, hMm: 1.6, epsR: 4.4, feedXMm: 7.4, band: [2.1, 3.0] as [number, number] };
const thick = { lMm: 19.5, wMm: 29.5, hMm: 3.175, epsR: 2.33, feedXMm: 1.5, band: [3.6, 5.2] as [number, number] };

export const CASES: PourCase[] = [
  ...[null, 8, 4, 2, 1, 0.5].map((g) => ({ id: `demo-${g ?? 'none'}`, ...demo, gapMm: g, sides: 'ring' as const })),
  { id: 'demo-sides-1', ...demo, gapMm: 1, sides: 'non-radiating' },
  // Added after the 0.5 mm ring result (the estimate pulls half as far): copper facing the radiating edges only,
  // to split the ring's pull into its end and side parts.
  { id: 'demo-ends-0.5', ...demo, gapMm: 0.5, sides: 'radiating' },
  ...[null, 6, 3, 1.5].map((g) => ({ id: `thick-${g ?? 'none'}`, ...thick, gapMm: g, sides: 'ring' as const })),
  // Added after the first results (Q rose with the pour far more than its stored energy explains): does the field
  // leaking through the 3 mm fence into the substrate under the pour account for it? Same cases, a 1 mm fence.
  ...[2, 0.5].map((g) => ({ id: `demo-${g}-fence1`, ...demo, gapMm: g, sides: 'ring' as const, pitchMm: 1 })),
  ...[null, 1, 0.5].map((g) => ({ id: `short-${g ?? 'none'}`, ...short, gapMm: g, sides: 'ring' as const })),
  // And is the 0.5 mm gap (under two edge cells wide) resolved? Same case and its no-pour base on a 0.15 mm edge cell.
  ...[null, 0.5].map((g) => ({ id: `demo-${g ?? 'none'}-fine`, ...demo, gapMm: g, sides: 'ring' as const, edgeCellMm: 0.15 })),
];

const mm = (v: number) => `${v.toFixed(4)} mm`;
const rect = (x0: number, y0: number, x1: number, y1: number) => [[mm(x0), mm(y0)], [mm(x1), mm(y0)], [mm(x1), mm(y1)], [mm(x0), mm(y1)]];

export function pourProject(c: PourCase): object {
  const bx = c.lMm / 2 + MAX_GAP_MM + POUR_MM, by = c.wMm / 2 + MAX_GAP_MM + POUR_MM;
  const top: object[] = [];
  const vias: object[] = [];
  if (c.gapMm !== null) {
    const g = c.gapMm;
    if (c.sides === 'ring') {
      top.push({ id: 'pour', op: 'add', polygon: rect(-bx, -by, bx, by) });
      top.push({ id: 'keepout', op: 'cut', polygon: rect(-c.lMm / 2 - g, -c.wMm / 2 - g, c.lMm / 2 + g, c.wMm / 2 + g) });
    } else if (c.sides === 'non-radiating') {
      top.push({ id: 'pour_lo', op: 'add', polygon: rect(-bx, -by, bx, -c.wMm / 2 - g) });
      top.push({ id: 'pour_hi', op: 'add', polygon: rect(-bx, c.wMm / 2 + g, bx, by) });
    } else {
      top.push({ id: 'pour_l', op: 'add', polygon: rect(-bx, -by, -c.lMm / 2 - g, by) });
      top.push({ id: 'pour_r', op: 'add', polygon: rect(c.lMm / 2 + g, -by, bx, by) });
    }
    const vx = c.lMm / 2 + g + VIA_BACK_MM, vy = c.wMm / 2 + g + VIA_BACK_MM;
    const fence = (id: string, x0: number, y0: number, x1: number, y1: number) =>
      vias.push({ id, x: mm(x0), y: mm(y0), to: [mm(x1), mm(y1)], pitch: mm(c.pitchMm ?? VIA_PITCH_MM), drill: '0.4 mm', between: ['gnd', 'top'] });
    if (c.sides !== 'radiating') {
      fence('fence_lo', -vx, -vy, vx, -vy);
      fence('fence_hi', -vx, vy, vx, vy);
    }
    if (c.sides !== 'non-radiating') {
      const p = c.pitchMm ?? VIA_PITCH_MM;
      const inset = c.sides === 'ring' ? p : 0;
      fence('fence_l', -vx, -vy + inset, -vx, vy - inset);
      fence('fence_r', vx, -vy + inset, vx, vy - inset);
    }
  }
  top.push({ id: 'patch', op: 'add', polygon: rect(-c.lMm / 2, -c.wMm / 2, c.lMm / 2, c.wMm / 2) });
  const f0 = (c.band[0] + c.band[1]) / 2;
  return {
    noburf_project: 1,
    name: `live-pour-${c.id}`,
    variables: {},
    materials: { substrate: { eps_r: c.epsR, tan_delta: TAN_DELTA } },
    stackup: [
      { type: 'copper', name: 'gnd', material: 'pec' },
      { type: 'dielectric', name: 'core', material: 'substrate', thickness: mm(c.hMm) },
      { type: 'copper', name: 'top', material: 'pec' },
    ],
    board: { outline: rect(-bx, -by, bx, by) },
    geometry: { gnd: [{ id: 'ground', op: 'add', polygon: rect(-bx, -by, bx, by) }], top },
    ports: [{ id: 'feed', x: mm(-c.lMm / 2 + c.feedXMm), y: '0 mm', between: ['gnd', 'top'], reference_impedance_ohm: 50 }],
    ...(vias.length ? { vias } : {}),
    boundaries: Object.fromEntries(['x_min', 'x_max', 'y_min', 'y_max', 'z_min', 'z_max'].map((k) => [k, { type: 'pml', cells: 8 }])),
    mesh: {
      cell: '2 mm',
      air_margin_cells: { xy: 4, below: 3, above: 12 },
      graded: { edge_cell: mm(c.edgeCellMm ?? 0.35), dielectric_cells: 4, max_growth: 1.3 },
    },
    analysis: {
      f_min_ghz: c.band[0], f_max_ghz: c.band[1], n_freq: 301, loss_reference_ghz: f0,
      stop: { energy_decay_db: 40, max_steps: 40000 },
    },
    outputs: { zin_at_ghz: [f0] },
  };
}

/**
 * The resonance: the highest Re(Z_in) sample, refined by a parabola through it and its neighbors. (The first reader,
 * the lowest local peak, took a ripple at the band's edge on a run that had not rung down; on every run that did,
 * the two agree.)
 */
export function peakVertex(fGHz: ArrayLike<number>, zRe: ArrayLike<number>): number | null {
  let k = 0;
  for (let m = 1; m < zRe.length; m++) if (zRe[m] > zRe[k]) k = m;
  if (k === 0 || k === zRe.length - 1) return null;
  const [a, b, c] = [zRe[k - 1], zRe[k], zRe[k + 1]];
  return fGHz[k] + ((0.5 * (a - c)) / (a - 2 * b + c)) * (fGHz[k + 1] - fGHz[k]);
}

/** Energy decay a run must reach for its spectrum to count (the stop rule's target). */
export const RUNG_DOWN_DB = 39.5;

/**
 * Loaded Q of the resonance from Re(Z_in): near a parallel resonance Re Z = R / (1 + Q^2 (f/f0 - f0/f)^2), so the
 * width at half the peak is f0 / Q. Linear interpolation of the half-height crossings either side of the peak.
 */
export function reZQ(fGHz: ArrayLike<number>, zRe: ArrayLike<number>, f0: number): number | null {
  let k = 0;
  for (let m = 1; m < fGHz.length; m++) if (Math.abs(fGHz[m] - f0) < Math.abs(fGHz[k] - f0)) k = m;
  const half = zRe[k] / 2;
  let lo = k, hi = k;
  while (lo > 0 && zRe[lo] > half) lo--;
  while (hi < zRe.length - 1 && zRe[hi] > half) hi++;
  if (zRe[lo] > half || zRe[hi] > half) return null;
  const cross = (a: number, b: number) => fGHz[a] + ((half - zRe[a]) / (zRe[b] - zRe[a])) * (fGHz[b] - fGHz[a]);
  return f0 / (cross(hi - 1, hi) - cross(lo, lo + 1));
}

async function main(): Promise<void> {
  const out = new URL('../../docs/validation/data/live_pour.json', import.meta.url);
  mkdirSync(new URL('.', out), { recursive: true });
  if (process.argv[2] === '--reread') {
    // Read every stored spectrum again with the current reader.
    const data = JSON.parse(readFileSync(out, 'utf8'));
    for (const c of Object.values(data.cases) as Array<{ fGHz: number[]; zRe: number[]; peakGHz: number | null; q: number | null }>) {
      c.peakGHz = peakVertex(c.fGHz, c.zRe);
      c.q = c.peakGHz === null ? null : reZQ(c.fGHz, c.zRe, c.peakGHz);
    }
    writeFileSync(out, JSON.stringify(data, null, 2) + '\n');
    return;
  }
  const ids = process.argv.slice(2);
  const todo = ids.length ? CASES.filter((c) => ids.includes(c.id)) : CASES;
  if (ids.length && todo.length !== ids.length) throw new Error(`unknown case; known: ${CASES.map((c) => c.id).join(', ')}`);
  for (const c of todo) {
    const t0 = performance.now();
    const solved = await solveProjectText(JSON.stringify(pourProject(c)), c.id, false);
    const f = peakVertex(solved.spec.fGHz, solved.spec.zRe);
    const seconds = (performance.now() - t0) / 1000;
    const q = f === null ? null : reZQ(solved.spec.fGHz, solved.spec.zRe, f);
    console.log(`${c.id}: Re(Z_in) peak ${f === null ? 'not in band' : `${f.toFixed(4)} GHz`}, Q ${q?.toFixed(1)} (${seconds.toFixed(0)} s, ${solved.steps} steps)`);
    // Re-read before each write: several cases may run in parallel processes.
    const data = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { solver: 'NobuRF FDTD, CPU reference, graded mesh', cases: {} };
    data.cases[c.id] = {
      ...c, peakGHz: f, q, steps: solved.steps, energyDecayDb: +solved.energyDecayDb.toFixed(1), seconds: Math.round(seconds),
      fGHz: Array.from(solved.spec.fGHz, (v) => +v.toFixed(5)), zRe: Array.from(solved.spec.zRe, (v) => +v.toFixed(3)), zIm: Array.from(solved.spec.zIm, (v) => +v.toFixed(3)),
    };
    writeFileSync(out, JSON.stringify(data, null, 2) + '\n');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
