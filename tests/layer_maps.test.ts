import { describe, expect, it } from 'vitest';
import { ETA0 } from '../src/engine/config';
import { planeDftIndex, planeDftLength, type PlaneDftLayout } from '../src/engine/plane_dft';
import { sourceVoltsPeak } from '../src/engine/emc';
import { fieldPlanesFromDft, planeDftRequest, rmsScale, type MonitorPlanes } from '../src/workbench/plane_dft';
import { reactanceAsPart, reactancePartText } from '../src/workbench/reactance';
import { solveWorkbenchProject } from '../src/workbench/solve';
import { smallProjectJson, twoPortLineJson } from './project_fixtures';

describe('copper layer maps from the plane DFT', () => {
  // Two copper layers: the top at k = 4 with two dielectrics under it (mid cells 3 and 1), the bottom at k = 1 with none.
  const monitor: MonitorPlanes = {
    ezK: 2,
    layers: [
      { copperK: 4, toNextCopper: [{ ezK: 3, thicknessMm: 0.5 }, { ezK: 1, thicknessMm: 1.5 }] },
      { copperK: 1, toNextCopper: null },
    ],
  };

  it('asks for each plane once: Ez, H either side of every copper layer, and each dielectric mid-plane', () => {
    expect(planeDftRequest(monitor).sort()).toEqual([0, 1, 2, 3, 4]);
    expect(() => planeDftRequest({ ezK: 1, layers: [{ copperK: 0, toNextCopper: null }] })).toThrow(/no cell below/);
  });

  it('takes the voltage as minus the sum of mid-plane Ez times thickness, and the current from the H jump', () => {
    const layout: PlaneDftLayout = { nx: 2, ny: 2, planesK: planeDftRequest(monitor), frequenciesHz: [1e9] };
    const acc = new Float64Array(planeDftLength(layout));
    const put = (k: number, component: 'ez' | 'hx' | 'hy', re: number, im: number) => {
      const p = layout.planesK.indexOf(k);
      for (let c = 0; c < 4; c++) {
        const at = planeDftIndex(layout, p, 0, component, c % 2, Math.floor(c / 2));
        acc[at] = re;
        acc[at + 1] = im;
      }
    };
    put(3, 'ez', 2, 1);
    put(1, 'ez', -4, 0);
    // Hx jumps by 3 across the top sheet (plane 4 above, 3 below): Jy = dHx = 3 + 0.5j.
    put(4, 'hx', 3, 0.5);
    const [plane] = fieldPlanesFromDft(acc, layout, monitor);
    const top = plane.layers[0];
    // -(2 + j) 0.5e-3 - (-4) 1.5e-3 = 5e-3 - 0.5e-3 j.
    expect(top.voltage!.re[3]).toBeCloseTo(5e-3, 9);
    expect(top.voltage!.im[3]).toBeCloseTo(-0.5e-3, 9);
    expect(top.jy.re[3]).toBeCloseTo(3, 6);
    expect(top.jy.im[3]).toBeCloseTo(0.5, 6);
    expect(plane.layers[1].voltage).toBeNull();
    expect(plane.ez.re[0]).toBe(0);
  });
});

