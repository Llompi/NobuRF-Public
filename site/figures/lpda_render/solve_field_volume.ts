/**
 * Solves a project on the GPU and writes the E field around the board at a few frequencies, for the guide's
 * near-field render (blender_fields.py): the solver's whole-grid field DFT (engine/volume_dft.ts), each
 * component moved from its Yee position onto the mesh nodes the way the workbench's cuts do it
 * (workbench/field_cut.ts), cropped to the free air and the board, PML left out.
 *
 *   npm run --silent tsx -- site/figures/lpda_render/solve_field_volume.ts <project.json> <out dir> <GHz> [<GHz> ...]
 *
 * Writes <out dir>/field-volume.json (node coordinates in mm, the top copper's height above the stackup's bottom, the frequencies, the
 * solve's stop) and field-volume.f32: per frequency, per component Ex, Ey, Ez, re then im, nx * ny * nz values
 * with x fastest. Values are in the solver's normalized units: only ratios mean anything.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { projectRunControl } from '../../../src/engine/config';
import { Fdtd3D } from '../../../src/engine/fdtd3d';
import { volumeDftIndex, type VolumeDftComponent } from '../../../src/engine/volume_dft';
import type { ExcitationConfig } from '../../../src/engine/types';
import { createNodeGpuDevice } from '../../../src/node/gpu_device';
import { rasterise } from '../../../src/project/rasterise';
import { resolveProject } from '../../../src/project/resolve';
import { parseProject } from '../../../src/project/schema';

const E_COMPONENTS: readonly VolumeDftComponent[] = ['ex', 'ey', 'ez'];
const AXIS_OF: Record<string, 0 | 1 | 2> = { ex: 0, ey: 1, ez: 2 };

/** Stencil onto node n along one axis for a component half a cell off the node there (field_cut.ts's stencil). */
function halfCellStencil(lines: Float64Array, n: number): Array<[number, number]> {
  if (n === 0) return [[0, 1]];
  if (n === lines.length - 1) return [[n - 1, 1]];
  const below = lines[n] - lines[n - 1], above = lines[n + 1] - lines[n];
  return [[n - 1, above / (below + above)], [n, below / (below + above)]];
}

