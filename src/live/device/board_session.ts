/**
 * Keeps the board on the bench saved as you work, and reopens saved boards.
 *
 * - The demo sensor is saved once you change it; a board from a file (any
 *   format that ends in deviceStore.load) is saved as soon as it lands.
 * - Every change is written a moment later; once the live solves settle, the
 *   readings are written too.
 * - The baseline is what "what moved" compares against: the readings from your
 *   last visit for a reopened board, else the first settled readings of this
 *   visit, until you mark a new one.
 */
import { useSyncExternalStore } from 'react';
import { creditTextOf, isDemoBoard, isUnchangedUpFrontDemo, isUpFrontBoard, UP_FRONT_DEMO, upFrontDevice, withUpFrontMarks } from './demo_board';
import { DeviceSim, type Device, type DeviceReadings } from './device';
import { antennaGHz } from './moves';
import { deviceStore } from './state';
import { settled } from './settle';
import { download, SCENE_EXTENSION, sceneFromJson, sceneToJson } from './scene_file';
import { browserStore, compare, freeName, MAX_VISITS, outlineOf, snapshotOf, type BoardMeta, type BoardStore, type Snapshot } from './boards';

export type BaselineKind = 'visit' | 'opened' | 'mark';

export interface SessionState {
  ready: boolean;
  /** False when this browser keeps boards for this tab only. */
  lasting: boolean;
  boards: BoardMeta[];
  /** The saved board on the bench; null while the demo is untouched or after its record was deleted. */
  currentId: string | null;
  baseline: { snap: Snapshot; kind: BaselineKind } | null;
  /** Latest settled readings of the board on the bench. */
  now: Snapshot | null;
  /** The bench reopened your last board on arrival; the welcome card shows until you get going. */
  welcome: boolean;
  error: string | null;
}

let state: SessionState = { ready: false, lasting: false, boards: [], currentId: null, baseline: null, now: null, welcome: false, error: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<SessionState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };

let store: BoardStore | null = null;
let generation = -1;
let lastDevice: Device | null = null;
/** The device as this board began, so an untouched demo is not saved. */
let pristine = '';
/** The device this board began with on the bench: only its settled readings may start the baseline. */
let startDevice: Device | null = null;
/** This board's record was deleted: keep it off the list until a new board starts. */
let detached = false;
let opening = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let lastTimer: ReturnType<typeof setTimeout> | undefined;
/** The solves settled once since the last change: from then on every fresh reading refreshes the snapshot, since
 *  "three readings agree" can fire while the heat still creeps a degree toward where it lands. */
let tracking = false;
let lastReadings: unknown = null;
/** When this board took the bench. */
let startedAt = Date.now();
let pageLoadedAt = Date.now();
/** True while the board on the bench is not the person's own (the fix-it challenge's board): nothing is saved. */
let paused: () => boolean = () => false;
let starting: Promise<void> | null = null;
/** The generation whose starting board is being settled on the side (once per board). */
let startSettling = -1;
let settleToken = 0;
const DEMO = JSON.stringify(upFrontDevice());
/** The record holding the board that began as the up-front demo as it opens now: its saves carry the demo's version. */
let demoRecordId: string | null = null;
/** A changed copy of an older opening of the up-front demo stays among the boards this visit: a saved copy of the demo as
 *  it opens now takes UP_FRONT_DEMO.nameBesideOlderCopy, so the two are told apart. */
let olderDemoCopyKept = false;

const current = () => state.boards.find((b) => b.id === state.currentId) ?? null;
const putBoards = (boards: BoardMeta[]) => set({ boards: [...boards].sort((a, b) => b.openedAt - a.openedAt || b.savedAt - a.savedAt) });
const replace = (m: BoardMeta) => putBoards([m, ...state.boards.filter((b) => b.id !== m.id)]);
const fail = (e: unknown) => set({ error: `Could not save this board here (${(e as Error).message ?? e}). Use Save to keep a file.` });

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), 700);
}

async function saveNow(m = current(), d = deviceStore.get().device) {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  clearTimeout(lastTimer);
  lastTimer = undefined;
  if (!m || !store) return;
  const next: BoardMeta = { ...m, savedAt: Date.now(), outline: outlineOf(d), ...(m.id === demoRecordId ? { demo: UP_FRONT_DEMO.version } : {}) };
  if (state.boards.some((b) => b.id === m.id)) replace(next);
  try { await store.put(next, sceneToJson(d, creditTextOf(d))); if (state.error) set({ error: null }); } catch (e) { fail(e); }
}

