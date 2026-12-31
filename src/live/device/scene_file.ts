/**
 * Saving the bench: the whole scene as a .noburf-live.json file that loads
 * back as it was (board, parts with their library ids and modes, traces,
 * vents, press, an imported board's copper and imported solids), and the live
 * readings as CSV or JSON, each part's heat with how it was worked out and
 * the datasheets behind it.
 */
import * as THREE from 'three';
import { airSpeedInMps, caseAirRoomMm, FAN_SIZES_MM, MAX_ANTENNA_PADS, MAX_FEED_PARTS, MAX_NET_NAME, MAX_PACKAGE_NAME, MAX_PART_REF, ownCaseRechecked, surroundingsOf, withoutCase, type Device, type DeviceReadings, type OwnAntenna, type Part } from './device';
import { boardArt, MAX_BOARD_AREA_MM2, MAX_BOARD_MM, registerBoardArt, type BoardArt } from './kicad';
import { INK_PAD_NUMBERS, mapFace, STROKE_NUMBERS, type BoardFace } from './formats/board_ink';
import { guessedCornerScrews, PAD_SIDE_NAME, SCREW_HOLE_MIN_MM, type InnerPour } from './formats/board_design';
import { LEAST_SIDE_MM, MAX_MARKING, MAX_SMALL_PARTS, MOST_SIDE_MM, SMALL_LOOKS, type SmallPart } from './small_parts';
import { MAX_SOLID_TRIANGLES, meshRegistry, newCaseMeshId, weldCorners } from './meshes';
import { catalogPart, categoryOf, citesOf, powerOf, powerParts, USB_V, type Cite } from './catalog';
import { powerFromSentence, readPowerSource } from './power_from';
import { DeviceSim } from './device';
import { traceLengthMm } from './traces';
import { base64Of, bytesOf } from './base64';
import { seedCaseReadings, type SavedCaseReadings } from './enclosure';

export const SCENE_FORMAT = 'noburf-live-scene';
/** Version 2 saves solids as welded corners and triangles (SavedShape); version 1 saved every corner as numbers. */
export const SCENE_VERSION = 2;
export const SCENE_EXTENSION = '.noburf-live.json';

interface SceneFile {
  format: typeof SCENE_FORMAT;
  version: number;
  /** The credit the board's license asks for, so it travels with the file. For whoever opens the file; Live doesn't read it back. */
  credit?: string;
  device: Device;
  art?: { traces: number[]; vias: number[]; pads: number[]; pours: Array<{ pts: number[]; back: boolean }>; padSides?: number[]; innerPours?: InnerPour[]; face?: BoardFace<number[]> };
  /** Imported solids by part id. A version 1 file has each as its triangle corners, x y z in mm, three per corner. */
  meshes?: Record<string, SavedShape | number[]>;
  /** The person's own case, the same way. */
  enclosureMesh?: SavedShape | number[];
}

/**
 * A solid's shape as a scene file keeps it: each distinct corner once, as little-endian 32-bit floats x y z in mm, and
 * each triangle as three little-endian 32-bit corner numbers, both base64. A finely tessellated case shares each corner
 * among about six triangles, so this is about a sixth the size of every corner written out as JSON numbers, and it
 * keeps the shape's floats exactly.
 */
interface SavedShape { corners: string; triangles: string }

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const list = (a: Float32Array) => Array.from(a, r4);

/** Typed arrays use the machine's byte order; every browser NobuRF runs in is little-endian, as the file is. */
function needLittleEndian(): void {
  if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw new Error('This computer stores numbers big-endian, which scene files with shapes are not written for');
}

/** Shapes already written out, by geometry: the autosave writes the scene on every change, and a shape doesn't change once on the bench. */
const savedShapes = new WeakMap<THREE.BufferGeometry, SavedShape>();

function savedShapeOf(g: THREE.BufferGeometry): SavedShape {
  const known = savedShapes.get(g);
  if (known) return known;
  // The corners are read three to a triangle, so an indexed shape (corners shared through an index) would be saved as
  // other triangles than it has. Every shape put on the bench is made non-indexed; one that isn't is a mistake here.
  if (g.index) throw new Error('A shape to save must list each triangle\'s corners in turn, not through an index.');
  needLittleEndian();
  const { corners, triangleCorners } = weldCorners(g.getAttribute('position').array as Float32Array);
  const shape = { corners: base64Of(new Uint8Array(corners.buffer)), triangles: base64Of(new Uint8Array(triangleCorners.buffer)) };
  savedShapes.set(g, shape);
  return shape;
}

