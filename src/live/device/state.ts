/**
 * The device the screen is about, the lens it is seen through, and the live
 * sim behind it. The model's answer edits the device (DeviceScene's props and
 * actions); dragging in the scene edits it too; every view reads it.
 */
import { useSyncExternalStore } from 'react';
import { demoDevice, DeviceSim, type Device, type DeviceReadings } from './device';
import { antennaGHz, applyMove, MOVE_LABEL, type Move } from './moves';

export type Lens = 'all' | 'radio' | 'heat' | 'air' | 'flex';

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
}

export interface LogEntry { id: number; label: string; move: Move; before: DeviceReadings | null; beforeGHz: number; atMs: number }

const sim = new DeviceSim(demoDevice());
let state: DeviceState = { device: sim.device, lens: 'all', selected: null, readings: null, frame: 0, antennaGHz: antennaGHz(sim.device), log: [] };
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export const deviceStore = {
  sim,
  get: () => state,
  subscribe(l: () => void) { listeners.add(l); return () => listeners.delete(l); },
  setDevice(next: Device) {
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
    state = { ...state, log: [{ id: nextId++, label, move, before, beforeGHz, atMs: performance.now() }, ...state.log].slice(0, 6) };
    deviceStore.setDevice(next);
    return true;
  },
  /** A new board or a new part from a file: the device changes and the move list starts from here. */
  load(next: Device, label: string) {
    sim.set(next);
    state = { ...state, device: next, antennaGHz: antennaGHz(next), log: [{ id: nextId++, label, move: { kind: 'move_part' }, before: null, beforeGHz: state.antennaGHz, atMs: performance.now() }], selected: null };
    emit();
  },
  reset() {
    sim.set(demoDevice());
    state = { ...state, device: sim.device, antennaGHz: antennaGHz(sim.device), log: [], selected: null };
    emit();
  },
  setLens(lens: Lens) {
    if (lens === state.lens) return;
    state = { ...state, lens };
    // The Flex lens needs a load to show anything: a thumb pressing the middle of the case.
    if (lens === 'flex' && !state.device.press) {
      const b = state.device.board;
      deviceStore.update((d) => ({ ...d, press: { xMm: b.lengthMm * 0.55, yMm: b.widthMm * 0.5, newtons: 20 } }));
      return;
    }
    emit();
  },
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
