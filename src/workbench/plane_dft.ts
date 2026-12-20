import { sourceVoltsPeak } from '../engine/emc';
import { siPerNormalised } from '../engine/near_field';
import { planeDftIndex, type PlaneDftLayout } from '../engine/plane_dft';
import type { Complex } from '../engine/port_dft';

/**
 * The field plots' phasors, put on the nx * ny nodes from the engine's plane
 * DFT (engine/plane_dft.ts, filled the same way on the CPU and the GPU):
 *
 *   - Ez halfway through a dielectric layer (the plane the patch's cavity mode lives on).
 *   - The surface current on every copper layer: Js = z x (H_above - H_below),
 *     from Hx and Hy half a cell above (plane k) and below (plane k - 1) it.
 *     On a plane this is the current on both faces of the sheet together.
 *   - The voltage of every copper layer to the next copper layer below it:
 *     V = -sum over the dielectrics in between of Ez at the dielectric's
 *     mid-plane times its thickness (the midpoint rule for the line integral
 *     of Ez, exact where Ez does not change through each dielectric, as
 *     under a trace well below its first resonance).
 *
 * Jx at node (i, j) averages the Hy jumps at i - 1/2 and i + 1/2, Jy the Hx
 * jumps at j - 1/2 and j + 1/2. Values stay in the solver's normalised
 * units, and voltages in those units times metres; FieldUnits and rmsScale
 * turn them into A/mm and V.
 */

export interface ComplexPlane {
  re: Float32Array;
  im: Float32Array;
}

/** One copper layer's maps, nx * ny nodes, index i + nx * j. */
export interface LayerPlanes {
  jx: ComplexPlane;
  jy: ComplexPlane;
  /** Voltage to the next copper layer below; null on the lowest copper layer, which has none. */
  voltage: ComplexPlane | null;
}

export interface FieldPlanes {
  frequencyGHz: number;
  /** Ez on the dielectric plane, nx * ny nodes, index i + nx * j. */
  ez: ComplexPlane;
  /** Per copper layer, top first, in the order of FieldMaps.layers. */
  layers: LayerPlanes[];
}

/** A dielectric's mid-plane sample for the voltage integral: the cell whose Ez sits there, and the thickness it stands for. */
export interface VoltageSample {
  ezK: number;
  thicknessMm: number;
}

export interface LayerMonitor {
  /** Node index k of the copper sheet; needs a cell below it. */
  copperK: number;
  /** The dielectrics down to the next copper layer; null when there is no copper below. */
  toNextCopper: VoltageSample[] | null;
}

export interface MonitorPlanes {
  /** Cell index k of the Ez half-plane (Ez sits at k + 1/2). */
  ezK: number;
  /** Top first. */
  layers: LayerMonitor[];
}

/** The z planes to ask the engine for: each requested once, as it refuses repeats. */
export function planeDftRequest(m: MonitorPlanes): number[] {
  const planes = [m.ezK];
  for (const layer of m.layers) {
    if (layer.copperK < 1) throw new Error(`field monitor: copper plane ${layer.copperK} has no cell below it`);
    planes.push(layer.copperK - 1, layer.copperK, ...(layer.toNextCopper ?? []).map((sample) => sample.ezK));
  }
  return [...new Set(planes)];
}

const emptyPlane = (n: number): ComplexPlane => ({ re: new Float32Array(n), im: new Float32Array(n) });

export function fieldPlanesFromDft(acc: ArrayLike<number>, layout: PlaneDftLayout, m: MonitorPlanes): FieldPlanes[] {
  const { nx, ny, planesK } = layout;
  const plane = (k: number) => {
    const p = planesK.indexOf(k);
    if (p < 0) throw new Error(`field monitor: plane ${k} is not in the plane DFT [${planesK.join(', ')}]`);
    return p;
  };
  return layout.frequenciesHz.map((f, n) => {
    const ezOf = (k: number) => planeDftIndex(layout, plane(k), n, 'ez', 0, 0);
    const ez = emptyPlane(nx * ny);
    const ezAt = ezOf(m.ezK);
    for (let c = 0; c < nx * ny; c++) {
      ez.re[c] = acc[ezAt + 2 * c];
      ez.im[c] = acc[ezAt + 2 * c + 1];
    }
    const layers = m.layers.map((layer): LayerPlanes => ({
      ...surfaceCurrent(acc, layout, n, plane(layer.copperK), plane(layer.copperK - 1)),
      voltage: layer.toNextCopper && voltageToNextCopper(acc, nx * ny, layer.toNextCopper, ezOf),
    }));
    return { frequencyGHz: f / 1e9, ez, layers };
  });
}