async function create() {
  if (!store || paused()) return;
  const d = deviceStore.get().device;
  const now = Date.now(), fromDemo = pristine === DEMO;
  const want = fromDemo && olderDemoCopyKept ? UP_FRONT_DEMO.nameBesideOlderCopy : d.name ?? (d.parts.some((p) => p.id === 'mcu') ? 'Wireless sensor' : 'Untitled board');
  const m: BoardMeta = { id: `b${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: freeName(want, state.boards.map((b) => b.name)), createdAt: now, savedAt: now, openedAt: now, outline: outlineOf(d), last: state.now, visits: [], demo: fromDemo ? UP_FRONT_DEMO.version : false };
  if (fromDemo) demoRecordId = m.id;
  set({ currentId: m.id });
  replace(m);
  await saveNow();
}

/** After a change: once the solves settle, keep the readings, and keep them fresh from then on. A drag makes a
 *  change every frame, so the wait starts once the changes pause for a moment. */
async function snapshotWhenSettled() {
  const token = ++settleToken;
  tracking = false;
  await new Promise((ok) => setTimeout(ok, 250));
  if (token !== settleToken) return;
  await settled(12000);
  if (token !== settleToken) return;
  tracking = true;
  refresh();
}

/** Take the readings now as the board's latest (and as the baseline while the board is as it began, with no other). */
function refresh() {
  const { device, readings, antennaGHz } = deviceStore.get();
  if (!readings) return;
  lastReadings = readings;
  const snap = snapshotOf(device, readings, antennaGHz);
  const b = state.baseline;
  const asOpened = device === startDevice && (!b || b.kind === 'opened');
  set({ now: snap, ...(asOpened ? { baseline: { snap, kind: 'opened' as const } } : {}) });
  const m = current();
  if (!m) return;
  replace({ ...m, last: snap });
  // At most one write every 1.5 s while readings stream in.
  lastTimer ??= setTimeout(() => void keepLast(), 1500);
}

/**
 * The board as it began, settled on its own sim in small slices between frames: the baseline when you changed the
 * board before the live solves had settled on how it began. Settled here means three
 * checks 10 ticks apart agree within 0.05 °C and 0.02 m/s: tighter than settled(), since nothing is drawn meanwhile.
 */
async function settleOffscreen(d: Device, token: number): Promise<Snapshot | null> {
  const sim = new DeviceSim(d);
  const seen: DeviceReadings[] = [];
  for (let i = 0; i < 60; i++) {
    for (let k = 0; k < 10; k++) sim.tick(20, 30);
    const r = sim.readings();
    seen.push(r);
    const t = seen.slice(-3);
    if (t.length === 3 && t.every((x) => Math.abs(x.hottest.c - r.hottest.c) < 0.05 && Math.abs(x.airPeakMps - r.airPeakMps) < 0.02)) return snapshotOf(d, r, antennaGHz(d));
    await new Promise((ok) => setTimeout(ok, 16));
    if (token !== generation) return null;
  }
  return null;
}

/** Start the baseline from the board as it began, when the live solves never settled on it. */
async function baselineFromStart() {
  const gen = generation, d = startDevice;
  if (!d) return;
  startSettling = gen;
  const snap = await settleOffscreen(d, gen);
  if (snap && gen === generation && !state.baseline) set({ baseline: { snap: { ...snap, atMs: startedAt }, kind: 'opened' } });
}

async function keepLast() {
  clearTimeout(lastTimer);
  lastTimer = undefined;
  const m = current();
  if (m && store) try { await store.put(m); } catch (e) { fail(e); }
}

function onDevice() {
  const s = deviceStore.get();
  if (s.generation !== generation) {
    // A change still waiting to be written belongs to the board that just left the bench: write it to that one now.
    const leaving = current();
    if (leaving && lastDevice && (saveTimer || lastTimer)) void saveNow(leaving, lastDevice);
    generation = s.generation;
    lastDevice = startDevice = s.device;
    startedAt = Date.now();
    pristine = JSON.stringify(s.device);
    if (opening) return;
    detached = false;
    set({ currentId: null, baseline: null, now: null });
    void snapshotWhenSettled();
    if (pristine !== DEMO) void create();
    return;
  }
  if (s.device === lastDevice) {
    if (tracking && s.readings !== lastReadings) refresh();
    return;
  }
  lastDevice = s.device;
  if (state.welcome) set({ welcome: false });
  // Changed before the solves settled on how the board began: settle that on the side, so there is still a "before".
  if (!state.baseline && startSettling !== generation) void baselineFromStart();
  void snapshotWhenSettled();
  if (detached) return;
  if (state.currentId) saveSoon();
  else if (JSON.stringify(s.device) !== pristine) void create();
}

/** Open a saved board on the bench; its last readings become what "what moved" compares against. */
export async function openBoard(id: string, welcome = false): Promise<boolean> {
  if (!store) return false;
  await saveNow();
  const m = state.boards.find((b) => b.id === id);
  const text = await store.scene(id).catch(() => null);
  if (!m || !text) { set({ error: 'That board could not be read back from this browser.' }); return false; }
  let device: Device;
  try { device = withUpFrontMarks(sceneFromJson(text).device); } catch (e) { set({ error: `${m.name}: ${(e as Error).message}` }); return false; }
  opening = true;
  try { deviceStore.load(device, `Opened ${m.name}`, true); } finally { opening = false; }
  const now = Date.now();
  // A visit is a page load: readings from before this one count once; reopening a board within it adds none.
  const visits = m.last && m.last.atMs < pageLoadedAt && m.visits.at(-1)?.atMs !== m.last.atMs ? [...m.visits, m.last].slice(-MAX_VISITS) : m.visits;
  // Opened from the list by the person: theirs from here on, so a later visit resumes it (a record saved before the
  // stamp, with no demo field, would otherwise open the demo beside it).
  const next: BoardMeta = { ...m, openedAt: now, visits, ...(welcome ? {} : { demo: m.demo ?? false }) };
  detached = false;
  set({ currentId: id, baseline: m.last ? { snap: m.last, kind: 'visit' } : null, now: null, welcome, error: null });
  replace(next);
  void snapshotWhenSettled();
  try { await store.put(next); } catch (e) { fail(e); }
  return true;
}

export async function remove(id: string): Promise<void> {
  if (!store) return;
  if (id === state.currentId) { detached = true; set({ currentId: null }); }
  putBoards(state.boards.filter((b) => b.id !== id));
  try { await store.remove(id); } catch (e) { fail(e); }
}

export async function rename(id: string, name: string): Promise<void> {
  const m = state.boards.find((b) => b.id === id);
  const clean = name.trim().slice(0, 80);
  if (!m || !store || !clean || clean === m.name) return;
  const next = { ...m, name: freeName(clean, state.boards.filter((b) => b.id !== id).map((b) => b.name)) };
  replace(next);
  try { await store.put(next); } catch (e) { fail(e); }
}

/** Save a saved board as a .noburf-live.json file (opens here again, or in Live on another computer). */
export async function downloadBoard(id: string): Promise<void> {
  if (id === state.currentId) await saveNow();
  const m = state.boards.find((b) => b.id === id);
  const text = m && store ? await store.scene(id) : null;
  if (m && text) download(`${m.name.replace(/[^A-Za-z0-9_-]+/g, '-').toLowerCase()}${SCENE_EXTENSION}`, text, 'application/json');
}

/** Compare from here on: the readings now become the baseline. */
export function mark(): void {
  if (state.now) set({ baseline: { snap: state.now, kind: 'mark' } });
}

export function dismissWelcome(): void { if (state.welcome) set({ welcome: false }); }
export function clearError(): void { set({ error: null }); }

/** What moved since the baseline, in a line the model can read; '' when nothing did. */
export function sinceLine(): string {
  const { baseline, now } = state;
  if (!baseline || !now) return '';
  const { changes, added, removed } = compare(baseline.snap, now);
  const bits = changes.map((c) => `${c.label} ${c.from.toFixed(c.digits)}→${c.to.toFixed(c.digits)} ${c.unit}`);
  if (added.length) bits.push(`added ${added.join(', ')}`);
  if (removed.length) bits.push(`removed ${removed.join(', ')}`);
  if (!bits.length) return '';
  const since = baseline.kind === 'visit' ? 'their last visit' : baseline.kind === 'mark' ? 'the point they marked' : 'they opened this board';
  return `(Since ${since}: ${bits.join('; ')})`;
}

/**
 * What a returning visit does with the board opened last: 'open' it as saved (a board of the person's own, or the demo
 * as it opens now with changes of theirs); 'adopt' it, opening the demo as it opens now in its place and keeping the
 * record as the one the next change saves over (the up-front demo with no change of theirs, as it opens now or opened
 * before); or open the demo as it opens now 'beside' it, the record kept untouched among their boards (a copy of an
 * older opening of a demo with changes of theirs, or of the made-up sensor that opened 0.3.0).
 */
async function onReturn(m: BoardMeta): Promise<{ action: 'open' | 'adopt' | 'beside'; upFront: boolean }> {
  const open = { action: 'open' as const, upFront: false };
  if (m.demo === false) return open;
  const text = await store!.scene(m.id).catch(() => null);
  // The device as written, not read back through the scene reader, so its copper isn't registered a second time. Text
  // that isn't JSON is no copy of the demo: openBoard then says the board can't be read.
  let saved: Device | undefined;
  try { saved = text ? (JSON.parse(text) as { device?: Device }).device : undefined; } catch { return open; }
  if (!saved || !isDemoBoard(saved)) return open;
  const upFront = isUpFrontBoard(saved);
  if (isUnchangedUpFrontDemo(saved)) return { action: 'adopt', upFront };
  return { action: m.demo === UP_FRONT_DEMO.version ? 'open' : 'beside', upFront };
}

/**
 * Start keeping boards. resume: reopen the board opened last (a returning
 * visit picks up where it left off). Resolves once the list is read.
 */
export function startBoards(opts: { resume: boolean; store?: BoardStore; paused?: () => boolean }): Promise<void> {
  // Once per page (React's dev double-run of effects calls this twice).
  return (starting ??= start(opts));
}

async function start(opts: { resume: boolean; store?: BoardStore; paused?: () => boolean }): Promise<void> {
  paused = opts.paused ?? (() => false);
  store = opts.store ?? await browserStore();
  let boards: BoardMeta[] = [];
  try { boards = await store.all(); } catch (e) { fail(e); }
  set({ ready: true, lasting: store.lasting, boards });
  deviceStore.subscribe(onDevice);
  // Leaving the tab: write what is pending now rather than in a moment.
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && (saveTimer || lastTimer)) void saveNow(); });
  generation = deviceStore.get().generation;
  lastDevice = startDevice = deviceStore.get().device;
  startedAt = Date.now();
  pristine = JSON.stringify(lastDevice);
  const onReturnTo = opts.resume && boards.length ? await onReturn(boards[0]) : null;
  if (onReturnTo?.action === 'open' && await openBoard(boards[0].id, true)) return;
  if (onReturnTo?.action === 'adopt') { demoRecordId = boards[0].id; set({ currentId: boards[0].id }); }
  // A changed copy of an older opening of the up-front board is kept beside it (one of the made-up sensor has a name of
  // its own).
  olderDemoCopyKept = onReturnTo?.action === 'beside' && onReturnTo.upFront;
  if (pristine !== DEMO) void create();
  void snapshotWhenSettled();
}

/** For tests: forget everything, as a new page load would (the store is not touched). */
export function resetBoardsForTest(): void {
  pageLoadedAt = Date.now(); store = null; starting = null; demoRecordId = null; olderDemoCopyKept = false; paused = () => false; generation = -1; lastDevice = startDevice = null; pristine = ''; detached = false; opening = false; tracking = false; lastReadings = null; startSettling = -1; clearTimeout(saveTimer); clearTimeout(lastTimer); lastTimer = undefined; settleToken++;
  state = { ready: false, lasting: false, boards: [], currentId: null, baseline: null, now: null, welcome: false, error: null };
}

export const boardsSession = { get: () => state, subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }, saveNow };

export function useBoards<T>(select: (s: SessionState) => T): T {
  return useSyncExternalStore(boardsSession.subscribe, () => select(state));
}
