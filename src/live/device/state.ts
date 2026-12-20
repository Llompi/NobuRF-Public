/**
 * The device the screen is about, the lens it is seen through, and the live
 * sim behind it. The model's answer edits the device (DeviceScene's props and
 * actions); dragging in the scene edits it too; every view reads it.
 */
import type { NearFieldStyle } from '../near_field';
import { useSyncExternalStore } from 'react';
import { demoDevice, DeviceSim, type Device, type DeviceReadings } from './device';
import { antennaGHz, applyMove, moveLabel, type Move } from './moves';
import { traceStrain } from './traces';

/** device: the plain device with no fields drawn (where a visit starts); the rest show one solve each, or all. */
export type Lens = 'device' | 'all' | 'radio' | 'heat' | 'air' | 'flex';

export interface DeviceState {
  device: Device;
  lens: Lens;
  /** Part or region a callout or the person has picked. */
  selected: string | null;
  readings: DeviceReadings | null;
  /** The readings the screen shows: they follow readings, but hold still through the solves' small settling noise. */
  shownReadings: DeviceReadings | null;
  /** Bumps whenever fields change, so views can redraw. */
  frame: number;
  /** The antenna's estimated best match, GHz (follows the board and the patch). */
  antennaGHz: number;
  /** Moves made so far, newest first, with the readings just before each one. */
  log: LogEntry[];
  /** Which views the All lens lays over each other (a click on All when it is on picks them). */
  allShows: AllShows;
  /** Whether the case is drawn: hidden, the board and the air inside show plainly. */
  caseShown: boolean;
  /** How the Radio lens draws the field near the antenna. */
  nearField: NearFieldStyle;
  /** Bumps when a different board takes the bench (a file that replaces the board, Start over), so saved boards
   *  know a new board began; a part added from a file or a move keeps it. */
  generation: number;
}

export type AllShows = { heat: boolean; radio: boolean; air: boolean; flex: boolean };

/** One move made: the readings just before it and, once something else changed the board (a part dragged, say),
 *  the readings at that moment, so later changes aren't credited to this move. */
export interface LogEntry { id: number; label: string; move: Move; before: DeviceReadings | null; beforeGHz: number; atMs: number; after?: DeviceReadings | null; afterGHz?: number }

const sim = new DeviceSim(demoDevice());
let state: DeviceState = { device: sim.device, lens: 'device', selected: null, readings: null, shownReadings: null, frame: 0, antennaGHz: antennaGHz(sim.device), log: [], allShows: { heat: true, radio: true, air: true, flex: true }, caseShown: true, nearField: 'arrows', generation: 0 };
let nextId = 1;
/** Whether the screen on its way answers a gesture; the lenses that look for one thing keep themselves then. */
let answeringGesture = false;
const FOCUS_LENSES: readonly string[] = ['radio', 'heat', 'air', 'flex'];
const listeners = new Set<() => void>();
/** What the device and the move list were before each change by hand or by a move, newest last (Z undoes). */
const undoStack: Array<{ device: Device; log: LogEntry[] }> = [];
const remember = () => { undoStack.push({ device: state.device, log: state.log }); if (undoStack.length > 24) undoStack.shift(); };
const emit = () => { for (const l of listeners) l(); };
/** The board as laid out, leaving out a thumb's press, which comes and goes without changing the design. */
const layoutOf = (d: Device) => JSON.stringify({ ...d, press: null });
/** Put a new device on the bench. */
const placeDevice = (next: Device) => {
  sim.set(next);
  const ghz = next.antenna === state.device.antenna && JSON.stringify(next.antennaPour ?? null) === JSON.stringify(state.device.antennaPour ?? null) ? state.antennaGHz : antennaGHz(next);
  state = { ...state, device: next, antennaGHz: ghz };
  emit();
};

