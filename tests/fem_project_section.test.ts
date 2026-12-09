import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { signalConductors, solveLineSection } from '../src/fem/line_section';
import { crossSectionOfProject, CrossSectionError } from '../src/fem/project_section';
import { runModesCommand } from '../src/node/modes_command';
import { parseProject } from '../src/project/schema';
import { rect, twoPortLineJson } from './project_fixtures';

/** Coarse enough to solve in well under a second, fine enough that the modes are the right ones. */
const COARSE = { fineMm: 0.05, maxMm: 0.5 };

/** twoPortLineJson's 2 mm microstrip on 1 mm FR-4, on a 20 mm wide board. */
function microstripJson(): Record<string, any> {
  const json = twoPortLineJson();
  json.board.outline = rect('-10 mm', '-half_len', '10 mm', 'half_len');
  json.geometry.gnd[0].polygon = rect('-10 mm', '-half_len', '10 mm', 'half_len');
  json.geometry.top = [json.geometry.top[0]];
  return json;
}

/** Two 1 mm strips 1 mm apart, centred on x = 0. */
function coupledPairJson(): Record<string, any> {
  const json = microstripJson();
  json.geometry.top = [
    { id: 'p', op: 'add', polygon: rect('-1.5 mm', '-half_len', '-0.5 mm', 'half_len') },
    { id: 'n', op: 'add', polygon: rect('0.5 mm', '-half_len', '1.5 mm', 'half_len') },
  ];
  return json;
}

