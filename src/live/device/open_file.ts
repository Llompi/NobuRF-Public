/**
 * Everything a person can drop on the bench or pick with its button, and
 * where each goes. A board file replaces the board: KiCad, Eagle, IPC-2581,
 * ODB++ (zip or tgz), or a fab package (Gerbers, drill and position files,
 * zipped or dropped together). A solid joins it as a part, or as its case when it reaches round the board. A saved scene
 * reopens. A file the bench can't read in the tab (Altium, Allegro and
 * EasyEDA project files are closed binaries) gets an answer naming what to
 * export instead. Each board import says what it read, what it guessed and
 * what it left out.
 */
import { textOf, unpack, type Files } from './formats/archive';
import { buildDevice, type BoardDesign, type ImportReport } from './formats/board_design';
import { eagleDesign, looksLikeEagle } from './formats/eagle';
import { gerberSetDesign, isGerberSet, roleFromName } from './formats/gerber_set';
import { looksLikeGerber } from './formats/gerber_lite';
import { looksLikeDrill } from './formats/excellon_lite';
import { ipc2581Design, looksLikeIpc2581 } from './formats/ipc2581';
import { odbDesign, odbRoot } from './formats/odb';
import { looksLikePositions } from './formats/position_file';
import { kicadDesign } from './kicad';
import { importMesh, MESH_EXTENSIONS, unitWords, type PickableUnit, type UnitReading } from './meshes';
import { SCENE_EXTENSION, sceneFromJson } from './scene_file';
import type { Device } from './device';
import { deviceStore } from './state';
import { benchForNewBoard, withUpFrontMarks } from './demo_board';

/** Board files by extension; fab-package members (Gerber layers, drills, position lists) are any extension, sniffed. */
const BOARD_EXTENSIONS = ['kicad_pcb', 'brd', 'xml', 'cvg', 'zip', 'tgz', 'gz', 'tar'];
const FAB_EXTENSIONS = ['gbr', 'ger', 'pho', 'art', 'gtl', 'gbl', 'gto', 'gbo', 'gts', 'gbs', 'gtp', 'gbp', 'gko', 'gm1', 'gml', 'g1', 'g2', 'g3', 'g4', 'cmp', 'sol', 'drl', 'drd', 'xln', 'exc', 'txt', 'pos', 'csv', 'mnt', 'mnb', 'gbrjob'];
export const ACCEPT = [...BOARD_EXTENSIONS, ...FAB_EXTENSIONS, 'json', ...MESH_EXTENSIONS].map((e) => `.${e}`).join(',');

/** One line for the drop veil and the error on an unknown file. */
export const OPENS = 'KiCad, Eagle, IPC-2581 or ODB++ boards, Gerber sets (zip, or the files together), saved scenes, and solids (STL, OBJ, glTF, 3MF, PLY)';

/** Closed formats: what the person can export from that tool instead. */
const CLOSED: Array<[RegExp, string]> = [
  [/\.(pcbdoc|pcblib|schdoc|prjpcb)$/i, 'Altium files are a closed binary format. In Altium, use File > Fabrication Outputs > IPC-2581 (or ODB++, or Gerber X2 with a pick-and-place file) and drop that here.'],
  [/\.(epro|eprj)$/i, 'EasyEDA Pro projects are closed. In EasyEDA, use Export > Gerber with a Pick and Place file (or Export > PCB > IPC-2581) and drop the zip here.'],
  [/\.(dsn|ses)$/i, 'Specctra files are routing data without the board\'s parts. Drop the board itself, its Gerber set, or an IPC-2581 export.'],
  [/\.pcb$/i, 'This board format is a closed binary. Export IPC-2581, ODB++, or Gerbers with a pick-and-place file from the tool that made it.'],
  [/\.(sch|kicad_sch|schdoc)$/i, 'This is a schematic, which has no board shape or placement. Drop the board file (.kicad_pcb, .brd) or its fab outputs.'],
  [/\.(step|stp|iges|igs)$/i, 'STEP models open as solids once saved as STL, glTF or 3MF (Fusion, FreeCAD and KiCad\'s 3D viewer all export those). For a whole board, drop the board file or its fab outputs.'],
];

