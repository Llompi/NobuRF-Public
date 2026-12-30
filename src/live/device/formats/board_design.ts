/**
 * One board, whatever file it came from. Each reader (KiCad, Gerber set,
 * IPC-2581, ODB++, Eagle) fills a BoardDesign in millimeters with y up, in the
 * file's own origin, and says what it read, what it had to guess and what it
 * left out. buildDevice turns that into the bench's Device: it moves the
 * board to the bench origin, sorts the footprints into the parts the physics
 * cares about, finds the screws and the antenna, and adds its own guesses to
 * the report. Nothing a reader did not find in the file is passed off as read.
 */
import { isNotFitted, smallPartsOn } from '../small_parts';
import { USB_V } from '../catalog';
import { BENCH_CASE_MARGIN_MM, caseAirRoomMm, MAX_ANTENNA_PADS, MAX_FEED_PARTS, MAX_NET_NAME, MAX_PART_REF, namesInWords, ownCaseRechecked, surroundingsChange, surroundingsOf, withFan, withoutCase, type Fan, MAX_PACKAGE_NAME, type CopperSide, type Device, type OwnAntenna, type Part, type PartKind } from '../device';
import { poursAroundPatch } from '../pour_import';
import { FaceBuilder, mapFace, type BoardFace } from './board_ink';

/**
 * A board's copper as drawn, in bench mm (y up): kept out of the Device, which is cloned and compared often, and
 * looked up by the id in device.art.
 *  traces: x0 y0 x1 y1 widthMm back(0|1) per track; vias: x y diameterMm drillMm; pads: x y wMm hMm angleRad round(0|1);
 *  pours: filled copper outlines as flat x y lists, with back(0|1).
 *  padSides: one PAD_SIDE code per pad, when the file says which copper layers a pad is on (KiCad does); absent otherwise.
 *  innerPours: filled copper on inner layers (In1.Cu ...), kept for the antenna's solve and not drawn; absent on a board
 *  with none. depthMm is from the middle of the front copper to the middle of that layer's.
 *  face: the top's silkscreen, mask openings and holes, drawn and never solved; absent on a board saved before 0.3.2.
 */
export interface BoardArt { traces: Float32Array; vias: Float32Array; pads: Float32Array; pours: Array<{ pts: Float32Array; back: boolean }>; padSides?: Uint8Array; innerPours?: InnerPour<Float32Array>[]; face?: BoardFace }

/** A filled zone on an inner copper layer: its outline, layer, depth under the front copper, and net. */
export interface InnerPour<Pts = number[]> { pts: Pts; layer: string; depthMm: number; net: string; depthGuessed: boolean }

export const PAD_SIDE: Record<CopperSide, number> = { front: 0, back: 1, both: 2 };
export const PAD_SIDE_NAME: readonly CopperSide[] = ['front', 'back', 'both'];
const ARTS = new Map<string, BoardArt>();
/** Copper never dropped: the up-front board's, so Start over shows it with its copper after any number of imports. */
const PINNED_ARTS = new Set<string>();
/** How many boards' copper is kept besides the pinned, oldest dropped first. */
const KEPT_ARTS = 4;
export const boardArt = (id: string | undefined): BoardArt | undefined => (id ? ARTS.get(id) : undefined);
/** Keep a board's copper under an id (a scene file brings it back); past KEPT_ARTS boards the oldest unpinned is dropped. */
export function registerBoardArt(id: string, art: BoardArt): void {
  ARTS.set(id, art);
  const unpinned = [...ARTS.keys()].filter((key) => !PINNED_ARTS.has(key));
  for (const key of unpinned.slice(0, Math.max(0, unpinned.length - KEPT_ARTS))) ARTS.delete(key);
}
/** Keep a registered board's copper for the whole visit. */
export function pinBoardArt(id: string): void {
  if (!ARTS.has(id)) throw new Error(`No copper is registered under ${id} to pin`);
  PINNED_ARTS.add(id);
}

/** Largest board the bench takes: a side in mm, and the area in mm² (the cost of a live solve goes with the area). */
export const MAX_BOARD_MM = 320;
export const MAX_BOARD_AREA_MM2 = 40_000;