describe('crossSectionOfProject', () => {
  it('cuts a microstrip into one zero-thickness strip of its width at the top of the substrate, over its ground plane', () => {
    const { section, notes, offsetMm, layerZMm } = crossSectionOfProject(parseProject(microstripJson()), { at: [0, 5], along: 'y' });
    // Half-width: the strip's 1 mm reach plus 20 substrates (20 mm, as much as 10 strip widths): 21 mm each side.
    expect(offsetMm).toBeCloseTo(-21, 9);
    expect(section.widthMm).toBeCloseTo(42, 9);
    // The 20 mm board ends inside the window, so its ground plane stands in the box, its own width, with
    // 20 stack heights of air below it and above the 1 mm stack.
    expect(layerZMm).toEqual({ gnd: 20, top: 21 });
    expect(section.heightMm).toBeCloseTo(41, 9);
    const [substrate] = section.dielectrics;
    expect([substrate.x0, substrate.x1, substrate.y0, substrate.y1, substrate.epsR, substrate.tanDelta].map((v) => +v!.toFixed(9))).toEqual([11, 31, 20, 21, 4.4, 0.02]);
    const [ground, strip] = section.conductors;
    expect(ground).toMatchObject({ name: 'gnd:1', y0: 20, y1: 20, ground: true });
    expect([ground.x0, ground.x1].map((v) => +v.toFixed(9))).toEqual([11, 31]);
    expect(strip.name).toBe('top:1');
    expect(strip.ground).toBeUndefined();
    expect([strip.x0, strip.x1, strip.y0, strip.y1].map((v) => +v.toFixed(9))).toEqual([20, 22, 21, 21]);
    expect(signalConductors(section).map((c) => c.name)).toEqual(['top:1']);
    expect(notes.join('\n')).toMatch(/board ends inside the window: it spans -10 to 10 mm of the -21 to 21 mm window, with air beyond its edge/);
    expect(notes.join('\n')).not.toMatch(/held at every frequency/);

    const solved = solveLineSection(section, { frequenciesGHz: [5], mesh: COARSE });
    expect(solved.modes).toHaveLength(1);
    // 2 mm on 1 mm FR-4: eps_eff about 3.3, Z0 about 50 ohm.
    expect(solved.modes[0].epsEff).toBeGreaterThan(3.1);
    expect(solved.modes[0].epsEff).toBeLessThan(3.6);
    expect(solved.modes[0].zPiOhm![0]).toBeGreaterThan(40);
    expect(solved.modes[0].zPiOhm![0]).toBeLessThan(60);
  });

  it('finds the same strip on a line that runs along x', () => {
    const json = microstripJson();
    const swap = (polygon: string[][]) => polygon.map(([x, y]) => [y, x]);
    json.board.outline = swap(json.board.outline);
    json.geometry.gnd[0].polygon = swap(json.geometry.gnd[0].polygon);
    json.geometry.top[0].polygon = swap(json.geometry.top[0].polygon);
    json.ports = json.ports.map((p: Record<string, any>) => ({ ...p, x: p.y, y: p.x }));
    const { section, offsetMm } = crossSectionOfProject(parseProject(json), { at: [5, 0], along: 'x' });
    expect(offsetMm).toBeCloseTo(-21, 9);
    const strip = section.conductors.find((c) => c.name === 'top:1')!;
    expect([strip.x0, strip.x1].map((v) => +v.toFixed(9))).toEqual([20, 22]);
  });

  it('cuts a coupled pair into two signal strips with even and odd modes', () => {
    const { section } = crossSectionOfProject(parseProject(coupledPairJson()), { at: [0, 0], along: 'y' });
    const signals = signalConductors(section);
    expect(signals.map((c) => c.name)).toEqual(['top:1', 'top:2']);
    const x = (v: number) => +(v + (-section.widthMm / 2)).toFixed(9); // back to board x: the window is centred on x = 0
    expect(signals.map((c) => [x(c.x0), x(c.x1)])).toEqual([[-1.5, -0.5], [0.5, 1.5]]);

    const solved = solveLineSection(section, { frequenciesGHz: [5], mesh: COARSE });
    expect(solved.modes.map((m) => m.parity).sort()).toEqual(['even', 'odd']);
    const even = solved.modes.find((m) => m.parity === 'even')!;
    const odd = solved.modes.find((m) => m.parity === 'odd')!;
    // The odd mode keeps more of its field in the air between the strips, and couples to a lower impedance.
    expect(odd.epsEff).toBeLessThan(even.epsEff);
    expect(odd.zPiOhm![0]).toBeLessThan(even.zPiOhm![0]);
  });

  it('gives thick copper with thickness "real", filling an inner foil with the dielectric above it', () => {
    const json = microstripJson();
    json.stackup = [
      { type: 'copper', name: 'gnd', material: 'pec' },
      { type: 'dielectric', name: 'core', material: 'FR-4', thickness: '1 mm' },
      { type: 'copper', name: 'mid', material: 'pec', thickness: '0.035 mm' },
      { type: 'dielectric', name: 'prepreg', material: 'RO4003C', thickness: '0.2 mm' },
      { type: 'copper', name: 'top', material: 'pec', thickness: '0.035 mm' },
    ];
    json.geometry.mid = [json.geometry.top[0]];
    json.geometry.top = [];
    json.ports = [{ id: 'p1', x: '0 mm', y: '-half_len', between: ['mid', 'gnd'], reference_impedance_ohm: 50 }];
    const { section, layerZMm } = crossSectionOfProject(parseProject(json), { at: [0, 5], along: 'y', thickness: 'real' });
    // The ground plane ends with the board, so it is a conductor in the box with its own foil thickness under the core.
    const groundFoilMm = section.conductors.find((c) => c.name === 'gnd:1')!;
    const foil = groundFoilMm.y1 - groundFoilMm.y0;
    expect(layerZMm.mid - layerZMm.gnd).toBeCloseTo(foil + 1, 9);
    expect(layerZMm.top - layerZMm.mid).toBeCloseTo(0.235, 9);
    const strip = section.conductors.find((c) => c.name === 'mid:1')!;
    expect(strip.y1 - strip.y0).toBeCloseTo(0.035, 9);
    const foilSlab = section.dielectrics.find((d) => Math.abs(d.y0 - layerZMm.mid) < 1e-9 && Math.abs(d.y1 - layerZMm.mid - 0.035) < 1e-9)!;
    expect(foilSlab.epsR).toBe(3.55);
  });

  it('puts a full top ground on the ceiling of a stripline', () => {
    const json = microstripJson();
    json.stackup = [
      { type: 'copper', name: 'gnd', material: 'pec' },
      { type: 'dielectric', name: 'lower', material: 'FR-4', thickness: '0.5 mm' },
      { type: 'copper', name: 'sig', material: 'pec' },
      { type: 'dielectric', name: 'upper', material: 'FR-4', thickness: '0.5 mm' },
      { type: 'copper', name: 'top', material: 'pec' },
    ];
    json.geometry.sig = [json.geometry.top[0]];
    json.geometry.top = [{ id: 'top-ground', op: 'add', polygon: json.geometry.gnd[0].polygon }];
    json.ports = [{ id: 'p1', x: '0 mm', y: '-half_len', between: ['sig', 'gnd'], reference_impedance_ohm: 50 }];
    const { section } = crossSectionOfProject(parseProject(json), { at: [0, 5], along: 'y' });
    expect(section.heightMm).toBeCloseTo(1, 9);
    expect(section.conductors.map((c) => [c.name, !!c.ground])).toEqual([['gnd:1', true], ['sig:1', false], ['top:1', true]]);
  });

  it('gives each dielectric its eps_r and tan_delta at the solve frequency, as the 3D solve models it', () => {
    const { section } = crossSectionOfProject(parseProject(microstripJson()), { at: [0, 5], along: 'y' });
    const [substrate] = section.dielectrics;
    // FR-4 with a loss tangent alone is Djordjevic-Sarkar, exact at the loss reference.
    const project = parseProject(microstripJson());
    const atReference = substrate.materialAtGHz!(project.analysis.loss_reference_ghz);
    expect(atReference.epsR).toBeCloseTo(4.4, 3);
    expect(atReference.tanDelta).toBeCloseTo(0.02, 4);
    // Its eps_r falls with frequency, about 2.9 % of 4.4 per decade at tan_delta 0.02.
    const tenTimes = substrate.materialAtGHz!(10 * project.analysis.loss_reference_ghz);
    expect(atReference.epsR - tenTimes.epsR).toBeGreaterThan(0.1);
    expect(atReference.epsR - tenTimes.epsR).toBeLessThan(0.15);
  });

  it('refuses a cut on bare laminate, off the board, or through no copper', () => {
    const project = parseProject(microstripJson());
    expect(() => crossSectionOfProject(project, { at: [5, 5], along: 'y', halfWidthMm: 2 })).toThrow(CrossSectionError);
    expect(() => crossSectionOfProject(project, { at: [5, 5], along: 'y', halfWidthMm: 2 })).toThrow(/no trace crosses the cut through \(5 mm, 5 mm\) along y/);
    expect(() => crossSectionOfProject(project, { at: [30, 0], along: 'y' })).toThrow(/off the board/);
    const bare = microstripJson();
    bare.geometry = { gnd: [], top: [] };
    expect(() => crossSectionOfProject(parseProject(bare), { at: [0, 0], along: 'y' })).toThrow(/no copper crosses the cut/);
  });
});

