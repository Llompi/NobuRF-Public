/**
 * Your boards: every board you work on in Live is kept in this browser (no
 * account, nothing leaves the device), so you can close the tab and pick up
 * where you left off. Each saved board holds its scene (the same text as a
 * .noburf-live.json file) and a snapshot of its settled readings, taken each
 * time the live solves settle; the snapshot from your last visit is what a
 * reopened board is compared against, so after a change you see what moved
 * since last time.
 *
 * Storage is IndexedDB (scenes with imported copper or solids run to
 * megabytes, past what localStorage holds); a browser that refuses it gets a
 * store kept for this tab only, and the list says so.
 */
import type { Device, DeviceReadings, Part } from './device';

/** Settled readings at one moment: what a later visit is compared with. */
export interface Snapshot {
  atMs: number;
  /** Each part's temperature, °C, by part id (with its name then, for a part since removed). */
  parts: Record<string, { label: string; c: number }>;
  hottestC: number;
  airPeakMps: number;
  /** Antenna best match, GHz; null on a board with no antenna. */
  antennaGHz: number | null;
  strainMicro: number;
}

/** A top view small enough to draw every saved board in the list without opening its scene. */
export interface Outline {
  lengthMm: number;
  widthMm: number;
  parts: Array<{ id: string; kind: Part['kind']; x: number; y: number; w: number; d: number }>;
  antenna: { x: number; y: number; l: number; w: number } | null;
}

export interface BoardMeta {
  id: string;
  name: string;
  createdAt: number;
  savedAt: number;
  openedAt: number;
  outline: Outline;
  /** The latest settled readings. */
  last: Snapshot | null;
  /** Readings at the end of earlier visits, oldest first (at most MAX_VISITS). */
  visits: Snapshot[];
  /** The up-front demo's version (UpFrontDemo.version) when this board began as the demo on the bench; false when it
   *  began as a board of the person's own (a file, an import). Absent on records saved before 0.3.1's sample case. */
  demo?: number | false;
}

export const MAX_VISITS = 12;

export function snapshotOf(d: Device, r: DeviceReadings, antennaGHz: number, atMs = Date.now()): Snapshot {
  const parts: Snapshot['parts'] = {};
  for (const p of d.parts) if (Number.isFinite(r.partTempC[p.id])) parts[p.id] = { label: p.label, c: r.partTempC[p.id] };
  return { atMs, parts, hottestC: r.hottest.c, airPeakMps: r.airPeakMps, antennaGHz: d.hasAntenna === false || d.ownAntenna ? null : antennaGHz, strainMicro: r.maxStrainMicro };
}

export function outlineOf(d: Device): Outline {
  return {
    lengthMm: d.board.lengthMm,
    widthMm: d.board.widthMm,
    parts: d.parts.map((p) => ({ id: p.id, kind: p.kind, x: p.xMm, y: p.yMm, w: p.wMm, d: p.dMm })),
    antenna: d.hasAntenna === false ? null : { x: d.antenna.xMm, y: d.antenna.yMm, l: d.antenna.lMm, w: d.antenna.wMm },
  };
}

/** One reading that moved between two snapshots. */
export interface Change {
  key: string;
  label: string;
  from: number;
  to: number;
  unit: string;
  /** Decimals to show. */
  digits: number;
}

/**
 * What moved from base to now, biggest first among the parts. A change smaller
 * than the live solves' own settling (0.5 °C, 1 MHz, 0.05 m/s, 2 % strain) is
 * left out, so a board left alone reads "nothing moved".
 */
export function compare(base: Snapshot, now: Snapshot): { changes: Change[]; added: string[]; removed: string[] } {
  const parts: Change[] = [];
  for (const [id, n] of Object.entries(now.parts)) {
    const b = base.parts[id];
    if (b && Math.abs(n.c - b.c) >= 0.5) parts.push({ key: `part:${id}`, label: n.label, from: b.c, to: n.c, unit: '°C', digits: 0 });
  }
  parts.sort((a, b) => Math.abs(b.to - b.from) - Math.abs(a.to - a.from));
  const changes = [...parts];
  if (Math.abs(now.hottestC - base.hottestC) >= 0.5 && !parts.length) changes.push({ key: 'hottest', label: 'Hottest spot', from: base.hottestC, to: now.hottestC, unit: '°C', digits: 0 });
  if (Math.abs(now.airPeakMps - base.airPeakMps) >= 0.05) changes.push({ key: 'air', label: 'Fastest air', from: base.airPeakMps, to: now.airPeakMps, unit: 'm/s', digits: 1 });
  if (base.antennaGHz !== null && now.antennaGHz !== null && Math.abs(now.antennaGHz - base.antennaGHz) >= 0.001) changes.push({ key: 'antenna', label: 'Antenna', from: base.antennaGHz, to: now.antennaGHz, unit: 'GHz', digits: 3 });
  if (Math.abs(now.strainMicro - base.strainMicro) >= Math.max(10, 0.02 * Math.max(now.strainMicro, base.strainMicro))) changes.push({ key: 'strain', label: 'Peak strain', from: base.strainMicro, to: now.strainMicro, unit: 'µε', digits: 0 });
  const added = Object.entries(now.parts).filter(([id]) => !base.parts[id]).map(([, p]) => p.label);
  const removed = Object.entries(base.parts).filter(([id]) => !now.parts[id]).map(([, p]) => p.label);
  return { changes, added, removed };
}

