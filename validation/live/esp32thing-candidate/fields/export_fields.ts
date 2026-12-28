// The field of a Live solve, saved for the emissions graphics (final-field-needs.md in the graphics lab's
// release-031/real-board/work-thing/radio-study folder): complex E over the board and the air round it, the far
// field, and the run's context. Everything is the existing engine; this script only asks it for more:
//
//   - The solve is Live's (the project as the app builds it, rasterise, Fdtd3D on the GPU through Dawn, or the CPU
//     reference with --cpu), with two monitors the app has but sizes down: the whole-grid DFT (volume_dft.ts) and the
//     Huygens box DFT (huygens_box.ts), at the frequencies asked for.
//   - Inside the Huygens box (the solve's air, 2 cells short of the absorbing layers) E is the solver's own field,
//     each Yee component interpolated to the output point.
//   - Outside it, where the solve has no air, E is radiated by the box's equivalent currents with the full free-space
//     Green's function (near_field.ts radiatedField, the route Live's near-field scans and 3 m / 10 m fields take).
//     For speed, points far from the box take the box currents summed over blocks of patches, each block no wider than
//     a quarter of the distance (--merge-ratio); the merge is checked against the unmerged currents on sample points of
//     each level and the result goes in the context.
//   - The far field is near_to_far.ts's transform of the same box, on a 2 degree grid.
//
//   node --import tsx --import ./src/node/register_raw_imports.mjs validation/live/esp32thing-candidate/fields/export_fields.ts \
//     <project.json> --out <folder> [--ghz 2.44,...] [--best] [--spacing 1] [--region x0,x1,y0,y1,z0,z1] [--merge-ratio 4] [--threads N] [--cpu]
//
// --ghz: frequencies recorded in one solve (default 2.44). --best: also the deepest S11 of that solve against the
// port's reference, in a second solve, when it is more than 0.01 GHz from every frequency listed. --region and
// --spacing in board mm (default: final-field-needs.md's region at 1 mm). --merge-ratio: how many block widths away
// a point must be to take a block of patches as one source (default 4; radiatedField's own rule for one patch is 6). Board mm is the project's frame moved by
// the window corner in plan.json beside the project, with z = 0 on the top copper.
//
// Writes field_<f>.npz, farfield_<f>.npz and context.json (f as 2g44 for 2.44 GHz). numpy reads the .npz files.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { projectRunControl, timestepSec } from '../../../../src/engine/config';
import { CpuFdtd, type StepRecorder } from '../../../../src/engine/fdtd_cpu';
import { HuygensDftRecorder, huygensBoxInsidePml, huygensSurface, type HuygensSurface } from '../../../../src/engine/huygens_box';
import { boxSources, siPerNormalised, VALUES_PER_POINT, type BoxSources } from '../../../../src/engine/near_field';
import { nearToFarField, sourcePhasor, type Complex } from '../../../../src/engine/near_to_far';
import { divide, interp, portSpectrum } from '../../../../src/engine/port_dft';
import type { ExcitationConfig, PortSamples, RunControl } from '../../../../src/engine/types';
import { VolumeDftRecorder, volumeDftIndex, type VolumeDftComponent } from '../../../../src/engine/volume_dft';
import { rasterise } from '../../../../src/project/rasterise';
import { resolveProject, type ResolvedShape } from '../../../../src/project/resolve';
import { parseProject } from '../../../../src/project/schema';
import { copperLayerZ } from '../../../../src/workbench/solve';
import { installNodeWebGpu } from '../node_webgpu';
import { writeNpz } from './npz';

// ---- arguments ----
const USAGE = 'usage: export_fields.ts <project.json> --out <folder> [--ghz 2.44,...] [--best] [--spacing 1] [--region x0,x1,y0,y1,z0,z1] [--merge-ratio 4] [--threads N] [--cpu]';
const [projectPath, ...rest] = process.argv.slice(2);
const values = new Map<string, string>(), flags = new Set<string>();
for (let n = 0; n < rest.length; n++) {
  if (['--best', '--cpu'].includes(rest[n])) flags.add(rest[n]);
  else if (['--out', '--ghz', '--spacing', '--region', '--merge-ratio', '--threads'].includes(rest[n]) && rest[n + 1] !== undefined) values.set(rest[n], rest[++n]);
  else throw new Error(`${USAGE} (didn't read ${rest[n]})`);
}
if (!projectPath || !values.has('--out')) throw new Error(USAGE);
const option = (name: string): string | null => values.get(name) ?? null;
const numbers = (text: string, count?: number) => {
  const list = text.split(',').map(Number);
  if (list.some((v) => !Number.isFinite(v)) || (count !== undefined && list.length !== count)) throw new Error(`can't read "${text}" as ${count ?? 'a list of'} numbers`);
  return list;
};
const outDir = option('--out')!;
const listedGHz = numbers(option('--ghz') ?? '2.44');
const withBest = flags.has('--best');
const onCpu = flags.has('--cpu');
const spacingMm = Number(option('--spacing') ?? 1);
if (!(spacingMm > 0)) throw new Error('--spacing must be positive');
const region = numbers(option('--region') ?? '-60,85,-55,125,-55,55', 6);
const threads = Number(option('--threads') ?? Math.max(1, cpus().length - 1));
if (!Number.isInteger(threads) || threads < 1) throw new Error('--threads must be a whole number, at least 1');

