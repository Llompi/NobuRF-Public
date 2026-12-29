import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EXCITATION } from '../src/engine/config';
import { CpuFdtd } from '../src/engine/fdtd_cpu';
import { portSpectrum } from '../src/engine/port_dft';
import { FDTD_ONLY_WARNINGS } from '../src/fem/from_project';
import { planGrid, rasterise } from '../src/project/rasterise';
import { parseProject } from '../src/project/schema';
import { DEFAULT_EXAMPLE, examplesMenu, STARTERS } from '../src/workbench/examples';
import { crossPolarText, dipAndBandwidth } from '../src/workbench/results';

const slow = process.env.SKIP_SLOW ? it.skip : it;
const read = (path: string) => JSON.parse(readFileSync(`examples/${path}`, 'utf8'));

describe('the Examples menu', () => {
  const files = readdirSync('examples', { recursive: true, encoding: 'utf8' }).map((p) => p.replaceAll('\\', '/')).filter((p) => p.endsWith('.json'));
  const projects = files.filter((p) => read(p).noburf_project !== undefined);

  it('puts the starters first, then lists every other project once and no heat or stress setup', () => {
    const [starters, rest] = examplesMenu([...files, 'heat/board.heat.json', 'heat/board.stress.json']);
    expect(starters.options[0].path).toBe(DEFAULT_EXAMPLE);
    expect([...starters.options, ...rest.options].map((o) => o.path).sort()).toEqual([...projects].sort());
  });
});

describe('the opening example', () => {
  // A mesh change can move the dip off the title. A 30 dB stop is enough to find the dip, sooner than the file's 50 dB.
  slow('resonates at the frequency in its title', () => {
    const titleGHz = Number(/^([\d.]+) GHz /.exec(STARTERS[0].title)![1]);
    const project = parseProject(read(DEFAULT_EXAMPLE));
    const excitation = { ...DEFAULT_EXCITATION, fMinGHz: project.analysis.f_min_ghz, fMaxGHz: project.analysis.f_max_ghz, nFreq: 601 };
    const run = new CpuFdtd(rasterise(project).model).run(excitation, { maxSteps: project.analysis.stop.max_steps, stopAtEnergyDecayDb: 30, energyCheckEverySteps: 100 });
    const spectrum = portSpectrum(run, excitation);
    const dip = dipAndBandwidth(spectrum.fGHz, spectrum.s11Db, -10);
    expect(Math.abs(dip.f / titleGHz - 1)).toBeLessThan(0.01);
    expect(dip.db).toBeLessThan(-20);
  }, 1_800_000);

  it('shares its patch with the steered pair', () => {
    const [one, pair] = [read(DEFAULT_EXAMPLE), read('patch-pair-5g8-steered.json')];
    for (const name of ['patch_w', 'patch_l', 'feed_w', 'port_y', 'inset_d', 'inset_gap']) expect(pair.variables[name].value).toBe(one.variables[name].value);
  });
});

describe('the small-cell warning', () => {
  it('says where the cell is, and an eigenmode solve, which has no time step, drops it', () => {
    const warning = planGrid(parseProject(read(DEFAULT_EXAMPLE))).warnings.find((w) => w.startsWith('mesh: smallest cell'))!;
    expect(warning).toMatch(/^mesh: smallest cell 0\.\d+ mm, near y = -[\d.]+ mm, sets the time step: the solve takes 1\.\d times the steps of a 0\.25 mm cell/);
    expect(FDTD_ONLY_WARNINGS.some((pattern) => pattern.test(warning))).toBe(true);
  });
});

describe('cross-polar readout', () => {
  it('stops at −60 dB, below which it is rounding noise', () => {
    expect(crossPolarText(-118.9)).toBe('below −60 dB');
    expect(crossPolarText(-Infinity)).toBe('below −60 dB');
    expect(crossPolarText(-42.31)).toBe('−42.3 dB');
  });
});