/**
 * Typical draw while the board runs, W, by what a part's name says it is. These are guesses for a board doing its
 * everyday job, not its peak: the power check replaces them with sourced figures, and a person can set their own.
 */
export const GUESSED_WATTS = {
  /** An ESP32 or ESP8266 awake, connected to Wi-Fi and mostly idle: tens of mA at 3.3 V. */
  wifiChip: 0.15,
  /** A Bluetooth LE, Thread or sub-GHz radio chip (nRF5x, CC26xx, CC13xx): a few mA. */
  lowPowerRadio: 0.02,
  /** A microcontroller without a radio (STM32, RP2040, ATmega, SAMD) running its program. */
  microcontroller: 0.05,
  /** A LiPo charger topping up the battery at a modest rate. */
  charger: 0.1,
  /** A USB-to-serial bridge with USB plugged in. */
  usbBridge: 0.05,
  /** A sensor, memory or other small chip: well under a milliwatt to a few. */
  smallChip: 0.002,
  /** A diode or LED: an indicator lit, or a protection diode carrying the board's current. */
  diodeOrLed: 0.01,
  /** A switching transistor or an inductor. */
  transistorOrInductor: 0.005,
};
const REGULATOR_OUT_V = 3.3;
/** A switching regulator's efficiency at light load, about. */
const BUCK_EFFICIENCY = 0.88;

const WIFI_CHIP = /ESP32|ESP8266|ESP-?WROOM|ESP-?12|BL60[0-9]|RTL87|W600|Wi-?Fi|RF_Module/i;
const LOW_POWER_RADIO = /nRF5|nRF9|CC2[56]|CC13|EFR32|DA14/i;
const CHARGER = /TP4056|TP4054|MCP738|BQ240|BQ2405|LTC405|CN3065|IP5306|MAX1555/i;
const MICROCONTROLLER = /STM32|RP2040|RP2350|ATmega|ATSAMD|SAMD2|ATtiny|PIC1[0-8]|MSP430|GD32|CH32|LPC[0-9]/i;
const USB_BRIDGE = /CH340|CH9102|CP210|FT232|FT231|PL2303/i;
const REGULATOR = /LDO|regulat|AMS1117|LM1117|TPS(5[4-9]|6|7)[0-9A]|TLV7|AP2112|AP7361|MCP1700|MCP1825|LM78|LM29|LM259|LM257|XC62|HT7[0-9]|ME6211|RT90|LP29|MIC52|SPX3819|MT3608|buck|boost/i;
const BUCK = /buck|boost|SY80|TPS(5[4-9]|6)[0-9]|TLV62|MP1[45]|MP2[0-9]|RT8[0-9]|AP3[0-9]{3}|XC9[0-9]|LMR|MT36|LM259|LM257|switching/i;

/**
 * What a footprint is, its height and a power guess, from its reference, value and library or package name. A
 * regulator's power is left at 0 here: it depends on the load it carries, which buildDevice works out once every part
 * is known (regulatorLossWatts). A charger's guess is for while it charges.
 */
