/**
 * Solves a half-wave dipole with the CPU engine and writes the field that its electric field lines are
 * drawn from, for the homepage's moving background (site/assets/field-lines.<hash>.js).
 *
 *   npx tsx site/figures/field_lines/solve_dipole_field_lines.ts <out dir>
 *
 * A dipole is symmetric around its own axis, so Ampere's law gives E = curl(H) / (j w eps) as
 * E = grad(rho H_phi) x phi / (j w eps rho): E runs along the contours of psi = rho H_phi / j at every
 * instant. rho is the distance from the axis. H_phi is read on the plane that holds the axis, one
 * frequency, as a phasor. E is read on the same plane too, only to measure how well that holds here.
 *
 * Writes <out dir>/dipole-plane.json: node positions in mm along the axis (x) and away from it (y), then
 * Hz, Ex and Ey as phasors, x fastest; build_table.mjs turns Hz into psi. Values are in the solver's normalized units: only ratios mean anything.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectRunControl, timestepSec } from '../../../src/engine/config';
import { CpuFdtd, type StepRecorder } from '../../../src/engine/fdtd_cpu';
import type { ExcitationConfig } from '../../../src/engine/types';
import { rasterise } from '../../../src/project/rasterise';
import { parseProject } from '../../../src/project/schema';

const FREQUENCY_GHZ = 3;

const outDir = process.argv[2];
if (!outDir) throw new Error('usage: solve_dipole_field_lines.ts <out dir>');

const project = parseProject(JSON.parse(readFileSync(new URL('./dipole.json', import.meta.url), 'utf8')));
const { model } = rasterise(project);
const { nx, ny, nz } = model.grid;
const { x, y, z } = model.mesh;
const pml = model.cpml.faces;
const cells = nx * ny * nz;

// The plane halfway through the gap between the two arms: Hz crosses it at nodes, Ex and Ey lie in it.
const gapMm = 1;
const planeK = z.findIndex((zMm) => Math.abs(zMm - gapMm / 2) < 1e-6);
if (planeK < 0) throw new Error(`no mesh plane at the middle of the gap, z = ${gapMm / 2} mm`);

const accumulated = { hz: phasorPlane(), ex: phasorPlane(), ey: phasorPlane() };
function phasorPlane() {
  return { re: new Float64Array(nx * ny), im: new Float64Array(nx * ny) };
}

const dtSec = timestepSec(model.grid);
const omega = 2 * Math.PI * FREQUENCY_GHZ * 1e9;
const recorder: StepRecorder = {
  afterStep(stepIndex, sim) {
    if (stepIndex % 500 === 0) console.log(`  step ${stepIndex}`);
    const planeStart = nx * ny * planeK;
    accumulate(accumulated.hz, sim.h, 2 * cells + planeStart, (stepIndex + 0.5) * dtSec);
    accumulate(accumulated.ex, sim.e, planeStart, (stepIndex + 1) * dtSec);
    accumulate(accumulated.ey, sim.e, cells + planeStart, (stepIndex + 1) * dtSec);
  },
};
function accumulate(phasor: { re: Float64Array; im: Float64Array }, field: Float32Array, start: number, timeSec: number): void {
  const cosine = Math.cos(omega * timeSec), sine = -Math.sin(omega * timeSec);
  for (let n = 0; n < nx * ny; n++) {
    phasor.re[n] += field[start + n] * cosine;
    phasor.im[n] += field[start + n] * sine;
  }
}

const analysis = project.analysis;
const excitation: ExcitationConfig = { fMinGHz: analysis.f_min_ghz, fMaxGHz: analysis.f_max_ghz, nFreq: analysis.n_freq, z0: 73 };
console.log(`${nx} x ${ny} x ${nz} cells, plane k = ${planeK}, up to ${model.grid.stepsPerRun} steps`);
const startedAt = performance.now();
const run = new CpuFdtd(model).run(excitation, projectRunControl(analysis.stop, model.grid), recorder);
const steps = run.v.length;
console.log(`solved in ${((performance.now() - startedAt) / 1000).toFixed(0)} s: ${steps} steps, energy down ${run.energyDecayDb.toFixed(1)} dB`);

const interior = { i: [pml.xLow, nx - 1 - pml.xHigh], j: [pml.yLow, ny - 1 - pml.yHigh] };
const round = (value: number) => Number(value.toPrecision(5));
const crop = (values: Float64Array) => {
  const kept: number[] = [];
  for (let j = interior.j[0]; j <= interior.j[1]; j++) for (let i = interior.i[0]; i <= interior.i[1]; i++) kept.push(round(values[i + nx * j]));
  return kept;
};
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'dipole-plane.json'), JSON.stringify({
  frequency_ghz: FREQUENCY_GHZ,
  steps,
  energy_decay_db: round(run.energyDecayDb),
  x_mm: Array.from(x.slice(interior.i[0], interior.i[1] + 1), round),
  y_mm: Array.from(y.slice(interior.j[0], interior.j[1] + 1), round),
  // Yee positions: Hz sits half a cell up in x and y from node (i, j), Ex half a cell up in x, Ey half a cell up in y.
  hz: { re: crop(accumulated.hz.re), im: crop(accumulated.hz.im) },
  ex: { re: crop(accumulated.ex.re), im: crop(accumulated.ex.im) },
  ey: { re: crop(accumulated.ey.re), im: crop(accumulated.ey.im) },
}));
