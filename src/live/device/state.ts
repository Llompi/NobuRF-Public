/**
 * The device the screen is about, the lens it is seen through, and the live
 * sim behind it. The model's answer edits the device (DeviceScene's props and
 * actions); dragging in the scene edits it too; every view reads it.
 */
import { useSyncExternalStore } from 'react';
import { demoDevice, DeviceSim, type Device, type DeviceReadings } from './device';
import { antennaGHz, applyMove, MOVE_LABEL, type Move } from './moves';
import { traceStrain } from './traces';

/** device: the plain device with no fields drawn (where a visit starts); the rest show one solve each, or all. */
export type Lens = 'device' | 'all' | 'radio' | 'heat' | 'air' | 'flex';

export interface DeviceState {
  device: Device;
  lens: Lens;
  /** Part or region a callout or the person has picked. */
  selected: string | null;
  readings: DeviceReadings | null;
  /** Bumps whenever fields change, so views can redraw. */
  frame: number;
  /** The antenna's estimated best match, GHz (follows the board and the patch). */
  antennaGHz: number;
  /** Moves made so far, newest first, with the readings just before each one. */
  log: LogEntry[];
  /** Which views the All lens lays over each other (a click on All when it is on picks them). */
  allShows: AllShows;
}

export type AllShows = { heat: boolean; radio: boolean; air: boolean; flex: boolean };

export interface LogEntry { id: number; label: string; move: Move; before: DeviceReadings | null; beforeGHz: number; atMs: number }

const sim = new DeviceSim(demoDevice());
let state: DeviceState = { device: sim.device, lens: 'device', selected: null, readings: null, frame: 0, antennaGHz: antennaGHz(sim.device), log: [], allShows: { heat: true, radio: true, air: true, flex: true } };
let nextId = 1;
/** The demo press the Flex lens added (JSON), while it is still the press on the board: lifted when the lens leaves Flex. */
let autoPress: string | null = null;
/** A press the person made or changed, or took away, is theirs: it is no longer the automatic one. */
const syncAuto = (press: Device['press']) => { if (autoPress !== null && JSON.stringify(press) !== autoPress) autoPress = null; };
/** Whether the screen on its way answers a gesture; the lenses that look for one thing keep themselves then. */
let answeringGesture = false;
const FOCUS_LENSES: readonly string[] = ['radio', 'heat', 'air', 'flex'];
const listeners = new Set<() => void>();
/** What the device and the move list were before each change by hand or by a move, newest last (Z undoes). */
const undoStack: Array<{ device: Device; log: LogEntry[] }> = [];
const remember = () => { undoStack.push({ device: state.device, log: state.log }); if (undoStack.length > 24) undoStack.shift(); };
const emit = () => { for (const l of listeners) l(); };

