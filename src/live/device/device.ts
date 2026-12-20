/**
 * The device on screen: a board in a case, its parts, a patch antenna on the
 * board, vents, screws and an optional press. DeviceSim keeps every physics
 * on it live: air through the case sets how fast each patch of board sheds
 * heat; the parts' watts spread through the board; a press bends the board
 * between its screws; the antenna's estimate follows its shape. Each tick runs
 * a slice of work, so the scene keeps drawing while answers settle.
 */
import { addSolid, boxSetup, speedMps, startFlow, stepFlow, type FlowState } from '../physics/airflow';
import { startAirHeat, sweepAirHeat, type AirHeatState } from '../physics/air_heat';
import { demoTraces, traceConductance, traceStrain, type Trace } from './traces';
import { airFilmCoefficient, emptyGrid, hottest, relax, sheetConductance, type HeatSource, type ThermalBoard, type ThermalGrid } from '../physics/thermal';
import { FR4_PLATE, startFlex, surfaceStrain, type FlexJob, type Plate } from '../physics/flex';
import { patchModel, type PatchGeometry, type PatchModel } from '../patch_estimate';
import type { Cite } from './catalog';

export type PartKind = 'chip' | 'regulator' | 'battery' | 'connector' | 'mesh';

export interface Part {
  id: string;
  kind: PartKind;
  label: string;
  /** Footprint on the board, mm from the board's lower-left corner. */
  xMm: number;
  yMm: number;
  wMm: number;
  dMm: number;
  /** Height above the board, mm (tall parts block the air). */
  heightMm: number;
  watts: number;
  /** A part from the curated library (catalog.ts): its specs, sources and power come from there. */
  catalogId?: string;
  /** A catalog radio's mode (sending, listening), which sets its current. */
  mode?: string;
  /** The package or footprint name the board file gave, for asking someone the part's real power. */
  pkg?: string;
  /** Who set the watts of a part not from the library. Absent: assumed (on an imported board, a guess from its name). */
  powerFrom?: PowerFrom;
}

/** set by you (the stepper, the power check, or your AI with no source), or by your AI with the datasheet it read. */
export type PowerFrom = { by: 'you' } | { by: 'your_ai'; source: Cite };

export interface Device {
  board: { lengthMm: number; widthMm: number; thicknessMm: number; copperLayers: number };
  parts: Part[];
  /** The patch antenna and where its lower-left corner sits on the board. */
  antenna: PatchGeometry & { xMm: number; yMm: number };
  /** Case walls sit this far outside the board. */
  caseMarginMm: number;
  /** Vents in the left (inlet) and right (outlet) walls: center and opening along y, mm; null = closed. Air comes in
   *  at the inlet unless a fan sends it the other way (airEntersRight). */
  inlet: { yMm: number; openMm: number } | null;
  outlet: { yMm: number; openMm: number } | null;
  /** Air speed through the vent the air comes in by, m/s (the inlet, or the outlet when a fan turns the air round; a vent
   *  alone about 0.3; a fan sets it from the air it moves, see withFan). */
  inletMps: number;
  screws: Array<{ xMm: number; yMm: number }>;
  /** A press on the board, newtons at a point, or null. by 'usb': a plugged-in cable pushing down on the USB connector. */
  press: { xMm: number; yMm: number; newtons: number; by?: 'usb' } | null;
  /** The room's air, °C: what the case stands in. */
  airC: number;
  /** Sunlight on the case's top, W/m²; 0 or absent: indoors or in the shade. */
  sunWm2?: number;
  /** A fan over one of the vents; null or absent: none. Its push sets inletMps (see withFan). */
  fan?: Fan | null;
  /** False when the board has no patch antenna (an imported board without one): the radio parts of the bench step aside. */
  hasAntenna?: boolean;
  /** Silkscreen name on the board. */
  name?: string;
  /** An imported board's copper (tracks, vias, pads, pours), by id: see boardArt in kicad.ts. */
  art?: string;
  /** Named power and RF traces the physics reads (heat along them, strain on them); see traces.ts. */
  traces?: Trace[];
  /** A ground pour on the patch's own layer, stitched to the ground plane, held gapMm back from the patch on every side
   *  and reaching reachMm out (default POUR_REACH_MM in moves.ts), clipped at the board's edge; null or absent = none. */
  antennaPour?: { gapMm: number; reachMm?: number; sides?: PourSides } | null;
  /** An imported board's own antenna footprint, for the full solve of the person's antenna; null or absent = none. */
  ownAntenna?: OwnAntenna | null;
  /** The person's own case, from a solid they dropped that fits round the board: drawn in place of the bench's box. Its
   *  shape is in meshRegistry under its meshId; the air solve takes its inside as caseMarginMm. Null or absent = none. */
  enclosure?: Enclosure | null;
}

/** An imported case's outside size, mm, as drawn round the board (length along the board's length). */
export interface Enclosure { meshId: string; label: string; lengthMm: number; widthMm: number; heightMm: number }

/** The bench's own box stands this far round the board. */
export const BENCH_CASE_MARGIN_MM = 6;
/** A printed case's wall, about this thick: the air inside a case is its outside size less a wall each side. */
export const CASE_WALL_GUESS_MM = 2;

/** The air's room round a board inside its case runs from this little to this much: what the bench's air solve takes. */
const CASE_AIR_ROOM_MM = { least: 1, most: 50 };
/** A case is at most this long, wide or tall. */
const CASE_LARGEST_MM = 1000;

/** The prefix of a case shape's id in meshRegistry: part ids take letters, digits, _ and - only, so never clash with it. */
export const CASE_MESH_PREFIX = '#case-';

/**
 * The air's room round the board inside a case of this outside size, lying along the board: half the spare room, less a
 * wall. A snug case, whose outside reaches round the board but leaves less than the least room once 2 mm walls are
 * taken off, gets the least room and says so (its walls are thinner than the guess). Null when it isn't a case for
 * this board: shorter or narrower than the board, too roomy for the air solve, too low to hold the board, or too big.
 */