/** How many block widths away a point takes a block of patches as one source. */
const mergeRatio = Number(option('--merge-ratio') ?? 4);
if (!(mergeRatio >= 1)) throw new Error('--merge-ratio must be at least 1');
/** A best-match frequency this close to a listed one takes that one's fields. */
const SAME_FREQUENCY_GHZ = 0.01;
const COMPONENTS: readonly VolumeDftComponent[] = ['ex', 'ey', 'ez'];

mkdirSync(outDir, { recursive: true });
const t0 = performance.now();
const log = (line: string) => console.log(`[${((performance.now() - t0) / 1e3).toFixed(0).padStart(5)} s] ${line}`);

// ---- the project, as a solve reads it ----
const text = readFileSync(projectPath, 'utf8');
const projectSha256 = createHash('sha256').update(text).digest('hex');
const project = parseProject(JSON.parse(text));
const resolved = resolveProject(project);
const { model, warnings, coaxPorts } = rasterise(project);
if (coaxPorts.length) throw new Error('a coax port: Live\'s own-antenna projects have lumped ports only, and so does this script');
if (project.ports.length !== 1) throw new Error(`${project.ports.length} ports: this script exports a one-port solve`);
const a = project.analysis;
const exc: ExcitationConfig = { fMinGHz: a.f_min_ghz, fMaxGHz: a.f_max_ghz, nFreq: a.n_freq, z0: project.ports[0].reference_impedance_ohm };
const control: RunControl = projectRunControl(a.stop, model.grid);
const dt = timestepSec(model.grid);
const surface = huygensSurface(model, huygensBoxInsidePml(model));
const { nx, ny, nz } = model.grid;
const mesh = model.mesh;

// Board frame: the window corner from plan.json beside the project, z = 0 on the top copper.
const planPath = join(dirname(projectPath), 'plan.json');
const plan = existsSync(planPath) ? JSON.parse(readFileSync(planPath, 'utf8')) as { window?: { x0: number; y0: number }; board?: string } : null;
if (!plan?.window) throw new Error(`${planPath} with the solve's window is needed to put the field in board mm`);
const topName = project.stackup.filter((l) => l.type === 'copper').at(-1)!.name;
const topZ = copperLayerZ(resolved).get(topName)!;
const shift = [plan.window.x0, plan.window.y0, -topZ];
const toBoard = (p: ArrayLike<number>) => [0, 1, 2].map((n) => p[n] + shift[n]);
const box = [0, 1, 2].map((n) => [[mesh.x, mesh.y, mesh.z][n][surface.box.lo[n]], [mesh.x, mesh.y, mesh.z][n][surface.box.hi[n]]]);
log(`${nx} x ${ny} x ${nz} = ${nx * ny * nz} cells of ${model.grid.dxMm.toFixed(4)} mm; Huygens box ${surface.count} patches, board mm ` +
  box.map(([lo, hi], n) => `${'xyz'[n]} ${(lo + shift[n]).toFixed(1)}..${(hi + shift[n]).toFixed(1)}`).join(', '));

// ---- the solve, with the volume and box DFTs on ----
interface Solved { samples: PortSamples; huygens: ArrayLike<number>; volume: Float32Array; solver: string; seconds: number }

