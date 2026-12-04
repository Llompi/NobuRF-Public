import { describe, expect, it } from 'vitest';
import { CpuFdtd } from '../src/engine/fdtd_cpu';
import { scatteringMatrix, type ScatteringResult } from '../src/engine/port_dft';
import { bandDriveDb, LOW_DRIVE_STOP_DB, lowDriveWarning, sourceParams, sourceValue } from '../src/engine/source';
import type { ExcitationConfig } from '../src/engine/types';
import { rasterise } from '../src/project/rasterise';
import { parseProject } from '../src/project/schema';
import { newProject } from '../src/workbench/new_project';

const slow = process.env.SKIP_SLOW ? it.skip : it;

/** |DFT| of the sampled pulse at fGHz, by direct sum. */
function pulseMagnitude(fMinGHz: number, fMaxGHz: number, fGHz: number): number {
  const p = sourceParams({ fMinGHz, fMaxGHz, nFreq: 2, z0: 50 });
  const dt = p.tauSec / 200;
  let re = 0;
  let im = 0;
  for (let t = 0; t < 2 * p.t0Sec; t += dt) {
    const v = sourceValue(p, t);
    re += v * Math.cos(2 * Math.PI * fGHz * 1e9 * t);
    im -= v * Math.sin(2 * Math.PI * fGHz * 1e9 * t);
  }
  return Math.hypot(re, im);
}