export interface Opened {
  title: string;
  /** What the file gave: read, guessed, left out. A solid or a scene has only read lines. */
  report: ImportReport;
  /** True when the board was replaced (the screen and the talk start afresh). */
  replacesBoard: boolean;
  /** True when a board file was read (its parts' powers are guesses to check), false for a saved scene or a solid. */
  fromBoardFile: boolean;
  /**
   * A solid whose file names no unit, read in a unit guessed or picked: that unit, the others it can be read in again,
   * and the device the reading made, which those readings replace while it is still on the bench.
   */
  solidUnit?: { reading: UnitReading; device: Device };
}

const extOf = (name: string) => name.split('.').pop()!.toLowerCase();
const bytesOf = async (f: File) => new Uint8Array(await f.arrayBuffer());

/** Put a board design on the bench under a name. */
function loadBoard(design: BoardDesign, fallbackName: string): ImportReport {
  const { device, report } = buildDevice(design, benchForNewBoard(deviceStore.get().device));
  device.name ??= fallbackName;
  deviceStore.load(device, `Loaded ${fallbackName}`, true);
  return report;
}

const stem = (name: string) => name.replace(/\.(kicad_pcb|brd|xml|cvg|zip|tgz|tar\.gz|tar|gz)$/i, '');

/** A board design from an archive's files: ODB++, a Gerber set, or a single board file inside. */
function designFromArchive(files: Files, name: string): BoardDesign {
  if (odbRoot(files) !== null) return odbDesign(files, name);
  if (isGerberSet(files)) return gerberSetDesign(files, name);
  for (const [path, bytes] of files) {
    const e = extOf(path);
    if (e === 'kicad_pcb') return kicadDesign(textOf(bytes));
    if (e === 'brd' || e === 'xml' || e === 'cvg') { const d = designFromText(textOf(bytes), path); if (d) return d; }
  }
  const list = [...files.keys()].slice(0, 5).map((p) => p.split('/').pop()).join(', ');
  throw new Error(`${name} holds no board the bench knows (${list}${files.size > 5 ? ', …' : ''}). It reads ${OPENS}.`);
}