export function classify(ref: string, value: string, lib: string): { kind: PartKind | 'hole' | 'antenna' | 'skip'; heightMm: number; watts: number; buck?: boolean; offRail?: boolean } {
  const all = `${ref} ${value} ${lib}`;
  if (/^(AE|ANT)\d/i.test(ref) || /RF_Antenna|Antenna/i.test(lib)) return { kind: 'antenna', heightMm: 0, watts: 0 };
  // KiCad's MountingHole library and H refs; Allegro/OrCAD boards use MTG or MH refs and MTGH packages.
  if (/Mounting_?Hole|^MTGH?\d/i.test(lib) || /^(H|MH|MTG)\d/.test(ref)) return { kind: 'hole', heightMm: 0, watts: 0 };
  if (/^BT\d|battery|CR20|CR16|18650/i.test(all)) return { kind: 'battery', heightMm: 5, watts: 0 };
  if (/^(J|P|CN|USB)\d/i.test(ref) || /USB|Connector|Header|Jack/i.test(lib)) return { kind: 'connector', heightMm: 3.2, watts: 0 };
  // A Wi-Fi module goes by many refs (U, MOD, M), so its name decides before the ref does.
  if (WIFI_CHIP.test(all) && !/^(D|Q|L|R|C|F|LED)\d/i.test(ref)) return { kind: 'chip', heightMm: 1.2, watts: GUESSED_WATTS.wifiChip };
  if (REGULATOR.test(all)) return { kind: 'regulator', heightMm: 1.6, watts: 0, buck: BUCK.test(all) };
  if (/^(U|IC)\d/i.test(ref)) {
    // A charger runs from USB straight to the battery, not off the 3.3 V rail.
    if (CHARGER.test(all)) return { kind: 'chip', heightMm: 1.2, watts: GUESSED_WATTS.charger, offRail: true };
    const watts = LOW_POWER_RADIO.test(all) ? GUESSED_WATTS.lowPowerRadio
      : MICROCONTROLLER.test(all) ? GUESSED_WATTS.microcontroller : USB_BRIDGE.test(all) ? GUESSED_WATTS.usbBridge : GUESSED_WATTS.smallChip;
    return { kind: 'chip', heightMm: 1.2, watts };
  }
  if (/^D\d/i.test(ref)) return { kind: 'chip', heightMm: 1, watts: GUESSED_WATTS.diodeOrLed };
  if (/^(Q|L)\d/i.test(ref)) return { kind: 'chip', heightMm: 1, watts: GUESSED_WATTS.transistorOrInductor };
  return { kind: 'skip', heightMm: 0, watts: 0 };
}

/**
 * What a regulator turns to heat carrying its share of the board's load from 5 V to 3.3 V: a linear one burns the
 * voltage it drops, a switching one about an eighth of what it delivers. The board runs from USB (USB_V).
 */
export function regulatorLossWatts(loadWatts: number, buck: boolean): number {
  return buck ? loadWatts * (1 / BUCK_EFFICIENCY - 1) : loadWatts * (USB_V / REGULATOR_OUT_V - 1);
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
  /** The footprint's pads, from a reader that ties pads to footprints; buildDevice keeps them for an antenna. */
  pads?: DesignPad[];
  /** The file marks it as not fitted. */
  notFitted?: true;
}

export interface DesignHole { x: number; y: number; dMm: number; plated: boolean }

/** A pad of an antenna footprint as the file names and wires it, placed on the board (mm, y up). */
export interface DesignPad { name: string; net: string; x: number; y: number; wMm: number; hMm: number; angleRad: number; round: boolean; side: CopperSide }

/** An antenna footprint: where its copper and pads sit, and its pads when the file ties pads to footprints. */
export interface DesignAntenna {
  ref: string; value: string; pkg: string; box: Box; pads: DesignPad[] | null;
  /** True when the footprint draws its own copper (a printed antenna), false for a chip antenna or a connector. */
  drawsCopper: boolean;
  /** The parts on its feed (see OwnAntenna.feedParts), from a reader that ties pads to nets and parts. */
  feedParts?: DesignFeedPart[];
}

/** A part on an antenna's feed, placed on the board (mm, y up): see FeedPart. */
export interface DesignFeedPart { ref: string; value: string; pkg: string; dnp: boolean; padCount: number; pads: DesignPad[] }

