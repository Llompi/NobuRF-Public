/**
 * The device on screen: a board in a case, its parts, a patch antenna on the
 * board, vents, screws and an optional press. DeviceSim keeps every physics
 * on it live: air through the case sets how fast each patch of board sheds
 * heat; the parts' watts spread through the board; a press bends the board
 * between its screws; the antenna's estimate follows its shape. Each tick runs
 * a slice of work, so the scene keeps drawing while answers settle.
 */
import { addSolid, boxSetup, speedMps, startFlow, stepFlow, type FlowState } from '../physics/airflow';
import { demoTraces, traceConductance, traceStrain, type Trace } from './traces';
import { airFilmCoefficient, emptyGrid, hottest, relax, sheetConductance, type HeatSource, type ThermalBoard, type ThermalGrid } from '../physics/thermal';
import { FR4_PLATE, startFlex, surfaceStrain, type FlexJob, type Plate } from '../physics/flex';
import { patchModel, type PatchGeometry, type PatchModel } from '../patch_estimate';

export type PartKind = 'chip' | 'regulator' | 'battery' | 'connector' | 'mesh';

export interface Part {
  id: string;
  kind: PartKind;
  label: string;
  /** Footprint on the board, mm from the board's lower-left corner. */
  xMm: number;
  yMm: number;
  wMm: number;
  dMm: number;
  /** Height above the board, mm (tall parts block the air). */
  heightMm: number;
  watts: number;
  /** A part from the curated library (catalog.ts): its specs, sources and power come from there. */
  catalogId?: string;
  /** A catalog radio's mode (sending, listening), which sets its current. */
  mode?: string;
}

export interface Device {
  board: { lengthMm: number; widthMm: number; thicknessMm: number; copperLayers: number };
  parts: Part[];
  /** The patch antenna and where its lower-left corner sits on the board. */
  antenna: PatchGeometry & { xMm: number; yMm: number };
  /** Case walls sit this far outside the board. */
  caseMarginMm: number;
  /** Vents on the left (in) and right (out) walls: center and opening along y, mm; null = closed. */
  inlet: { yMm: number; openMm: number } | null;
  outlet: { yMm: number; openMm: number } | null;
  /** Air speed through the inlet, m/s (a small fan is 1 to 3 m/s; a vent alone about 0.2). */
  inletMps: number;
  screws: Array<{ xMm: number; yMm: number }>;
  /** A press on the board, newtons at a point, or null. */
  press: { xMm: number; yMm: number; newtons: number } | null;
  airC: number;
  /** False when the board has no patch antenna (an imported board without one): the radio parts of the bench step aside. */
  hasAntenna?: boolean;
  /** Silkscreen name on the board. */
  name?: string;
  /** An imported board's copper (tracks, vias, pads, pours), by id: see boardArt in kicad.ts. */
  art?: string;
  /** Named power and RF traces the physics reads (heat along them, strain on them); see traces.ts. */
  traces?: Trace[];
}

/** A small wireless sensor board: a 2.4 GHz patch at one end, a radio chip and a regulator, a coin cell. */
export function demoDevice(): Device {
  return {
    board: { lengthMm: 90, widthMm: 56, thicknessMm: 1.6, copperLayers: 2 },
    parts: [
      { id: 'mcu', kind: 'chip', label: 'Radio chip', xMm: 44, yMm: 22, wMm: 9, dMm: 9, heightMm: 1.2, watts: 0.6 },
      { id: 'reg', kind: 'regulator', label: 'Regulator', xMm: 60, yMm: 34, wMm: 6, dMm: 5, heightMm: 2.5, watts: 0.9 },
      { id: 'bat', kind: 'battery', label: 'Battery', xMm: 66, yMm: 8, wMm: 20, dMm: 20, heightMm: 6, watts: 0 },
      { id: 'usb', kind: 'connector', label: 'USB', xMm: 82, yMm: 36, wMm: 8, dMm: 9, heightMm: 3.2, watts: 0 },
    ],
    antenna: { lMm: 29.0, wMm: 38.0, hMm: 1.6, epsR: 4.4, tanDelta: 0.02, feedXMm: 8.1, feedYMm: 0, xMm: 4, yMm: 9 },
    caseMarginMm: 6,
    inlet: { yMm: 28, openMm: 20 },
    outlet: { yMm: 28, openMm: 20 },
    inletMps: 0.3,
    screws: [{ xMm: 4, yMm: 4 }, { xMm: 86, yMm: 4 }, { xMm: 4, yMm: 52 }, { xMm: 86, yMm: 52 }],
    press: null,
    airC: 25,
    traces: demoTraces(),
  };
}

/** Parts taller than this stand in the air layer the 2D flow models. */
export const BLOCKS_AIR_MM = 2;
/** Lattice inlet speed used for every real inlet speed (results scale with it). */
const U_LATTICE = 0.08;