describe('real units from the drive power', () => {
  it('puts P = V^2 / (8 R) behind the reference resistance', () => {
    expect(sourceVoltsPeak(1, 50)).toBeCloseTo(20, 12);
    expect(sourceVoltsPeak(120, 50)).toBeCloseTo(Math.sqrt(48000), 9);
    expect(() => sourceVoltsPeak(0, 50)).toThrow(/positive/);
    expect(() => sourceVoltsPeak(1, -50)).toThrow(/positive/);
  });

  it('scales raw H to A/mm rms and raw E times metres to V rms, per volt of the source DFT', () => {
    const units = { dRefMm: 0.5, referenceOhm: 50, sourcePerFrequency: [[0, -4] as [number, number]] };
    // 1 W from 50 ohm: 20 V peak, over |source| 4, as rms.
    const perSourceVolt = 20 / 4 / Math.SQRT2;
    expect(rmsScale(units, 0, 1, 'voltage')).toBeCloseTo(perSourceVolt / 0.5e-3, 9);
    expect(rmsScale(units, 0, 1, 'current')).toBeCloseTo(perSourceVolt / (ETA0 * 0.5e-3) / 1000, 12);
    // Four times the power, twice the field.
    expect(rmsScale(units, 0, 4, 'current') / rmsScale(units, 0, 1, 'current')).toBeCloseTo(2, 12);
    expect(() => rmsScale(units, 1, 1, 'current')).toThrow(/no source/);
    expect(() => rmsScale({ ...units, sourcePerFrequency: [[0, 0]] }, 0, 1, 'current')).toThrow(/no content/);
  });

  // A 7 mm stretch of microstrip between two ports, p1 driven, p2 a matched load, on 0.5 mm cells: a few seconds on the CPU.
  it('carries the power the ports report through a cross-section of a solved line', async () => {
    const json = twoPortLineJson();
    json.geometry.top = [json.geometry.top[0]];
    json.analysis.excite = ['p1'];
    json.outputs.zin_at_ghz = [3];
    json.mesh.cell = '0.5 mm';
    json.analysis.stop.max_steps = 20000;
    const r = await solveWorkbenchProject(JSON.stringify(json), 'cpu', { onStart: () => undefined, onProgress: () => undefined }, 'off');
    const fields = r.fields!;
    expect(fields.layers.map((layer) => [layer.name, 'missing' in layer.voltageTo ? layer.voltageTo.missing : layer.voltageTo.layer]))
      .toEqual([['top', 'gnd'], ['gnd', 'gnd is the lowest copper layer, so it has no copper below to take a voltage to.']]);
    // The voltage shows on the strip, where the top copper lies over the ground.
    const toGround = fields.layers[0].voltageTo;
    if ('missing' in toGround) throw new Error(toGround.missing);
    expect(toGround.mask.reduce((a, b) => a + b, 0)).toBe(fields.layers[0].copperMask.reduce((a, b) => a + b, 0));
    const [top, gnd] = fields.planes[0].layers;
    expect(gnd.voltage).toBeNull();
    const powerW = 2;
    if ('missing' in fields.units) throw new Error(fields.units.missing);
    const vScale = rmsScale(fields.units, 0, powerW, 'voltage');
    const iScale = rmsScale(fields.units, 0, powerW, 'current');
    const nx = fields.xMm.length;
    const ic = fields.xMm.findIndex((x) => Math.abs(x) < 1e-9);
    const j = fields.yMm.findIndex((y) => Math.abs(y) < 1e-9);
    // Current along the line: Jy times the node's share of the width, across the whole plane (A rms).
    const across = (layer: typeof top): [number, number] => {
      let [re, im] = [0, 0];
      for (let i = 1; i < nx - 1; i++) {
        const widthMm = (fields.xMm[i + 1] - fields.xMm[i - 1]) / 2;
        re += layer.jy.re[i + nx * j] * iScale * widthMm;
        im += layer.jy.im[i + nx * j] * iScale * widthMm;
      }
      return [re, im];
    };
    const [iRe, iIm] = across(top);
    const [vRe, vIm] = [top.voltage!.re[ic + nx * j] * vScale, top.voltage!.im[ic + nx * j] * vScale];
    // The power through the middle of the line, Re(V I*), lies between what p1 takes in and what p2 receives.
    const m = r.s.fGHz.findIndex((f) => Math.abs(f - 3) < 1e-9);
    const taken = powerW * (1 - r.s.re[0][0]![m] ** 2 - r.s.im[0][0]![m] ** 2);
    const received = powerW * (r.s.re[1][0]![m] ** 2 + r.s.im[1][0]![m] ** 2);
    const flow = vRe * iRe + vIm * iIm;
    expect(flow).toBeGreaterThan(0.97 * received);
    expect(flow).toBeLessThan(1.03 * taken);
    // The ground plane carries the strip's current back.
    const [gRe, gIm] = across(gnd);
    expect(Math.hypot(gRe + iRe, gIm + iIm)).toBeLessThan(0.05 * Math.hypot(iRe, iIm));
  }, 120_000);
});

describe('copper layer maps of a multilayer board', () => {
  it('maps every copper layer, top first, each with its voltage to the copper below it', async () => {
    const json = smallProjectJson();
    // gnd, 1 mm core, a ground plane "mid", two 1 mm prepregs, the top: the top's voltage sums two dielectrics.
    json.stackup = [
      { type: 'copper', name: 'gnd', material: 'pec' },
      { type: 'dielectric', name: 'core', material: 'FR-4', thickness: '1 mm' },
      { type: 'copper', name: 'mid', material: 'pec' },
      { type: 'dielectric', name: 'pp1', material: 'FR-4', thickness: '1 mm' },
      { type: 'dielectric', name: 'pp2', material: 'FR-4', thickness: '1 mm' },
      { type: 'copper', name: 'top', material: 'pec' },
    ];
    json.geometry.mid = [{ id: 'plane', op: 'add', polygon: json.geometry.gnd[0].polygon }];
    json.ports[0].between = ['top', 'mid'];
    json.analysis.stop.max_steps = 600;
    const r = await solveWorkbenchProject(JSON.stringify(json), 'cpu', { onStart: () => undefined, onProgress: () => undefined }, 'off');
    const fields = r.fields!;
    expect(fields.layers.map((layer) => layer.name)).toEqual(['top', 'mid', 'gnd']);
    expect(fields.layers.map((layer) => ('missing' in layer.voltageTo ? null : layer.voltageTo.layer))).toEqual(['mid', 'gnd', null]);
    const [top, mid, gnd] = fields.planes[0].layers;
    expect(top.voltage).not.toBeNull();
    expect(mid.voltage).not.toBeNull();
    expect(gnd.voltage).toBeNull();
    // The port drives top against mid: the top layer carries current, and the mid plane carries it back.
    const total = (layer: typeof top) => layer.jx.re.reduce((a, _, c) => a + Math.hypot(layer.jx.re[c], layer.jx.im[c], layer.jy.re[c], layer.jy.im[c]), 0);
    expect(total(top)).toBeGreaterThan(0);
    expect(total(mid)).toBeGreaterThan(0.1 * total(top));
  }, 120_000);
});

describe('the port reactance as one part', () => {
  it('reads X = w L above zero and X = -1 / (w C) below', () => {
    const omega = 2 * Math.PI * 1e9;
    const inductance = reactanceAsPart(omega * 1.6e-9, 1);
    expect(inductance.kind).toBe('inductance');
    expect(inductance.kind === 'inductance' && inductance.nH).toBeCloseTo(1.6, 9);
    const capacitance = reactanceAsPart(-1 / (omega * 2e-12), 1);
    expect(capacitance.kind === 'capacitance' && capacitance.pF).toBeCloseTo(2, 9);
    expect(reactanceAsPart(0, 1).kind).toBe('none');
    expect(reactancePartText(inductance)).toBe('1.600 nH (X / ω, lossless series model; holds well below the first resonance)');
    expect(() => reactanceAsPart(1, 0)).toThrow(/positive/);
    expect(() => reactanceAsPart(Number.NaN, 1)).toThrow(/not a number/);
  });
});