/** Mutable copper lists in the file's frame (y up, mm), laid out as BoardArt (kicad.ts) lays them out. */
export class ArtBuilder {
  traces: number[] = [];
  vias: number[] = [];
  pads: number[] = [];
  pours: Array<{ pts: number[]; back: boolean }> = [];
  /** Filled in step with pads by a reader that knows each pad's layers; left empty by one that does not. */
  padSides: number[] = [];
  innerPours: InnerPour[] = [];
  readonly face = new FaceBuilder();
  trace(x0: number, y0: number, x1: number, y1: number, w: number, back: boolean) {
    if ([x0, y0, x1, y1, w].every(Number.isFinite)) this.traces.push(x0, y0, x1, y1, w, back ? 1 : 0);
  }
  via(x: number, y: number, dia: number, drill: number) {
    if ([x, y, dia, drill].every(Number.isFinite)) this.vias.push(x, y, dia, drill);
  }
  /** angle counterclockwise, radians; round for circles and ovals. */
  pad(x: number, y: number, w: number, h: number, angle: number, round: boolean, side?: CopperSide) {
    if (![x, y, w, h, angle].every(Number.isFinite)) return;
    if (side === undefined ? this.padSides.length > 0 : this.padSides.length !== this.pads.length / 6) throw new Error('board copper: a reader gave some pads a side and not others');
    this.pads.push(x, y, w, h, angle, round ? 1 : 0);
    if (side !== undefined) this.padSides.push(PAD_SIDE[side]);
  }
  pour(pts: number[], back: boolean) {
    if (pts.length >= 6 && pts.every(Number.isFinite)) this.pours.push({ pts, back });
  }
  innerPour(pour: InnerPour) {
    if (pour.pts.length >= 6 && pour.pts.every(Number.isFinite) && Number.isFinite(pour.depthMm)) this.innerPours.push(pour);
  }
  get empty() { return !this.traces.length && !this.vias.length && !this.pads.length && !this.pours.length && !this.innerPours.length; }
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
  /** Antenna footprints, from readers that sort them out themselves; buildDevice adds those it finds among the parts. */
  antennas: DesignAntenna[];
  /** 'outlines' when the file keeps a pour's outline and not its fill (Eagle): the copper by the antenna is then unknown. */
  pourFills: 'filled' | 'outlines';
  holes: DesignHole[];
  art: ArtBuilder;
  /** What the reader took from the file, what it guessed, and what it saw but left out. */
  read: string[];
  guessed: string[];
  skipped: string[];
}

export function emptyDesign(format: string): BoardDesign {
  return { format, outline: null, thicknessMm: null, copperLayers: null, parts: [], mounts: [], antennas: [], pourFills: 'filled', holes: [], art: new ArtBuilder(), read: [], guessed: [], skipped: [] };
}

/** What a reader got from a file, grouped the way the import card shows it. */
export interface ImportReport { read: string[]; guessed: string[]; skipped: string[] }

/** Holes this size or larger, not plated and not in a part, are taken as screw holes (M2 clearance is 2.2 mm). */
export const SCREW_HOLE_MIN_MM = 2.2;