async function solve(frequenciesHz: number[]): Promise<Solved> {
  const started = performance.now();
  const say = (step: number, decayDb: number | null) => log(`  step ${step}/${control.maxSteps}, energy down ${decayDb?.toFixed(1) ?? '?'} of ${control.stopAtEnergyDecayDb} dB`);
  if (onCpu) {
    const huygens = new HuygensDftRecorder(surface, frequenciesHz, dt);
    const volume = new VolumeDftRecorder(model.grid, frequenciesHz, dt);
    let peak = 0, lastSaid = 0;
    const recorder: StepRecorder = {
      afterStep(n, sim) {
        huygens.afterStep(n, sim);
        volume.afterStep(n, sim);
        if ((n + 1) % control.energyCheckEverySteps !== 0 || performance.now() - lastSaid < 20_000) return;
        lastSaid = performance.now();
        const energy = sim.energy();
        peak = Math.max(peak, energy);
        say(n + 1, peak > 0 && energy > 0 ? 10 * Math.log10(peak / energy) : null);
      },
    };
    const samples = new CpuFdtd(model).run(exc, control, recorder, 0);
    return { samples, huygens: huygens.accumulators, volume: volume.accumulators, solver: 'CPU reference solver', seconds: (performance.now() - started) / 1e3 };
  }
  const { Fdtd3D } = await import('../../../../src/engine/fdtd3d');
  const engine = await Fdtd3D.create(model.grid, control.maxSteps);
  try {
    engine.load(model, exc);
    engine.enableHuygensDft(surface, frequenciesHz);
    engine.enableVolumeDft(frequenciesHz);
    let lastSaid = 0;
    const samples = await engine.run({ control, activePort: 0, onProgress: (step, decayDb) => {
      if (performance.now() - lastSaid < 10_000) return;
      lastSaid = performance.now();
      say(step, decayDb);
    } });
    const huygens = await engine.readHuygensDft();
    const volume = await engine.readVolumeDft();
    return { samples, huygens, volume, solver: `WebGPU (Dawn), ${engine.adapterName}`, seconds: (performance.now() - started) / 1e3 };
  } finally {
    engine.destroy();
    engine.device.destroy();
  }
}

// ---- the output grid ----
const axisValues = (from: number, to: number) => {
  const count = Math.floor((to - from) / spacingMm + 1e-9) + 1;
  return Float64Array.from({ length: count }, (_, n) => Number((from + n * spacingMm).toFixed(6)));
};
const outAxes = [axisValues(region[0], region[1]), axisValues(region[2], region[3]), axisValues(region[4], region[5])];
const [ox, oy, oz] = outAxes.map((v) => v.length);
const outCount = ox * oy * oz;
const meshAxes = [mesh.x, mesh.y, mesh.z];
const gridSizes = [nx, ny, nz];
/** Point n of the output grid (x slowest, as numpy's C order for shape (ox, oy, oz)), in mesh mm. */
const outPoint = (n: number, into: number[]) => {
  const iz = n % oz, iy = Math.floor(n / oz) % oy, ix = Math.floor(n / (oz * oy));
  into[0] = outAxes[0][ix] - shift[0];
  into[1] = outAxes[1][iy] - shift[1];
  into[2] = outAxes[2][iz] - shift[2];
};
const insideBox = (p: number[]) => p.every((v, n) => v >= box[n][0] && v <= box[n][1]);
const distanceToBox = (p: number[]) => Math.hypot(...p.map((v, n) => Math.max(0, box[n][0] - v, v - box[n][1])));
log(`output grid ${ox} x ${oy} x ${oz} = ${outCount} points at ${spacingMm} mm`);

// Where a Yee component sits along each axis: on the nodes, or half a cell on (the axis it points along).
const sitesAlong = (axis: number, offset: boolean) => {
  const lines = meshAxes[axis];
  return offset ? Float64Array.from({ length: lines.length - 1 }, (_, n) => (lines[n] + lines[n + 1]) / 2) : lines;
};
/** Index below `v` among `sites` and the weight of the one above it, for linear interpolation. */
function bracket(sites: Float64Array, v: number): [number, number] {
  let lo = 0, hi = sites.length - 1;
  if (v <= sites[0]) return [0, 0];
  if (v >= sites[hi]) return [hi - 1, 1];
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sites[mid] <= v) lo = mid; else hi = mid; }
  return [lo, (v - sites[lo]) / (sites[lo + 1] - sites[lo])];
}
const siteTables = COMPONENTS.map((_, c) => [0, 1, 2].map((axis) => sitesAlong(axis, axis === c)));

/** E (V/m, for a 1 V peak source) of the solver's own field at a mesh point, from the volume DFT of frequency f. */
function volumeE(volume: Float32Array, frequencies: number, f: number, source: Complex, p: number[], out: Float64Array, at: number) {
  const layout = { nx, ny, nz, frequencies };
  const scale = siPerNormalised(model.grid.dxMm).e;
  COMPONENTS.forEach((component, c) => {
    const [[i, wx], [j, wy], [k, wz]] = [0, 1, 2].map((axis) => bracket(siteTables[c][axis], p[axis]));
    let re = 0, im = 0;
    for (let dk = 0; dk < 2; dk++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const w = (di ? wx : 1 - wx) * (dj ? wy : 1 - wy) * (dk ? wz : 1 - wz);
      if (w === 0) continue;
      const n = volumeDftIndex(layout, f, component, i + di, j + dj, k + dk);
      re += w * volume[n];
      im += w * volume[n + 1];
    }
    const [er, ei] = divide([re * scale, im * scale], source);
    out[at + 2 * c] = er;
    out[at + 2 * c + 1] = ei;
  });
}