export function caseAirRoomMm(board: Device['board'], lengthMm: number, widthMm: number, heightMm: number): { airRoomMm: number; snug: boolean } | null {
  // At least a millimeter spare each side: a solid the board's own size is a lid, a display or a battery, not its case.
  const reachesRound = lengthMm >= board.lengthMm + 2 && widthMm >= board.widthMm + 2;
  const airRoomMm = Math.min(lengthMm - board.lengthMm, widthMm - board.widthMm) / 2 - CASE_WALL_GUESS_MM;
  const holdsTheBoard = heightMm >= board.thicknessMm + 2 * CASE_WALL_GUESS_MM + 1;
  const sizeOk = Math.max(lengthMm, widthMm, heightMm) <= CASE_LARGEST_MM;
  if (!reachesRound || airRoomMm > CASE_AIR_ROOM_MM.most || !holdsTheBoard || !sizeOk) return null;
  return airRoomMm < CASE_AIR_ROOM_MM.least ? { airRoomMm: CASE_AIR_ROOM_MM.least, snug: true } : { airRoomMm, snug: false };
}

/** The bench's own box stands at least this tall, mm (the scene draws it so). */
const BENCH_CASE_HEIGHT_MM = 18.5;
/** The bench's box floor sits this far below the board's middle plane, mm (the scene draws it so). */
export const BENCH_FLOOR_BELOW_BOARD_MM = 8.5;
/** Room left between the bench box's lid and its tallest part, mm. */
const LID_CLEARANCE_MM = 2;
/** The bench's own box height, mm: its usual height, or taller where a part would reach the lid. */
export const benchCaseHeightMm = (d: Device) =>
  Math.max(BENCH_CASE_HEIGHT_MM, BENCH_FLOOR_BELOW_BOARD_MM + d.board.thicknessMm / 2 + Math.max(0, ...d.parts.map((p) => p.heightMm)) + LID_CLEARANCE_MM);

/**
 * How a case lets air through. Sealed: no holes worth the name (a mic or button hole moves no air). A few vents: small
 * slots, with the faint draft warm air makes on its own. Open: wide openings each end, and a stronger draft.
 */
export type Venting = 'sealed' | 'vents' | 'open';
export const VENTING_LABEL: Record<Venting, string> = { sealed: 'Sealed', vents: 'A few vents', open: 'Open' };
/** A few vents: slots taking about this share of the inside width at each end. */
const FEW_VENTS_SHARE = 0.35;
/** The draft warm air makes through a vented case with nothing pushing, m/s (the bench's demo case has it). */
const NATURAL_DRAFT_MPS = 0.3;
/** Wider than this share of the inside width, a case's vents count as open. */
const OPEN_SHARE = 0.6;

/** The air's inside width across the case, mm, where vents sit. */
export const insideWidthMm = (d: Device) => d.board.widthMm + 2 * d.caseMarginMm;
/** The widest a vent opens: the inside width less a little wall at each side. */
export const widestVentMm = (d: Device) => insideWidthMm(d) - 4;
/** A vent this wide, centered on the end wall. */
const centeredVent = (d: Device, openMm: number) => ({ yMm: d.board.widthMm / 2, openMm });

export function ventingOf(d: Device): Venting {
  if (!d.inlet || !d.outlet || d.inletMps <= 0) return 'sealed';
  // A fan opens its own end as wide as it is, so the case's venting is read from the other end.
  const plainVentMm = d.fan ? ventAwayFromFan(d, d.fan)!.openMm : Math.min(d.inlet.openMm, d.outlet.openMm);
  return plainVentMm >= OPEN_SHARE * insideWidthMm(d) ? 'open' : 'vents';
}

/** The device with its case vented this way. A fan already blowing keeps its speed. */
export function withVenting(d: Device, venting: Venting): Device {
  // A sealed case has no hole for a fan to sit over.
  if (venting === 'sealed') return { ...d, inlet: null, outlet: null, fan: null };
  const vent = centeredVent(d, venting === 'open' ? widestVentMm(d) : FEW_VENTS_SHARE * insideWidthMm(d));
  const vented = { ...d, inlet: vent, outlet: vent, inletMps: NATURAL_DRAFT_MPS };
  return d.fan ? withFan(vented, d.fan) : vented;
}

/** A small DC fan set over a vent: which vent (inlet: the left end, outlet: the right), which way it blows, its frame size. */
export interface Fan {
  onVent: 'inlet' | 'outlet';
  blows: 'in' | 'out';
  sizeMm: number;
  /** False when the fan came from a board file and the person hasn't said which way it blows yet. */
  directionKnown: boolean;
}
/** The frame sizes the bench offers, mm: the common small DC fans. */
export const FAN_SIZES_MM = [25, 30, 40, 50] as const;
/**
 * A small DC fan's free-air rating, CFM, by frame size: about 0.0055 × size² (mm) across common 25 to 80 mm fans
 * (a 25 mm fan near 3 CFM, a 40 mm near 9, a 60 mm near 20). Rough: makers' ratings spread widely with speed.
 */
export const fanFreeAirCfm = (sizeMm: number) => 0.0055 * sizeMm * sizeMm;
/** Pushing through a small case's vents, a fan moves about this share of its free-air rating. */
const FAN_WORKING_SHARE = 0.5;
/** The air a fan moves through a small case, CFM. */
export const fanInCaseCfm = (sizeMm: number) => fanFreeAirCfm(sizeMm) * FAN_WORKING_SHARE;
/** The fan a person adds: 30 mm, on the inlet, blowing in. */
export const NEW_FAN: Fan = { onVent: 'inlet', blows: 'in', sizeMm: 30, directionKnown: true };
const CFM_TO_M3_PER_S = 4.719e-4;
/**
 * The most pressure a small DC fan makes at shut-off, Pa per mm of frame: 5 V fans rate roughly 20 Pa at 25 mm and
 * 35 Pa at 50 mm (Sunon and Delta datasheets), about 0.75 Pa a millimeter.
 */