/** A change in words, as "Regulator 67 → 46 °C". */
export function changeText(c: Change): string {
  return `${c.label} ${c.from.toFixed(c.digits)} → ${c.to.toFixed(c.digits)} ${c.unit}`;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "Dec 3". */
export function ago(atMs: number, nowMs = Date.now()): string {
  const s = Math.max(0, (nowMs - atMs) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return 'yesterday';
  return new Date(atMs).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** A name not yet used by another saved board: "Wireless sensor", then "Wireless sensor 2". */
export function freeName(want: string, taken: string[]): string {
  const base = want.trim() || 'Untitled board';
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base} ${i}`)) return `${base} ${i}`;
}

export interface BoardStore {
  /** Saved boards, opened most recently first. */
  all(): Promise<BoardMeta[]>;
  scene(id: string): Promise<string | null>;
  /** Write a board's record, and its scene when given. Without a scene, a board no longer kept (deleted in another
   *  tab) is left deleted. */
  put(meta: BoardMeta, scene?: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** False when nothing outlives the tab. */
  readonly lasting: boolean;
}

const newestFirst = (a: BoardMeta, b: BoardMeta) => b.openedAt - a.openedAt || b.savedAt - a.savedAt;

/** Kept in memory: for tests, and for a browser that refuses IndexedDB. */
export function memoryStore(): BoardStore {
  const metas = new Map<string, BoardMeta>(), scenes = new Map<string, string>();
  return {
    lasting: false,
    all: async () => [...metas.values()].map((m) => structuredClone(m)).sort(newestFirst),
    scene: async (id) => scenes.get(id) ?? null,
    put: async (m, s) => { if (s === undefined && !scenes.has(m.id)) return; metas.set(m.id, structuredClone(m)); if (s !== undefined) scenes.set(m.id, s); },
    remove: async (id) => { metas.delete(id); scenes.delete(id); },
  };
}

const DB = 'noburf-live-boards';
const req = <T>(r: IDBRequest<T>) => new Promise<T>((ok, bad) => { r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
const done = (t: IDBTransaction) => new Promise<void>((ok, bad) => { t.oncomplete = () => ok(); t.onerror = () => bad(t.error); t.onabort = () => bad(t.error ?? new Error('aborted')); });

/** IndexedDB, two stores: the small records the list reads, and the scenes, read only when a board opens. */
export async function indexedStore(): Promise<BoardStore> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => { open.result.createObjectStore('meta', { keyPath: 'id' }); open.result.createObjectStore('scene'); };
  const db = await req(open);
  db.onversionchange = () => db.close();
  return {
    lasting: true,
    async all() { return ((await req(db.transaction('meta').objectStore('meta').getAll())) as BoardMeta[]).sort(newestFirst); },
    async scene(id) { return ((await req(db.transaction('scene').objectStore('scene').get(id))) as string | undefined) ?? null; },
    async put(m, s) {
      const t = db.transaction(['meta', 'scene'], 'readwrite');
      if (s !== undefined) { t.objectStore('meta').put(m); t.objectStore('scene').put(s, m.id); }
      else {
        const has = t.objectStore('scene').count(m.id);
        has.onsuccess = () => { if (has.result) t.objectStore('meta').put(m); };
      }
      await done(t);
    },
    async remove(id) {
      const t = db.transaction(['meta', 'scene'], 'readwrite');
      t.objectStore('meta').delete(id);
      t.objectStore('scene').delete(id);
      await done(t);
    },
  };
}

/** The browser's lasting store, or one for this tab when the browser refuses (some private windows). */
export async function browserStore(): Promise<BoardStore> {
  try { return await indexedStore(); } catch { return memoryStore(); }
}