// ---- the copper mask, from the project's own copper shapes ----
/** Whether (x, y) in project mm is copper on a layer: its shapes in order, each add or cut where it covers the point. */
function copperCovers(shapes: ResolvedShape[], boxes: Array<[number, number, number, number]>, x: number, y: number): boolean {
  let copper = false;
  shapes.forEach((shape, n) => {
    const [x0, y0, x1, y1] = boxes[n];
    if (x < x0 || x > x1 || y < y0 || y > y1) return;
    let inside = false;
    const poly = shape.polygon;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) copper = shape.op === 'add';
  });
  return copper;
}
/** Per copper layer: its height in board mm and its copper on the output grid's x, y nodes (index ix * oy + iy). */
const copperLayers = [...copperLayerZ(resolved)].map(([name, zMesh]) => {
  const shapes = resolved.copper[name] ?? [];
  const boxes = shapes.map((shape): [number, number, number, number] => [
    Math.min(...shape.polygon.map((v) => v[0])), Math.min(...shape.polygon.map((v) => v[1])),
    Math.max(...shape.polygon.map((v) => v[0])), Math.max(...shape.polygon.map((v) => v[1]))]);
  const mask = new Uint8Array(ox * oy);
  for (let ix = 0; ix < ox; ix++) for (let iy = 0; iy < oy; iy++) {
    mask[ix * oy + iy] = copperCovers(shapes, boxes, outAxes[0][ix] - shift[0], outAxes[1][iy] - shift[1]) ? 1 : 0;
  }
  // The output plane nearest the layer, when it is within half a spacing of it.
  const zBoard = zMesh + shift[2];
  const iz = Math.round((zBoard - outAxes[2][0]) / spacingMm);
  return { name, zBoard, mask, plane: iz >= 0 && iz < oz && Math.abs(outAxes[2][iz] - zBoard) <= spacingMm / 2 ? iz : null };
});

// ---- the box currents, merged by distance ----
/** The box currents summed over blocks of block x block patches on each face, each block a point source at its centroid. */
function mergedSources(fine: BoxSources, block: number): BoxSources {
  if (block === 1) return fine;
  const s = fine.surface;
  const groups = new Map<string, number[]>();
  for (let n = 0; n < s.count; n++) {
    const axis = s.normalAxis[n], p = (axis + 1) % 3, q = (axis + 2) % 3;
    const cell = s.cell[n];
    const node = [cell % nx, Math.floor(cell / nx) % ny, Math.floor(cell / (nx * ny))];
    const key = `${axis},${s.outwardSign[n]},${Math.floor((node[p] - s.box.lo[p]) / block)},${Math.floor((node[q] - s.box.lo[q]) / block)}`;
    const members = groups.get(key);
    if (members) members.push(n); else groups.set(key, [n]);
  }
  const count = groups.size;
  const merged: HuygensSurface = {
    ...s, count,
    cell: new Uint32Array(count), normalAxis: new Uint8Array(count), outwardSign: new Int8Array(count),
    centreM: new Float64Array(3 * count), lengthPM: new Float64Array(count), lengthQM: new Float64Array(count), hBelowWeight: new Float32Array(count),
  };
  const currentJ = new Float64Array(6 * count), currentM = new Float64Array(6 * count);
  let g = 0;
  for (const members of groups.values()) {
    const axis = s.normalAxis[members[0]], p = (axis + 1) % 3, q = (axis + 2) % 3;
    let area = 0;
    const centre = [0, 0, 0], low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (const n of members) {
      const dA = s.lengthPM[n] * s.lengthQM[n];
      area += dA;
      for (let c = 0; c < 3; c++) centre[c] += dA * s.centreM[3 * n + c];
      for (const [c, half] of [[p, s.lengthPM[n] / 2], [q, s.lengthQM[n] / 2]] as const) {
        low[c] = Math.min(low[c], s.centreM[3 * n + c] - half);
        high[c] = Math.max(high[c], s.centreM[3 * n + c] + half);
      }
      for (let v = 0; v < 6; v++) {
        currentJ[6 * g + v] += fine.currentJ[6 * n + v];
        currentM[6 * g + v] += fine.currentM[6 * n + v];
      }
    }
    merged.cell[g] = s.cell[members[0]];
    merged.normalAxis[g] = axis;
    merged.outwardSign[g] = s.outwardSign[members[0]];
    for (let c = 0; c < 3; c++) merged.centreM[3 * g + c] = centre[c] / area;
    merged.lengthPM[g] = high[p] - low[p];
    merged.lengthQM[g] = high[q] - low[q];
    g++;
  }
  return { ...fine, surface: merged, currentJ, currentM };
}
const widestPatchMm = (s: HuygensSurface) => {
  let widest = 0;
  for (let n = 0; n < s.count; n++) widest = Math.max(widest, s.lengthPM[n], s.lengthQM[n]);
  return 1e3 * widest;
};