const FAN_PA_PER_MM = 0.75;
const AIR_KG_PER_M3 = 1.2;
const fanMostPa = (sizeMm: number) => FAN_PA_PER_MM * sizeMm;
/**
 * The fastest a fan of this size can make air move anywhere in the case, m/s: its whole shut-off pressure turned into
 * speed, √(2p/ρ) (about 5.6 m/s at 25 mm, 7.9 at 50 mm).
 */
export const fanFastestMps = (sizeMm: number) => Math.sqrt((2 * fanMostPa(sizeMm)) / AIR_KG_PER_M3);
/** A vent slot's discharge coefficient: a sharp-edged opening passes air as if this share of it were open. */
const VENT_DISCHARGE = 0.6;
/** A case's wall and lid thickness, mm: a printed case's usual 1.6 mm. */
export const CASE_WALL_MM = 1.6;
/**
 * The share of its in-case air (fanInCaseCfm) a fan really moves through this case: 1, or less where the far vent is
 * too small for it. The far vent resists as a sharp-edged slot, its pressure ½ρ(Q / (Cd·A))² with A its width times
 * the case's inside height. On its curve, a line from free air at no pressure to no flow at its most pressure, the fan
 * makes half its most pressure when it moves its in-case air; where the vent takes more, the fan settles where the
 * two curves meet. The far vent stands for the whole case: the air layer over the board is a flat slice, where air
 * can't go over parts, so its narrow gaps would overstate the case's push-back.
 */
export function fanShareOf(d: Device): number {
  if (!d.fan) return 1;
  const farVent = ventAwayFromFan(d, d.fan);
  if (!farVent) throw new Error('A fan needs a vent at the far end of the case for its air.');
  const flowM3s = fanInCaseCfm(d.fan.sizeMm) * CFM_TO_M3_PER_S;
  const ventM2 = farVent.openMm * insideHeightMm(d) * 1e-6;
  const ventTakesPa = 0.5 * AIR_KG_PER_M3 * (flowM3s / (VENT_DISCHARGE * ventM2)) ** 2;
  const mostPa = fanMostPa(d.fan.sizeMm), w = FAN_WORKING_SHARE;
  if (ventTakesPa <= (1 - w) * mostPa) return 1;
  // ventTakesPa · s² = mostPa · (1 − w · s), for the share s of its in-case air the fan really moves.
  return (-w * mostPa + Math.sqrt(w * w * mostPa * mostPa + 4 * ventTakesPa * mostPa)) / (2 * ventTakesPa);
}
/** The case's inside height, mm: the height its air and its vent slots span. */
const insideHeightMm = (d: Device) => caseOutsideMm(d).heightMm - 2 * CASE_WALL_MM;
/**
 * The air solve's openings carry air at most this many times faster at one end than the other before its lattice
 * breaks down, so a fan's vent opens no wider than this times the far vent.
 */
const VENT_WIDTH_RATIO_MOST = 2;

/** The vent at the end of the case away from this fan. */
const ventAwayFromFan = (d: Device, fan: Fan) => (fan.onVent === 'inlet' ? d.outlet : d.inlet);

/** True when the air goes through the case from the right end to the left: a fan pulls it out of the left or pushes it into the right. */
export const airEntersRight = (d: Device) => !!d.fan && (d.fan.onVent === 'inlet') === (d.fan.blows === 'out');

/**
 * The device with this fan (null: none). The fan's vent opens to its frame size (no more than twice the far vent's
 * width); the other end keeps its vent, or gets a few vents for the air to leave or come in by. The air solve is a
 * layer over the board: the air the fan really moves through this case (fanShareOf), spread over the case's inside
 * height, enters across the entry vent at the speed that carries it.
 */
export function withFan(d: Device, fan: Fan | null): Device {
  // The vent at the end without a fan is as the venting pick left it: the fan's end goes back to it when the fan moves
  // or comes off.
  const plainVent = d.fan ? ventAwayFromFan(d, d.fan) : null;
  if (!fan) return d.fan ? { ...d, fan: null, inlet: plainVent, outlet: plainVent, inletMps: NATURAL_DRAFT_MPS } : d;
  const fanVentNow = plainVent ?? (fan.onVent === 'inlet' ? d.inlet : d.outlet);
  const otherVent = plainVent ?? ventAwayFromFan(d, fan) ?? centeredVent(d, FEW_VENTS_SHARE * insideWidthMm(d));
  const fanOpenMm = Math.min(Math.max(fan.sizeMm, fanVentNow?.openMm ?? 0), widestVentMm(d), VENT_WIDTH_RATIO_MOST * otherVent.openMm);
  const fanVent = centeredVent(d, fanOpenMm);
  const [inlet, outlet] = fan.onVent === 'inlet' ? [fanVent, otherVent] : [otherVent, fanVent];
  const next = { ...d, fan, inlet, outlet };
  const entryMm = airEntersRight(next) ? outlet.openMm : inlet.openMm;
  // The air the fan really moves, spread over the case's inside height, enters across the entry vent's width.
  const flowM3s = fanInCaseCfm(fan.sizeMm) * CFM_TO_M3_PER_S * fanShareOf(next);
  return { ...next, inletMps: flowM3s / (insideHeightMm(next) * 1e-3 * entryMm * 1e-3) };
}

/** True when the trace's copper is taken to sit over an inner ground layer at an assumed depth (four layers or more). */
export const groundGapAssumed = (d: Device) => d.board.copperLayers >= 4;

/** Where the device stands: indoors in still room air, or outside on a hot day in the sun. */
export type Setting = 'indoors' | 'outdoors';
export const SETTING_LABEL: Record<Setting, string> = { indoors: 'Indoors, still air', outdoors: 'Outside in the sun' };
/** Outside on a hot day: the air, °C, and clear midday sun, W/m². */
const OUTDOORS = { airC: 35, sunWm2: 800 };
const INDOORS = { airC: 25, sunWm2: 0 };
export const settingOf = (d: Device): Setting => ((d.sunWm2 ?? 0) > 0 ? 'outdoors' : 'indoors');
export const withSetting = (d: Device, setting: Setting): Device => ({ ...d, ...(setting === 'outdoors' ? OUTDOORS : INDOORS) });