async function main(): Promise<void> {
  const [projectPath, outDir, ...ghzArgs] = process.argv.slice(2);
  if (!projectPath || !outDir || ghzArgs.length === 0) throw new Error('usage: solve_field_volume.ts <project.json> <out dir> <GHz> [<GHz> ...]');
  const frequenciesGHz = ghzArgs.map(Number);
  if (frequenciesGHz.some((f) => !(f > 0))) throw new Error(`frequencies must be positive GHz, got ${ghzArgs.join(' ')}`);
  const project = parseProject(JSON.parse(readFileSync(projectPath, 'utf8')));
  const { model, coaxPorts } = rasterise(project);
  if (coaxPorts.length) throw new Error('this script drives lumped ports only');
  const resolved = resolveProject(project);
  const port = project.ports[resolved.excite[0]];
  // The stackup's bottom is z = 0 and copper layers are sheets, so the top copper sits at the dielectrics' total thickness.
  const boardTopMm = resolved.stackup.reduce((top, layer) => top + (layer.type === 'copper' ? 0 : layer.thicknessMm), 0);
  // That holds where the mesh keeps the stackup's own thicknesses; a uniform mesh rounds them to whole cells.
  if (!model.mesh.z.some((z) => Math.abs(z - boardTopMm) < 1e-6)) {
    throw new Error(`no mesh plane at the stackup's top, ${boardTopMm} mm: this script needs a mesh that keeps the stackup's thicknesses (mesh.graded)`);
  }
  const a = project.analysis;
  const exc: ExcitationConfig = { fMinGHz: a.f_min_ghz, fMaxGHz: a.f_max_ghz, nFreq: a.n_freq, z0: port.reference_impedance_ohm };
  const control = projectRunControl(a.stop, model.grid);
  const { nx, ny, nz } = model.grid;
  console.log(`${project.name}: ${nx}x${ny}x${nz} cells, up to ${control.maxSteps} steps, field volume at ${frequenciesGHz.join(', ')} GHz`);

  const { device, adapterName } = await createNodeGpuDevice();
  const engine = new Fdtd3D(device, model.grid, control.maxSteps, adapterName);
  const t0 = performance.now();
  let accumulators: Float32Array;
  let run;
  try {
    engine.load(model, exc);
    engine.enableVolumeDft(frequenciesGHz.map((f) => f * 1e9));
    run = await engine.run({ control, activePort: resolved.excite[0],
      onProgress: (steps: number, decayDb: number) => steps % 5000 < control.energyCheckEverySteps && console.log(`  step ${steps}, energy down ${decayDb.toFixed(1)} dB`) });
    accumulators = await engine.readVolumeDft();
  } finally {
    engine.destroy();
  }
  console.log(`solved in ${((performance.now() - t0) / 60000).toFixed(1)} min on ${adapterName}: ${run.v.length} steps, energy down ${run.energyDecayDb.toFixed(1)} dB`);

  // Free air and the board only: the PML's fields are not fields.
  const pml = model.cpml.faces;
  const ranges = [[pml.xLow, nx - 1 - pml.xHigh], [pml.yLow, ny - 1 - pml.yHigh], [pml.zLow, nz - 1 - pml.zHigh]];
  const lines = [model.mesh.x, model.mesh.y, model.mesh.z];
  const kept = ranges.map(([first, last]) => last - first + 1);
  const cells = kept[0] * kept[1] * kept[2];
  const layout = { nx, ny, nz, frequencies: frequenciesGHz.length };
  const out = new Float32Array(frequenciesGHz.length * E_COMPONENTS.length * 2 * cells);
  frequenciesGHz.forEach((_, f) => E_COMPONENTS.forEach((component, c) => {
    const axis = AXIS_OF[component];
    const reBase = (f * E_COMPONENTS.length + c) * 2 * cells;
    for (let k = 0; k < kept[2]; k++) for (let j = 0; j < kept[1]; j++) for (let i = 0; i < kept[0]; i++) {
      const node = [ranges[0][0] + i, ranges[1][0] + j, ranges[2][0] + k];
      let re = 0, im = 0;
      for (const [n, w] of halfCellStencil(lines[axis], node[axis])) {
        const at = [...node];
        at[axis] = n;
        const p = volumeDftIndex(layout, f, component, at[0], at[1], at[2]);
        re += w * accumulators[p];
        im += w * accumulators[p + 1];
      }
      const index = i + kept[0] * (j + kept[1] * k);
      out[reBase + index] = re;
      out[reBase + cells + index] = im;
    }
  }));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'field-volume.f32'), Buffer.from(out.buffer));
  const nodes = (axis: number) => Array.from(lines[axis].slice(ranges[axis][0], ranges[axis][1] + 1), (v) => Number(v.toFixed(4)));
  writeFileSync(join(outDir, 'field-volume.json'), JSON.stringify({
    project: project.name, frequencies_ghz: frequenciesGHz, components: E_COMPONENTS, layout: 'frequency, component, re then im, k, j, i (i fastest)',
    x_mm: nodes(0), y_mm: nodes(1), z_mm: nodes(2), board_top_z_mm: boardTopMm,
    steps: run.v.length, energy_decay_db: Number(run.energyDecayDb.toFixed(1)), solver: `WGSL on ${adapterName}`,
  }, null, 1) + '\n');
  console.log(`wrote ${join(outDir, 'field-volume.f32')} (${kept.join(' x ')} nodes, ${(out.byteLength / 2 ** 20).toFixed(0)} MiB)`);
}

main().catch((error) => { console.error(error); process.exit(1); });