/** radiatedField over `pointsMm` on `threads` worker threads. */
async function radiateInParallel(sources: BoxSources, pointsMm: Float64Array): Promise<Float64Array> {
  const count = pointsMm.length / 3;
  const out = new Float64Array(VALUES_PER_POINT * count);
  const chunk = Math.max(1, Math.ceil(count / threads));
  const starts = Array.from({ length: Math.ceil(count / chunk) }, (_, n) => n * chunk);
  const next = () => starts.shift();
  const workerUrl = new URL('./radiate_worker.ts', import.meta.url);
  const runner = async () => {
    for (let start = next(); start !== undefined; start = next()) {
      const end = Math.min(count, start + chunk);
      const result = await new Promise<Float64Array>((done, fail) => {
        const worker = new Worker(workerUrl, { workerData: { sources, pointsMm: pointsMm.slice(3 * start, 3 * end) } });
        worker.once('message', done);
        worker.once('error', fail);
        worker.once('exit', (code) => code !== 0 && fail(new Error(`radiate worker exited with ${code}`)));
      });
      out.set(result, VALUES_PER_POINT * start);
    }
  };
  await Promise.all(Array.from({ length: Math.min(threads, starts.length) }, runner));
  return out;
}

/** Spread relative difference |a - b| / |b| of E at the same points: median, 90th percentile and largest. */
function relativeDifference(aE: Float64Array, aStride: number, bE: Float64Array, bStride: number, count: number) {
  const d = Array.from({ length: count }, (_, n) => {
    let diff = 0, ref = 0;
    for (let v = 0; v < 6; v++) {
      diff += (aE[aStride * n + v] - bE[bStride * n + v]) ** 2;
      ref += bE[bStride * n + v] ** 2;
    }
    return Math.sqrt(diff / ref);
  }).sort((x, y) => x - y);
  const at = (q: number) => Number(d[Math.min(d.length - 1, Math.floor(q * d.length))].toFixed(4));
  return { points: count, median: at(0.5), p90: at(0.9), max: at(1) };
}

/** The largest |E| of the export (6 values per point). */
function largestE(E: Float64Array): number {
  let largest = 0;
  for (let n = 0; n < E.length; n += 6) largest = Math.max(largest, E[n] ** 2 + E[n + 1] ** 2 + E[n + 2] ** 2 + E[n + 3] ** 2 + E[n + 4] ** 2 + E[n + 5] ** 2);
  return Math.sqrt(largest);
}

// ---- one frequency's export ----
const tag = (fGHz: number) => fGHz.toFixed(3).replace(/0+$/, '').replace(/\.$/, '').replace('.', 'g');

