/**
 * One board, whatever file it came from. Each reader (KiCad, Gerber set,
 * IPC-2581, ODB++, Eagle) fills a BoardDesign in millimeters with y up, in the
 * file's own origin, and says what it read, what it had to guess and what it
 * left out. buildDevice turns that into the bench's Device: it moves the
 * board to the bench origin, sorts the footprints into the parts the physics
 * cares about, finds the screws and the antenna, and adds its own guesses to
 * the report. Nothing a reader did not find in the file is passed off as read.
 */
import type { Device, Part, PartKind } from '../device';
import { poursAroundPatch } from '../pour_import';

/**
 * A board's copper as drawn, in bench mm (y up): kept out of the Device, which is cloned and compared often, and
 * looked up by the id in device.art.
 *  traces: x0 y0 x1 y1 widthMm back(0|1) per track; vias: x y diameterMm drillMm; pads: x y wMm hMm angleRad round(0|1);
 *  pours: filled copper outlines as flat x y lists, with back(0|1).
 */
export interface BoardArt { traces: Float32Array; vias: Float32Array; pads: Float32Array; pours: Array<{ pts: Float32Array; back: boolean }> }
const ARTS = new Map<string, BoardArt>();
export const boardArt = (id: string | undefined): BoardArt | undefined => (id ? ARTS.get(id) : undefined);
/** Keep a board's copper under an id (a scene file brings it back); the oldest is dropped past four boards. */
export function registerBoardArt(id: string, art: BoardArt): void {
  ARTS.set(id, art);
  if (ARTS.size > 4) ARTS.delete(ARTS.keys().next().value as string);
}

/** Largest board the bench takes: a side in mm, and the area in mm² (the cost of a live solve goes with the area). */
export const MAX_BOARD_MM = 320;
export const MAX_BOARD_AREA_MM2 = 40_000;

/** What a footprint is, its height and a power guess, from its reference, value and library or package name. */
export function classify(ref: string, value: string, lib: string): { kind: PartKind | 'hole' | 'antenna' | 'skip'; heightMm: number; watts: number } {
  const all = `${ref} ${value} ${lib}`;
  if (/^(AE|ANT)\d/i.test(ref) || /RF_Antenna|Antenna/i.test(lib)) return { kind: 'antenna', heightMm: 0, watts: 0 };
  // KiCad's MountingHole library and H refs; Allegro/OrCAD boards use MTG or MH refs and MTGH packages.
  if (/Mounting_?Hole|^MTGH?\d/i.test(lib) || /^(H|MH|MTG)\d/.test(ref)) return { kind: 'hole', heightMm: 0, watts: 0 };
  if (/^BT\d|battery|CR20|CR16|18650/i.test(all)) return { kind: 'battery', heightMm: 5, watts: 0 };
  if (/^(J|P|CN|USB)\d/i.test(ref) || /USB|Connector|Header|Jack/i.test(lib)) return { kind: 'connector', heightMm: 3.2, watts: 0 };
  if (/LDO|regulat|AMS1117|LM1117|TPS[0-9]|AP2112|MCP1700|LM78|buck|boost/i.test(all)) return { kind: 'regulator', heightMm: 1.6, watts: 0.4 };
  if (/^(U|IC)\d/i.test(ref)) return { kind: 'chip', heightMm: 1.2, watts: /ESP32|nRF|STM32|RP2040|CC2[56]/i.test(all) ? 0.35 : 0.1 };
  if (/^(Q|D|L)\d/i.test(ref)) return { kind: 'chip', heightMm: 1, watts: 0.05 };
  return { kind: 'skip', heightMm: 0, watts: 0 };
}

export interface Box { x0: number; y0: number; x1: number; y1: number }
export const emptyBox = (): Box => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
export const growBox = (b: Box, x: number, y: number) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y);
};
export const okBox = (b: Box) => Number.isFinite(b.x0) && b.x1 > b.x0 && b.y1 > b.y0;

/**
 * A footprint's box in its own frame (mm, y up), placed at (x, y), turned rotDeg counterclockwise, mirrored across
 * its own y axis first when it sits on the back: the bounds of the four turned corners, in board mm.
 */