describe('source pulse drive across the band', () => {
  it('bandDriveDb matches the pulse spectrum computed numerically', () => {
    for (const [fMin, fMax] of [[0.05, 10], [4.5, 7.5], [0.25, 6.5], [1, 10]] as const) {
      const center = (fMin + fMax) / 2;
      for (const f of [fMin, fMax]) {
        const numeric = 20 * Math.log10(pulseMagnitude(fMin, fMax, f) / pulseMagnitude(fMin, fMax, center));
        // bandDriveDb is relative to the band's peak, which sits a hair above fc on a near-DC band.
        expect(Math.abs(bandDriveDb(fMin, fMax, f) - (numeric + bandDriveDb(fMin, fMax, center)))).toBeLessThan(0.05);
      }
    }
  });

  it('gives a band away from DC -2.2 dB at its edges and a band from f_max / 200 about -40 dB at f_min', () => {
    expect(bandDriveDb(4.5, 7.5, 4.5)).toBeCloseTo(-2.17, 1);
    expect(bandDriveDb(0.05, 10, 0.05)).toBeLessThan(-39);
  });

  it('warns only when the weakest frequency gets under -20 dB and the stop is under 60 dB', () => {
    expect(lowDriveWarning(4.5, 7.5, 40)).toBeNull();
    expect(lowDriveWarning(1, 10, 40)).toBeNull();
    expect(lowDriveWarning(0.05, 10, 60)).toBeNull();
    const warning = lowDriveWarning(0.05, 10, 40)!;
    expect(warning).toMatch(/0\.05 GHz gets 39 dB less drive than the band's peak/);
    expect(warning).toMatch(/energy_decay_db to 60/);
  });

  it('still warns at a 60 dB stop when the deficit is deeper than the one measured', () => {
    expect(bandDriveDb(0.01, 10, 0.01)).toBeLessThan(-50);
    expect(lowDriveWarning(0.01, 10, 60)).toMatch(/No stop has been measured to cover a deficit this deep/);
  });

  it('leaves the line and pair templates, which start at f_max / 200, without the warning', () => {
    for (const template of ['line', 'pair'] as const) {
      const json: any = newProject({ template, name: template, frequencyGHz: 5, substrate: 'RO4350B', thicknessMm: 0.762 });
      const a = json.analysis;
      expect(lowDriveWarning(a.f_min_ghz, a.f_max_ghz, a.stop.energy_decay_db)).toBeNull();
    }
  });
});

/**
 * The workbench line template (new_project.ts): a 50 ohm line on 0.762 mm RO4350B over a finite ground in open
 * space, its band from f_max / 200, coarsened to 1 mm cells and lossless so the test runs in about a minute.
 */
function lineS(energyDecayDb: number): { s: ScatteringResult; warnings: string[] } {
  const json: any = newProject({ template: 'line', name: 'line', frequencyGHz: 5, substrate: 'RO4350B', thicknessMm: 0.762 });
  json.materials = { RO4350B: { eps_r: 3.66, tan_delta: 0 } };
  for (const layer of json.stackup) if (layer.type === 'copper') layer.material = 'pec';
  json.mesh = { ...json.mesh, cell: '1 mm', graded: { edge_cell: '0.3 mm', dielectric_cells: 2, max_growth: 1.4 } };
  json.analysis = { ...json.analysis, n_freq: 21, stop: { energy_decay_db: energyDecayDb, max_steps: 60_000 } };
  expect(json.analysis.f_min_ghz).toBe(0.05);
  const project = parseProject(json);
  const { model, warnings } = rasterise(project);
  const a = project.analysis;
  const exc: ExcitationConfig = { fMinGHz: a.f_min_ghz, fMaxGHz: a.f_max_ghz, nFreq: a.n_freq, z0: 50 };
  const control = { maxSteps: a.stop.max_steps, stopAtEnergyDecayDb: a.stop.energy_decay_db, energyCheckEverySteps: 100 };
  const solver = new CpuFdtd(model);
  const runs = [0, 1].map((activePort) => ({ activePort, samples: solver.run(exc, control, undefined, activePort) }));
  return { s: scatteringMatrix(runs, [50, 50], exc), warnings };
}

const s21PhaseDeg = (s: ScatteringResult, m: number) => (Math.atan2(s.im[1][0]![m], s.re[1][0]![m]) * 180) / Math.PI;

describe('what the low drive costs', () => {
  slow('at a 40 dB stop the line template reads S21 at 0.05 GHz over 3 degrees off, and the 60 dB the warning names fixes it', () => {
    const reference = lineS(100).s; // rung down far enough that the truncation residue is negligible
    const short = lineS(40);
    const raised = lineS(LOW_DRIVE_STOP_DB);
    expect(short.warnings.some((w) => /energy_decay_db to 60/.test(w))).toBe(true);
    expect(raised.warnings.some((w) => /less drive/.test(w))).toBe(false);
    const error = (s: ScatteringResult) => Math.abs(s21PhaseDeg(s, 0) - s21PhaseDeg(reference, 0));
    expect(error(short.s)).toBeGreaterThan(3);
    expect(error(raised.s)).toBeLessThan(0.5);
    // src/verify/checks.ts: a run stopped at a decay of D dB leaves under 2 x 10^(-D/20) in each S entry where the
    // drive is full, and more where it is low (measured 9e-3 at 40 dB, and 8.6 times the worst of that, 19 dB, at 0.05 GHz).
    const residue = (s: ScatteringResult, m: number) => Math.hypot(s.re[1][0]![m] - reference.re[1][0]![m], s.im[1][0]![m] - reference.im[1][0]![m]);
    const fullDrive = Array.from(reference.fGHz).flatMap((f, m) => (bandDriveDb(0.05, 10, f) > -3 ? [m] : []));
    const worstFull = Math.max(...fullDrive.map((m) => residue(short.s, m)));
    expect(worstFull).toBeLessThan(2 * 10 ** (-40 / 20));
    expect(Math.max(...fullDrive.map((m) => residue(raised.s, m)))).toBeLessThan(2 * 10 ** (-LOW_DRIVE_STOP_DB / 20));
    expect(residue(short.s, 0) / worstFull).toBeGreaterThan(10 ** (15 / 20));
    // 0.55 GHz (-19 dB of drive, just above LOW_DRIVE_DB) reads no worse than full drive.
    expect(reference.fGHz[1]).toBeCloseTo(0.5475, 3);
    expect(residue(short.s, 1)).toBeLessThan(worstFull);
  }, 600_000);
});