async function exportFrequency(solved: Solved, frequenciesHz: number[], f: number) {
  const fHz = frequenciesHz[f], fGHz = fHz / 1e9;
  const steps = solved.samples.v.length;
  const source = sourcePhasor(exc, dt, steps, fHz);
  const fine = boxSources(surface, solved.huygens, frequenciesHz, f, exc, dt, steps);
  log(`${fGHz} GHz: fields`);

  // Inside the box: the solver's field. Outside: the box currents, by distance level.
  const E = new Float64Array(6 * outCount);
  const p = [0, 0, 0];
  const levels = new Map<number, number[]>();
  const finestMm = widestPatchMm(surface);
  for (let n = 0; n < outCount; n++) {
    outPoint(n, p);
    if (insideBox(p)) {
      volumeE(solved.volume, frequenciesHz.length, f, source, p, E, 6 * n);
      continue;
    }
    // The coarsest blocks (powers of 2 patches across) still no wider than 1/mergeRatio of the distance.
    const block = 2 ** Math.max(0, Math.floor(Math.log2(distanceToBox(p) / (mergeRatio * finestMm))));
    const list = levels.get(block);
    if (list) list.push(n); else levels.set(block, [n]);
  }
  const mergeLevels: Array<{ block: number; patches: number; points: number; seconds: number }> = [];
  const blocks = [...levels.keys()].sort((x, y) => x - y);
  const merged = new Map(blocks.map((block) => [block, mergedSources(fine, block)]));
  let pairsLeft = blocks.reduce((sum, block) => sum + levels.get(block)!.length * merged.get(block)!.surface.count, 0);
  let pairsDone = 0, secondsSpent = 0;
  log(`  outside the box: ${pairsLeft.toExponential(2)} point-source pairs on ${threads} threads`);
  for (const block of blocks) {
    const indices = levels.get(block)!;
    const sources = merged.get(block)!;
    const points = new Float64Array(3 * indices.length);
    indices.forEach((n, m) => { outPoint(n, p); points.set(p, 3 * m); });
    const started = performance.now();
    const values = await radiateInParallel(sources, points);
    indices.forEach((n, m) => E.set(values.subarray(VALUES_PER_POINT * m, VALUES_PER_POINT * m + 6), 6 * n));
    const seconds = (performance.now() - started) / 1e3;
    mergeLevels.push({ block, patches: sources.surface.count, points: indices.length, seconds: Number(seconds.toFixed(1)) });
    pairsDone += indices.length * sources.surface.count;
    pairsLeft -= indices.length * sources.surface.count;
    secondsSpent += seconds;
    log(`  ${block} x ${block} patch blocks (${sources.surface.count} sources): ${indices.length} points in ${seconds.toFixed(0)} s; ` +
      `about ${(pairsLeft / (pairsDone / secondsSpent) / 60).toFixed(1)} min to go`);
  }

  // Checks: merged against unmerged currents on sample points of each merged level; solver field against box currents
  // one cell outside the box, where the solver still has air (the box sits 2 cells inside the absorbing layers).
  // One level at a time: each radiateInParallel already takes every thread.
  const mergeCheck: Array<{ block: number } & ReturnType<typeof relativeDifference>> = [];
  for (const { block } of mergeLevels.filter((l) => l.block > 1)) {
    const indices = levels.get(block)!;
    const step = Math.max(1, Math.floor(indices.length / 64));
    const sample = Float64Array.from(indices.filter((_, m) => m % step === 0).slice(0, 64).flatMap((n) => { outPoint(n, p); return [...p]; }));
    const fromBlocks = await radiateInParallel(merged.get(block)!, sample);
    const exact = await radiateInParallel(fine, sample);
    mergeCheck.push({ block, ...relativeDifference(fromBlocks, VALUES_PER_POINT, exact, VALUES_PER_POINT, sample.length / 3) });
  }
  const seamPoints: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const lines = meshAxes[axis];
    for (const [nodeIndex, side] of [[surface.box.lo[axis], -1], [surface.box.hi[axis], 1]] as const) {
      const at = lines[nodeIndex + side]; // one node outside the face
      for (let m = 1; m <= 9; m++) for (let r = 1; r <= 9; r++) {
        const q = [0, 0, 0];
        q[axis] = at;
        const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
        q[u] = box[u][0] + (m / 10) * (box[u][1] - box[u][0]);
        q[v] = box[v][0] + (r / 10) * (box[v][1] - box[v][0]);
        seamPoints.push(...q);
      }
    }
  }
  const seam = Float64Array.from(seamPoints);
  const fromBox = await radiateInParallel(fine, seam);
  const fromSolver = new Float64Array(6 * (seam.length / 3));
  for (let n = 0; n < seam.length / 3; n++) volumeE(solved.volume, frequenciesHz.length, f, source, [seam[3 * n], seam[3 * n + 1], seam[3 * n + 2]], fromSolver, 6 * n);
  const seamCheck = relativeDifference(fromBox, VALUES_PER_POINT, fromSolver, 6, seam.length / 3);
  log(`  checks: box currents vs solver one cell outside the box ${JSON.stringify(seamCheck)}; merged vs unmerged ${JSON.stringify(mergeCheck)}`);

  const copper = new Uint8Array(outCount);
  for (const layer of copperLayers) {
    if (layer.plane === null) continue;
    for (let xy = 0; xy < ox * oy; xy++) if (layer.mask[xy]) copper[xy * oz + layer.plane] = 1;
  }
  const complex = (c: number) => Float32Array.from({ length: 2 * outCount }, (_, m) => E[6 * (m >> 1) + 2 * c + (m & 1)]);
  const shape = [ox, oy, oz];
  const name = tag(fGHz);
  writeNpz(join(outDir, `field_${name}.npz`), {
    Ex: { dtype: '<c8', shape, data: complex(0) }, Ey: { dtype: '<c8', shape, data: complex(1) }, Ez: { dtype: '<c8', shape, data: complex(2) },
    x_mm: { dtype: '<f4', shape: [ox], data: Float32Array.from(outAxes[0]) },
    y_mm: { dtype: '<f4', shape: [oy], data: Float32Array.from(outAxes[1]) },
    z_mm: { dtype: '<f4', shape: [oz], data: Float32Array.from(outAxes[2]) },
    copper: { dtype: '|b1', shape, data: copper },
    ...Object.fromEntries(copperLayers.map((layer) => [`copper_${layer.name}`, { dtype: '|b1', shape: [ox, oy], data: layer.mask }])),
    ...Object.fromEntries(copperLayers.map((layer) => [`z_${layer.name}_mm`, layer.zBoard])),
    huygens_box_mm: { dtype: '<f8', shape: [3, 2], data: Float64Array.from(box.flatMap(([lo, hi], n) => [lo + shift[n], hi + shift[n]])) },
    f_Hz: fHz, sample_mm: spacingMm, cell_mm: model.grid.dxMm,
  });

  // Far field, 2 degree steps: theta 0..180, phi 0..360 (360 repeats 0).
  const ff = nearToFarField({ surface, accumulators: solved.huygens, frequenciesHz, samples: solved.samples, exc, angles: { thetaSteps: 91, phiSteps: 180 } })[f];
  const nt = ff.thetaDeg.length, np = ff.phiDeg.length;
  const grid = (value: (k: number) => number) => {
    const out = new Float32Array(nt * (np + 1));
    for (let t = 0; t < nt; t++) for (let q = 0; q <= np; q++) out[t * (np + 1) + q] = value(t * np + (q % np));
    return out;
  };
  const pTheta = grid((k) => ff.rEThetaRe[k] ** 2 + ff.rEThetaIm[k] ** 2);
  const pPhi = grid((k) => ff.rEPhiRe[k] ** 2 + ff.rEPhiIm[k] ** 2);
  const total = pTheta.map((v, k) => v + pPhi[k]);
  const peak = total.reduce((m, v) => Math.max(m, v), 0);
  writeNpz(join(outDir, `farfield_${name}.npz`), {
    theta_deg: { dtype: '<f4', shape: [nt], data: Float32Array.from(ff.thetaDeg) },
    phi_deg: { dtype: '<f4', shape: [np + 1], data: Float32Array.from([...ff.phiDeg, 360]) },
    power: { dtype: '<f4', shape: [nt, np + 1], data: total.map((v) => v / peak) },
    power_theta: { dtype: '<f4', shape: [nt, np + 1], data: pTheta.map((v) => v / peak) },
    power_phi: { dtype: '<f4', shape: [nt, np + 1], data: pPhi.map((v) => v / peak) },
    centre_mm: { dtype: '<f4', shape: [3], data: Float32Array.from(toBoard(surface.centreMm)) },
  });

  const spectrum = portSpectrum(solved.samples, exc);
  const zAt = (values: Float64Array) => Number(interp(spectrum.fGHz, values, fGHz).toFixed(3));
  return {
    f_GHz: fGHz, files: { field: `field_${name}.npz`, farfield: `farfield_${name}.npz` },
    port: { Z_ohm: [zAt(spectrum.zRe), zAt(spectrum.zIm)], S11_dB_vs_reference: zAt(spectrum.s11Db) },
    accepted_power_W: ff.acceptedPowerW, radiated_power_W: ff.radiatedPowerW, radiation_efficiency: Number(ff.efficiency.toFixed(4)),
    sphere_to_box_power_ratio: Number((ff.sphereIntegralPowerW / ff.radiatedPowerW).toFixed(4)),
    peak_directivity_dBi: Number(ff.peakDirectivityDbi.toFixed(2)), peak_direction_deg: { theta: ff.peakThetaDeg, phi: ff.peakPhiDeg },
    largest_E_V_per_m: Number(largestE(E).toPrecision(4)),
    outside_box: mergeLevels,
    checks: { box_currents_vs_solver_one_cell_outside_box: seamCheck, merged_vs_unmerged_box_currents: mergeCheck },
  };
}

