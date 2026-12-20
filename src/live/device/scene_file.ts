/**
 * Saving the bench: the whole scene as a .noburf-live.json file that loads
 * back as it was (board, parts with their library ids and modes, traces,
 * vents, press, an imported board's copper and imported solids), and the live
 * readings as CSV or JSON, each part's heat with how it was worked out and
 * the datasheets behind it.
 */
import * as THREE from 'three';
import { BENCH_CASE_MARGIN_MM, caseAirRoomMm, FAN_SIZES_MM, MAX_ANTENNA_PADS, MAX_PACKAGE_NAME, type Device, type DeviceReadings, type Part } from './device';
import { boardArt, MAX_BOARD_AREA_MM2, MAX_BOARD_MM, registerBoardArt, type BoardArt } from './kicad';
import { PAD_SIDE_NAME } from './formats/board_design';
import { meshRegistry, newCaseMeshId } from './meshes';
import { catalogPart, categoryOf, citesOf, powerOf, powerParts, USB_V, type Cite } from './catalog';
import { powerFromSentence, readPowerSource } from './power_from';
import { DeviceSim } from './device';
import { traceLengthMm } from './traces';

export const SCENE_FORMAT = 'noburf-live-scene';
export const SCENE_VERSION = 1;
export const SCENE_EXTENSION = '.noburf-live.json';