/**
 * The case's skin passes heat to still room air at about this rate, W/m²K: natural convection (about 5) and radiation
 * from a plastic surface near room temperature (about 5).
 */
const CASE_SKIN_W_PER_M2K = 10;
/** A printed case in a mid color takes in about this share of the sunlight on it. */
const SUN_ABSORBED = 0.6;

/** The case's outside size, mm: the person's own case, or the bench's box round the board. */
export function caseOutsideMm(d: Device): { lengthMm: number; widthMm: number; heightMm: number } {
  if (d.enclosure) return { lengthMm: d.enclosure.lengthMm, widthMm: d.enclosure.widthMm, heightMm: d.enclosure.heightMm };
  return { lengthMm: d.board.lengthMm + 2 * d.caseMarginMm, widthMm: insideWidthMm(d), heightMm: benchCaseHeightMm(d) };
}

/** Air's heat capacity per volume, J/m³K (1.2 kg/m³ times 1005 J/kgK). */
const AIR_HEAT_PER_M3K = 1.2 * 1005;

/**
 * The air inside the case before the board's own heat moves through it, °C. The sun's heat on the top comes in through
 * the skin; it leaves through the skin and, vented, with the air going out the vents. A sealed case's board heat has
 * to leave through the skin too, so it warms the air it sits in (vented, the air solve carries the board's heat out).
 * A rough, lumped figure: one temperature for all the air inside.
 */
export function caseAirC(d: Device): number {
  const c = caseOutsideMm(d);
  const skinM2 = 2 * (c.lengthMm * c.widthMm + c.lengthMm * c.heightMm + c.widthMm * c.heightMm) * 1e-6;
  const sunW = (d.sunWm2 ?? 0) * SUN_ABSORBED * c.lengthMm * c.widthMm * 1e-6;
  const sealed = ventingOf(d) === 'sealed';
  const boardW = sealed ? d.parts.reduce((sum, p) => sum + p.watts, 0) : 0;
  // Air through the narrower vent, over the air layer the air solve works in, carries heat out at this rate, W/K.
  const ventWPerK = sealed ? 0 : AIR_HEAT_PER_M3K * d.inletMps * Math.min(d.inlet!.openMm, d.outlet!.openMm) * AIR_LAYER_MM * 1e-6;
  return d.airC + (sunW + boardW) / (CASE_SKIN_W_PER_M2K * skinM2 + ventWPerK);
}

/** Longest package name a part keeps (a board file's library and footprint name), so a saved scene reloads. */
export const MAX_PACKAGE_NAME = 200;
/** Most pads an antenna footprint can have and still be solved; the scene file holds no more. */
export const MAX_ANTENNA_PADS = 64;

/** Which outer copper a pad is on: the front, the back, or both (a through-hole pad). */
export type CopperSide = 'front' | 'back' | 'both';

/** An imported board's antenna footprint in bench mm: the box round its copper and pads, and its pads as the file wires them. */
export interface OwnAntenna {
  ref: string;
  label: string;
  /** The footprint's library or package name, as the file gives it (RF_Antenna:Texas_SWRA117D_2.4GHz_Right). */
  footprint: string;
  x0Mm: number; y0Mm: number; x1Mm: number; y1Mm: number;
  pads: Array<{ name: string; net: string; xMm: number; yMm: number; wMm: number; hMm: number; angleRad: number; round: boolean; side: CopperSide }>;
  /** Why the full solve of this antenna can't run from the file the board came from, or null when it can. */
  unsolvableBecause: string | null;
}

/** Per side of the patch (left/right face its radiating edges), a gap that overrides gapMm and a reach that overrides
 *  reachMm; null = no copper on that side. Set from a real board's zones (pour_import.ts). */
export type PourSides = Record<'left' | 'right' | 'bottom' | 'top', { gapMm: number; reachMm: number } | null>;

/** A small wireless sensor board: a 2.4 GHz patch at one end, a radio chip and a regulator, a coin cell. */
export function demoDevice(): Device {
  return {
    board: { lengthMm: 90, widthMm: 56, thicknessMm: 1.6, copperLayers: 2 },
    parts: [
      { id: 'mcu', kind: 'chip', label: 'Radio chip', xMm: 44, yMm: 22, wMm: 9, dMm: 9, heightMm: 1.2, watts: 0.6 },
      { id: 'reg', kind: 'regulator', label: 'Regulator', xMm: 60, yMm: 34, wMm: 6, dMm: 5, heightMm: 2.5, watts: 0.9 },
      { id: 'bat', kind: 'battery', label: 'Battery', xMm: 66, yMm: 8, wMm: 20, dMm: 20, heightMm: 6, watts: 0 },
      { id: 'usb', kind: 'connector', label: 'USB', xMm: 82, yMm: 36, wMm: 8, dMm: 9, heightMm: 3.2, watts: 0 },
    ],
    antenna: { lMm: 29.0, wMm: 38.0, hMm: 1.6, epsR: 4.4, tanDelta: 0.02, feedXMm: 8.1, feedYMm: 0, xMm: 4, yMm: 9 },
    caseMarginMm: BENCH_CASE_MARGIN_MM,
    inlet: { yMm: 28, openMm: 20 },
    // Below the USB connector (y 36-45), so the port's hole and the vent stay apart on the end wall.
    outlet: { yMm: 24, openMm: 20 },
    inletMps: 0.3,
    screws: [{ xMm: 4, yMm: 4 }, { xMm: 86, yMm: 4 }, { xMm: 4, yMm: 52 }, { xMm: 86, yMm: 52 }],
    press: null,
    airC: 25,
    traces: demoTraces(),
  };
}

/** Parts taller than this stand in the air layer the 2D flow models. */
export const BLOCKS_AIR_MM = 2;
/**
 * Depth of the air layer the 2D flow stands for, mm: the case walls rise about 9 mm over the board's top face
 * (scene3d.tsx draws them so). The heat the air picks up spreads through this depth.
 */