/** A saved shape's triangle corners, x y z in mm, three per corner; null for one that is not a shape this file can hold. */
function cornersOfSaved(saved: unknown): Float32Array | null {
  if (Array.isArray(saved)) return saved.length <= 9 * MAX_SOLID_TRIANGLES && saved.length % 9 === 0 && saved.every(finite) ? new Float32Array(saved) : null;
  const s = saved as Partial<SavedShape> | null;
  if (!s || typeof s !== 'object' || typeof s.corners !== 'string' || typeof s.triangles !== 'string') return null;
  needLittleEndian();
  let cornerBytes: Uint8Array, triangleBytes: Uint8Array;
  try { cornerBytes = bytesOf(s.corners); triangleBytes = bytesOf(s.triangles); } catch { return null; }
  if (cornerBytes.length % 12 || triangleBytes.length % 12 || triangleBytes.length / 12 > MAX_SOLID_TRIANGLES) return null;
  const corners = new Float32Array(cornerBytes.buffer), triangles = new Uint32Array(triangleBytes.buffer);
  if (!corners.every(Number.isFinite)) return null;
  const count = corners.length / 3;
  const out = new Float32Array(triangles.length * 3);
  for (let k = 0; k < triangles.length; k++) {
    const c = triangles[k];
    if (c >= count) return null;
    out[3 * k] = corners[3 * c]; out[3 * k + 1] = corners[3 * c + 1]; out[3 * k + 2] = corners[3 * c + 2];
  }
  return out;
}

/** A face to save: a layer's run with more strokes or pads than a saved list may hold goes in as several, which draw the same. */
function savedFace(face: BoardFace, list: (a: Float32Array) => number[]): BoardFace<number[]> {
  const saved = mapFace(face, list);
  for (const layer of ['silk', 'maskOpenings', 'copper', 'moreCopper'] as const) saved[layer] &&= saved[layer].flatMap((run) => {
    const most = MAX_ART_NUMBERS - (MAX_ART_NUMBERS % (STROKE_NUMBERS * INK_PAD_NUMBERS)), parts = Math.max(1, Math.ceil(run.strokes.length / most), Math.ceil(run.pads.length / most));
    return parts === 1 ? [run] : Array.from({ length: parts }, (_, k) => ({ ...run, strokes: run.strokes.slice(k * most, (k + 1) * most), pads: run.pads.slice(k * most, (k + 1) * most), polygons: k ? [] : run.polygons }));
  });
  return saved;
}