/** The screws the import puts in when a board file has no mounting holes: one 3 mm in from each corner, guessed. */
export const guessedCornerScrews = (L: number, W: number): Device['screws'] =>
  ([[3, 3], [L - 3, 3], [3, W - 3], [L - 3, W - 3]] as const).map(([xMm, yMm]) => ({ xMm, yMm, guessed: true as const }));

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
  const small: DesignPart[] = [];
  let sizeGuessed = 0;
  /** Regulators by part id: true for a switching one, false for a linear one. */
  const bucks = new Map<string, boolean>();
  /** Parts that draw from USB directly, not through the regulator (chargers). */
  const offRail = new Set<string>();
  /** Chips and the like the file says are not on the board: by their value, which leaves them undrawn, or only by a mark beside it. */
  const undrawn: string[] = [], drawnAllTheSame: string[] = [];
  const screws: Device['screws'] = [];
  for (const m of design.mounts) { const p = { xMm: m.x - ox, yMm: m.y - oy }; if (onBoard(p.xMm, p.yMm)) screws.push(p); }
  for (const dp of design.parts) {
    const c = classify(dp.ref, dp.value, dp.pkg);
    if (c.kind === 'hole') { const x = (dp.box.x0 + dp.box.x1) / 2 - ox, y = (dp.box.y0 + dp.box.y1) / 2 - oy; if (onBoard(x, y)) screws.push({ xMm: x, yMm: y }); continue; }
    if (c.kind === 'antenna') { design.antennas.push({ ref: dp.ref, value: dp.value, pkg: dp.pkg, box: dp.box, pads: dp.pads ?? null, drawsCopper: false }); continue; }
    if (c.kind === 'skip') { small.push(dp); continue; }
    if (!SIZE_READ.has(dp.sizeFrom)) sizeGuessed++;
    let id = (dp.ref || `${c.kind}${parts.length + 1}`).replace(/[^A-Za-z0-9_]/g, '');
    while (ids.has(id)) id += '_';
    ids.add(id);
    const at = { xMm: dp.box.x0 - ox, yMm: dp.box.y0 - oy, wMm: Math.max(1, dp.box.x1 - dp.box.x0), dMm: Math.max(1, dp.box.y1 - dp.box.y0) };
    parts.push({
      id, kind: c.kind, label: dp.value ? `${dp.ref} ${dp.value}` : dp.ref, ...at,
      heightMm: c.heightMm, watts: c.watts, ...(dp.pkg ? { pkg: dp.pkg.slice(0, MAX_PACKAGE_NAME) } : {}),
      ...(dp.bottom ? { underside: true as const } : {}),
      importedFootprint: at,
    });
    if (isNotFitted(dp.ref, dp.value)) undrawn.push(id); else if (dp.notFitted) drawnAllTheSame.push(id);
    if (c.kind === 'regulator') bucks.set(id, c.buck === true);
    if (c.offRail) offRail.add(id);
  }
  // The first regulator feeds the 3.3 V rail and the others feed nothing, as the power figures take it (railRegulator).
  const railRegulatorPart = parts.find((p) => bucks.has(p.id));
  if (railRegulatorPart) {
    const loadWatts = parts.reduce((sum, p) => sum + (bucks.has(p.id) || offRail.has(p.id) ? 0 : p.watts), 0);
    railRegulatorPart.watts = Number(regulatorLossWatts(loadWatts, bucks.get(railRegulatorPart.id)!).toPrecision(3));
  }
  const face = design.art.face;
  if (!face.hasEveryHole) for (const h of design.holes) face.hole(h.x, h.y, h.dMm);
  const art = shiftArt(design.art, ox, oy);
  const { drawn: smallParts, leftOff } = smallPartsOn(small, art, { lengthMm: L, widthMm: W }, ox, oy);
  if (smallParts.length) art.face!.smallParts = smallParts;
  if (design.parts.length) {
    read.push(`Parts: ${plural(design.parts.length, 'footprint')} with references and places; ${plural(parts.length, 'is', 'are')} drawn (chips, regulators, batteries, connectors)${smallParts.length ? `, and ${plural(smallParts.length, 'small part')} for looks only, hidden where a larger part covers them` : ''}${leftOff ? `; ${leftOff} ${leftOff === 1 ? 'is' : 'are'} left off (not fitted, underneath, through-hole, off the board or of a kind Live has no look for)` : ''}.${small.length ? ' The small ones neither heat nor block the air at this scale.' : ''}`);
    const under = parts.filter((p) => p.underside).map((p) => p.id);
    if (under.length) read.push(`Underside: ${under.length === 1 ? `${under[0]} sits` : `${namesInWords(under)} sit`} on the board's back, so ${under.length === 1 ? 'it heats' : 'they heat'} the board but stand clear of the air over its top.`);
    if (sizeGuessed) guessed.push(`Part sizes: ${plural(sizeGuessed, 'part')} had no outline in the file, so ${sizeGuessed === 1 ? 'its size comes' : 'their sizes come'} from the package name or a 3 mm default.`);
    if (undrawn.length) guessed.push(`Not fitted, by the file: ${namesInWords(undrawn)}. Not drawn, but still counted in the heat and the air.`);
    if (drawnAllTheSame.length) guessed.push(`Marked not fitted in the file: ${namesInWords(drawnAllTheSame)}. Drawn and counted as fitted all the same.`);
    guessed.push('Part heights: footprint files carry none, so each kind gets a typical height (chip 1.2 mm, connector 3.2 mm, battery 5 mm).');
  }
  if (parts.some((p) => p.watts > 0)) guessed.push('Power per part: a typical running draw guessed from each name (a Wi-Fi chip awake and connected, a sensor idling), with each regulator losing what it would carrying that from 5 V. The power check can look up real figures.');
  else if (parts.length) guessed.push('Power per part: none is known to draw power, so the heat view stays cool until you set some.');

  // Screws: mounting-hole footprints, then big unplated holes outside parts and away from those (a board may use a
  // footprint for some mounts and bare holes for the rest, as Adafruit's Feathers do).
  const mounted = screws.length;
  if (mounted) read.push(`Screws: ${plural(mounted, 'mounting hole')}.`);
  const inPart = (x: number, y: number) => parts.some((p) => x >= p.xMm && x <= p.xMm + p.wMm && y >= p.yMm && y <= p.yMm + p.dMm);
  for (const h of design.holes) {
    const x = h.x - ox, y = h.y - oy;
    const taken = screws.some((s) => Math.hypot(s.xMm - x, s.yMm - y) < Math.max(SCREW_HOLE_MIN_MM, h.dMm));
    if (!h.plated && h.dMm >= SCREW_HOLE_MIN_MM && onBoard(x, y) && !inPart(x, y) && !taken) screws.push({ xMm: x, yMm: y });
  }
  if (screws.length > mounted) guessed.push(`Screws: ${plural(screws.length - mounted, 'unplated hole')} of ${SCREW_HOLE_MIN_MM} mm or more, outside any part, taken as screw holes.`);
  if (!screws.length) guessed.push('Screws: no mounting holes found, so a screw was put in each corner.');

  // A board with an antenna footprint gets the bench's 2.4 GHz patch centered there, on this board's thickness.
  const a = base.antenna;
  const placed = design.antennas.map((p) => ({ own: p, at: { x: (p.box.x0 + p.box.x1) / 2 - ox, y: (p.box.y0 + p.box.y1) / 2 - oy } })).find(({ at }) => onBoard(at.x, at.y));
  const own = placed?.own ?? null, at = placed?.at ?? null;
  const antenna = at
    ? { ...a, hMm: thickness, xMm: Math.min(Math.max(0, at.x - a.lMm / 2), Math.max(0, L - a.lMm)), yMm: Math.min(Math.max(0, at.y - a.wMm / 2), Math.max(0, W - a.wMm)) }
    : { ...a, hMm: thickness };
  if (at) guessed.push('Antenna: the antenna footprint is drawn as the bench\'s 2.4 GHz patch, on this board\'s thickness.');
  else skipped.push('Radio: no antenna footprint, so the radio view is off for this board.');

  const asInFile = [face.silk && 'the front silkscreen', face.maskOpenings && 'the solder mask openings', face.holes.length && 'the drilled holes'].filter((s): s is string => !!s);
  if (asInFile.length) read.push(`Board face: ${namesInWords(asInFile)}, drawn as the file has ${asInFile.length === 1 && face.holes.length === 0 && !face.maskOpenings ? 'it' : 'them'}.`);
  if (!face.silk) guessed.push('Silkscreen: none in the file, so each part\'s corners and name are printed on the board instead.');
  if (!face.maskOpenings && !design.art.empty) guessed.push('Solder mask: no mask layer in the file, so it is opened over every pad.');
  let artId: string | undefined;
  // Lettering or holes alone are worth drawing too: a board may have no copper yet.
  if (!design.art.empty || [face.silk?.runs, face.maskOpenings?.runs, face.moreCopper?.runs, face.holes, smallParts].some((drawn) => drawn?.length)) {
    artId = `${design.format.replace(/[^A-Za-z0-9]/g, '').toLowerCase()}-${++artCount}`;
    registerBoardArt(artId, art);
  }
  const built: Device = {
    ...base,
    board: { lengthMm: L, widthMm: W, thicknessMm: thickness, copperLayers: copper },
    parts,
    antenna,
    hasAntenna: !!at,
    name: design.title || undefined,
    art: artId,
    inlet: base.inlet ? { yMm: W / 2, openMm: Math.min(base.inlet.openMm, W) } : null,
    outlet: base.outlet ? { yMm: W / 2, openMm: Math.min(base.outlet.openMm, W) } : null,
    screws: screws.length ? screws : guessedCornerScrews(L, W),
    press: null,
    traces: undefined,
  };
  const device = surroundingsFor(base, built, fanOnBoard(design, ox, L, read, guessed), skipped);
  const sides = at && artId ? poursAroundPatch(antenna, boardArt(artId)!) : null;
  device.antennaPour = sides ? { gapMm: Math.min(...Object.values(sides).flatMap((s) => (s ? [s.gapMm] : []))), sides } : null;
  device.ownAntenna = own ? ownAntennaOf(own, design, ox, oy) : null;
  if (sides) read.push('Ground pours near the antenna: read from the board\'s front copper; the radio estimate counts them.');
  return { device, report: { read, guessed, skipped } };
}