export const deviceStore = {
  sim,
  get: () => state,
  subscribe(l: () => void) { listeners.add(l); return () => listeners.delete(l); },
  /** A change made by hand (a drag, a press): the newest move's effect ends here when the layout changes. */
  setDevice(next: Device) {
    const newest = state.log[0];
    if (newest && newest.after === undefined && layoutOf(next) !== layoutOf(state.device)) {
      state = { ...state, log: [{ ...newest, after: state.shownReadings, afterGHz: state.antennaGHz }, ...state.log.slice(1)] };
    }
    placeDevice(next);
  },
  update(fn: (d: Device) => Device) {
    deviceStore.setDevice(fn(structuredClone(state.device)));
  },
  /** Make a design move and remember what things read just before it. */
  apply(move: Move, label = moveLabel(move.kind, state.device)) {
    const before = state.shownReadings, beforeGHz = state.antennaGHz;
    const next = applyMove(structuredClone(state.device), move);
    if (JSON.stringify(next) === JSON.stringify(state.device)) return false;
    remember();
    state = { ...state, log: [{ id: nextId++, label, move, before, beforeGHz, atMs: performance.now() }, ...state.log].slice(0, 6) };
    placeDevice(next);
    return true;
  },
  /** A new board or a new part from a file: the device changes and the move list starts from here. fresh: a board
   *  of its own even when it is the same size as the one on the bench (a saved board reopened). */
  load(next: Device, label: string, fresh = false) {
    // A new board starts afresh (the screen and the talk restart too), so there is nothing to take back past it.
    const newBoard = next.board.lengthMm !== state.device.board.lengthMm || next.board.widthMm !== state.device.board.widthMm || next.art !== state.device.art;
    if (newBoard || fresh) undoStack.length = 0;
    else remember();
    sim.set(next);
    state = { ...state, generation: state.generation + (newBoard || fresh ? 1 : 0), device: next, antennaGHz: antennaGHz(next), log: [{ id: nextId++, label, move: { kind: 'move_part' }, before: null, beforeGHz: state.antennaGHz, atMs: performance.now() }], selected: null };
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
    sim.set(prev.device);
    state = { ...state, device: prev.device, antennaGHz: antennaGHz(prev.device), log: prev.log };
    emit();
    return true;
  },
  reset() {
    undoStack.length = 0;
    sim.set(demoDevice());
    state = { ...state, device: sim.device, antennaGHz: antennaGHz(sim.device), log: [], selected: null, lens: 'device', generation: state.generation + 1 };
    emit();
  },
  /** Pick how the Radio lens draws the field near the antenna. */
  setNearField(nearField: NearFieldStyle) {
    if (nearField === state.nearField) return;
    state = { ...state, nearField };
    emit();
  },
  /** Show or hide the case. */
  setCaseShown(shown: boolean) {
    state = { ...state, caseShown: shown };
    emit();
  },
  /** Show or hide one view inside the All lens. */
  setAllShows(view: keyof AllShows, on: boolean) {
    state = { ...state, allShows: { ...state.allShows, [view]: on } };
    emit();
  },
  setLens(lens: Lens) {
    if (lens === state.lens) return;
    // No view adds a load of its own: Flex stays flat until a thumb presses (its hint says to hold), so every bend
    // on screen is one the person made.
    state = { ...state, lens };
    emit();
  },
  /**
   * A screen's lens. A screen answering a hand gesture made in a lens that looks
   * for one thing (radio, heat, air, flex) keeps that lens: the answer never
   * changes the view under you. Otherwise (All, a typed ask) the screen's lens applies.
   */
  screenLens(lens: Lens) {
    if (answeringGesture && FOCUS_LENSES.includes(state.lens)) return;
    // A screen about bending that was asked for in words needs a load to show: a thumb on the middle of the board.
    // (The Flex view itself adds none; a hold is how a person presses.)
    if (lens === 'flex' && !state.device.press) {
      const b = state.device.board;
      // Its own undo step, so Z takes this press away and not the person's last change with it.
      deviceStore.checkpoint();
      deviceStore.update((d) => ({ ...d, press: { xMm: b.lengthMm * 0.55, yMm: b.widthMm * 0.5, newtons: 20 } }));
    }
    deviceStore.setLens(lens);
  },
  /** The bench says whether the screen on its way answers a hand gesture (true) or a typed ask (false). */
  answering(gesture: boolean) { answeringGesture = gesture; },
  select(selected: string | null) { if (selected !== state.selected) { state = { ...state, selected }; emit(); } },
  /** Called by the scene's frame loop after a sim tick; readings refresh a few times a second. The shown readings
   *  move only when a reading has changed enough to see, so the numbers on screen hold still while the solves settle. */
  ticked(withReadings: boolean) {
    if (!withReadings) { state = { ...state, frame: state.frame + 1 }; return; }
    const readings = sim.readings();
    // Once the solves stop moving, the screen takes their settled values even where they're within the step.
    const settled = state.readings !== null && !readingsMoved(state.readings, readings, SETTLED_SHARE);
    const shownReadings = settled || state.shownReadings === null ? readings : heldReadings(state.shownReadings, readings);
    state = { ...state, frame: state.frame + 1, readings, shownReadings };
    emit();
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

/** A reading change smaller than this share of the reading doesn't change what the screen shows (1% of 40 °C is
 *  0.4 °C). READING_FLOOR keeps a reading of zero responsive to any real change. */
const READING_SHARE = 0.01, READING_FLOOR = 1e-6;
/** Readings that changed by less than this share since the last refresh have settled. */
const SETTLED_SHARE = 0.0005;
/** Whether any reading in b differs from a by more than share of it (by default, the noise the solves make while
 *  they settle). A value that isn't finite moves whenever it changes. */
export function readingsMoved(a: unknown, b: unknown, share = READING_SHARE): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return !Object.is(a, b);
    return Math.abs(a - b) > Math.max(READING_FLOOR, share * Math.abs(a));
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a !== b;
  const keysA = Object.keys(a), keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return true;
  return keysB.some((k) => readingsMoved((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], share));
}

/** The air solve's fastest speed wanders a few percent as it settles; it needs a bigger change before it shows. */
const SHARE_BY_READING: Record<string, number> = { airPeakMps: 0.08 };
/**
 * The readings to show next: each value keeps what is on screen unless it has moved past its own step, so one
 * wandering reading doesn't refresh the others. Returns shown itself when nothing moved, so nothing redraws.
 */
export function heldReadings<T>(shown: T, next: T, share = READING_SHARE): T {
  if (typeof shown !== 'object' || typeof next !== 'object' || shown === null || next === null) return readingsMoved(shown, next, share) ? next : shown;
  const shownRecord = shown as Record<string, unknown>, nextRecord = next as Record<string, unknown>;
  if (Object.keys(shownRecord).length !== Object.keys(nextRecord).length || Object.keys(nextRecord).some((k) => !(k in shownRecord))) return next;
  let changed = false;
  const merged: Record<string, unknown> = {};
  for (const k of Object.keys(nextRecord)) {
    merged[k] = heldReadings(shownRecord[k], nextRecord[k], SHARE_BY_READING[k] ?? share);
    if (merged[k] !== shownRecord[k]) changed = true;
  }
  return changed ? (merged as T) : shown;
}