export function placeBox(local: Box, x: number, y: number, rotDeg: number, mirror = false): Box {
  const r = (rotDeg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const out = emptyBox();
  for (const [lx0, ly] of [[local.x0, local.y0], [local.x1, local.y0], [local.x0, local.y1], [local.x1, local.y1]]) {
    const lx = mirror ? -lx0 : lx0;
    growBox(out, x + lx * c - ly * s, y + lx * s + ly * c);
  }
  return out;
}

/** Where a part's size came from, said on the report: read from the file, or guessed. */
export type SizeFrom = 'courtyard' | 'package outline' | 'pads' | 'package name' | 'default';
export const SIZE_READ: ReadonlySet<SizeFrom> = new Set(['courtyard', 'package outline', 'pads']);

export interface DesignPart {
  /** Reference designator (U3), value (ESP32-C3) and package or library name, as the file gives them. */
  ref: string;
  value: string;
  pkg: string;
  /** Placed bounds on the board, mm, y up. */
  box: Box;
  sizeFrom: SizeFrom;
  bottom: boolean;
}

export interface DesignHole { x: number; y: number; dMm: number; plated: boolean }

/** Mutable copper lists in the file's frame (y up, mm), laid out as BoardArt (kicad.ts) lays them out. */
export class ArtBuilder {
  traces: number[] = [];
  vias: number[] = [];
  pads: number[] = [];
  pours: Array<{ pts: number[]; back: boolean }> = [];
  trace(x0: number, y0: number, x1: number, y1: number, w: number, back: boolean) {
    if ([x0, y0, x1, y1, w].every(Number.isFinite)) this.traces.push(x0, y0, x1, y1, w, back ? 1 : 0);
  }
  via(x: number, y: number, dia: number, drill: number) {
    if ([x, y, dia, drill].every(Number.isFinite)) this.vias.push(x, y, dia, drill);
  }
  /** angle counterclockwise, radians; round for circles and ovals. */
  pad(x: number, y: number, w: number, h: number, angle: number, round: boolean) {
    if ([x, y, w, h, angle].every(Number.isFinite)) this.pads.push(x, y, w, h, angle, round ? 1 : 0);
  }
  pour(pts: number[], back: boolean) {
    if (pts.length >= 6 && pts.every(Number.isFinite)) this.pours.push({ pts, back });
  }
  get empty() { return !this.traces.length && !this.vias.length && !this.pads.length && !this.pours.length; }
}

export interface BoardDesign {
  /** What the file was, in a person's words: "KiCad board", "Gerber set", "IPC-2581". */
  format: string;
  title?: string;
  /** The board's bounds from its outline, or null when the file has none (the board is then drawn around the parts). */
  outline: Box | null;
  thicknessMm: number | null;
  copperLayers: number | null;
  parts: DesignPart[];
  /** Mounting holes the reader is sure of (a mounting-hole footprint); screws otherwise come from holes. */
  mounts: Array<{ x: number; y: number }>;
  /** Antenna footprints' centers. */
  antennas: Array<{ x: number; y: number }>;
  holes: DesignHole[];
  art: ArtBuilder;
  /** What the reader took from the file, what it guessed, and what it saw but left out. */
  read: string[];
  guessed: string[];
  skipped: string[];
}

export function emptyDesign(format: string): BoardDesign {
  return { format, outline: null, thicknessMm: null, copperLayers: null, parts: [], mounts: [], antennas: [], holes: [], art: new ArtBuilder(), read: [], guessed: [], skipped: [] };
}

/** What a reader got from a file, grouped the way the import card shows it. */
export interface ImportReport { read: string[]; guessed: string[]; skipped: string[] }

/** Holes this size or larger, not plated and not in a part, are taken as screw holes (M2 clearance is 2.2 mm). */
export const SCREW_HOLE_MIN_MM = 2.2;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The bench's Device from a design, built on `base` (whose patch antenna, vents, case and air are kept), and the full
 * report: the reader's lines plus what this step read and guessed.
 */
export function buildDevice(design: BoardDesign, base: Device): { device: Device; report: ImportReport } {
  const read = [...design.read], guessed = [...design.guessed], skipped = [...design.skipped];
  let edge = design.outline;
  if (!edge || !okBox(edge)) {
    const around = emptyBox();
    for (const p of design.parts) { growBox(around, p.box.x0, p.box.y0); growBox(around, p.box.x1, p.box.y1); }
    const art = design.art;
    for (let i = 0; i < art.traces.length; i += 6) { growBox(around, art.traces[i], art.traces[i + 1]); growBox(around, art.traces[i + 2], art.traces[i + 3]); }
    for (let i = 0; i < art.pads.length; i += 6) growBox(around, art.pads[i], art.pads[i + 1]);
    if (!okBox(around)) throw new Error(`This ${design.format} has no board outline and nothing on it to draw one around`);
    edge = { x0: around.x0 - 5, y0: around.y0 - 5, x1: around.x1 + 5, y1: around.y1 + 5 };
    guessed.push('Board outline: none in the file, so the board was drawn 5 mm around the copper and parts.');
  }
  const L = edge.x1 - edge.x0, W = edge.y1 - edge.y0;
  // The bench grids the board at 1 mm and solves it live; past this size the tab would stall.
  if (L > MAX_BOARD_MM || W > MAX_BOARD_MM || L * W > MAX_BOARD_AREA_MM2) throw new Error(`This board is ${L.toFixed(0)} × ${W.toFixed(0)} mm; the bench takes boards up to ${MAX_BOARD_MM} mm on a side and ${MAX_BOARD_AREA_MM2 / 100} cm² in all`);
  const ox = edge.x0, oy = edge.y0;
  const onBoard = (x: number, y: number) => x >= 0 && y >= 0 && x <= L && y <= W;

  const thickness = design.thicknessMm ?? 1.6;
  if (design.thicknessMm === null) guessed.push('Board thickness: the file does not say, so 1.6 mm.');
  const copper = design.copperLayers ?? 2;
  if (design.copperLayers === null) guessed.push('Copper layers: the file does not say, so 2.');

  // Parts the physics sees: chips, regulators, batteries, connectors. Passives are counted, not placed.
  const parts: Part[] = [];
  const ids = new Set<string>();
  let passives = 0, sizeGuessed = 0;
  const screws: Device['screws'] = [];
  for (const m of design.mounts) { const p = { xMm: m.x - ox, yMm: m.y - oy }; if (onBoard(p.xMm, p.yMm)) screws.push(p); }
  for (const dp of design.parts) {
    const c = classify(dp.ref, dp.value, dp.pkg);
    if (c.kind === 'hole') { const x = (dp.box.x0 + dp.box.x1) / 2 - ox, y = (dp.box.y0 + dp.box.y1) / 2 - oy; if (onBoard(x, y)) screws.push({ xMm: x, yMm: y }); continue; }
    if (c.kind === 'antenna') { design.antennas.push({ x: (dp.box.x0 + dp.box.x1) / 2, y: (dp.box.y0 + dp.box.y1) / 2 }); continue; }
    if (c.kind === 'skip') { passives++; continue; }
    if (!SIZE_READ.has(dp.sizeFrom)) sizeGuessed++;
    let id = (dp.ref || `${c.kind}${parts.length + 1}`).replace(/[^A-Za-z0-9_]/g, '');
    while (ids.has(id)) id += '_';
    ids.add(id);
    parts.push({
      id, kind: c.kind, label: dp.value ? `${dp.ref} ${dp.value}` : dp.ref,
      xMm: dp.box.x0 - ox, yMm: dp.box.y0 - oy, wMm: Math.max(1, dp.box.x1 - dp.box.x0), dMm: Math.max(1, dp.box.y1 - dp.box.y0),
      heightMm: c.heightMm, watts: c.watts,
    });
  }
  if (design.parts.length) {
    read.push(`Parts: ${plural(design.parts.length, 'footprint')} with references and places; ${plural(parts.length, 'is', 'are')} drawn (chips, regulators, batteries, connectors)${passives ? `, ${passives} small passives and unknowns are left off since they neither heat nor block the air at this scale` : ''}.`);
    if (sizeGuessed) guessed.push(`Part sizes: ${plural(sizeGuessed, 'part')} had no outline in the file, so ${sizeGuessed === 1 ? 'its size comes' : 'their sizes come'} from the package name or a 3 mm default.`);
    guessed.push('Part heights: footprint files carry none, so each kind gets a typical height (chip 1.2 mm, connector 3.2 mm, battery 5 mm).');
  }
  if (parts.some((p) => p.watts > 0)) guessed.push('Power per part: a guess from its name. Set the actual figures where you know them.');
  else if (parts.length) guessed.push('Power per part: none is known to draw power, so the heat view stays cool until you set some.');

  // Screws: mounting-hole footprints first, else big unplated holes outside parts.
  if (!screws.length) {
    const inPart = (x: number, y: number) => parts.some((p) => x >= p.xMm && x <= p.xMm + p.wMm && y >= p.yMm && y <= p.yMm + p.dMm);
    for (const h of design.holes) {
      const x = h.x - ox, y = h.y - oy;
      if (!h.plated && h.dMm >= SCREW_HOLE_MIN_MM && onBoard(x, y) && !inPart(x, y)) screws.push({ xMm: x, yMm: y });
    }
    if (screws.length) guessed.push(`Screws: ${plural(screws.length, 'unplated hole')} of ${SCREW_HOLE_MIN_MM} mm or more, outside any part, taken as screw holes.`);
  } else read.push(`Screws: ${plural(screws.length, 'mounting hole')}.`);
  if (!screws.length) guessed.push('Screws: no mounting holes found, so a screw was put in each corner.');

  if (design.parts.some((p) => p.bottom) && design.art.pads.length) skipped.push('Pad sides: pads of parts on the bottom are drawn in the same ink as those on top.');
  // A board with an antenna footprint gets the bench's 2.4 GHz patch centered there, on this board's thickness.
  const a = base.antenna;
  const at = design.antennas.map((p) => ({ x: p.x - ox, y: p.y - oy })).find((p) => onBoard(p.x, p.y)) ?? null;
  const antenna = at
    ? { ...a, hMm: thickness, xMm: Math.min(Math.max(0, at.x - a.lMm / 2), Math.max(0, L - a.lMm)), yMm: Math.min(Math.max(0, at.y - a.wMm / 2), Math.max(0, W - a.wMm)) }
    : { ...a, hMm: thickness };
  if (at) guessed.push('Antenna: the antenna footprint is drawn as the bench\'s 2.4 GHz patch, on this board\'s thickness.');
  else skipped.push('Radio: no antenna footprint, so the radio view is off for this board.');

  const art = shiftArt(design.art, ox, oy);
  let artId: string | undefined;
  if (!design.art.empty) {
    artId = `${design.format.replace(/[^A-Za-z0-9]/g, '').toLowerCase()}-${++artCount}`;
    registerBoardArt(artId, art);
  }
  const device: Device = {
    ...base,
    board: { lengthMm: L, widthMm: W, thicknessMm: thickness, copperLayers: copper },
    parts,
    antenna,
    hasAntenna: !!at,
    name: design.title || undefined,
    art: artId,
    inlet: base.inlet ? { yMm: W / 2, openMm: Math.min(base.inlet.openMm, W) } : null,
    outlet: base.outlet ? { yMm: W / 2, openMm: Math.min(base.outlet.openMm, W) } : null,
    screws: screws.length ? screws : [{ xMm: 3, yMm: 3 }, { xMm: L - 3, yMm: 3 }, { xMm: 3, yMm: W - 3 }, { xMm: L - 3, yMm: W - 3 }],
    press: null,
    traces: undefined,
  };
  const sides = at && artId ? poursAroundPatch(antenna, boardArt(artId)!) : null;
  device.antennaPour = sides ? { gapMm: Math.min(...Object.values(sides).flatMap((s) => (s ? [s.gapMm] : []))), sides } : null;
  if (sides) read.push('Ground pours near the antenna: read from the board\'s front copper; the radio estimate counts them.');
  return { device, report: { read, guessed, skipped } };
}

let artCount = 0;

function shiftArt(a: ArtBuilder, ox: number, oy: number): BoardArt {
  /** Shift the x y pairs that start at each offset in `at`, every `stride` numbers. */
  const shift = (src: number[], stride: number, at: number[]) => {
    const out = new Float32Array(src);
    for (let i = 0; i < out.length; i += stride) for (const k of at) { out[i + k] -= ox; out[i + k + 1] -= oy; }
    return out;
  };
  return {
    traces: shift(a.traces, 6, [0, 2]),
    vias: shift(a.vias, 4, [0]),
    pads: shift(a.pads, 6, [0]),
    pours: a.pours.map((p) => { const pts = new Float32Array(p.pts); for (let i = 0; i < pts.length; i += 2) { pts[i] -= ox; pts[i + 1] -= oy; } return { pts, back: p.back }; }),
  };
}

/** The report as plain lines (the older notes list), read first. */
export const reportLines = (r: ImportReport) => [...r.read, ...r.guessed, ...r.skipped];