let artCount = 0;

/** A fan's frame size from its name ("30mm fan", "FAN 40 mm"), when it gives one of the small sizes the bench models. */
const FAN_SIZE_IN_NAME = /(?<![\d.])(25|30|40|50)\s*mm\b/i;
/** A fan by name: "FAN", "Fan_3pin", "40mm fans" (KiCad's fan footprints join words with _). */
const FAN_NAME = /(^|[^a-z])fans?([^a-z]|$)/i;
/** A fan's frame size, mm, when its name gives none. */
const FAN_SIZE_GUESS_MM = 30;

/**
 * A fan the board plugs in (a FAN reference, or a part or header named as a fan), put over the vent at its end of the
 * board. Which way it blows isn't in a board file, so it starts blowing in and the bench asks.
 */
function fanOnBoard(design: BoardDesign, ox: number, L: number, read: string[], guessed: string[]): Fan | null {
  // A fan plugs into a header or connector (or is its own FAN or motor part); a chip named for fans is a controller.
  const found = design.parts.find((dp) => /^FAN\d/i.test(dp.ref) || (/^(J|P|CN|M)\d/i.test(dp.ref) && FAN_NAME.test(`${dp.value} ${dp.pkg}`)));
  if (!found) return null;
  const sized = FAN_SIZE_IN_NAME.exec(`${found.value} ${found.pkg}`);
  const atLeftEnd = (found.box.x0 + found.box.x1) / 2 - ox < L / 2;
  read.push(`Fan: ${found.ref}${found.value ? ` ${found.value}` : ''}, set over the vent at its end of the board. Which way it blows isn't in the file, so the bench asks.`);
  if (!sized) guessed.push(`Fan size: ${FAN_SIZE_GUESS_MM} mm, since its name gives none the bench models (25 to 50 mm). Pick its size in the heat or air view.`);
  return { onVent: atLeftEnd ? 'inlet' : 'outlet', blows: 'in', sizeMm: sized ? Number(sized[1]) : FAN_SIZE_GUESS_MM, directionKnown: false };
}