export const AIR_LAYER_MM = 9;
/**
 * The air grid spans the case's length in about this many cells, whatever the board's grid: a case-sized flow settles
 * in a set number of lattice steps per cell it crosses, so the demo case's 2 mm cells settle a wake behind a moved part
 * about eight times sooner than 1 mm cells (half the cells to cross, a quarter of the cells per step), and still
 * resolve a part a few mm across. A small board gets finer cells, so its narrow gaps between parts stay open.
 */
export const AIR_CELLS_ALONG = 51;
/** The air grid's coarsest cell, mm (a big board keeps parts resolved at the cost of more cells). */
export const AIR_CELL_MAX_MM = 2;
/** The finest the air grid goes when a coarser one breaks down, mm. */
export const AIR_CELL_MIN_MM = 0.5;
/** Air cell size for a device, mm. */
export function airCellMm(d: Device): number {
  return Math.min(AIR_CELL_MAX_MM, (d.board.lengthMm + 2 * d.caseMarginMm) / AIR_CELLS_ALONG);
}
/** Film coefficient of the board's underside, W/(m²·K): still air in the case below the board. */
const H_UNDERSIDE = 6;
/** Lattice inlet speed used for every real inlet speed (results scale with it). */
const U_LATTICE = 0.08;
/**
 * The lattice speed is halved, down to this, when the flow breaks down: a narrow gap the air must squeeze through
 * (a USB plug a couple of millimeters from the vent in a snug case) speeds it past what the lattice can carry. Slower
 * lattice air settles in more steps but keeps every gap's speed in range.
 */
const U_LATTICE_LEAST = 0.02;

export interface DeviceFields {
  /** Board grid (1 mm cells by default): temperature °C, deflection mm, strain µε. */
  board: { nx: number; ny: number; dMm: number; tempC: Float32Array; deflectMm: Float64Array; strainMicro: Float32Array };
  /** Case grid: air speed m/s and its x, y components (lattice units, for drawing directions). */
  /** uIn: the lattice inlet speed the air's ux and uy are in, so lattice speed × inletMps / uIn is m/s. */
  air: { nx: number; ny: number; dMm: number; originMm: [number, number]; uIn: number; speed: Float32Array; ux: Float32Array; uy: Float32Array; solid: Uint8Array; tempC: Float32Array };
  antenna: PatchModel;
}

export interface DeviceReadings {
  partTempC: Record<string, number>;
  /** The air inside the case before the board's own heat moves through it, °C: the room, plus sun and, sealed, the board. */
  caseAirC: number;
  hottest: { c: number; xMm: number; yMm: number };
  maxStrainMicro: number;
  maxDeflectMm: number;
  /** The fastest air in the case, m/s; with a fan, no more than it can push (see airPeakAtFanLimit). */
  airPeakMps: number;
  /**
   * True when the air solve put air faster than the fan can push anywhere, so airPeakMps is the fan's limit: the
   * solve's flat slice squeezes air through gaps beside parts that real air would also go over.
   */
  airPeakAtFanLimit: boolean;
  /** Peak strain along each named trace, µε. */
  traceStrainMicro: Record<string, number>;
}

/** Radius of a screw head and washer holding the board (M2.5/M3 pan head, about 5 mm across), mm. */
export const SCREW_HEAD_MM = 2.5;
/** Ring around a screw head left out of strain readings, mm: a fixed width (not one grid cell), so the readings
 *  settle as the grid is refined instead of creeping toward the clamp's edge. */
export const SUPPORT_RING_MM = 2;
/** Contact pad of a thumb pressing the board, mm across. */
export const THUMB_MM = 10;

/** Calls f with every node index within rMm of (xMm, yMm) on an nx by ny grid of dMm cells; at least the nearest node. */
function forDisk(nx: number, ny: number, dMm: number, xMm: number, yMm: number, rMm: number, f: (k: number) => void): void {
  const i0 = Math.round(xMm / dMm), j0 = Math.round(yMm / dMm), n = Math.ceil(rMm / dMm);
  let any = false;
  for (let j = j0 - n; j <= j0 + n; j++) for (let i = i0 - n; i <= i0 + n; i++) {
    if (i < 0 || j < 0 || i >= nx || j >= ny || Math.hypot(i * dMm - xMm, j * dMm - yMm) > rMm) continue;
    f(j * nx + i); any = true;
  }
  if (!any && i0 >= 0 && j0 >= 0 && i0 < nx && j0 < ny) f(j0 * nx + i0);
}

export class DeviceSim {
  device: Device;
  private dMm: number;
  private thermal!: { board: ThermalBoard; grid: ThermalGrid };
  private flow!: FlowState;
  private airHeat!: AirHeatState;
  /** True when the air solve runs end for end (air entering at the right): see resetFlow. */
  private mirrored = false;
  /** Air cell size in use, mm: airCellMm(device), halved if the flow ever breaks down on it. */
  private airCell = 2;
  /** Lattice inlet speed in use: U_LATTICE, halved if the flow ever breaks down at it (see tick). */
  private uLattice = U_LATTICE;
  /** True once the flow broke down at the slowest lattice and the finest cells: the board is cooled as in still air until the device changes. */
  private flowGaveUp = false;
  private plate!: Plate;
  private deflect!: Float64Array;
  private strain!: Float32Array;
  private antennaModel!: PatchModel;
  private flexDirty = true;

  constructor(device: Device, dMm = 1) {
    this.device = device;
    this.dMm = dMm;
    this.rebuild();
  }