/** Js = z x (H above - H below) at every node, from plane DFT planes `above` (k) and `below` (k - 1). */
function surfaceCurrent(acc: ArrayLike<number>, layout: PlaneDftLayout, frequency: number, above: number, below: number): { jx: ComplexPlane; jy: ComplexPlane } {
  const { nx, ny } = layout;
  const jx = emptyPlane(nx * ny);
  const jy = emptyPlane(nx * ny);
  const base = (p: number, c: 'hx' | 'hy') => planeDftIndex(layout, p, frequency, c, 0, 0);
  const [hxA, hxB, hyA, hyB] = [base(above, 'hx'), base(below, 'hx'), base(above, 'hy'), base(below, 'hy')];
  // Jump of H across the sheet at cell c, part 0 re / 1 im.
  const dHx = (c: number, part: number) => acc[hxA + 2 * c + part] - acc[hxB + 2 * c + part];
  const dHy = (c: number, part: number) => acc[hyA + 2 * c + part] - acc[hyB + 2 * c + part];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const c = i + nx * j;
      for (let part = 0; part < 2; part++) {
        // Js = z x dH: Jx = -dHy, Jy = dHx. Hy lives at i + 1/2, Hx at j + 1/2: average the two neighbours of the node.
        const hy = (dHy(c, part) + (i > 0 ? dHy(c - 1, part) : 0)) / (i > 0 ? 2 : 1);
        const hx = (dHx(c, part) + (j > 0 ? dHx(c - nx, part) : 0)) / (j > 0 ? 2 : 1);
        (part === 0 ? jx.re : jx.im)[c] = -hy;
        (part === 0 ? jy.re : jy.im)[c] = hx;
      }
    }
  }
  return { jx, jy };
}

/** V = -sum of Ez times thickness over the samples; `ezOf` gives the accumulator index of a cell's Ez plane. */
function voltageToNextCopper(acc: ArrayLike<number>, nodes: number, samples: VoltageSample[], ezOf: (k: number) => number): ComplexPlane {
  const v = emptyPlane(nodes);
  for (const sample of samples) {
    const at = ezOf(sample.ezK);
    const metres = sample.thicknessMm * 1e-3;
    for (let c = 0; c < nodes; c++) {
      v.re[c] -= acc[at + 2 * c] * metres;
      v.im[c] -= acc[at + 2 * c + 1] * metres;
    }
  }
  return v;
}

/** What turns the raw planes into volts and amps: the field normalisation and the source of the run the planes are scaled to. */
export interface FieldUnits {
  /** grid.dxMm: e = E * dRef and h = eta0 * H * dRef (engine/fdtd_cpu.ts). */
  dRefMm: number;
  /** The driven port's reference resistance, which the source EMF sits behind. */
  referenceOhm: number;
  /** Per field frequency, the DFT of that run's source EMF (engine/near_to_far.ts sourcePhasor). */
  sourcePerFrequency: Complex[];
}

/**
 * Factor from |raw plane value| to RMS at `powerW` available from the driven
 * port: surface current in A/mm, voltage in V. A port driven at amplitude a
 * (an array's drive) has a^2 times that power available.
 */
export function rmsScale(units: FieldUnits, frequencyIndex: number, powerW: number, quantity: 'current' | 'voltage'): number {
  const source = units.sourcePerFrequency[frequencyIndex];
  if (!source) throw new Error(`rmsScale: no source at field frequency ${frequencyIndex}`);
  const sourceMagnitude = Math.hypot(source[0], source[1]);
  if (!(sourceMagnitude > 0)) throw new Error(`rmsScale: the source has no content at field frequency ${frequencyIndex}`);
  const toSi = siPerNormalised(units.dRefMm);
  const perSourceVolt = sourceVoltsPeak(powerW, units.referenceOhm) / sourceMagnitude / Math.SQRT2;
  // Current: A/m, and per mm a thousandth. Voltage: V/m, already times metres.
  return quantity === 'current' ? (perSourceVolt * toSi.h) / 1000 : perSourceVolt * toSi.e;
}