/**
 * The new board's surroundings and fan. The person's case carries over to a new board that it still fits round, as
 * their own case when it was, rechecked round this board (ownCaseRechecked: when it can't hold the new board, the board
 * goes where the refusal sends it, open air or the starter box sized to it); everything else opens in open air, the
 * default for a new board. The fan goes on first in the starter box's terms (0.3.0's vents and speed, kept for the way
 * back to the box), then follows the board into its surroundings. A fan carried over from the last board goes on only
 * once its way was said (an unanswered one was that board's); in your own case it follows the opening it sat on round
 * the last board. Nothing here throws for a fan that doesn't fit.
 */
function surroundingsFor(base: Device, built: Device, fanFromFile: Fan | null, skipped: string[]): Device {
  const enclosure = base.enclosure;
  const room = enclosure ? caseAirRoomMm(built.board, enclosure.lengthMm, enclosure.widthMm, enclosure.heightMm) : null;
  const boxed: Device = { ...built, surroundings: 'starter_box', enclosure: room ? enclosure : null, caseMarginMm: room ? room.airRoomMm : enclosure ? BENCH_CASE_MARGIN_MM : base.caseMarginMm };
  const fan = fanFromFile ?? (base.fan?.directionKnown ? base.fan : null);
  // Taking a dropped fan off also takes its push off the air.
  const fanned = fan ? withFan(boxed, fan) : base.fan ? withFan(boxed, null) : boxed;
  if (enclosure && !room) {
    const { device, notes } = withoutCase(fanned, `Case: ${enclosure.label} doesn't reach round this board`);
    skipped.push(...notes);
    return device;
  }
  if (surroundingsOf(base) === 'own_case' && room) {
    // A fan carried over follows the opening it sat on round the last board; a fan from the file starts at its end.
    const carried = !!base.fan && fan === base.fan;
    const { device, notes } = ownCaseRechecked({ ...fanned, surroundings: 'own_case' }, carried ? base : fanned);
    skipped.push(...notes);
    return device;
  }
  return surroundingsChange(fanned, 'open_air').device;
}