  /** Replace the device; work is redone lazily, warm-started where the grid is unchanged. */
  set(device: Device): void {
    const old = this.device;
    this.device = device;
    const sameBoard = old.board.lengthMm === device.board.lengthMm && old.board.widthMm === device.board.widthMm && old.caseMarginMm === device.caseMarginMm;
    if (!sameBoard) { this.rebuild(); return; }
    this.thermal.board.sheetConductanceWPerK = sheetConductance(device.board.thicknessMm, device.board.copperLayers);
    this.thermal.board.airC = caseAirC(device);
    // A sealed case's air is never swept, so it starts again at the new inside temperature.
    if (caseAirC(old) !== caseAirC(device)) this.resetFlow(true);
    if (JSON.stringify([old.traces, old.parts, old.antenna]) !== JSON.stringify([device.traces, device.parts, device.antenna])) this.thermal.board.extraG = this.traceG();
    if (JSON.stringify([old.parts, old.inlet, old.outlet, old.inletMps, airEntersRight(old)]) !== JSON.stringify([device.parts, device.inlet, device.outlet, device.inletMps, airEntersRight(device)])) {
      // A move can open the gap that made the air grid refine: start again from the case's own cell size. A slowed
      // lattice stays slow through a part's drag (the gap is likely still there), and goes back up when the vents change.
      const cellBefore = this.airCell, speedBefore = this.uLattice;
      if (this.airCell !== airCellMm(device)) { this.airCell = airCellMm(device); this.airOfKey = ''; }
      if (JSON.stringify([old.inlet, old.outlet, old.inletMps]) !== JSON.stringify([device.inlet, device.outlet, device.inletMps])) this.uLattice = U_LATTICE;
      this.flowGaveUp = false;
      // Air turned round, or on a new lattice, starts from rest: the old flow runs the wrong way or at the wrong scale.
      this.resetFlow(airEntersRight(old) === airEntersRight(device) && cellBefore === this.airCell && speedBefore === this.uLattice);
    }
    if (JSON.stringify([old.screws, old.press, old.board]) !== JSON.stringify([device.screws, device.press, device.board])) this.flexDirty = true;
    this.antennaModel = patchModel(device.antenna);
  }

  private rebuild(): void {
    const d = this.device;
    const board: ThermalBoard = { lengthMm: d.board.lengthMm, widthMm: d.board.widthMm, sheetConductanceWPerK: sheetConductance(d.board.thicknessMm, d.board.copperLayers), airC: caseAirC(d) };
    this.thermal = { board, grid: emptyGrid(board, this.dMm) };
    board.extraG = this.traceG();
    this.airCell = airCellMm(d);
    this.uLattice = U_LATTICE;
    this.flowGaveUp = false;
    this.resetFlow(false);
    this.flexDirty = true;
    this.deflect = new Float64Array(this.thermal.grid.nx * this.thermal.grid.ny);
    this.strain = new Float32Array(this.deflect.length);
    this.flexKey = '';
    this.antennaModel = patchModel(d.antenna);
  }

  private traceG(): Float32Array | undefined {
    const g = this.thermal.grid;
    return traceConductance(this.device, g.nx, g.ny, g.dMm);
  }

  private resetFlow(keepVelocities: boolean): void {
    const d = this.device;
    const a = this.airCell;
    const nx = Math.round((d.board.lengthMm + 2 * d.caseMarginMm) / a);
    const ny = Math.round(insideWidthMm(d) / a);
    const cell = (mm: number) => Math.round((mm + d.caseMarginMm) / a);
    const opening = (v: Device['inlet']): [number, number] => (v ? [Math.max(1, cell(v.yMm - v.openMm / 2)), Math.min(ny - 1, cell(v.yMm + v.openMm / 2))] : [0, 0]);
    // The air solve always takes air in at its left wall. Air going right to left is solved mirrored end for end: the
    // right vent becomes its inlet, and each part sits at the board's length less its far edge.
    this.mirrored = airEntersRight(d);
    const [entry, exit] = this.mirrored ? [d.outlet, d.inlet] : [d.inlet, d.outlet];
    const setup = boxSetup(nx, ny, a, opening(entry), opening(exit), d.inlet && d.outlet ? this.uLattice : 0, 0.53);
    // Parts block the air only over the board: one that overhangs the edge (an edge-mount connector) must not seal a vent,
    // because the gap between board and case wall is where the air goes round.
    const clipX = (mm: number) => Math.min(Math.max(mm, 0), d.board.lengthMm), clipY = (mm: number) => Math.min(Math.max(mm, 0), d.board.widthMm);
    const solveX = (mm: number) => (this.mirrored ? d.board.lengthMm - mm : mm);
    for (const p of d.parts) {
      if (p.heightMm < BLOCKS_AIR_MM) continue;
      const [x0, x1] = [solveX(p.xMm), solveX(p.xMm + p.wMm)].sort((m, n) => m - n);
      addSolid(setup, cell(clipX(x0)), cell(clipY(p.yMm)), cell(clipX(x1)), cell(clipY(p.yMm + p.dMm)));
    }
    // A vent cell with a part just inside it is shut by that part.
    for (const [j0, j1, i, inner] of [[...setup.inlet, 0, 1], [...setup.outlet, nx - 1, nx - 2]]) for (let j = j0; j < j1; j++) if (setup.solid[j * nx + inner]) setup.solid[j * nx + i] = 1;
    const prev = keepVelocities ? this.flow : null;
    this.flow = startFlow(setup);
    this.airHeat = startAirHeat({ nx, ny, dM: a * 1e-3, layerM: AIR_LAYER_MM * 1e-3, solid: setup.solid, inlet: setup.inlet, outlet: setup.outlet }, caseAirC(d), keepVelocities ? this.airHeat : null);
    if (prev && prev.f.length === this.flow.f.length) {
      // Keep the settled flow where the cell is still open air: a vent change re-settles in a few hundred steps, not thousands.
      for (let k = 0; k < setup.solid.length; k++) if (!setup.solid[k] && !prev.setup.solid[k]) for (let q = 0; q < 9; q++) this.flow.f[k * 9 + q] = prev.f[k * 9 + q];
    }
  }

  /** A bend solve in progress, run a slice per tick so the page keeps drawing. */
  private flexJob: FlexJob | null = null;