export interface DeviceFields {
  /** Board grid (1 mm cells by default): temperature °C, deflection mm, strain µε. */
  board: { nx: number; ny: number; dMm: number; tempC: Float32Array; deflectMm: Float64Array; strainMicro: Float32Array };
  /** Case grid: air speed m/s and its x, y components (lattice units, for drawing directions). */
  air: { nx: number; ny: number; dMm: number; originMm: [number, number]; speed: Float32Array; ux: Float32Array; uy: Float32Array; solid: Uint8Array };
  antenna: PatchModel;
}

export interface DeviceReadings {
  partTempC: Record<string, number>;
  hottest: { c: number; xMm: number; yMm: number };
  maxStrainMicro: number;
  maxDeflectMm: number;
  airPeakMps: number;
  /** Peak strain along each named trace, µε. */
  traceStrainMicro: Record<string, number>;
}

/** Radius of a screw head and washer holding the board (M2.5/M3 pan head, about 5 mm across), mm. */
export const SCREW_HEAD_MM = 2.5;
/** Ring around a screw head left out of strain readings, mm: a fixed width (not one grid cell), so the readings
 *  settle as the grid is refined instead of creeping toward the clamp's edge. */
export const SUPPORT_RING_MM = 2;
/** Contact pad of a thumb pressing the board, mm across. */
export const THUMB_MM = 10;

/** Calls f with every node index within rMm of (xMm, yMm) on an nx by ny grid of dMm cells; at least the nearest node. */
function forDisk(nx: number, ny: number, dMm: number, xMm: number, yMm: number, rMm: number, f: (k: number) => void): void {
  const i0 = Math.round(xMm / dMm), j0 = Math.round(yMm / dMm), n = Math.ceil(rMm / dMm);
  let any = false;
  for (let j = j0 - n; j <= j0 + n; j++) for (let i = i0 - n; i <= i0 + n; i++) {
    if (i < 0 || j < 0 || i >= nx || j >= ny || Math.hypot(i * dMm - xMm, j * dMm - yMm) > rMm) continue;
    f(j * nx + i); any = true;
  }
  if (!any && i0 >= 0 && j0 >= 0 && i0 < nx && j0 < ny) f(j0 * nx + i0);
}

export class DeviceSim {
  device: Device;
  private dMm: number;
  private thermal!: { board: ThermalBoard; grid: ThermalGrid };
  private flow!: FlowState;
  private plate!: Plate;
  private deflect!: Float64Array;
  private strain!: Float32Array;
  private antennaModel!: PatchModel;
  private flexDirty = true;

  constructor(device: Device, dMm = 1) {
    this.device = device;
    this.dMm = dMm;
    this.rebuild();
  }

  /** Replace the device; work is redone lazily, warm-started where the grid is unchanged. */
  set(device: Device): void {
    const old = this.device;
    this.device = device;
    const sameBoard = old.board.lengthMm === device.board.lengthMm && old.board.widthMm === device.board.widthMm && old.caseMarginMm === device.caseMarginMm;
    if (!sameBoard) { this.rebuild(); return; }
    this.thermal.board.sheetConductanceWPerK = sheetConductance(device.board.thicknessMm, device.board.copperLayers);
    this.thermal.board.airC = device.airC;
    if (JSON.stringify([old.traces, old.parts, old.antenna]) !== JSON.stringify([device.traces, device.parts, device.antenna])) this.thermal.board.extraG = this.traceG();
    if (JSON.stringify([old.parts, old.inlet, old.outlet, old.inletMps]) !== JSON.stringify([device.parts, device.inlet, device.outlet, device.inletMps])) this.resetFlow(true);
    if (JSON.stringify([old.screws, old.press, old.board]) !== JSON.stringify([device.screws, device.press, device.board])) this.flexDirty = true;
    this.antennaModel = patchModel(device.antenna);
  }

  private rebuild(): void {
    const d = this.device;
    const board: ThermalBoard = { lengthMm: d.board.lengthMm, widthMm: d.board.widthMm, sheetConductanceWPerK: sheetConductance(d.board.thicknessMm, d.board.copperLayers), airC: d.airC };
    this.thermal = { board, grid: emptyGrid(board, this.dMm) };
    board.extraG = this.traceG();
    this.resetFlow(false);
    this.flexDirty = true;
    this.deflect = new Float64Array(this.thermal.grid.nx * this.thermal.grid.ny);
    this.strain = new Float32Array(this.deflect.length);
    this.flexKey = '';
    this.antennaModel = patchModel(d.antenna);
  }

  private traceG(): Float32Array | undefined {
    const g = this.thermal.grid;
    return traceConductance(this.device, g.nx, g.ny, g.dMm);
  }

