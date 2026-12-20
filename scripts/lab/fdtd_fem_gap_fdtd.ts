/**
 * The FDTD side of the FDTD / FEM gap: the workbench's default line template
 * solved on the CPU reference solver exactly as the workbench solves it
 * (solveWorkbenchProject, mesh check off), at a mesh scale, then the Line
 * view's field fit (analyseLine -> lineFromFields), plus checks of the fit:
 * a wider margin (ports moved inward for the fit only), and, where the field
 * volume fits in memory, V as the full integral of Ez down the substrate
 * instead of Ez(mid) * h.
 *   npx tsx scripts/lab/fdtd_fem_gap_fdtd.ts <scale> [mesh-override-json] [tag] > out.json
 * scale multiplies every mesh length (verify/convergence.ts scaledMeshJson, as the mesh check does);
 * the override is merged into project.mesh after scaling, e.g. '{"cell":"0.75 mm"}'.
 */
import { writeFileSync } from 'node:fs';
import { volumeDftIndex } from '../../src/engine/volume_dft';
import { scaledMeshJson } from '../../src/verify/convergence';
import { lineFromFields, topLayerLinePlanes } from '../../src/workbench/line_analysis';
import { analyseLine } from '../../src/workbench/line_view';
import { newProject } from '../../src/workbench/new_project';
import { solveWorkbenchProject } from '../../src/workbench/solve';

const scale = Number(process.argv[2] ?? '1');
const override = process.argv[3] ? JSON.parse(process.argv[3]) : null;
const tag = process.argv[4] ?? `s${scale}`;
const H = 1.6;
const base = newProject({ template: 'line', name: 'line', frequencyGHz: 2.45, substrate: 'FR-4', thicknessMm: H });
const json: any = scale === 1 ? JSON.parse(JSON.stringify(base)) : scaledMeshJson(JSON.parse(JSON.stringify(base)), scale);
if (override) {
  for (const [k, v] of Object.entries(override)) {
    if (k === 'graded') json.mesh.graded = { ...json.mesh.graded, ...(v as object) };
    else if (k === 'analysis') json.analysis = { ...json.analysis, ...(v as object) };
    // Perfect conductors instead of copper with its surface impedance.
    else if (k === 'pec') { if (v) for (const layer of json.stackup) if (layer.type === 'copper') layer.material = 'pec'; }
    // A substrate of the given constant eps_r and no loss (no Djordjevic-Sarkar).
    else if (k === 'lossless_eps') {
      json.materials.lossless_sub = { eps_r: v, tan_delta: 0 };
      for (const layer of json.stackup) if (layer.type === 'dielectric') layer.material = 'lossless_sub';
    }
    else json.mesh[k] = v;
  }
}

const t0 = performance.now();
let lastLog = 0;
const r = await solveWorkbenchProject(JSON.stringify(json), 'cpu', {
  onStart: (s) => console.error(tag, 'start', JSON.stringify(s)),
  onProgress: (p) => {
    if (performance.now() - lastLog > 30000) { lastLog = performance.now(); console.error(tag, 'run', p.run, 'step', p.step, 'decay', p.decayDb?.toFixed(1)); }
  },
}, 'off', true);
const solveS = (performance.now() - t0) / 1000;
const analysis = analyseLine(r);
if (!analysis.ok || !analysis.fit) throw new Error(`no fit: ${JSON.stringify(analysis)}`);
const fields = r.fields!;
const substrateMm = 2 * (fields.copperZMm - fields.ezZMm);
const planes = topLayerLinePlanes(r.fieldRuns?.[0].planes ?? fields.planes);
const ports: [{ xMm: number; yMm: number }, { xMm: number; yMm: number }] = [r.ports[0], r.ports[1]];
const inward = (d: number): typeof ports => [{ xMm: 0, yMm: ports[0].yMm + Math.sign(ports[1].yMm - ports[0].yMm) * d }, { xMm: 0, yMm: ports[1].yMm - Math.sign(ports[1].yMm - ports[0].yMm) * d }];
const fit = (p: typeof ports, ps = planes) => lineFromFields({ xMm: fields.xMm, yMm: fields.yMm, substrateMm, planes: ps, ports: p });
const margins = [0, 2, 4, 6].map((d) => ({ extraMarginMm: d, fit: fit(inward(d)) }));

// V as the integral of Ez over the whole substrate under the strip centre, from the field volume, put into the Ez plane as Ez_equiv = V / h.
let integralV: any = null;
const volume = fields.volume;
if (volume && volume.frequencies > 0) {
  const nx = fields.xMm.length;
  const ny = fields.yMm.length;
  const nz = volume.zMm.length;
  const layout = { nx, ny, nz, frequencies: volume.frequencies };
  const acc = volume.accumulatorsPerRun[0];
  let ic = 0;
  for (let i = 1; i < nx; i++) if (Math.abs(fields.xMm[i]) < Math.abs(fields.xMm[ic])) ic = i;
  const z = volume.zMm;
  // Ez of cell k sits between z[k] and z[k + 1]; the substrate is between the ground (z = 0) and the strip (copperZMm).
  const cells: number[] = [];
  for (let k = 0; k + 1 < nz; k++) if (z[k] >= -1e-9 && z[k + 1] <= fields.copperZMm + 1e-9) cells.push(k);
  const replaced = planes.slice(0, volume.frequencies).map((plane, f) => {
    const ez = { re: Float32Array.from(plane.ez.re), im: Float32Array.from(plane.ez.im) };
    const midRatio: number[] = [];
    for (let j = 0; j < ny; j++) {
      let [re, im] = [0, 0];
      for (const k of cells) {
        const p = volumeDftIndex(layout, f, 'ez', ic, j, k);
        re += acc[p] * (z[k + 1] - z[k]);
        im += acc[p + 1] * (z[k + 1] - z[k]);
      }
      const c = ic + nx * j;
      const mid = Math.hypot(plane.ez.re[c], plane.ez.im[c]) * substrateMm;
      if (Math.abs(fields.yMm[j]) < 12) midRatio.push(mid / Math.hypot(re, im));
      ez.re[c] = re / substrateMm;
      ez.im[c] = im / substrateMm;
    }
    return { plane: { ...plane, ez }, midOverIntegral: midRatio.reduce((a, b) => a + b, 0) / midRatio.length };
  });
  integralV = { substrateCells: cells.length, frequencies: volume.frequencies, midOverIntegral: replaced.map((x) => x.midOverIntegral), fit: fit(ports, replaced.map((x) => x.plane)) };
} else {
  integralV = { skipped: fields.volumeSkipped };
}

const out = {
  tag, scale, override, mesh: json.mesh, grid: r.grid, cells: r.grid.nx * r.grid.ny * r.grid.nz,
  steps: r.runs.map((x) => x.steps), stoppedOnEnergy: r.runs.map((x) => x.stoppedOnEnergy), solveS,
  ezZMm: fields.ezZMm, copperZMm: fields.copperZMm, substrateMm,
  fit: analysis.fit, margins, integralV, warnings: r.warnings,
};
writeFileSync(`${process.env.GAP_OUT ?? '.'}/fdtd_${tag}.json`, JSON.stringify(out, null, 1));
for (const f of analysis.fit) console.error(tag, `${f.fGHz} GHz eps ${f.epsEff.toFixed(4)} Z0 ${f.z0.toFixed(2)} res ${(100 * f.residual).toFixed(2)}% [${f.fromMm.toFixed(1)}, ${f.toMm.toFixed(1)}]`);
console.error(tag, 'cells', out.cells, 'steps', out.steps, 'solve', solveS.toFixed(0), 's');