  /**
   * Run a slice of work: some flow steps, heat sweeps fed by the current air, and the flex solve when it changed.
   * flexBudgetMs caps the time the bend solve may take in this tick; the board bends in over the next frames.
   */
  tick(flowSteps = 20, heatSweeps = 30, flexBudgetMs = Infinity): void {
    const d = this.device;
    const moving = !!(d.inlet && d.outlet && d.inletMps > 0) && !this.flowGaveUp;
    if (moving) {
      stepFlow(this.flow, flowSteps);
      // A gap a few cells wide that the air must all squeeze through (a part across the vent) can outrun what the
      // lattice can carry, and the flow breaks down. Then slow the lattice (down to U_LATTICE_LEAST), or after that
      // halve the cells (down to AIR_CELL_MIN_MM), and start over.
      if (!this.flowFinite()) {
        if (this.uLattice / 2 >= U_LATTICE_LEAST) this.uLattice /= 2;
        else if (this.airCell / 2 >= AIR_CELL_MIN_MM) { this.airCell /= 2; this.airOfKey = ''; }
        else this.flowGaveUp = true;
        this.resetFlow(false);
        if (!this.flowGaveUp) stepFlow(this.flow, flowSteps);
      }
    }
    // If even the finest cells cannot carry it, the board is cooled as in still air rather than by a broken flow.
    const flowing = moving && !this.flowGaveUp && this.flowFinite();
    const h = this.filmMap(flowing, heatSweeps);
    const sources: HeatSource[] = d.parts.filter((p) => p.watts > 0).map((p) => ({ xMm: p.xMm, yMm: p.yMm, wMm: p.wMm, hMm: p.dMm, watts: p.watts }));
    relax(this.thermal.grid, this.thermal.board, sources, h, heatSweeps);
    if (this.flexDirty) { this.solveFlex(); this.flexDirty = false; }
    if (this.flexJob) {
      const done = this.flexJob.run(flexBudgetMs);
      this.deflect = this.flexJob.deflectMm();
      this.strain = surfaceStrain(this.plate, this.deflect);
      // Under a screw head the board is clamped, not bent: its surface strain there is not a reading of the design.
      for (const sc of this.device.screws) forDisk(this.plate.nx, this.plate.ny, this.dMm, sc.xMm, sc.yMm, SCREW_HEAD_MM + SUPPORT_RING_MM, (k) => { this.strain[k] = 0; });
      if (done) this.flexJob = null;
    }
  }

  /**
   * Film coefficient per board cell, both faces (forced air on top where the flow reaches, still air below), and the
   * air each cell sees: with air moving, the top face sees the air layer's own temperature, which this sweeps forward
   * airSweeps times from the board as it is; the underside sees the room. Still air: the room on both faces.
   */
  private filmMap(moving: boolean, airSweeps: number): Float32Array {
    const d = this.device, g = this.thermal.grid, a = this.flow.setup;
    const speed = moving ? speedMps(this.flow, d.inletMps) : null;
    const out = new Float32Array(g.nx * g.ny);
    // The air cell over each board cell (the air grid is coarser and starts at the case wall).
    const airOf = this.airCellOfBoard();
    const n = a.nx * a.ny, cellArea = (g.dMm * 1e-3) ** 2;
    const boardG = new Float32Array(n), boardGT = new Float32Array(n), tops = new Float32Array(g.nx * g.ny);
    for (let k = 0; k < g.nx * g.ny; k++) {
      const ka = airOf[k], top = airFilmCoefficient(speed ? speed[ka] : 0, d.board.lengthMm);
      out[k] = top + H_UNDERSIDE;
      tops[k] = top;
      boardG[ka] += top * cellArea; boardGT[ka] += top * cellArea * g.t[k];
    }
    // Still air (or a flow that broke down for now): the board sees the case's air, and so does the drawn air layer.
    if (!speed) { this.thermal.board.ambientC = undefined; this.airHeat.t.fill(caseAirC(d)); return out; }
    const scale = d.inletMps / a.uIn;
    const ux = new Float32Array(n), uy = new Float32Array(n);
    for (let k = 0; k < n; k++) { ux[k] = this.flow.ux[k] * scale; uy[k] = this.flow.uy[k] * scale; }
    // Air comes in at the room's temperature, warmed by the sun on the case.
    const insideC = caseAirC(d);
    sweepAirHeat(this.airHeat, ux, uy, boardG, boardGT, insideC, airSweeps);
    const amb = (this.thermal.board.ambientC ??= new Float32Array(g.nx * g.ny));
    for (let k = 0; k < g.nx * g.ny; k++) {
      const top = tops[k];
      amb[k] = (top * this.airHeat.t[airOf[k]] + H_UNDERSIDE * insideC) / (top + H_UNDERSIDE);
    }
    return out;
  }

  private flowFinite(): boolean {
    const u = this.flow.ux;
    for (let k = 0; k < u.length; k++) if (!Number.isFinite(u[k])) return false;
    return true;
  }