  private resetFlow(keepVelocities: boolean): void {
    const d = this.device;
    const nx = Math.round((d.board.lengthMm + 2 * d.caseMarginMm) / this.dMm);
    const ny = Math.round((d.board.widthMm + 2 * d.caseMarginMm) / this.dMm);
    const cell = (mm: number) => Math.round((mm + d.caseMarginMm) / this.dMm);
    const opening = (v: Device['inlet']): [number, number] => (v ? [Math.max(1, cell(v.yMm - v.openMm / 2)), Math.min(ny - 1, cell(v.yMm + v.openMm / 2))] : [0, 0]);
    const setup = boxSetup(nx, ny, this.dMm, opening(d.inlet), opening(d.outlet), d.inlet && d.outlet ? U_LATTICE : 0, 0.53);
    // Parts block the air only over the board: one that overhangs the edge (an edge-mount connector) must not seal a vent,
    // because the gap between board and case wall is where the air goes round.
    const clipX = (mm: number) => Math.min(Math.max(mm, 0), d.board.lengthMm), clipY = (mm: number) => Math.min(Math.max(mm, 0), d.board.widthMm);
    for (const p of d.parts) if (p.heightMm >= BLOCKS_AIR_MM) addSolid(setup, cell(clipX(p.xMm)), cell(clipY(p.yMm)), cell(clipX(p.xMm + p.wMm)), cell(clipY(p.yMm + p.dMm)));
    const prev = keepVelocities ? this.flow : null;
    this.flow = startFlow(setup);
    if (prev && prev.f.length === this.flow.f.length) {
      // Keep the settled flow where the cell is still open air: a vent change re-settles in a few hundred steps, not thousands.
      for (let k = 0; k < setup.solid.length; k++) if (!setup.solid[k] && !prev.setup.solid[k]) for (let q = 0; q < 9; q++) this.flow.f[k * 9 + q] = prev.f[k * 9 + q];
    }
  }

  /** A bend solve in progress, run a slice per tick so the page keeps drawing. */
  private flexJob: FlexJob | null = null;

  /**
   * Run a slice of work: some flow steps, heat sweeps fed by the current air, and the flex solve when it changed.
   * flexBudgetMs caps the time the bend solve may take in this tick; the board bends in over the next frames.
   */
  tick(flowSteps = 20, heatSweeps = 30, flexBudgetMs = Infinity): void {
    const d = this.device;
    if (d.inlet && d.outlet && d.inletMps > 0) stepFlow(this.flow, flowSteps);
    const h = this.filmMap();
    const sources: HeatSource[] = d.parts.filter((p) => p.watts > 0).map((p) => ({ xMm: p.xMm, yMm: p.yMm, wMm: p.wMm, hMm: p.dMm, watts: p.watts }));
    relax(this.thermal.grid, this.thermal.board, sources, h, heatSweeps);
    if (this.flexDirty) { this.solveFlex(); this.flexDirty = false; }
    if (this.flexJob) {
      const done = this.flexJob.run(flexBudgetMs);
      this.deflect = this.flexJob.deflectMm();
      this.strain = surfaceStrain(this.plate, this.deflect);
      // Under a screw head the board is clamped, not bent: its surface strain there is not a reading of the design.
      for (const sc of this.device.screws) forDisk(this.plate.nx, this.plate.ny, this.dMm, sc.xMm, sc.yMm, SCREW_HEAD_MM + SUPPORT_RING_MM, (k) => { this.strain[k] = 0; });
      if (done) this.flexJob = null;
    }
  }

