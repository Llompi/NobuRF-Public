import { describe, expect, it } from 'vitest';
import type { LineMode, LineSolution } from '../src/fem/line_section';
import { MESH_ERROR_PER_CHANGE, meshChanges, meshErrorBar } from '../src/fem/mode_report';
import { meshErrorBarLine } from '../src/node/modes_command';
import {
  crossSectionFrequencies, crossSectionReport, formatErrorBar, lineCut, pictureSection, pictureWindow, roundUpGHz, solvableFrequencies, zPiComparison,
} from '../src/workbench/cross_section';

/** A solved mode with only the figures the report reads. */
function mode(frequencyGHz: number, epsEff: number, z0: number, parity: LineMode['parity'] = null, extra: Partial<LineMode> = {}): LineMode {
  return {
    frequencyGHz, betaPerMm: [0, 0], epsEff, attenuationDbPerMm: 0.01, conductors: [], zPiOhm: [z0, 0], zPvOhm: [z0 * 1.01, 0], powerW: [1, 0], zViOhm: [z0, 0],
    parity, conductorLossDbPerMm: 0.002, conductorLossSingular: true, residual: 1e-9, ...extra,
  };
}
const solution = (modes: LineMode[]): LineSolution => ({ modes, unknowns: 1000, cells: { x: 40, y: 20 } });

describe('where the cross-section is cut', () => {
  it('cuts a two-port line halfway, across the direction the ports lie along', () => {
    expect(lineCut([{ id: 'p1', xMm: 0, yMm: -18 }, { id: 'p2', xMm: 0, yMm: 18 }], undefined)).toEqual({ ok: true, at: [0, 0], along: 'y', kind: 'line' });
    expect(lineCut([{ id: 'p1', xMm: -5, yMm: 2 }, { id: 'p2', xMm: 7, yMm: 2 }], undefined)).toEqual({ ok: true, at: [1, 2], along: 'x', kind: 'line' });
  });

  it('cuts a pair between the midpoints of its two ends', () => {
    const ports = [{ id: 'p1', xMm: -4, yMm: -18 }, { id: 'n1', xMm: 4, yMm: -18 }, { id: 'p2', xMm: -4, yMm: 18 }, { id: 'n2', xMm: 4, yMm: 18 }];
    const pairs = [{ id: 'D1', positive: 'p1', negative: 'n1' }, { id: 'D2', positive: 'p2', negative: 'n2' }];
    expect(lineCut(ports, pairs)).toEqual({ ok: true, at: [0, 0], along: 'y', kind: 'pair' });
  });

  it('says why in words when there is no line to cut', () => {
    const ports = [{ id: 'a', xMm: 0, yMm: 0 }, { id: 'b', xMm: 3, yMm: 4 }];
    expect(lineCut(ports, undefined)).toEqual({ ok: false, reason: expect.stringMatching(/parallel to x or y/) });
    expect(lineCut([...ports, { id: 'c', xMm: 1, yMm: 1 }, { id: 'd', xMm: 2, yMm: 2 }], undefined)).toEqual({ ok: false, reason: expect.stringMatching(/Differential tab/) });
    expect(lineCut([ports[0]], undefined)).toEqual({ ok: false, reason: expect.stringMatching(/two ports, or a pair with four/) });
  });
});

describe('the frequencies of the cross-section', () => {
  it('takes the FDTD fit frequencies, so the two sit row by row, else the band ends and middle', () => {
    expect(crossSectionFrequencies({ analysis: { f_min_ghz: 0.02, f_max_ghz: 4.9 }, outputs: { zin_at_ghz: [2.45, 1.225, 3.675, 2.45] } } as never)).toEqual([1.225, 2.45, 3.675]);
    expect(crossSectionFrequencies({ analysis: { f_min_ghz: 1, f_max_ghz: 5 }, outputs: { zin_at_ghz: [] } } as never)).toEqual([1, 3, 5]);
  });

  it('starts at the lowest frequency the mesh can solve, rounded up, when the band goes below it', () => {
    expect(roundUpGHz(0.012341)).toBe(0.0124);
    expect(roundUpGHz(2.5)).toBe(2.5);
    for (const ghz of [0.0151 * (1 + 1e-12), 0.0151, 1.0000000001, 3.675]) expect(roundUpGHz(ghz)).toBeGreaterThanOrEqual(ghz);
    expect(solvableFrequencies([1, 2, 3], 0.5)).toEqual({ frequenciesGHz: [1, 2, 3], startsAtGHz: null });
    expect(solvableFrequencies([0.01, 0.02, 3], 0.0151)).toEqual({ frequenciesGHz: [0.0151, 0.02, 3], startsAtGHz: 0.0151 });
    expect(solvableFrequencies([0.01, 0.02], 0.5)).toEqual({ frequenciesGHz: [0.5], startsAtGHz: 0.5 });
  });
});