// ---- run ----
const adapter = onCpu ? null : await installNodeWebGpu();
if (adapter) log(`adapter: ${adapter}`);
const solves: Array<{ frequenciesGHz: number[]; solver: string; seconds: number; steps: number; stoppedOnEnergy: boolean; energyDecayDb: number }> = [];
const exports: Array<Awaited<ReturnType<typeof exportFrequency>>> = [];
async function solveAndExport(frequenciesGHz: number[]) {
  log(`solving with the field monitors at ${frequenciesGHz.join(', ')} GHz`);
  const frequenciesHz = frequenciesGHz.map((f) => f * 1e9);
  const solved = await solve(frequenciesHz);
  const run = solved.samples;
  log(`solved in ${solved.seconds.toFixed(0)} s, ${run.v.length} steps, ${run.stoppedOnEnergy ? 'rang down' : 'HIT THE STEP LIMIT'} (energy down ${run.energyDecayDb.toFixed(1)} dB)`);
  solves.push({ frequenciesGHz, solver: solved.solver, seconds: Number(solved.seconds.toFixed(1)), steps: run.v.length, stoppedOnEnergy: run.stoppedOnEnergy, energyDecayDb: Number(run.energyDecayDb.toFixed(1)) });
  for (let f = 0; f < frequenciesHz.length; f++) exports.push(await exportFrequency(solved, frequenciesHz, f));
  return solved;
}
const first = await solveAndExport(listedGHz);
const spectrum = portSpectrum(first.samples, exc);
let best = 0;
spectrum.s11Db.forEach((v, n) => { if (v < spectrum.s11Db[best]) best = n; });
const bestMatch = { f_GHz: Number(spectrum.fGHz[best].toFixed(4)), S11_dB_vs_reference: Number(spectrum.s11Db[best].toFixed(2)), reference_ohm: exc.z0 };
if (withBest && listedGHz.every((f) => Math.abs(f - bestMatch.f_GHz) > SAME_FREQUENCY_GHZ)) await solveAndExport([bestMatch.f_GHz]);