describe('noburf modes', () => {
  it('prints the modes, Zdiff and Zcomm of a pair and a mesh error bar, and writes the JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'noburf-modes-'));
    const projectPath = join(dir, 'pair.json');
    writeFileSync(projectPath, JSON.stringify(coupledPairJson()));
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    try {
      await runModesCommand([projectPath, '--at', '0,0', '--along', 'y', '--ghz', '5', '--json', join(dir, 'modes.json')]);
    } finally {
      log.mockRestore();
    }
    const text = lines.join('\n');
    expect(text).toMatch(/^mesh: \d+ x \d+ cells, \d+ unknowns \(refine 0\); error-bar mesh \d+ x \d+ cells, \d+ unknowns \(refine 1\)$/m);
    expect(text).toMatch(/^ {3}5\.000 {5}1 {4}(even| odd)/m);
    expect(text).toMatch(/^pair at 5 GHz: Zdiff = 2 Z_odd = [\d.]+ ohm, Zcomm = Z_even \/ 2 = [\d.]+ ohm/m);
    expect(text).toMatch(/^mesh error bar \(mesh discretization uncertainty only; .*\): eps_eff [\d.]+ \([\d.]+ %\), Z_PI [\d.]+ ohm \([\d.]+ %\).* at most, twice what refine 0 to 1 moves them/m);
    const json = JSON.parse(readFileSync(join(dir, 'modes.json'), 'utf8'));
    expect(json.modes).toHaveLength(2);
    expect(json.pairs).toHaveLength(1);
    const odd = json.modes.find((m: { parity: string }) => m.parity === 'odd');
    expect(json.pairs[0].z_diff_pi_ohm).toBeCloseTo(2 * odd.z_pi_ohm[0], 9);
    expect(json.mesh_error_bar.changes).toHaveLength(2);
  }, 180_000); // end to end, on the default box and mesh: the error-bar mesh halves every cell, four times the unknowns

  it('fails with the flag that is wrong', async () => {
    await expect(runModesCommand(['p.json', '--at', '0,0', '--along', 'z'])).rejects.toThrow('--along needs x or y, the direction the line runs; got z');
    await expect(runModesCommand(['p.json', '--at', '0'])).rejects.toThrow('--at needs a point in mm as x,y; got 0');
    await expect(runModesCommand(['p.json', '--along', 'y'])).rejects.toThrow(/name the cut with --at and --along/);
  });
});