interface SceneFile {
  format: typeof SCENE_FORMAT;
  version: number;
  device: Device;
  art?: { traces: number[]; vias: number[]; pads: number[]; pours: Array<{ pts: number[]; back: boolean }>; padSides?: number[] };
  /** Imported solids by part id: triangle corners, x y z in mm, three per corner. */
  meshes?: Record<string, number[]>;
  /** The person's own case, the same way. */
  enclosureMesh?: number[];
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const list = (a: Float32Array) => Array.from(a, r4);

export function sceneToJson(d: Device): string {
  const file: SceneFile = { format: SCENE_FORMAT, version: SCENE_VERSION, device: d };
  const art = boardArt(d.art);
  if (art) file.art = { traces: list(art.traces), vias: list(art.vias), pads: list(art.pads), pours: art.pours.map((p) => ({ pts: list(p.pts), back: p.back })), ...(art.padSides ? { padSides: Array.from(art.padSides) } : {}) };
  for (const p of d.parts) {
    const g = p.kind === 'mesh' ? meshRegistry.get(p.id) : undefined;
    const pos = g?.getAttribute('position');
    if (pos) (file.meshes ??= {})[p.id] = list(pos.array as Float32Array);
  }
  const shell = d.enclosure ? meshRegistry.get(d.enclosure.meshId)?.getAttribute('position') : undefined;
  if (shell) file.enclosureMesh = list(shell.array as Float32Array);
  return JSON.stringify(file);
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const within = (v: unknown, lo: number, hi: number): v is number => finite(v) && v >= lo && v <= hi;
const need = (ok: unknown, what: string) => { if (!ok) throw new Error(`This scene file is damaged: ${what}`); };
/** Most numbers a saved board's copper may hold, per list (a big KiCad board is well under this). */
const MAX_ART_NUMBERS = 2_000_000;
const numbers = (a: unknown): a is number[] => Array.isArray(a) && a.length <= MAX_ART_NUMBERS && a.every(finite);

function checkPart(p: Part, i: number, d: Device): void {
  need(p && typeof p.id === 'string' && p.id.length > 0 && p.id.length <= 64 && typeof p.label === 'string', `part ${i + 1} has no id or name`);
  need(['chip', 'regulator', 'battery', 'connector', 'mesh'].includes(p.kind), `part ${p.id} is of an unknown kind`);
  const L = d.board.lengthMm, W = d.board.widthMm;
  need(within(p.wMm, 0.1, L) && within(p.dMm, 0.1, W) && within(p.heightMm, 0, 100), `part ${p.id} has a bad size`);
  // A part may overhang the edge (an edge-mount connector), not float off the board.
  need(within(p.xMm, -p.wMm, L) && within(p.yMm, -p.dMm, W), `part ${p.id} is off the board`);
  need(within(p.watts, 0, 10), `part ${p.id} has a bad watts`);
  need(p.mode === undefined || typeof p.mode === 'string', `part ${p.id} has a bad mode`);
  need(p.pkg === undefined || (typeof p.pkg === 'string' && p.pkg.length <= MAX_PACKAGE_NAME), `part ${p.id} has a bad package name`);
  const c = catalogPart(p.catalogId);
  if (c) need(categoryOf(p) === c.category && (!p.mode || c.modes?.some((m) => m.id === p.mode)) && p.powerFrom === undefined, `part ${p.id} does not match its library part`);
  const from: unknown = p.powerFrom;
  if (from === undefined) return;
  const by = from && typeof from === 'object' ? (from as Record<string, unknown>).by : undefined;
  need(by === 'you' || by === 'your_ai', `part ${p.id} says its power came from somewhere unknown`);
  if (by === 'your_ai') {
    try { readPowerSource((from as Record<string, unknown>).source); } catch (e) { need(false, `part ${p.id} has a bad power source: ${(e as Error).message}`); }
  }
}

function checkDevice(d: Device): void {
  need(d && d.board && within(d.board.lengthMm, 1, MAX_BOARD_MM) && within(d.board.widthMm, 1, MAX_BOARD_MM), 'no board size, or the board is larger than the bench takes');
  need(d.board.lengthMm * d.board.widthMm <= MAX_BOARD_AREA_MM2, 'the board is larger than the bench takes');
  need(within(d.board.thicknessMm, 0.2, 10) && Number.isInteger(d.board.copperLayers) && within(d.board.copperLayers, 1, 32), 'bad board thickness or layers');
  need(d.name === undefined || typeof d.name === 'string', 'bad name');
  need(Array.isArray(d.parts) && d.parts.length <= 2000, 'no parts list');
  d.parts.forEach((p, i) => checkPart(p, i, d));
  need(new Set(d.parts.map((p) => p.id)).size === d.parts.length, 'two parts share an id');
  const a = d.antenna;
  need(a && within(a.lMm, 1, 300) && within(a.wMm, 1, 300) && within(a.hMm, 0.05, 10) && within(a.epsR, 1, 20) && within(a.tanDelta, 0, 1)
    && finite(a.feedXMm) && finite(a.feedYMm) && finite(a.xMm) && finite(a.yMm), 'bad antenna');
  need(Array.isArray(d.screws) && d.screws.length <= 64 && d.screws.every((x) => finite(x?.xMm) && finite(x?.yMm)), 'bad screws');
  need(within(d.caseMarginMm, 0, 50) && within(d.inletMps, 0, 20) && within(d.airC, -40, 85) && (d.sunWm2 === undefined || within(d.sunWm2, 0, 1400)), 'bad case or air settings');
  const shell = d.enclosure;
  need(shell === undefined || shell === null || (typeof shell.label === 'string' && shell.label.length <= 80 && typeof shell.meshId === 'string'
    && caseAirRoomMm(d.board, shell.lengthMm, shell.widthMm, shell.heightMm) !== null), 'bad case');
  const vent = (v: Device['inlet']) => v === null || (within(v?.yMm, -50, d.board.widthMm + 50) && within(v?.openMm, 0, d.board.widthMm + 100));
  need(vent(d.inlet) && vent(d.outlet), 'bad vents');
  const fan = d.fan;
  need(fan === undefined || fan === null || (['inlet', 'outlet'].includes(fan.onVent) && ['in', 'out'].includes(fan.blows) && (FAN_SIZES_MM as readonly number[]).includes(fan.sizeMm)
    && typeof fan.directionKnown === 'boolean' && d.inlet !== null && d.outlet !== null), 'bad fan');
  need(d.press === null || (within(d.press?.xMm, 0, d.board.lengthMm) && within(d.press?.yMm, 0, d.board.widthMm) && within(d.press?.newtons, 0, 500)), 'bad press');
  const ends = new Set([...d.parts.map((p) => p.id), 'antenna']);
  need(d.traces === undefined || (Array.isArray(d.traces) && d.traces.length <= 200 && d.traces.every((t) => typeof t?.id === 'string' && typeof t.label === 'string'
    && ends.has(t.from) && ends.has(t.to) && Array.isArray(t.bends) && t.bends.length <= 64 && t.bends.every((b) => Array.isArray(b) && b.length === 2 && b.every(finite))
    && within(t.wMm, 0.01, 20) && within(t.cuMm, 0.001, 1))), 'bad traces');
  const own = d.ownAntenna;
  need(own === undefined || own === null || (typeof own.ref === 'string' && typeof own.label === 'string' && typeof own.footprint === 'string'
    && [own.x0Mm, own.y0Mm, own.x1Mm, own.y1Mm].every(finite) && (own.unsolvableBecause === null || typeof own.unsolvableBecause === 'string')
    && Array.isArray(own.pads) && own.pads.length <= MAX_ANTENNA_PADS && own.pads.every((q) => typeof q?.name === 'string' && typeof q.net === 'string'
      && [q.xMm, q.yMm, q.wMm, q.hMm, q.angleRad].every(finite) && typeof q.round === 'boolean' && PAD_SIDE_NAME.includes(q.side))), 'bad antenna footprint');
}

/** Read a scene file back into a Device; notes say what could not come back. Throws on a file that is not a scene or is damaged. */
export function sceneFromJson(text: string): { device: Device; notes: string[] } {
  let file: SceneFile;
  try { file = JSON.parse(text) as SceneFile; } catch { throw new Error('This is not a NobuRF Live scene (not JSON)'); }
  if (file?.format !== SCENE_FORMAT) throw new Error('This is not a NobuRF Live scene file');
  if (!(file.version <= SCENE_VERSION)) throw new Error(`This scene was saved by a newer NobuRF Live (version ${file.version})`);
  const d = file.device;
  checkDevice(d);
  need(file.art === undefined || (file.art && numbers(file.art.traces) && numbers(file.art.vias) && numbers(file.art.pads) && Array.isArray(file.art.pours)
    && file.art.pours.length <= 10_000 && file.art.pours.every((p) => numbers(p?.pts) && typeof p.back === 'boolean')
    && (file.art.padSides === undefined || (numbers(file.art.padSides) && file.art.padSides.length === file.art.pads.length / 6 && file.art.padSides.every((v) => PAD_SIDE_NAME[v] !== undefined)))), 'bad board copper');
  need(file.meshes === undefined || (typeof file.meshes === 'object' && Object.values(file.meshes).every(numbers)), 'bad solids');
  need(file.enclosureMesh === undefined || numbers(file.enclosureMesh), 'bad case shape');
  const notes: string[] = [];
  const unknown = d.parts.filter((p) => p.catalogId && !catalogPart(p.catalogId));
  if (unknown.length) notes.push(`${unknown.map((p) => p.label).join(', ')}: not in this version's library, so kept at the power saved with it.`);
  let device: Device = { ...d, parts: d.parts.map((p) => (p.catalogId && !catalogPart(p.catalogId) ? { ...p, catalogId: undefined, mode: undefined } : p)) };
  // A scene file may come from someone else, so its words for why the antenna can't be solved are not shown as NobuRF's.
  if (device.ownAntenna?.unsolvableBecause) device = { ...device, ownAntenna: { ...device.ownAntenna, unsolvableBecause: 'When this scene was saved, its antenna could not be solved from the board file it came from. Drop that board file to see why.' } };

  if (file.art) {
    const art: BoardArt = { traces: new Float32Array(file.art.traces), vias: new Float32Array(file.art.vias), pads: new Float32Array(file.art.pads), pours: file.art.pours.map((p) => ({ pts: new Float32Array(p.pts), back: p.back })), ...(file.art.padSides ? { padSides: new Uint8Array(file.art.padSides) } : {}) };
    const id = `scene-${Math.random().toString(36).slice(2, 8)}`;
    registerBoardArt(id, art);
    device = { ...device, art: id };
  } else if (device.art) device = { ...device, art: undefined };

  // Shapes go into meshRegistry only once the whole file has passed, so a damaged file leaves the bench's shapes as they were.
  const shapes = new Map<string, THREE.BufferGeometry | null>();
  const shapeOf = (pts: number[] | undefined) => {
    if (!pts?.length || pts.length % 9) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
    g.computeVertexNormals();
    return g;
  };
  if (device.enclosure) {
    const shell = shapeOf(file.enclosureMesh);
    if (shell) {
      // A fresh id, so a case already on the bench (and its undo history) keeps its own shape.
      const meshId = newCaseMeshId();
      shapes.set(meshId, shell);
      device = { ...device, enclosure: { ...device.enclosure, meshId } };
    } else {
      notes.push(`${device.enclosure.label}: the case's shape was not in the file, so the bench's own box stands in for it.`);
      device = { ...device, enclosure: null, caseMarginMm: BENCH_CASE_MARGIN_MM };
    }
  }
  for (const p of device.parts) {
    if (p.kind !== 'mesh') continue;
    const shape = shapeOf(file.meshes?.[p.id]);
    shapes.set(p.id, shape);
    if (!shape) notes.push(`${p.label}: its shape was not in the file, so it shows as a box.`);
  }
  // Library parts take their power from the datasheets in this version, so a saved file never carries stale heat.
  device = powerParts(device);
  // Build the live sim once here, so a file that passes the checks but still cannot be solved fails now, not on screen.
  try { new DeviceSim(device).tick(1, 1, 5); } catch (e) { throw new Error(`This scene file is damaged: ${(e as Error).message}`); }
  for (const [id, shape] of shapes) { if (shape) meshRegistry.set(id, shape); else meshRegistry.delete(id); }
  return { device, notes };
}

export interface ReadingsRow { what: string; name: string; value: number; unit: string; how?: string; caveats?: string; sources?: string }

/** The readings as rows: each part's heat and temperature, the hottest spot, strain, air, antenna, and each trace. */
export function readingRows(d: Device, r: DeviceReadings, antennaGHz: number): ReadingsRow[] {
  const rows: ReadingsRow[] = [];
  const cited = (x: Cite) => `${x.doc}, ${x.where} <${x.url}>`;
  for (const p of d.parts) {
    const c = catalogPart(p.catalogId), work = powerOf(d, p);
    const sources = c ? citesOf(c).map(cited).join('; ') : p.powerFrom?.by === 'your_ai' ? cited(p.powerFrom.source) : undefined;
    const how = work ? work.how : powerFromSentence(p);
    rows.push({ what: 'part heat', name: c?.name ?? p.label, value: p.watts, unit: 'W', how, caveats: work?.caveats.join('; ') || undefined, sources });
    if (Number.isFinite(r.partTempC[p.id])) rows.push({ what: 'part temperature', name: c?.name ?? p.label, value: r.partTempC[p.id], unit: '°C' });
  }
  rows.push({ what: 'hottest spot', name: `at (${r.hottest.xMm.toFixed(0)}, ${r.hottest.yMm.toFixed(0)}) mm`, value: r.hottest.c, unit: '°C' });
  rows.push({ what: 'peak strain', name: d.press ? `press ${d.press.newtons} N` : 'no press', value: r.maxStrainMicro, unit: 'µε' });
  rows.push({ what: 'peak deflection', name: d.press ? `press ${d.press.newtons} N` : 'no press', value: r.maxDeflectMm, unit: 'mm' });
  rows.push({ what: 'air speed peak', name: `${d.inletMps} m/s in`, value: r.airPeakMps, unit: 'm/s' });
  if (d.hasAntenna !== false) rows.push({ what: 'antenna best match', name: d.ownAntenna ? `stand-in patch at ${d.ownAntenna.ref}, not your antenna` : 'patch estimate', value: antennaGHz, unit: 'GHz' });
  for (const t of d.traces ?? []) {
    rows.push({ what: 'trace length', name: t.label, value: traceLengthMm(d, t), unit: 'mm' });
    if (d.press) rows.push({ what: 'trace peak strain', name: t.label, value: r.traceStrainMicro[t.id] ?? 0, unit: 'µε' });
  }
  return rows;
}

const csvCell = (v: string | number | undefined) => {
  const s = v === undefined ? '' : typeof v === 'number' ? String(Math.round(v * 1e4) / 1e4) : v;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The readings as CSV, opening with a byte-order mark so Excel reads it as UTF-8 (°C, µε). */
export function readingsCsv(d: Device, r: DeviceReadings, antennaGHz: number): string {
  const rows = readingRows(d, r, antennaGHz);
  return '\uFEFF' + ['what,name,value,unit,how,caveats,sources', ...rows.map((x) => [x.what, x.name, x.value, x.unit, x.how, x.caveats, x.sources].map(csvCell).join(','))].join('\n') + '\n';
}

export function readingsJson(d: Device, r: DeviceReadings, antennaGHz: number): string {
  return JSON.stringify({
    format: 'noburf-live-readings',
    version: 1,
    note: 'Live coarse estimates from NobuRF Live, not a full solve.',
    assumptions: { supplyV: USB_V, supply: 'USB, nominal 5 V; a design input, not a measurement' },
    board: d.board,
    readings: readingRows(d, r, antennaGHz),
  }, null, 2);
}

/** Hand a file to the browser to save. */
export function download(name: string, data: string | Blob, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