  /** Film coefficient per board cell, both faces: forced air on top where the flow reaches, still air below. */
  private filmMap(): Float32Array {
    const d = this.device, g = this.thermal.grid;
    const speed = d.inlet && d.outlet && d.inletMps > 0 ? speedMps(this.flow, d.inletMps) : null;
    const out = new Float32Array(g.nx * g.ny);
    const off = Math.round(d.caseMarginMm / this.dMm);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      const v = speed ? speed[(j + off) * this.flow.setup.nx + i + off] : 0;
      out[j * g.nx + i] = airFilmCoefficient(v, d.board.lengthMm) + 6;
    }
    return out;
  }

  /** The last flex solve's setup (everything but the force) and the force it was solved at. */
  private flexKey = '';
  private flexAtN = 0;

  /** Solve the bend afresh, warm-started from the last answer: after a drag, or to finish a first solve that stopped short. */
  refineFlex(): void {
    this.flexKey = '';
    this.flexDirty = true;
  }

  private solveFlex(): void {
    const d = this.device, g = this.thermal.grid;
    // Plate bending is linear in the load: a press that only changes force scales the last answer.
    const key = d.press ? JSON.stringify([g.nx, g.ny, d.board.thicknessMm, d.screws, Math.round(d.press.xMm / this.dMm), Math.round(d.press.yMm / this.dMm)]) : '';
    if (d.press && key === this.flexKey && this.flexAtN > 0 && !this.flexJob) {
      const k = d.press.newtons / this.flexAtN;
      if (k !== 1) {
        for (let i = 0; i < this.deflect.length; i++) this.deflect[i] *= k;
        for (let i = 0; i < this.strain.length; i++) this.strain[i] *= k;
        this.flexAtN = d.press.newtons;
      }
      return;
    }
    this.flexKey = key;
    this.flexAtN = d.press?.newtons ?? 0;
    // A screw holds the board over its head's footprint, not at a point: every node within SCREW_HEAD_MM of its axis
    // (at least the nearest one). A point support would put a strain spike there that grows as the grid gets finer.
    const pinned = new Uint8Array(g.nx * g.ny);
    for (const s of d.screws) forDisk(g.nx, g.ny, this.dMm, s.xMm, s.yMm, SCREW_HEAD_MM, (k) => { pinned[k] = 1; });
    // A thicker board is stiffer (bending stiffness goes as h^3): carry the old bend over scaled, so the warm start
    // does not read the old, bigger bend through the new thickness (strain would jump up before it settles down).
    const hOld = this.plate?.hMm, hNew = d.board.thicknessMm;
    if (hOld && hOld !== hNew) { const k = (hOld / hNew) ** 3; for (let i = 0; i < this.deflect.length; i++) this.deflect[i] *= k; }
    this.plate = { nx: g.nx, ny: g.ny, dMm: this.dMm, hMm: d.board.thicknessMm, ...FR4_PLATE, pinned };
    const p = new Float64Array(g.nx * g.ny);
    if (d.press) {
      // A thumb loads a pad about THUMB_MM across, not a point (a point load's strain also grows without bound
      // as the grid is refined): the force is shared evenly over the nodes under it.
      const under: number[] = [];
      forDisk(g.nx, g.ny, this.dMm, d.press.xMm, d.press.yMm, THUMB_MM / 2, (k) => under.push(k));
      for (const k of under) p[k] = d.press.newtons / under.length / (this.dMm * 1e-3) ** 2;
    }
    // CG on the plate's biharmonic needs iterations growing with the square of the grid's long side: a cap fixed for
    // the demo board left bigger boards (or finer grids) at half their bend while reporting done.
    if (d.press) this.flexJob = startFlex(this.plate, p, this.deflect, 1e-7, Math.max(3000, Math.ceil(0.5 * Math.max(g.nx, g.ny) ** 2)));
    else { this.flexJob = null; this.deflect = new Float64Array(g.nx * g.ny); this.strain = new Float32Array(g.nx * g.ny); }
  }

  fields(): DeviceFields {
    const g = this.thermal.grid, f = this.flow, d = this.device;
    return {
      board: { nx: g.nx, ny: g.ny, dMm: g.dMm, tempC: g.t, deflectMm: this.deflect, strainMicro: this.strain },
      air: { nx: f.setup.nx, ny: f.setup.ny, dMm: this.dMm, originMm: [-d.caseMarginMm, -d.caseMarginMm], speed: d.inlet && d.outlet ? speedMps(f, d.inletMps) : new Float32Array(f.ux.length), ux: f.ux, uy: f.uy, solid: f.setup.solid },
      antenna: this.antennaModel,
    };
  }

  readings(): DeviceReadings {
    const g = this.thermal.grid;
    const partTempC: Record<string, number> = {};
    for (const p of this.device.parts) {
      let max = -Infinity;
      for (let j = Math.floor(p.yMm / g.dMm); j < Math.ceil((p.yMm + p.dMm) / g.dMm); j++)
        for (let i = Math.floor(p.xMm / g.dMm); i < Math.ceil((p.xMm + p.wMm) / g.dMm); i++)
          if (i >= 0 && j >= 0 && i < g.nx && j < g.ny) max = Math.max(max, g.t[j * g.nx + i]);
      partTempC[p.id] = max;
    }
    let maxStrainMicro = 0, maxDeflectMm = 0;
    for (let k = 0; k < this.strain.length; k++) { maxStrainMicro = Math.max(maxStrainMicro, this.strain[k]); maxDeflectMm = Math.max(maxDeflectMm, Math.abs(this.deflect[k])); }
    const air = this.device.inlet && this.device.outlet ? speedMps(this.flow, this.device.inletMps) : new Float32Array(1);
    return { partTempC, hottest: hottest(g), maxStrainMicro, maxDeflectMm, airPeakMps: Math.max(...air), traceStrainMicro: traceStrain(this.device, this.strain, g.nx, g.ny, g.dMm) };
  }
}