export const deviceStore = {
  sim,
  get: () => state,
  subscribe(l: () => void) { listeners.add(l); return () => listeners.delete(l); },
  setDevice(next: Device) {
    syncAuto(next.press);
    sim.set(next);
    const ghz = next.antenna === state.device.antenna ? state.antennaGHz : antennaGHz(next);
    state = { ...state, device: next, antennaGHz: ghz };
    emit();
  },
  update(fn: (d: Device) => Device) {
    deviceStore.setDevice(fn(structuredClone(state.device)));
  },
  /** Make a design move and remember what things read just before it. */
  apply(move: Move, label = MOVE_LABEL[move.kind]) {
    const before = state.readings, beforeGHz = state.antennaGHz;
    const next = applyMove(structuredClone(state.device), move);
    if (JSON.stringify(next) === JSON.stringify(state.device)) return false;
    remember();
    state = { ...state, log: [{ id: nextId++, label, move, before, beforeGHz, atMs: performance.now() }, ...state.log].slice(0, 6) };
    deviceStore.setDevice(next);
    return true;
  },
  /** A new board or a new part from a file: the device changes and the move list starts from here. */
  load(next: Device, label: string) {
    // A new board starts afresh (the screen and the talk restart too), so there is nothing to take back past it.
    autoPress = null;
    if (next.board.lengthMm !== state.device.board.lengthMm || next.board.widthMm !== state.device.board.widthMm || next.art !== state.device.art) undoStack.length = 0;
    else remember();
    sim.set(next);
    state = { ...state, device: next, antennaGHz: antennaGHz(next), log: [{ id: nextId++, label, move: { kind: 'move_part' }, before: null, beforeGHz: state.antennaGHz, atMs: performance.now() }], selected: null };
    emit();
  },
  /** Call before a change by hand (a press, a part drag), so Z can take it back. */
  checkpoint() { remember(); },
  /** Take back the last change; false when there is nothing left to take back. */
  undo() {
    const now = JSON.stringify(state.device);
    let prev = undoStack.pop();
    // A checkpoint whose change never happened (a tap with no drag) is skipped.
    while (prev && JSON.stringify(prev.device) === now) prev = undoStack.pop();
    if (!prev) return false;
    syncAuto(prev.device.press);
    sim.set(prev.device);
    state = { ...state, device: prev.device, antennaGHz: antennaGHz(prev.device), log: prev.log };
    emit();
    return true;
  },
  reset() {
    undoStack.length = 0;
    autoPress = null;
    sim.set(demoDevice());
    state = { ...state, device: sim.device, antennaGHz: antennaGHz(sim.device), log: [], selected: null, lens: 'device' };
    emit();
  },
  /** Show or hide one view inside the All lens. */
  setAllShows(view: keyof AllShows, on: boolean) {
    state = { ...state, allShows: { ...state.allShows, [view]: on } };
    emit();
  },
  setLens(lens: Lens) {
    if (lens === state.lens) return;
    const leaving = state.lens === 'flex';
    state = { ...state, lens };
    // The Flex lens needs a load to show anything: a thumb pressing the middle of the case.
    if (lens === 'flex' && !state.device.press) {
      const b = state.device.board;
      const press = { xMm: b.lengthMm * 0.55, yMm: b.widthMm * 0.5, newtons: 20 };
      deviceStore.update((d) => ({ ...d, press }));
      autoPress = JSON.stringify(press); // after the update, which treats any press change as the person's
      return;
    }
    // That demo press is lifted on the way out, unless the person has pressed since.
    if (leaving && autoPress !== null && JSON.stringify(state.device.press) === autoPress) {
      autoPress = null;
      deviceStore.update((d) => ({ ...d, press: null }));
      return;
    }
    emit();
  },
  /**
   * A screen's lens. A screen answering a hand gesture made in a lens that looks
   * for one thing (radio, heat, air, flex) keeps that lens: the answer never
   * changes the view under you. Otherwise (All, a typed ask) the screen's lens applies.
   */
  screenLens(lens: Lens) {
    if (answeringGesture && FOCUS_LENSES.includes(state.lens)) return;
    deviceStore.setLens(lens);
  },
  /** The bench says whether the screen on its way answers a hand gesture (true) or a typed ask (false). */
  answering(gesture: boolean) { answeringGesture = gesture; },
  select(selected: string | null) { if (selected !== state.selected) { state = { ...state, selected }; emit(); } },
  /** Called by the scene's frame loop after a sim tick; readings refresh a few times a second. */
  ticked(withReadings: boolean) {
    state = { ...state, frame: state.frame + 1, readings: withReadings ? sim.readings() : state.readings };
    if (withReadings) emit();
  },
};

export function useDevice<T>(select: (s: DeviceState) => T): T {
  return useSyncExternalStore(deviceStore.subscribe, () => select(deviceStore.get()));
}

/** Peak strain along one trace of d on the board's current bend, µε (0 with no press). Reads the field, so a route
 *  dropped this instant is measured on its new path, not on last frame's readings. */
export function strainOn(d: Device, traceId: string): number {
  if (!d.press) return 0;
  const b = deviceStore.sim.fields().board;
  return traceStrain(d, b.strainMicro, b.nx, b.ny, b.dMm)[traceId] ?? 0;
}