const port = resolved.ports[0];
let commit = 'unknown';
try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
writeFileSync(join(outDir, 'context.json'), JSON.stringify({
  what: 'E field and far field of a NobuRF Live solve, for the emissions graphics',
  project: { file: relative(process.cwd(), resolve(projectPath)), sha256: projectSha256, name: project.name, board_file: plan.board ?? null, commit },
  frame: 'board mm: the project frame moved by the solve window\'s corner; x across the board, y along it, z up, z = 0 on the top copper (back copper at z = -board thickness)',
  window_corner_board_mm: [plan.window.x0, plan.window.y0], top_copper_mesh_z_mm: topZ,
  grid: { cells: [nx, ny, nz], cell_mm: model.grid.dxMm, uniform: true, conformal_copper: project.mesh.conformal ?? null,
    air_margin_cells: project.mesh.air_margin_cells, solve_box_board_mm: [0, 1, 2].map((n) => [meshAxes[n][0] + shift[n], meshAxes[n][gridSizes[n] - 1] + shift[n]]) },
  boundary: { absorbing: 'CPML on all six faces', cells: 'cells' in project.boundaries.x_min ? project.boundaries.x_min.cells : null, huygens_box_board_mm: box.map(([lo, hi], n) => [lo + shift[n], hi + shift[n]]) },
  run: { max_steps: control.maxSteps, stop_at_energy_decay_dB: control.stopAtEnergyDecayDb, dt_ps: dt * 1e12, solves },
  port: { id: project.ports[0].id, board_mm: [port.xMm + shift[0], port.yMm + shift[1]], between: project.ports[0].between, reference_ohm: exc.z0,
    source: 'Gaussian-modulated sine across the analysis band (src/engine/source.ts); fields are divided by the source voltage\'s DFT, so they are the steady response to a 1 V peak sinusoid behind the reference resistance' },
  best_match_first_solve: bestMatch,
  normalisation: 'E in V/m (peak phasor) for a 1 V peak source behind the port\'s reference resistance; instantaneous E = Re(E exp(j 2 pi f t)). ' +
    'Divide by sqrt(accepted_power_W) for V/m per square-root watt accepted. Far-field powers are normalised to 1 at their peak.',
  regions: {
    inside_huygens_box: 'the solver\'s own field: each Yee component from the whole-grid DFT, interpolated linearly to the point',
    outside_huygens_box: `radiated by the box's equivalent currents (J = n x H, M = -n x E) with the full free-space Green's function (src/engine/near_field.ts); points far from the box use the currents summed over square blocks of patches no wider than 1/${mergeRatio} of the distance`,
  },
  copper_mask: 'from the project\'s copper shapes (what the solver meshes, before the mesh): copper_<layer> is each copper layer on the output x, y nodes, z_<layer>_mm its height; copper (3D) puts each layer on the output plane nearest it (within half a spacing). Vias are left out.',
  case_in_solve: false, case_note: 'Live\'s own-antenna project for a board solves the board alone; the case is not in this solve.',
  output_grid: { spacing_mm: spacingMm, region_board_mm: { x: [region[0], region[1]], y: [region[2], region[3]], z: [region[4], region[5]] }, shape: [ox, oy, oz] },
  rasterise_warnings: warnings.length,
  frequencies: exports,
  seconds: Number(((performance.now() - t0) / 1e3).toFixed(0)),
}, null, 1) + '\n');
log(`wrote ${outDir}: ${exports.map((e) => `${e.files.field}, ${e.files.farfield}`).join(', ')}, context.json`);