export function sceneToJson(d: Device, credit?: string): string {
  const file: SceneFile = { format: SCENE_FORMAT, version: SCENE_VERSION, ...(credit ? { credit } : {}), device: d };
  const art = boardArt(d.art);
  if (art) file.art = { traces: list(art.traces), vias: list(art.vias), pads: list(art.pads), pours: art.pours.map((p) => ({ pts: list(p.pts), back: p.back })), ...(art.padSides ? { padSides: Array.from(art.padSides) } : {}), ...(art.innerPours ? { innerPours: art.innerPours.map((p) => ({ ...p, pts: list(p.pts) })) } : {}), ...(art.face ? { face: savedFace(art.face, list) } : {}) };
  for (const p of d.parts) {
    const g = p.kind === 'mesh' ? meshRegistry.get(p.id) : undefined;
    if (g) (file.meshes ??= {})[p.id] = savedShapeOf(g);
  }
  const shell = d.enclosure ? meshRegistry.get(d.enclosure.meshId) : undefined;
  if (shell) file.enclosureMesh = savedShapeOf(shell);
  return JSON.stringify(file);
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const within = (v: unknown, lo: number, hi: number): v is number => finite(v) && v >= lo && v <= hi;
const need = (ok: unknown, what: string) => { if (!ok) throw new Error(`This scene file is damaged: ${what}`); };
/** Most numbers a saved board's copper may hold, per list (a big KiCad board is well under this). */
const MAX_ART_NUMBERS = 2_000_000;
/** Every pad and every via of a board that can be saved may have its hole. */
const MAX_HOLE_NUMBERS = STROKE_NUMBERS * (MAX_ART_NUMBERS / 6 + MAX_ART_NUMBERS / 4);
const numbers = (a: unknown): a is number[] => Array.isArray(a) && a.length <= MAX_ART_NUMBERS && a.every(finite);

const isSavedSmallPart = (p: SmallPart | null) => !!p && SMALL_LOOKS.includes(p.look) && typeof p.ref === 'string' && p.ref.length <= MAX_PACKAGE_NAME && typeof p.marking === 'string' && p.marking.length <= MAX_MARKING
  && within(p.xMm, -MAX_BOARD_MM, 2 * MAX_BOARD_MM) && within(p.yMm, -MAX_BOARD_MM, 2 * MAX_BOARD_MM) && [p.lengthMm, p.widthMm].every((mm) => within(mm, LEAST_SIDE_MM, MOST_SIDE_MM)) && within(p.heightMm, 0.1, MOST_SIDE_MM) && finite(p.angleRad);
function isSavedFace(saved: unknown, padCount: number): saved is BoardFace<number[]> {
  const inGroupsOf = (stride: number, a: unknown) => numbers(a) && a.length % stride === 0;
  const layer = (runs: unknown) => runs === null || (Array.isArray(runs) && runs.length <= MAX_ART_NUMBERS && runs.every((run) => run && typeof run.clear === 'boolean'
    && (run.arePads === undefined || run.arePads === true) && (run.inside === undefined || inGroupsOf(2, run.inside))
    && inGroupsOf(STROKE_NUMBERS, run.strokes) && inGroupsOf(INK_PAD_NUMBERS, run.pads)
    && Array.isArray(run.polygons) && run.polygons.length <= MAX_ART_NUMBERS && run.polygons.every((points: unknown) => inGroupsOf(2, points))));
  const face = saved as BoardFace<number[]> | null;
  return !!face && typeof face === 'object' && layer(face.silk) && layer(face.maskOpenings) && layer(face.copper) && layer(face.moreCopper) && Array.isArray(face.holes) && face.holes.length <= MAX_HOLE_NUMBERS && face.holes.length % STROKE_NUMBERS === 0 && face.holes.every(finite)
    && (face.pinOnes === undefined || inGroupsOf(2, face.pinOnes)) && (face.smallParts === undefined || (Array.isArray(face.smallParts) && face.smallParts.length <= MAX_SMALL_PARTS && face.smallParts.every(isSavedSmallPart)))
    && (face.padCornersMm === null || (numbers(face.padCornersMm) && face.padCornersMm.length === padCount));
}

function checkPart(p: Part, i: number, d: Device): void {
  need(p && typeof p.id === 'string' && p.id.length > 0 && p.id.length <= 64 && typeof p.label === 'string', `part ${i + 1} has no id or name`);
  need(['chip', 'regulator', 'battery', 'connector', 'mesh'].includes(p.kind), `part ${p.id} is of an unknown kind`);
  const L = d.board.lengthMm, W = d.board.widthMm;
  need(within(p.wMm, 0.1, L) && within(p.dMm, 0.1, W) && within(p.heightMm, 0, 100), `part ${p.id} has a bad size`);
  // A part may overhang the edge (an edge-mount connector), not float off the board.
  need(within(p.xMm, -p.wMm, L) && within(p.yMm, -p.dMm, W), `part ${p.id} is off the board`);
  need(within(p.watts, 0, 10), `part ${p.id} has a bad watts`);
  need(p.mode === undefined || typeof p.mode === 'string', `part ${p.id} has a bad mode`);
  need(p.underside === undefined || p.underside === true, `part ${p.id} has a bad side`);
  need(p.pkg === undefined || (typeof p.pkg === 'string' && p.pkg.length <= MAX_PACKAGE_NAME), `part ${p.id} has a bad package name`);
  const at = p.importedFootprint;
  need(at === undefined || (!!at && within(at.wMm, 0.1, L) && within(at.dMm, 0.1, W) && within(at.xMm, -at.wMm, L) && within(at.yMm, -at.dMm, W)), `part ${p.id} has a bad place in its board file`);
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
  need(Array.isArray(d.screws) && d.screws.length <= 64 && d.screws.every((x) => finite(x?.xMm) && finite(x?.yMm) && (x.guessed === undefined || x.guessed === true)), 'bad screws');
  need(within(d.caseMarginMm, 0, 50) && within(d.inletMps, 0, 20) && within(d.airC, -40, 85) && (d.sunWm2 === undefined || within(d.sunWm2, 0, 1400)), 'bad case or air settings');
  need(d.surroundings === undefined || d.surroundings === 'open_air' || d.surroundings === 'starter_box' || d.surroundings === 'own_case', 'bad surroundings');
  const shell = d.enclosure;
  need(shell === undefined || shell === null || (typeof shell.label === 'string' && shell.label.length <= 80 && typeof shell.meshId === 'string' && (shell.sample === undefined || shell.sample === true)
    && caseAirRoomMm(d.board, shell.lengthMm, shell.widthMm, shell.heightMm) !== null), 'bad case');
  need(d.surroundings !== 'own_case' || !!shell, 'own case requires an enclosure');
  const vent = (v: Device['inlet']) => v === null || (within(v?.yMm, -50, d.board.widthMm + 50) && within(v?.openMm, 0, d.board.widthMm + 100));
  need(vent(d.inlet) && vent(d.outlet), 'bad vents');
  const fan = d.fan;
  const surr = surroundingsOf(d);
  need(fan === undefined || fan === null || (['inlet', 'outlet'].includes(fan.onVent) && ['in', 'out'].includes(fan.blows) && (FAN_SIZES_MM as readonly number[]).includes(fan.sizeMm)
    && typeof fan.directionKnown === 'boolean'
    && (fan.onOpening === undefined || (Number.isInteger(fan.onOpening) && fan.onOpening >= 0))
    && (fan.fromSide === undefined || ['xMin', 'xMax', 'yMin', 'yMax'].includes(fan.fromSide))
    && (surr !== 'starter_box' || (d.inlet !== null && d.outlet !== null))
    && (surr !== 'open_air' || fan.fromSide !== undefined)
    && (surr !== 'own_case' || fan.onOpening !== undefined)), 'bad fan');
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
  const padOk = (q: OwnAntenna['pads'][number]) => typeof q?.name === 'string' && q.name.length <= MAX_PART_REF && typeof q.net === 'string' && q.net.length <= MAX_NET_NAME
    && [q.xMm, q.yMm, q.wMm, q.hMm, q.angleRad].every(finite) && typeof q.round === 'boolean' && PAD_SIDE_NAME.includes(q.side);
  need(own?.feedParts === undefined || (Array.isArray(own.feedParts) && own.feedParts.length <= MAX_FEED_PARTS && own.feedParts.every((f) => typeof f?.ref === 'string' && f.ref.length <= MAX_PART_REF
    && typeof f.value === 'string' && f.value.length <= MAX_PACKAGE_NAME && typeof f.footprint === 'string' && f.footprint.length <= MAX_PACKAGE_NAME && typeof f.dnp === 'boolean'
    && Number.isInteger(f.padCount) && f.padCount >= 0 && Array.isArray(f.pads) && f.pads.length <= Math.min(f.padCount, MAX_ANTENNA_PADS) && f.pads.every(padOk))), 'bad antenna feed parts');
  // Only unreleased 0.3.1 builds wrote an antenna marked by hand inside a module; read as a footprint it would be empty.
  if (own && 'marked' in own) throw new Error('This scene marks an antenna by hand inside a radio module, which this NobuRF Live does not read');
}

/**
 * A board saved before the import marked the screws it guessed has none marked, so its corner screws would be drawn
 * through the board. The guess is read back from the file: a board read from a board file (it has copper) whose screws
 * are just the import's four, 3 mm in from its corners, with no plated hole a screw could pass at any of them. Any other
 * set of screws is kept as real.
 */
function withGuessedScrewsMarked(d: Device, art: BoardArt | undefined): Device {
  // A scene with a face was saved by a version that marks them itself.
  if (!art || art.face || d.screws.some((sc) => sc.guessed)) return d;
  const corners = guessedCornerScrews(d.board.lengthMm, d.board.widthMm);
  if (d.screws.length !== corners.length || d.screws.some((sc, i) => Math.hypot(sc.xMm - corners[i].xMm, sc.yMm - corners[i].yMm) > 1e-6)) return d;
  // A plated hole a screw could pass: a round pad or a via drilled at least a screw hole wide, centered at the screw.
  const near = (list: Float32Array, i: number, c: { xMm: number; yMm: number }) => Math.hypot(list[i] - c.xMm, list[i + 1] - c.yMm) < SCREW_HOLE_MIN_MM / 2;
  const holeAt = (c: { xMm: number; yMm: number }) => {
    for (let i = 0; i < art.pads.length; i += 6) if (art.pads[i + 5] === 1 && Math.min(art.pads[i + 2], art.pads[i + 3]) >= SCREW_HOLE_MIN_MM && near(art.pads, i, c)) return true;
    for (let i = 0; i < art.vias.length; i += 4) if (art.vias[i + 3] >= SCREW_HOLE_MIN_MM && near(art.vias, i, c)) return true;
    return false;
  };
  if (corners.some(holeAt)) return d;
  return { ...d, screws: corners };
}

/** Read a scene file back into a Device; notes say what could not come back. Throws on a file that is not a scene or is damaged. */
/**
 * caseReadings: what was read from the scene's case before (caseReadingsOf), for a scene of this repo's own (the demo's
 * sample case), so its case isn't read again; never taken from a file someone brings.
 */
export function sceneFromJson(text: string, caseReadings?: SavedCaseReadings): { device: Device; notes: string[] } {
  let file: SceneFile;
  try { file = JSON.parse(text) as SceneFile; } catch { throw new Error('This is not a NobuRF Live scene (not JSON)'); }
  if (file?.format !== SCENE_FORMAT) throw new Error('This is not a NobuRF Live scene file');
  if (!(file.version <= SCENE_VERSION)) throw new Error(`This scene was saved by a newer NobuRF Live (version ${file.version})`);
  const d = file.device;
  checkDevice(d);
  need(file.art === undefined || (file.art && numbers(file.art.traces) && numbers(file.art.vias) && numbers(file.art.pads) && Array.isArray(file.art.pours)
    && file.art.pours.length <= 10_000 && file.art.pours.every((p) => numbers(p?.pts) && typeof p.back === 'boolean')
    && (file.art.padSides === undefined || (numbers(file.art.padSides) && file.art.padSides.length === file.art.pads.length / 6 && file.art.padSides.every((v) => PAD_SIDE_NAME[v] !== undefined)))
    && (file.art.innerPours === undefined || (Array.isArray(file.art.innerPours) && file.art.innerPours.length <= 10_000 && file.art.innerPours.every((p) => numbers(p?.pts)
      && typeof p.layer === 'string' && /^In\d{1,2}\.Cu$/.test(p.layer) && typeof p.net === 'string' && p.net.length <= 100
      && within(p.depthMm, 0, d.board.thicknessMm) && typeof p.depthGuessed === 'boolean')))), 'bad board copper');
  need(file.art?.face === undefined || isSavedFace(file.art.face, file.art.pads.length / 6), 'bad board face');
  // A shape that can't be read is taken as one the file doesn't have, as for a shape left out: its part shows as a box,
  // and a case opens in open air, each with a note, so one bad shape doesn't keep the rest of the scene from opening.
  need(file.meshes === undefined || (!!file.meshes && typeof file.meshes === 'object'), 'bad solids');
  const solidCorners = new Map<string, Float32Array | null>(Object.entries(file.meshes ?? {}).map(([id, saved]) => [id, cornersOfSaved(saved)]));
  const caseCorners = file.enclosureMesh === undefined ? undefined : cornersOfSaved(file.enclosureMesh);
  const notes: string[] = [];
  const unknown = d.parts.filter((p) => p.catalogId && !catalogPart(p.catalogId));
  if (unknown.length) notes.push(`${unknown.map((p) => p.label).join(', ')}: not in this version's library, so kept at the power saved with it.`);
  let device: Device = { ...d, parts: d.parts.map((p) => (p.catalogId && !catalogPart(p.catalogId) ? { ...p, catalogId: undefined, mode: undefined } : p)) };
  // A scene file may come from someone else, so its words for why the antenna can't be solved are not shown as NobuRF's.
  if (device.ownAntenna?.unsolvableBecause) device = { ...device, ownAntenna: { ...device.ownAntenna, unsolvableBecause: 'When this scene was saved, its antenna could not be solved from the board file it came from. Drop that board file to see why.' } };

  if (file.art) {
    const art: BoardArt = { traces: new Float32Array(file.art.traces), vias: new Float32Array(file.art.vias), pads: new Float32Array(file.art.pads), pours: file.art.pours.map((p) => ({ pts: new Float32Array(p.pts), back: p.back })), ...(file.art.padSides ? { padSides: new Uint8Array(file.art.padSides) } : {}), ...(file.art.innerPours ? { innerPours: file.art.innerPours.map((p) => ({ pts: new Float32Array(p.pts), layer: p.layer, depthMm: p.depthMm, net: p.net, depthGuessed: p.depthGuessed })) } : {}), ...(file.art.face ? { face: mapFace(file.art.face, (numbers) => new Float32Array(numbers)) } : {}) };
    const id = `scene-${Math.random().toString(36).slice(2, 8)}`;
    registerBoardArt(id, art);
    device = { ...device, art: id };
  } else if (device.art) device = { ...device, art: undefined };
  device = withGuessedScrewsMarked(device, boardArt(device.art));

  // Shapes go into meshRegistry only once the whole file has passed, so a damaged file leaves the bench's shapes as they were.
  const shapes = new Map<string, THREE.BufferGeometry | null>();
  const shapeOf = (pts: Float32Array | null | undefined, saved: SavedShape | number[] | undefined) => {
    if (!pts?.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    g.computeVertexNormals();
    // Its next save writes what was read, rather than welding a big shape's corners again.
    if (saved && !Array.isArray(saved)) savedShapes.set(g, saved);
    return g;
  };
  if (device.enclosure) {
    const shell = shapeOf(caseCorners, file.enclosureMesh);
    if (shell && caseReadings) seedCaseReadings(shell, caseReadings);
    if (shell) {
      // A fresh id, so a case already on the bench (and its undo history) keeps its own shape.
      const meshId = newCaseMeshId();
      shapes.set(meshId, shell);
      device = { ...device, enclosure: { ...device.enclosure, meshId } };
    } else {
      const bare = withoutCase(device, `${device.enclosure.label}: the case's shape ${caseCorners === null ? 'in the file could not be read' : 'was not in the file'}`);
      notes.push(...bare.notes);
      device = bare.device;
    }
  }
  // A part's shape goes into meshRegistry under the part's id, so a part whose id a shape already on the bench (or in its
  // undo history) holds is given a free id, as an import names a second part of the same name, and the traces that end
  // at it follow it. Saved under its own name otherwise, a part keeps its id from file to file.
  const renamed = new Map<string, string>();
  const takenIds = new Set(device.parts.map((p) => p.id));
  for (const p of device.parts) {
    if (p.kind !== 'mesh') continue;
    let id = p.id;
    for (let n = 2; meshRegistry.has(id) || (id !== p.id && takenIds.has(id)); n++) id = `${p.id.slice(0, 60)}${n}`;
    takenIds.add(id);
    if (id !== p.id) renamed.set(p.id, id);
    const corners = solidCorners.get(p.id);
    const shape = shapeOf(corners, file.meshes?.[p.id]);
    shapes.set(id, shape);
    if (!shape) notes.push(`${p.label}: its shape ${corners === null ? 'in the file could not be read' : 'was not in the file'}, so it shows as a box.`);
  }
  if (renamed.size) {
    const idOf = (id: string) => renamed.get(id) ?? id;
    device = { ...device, parts: device.parts.map((p) => ({ ...p, id: idOf(p.id) })), traces: device.traces?.map((t) => ({ ...t, from: idOf(t.from), to: idOf(t.to) })) };
  }
  // Library parts take their power from the datasheets in this version, so a saved file never carries stale heat.
  device = powerParts(device);
  // Put shapes into meshRegistry briefly so DeviceSim can slice an own_case mesh; restore them if construction fails.
  const prior = new Map<string, THREE.BufferGeometry | undefined>();
  for (const [id, shape] of shapes) {
    prior.set(id, meshRegistry.get(id));
    if (shape) meshRegistry.set(id, shape); else meshRegistry.delete(id);
  }
  try {
    // A case the file saved as holding the board may not hold it as this version reads it: the board then opens where
    // ownCaseRefusal sends it, and the notes say why, rather than the whole scene failing to open.
    const rechecked = ownCaseRechecked(device);
    notes.push(...rechecked.notes);
    device = rechecked.device;
    new DeviceSim(device).tick(1, 1, 5);
  } catch (e) {
    for (const [id, old] of prior) {
      if (old !== undefined) meshRegistry.set(id, old); else meshRegistry.delete(id);
    }
    throw new Error(`This scene file is damaged: ${(e as Error).message}`);
  }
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
  rows.push({ what: 'air speed peak', name: `${airSpeedInMps(d)} m/s in`, value: r.airPeakMps, unit: 'm/s' });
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