/** Why the full solve of this antenna can't run from the file the board came from, or null when it can. */
function whyUnsolvable(own: DesignAntenna, design: BoardDesign): string | null {
  if (design.pourFills === 'outlines') return `${design.format}s keep a copper pour's outline, not its fill, so the copper around the antenna isn't known. Export Gerbers or an IPC-2581 from Eagle with a pick-and-place file, or open the board in KiCad, and drop that.`;
  if (own.pads === null) return `This ${design.format} doesn't tie pads to the antenna footprint, so the solve can't tell which pad feeds it. Drop the KiCad board file itself.`;
  if (design.art.padSides.length === 0) return `This ${design.format} doesn't say which copper layers its pads are on, so the solve can't build the antenna's copper.`;
  if (!own.drawsCopper) return `${own.ref} is a chip antenna or a connector: what radiates isn't copper drawn on the board, so there's nothing of it to solve. Its maker's datasheet gives its match.`;
  if (own.pads.length > MAX_ANTENNA_PADS) return `${own.ref} has ${own.pads.length} pads, more than the ${MAX_ANTENNA_PADS} an antenna footprint solve takes, so it isn't treated as an antenna.`;
  return null;
}

/** The antenna footprint in bench mm, and why its full solve can't run from this file, when it can't. */
function ownAntennaOf(own: DesignAntenna, design: BoardDesign, ox: number, oy: number): OwnAntenna {
  const unsolvableBecause = whyUnsolvable(own, design);
  // Names cut to the scene file's limits, the antenna's pads and the feed parts' alike, so their nets still meet.
  const benchPad = (p: DesignPad) => ({
    name: p.name.slice(0, MAX_PART_REF), net: p.net.slice(0, MAX_NET_NAME), xMm: p.x - ox, yMm: p.y - oy, wMm: p.wMm, hMm: p.hMm, angleRad: p.angleRad, round: p.round, side: p.side,
  });
  const keptPads = unsolvableBecause === null ? own.pads ?? [] : [];
  return {
    ref: own.ref, label: own.value ? `${own.ref} ${own.value}` : own.ref, footprint: own.pkg.slice(0, MAX_PACKAGE_NAME),
    x0Mm: own.box.x0 - ox, y0Mm: own.box.y0 - oy, x1Mm: own.box.x1 - ox, y1Mm: own.box.y1 - oy,
    pads: keptPads.map(benchPad),
    unsolvableBecause,
    ...(unsolvableBecause === null && own.feedParts ? {
      feedParts: own.feedParts.slice(0, MAX_FEED_PARTS).map((f) => ({
        ref: f.ref.slice(0, MAX_PART_REF), value: f.value.slice(0, MAX_PACKAGE_NAME), footprint: f.pkg.slice(0, MAX_PACKAGE_NAME), dnp: f.dnp, padCount: f.padCount,
        pads: f.pads.slice(0, MAX_ANTENNA_PADS).map(benchPad),
      })),
    } : {}),
  };
}

function shiftArt(a: ArtBuilder, ox: number, oy: number): BoardArt {
  /** Shift the x y pairs that start at each offset in `at`, every `stride` numbers. */
  const shift = (src: number[], stride: number, at: number[]): Float32Array => {
    const out = new Float32Array(src);
    for (let i = 0; i < out.length; i += stride) for (const k of at) { out[i + k] -= ox; out[i + k + 1] -= oy; }
    return out;
  };
  return {
    traces: shift(a.traces, 6, [0, 2]),
    vias: shift(a.vias, 4, [0]),
    pads: shift(a.pads, 6, [0]),
    pours: a.pours.map((p) => ({ pts: shift(p.pts, 2, [0]), back: p.back })),
    ...(a.padSides.length ? { padSides: new Uint8Array(a.padSides) } : {}),
    ...(a.innerPours.length ? { innerPours: a.innerPours.map((p) => ({ ...p, pts: shift(p.pts, 2, [0]) })) } : {}),
    face: mapFace(a.face.built(), shift),
  };
}

/** The report as plain lines (the older notes list), read first. */
export const reportLines = (r: ImportReport) => [...r.read, ...r.guessed, ...r.skipped];