  private airOfKey = '';
  private airOf = new Int32Array(0);
  private airCellOfBoard(): Int32Array {
    const d = this.device, g = this.thermal.grid, a = this.flow.setup;
    const key = `${g.nx},${g.ny},${g.dMm},${a.nx},${a.ny},${d.caseMarginMm},${this.mirrored}`;
    if (key !== this.airOfKey) {
      this.airOfKey = key;
      this.airOf = new Int32Array(g.nx * g.ny);
      for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
        const iaUnmirrored = Math.min(a.nx - 1, Math.floor(((i + 0.5) * g.dMm + d.caseMarginMm) / a.dMm));
        const ia = this.mirrored ? a.nx - 1 - iaUnmirrored : iaUnmirrored;
        const ja = Math.min(a.ny - 1, Math.floor(((j + 0.5) * g.dMm + d.caseMarginMm) / a.dMm));
        this.airOf[j * g.nx + i] = ja * a.nx + ia;
      }
    }
    return this.airOf;
  }

  /** The last flex solve's setup (everything but the force) and the force it was solved at. */
  private flexKey = '';
  private flexAtN = 0;

  /** Solve the bend afresh, warm-started from the last answer: after a drag, or to finish a first solve that stopped short. */
  refineFlex(): void {
    this.flexKey = '';
    this.flexDirty = true;
  }

  private solveFlex(): void {
    const d = this.device, g = this.thermal.grid;
    // Plate bending is linear in the load: a press that only changes force scales the last answer.
    const key = d.press ? JSON.stringify([g.nx, g.ny, d.board.thicknessMm, d.screws, Math.round(d.press.xMm / this.dMm), Math.round(d.press.yMm / this.dMm), d.press.by ?? '']) : '';
    if (d.press && key === this.flexKey && this.flexAtN > 0 && !this.flexJob) {
      const k = d.press.newtons / this.flexAtN;
      if (k !== 1) {
        for (let i = 0; i < this.deflect.length; i++) this.deflect[i] *= k;
        for (let i = 0; i < this.strain.length; i++) this.strain[i] *= k;
        this.flexAtN = d.press.newtons;
      }
      return;
    }
    this.flexKey = key;
    this.flexAtN = d.press?.newtons ?? 0;
    // A screw holds the board over its head's footprint, not at a point: every node within SCREW_HEAD_MM of its axis
    // (at least the nearest one). A point support would put a strain spike there that grows as the grid gets finer.
    const pinned = new Uint8Array(g.nx * g.ny);
    for (const s of d.screws) forDisk(g.nx, g.ny, this.dMm, s.xMm, s.yMm, SCREW_HEAD_MM, (k) => { pinned[k] = 1; });
    // A thicker board is stiffer (bending stiffness goes as h^3): carry the old bend over scaled, so the warm start
    // does not read the old, bigger bend through the new thickness (strain would jump up before it settles down).
    const hOld = this.plate?.hMm, hNew = d.board.thicknessMm;
    if (hOld && hOld !== hNew) { const k = (hOld / hNew) ** 3; for (let i = 0; i < this.deflect.length; i++) this.deflect[i] *= k; }
    this.plate = { nx: g.nx, ny: g.ny, dMm: this.dMm, hMm: d.board.thicknessMm, ...FR4_PLATE, pinned };
    const p = new Float64Array(g.nx * g.ny);
    if (d.press) {
      // A thumb loads a pad about THUMB_MM across, not a point (a point load's strain also grows without bound
      // as the grid is refined): the force is shared evenly over the nodes under it.
      // A cable pushing on the USB connector loads the connector's whole footprint (its shell is soldered down there).
      const under: number[] = [];
      const port = d.press.by === 'usb' ? d.parts.find((q) => q.id === 'usb') : undefined;
      if (port) {
        for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
          const x = i * this.dMm, y = j * this.dMm;
          if (x >= port.xMm && x <= port.xMm + port.wMm && y >= port.yMm && y <= port.yMm + port.dMm) under.push(j * g.nx + i);
        }
      }
      if (!under.length) forDisk(g.nx, g.ny, this.dMm, d.press.xMm, d.press.yMm, THUMB_MM / 2, (k) => under.push(k));
      for (const k of under) p[k] = d.press.newtons / under.length / (this.dMm * 1e-3) ** 2;
    }
    // CG on the plate's biharmonic needs iterations growing with the square of the grid's long side: a cap fixed for
    // the demo board left bigger boards (or finer grids) at half their bend while reporting done.
    if (d.press) this.flexJob = startFlex(this.plate, p, this.deflect, 1e-7, Math.max(3000, Math.ceil(0.5 * Math.max(g.nx, g.ny) ** 2)));
    else { this.flexJob = null; this.deflect = new Float64Array(g.nx * g.ny); this.strain = new Float32Array(g.nx * g.ny); }
  }

  fields(): DeviceFields {
    const g = this.thermal.grid, f = this.flow, d = this.device;
    const { nx, ny } = f.setup;
    // A mirrored solve is turned back end for end for drawing, its air going the other way.
    const drawn = <T extends Float32Array | Uint8Array>(v: T, sign = 1): T => {
      if (!this.mirrored) return v;
      const out = v.slice() as T;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = sign * v[j * nx + nx - 1 - i];
      return out;
    };
    return {
      board: { nx: g.nx, ny: g.ny, dMm: g.dMm, tempC: g.t, deflectMm: this.deflect, strainMicro: this.strain },
      air: { nx, ny, dMm: f.setup.dMm, originMm: [-d.caseMarginMm, -d.caseMarginMm], uIn: f.setup.uIn, speed: drawn(d.inlet && d.outlet ? speedMps(f, d.inletMps) : new Float32Array(f.ux.length)), ux: drawn(f.ux, -1), uy: drawn(f.uy), solid: drawn(f.setup.solid), tempC: drawn(this.airHeat.t) },
      antenna: this.antennaModel,
    };
  }

  readings(): DeviceReadings {
    const g = this.thermal.grid;
    const partTempC: Record<string, number> = {};
    for (const p of this.device.parts) {
      let max = -Infinity;
      for (let j = Math.floor(p.yMm / g.dMm); j < Math.ceil((p.yMm + p.dMm) / g.dMm); j++)
        for (let i = Math.floor(p.xMm / g.dMm); i < Math.ceil((p.xMm + p.wMm) / g.dMm); i++)
          if (i >= 0 && j >= 0 && i < g.nx && j < g.ny) max = Math.max(max, g.t[j * g.nx + i]);
      partTempC[p.id] = max;
    }
    let maxStrainMicro = 0, maxDeflectMm = 0;
    for (let k = 0; k < this.strain.length; k++) { maxStrainMicro = Math.max(maxStrainMicro, this.strain[k]); maxDeflectMm = Math.max(maxDeflectMm, Math.abs(this.deflect[k])); }
    const air = this.device.inlet && this.device.outlet ? speedMps(this.flow, this.device.inletMps) : new Float32Array(1);
    const airPeak = peakFinite(air), fanLimitMps = this.device.fan ? fanFastestMps(this.device.fan.sizeMm) : Infinity;
    return { partTempC, caseAirC: caseAirC(this.device), hottest: hottest(g), maxStrainMicro, maxDeflectMm, airPeakMps: Math.min(airPeak, fanLimitMps), airPeakAtFanLimit: airPeak > fanLimitMps, traceStrainMicro: traceStrain(this.device, this.strain, g.nx, g.ny, g.dMm) };
  }
}

/** The largest finite value (0 if none): a flow that broke down must not print NaN, and a loop avoids spreading a big array into Math.max. */
function peakFinite(v: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i]) && v[i] > m) m = v[i];
  return m;
}