describe('the cross-section report', () => {
  it('gives a line Z0, eps_eff and dielectric loss per frequency, with twice the refine 0 to 1 change as the mesh error bar', () => {
    const coarse = solution([mode(1, 3.3, 50), mode(3, 3.32, 49.8)]);
    const fine = solution([mode(3, 3.31, 49.9)]);
    const report = crossSectionReport('line', coarse, fine, ['material "FR-4": held at every frequency']);
    expect(report.rows.map((r) => [r.fGHz, r.z0Ohm, r.epsEff, r.dielectricLossDbPerMm, r.conductorLossDbPerMm])).toEqual([[1, 50, 3.3, 0.01, null], [3, 49.8, 3.32, 0.01, null]]);
    expect(report.conductorLoss).toBe('singular');
    expect(report.errorBar!.epsEff.absolute).toBeCloseTo(2 * 0.01, 12);
    expect(report.errorBar!.z0Ohm!.absolute).toBeCloseTo(2 * 0.1, 12);
    expect(report.errorBar!.z0Ohm!.relative).toBeCloseTo((2 * 0.1) / 49.8, 12);
    expect(report.errorBar!.checkedAtGHz).toEqual([3]);
    expect(report.notes).toEqual(['Material "FR-4": held at every frequency.']);
  });

  it('keeps a finite conductor loss and says when the copper has none', () => {
    const finite = crossSectionReport('line', solution([mode(1, 3, 50, null, { conductorLossSingular: false })]), solution([mode(1, 3, 50)]), []);
    expect(finite.rows[0].conductorLossDbPerMm).toBe(0.002);
    expect(finite.conductorLoss).toBe('finite');
    const lossless = crossSectionReport('line', solution([mode(1, 3, 50, null, { conductorLossSingular: false, conductorLossDbPerMm: null })]), solution([mode(1, 3, 50)]), []);
    expect(lossless.conductorLoss).toBe('lossless');
  });

  it('gives a pair Zdiff = 2 Z_odd and Zcomm = Z_even / 2, with their error bars', () => {
    const coarse = solution([mode(2, 3.5, 52, 'even'), mode(2, 3.3, 48, 'odd')]);
    const fine = solution([mode(2, 3.51, 52.4, 'even'), mode(2, 3.29, 47.9, 'odd')]);
    const report = crossSectionReport('pair', coarse, fine, []);
    expect(report.pairs).toEqual([{ fGHz: 2, zDiffOhm: 96, zCommOhm: 26 }]);
    expect(report.errorBar!.zDiffOhm!.absolute).toBeCloseTo(2 * 2 * 0.1, 9);
    expect(report.errorBar!.zCommOhm!.absolute).toBeCloseTo((2 * 0.4) / 2, 9);
    expect(report.errorBar!.epsEff.absolute).toBeCloseTo(2 * 0.01, 9);
    expect(report.errorBar!.z0Ohm).toBeNull();
  });

  it('has no error bar, and says why, when the finer mesh finds fewer modes', () => {
    const report = crossSectionReport('pair', solution([mode(2, 3.5, 52, 'even'), mode(2, 3.3, 48, 'odd')]), solution([mode(2, 3.5, 52, 'even')]), []);
    expect(report.errorBar).toBeNull();
    expect(report.errorBarProblem).toMatch(/fewer modes/);
  });

  it('has no error bar, and says why, when the check mesh was not solved or a parity is missing at the checked frequency', () => {
    const line = crossSectionReport('line', solution([mode(1, 3.3, 50)]), null, [], 'the finer check mesh solves only from 0.03 GHz, above 0.02 GHz');
    expect(line.errorBar).toBeNull();
    expect(line.errorBarProblem).toMatch(/only from 0.03 GHz/);
    expect(line.mesh.finerCells).toBeNull();
    // Both modes at the checked 3 GHz came out even: the pair keeps its 2 GHz row, without a Zdiff bar.
    const pair = crossSectionReport('pair', solution([mode(2, 3.5, 52, 'even'), mode(2, 3.3, 48, 'odd'), mode(3, 3.5, 52, 'even'), mode(3, 3.6, 60, 'even')]), solution([mode(3, 3.5, 52.1, 'even'), mode(3, 3.6, 60, 'even')]), []);
    expect(pair.pairs.map((p) => p.fGHz)).toEqual([2]);
    expect(pair.errorBar!.zDiffOhm).toBeNull();
  });

  it('refuses a pair with no frequency holding both modes', () => {
    expect(() => crossSectionReport('pair', solution([mode(2, 3.5, 52, 'even')]), solution([mode(2, 3.5, 52, 'even')]), [])).toThrow(/both the even and the odd mode/);
  });

  it('gives a line Z_VI as its Z0, the FDTD fit\'s definition, and says how Z_PI sits against it', () => {
    const report = crossSectionReport('line', solution([mode(2, 3.3, 49, null, { zViOhm: [50, 0] })]), solution([mode(2, 3.3, 49.1, null, { zViOhm: [50.2, 0] })]), []);
    expect(report.rows[0].z0Ohm).toBe(50);
    expect(report.rows[0].zPiOhm).toBe(49);
    expect(report.errorBar!.z0Ohm!.absolute).toBeCloseTo(2 * 0.2, 9);
    expect(zPiComparison([{ z0Ohm: 50, zPiOhm: 49 }, { z0Ohm: 51, zPiOhm: 49 }])).toBe('reads 2.0 to 3.9 % lower here');
    expect(zPiComparison([{ z0Ohm: 49, zPiOhm: 50 }])).toBe('reads 2.0 % higher here');
  });

  it('formats an error bar with its relative part', () => {
    expect(formatErrorBar({ absolute: 0.123456, relative: 0.00246 }, 2, ' Ω')).toBe('±0.12 Ω (0.25\u00a0%)');
  });
});