/** A board design from one text file by its content, or null when it is none of the text board formats. */
function designFromText(text: string, name: string): BoardDesign | null {
  if (/^\s*\(kicad_pcb\b/.test(text)) return kicadDesign(text);
  if (looksLikeEagle(text)) return eagleDesign(text);
  if (looksLikeIpc2581(text)) return ipc2581Design(text);
  if (/^PCBNEW-BOARD/.test(text)) throw new Error('This is a KiCad 4 (legacy) board. Open it in KiCad 6 or later, save it as .kicad_pcb, and drop that here.');
  if (/\.brd$/i.test(name)) throw new Error(/^\s*<\?xml|<eagle/.test(text.slice(0, 200))
    ? 'This .brd is an Eagle schematic or library, not a board.'
    : 'This .brd is a binary board: an Allegro/OrCAD board or an Eagle file older than version 6. From Allegro or OrCAD export IPC-2581 or ODB++; open an old Eagle file in Eagle 6 or later and save it, then drop it here.');
  return null;
}

/** Fab-package members are loose files a person drops together (Gerbers, drills, a position list, a job file). */
function isFabMember(name: string, head: string): boolean {
  if (FAB_EXTENSIONS.includes(extOf(name)) && extOf(name) !== 'csv' && extOf(name) !== 'txt') return true;
  if (roleFromName(name) !== null) return true;
  return looksLikeGerber(head) || looksLikeDrill(head);
}

/**
 * Open the dropped or picked files. Loose fab files dropped together become one board; every other file opens on
 * its own, in order. Errors come back per file, not thrown, so one bad file doesn't stop the rest.
 */
export async function openFiles(list: File[]): Promise<Array<{ title: string; opened?: Opened; error?: string }>> {
  const out: Array<{ title: string; opened?: Opened; error?: string }> = [];
  const fab: File[] = [];
  const singles: File[] = [];
  for (const f of list) {
    const e = extOf(f.name);
    if (MESH_EXTENSIONS.includes(e) || e === 'json' || BOARD_EXTENSIONS.includes(e) || CLOSED.some(([re]) => re.test(f.name))) singles.push(f);
    else if (isFabMember(f.name, await f.slice(0, 20000).text())) fab.push(f);
    else singles.push(f);
  }
  // A position list (.csv, .txt) joins the fab files dropped with it; alone, it opens by itself and says what it needs.
  if (fab.every((f) => roleFromName(f.name) === 'positions')) { singles.push(...fab); fab.length = 0; }
  if (fab.length) for (const f of [...singles]) if (/\.(csv|txt)$/i.test(f.name)) { fab.push(f); singles.splice(singles.indexOf(f), 1); }
  // A zipped Gerber set dropped with its position list (kept apart, as fabs ask for): the list goes into the zip.
  const archives = singles.filter((f) => /\.(zip|tgz|tar|gz)$/i.test(f.name));
  const lists: File[] = [];
  if (archives.length === 1) for (const f of [...singles]) if (/\.(csv|txt|pos)$/i.test(f.name) && looksLikePositions(await f.slice(0, 20000).text())) { lists.push(f); singles.splice(singles.indexOf(f), 1); }
  const extra: Files = new Map(await Promise.all(lists.map(async (f) => [f.name, await bytesOf(f)] as [string, Uint8Array])));
  if (fab.length) {
    const title = fab.length === 1 ? fab[0].name : `${fab.length} fab files`;
    try {
      const files: Files = new Map(await Promise.all(fab.map(async (f) => [f.name, await bytesOf(f)] as [string, Uint8Array])));
      const design = gerberSetDesign(files, title);
      const report = loadBoard(design, design.title ?? stem(fab[0].name));
      out.push({ title, opened: { title, report, replacesBoard: true, fromBoardFile: true } });
    } catch (e) { out.push({ title, error: (e as Error).message }); }
  }
  // Solids last, so a case dropped with its board is fitted round that board, not the one it replaces.
  const solidsLast = [...singles.filter((f) => !MESH_EXTENSIONS.includes(extOf(f.name))), ...singles.filter((f) => MESH_EXTENSIONS.includes(extOf(f.name)))];
  for (const f of solidsLast) {
    try { out.push({ title: f.name, opened: await openOne(f, archives.includes(f) ? extra : undefined) }); }
    catch (e) { out.push({ title: f.name, error: (e as Error).message }); }
  }
  return out;
}

/**
 * Each device made by reading a solid whose file names no unit, with the file, the device it was read onto and its note,
 * so that while that reading is on the bench (and after an undo back to it) the file can be read again in another unit
 * and its note shown again.
 */
const solidReadings = new WeakMap<Device, { file: File; readOnto: Device; opened: Opened & { solidUnit: NonNullable<Opened['solidUnit']> } }>();

/** Puts a solid on the bench read onto that device, in the unit picked or (with none) as its file and shape say. */
async function readSolid(file: File, readOnto: Device, picked: PickableUnit | null): Promise<Opened> {
  const { device, partId, notes, unitReading } = await importMesh(file, readOnto, picked);
  const label = picked ? `Read ${file.name} in ${unitWords(picked)}` : partId ? `Added ${file.name}` : `Added ${file.name} as the case`;
  const fitNotes = deviceStore.load(device, label, false, readOnto);
  if (partId) deviceStore.select(partId);
  const onBench = deviceStore.get().device;
  const opened: Opened = { title: file.name, report: { read: [], guessed: [...notes, ...fitNotes], skipped: [] }, replacesBoard: false, fromBoardFile: false };
  if (!unitReading) return opened;
  const withUnit = { ...opened, solidUnit: { reading: unitReading, device: onBench } };
  solidReadings.set(onBench, { file, readOnto, opened: withUnit });
  return withUnit;
}

/** The unit the solid on the bench was read in and the others it can be read in, when its file names none. */
export const solidUnitOnBench = (): UnitReading | null => solidReadings.get(deviceStore.get().device)?.opened.solidUnit.reading ?? null;

/** The note of the solid reading on the bench, with its unit buttons, when its file names no unit. */
export const solidNoteOnBench = (): Opened | null => solidReadings.get(deviceStore.get().device)?.opened ?? null;

/**
 * Reads the solid on the bench again in another unit (or in the unit guessed, where the guess chose how it stands), as a
 * case or a part by the rules a file naming that unit gets.
 * The new reading replaces the earlier one, as one step Z takes back. Throws when the bench shows no solid read in a
 * unit its file doesn't name (the board changed since, or none was dropped), or the unit is not one it can be read in.
 */
export async function readSolidAgainIn(unit: PickableUnit): Promise<Opened> {
  const shown = solidReadings.get(deviceStore.get().device);
  if (!shown) throw new Error('The bench shows no solid read in a unit its file doesn\'t name (or the board changed since it was read), so there is nothing to read again. Drop the file again to read it afresh.');
  const { reading } = shown.opened.solidUnit;
  if (!reading.canReadIn.includes(unit)) throw new Error(`${shown.file.name} is read in ${unitWords(reading.readIn)} now; it can be read in ${reading.canReadIn.map(unitWords).join(', ')}.`);
  return readSolid(shown.file, shown.readOnto, unit);
}

async function openOne(file: File, extra?: Files): Promise<Opened> {
  const name = file.name, e = extOf(name);
  for (const [re, why] of CLOSED) if (re.test(name)) throw new Error(why);
  if (name.toLowerCase().endsWith(SCENE_EXTENSION) || e === 'json') {
    const text = await file.text();
    if (/"docType"\s*:|"editorVersion"\s*:/.test(text.slice(0, 2000))) throw new Error('This is an EasyEDA file, which keeps its board in its own format. In EasyEDA, use Export > Gerber with a Pick and Place file (or Export > PCB > IPC-2581) and drop that here.');
    const { device, notes } = sceneFromJson(text);
    deviceStore.load({ ...withUpFrontMarks(device), name: device.name ?? name.replace(/(\.noburf-live)?\.json$/i, '') }, `Opened ${name}`, true);
    return { title: name, report: { read: notes.length ? notes : ['Board, parts, traces and press as saved.'], guessed: [], skipped: [] }, replacesBoard: true, fromBoardFile: false };
  }
  if (MESH_EXTENSIONS.includes(e)) return readSolid(file, deviceStore.get().device, null);
  const bytes = await bytesOf(file);
  const files = unpack(bytes, name);
  if (files) {
    // A position list dropped beside the zip joins it only when the zip is a Gerber set without one of its own.
    let unused: string | null = null;
    if (extra?.size) {
      const ownList = [...files].some(([n, b]) => roleFromName(n) === 'positions' || looksLikePositions(textOf(b.subarray(0, 20000))));
      if (isGerberSet(files) && !ownList) for (const [n, b] of extra) files.set(n, b);
      else unused = `${[...extra.keys()].join(', ')}: not used, since ${name} ${ownList ? 'has its own position list' : 'is not a Gerber set'}.`;
    }
    const report = loadBoard(designFromArchive(files, name), stem(name));
    if (unused) report.skipped.push(unused);
    return { title: name, report, replacesBoard: true, fromBoardFile: true };
  }
  const design = designFromText(textOf(bytes), name);
  if (design) return { title: name, report: loadBoard(design, stem(name)), replacesBoard: true, fromBoardFile: true };
  if (looksLikePositions(textOf(bytes.subarray(0, 20000)))) throw new Error(`${name} is a pick-and-place list. Drop it together with the board's Gerbers and drill files (or zip them) so its parts have a board to sit on.`);
  throw new Error(`The bench can't read ${name}. It reads ${OPENS}.`);
}