describe('the shared mesh error bar', () => {
  it('is MESH_ERROR_PER_CHANGE times the largest change, and the command line prints the same', () => {
    const changes = meshChanges([mode(3, 3.3, 50)], [mode(3, 3.31, 50.2)]);
    const bar = meshErrorBar(changes);
    expect(bar.ok && bar.zPiOhm!.absolute).toBeCloseTo(MESH_ERROR_PER_CHANGE * 0.2, 9);
    expect(meshErrorBarLine(changes, 0)).toMatch(/eps_eff 0\.0200 \(0\.61 %\), Z_PI 0\.40 ohm \(0\.80 %\), Z_PV 0\.40 ohm \(0\.80 %\), Z_VI 0\.40 ohm \(0\.80 %\) at most, twice what refine 0 to 1 moves them, checked at 3 GHz$/);
  });
});

describe('the picture section', () => {
  it('boxes the strip in closer than the numbers do, keeping the strip, the floor and the substrate in place', () => {
    const full = {
      widthMm: 60, heightMm: 60,
      dielectrics: [{ x0: 0, x1: 60, y0: 0, y1: 1.6, epsR: 4.4 }],
      conductors: [{ name: 'gnd', ground: true, x0: 0, x1: 60, y0: 0, y1: 0 }, { name: 'top:1', x0: 28.5, x1: 31.5, y0: 1.6, y1: 1.6 }, { name: 'far', ground: true, x0: 2, x1: 4, y0: 1.6, y1: 1.6 }],
    };
    const near = pictureSection(full);
    const window = pictureWindow(full);
    expect(near.widthMm).toBeCloseTo(2 * (window.x1 - window.x0), 9);
    expect(near.heightMm).toBeCloseTo(window.y1 + (window.y1 - window.y0), 9);
    expect(near.conductors.map((c) => c.name)).toEqual(['gnd', 'top:1']);
    const strip = near.conductors[1];
    expect((strip.x0 + strip.x1) / 2).toBeCloseTo(near.widthMm / 2, 9);
    expect(near.dielectrics[0]).toMatchObject({ x0: 0, x1: near.widthMm, y0: 0, y1: 1.6, epsR: 4.4 });
  });
});
