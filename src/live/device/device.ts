/**
 * The device on screen: a board in a case, its parts, a patch antenna on the
 * board, vents, screws and an optional press. DeviceSim keeps every physics
 * on it live: air through the case sets how fast each patch of board sheds
 * heat; the parts' watts spread through the board; a press bends the board
 * between its screws; the antenna's estimate follows its shape. Each tick runs
 * a slice of work, so the scene keeps drawing while answers settle.
 */
import { addSolid, boxSetup, speedMps, startFlow, stepFlow, type FlowSetup, type FlowState, type PressureCell, type VelocityCell } from '../physics/airflow';
import { boundaryHeatOutW, startAirHeat, sweepAirHeat, type AirHeatState } from '../physics/air_heat';
import { demoTraces, traceConductance, traceStrain, type Trace } from './traces';
import { airFilmCoefficient, emptyGrid, forcedPlateFilm, hottest, relax, relaxTimeConstantSweeps, sheetConductance, stillPlateConstants, stillPlateFilmCoefficients, type HeatSource, type ThermalBoard, type ThermalGrid } from '../physics/thermal';
import { FR4_PLATE, startFlex, surfaceStrain, type FlexJob, type Plate } from '../physics/flex';
import { patchModel, type PatchGeometry, type PatchModel } from '../patch_estimate';
import type { Cite } from './catalog';
import { AIR_LAYER_MM, airCellForOpenings, BENCH_FLOOR_BELOW_BOARD_MM, CASE_WALL_GUESS_MM, meshRegistry, SIDE_WORD, sliceEnclosure, type CaseOpening, type CaseWall, type EnclosureSlice } from './enclosure';
import type * as THREE from 'three';

export type { CaseOpening, CaseWall };
export { AIR_LAYER_MM, BENCH_FLOOR_BELOW_BOARD_MM, CASE_WALL_GUESS_MM };

/** Where the board sits: open room air, the person's own imported case, or the labeled starter box. */
export type Surroundings = 'open_air' | 'starter_box' | 'own_case';

export const SURROUNDINGS_LABEL: Record<Surroundings, string> = {
  open_air: 'Open air',
  own_case: 'Your case',
  starter_box: 'Starter box',
};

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
  /** Height above the board, mm (tall parts block the air); below it, for a part on its underside. */
  heightMm: number;
  watts: number;
  /**
   * True for a part on the board's underside (its file puts it on the back copper). Its heat goes into the board as a
   * top part's does, but it stands below the board, out of the air layer over the board's top the air view reads.
   * Absent: on top.
   */
  underside?: true;
  /** A part from the curated library (catalog.ts): its specs, sources and power come from there. */
  catalogId?: string;
  /** A catalog radio's mode (sending, listening), which sets its current. */
  mode?: string;
  /** The package or footprint name the board file gave, for asking someone the part's real power. */
  pkg?: string;
  /**
   * Its footprint where the board file put it, on its own pads in the board's copper (absent for a part not read from a
   * board file, or saved before 0.3.1 kept it). The bench draws the part from those pads, moved along with it; the
   * physics never reads this.
   */
  importedFootprint?: { xMm: number; yMm: number; wMm: number; dMm: number };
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
  /** Air speed through the starter box's vent the air comes in by, m/s (the inlet, or the outlet when a fan turns the
   *  air round; a vent alone about 0.3; a fan sets it from the air it moves, see withFan). A fan set in open air or your
   *  case stores its own speed there; the solves outside the starter box take their speed from airSpeedInMps, so a
   *  value carried from other surroundings is never used. */
  inletMps: number;
  /** Where screws hold the board. guessed: the board file has no mounting holes, so the import put one in each corner;
   *  the physics holds the board there all the same, but nothing is drawn through the board. */
  screws: Array<{ xMm: number; yMm: number; guessed?: true }>;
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
  /** The person's own case, from a solid they dropped that fits round the board. Its shape is in meshRegistry under its
   *  meshId. In own_case it is drawn round the board and the air solve reads its walls and openings from a slice of that
   *  shape; in starter_box it only sizes the box (its inside sets caseMarginMm); in open_air it is kept, so it can be
   *  picked again, but neither drawn nor solved. Null or absent = none. */
  enclosure?: Enclosure | null;
  /** What surrounds the board for airflow and heat. Absent on 0.3.0 scene files, read as starter_box. */
  surroundings?: Surroundings;
}

/** An imported case's outside size, mm, as drawn round the board (length along the board's length). sample: the case
 *  made for the up-front demo board (demo_board.ts), not one the person brought. */
export interface Enclosure { meshId: string; label: string; lengthMm: number; widthMm: number; heightMm: number; sample?: true }

/** Whether the board sits in, or keeps, the demo's sample case rather than a case of the person's own. */
export const isSampleCase = (d: Pick<Device, 'enclosure'>): boolean => d.enclosure?.sample === true;
/** What the Case bar calls the case the board sits in: the demo's sample case, or the person's own. */
export const ownCaseLabel = (d: Pick<Device, 'enclosure'>): string => (isSampleCase(d) ? 'Sample case' : SURROUNDINGS_LABEL.own_case);
/** The label for each of the surroundings, the own case named as the sample case where it is that. */
export const surroundingsLabels = (d: Pick<Device, 'enclosure'>): Record<Surroundings, string> => ({ ...SURROUNDINGS_LABEL, own_case: ownCaseLabel(d) });

/** The bench's own box stands this far round the board. */
export const BENCH_CASE_MARGIN_MM = 6;

/** The air's room round a board inside its case runs from this little to this much: what the bench's air solve takes. */
export const CASE_AIR_ROOM_MM = { least: 1, most: 50 };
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
/** Room left between the bench box's lid and its tallest part, mm. */
const LID_CLEARANCE_MM = 2;
/** The bench's own box height, mm: its usual height, or taller where a part would reach the lid. */
export const benchCaseHeightMm = (d: Device) =>
  Math.max(BENCH_CASE_HEIGHT_MM, BENCH_FLOOR_BELOW_BOARD_MM + d.board.thicknessMm / 2 + tallestPartMm(d) + LID_CLEARANCE_MM);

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

/** What venting the starter box this way does beyond its vents, in words: sealing it takes its fan off. */
export const ventingNotes = (d: Device, venting: Venting): string[] =>
  venting === 'sealed' && d.fan ? [`The ${d.fan.sizeMm} mm fan came off: a sealed case has no vent for it to sit over.`] : [];

/** The device with its case vented this way. A fan already blowing keeps its speed. */
export function withVenting(d: Device, venting: Venting): Device {
  // A sealed case has no hole for a fan to sit over.
  if (venting === 'sealed') return { ...d, inlet: null, outlet: null, fan: null };
  const vent = centeredVent(d, venting === 'open' ? widestVentMm(d) : FEW_VENTS_SHARE * insideWidthMm(d));
  const vented = { ...d, inlet: vent, outlet: vent, inletMps: NATURAL_DRAFT_MPS };
  return d.fan ? withFan(vented, d.fan) : vented;
}

/** Read the device's surroundings; absent (a 0.3.0 scene file) means the starter box. */
export const surroundingsOf = (d: Device): Surroundings => d.surroundings ?? 'starter_box';

/**
 * The device's own case shape sliced for the air grid at cellMm: the device's air cell, or a finer one after the flow
 * broke down, which keeps the same openings in the same order. Throws when the device has no case or its shape isn't
 * loaded: a case with no shape can't say where its openings are.
 */
function caseSlice(d: Device, cellMm = airCellMm(d)): EnclosureSlice {
  if (!d.enclosure) throw new Error('There is no case of your own to read.');
  const geometry = meshRegistry.get(d.enclosure.meshId);
  if (!geometry) throw new Error(`The shape of ${d.enclosure.label} is not loaded, so its openings can't be read.`);
  return sliceEnclosure(geometry, { ...d.board, tallestPartMm: tallestPartMm(d) }, cellMm, cellMm === airCellMm(d) ? undefined : caseOpenings(d));
}

/** The board's tallest part on its top, mm (0 with none): how much room it needs under a lid. */
export const tallestPartMm = (d: Device) => Math.max(0, ...d.parts.filter((p) => !p.underside).map((p) => p.heightMm));

/**
 * How far below the board's middle plane the case's bottom face sits, mm, as the air solve reads it: in your own case
 * where the board sits on its standoffs (or its assumed seat), otherwise the bench's own.
 */
export function caseBottomBelowBoardMm(d: Device): number {
  return surroundingsOf(d) === 'own_case' && d.enclosure && !ownCaseRefusal(d) ? caseSlice(d).boardMiddleAboveCaseBottomMm : BENCH_FLOOR_BELOW_BOARD_MM;
}

/**
 * How tall the standoffs under the board stand, mm (never below 0): in your own case from the case's floor under the
 * board up to the board, as the air solve seats it (boardAboveFloorMm), otherwise from the bench's floor.
 */
export function standoffHeightMm(d: Device): number {
  const read = surroundingsOf(d) === 'own_case' && d.enclosure && !ownCaseRefusal(d) ? caseSlice(d).boardAboveFloorMm : BENCH_FLOOR_BELOW_BOARD_MM - d.board.thicknessMm / 2;
  return Math.max(0, read);
}

/** Where the board sits in your own case, in words for a note: on standoffs read from its shape, or assumed. */
export function boardSeatWords(slice: Pick<EnclosureSlice, 'boardSeat' | 'boardAboveFloorMm' | 'postsToLid'>): string {
  const height = `${slice.boardAboveFloorMm.toFixed(1)} mm over the case's floor`;
  if (slice.boardSeat === 'standoffs') return `the board sits on its standoffs, ${height} (read from its shape)`;
  return slice.postsToLid
    ? `posts under the board run from the floor to the lid with no shoulder to rest it on, so it is taken to sit ${height} (assumed)`
    : `no standoffs were found under the board, so it is taken to sit ${height} (assumed)`;
}

/**
 * Why the device's case can't stand as your own case, or null when it can, and where the board goes instead. A solid
 * block (or a shape with no walls at board height) stands as the starter box sized to it, as 0.3.0 had it. A lid lower
 * than the board's top face plus its tallest part (with the board on its standoffs, or lowered as far as it may go
 * when it has none), or walls that part the board's air so that a part of it meets the room on its own, means the
 * board doesn't sit inside the case: it opens in open air, the way a board the case doesn't reach round does. A boss
 * or a rib in the air over the board is an obstacle in your case, not a reason to leave it.
 */
export function ownCaseRefusal(d: Device): { why: string; goesTo: 'starter_box' | 'open_air' } | null {
  if (!d.enclosure) return { why: 'There is no case of your own', goesTo: 'open_air' };
  const slice = caseSlice(d);
  const label = d.enclosure.label;
  if (slice.insideAir === 'solid') return { why: `${label} is solid at board height, with no air inside to move`, goesTo: 'starter_box' };
  // Before the walls are read: in a case too low for the board, the slice can fall above the case's top.
  const tallestMm = tallestPartMm(d);
  if (slice.lidUndersideAboveBoardMm < tallestMm) {
    const where = slice.lidUndersideAboveBoardMm < 0 ? `${(-slice.lidUndersideAboveBoardMm).toFixed(1)} mm below` : `${slice.lidUndersideAboveBoardMm.toFixed(1)} mm over`;
    return { why: `The underside of ${label}'s lid is ${where} the board's top face, lower than its tallest part (${tallestMm.toFixed(1)} mm tall), where ${boardSeatWords(slice)}: the board doesn't fit under the lid`, goesTo: 'open_air' };
  }
  if (slice.insideAir === 'no_walls') return { why: `${label} has no walls at board height, so there are no openings to read`, goesTo: 'starter_box' };
  if (slice.insideAir === 'crosses_board') {
    return {
      why: slice.partedOnlyByLidRib
        ? `${label} has a rib from its lid right across the case over the board: ribs like it part the air over the board's outline in this view, since its 2D air layer can't show the air passing under them`
        : `${label}'s walls part the air over the board's outline at board height, and part of it meets the room on its own: the board doesn't sit inside the case there`,
      goesTo: 'open_air',
    };
  }
  return null;
}

/**
 * The side-wall openings used by the air solve, in board mm.
 * Open air reports none; the starter box reports its inlet/outlet vents; own case reports the sliced openings.
 */
export function caseOpenings(d: Device): CaseOpening[] {
  const s = surroundingsOf(d);
  if (s === 'open_air') return [];
  if (s === 'starter_box') {
    const out: CaseOpening[] = [];
    if (d.inlet) out.push({ wall: 'xMin', centerMm: d.inlet.yMm, widthMm: d.inlet.openMm });
    if (d.outlet) out.push({ wall: 'xMax', centerMm: d.outlet.yMm, widthMm: d.outlet.openMm });
    return out;
  }
  return caseSlice(d).openings.map(({ wall, centerMm, widthMm }) => ({ wall, centerMm, widthMm }));
}

/**
 * Where the fan on your case's opening stands, board mm: on the opening itself, at its middle along its wall and at the
 * case's outside face across it. The slice gives the opening's throat, the gap through the wall at board height, and
 * the outside face is taken as half a guessed wall (CASE_WALL_GUESS_MM) out from the throat's middle. Read from the
 * slice and not from the case's bounding box, so the fan sits on its opening on a round or stepped case too.
 */
export function ownCaseFanSpot(d: Device): { wall: CaseWall; xMm: number; yMm: number } {
  if (surroundingsOf(d) !== 'own_case' || !d.fan) throw new Error("Only a fan on one of your own case's openings stands on the case.");
  const openings = caseSlice(d).openings;
  const opening = openings[fanOpeningIndex(d, openings)];
  // Over a grille, the fan stands over the middle of the holes it covers.
  const alongMm = spanMiddleMm(fanOpeningsOf(d, openings).map((i) => openings[i]));
  const outMm = CASE_WALL_GUESS_MM / 2;
  if (opening.wall === 'xMin') return { wall: opening.wall, xMm: opening.xMm - outMm, yMm: alongMm };
  if (opening.wall === 'xMax') return { wall: opening.wall, xMm: opening.xMm + outMm, yMm: alongMm };
  if (opening.wall === 'yMin') return { wall: opening.wall, xMm: alongMm, yMm: opening.yMm - outMm };
  return { wall: opening.wall, xMm: alongMm, yMm: opening.yMm + outMm };
}

/** Each side of the board in words, for notes: the case reading's own words in enclosure.ts, which its notes use too. */
export { SIDE_WORD };
/** An opening in words: its side and its width. */
export const openingWords = (o: CaseOpening) => `${SIDE_WORD[o.wall]} ${Math.round(o.widthMm)} mm opening`;

/**
 * The opening of your own case the natural draft comes in by: the one nearest the board's left end (the starter
 * box's rule, where the draft comes in at the left vent), the lower one where two are as near.
 */
function draftEntryIndex(d: Device): number {
  const openings = caseSlice(d).openings;
  let best = 0;
  for (let i = 1; i < openings.length; i++) {
    const o = openings[i], b = openings[best];
    if (o.xMm < b.xMm - 1e-6 || (Math.abs(o.xMm - b.xMm) <= 1e-6 && o.yMm < b.yMm)) best = i;
  }
  return best;
}

/** The opening of your own case the fan sits on, checked against the case's openings: an index that isn't one throws. */
function fanOpeningIndex(d: Device, openings = caseOpenings(d)): number {
  const idx = d.fan?.onOpening;
  if (idx === undefined || !Number.isInteger(idx) || idx < 0 || idx >= openings.length) {
    throw new Error(`The fan sits on opening ${idx}, but the case has ${openings.length} openings (numbered from 0).`);
  }
  return idx;
}

/** A small fan's frame lip round its bore, mm a side: a 25 mm fan blows through about 23 mm. */
const FAN_FRAME_LIP_MM = 1;
/** The width of a fan's bore across, mm: the round hole in its frame its air goes through. */
export const fanBoreMm = (sizeMm: number) => sizeMm - 2 * FAN_FRAME_LIP_MM;

/**
 * The openings of your case the fan blows through, by index, in order: the one it sits on, and every other opening on
 * that wall at least half under the fan's bore (its middle under it), the bore slid along the wall to cover as much
 * open width as it can while it still covers the fan's own opening. A fan over a grille so drives every hole of the
 * grille it covers, as a real fan does; driving one hole alone, the grille's other holes fed its air straight back.
 */
export function fanOpeningsOf(d: Device, openings: CaseOpening[] = caseOpenings(d)): number[] {
  const idx = fanOpeningIndex(d, openings), own = openings[idx], boreMm = fanBoreMm(d.fan!.sizeMm);
  const onWall = openings.map((o, i) => ({ o, i })).filter(({ o }) => o.wall === own.wall);
  let best = [idx], bestWidthMm = own.widthMm, bestOffMm = 0;
  // A set of middles that fits under the bore fits with the bore's low end on its lowest middle: try each.
  for (const { o: start } of onWall) {
    const lo = start.centerMm, hi = lo + boreMm;
    if (own.centerMm < lo || own.centerMm > hi) continue;
    const covered = onWall.filter(({ o }) => o.centerMm >= lo && o.centerMm <= hi);
    const widthMm = covered.reduce((sum, { o }) => sum + o.widthMm, 0);
    const offMm = Math.abs(spanMiddleMm(covered.map(({ o }) => o)) - own.centerMm);
    if (widthMm > bestWidthMm + 1e-9 || (Math.abs(widthMm - bestWidthMm) <= 1e-9 && offMm < bestOffMm)) {
      best = covered.map(({ i }) => i);
      bestWidthMm = widthMm;
      bestOffMm = offMm;
    }
  }
  return best;
}

/** Halfway between the outermost middles of some openings on one wall, mm along it: a bore centered there covers every middle that fanOpeningsOf found under it. */
const spanMiddleMm = (os: CaseOpening[]) => (Math.min(...os.map((o) => o.centerMm)) + Math.max(...os.map((o) => o.centerMm))) / 2;

/** How wide these of the case's openings are together, mm. */
const widthOfMm = (openings: CaseOpening[], indices: number[]) => indices.reduce((sum, i) => sum + openings[i].widthMm, 0);
/** The open width the fan blows through, mm: the openings under its bore together (fanOpeningsOf). */
const fanOpenWidthMm = (d: Device, openings: CaseOpening[]) => widthOfMm(openings, fanOpeningsOf(d, openings));
/** How wide the case's openings the fan doesn't cover are together, mm: the far vents its air leaves or comes in by. */
function fanFarWidthMm(d: Device, openings: CaseOpening[]): number {
  const covered = new Set(fanOpeningsOf(d, openings));
  return widthOfMm(openings, openings.flatMap((_, i) => (covered.has(i) ? [] : [i])));
}

/**
 * A note when the fan covers more than one of your case's openings, a grille's holes: how many, how wide together, and
 * that it blows through them all. Null with one or no fan.
 */
export function fanGrilleNote(d: Device): string | null {
  if (surroundingsOf(d) !== 'own_case' || !d.fan) return null;
  const openings = caseOpenings(d), covered = fanOpeningsOf(d, openings);
  if (covered.length < 2) return null;
  if (covered.length === openings.length) return `The ${d.fan.sizeMm} mm fan covers every opening the case has at board height (${covered.length}, on its ${SIDE_WORD[openings[covered[0]].wall]} wall), so its air has no way out and the case reads as sealed.`;
  return `The ${d.fan.sizeMm} mm fan covers ${covered.length} openings on the ${SIDE_WORD[openings[covered[0]].wall]} wall, a grille ${Math.round(widthOfMm(openings, covered))} mm open across together, and blows through all of them.`;
}

/** The starter box vent on this side of the board, when it has one (its vents are on its end walls only). */
const ventOnSide = (side: CaseWall): Fan['onVent'] | null => (side === 'xMin' ? 'inlet' : side === 'xMax' ? 'outlet' : null);
/** The side of the board a starter box vent is on. */
const sideOfVent = (vent: Fan['onVent']): CaseWall => (vent === 'inlet' ? 'xMin' : 'xMax');

/**
 * The fan with only the fields that mean something in these surroundings: onOpening in your case, fromSide in open air,
 * and in the starter box fromSide only for a front or back side it stood on before (see fanPlaceOf).
 */
function fanFor(fan: Fan, s: Surroundings, at: { onOpening?: number; fromSide?: CaseWall }): Fan {
  const out: Fan = { ...fan };
  delete out.onOpening;
  delete out.fromSide;
  if (s === 'own_case') out.onOpening = at.onOpening;
  if (s !== 'own_case' && at.fromSide !== undefined) out.fromSide = at.fromSide;
  return out;
}

/**
 * The index of an opening on this side for a fan, or -1: the one that holds centerMm, or the nearest to it, when
 * one is asked for; else the widest on that side.
 */
function openingOnSide(openings: CaseOpening[], side: CaseWall, centerMm: number | null): number {
  let best = -1;
  for (let i = 0; i < openings.length; i++) {
    const o = openings[i];
    if (o.wall !== side) continue;
    if (best < 0) { best = i; continue; }
    const b = openings[best];
    const better = centerMm === null ? o.widthMm > b.widthMm : Math.abs(o.centerMm - centerMm) < Math.abs(b.centerMm - centerMm);
    if (better) best = i;
  }
  return best;
}

/**
 * Put the device's fan on one of your own case's openings. wanted, when given, is the opening the fan sat on before
 * (on this case before a change that re-read it, or round the last board): the fan stays on that opening while the case
 * still has it, and otherwise moves to the nearest opening on the same wall, or comes off when that wall has none.
 * With no wanted opening the fan sits on the widest opening on its side of the board, or on the opening the natural
 * draft comes in by when that side has none. A case with fewer than two openings can't move a fan's air, so the fan
 * comes off. The notes say whenever the fan moved off its opening or came off.
 */
export function fanIntoOwnCase(d: Device, side: CaseWall, wanted: CaseOpening | null): { device: Device; notes: string[] } {
  const fan = d.fan!;
  const label = d.enclosure!.label;
  const openings = caseOpenings(d);
  if (openings.length < 2) {
    const found = openings.length === 0 ? 'no side opening' : 'one side opening';
    return { device: withFan(d, null), notes: [`The ${fan.sizeMm} mm fan came off: ${label} has ${found} at board height, and a fan needs two, one to blow through and one for the air to leave by.`] };
  }
  const notes: string[] = [];
  let idx = openingOnSide(openings, side, wanted?.centerMm ?? null);
  if (wanted) {
    if (idx < 0) return { device: withFan(d, null), notes: [`The ${fan.sizeMm} mm fan came off: its ${openingWords(wanted)} isn't in ${label} at board height any more, and that side has no other opening.`] };
    const sameOpening = Math.abs(openings[idx].centerMm - wanted.centerMm) <= Math.max(openings[idx].widthMm, wanted.widthMm) / 2;
    if (!sameOpening) notes.push(`The fan's ${openingWords(wanted)} isn't in ${label} at board height any more, so the fan moves to its ${openingWords(openings[idx])}, the nearest on that side.`);
  } else if (idx < 0) {
    idx = draftEntryIndex(d);
    notes.push(`${label} has no opening on its ${SIDE_WORD[side]} side, so the fan sits on its ${openingWords(openings[idx])}.`);
  }
  return { device: withFan(d, fanFor(fan, 'own_case', { onOpening: idx })), notes };
}

/**
 * Where a device's fan stands, for moving it: the side of the board it is on and, in your case, the opening it sits on.
 * lost: in your case, the fan's opening number names no opening of the case as it reads now.
 */
interface FanPlace { side: CaseWall; opening: CaseOpening | null; lost: boolean }

/**
 * Where the device's fan stands now. In the starter box its side is the end its vent is at, or the front or back side
 * it stood on before it came to the box (kept in fromSide, which the box's end vents can't say). In your case it is the
 * wall of its opening; with the case's shape not loaded (a scene file without it) or the opening gone, it is the end its
 * starter box vent is at, since the box's vents follow the fan in every surroundings.
 */
function fanPlaceOf(d: Device): FanPlace {
  const fan = d.fan;
  if (!fan) throw new Error('There is no fan to move.');
  const s = surroundingsOf(d);
  if (s === 'open_air') return { side: fan.fromSide!, opening: null, lost: false };
  if (s === 'starter_box') return { side: fan.fromSide ?? sideOfVent(fan.onVent), opening: null, lost: false };
  if (!d.enclosure || !meshRegistry.get(d.enclosure.meshId)) return { side: sideOfVent(fan.onVent), opening: null, lost: false };
  // A fan just put in the case (from a board file, say) has no opening yet: its starter box vent says its end.
  if (fan.onOpening === undefined) return { side: sideOfVent(fan.onVent), opening: null, lost: false };
  const opening = caseOpenings(d)[fan.onOpening] ?? null;
  return { side: opening ? opening.wall : sideOfVent(fan.onVent), opening, lost: !opening };
}

/**
 * The device with its fan moved into the surroundings the device is in now, from where it stood before, and notes on
 * where it went: one path for every change of surroundings or of the case. Across the board from that side in open air;
 * over the starter box's vent at its end of the board (a front or back side is kept for the way back); on your case's
 * opening (fanIntoOwnCase).
 */
function fanMovedTo(d: Device, from: FanPlace): { device: Device; notes: string[] } {
  const fan = d.fan!;
  const notes = from.lost ? [`The fan's opening is not in ${d.enclosure!.label} at board height any more, so the fan goes to the board's ${SIDE_WORD[from.side]} end, where its starter box vent is.`] : [];
  const s = surroundingsOf(d);
  if (s === 'open_air') return { device: { ...d, fan: fanFor(fan, 'open_air', { fromSide: from.side }) }, notes: [...notes, openAirFanWords(from.side, fan.blows)] };
  if (s === 'starter_box') {
    const frontOrBack = ventOnSide(from.side) ? undefined : from.side;
    if (frontOrBack) notes.push(`The starter box has vents only at its ends, so the fan sits over its ${SIDE_WORD[sideOfVent(fan.onVent)]} vent.`);
    return { device: withFan(d, fanFor(fan, 'starter_box', { fromSide: frontOrBack })), notes };
  }
  const placed = fanIntoOwnCase(d, from.side, from.opening);
  return { device: placed.device, notes: [...notes, ...placed.notes] };
}

/**
 * The device with the requested surroundings, and notes on what happened to its fan (fanMovedTo). Throws if own_case
 * is chosen without an imported case, or with a case that ownCaseRefusal turns away. Open air keeps the starter box's
 * vents and speed as they were, for the way back: its own air speed comes from airSpeedInMps.
 */
export function surroundingsChange(d: Device, surroundings: Surroundings): { device: Device; notes: string[] } {
  const from = surroundingsOf(d);
  // The demo's sample case is the opening's alone: another pick sets it aside (Z or Start over brings it back), so the
  // bench never keeps a case that isn't the person's.
  const kept = isSampleCase(d) && surroundings !== 'own_case' ? withoutSampleCase(d) : d;
  if (surroundings === 'own_case') {
    if (!d.enclosure) throw new Error('Own case cannot be picked without an imported case.');
    const refusal = ownCaseRefusal(d);
    if (refusal) throw new Error(`${refusal.why}, so it can't stand as your own case.`);
  }
  const moved: Device = { ...kept, surroundings };
  if (from === surroundings || !d.fan) return { device: moved, notes: [] };
  return fanMovedTo(moved, fanPlaceOf(d));
}

/** The device without the demo's sample case: no case, and the bench's air room, vents and vent speed as 0.3.0 had them. */
export function withoutSampleCase(d: Device): Device {
  const bench = demoDevice(), W = d.board.widthMm;
  const vent = (v: Device['inlet']) => v && { yMm: W / 2, openMm: Math.min(v.openMm, W) };
  return { ...d, enclosure: null, caseMarginMm: bench.caseMarginMm, inlet: vent(bench.inlet), outlet: vent(bench.outlet), inletMps: bench.inletMps };
}

/** surroundingsChange's device alone. */
export const withSurroundings = (d: Device, surroundings: Surroundings): Device => surroundingsChange(d, surroundings).device;

/** The side of the board across from each side. */
const OPPOSITE_SIDE: Record<CaseWall, CaseWall> = { xMin: 'xMax', xMax: 'xMin', yMin: 'yMax', yMax: 'yMin' };

/**
 * The edge of the open-air grid the fan's breeze comes in by: the fan's own side when it blows in, and the far side
 * when it draws the air toward it, since a fan drawing air pulls the room's air across the board from the far side.
 */
export const openAirInflowSide = (fan: Fan): CaseWall => (fan.blows === 'out' ? OPPOSITE_SIDE[fan.fromSide!] : fan.fromSide!);

/** What a fan does in open air, in words: the solve models it as a uniform breeze along a whole edge of its grid. */
export const openAirFanWords = (side: CaseWall, blows: Fan['blows']) => blows === 'out'
  ? `The fan draws room air across the board toward its ${SIDE_WORD[side]} edge, modeled as a uniform breeze coming in along the whole ${SIDE_WORD[OPPOSITE_SIDE[side]]} edge.`
  : `The fan blows room air across the board from its ${SIDE_WORD[side]} edge, modeled as a uniform breeze along that whole edge.`;

/**
 * The device with no case of its own, because it doesn't fit round the board or its shape is gone (one path for both):
 * open air, the bench's margin, and a fan carried across the board from its side. why says what happened to the case.
 */
export function withoutCase(d: Device, why: string): { device: Device; notes: string[] } {
  const bare: Device = { ...d, enclosure: null, caseMarginMm: BENCH_CASE_MARGIN_MM, surroundings: 'open_air' };
  const notes = [`${why}, so it opens in open air.`];
  if (!d.fan) return { device: bare, notes };
  const moved = fanMovedTo(bare, fanPlaceOf(d));
  return { device: moved.device, notes: [...notes, ...moved.notes] };
}

/**
 * What ownCaseRefusal and the case's openings read off the device besides its case: the board's outline and thickness
 * (the board's top face, and with it the seat and the slice height) and its tallest part. A change that leaves these as
 * they were can't change whether your case holds the board, nor which openings it has at board height.
 */
export const caseFitInputs = (d: Device) => JSON.stringify([d.board.lengthMm, d.board.widthMm, d.board.thicknessMm, tallestPartMm(d)]);

/**
 * The device as it can stand now, after a change that re-reads its case (a part added, swapped or made taller, a
 * thicker board, a new board, or a scene file saved before the case reader changed): in your own case while the case
 * still holds the board, or else where ownCaseRefusal sends it. Either way the case is read again, so its openings may
 * have changed under the fan: the fan follows the opening it sat on before the change (read on before, the device as
 * it was), as fanMovedTo places it. before counts only while its fan still sits where d's does (same case, same opening
 * number): a fan something else already re-placed is placed from where it is now. With no before (a scene file), a
 * fan opening number the case doesn't have throws, whether or not the board stays in the case. The notes say why the
 * board left the case and where the fan went. The case stays loaded, so it can be picked again once the board fits.
 */
export function ownCaseRechecked(d: Device, before: Device = d): { device: Device; notes: string[] } {
  if (surroundingsOf(d) !== 'own_case') return { device: d, notes: [] };
  const refusal = ownCaseRefusal(d);
  const notes = refusal ? [`${refusal.why}, so it opens in ${refusal.goesTo === 'open_air' ? 'open air' : 'the starter box sized to it'}.`] : [];
  const moved: Device = refusal ? { ...d, surroundings: refusal.goesTo } : d;
  if (!d.fan) return { device: moved, notes };
  const sameFanBefore = before !== d && surroundingsOf(before) === 'own_case' && before.enclosure?.meshId === d.enclosure?.meshId && before.fan?.onOpening === d.fan.onOpening;
  // With no reading from before the change to follow, a fan can't follow an opening number the case doesn't have (a
  // damaged scene file): that throws rather than guessing, also when the board then leaves the case, so a damaged file
  // fails as damaged whatever else is wrong with it. A case that reads as solid or wall-less at board height has no
  // openings to check the number against.
  const openingsReadable = !refusal || (before === d && refusal.goesTo === 'open_air');
  if (openingsReadable && !sameFanBefore && d.fan.onOpening !== undefined) fanOpeningIndex(d);
  const placed = fanMovedTo(moved, fanPlaceOf(sameFanBefore ? before : d));
  // A fan still on its own opening, with nothing to say, keeps the device as it was.
  if (!refusal && !placed.notes.length && placed.device.fan?.onOpening === d.fan.onOpening) return { device: d, notes: [] };
  return { device: placed.device, notes: [...notes, ...placed.notes] };
}

/**
 * The air speed coming into the air solve, m/s, in the surroundings the device is in now: the starter box's vent
 * speed (0.3.0's inletMps), a fan's own speed (fanEntryMps) in open air or your case, your case's natural draft through
 * two or more openings, or 0 where no air moves.
 */
export function airSpeedInMps(d: Device): number {
  const s = surroundingsOf(d);
  if (s === 'starter_box') return d.inlet && d.outlet ? d.inletMps : 0;
  if (s === 'open_air') return d.fan ? fanEntryMps(d) : 0;
  if (ownCaseSealed(d)) return 0;
  return d.fan ? fanEntryMps(d) : ownCaseDraftMps(d);
}

/**
 * True when your case runs as sealed: fewer than two side openings at board height, or a fan over every one of them
 * (a grille that is the case's only way in or out), which leaves its air no way out. Sealed, no air moves in the solve
 * and the board's heat warms the case's air until the walls shed it (caseAirC). With air moving, the solve still
 * reads the case sealed beside it, and holds each reading at the sealed one wherever that is cooler
 * (DeviceReadings.sealedReadingShown).
 */
export function ownCaseSealed(d: Device): boolean {
  const openings = caseOpenings(d);
  return openings.length < 2 || (d.fan?.onOpening !== undefined && fanOpeningsOf(d, openings).length === openings.length);
}

/**
 * Your case's natural draft, m/s, as it comes in by its entry opening (draftEntryIndex). Warm air makes the 0.3.0
 * draft's 0.3 m/s through the narrower way of the two: in by the entry, or out by the other openings together. A far
 * vent narrower than the entry holds the draft back as it holds a fan back (fanShareOf), so the draft moves only as
 * much air as 0.3 m/s through the far openings, spread over the entry. With openings as wide at both ends (the starter
 * box's rule, and S2's case) this is the full 0.3 m/s.
 */
function ownCaseDraftMps(d: Device): number {
  const openings = caseOpenings(d), entryIdx = draftEntryIndex(d);
  const entryMm = openings[entryIdx].widthMm;
  const farMm = openings.reduce((sum, o, i) => (i === entryIdx ? sum : sum + o.widthMm), 0);
  return (NATURAL_DRAFT_MPS * Math.min(entryMm, farMm)) / entryMm;
}

/**
 * True when every reading shown in your case is the same case solved sealed: the air solve gave up, or the sealed floor
 * holds every part (DeviceSim.relaxSealedTwin). The case air and the heat books are then the sealed solve's too.
 */
export function readingsAllSealed(d: Device, r: Pick<DeviceReadings, 'partsHeldAtSealed' | 'flowGaveUp'>): boolean {
  return r.flowGaveUp === true || (d.parts.length > 0 && (r.partsHeldAtSealed?.length ?? 0) === d.parts.length);
}

/** A list of names in words: "a", "a and b", "a, b and c"; past MOST_NAMES_LISTED, the first few and how many more. */
const MOST_NAMES_LISTED = 4;
export function namesInWords(names: string[]): string {
  if (names.length > MOST_NAMES_LISTED) return `${names.slice(0, MOST_NAMES_LISTED - 1).join(', ')} and ${names.length - MOST_NAMES_LISTED + 1} more`;
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Why some or all of your case's readings are the same case solved sealed though air moves through it
 * (DeviceReadings.sealedReadingShown). The air solve's layer over the board has no way for heat to leave but its
 * openings: the case's walls, lid and floor shed nothing there once air moves, though real walls go on shedding heat
 * with a vent open or a fan on. So no part may read hotter than the same case sealed, and where the moving solve would,
 * the part's reading is held at the sealed one; the real case is then likely somewhat cooler than shown. When the air
 * solve gives up, every reading is the sealed one, for that reason instead.
 */
export function sealedReadingNote(d: Device, r: DeviceReadings): string {
  if (r.flowGaveUp) return 'The air solve could not carry the air through this case even on its finest cells, so the readings shown are the same case solved sealed; the real case is likely somewhat cooler.';
  const walls = "This view leaves out the heat the case's walls shed once air moves through it, so";
  if (readingsAllSealed(d, r)) return `${walls} the readings shown are the same case solved sealed; the real case is likely somewhat cooler.`;
  const held = d.parts.filter((p) => r.partsHeldAtSealed?.includes(p.id)).map((p) => p.label);
  const one = held.length === 1;
  return `${walls} the ${one ? 'reading' : 'readings'} for ${namesInWords(held)} ${one ? 'is' : 'are'} held at ${one ? 'its value' : 'their values'} in the same case solved sealed; the real case is likely somewhat cooler there.`;
}

/**
 * The air in words for the Live AI's look at the device: the surroundings, the air speed the solve takes in now (or,
 * once the air solve has given up, that it gave up, since no air moves in the readings then), and in your case which
 * readings are held at their values in the same case solved sealed (sealedReadingNote), by part id as the look names them.
 */
export function airInWords(d: Device, r?: DeviceReadings | null): string {
  const surroundings = surroundingsLabels(d)[surroundingsOf(d)].toLowerCase();
  if (r?.flowGaveUp) return `${surroundings}, the air solve gave up, every reading held at its value in the same case solved sealed (the real case is likely somewhat cooler)`;
  const air = `${surroundings}, air in ${airSpeedInMps(d).toFixed(2)} m/s`;
  if (!r?.sealedReadingShown) return air;
  const ids = r.partsHeldAtSealed ?? [];
  const held = readingsAllSealed(d, r) ? 'every reading held at its value' : ids.length === 1 ? `the reading for ${ids[0]} held at its value` : `readings for ${namesInWords(ids)} held at their values`;
  return `${air}, ${held} in the same case solved sealed (the real case is likely somewhat cooler)`;
}

/** True when the current surroundings have forced or natural-draft airflow running through the air grid. */
export const airMoving = (d: Device): boolean => airSpeedInMps(d) > 0;

/** A small DC fan set over a vent: which vent (inlet: the left end, outlet: the right), which way it blows, its frame size. */
export interface Fan {
  onVent: 'inlet' | 'outlet';
  blows: 'in' | 'out';
  sizeMm: number;
  /** False when the fan came from a board file and the person hasn't said which way it blows yet. */
  directionKnown: boolean;
  /** In own_case: index into caseOpenings(d) where the fan sits. */
  onOpening?: number;
  /**
   * In open_air: which side the fan blows across from (blowing out, it draws the air across toward that side). In the
   * starter box: the front or back side it stood on before it came to the box, which the box's end vents can't say, so
   * it goes back there when it leaves.
   */
  fromSide?: CaseWall;
}
/** The frame sizes the bench offers, mm: the common small DC fans. */
export const FAN_SIZES_MM = [25, 30, 40, 50] as const;
/**
 * A small DC fan's free-air rating, CFM, by frame size: about 0.0055 × size² (mm) across common 25 to 80 mm fans
 * (a 25 mm fan near 3 CFM, a 40 mm near 9, a 60 mm near 20). Rough: makers' ratings spread widely with speed, and this
 * sits at the top of today's 5 V parts, so the fan notes say so (FAN_RATING_WORDS). Current datasheets, as round 5's
 * review B read them: 25 mm, Same Sky CFM-2510B-070 1.35 CFM and Sunon's 25 x 25 x 10 mm 5 V part 3.0 CFM (this gives
 * 3.4); 40 mm, Sunon MF40100V2 7.0 CFM and Sunon's 40 x 40 x 10 mm 5 V part 8 CFM (this gives 8.8); 50 mm, Delta
 * AFB0505LB and AFB0505MB 9.9 and 12.4 CFM (this gives 13.75). The factor stays, because the starter box takes its fan
 * from here and must read as 0.3.0 did (S1).
 */
export const fanFreeAirCfm = (sizeMm: number) => 0.0055 * sizeMm * sizeMm;
/** What the fan notes say of fanFreeAirCfm's rating, so a person reads it as the strong end of what fans that size do. */
export const FAN_RATING_WORDS = "the top of the range for fans that size; many 5 V fans rate less";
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
/**
 * The share of a fan's square frame its air leaves through: the round bore, less the hub in its middle. Its free-air
 * flow over this face is how fast the air leaves the fan.
 */
const FAN_FACE_SHARE_OF_FRAME = 0.75;
/** How fast the air leaves a fan running in free air, m/s: its free-air flow over its face. */
const fanFaceMps = (sizeMm: number) => (fanFreeAirCfm(sizeMm) * CFM_TO_M3_PER_S) / (FAN_FACE_SHARE_OF_FRAME * (sizeMm * 1e-3) ** 2);
/** A vent slot's discharge coefficient: a sharp-edged opening passes air as if this share of it were open. */
const VENT_DISCHARGE = 0.6;
/**
 * The fastest a fan of this size can push air through a sharp-edged opening, m/s, as the mean speed across the
 * opening: its whole shut-off pressure across the opening, ½ρ(v / Cd)², gives v = Cd·√(2p/ρ).
 */
export const fanThroughOpeningMps = (sizeMm: number) => VENT_DISCHARGE * fanFastestMps(sizeMm);
/** A case's wall and lid thickness, mm: a printed case's usual 1.6 mm. */
export const CASE_WALL_MM = 1.6;
/**
 * The share of its in-case air (fanInCaseCfm) a fan really moves through this case: 1, or less where the far vent is
 * too small for it. The far vent resists as a sharp-edged slot, its pressure ½ρ(Q / (Cd·A))² with A its width times
 * the case's inside height. On its curve, a line from free air at no pressure to no flow at its most pressure, the fan
 * makes half its most pressure when it moves its in-case air; where the vent takes more, the fan settles where the
 * two curves meet. The far vent stands for the whole case: the air layer over the board is a flat slice, where air
 * can't go over parts, so its narrow gaps would overstate the case's push-back. In your own case the far vent is every
 * opening but the fan's; in open air nothing holds the fan back.
 */
export function fanShareOf(d: Device): number {
  if (!d.fan) return 1;
  const s = surroundingsOf(d);
  if (s === 'open_air') return 1;
  let farVentMm: number;
  if (s === 'own_case') {
    farVentMm = fanFarWidthMm(d, caseOpenings(d));
  } else {
    const farVent = ventAwayFromFan(d, d.fan);
    if (!farVent) throw new Error('A fan needs a vent at the far end of the case for its air.');
    farVentMm = farVent.openMm;
  }
  // A fan over every opening (ownCaseSealed) has no far vent: it moves no air through the case.
  if (farVentMm <= 0) return 0;
  const flowM3s = fanInCaseCfm(d.fan.sizeMm) * CFM_TO_M3_PER_S;
  const ventM2 = farVentMm * insideHeightMm(d) * 1e-6;
  const ventTakesPa = 0.5 * AIR_KG_PER_M3 * (flowM3s / (VENT_DISCHARGE * ventM2)) ** 2;
  const mostPa = fanMostPa(d.fan.sizeMm), w = FAN_WORKING_SHARE;
  if (ventTakesPa <= (1 - w) * mostPa) return 1;
  // ventTakesPa · s² = mostPa · (1 − w · s), for the share s of its in-case air the fan really moves.
  return (-w * mostPa + Math.sqrt(w * w * mostPa * mostPa + 4 * ventTakesPa * mostPa)) / (2 * ventTakesPa);
}

/**
 * The air speed at the fan, m/s, from its size and the surroundings it is in now (every path takes the fan's speed
 * from here). Starter box: the air the fan really moves (fanShareOf), spread over the case's inside height, across the
 * entry vent. Your case: the same across the opening it sits on, and no faster than the fan can push through that
 * opening (fanThroughOpeningMps), which binds where the opening is narrow. Open air: nothing holds the fan back, so its
 * free-air flow, spread over the front the solve blows (the open-air grid's edge on the fan's side, times the air
 * layer's depth) as a uniform breeze, and a bigger fan blows harder. But the breeze is never faster than the air
 * leaving the fan's face (fanFaceMps), which binds where the edge is shorter than the fan is wide or the fan's flow
 * would be squeezed into a layer thinner than its face, and never faster than the fan can make air move anywhere
 * (fanFastestMps).
 */
export function fanEntryMps(d: Device): number {
  const fan = d.fan;
  if (!fan) throw new Error('There is no fan to take a speed from.');
  const s = surroundingsOf(d);
  if (s === 'open_air') {
    const spreadOverEdgeMps = (fanFreeAirCfm(fan.sizeMm) * CFM_TO_M3_PER_S) / (openAirFanEdgeMm(d) * 1e-3 * AIR_LAYER_MM * 1e-3);
    return Math.min(spreadOverEdgeMps, fanFaceMps(fan.sizeMm), fanFastestMps(fan.sizeMm));
  }
  const flowM3s = fanInCaseCfm(fan.sizeMm) * CFM_TO_M3_PER_S;
  if (s === 'own_case') {
    const entryMm = fanOpenWidthMm(d, caseOpenings(d));
    return Math.min((flowM3s * fanShareOf(d)) / (insideHeightMm(d) * 1e-3 * entryMm * 1e-3), fanThroughOpeningMps(fan.sizeMm));
  }
  const entryMm = airEntersRight(d) ? d.outlet!.openMm : d.inlet!.openMm;
  return (flowM3s * fanShareOf(d)) / (insideHeightMm(d) * 1e-3 * entryMm * 1e-3);
}

/** The length of the open-air grid's edge the fan's breeze comes in along, mm (the fan's side and the far side match). */
function openAirFanEdgeMm(d: Device): number {
  const side = d.fan?.fromSide;
  if (side === undefined) throw new Error('A fan in open air blows across the board from one side: say which.');
  const cellMm = airCellMm(d), grid = openAirGrid(d, cellMm);
  return (side === 'xMin' || side === 'xMax' ? grid.ny : grid.nx) * cellMm;
}

/** The air an open-air fan's breeze carries across the board, CFM: its speed over the edge it comes in along, times the air layer. */
export const openAirBreezeCfm = (d: Device) => (fanEntryMps(d) * openAirFanEdgeMm(d) * 1e-3 * AIR_LAYER_MM * 1e-3) / CFM_TO_M3_PER_S;

/** Below this share of its in-case air (fanShareOf), a note says the case's far openings hold the fan back. */
export const FAN_HELD_BACK_SHARE = 0.95;

/**
 * A note on what holds your case's fan back, saying what really limits it (fanEntryMps), or null when nothing does:
 * the opening it sits on, where the most it can push through that opening (fanThroughOpeningMps) sets its speed; or
 * else the case's far openings, where they are small for it (fanShareOf below FAN_HELD_BACK_SHARE).
 */
export function fanOpeningNote(d: Device): string | null {
  // A fan over every opening moves no air at all: fanGrilleNote says why, and nothing holds it back.
  if (surroundingsOf(d) !== 'own_case' || !d.fan || ownCaseSealed(d)) return null;
  const openings = caseOpenings(d), covered = fanOpeningsOf(d, openings), openMm = widthOfMm(openings, covered);
  const share = fanShareOf(d);
  const throughSlotMps = (fanInCaseCfm(d.fan.sizeMm) * CFM_TO_M3_PER_S * share) / (insideHeightMm(d) * 1e-3 * openMm * 1e-3);
  if (throughSlotMps > fanThroughOpeningMps(d.fan.sizeMm)) {
    const what = covered.length > 1 ? `the ${covered.length} openings it covers, ${Math.round(openMm)} mm open across together` : `the ${Math.round(openMm)} mm opening it sits on`;
    const why = openMm < d.fan.sizeMm
      ? `The ${d.fan.sizeMm} mm fan is wider than ${what}, so ${covered.length > 1 ? 'they hold' : 'the opening holds'} its air back`
      : `${what[0].toUpperCase()}${what.slice(1)} ${covered.length > 1 ? 'hold' : 'holds'} the ${d.fan.sizeMm} mm fan's air back`;
    return `${why}: it pushes at most ${fanThroughOpeningMps(d.fan.sizeMm).toFixed(1)} m/s through ${covered.length > 1 ? 'them' : 'it'}.`;
  }
  if (share >= FAN_HELD_BACK_SHARE) return null;
  const farMm = fanFarWidthMm(d, openings);
  return `The case's other openings, ${Math.round(farMm)} mm across together, are small for the ${d.fan.sizeMm} mm fan, so it moves about ${(fanInCaseCfm(d.fan.sizeMm) * share).toFixed(1)} CFM through the case.`;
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
 * The device with this fan (null: none). In the starter box the fan's vent opens to its frame size (no more than twice
 * the far vent's width); the other end keeps its vent, or gets a few vents for the air to leave or come in by; and the
 * air comes in at fanEntryMps. In open air (fromSide says the side) and in your case (onOpening says the opening) the
 * starter box's vents still follow the fan, kept for the way back to the box, and inletMps is the fan's own speed there.
 * Throws for a fan that doesn't fit the surroundings: no side in open air, or no such opening in your case.
 */
export function withFan(d: Device, fan: Fan | null): Device {
  const s = surroundingsOf(d);
  if (s === 'starter_box') {
    // A front or back side kept from before belongs to the vent the fan came to: moved to the other vent, it's gone.
    const keptSideStale = fan?.fromSide !== undefined && !!d.fan && d.fan.onVent !== fan.onVent;
    return withFanInStarterBox(d, keptSideStale ? fanFor(fan!, 'starter_box', {}) : fan);
  }
  if (!fan) return { ...withFanInStarterBox({ ...d, surroundings: 'starter_box' }, null), surroundings: s };
  let placed: Fan;
  if (s === 'open_air') {
    if (fan.fromSide === undefined) throw new Error('A fan in open air blows across the board from one side: say which.');
    placed = { ...fanFor(fan, s, { fromSide: fan.fromSide }), onVent: ventOnSide(fan.fromSide) ?? fan.onVent };
  } else {
    const openings = caseOpenings(d);
    if (openings.length < 2) throw new Error('A fan needs at least two case openings so air can move through.');
    const idx = fan.onOpening;
    if (idx === undefined || !Number.isInteger(idx) || idx < 0 || idx >= openings.length) throw new Error(`Fan opening index ${idx} is out of range (0 to ${openings.length - 1}).`);
    placed = { ...fanFor(fan, s, { onOpening: idx }), onVent: ventOnSide(openings[idx].wall) ?? fan.onVent };
  }
  const next: Device = { ...withFanInStarterBox({ ...d, surroundings: 'starter_box' }, placed), surroundings: s };
  return { ...next, inletMps: fanEntryMps(next) };
}

/** 0.3.0's fan in the starter box, unchanged: the vents it opens and the speed it sets. */
function withFanInStarterBox(d: Device, fan: Fan | null): Device {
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
  return { ...next, inletMps: fanEntryMps(next) };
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
/**
 * In open air the sun falls on the board's own top face, which takes in this share of it: the share the starter box
 * takes for its lid (SUN_ABSORBED), by the referee's ruling for 0.3.1. A solder-masked board takes in nearer 0.9.
 */
export const OPEN_AIR_SUN_ABSORBED = SUN_ABSORBED;

/** The sunlight the board's top face takes in, W: in open air only, where nothing shades it (a case's lid takes it). */
export function openAirSunW(d: Device): number {
  if (surroundingsOf(d) !== 'open_air') return 0;
  return (d.sunWm2 ?? 0) * OPEN_AIR_SUN_ABSORBED * d.board.lengthMm * d.board.widthMm * 1e-6;
}

/** The case's outside size, mm: the person's own case, or the bench's box round the board. */
export function caseOutsideMm(d: Device): { lengthMm: number; widthMm: number; heightMm: number } {
  if (d.enclosure) return { lengthMm: d.enclosure.lengthMm, widthMm: d.enclosure.widthMm, heightMm: d.enclosure.heightMm };
  return { lengthMm: d.board.lengthMm + 2 * d.caseMarginMm, widthMm: insideWidthMm(d), heightMm: benchCaseHeightMm(d) };
}

/** The case's outside skin, m²: all six faces of its outside size. */
function caseSkinM2(d: Device): number {
  const c = caseOutsideMm(d);
  return 2 * (c.lengthMm * c.widthMm + c.lengthMm * c.heightMm + c.widthMm * c.heightMm) * 1e-6;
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
  const s = surroundingsOf(d);
  if (s === 'open_air') return d.airC;
  const c = caseOutsideMm(d);
  const skinM2 = caseSkinM2(d);
  const sunW = (d.sunWm2 ?? 0) * SUN_ABSORBED * c.lengthMm * c.widthMm * 1e-6;
  if (s === 'own_case') {
    if (ownCaseSealed(d)) return ownCaseSealedAirC(d);
    // The air that comes in by the entry opening, over the air layer the air solve works in, carries heat out.
    const openings = caseOpenings(d);
    const entryMm = d.fan ? fanOpenWidthMm(d, openings) : openings[draftEntryIndex(d)].widthMm;
    const ventWPerK = AIR_HEAT_PER_M3K * airSpeedInMps(d) * entryMm * AIR_LAYER_MM * 1e-6;
    return d.airC + sunW / (CASE_SKIN_W_PER_M2K * skinM2 + ventWPerK);
  }
  const sealed = ventingOf(d) === 'sealed';
  const boardW = sealed ? d.parts.reduce((sum, p) => sum + p.watts, 0) : 0;
  // Air through the narrower vent, over the air layer the air solve works in, carries heat out at this rate, W/K.
  const ventWPerK = sealed ? 0 : AIR_HEAT_PER_M3K * d.inletMps * Math.min(d.inlet!.openMm, d.outlet!.openMm) * AIR_LAYER_MM * 1e-6;
  return d.airC + (sunW + boardW) / (CASE_SKIN_W_PER_M2K * skinM2 + ventWPerK);
}

/**
 * Your case's air, °C, as if every opening were shut: the sun on the lid and all the board's heat leave through the
 * case's skin alone. It is caseAirC for a sealed case, and the air the sealed reading beside a vented one sees.
 */
function ownCaseSealedAirC(d: Device): number {
  const c = caseOutsideMm(d);
  const sunW = (d.sunWm2 ?? 0) * SUN_ABSORBED * c.lengthMm * c.widthMm * 1e-6;
  const boardW = d.parts.reduce((sum, p) => sum + p.watts, 0);
  return d.airC + (sunW + boardW) / (CASE_SKIN_W_PER_M2K * caseSkinM2(d));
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
  /** The parts on the antenna's feed, from the board file: each two-pad part reached from the feed pad's net through
   *  two-pad parts not to ground, and each bigger part (the radio chip) on those nets with its pads there. The solve
   *  puts its port at the first part fitted in series (feed_parts.ts). Absent: the file doesn't tie pads to parts. */
  feedParts?: FeedPart[];
}

/** Most parts kept on an antenna's feed; the walk from the antenna to the radio chip passes a handful. */
export const MAX_FEED_PARTS = 32;
/** Longest part reference and pad name a feed part keeps, so a saved scene reloads. */
export const MAX_PART_REF = 100;
/** Longest net name a pad keeps, so a saved scene reloads. */
export const MAX_NET_NAME = 200;

/** A part on an antenna's feed as the board file gives it, in bench mm: its value, whether the file marks it not
 *  fitted, and its pads on the feed's nets (both pads of a two-pad part); padCount is all its copper pads. */
export interface FeedPart {
  ref: string; value: string; footprint: string; dnp: boolean; padCount: number;
  pads: OwnAntenna['pads'];
}

/** Whether the Signal view has an antenna to show: the bench's patch or the board's own. */
export const showsRadio = (d: Pick<Device, 'hasAntenna' | 'ownAntenna'>): boolean => d.hasAntenna !== false || !!d.ownAntenna;

/** The board's own antenna where the bench shows its copper as it is, with no patch standing in for it; null otherwise. */
export const antennaShownAsCopper = (d: Pick<Device, 'hasAntenna' | 'ownAntenna'>): OwnAntenna | null =>
  (d.hasAntenna === false && d.ownAntenna ? d.ownAntenna : null);

/** The box of the antenna drawn on the board, mm: the bench's patch or the board's own copper; null when neither is. */
export function antennaBoxMm(d: Pick<Device, 'hasAntenna' | 'ownAntenna' | 'antenna'>): { xMm: number; yMm: number; lMm: number; wMm: number } | null {
  const copper = antennaShownAsCopper(d);
  if (copper) return { xMm: copper.x0Mm, yMm: copper.y0Mm, lMm: copper.x1Mm - copper.x0Mm, wMm: copper.y1Mm - copper.y0Mm };
  return d.hasAntenna === false ? null : d.antenna;
}

/** The area parts keep out of round the antenna drawn on the board, mm: its box and 2 mm round it; null when none is drawn. */
export function antennaKeepOutMm(d: Pick<Device, 'hasAntenna' | 'ownAntenna' | 'antenna'>): { xMm: number; yMm: number; wMm: number; dMm: number } | null {
  const box = antennaBoxMm(d);
  return box && { xMm: box.xMm - 2, yMm: box.yMm - 2, wMm: box.lMm + 4, dMm: box.wMm + 4 };
}

/** What the antenna drawn on the board is called. */
export function antennaName(d: Pick<Device, 'hasAntenna' | 'ownAntenna'>): string {
  if (antennaShownAsCopper(d)) return `${d.ownAntenna!.ref} antenna`;
  return d.ownAntenna ? `Stand-in patch at ${d.ownAntenna.ref}` : 'Patch antenna';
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
    surroundings: 'starter_box',
  };
}

/** Parts taller than this stand in the air layer the 2D flow models. */
export const BLOCKS_AIR_MM = 2;
/** True for a part that stands in the air layer over the board's top: on top, and taller than BLOCKS_AIR_MM. */
export const blocksTheAir = (p: Part) => !p.underside && p.heightMm >= BLOCKS_AIR_MM;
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
/** Air cell size for a device's board and case margin, mm, before your own case's narrow openings ask for finer. */
export function usualAirCellMm(d: Device): number {
  return Math.min(AIR_CELL_MAX_MM, (d.board.lengthMm + 2 * d.caseMarginMm) / AIR_CELLS_ALONG);
}
/**
 * Your case's grid may have at most this many times the starter box's cells for the same board (S11's cost limit), so
 * finer air cells for a grille's narrow slots never cost more than the preregistration allows.
 */
const OWN_CASE_MOST_CELLS_SHARE = 1.6;
/**
 * The cells of the bench's starter box round a board: 0.3.0's box, BENCH_CASE_MARGIN_MM round the board on its usual
 * cells, as the starter box lays it out. S11 measures your case's cost against this box, whatever case is loaded, so a
 * roomy case's own air room never raises its budget.
 */
function benchStarterBoxCells(d: Device): number {
  const bench: Device = { ...d, caseMarginMm: BENCH_CASE_MARGIN_MM };
  const cellMm = usualAirCellMm(bench);
  return Math.round((bench.board.lengthMm + 2 * BENCH_CASE_MARGIN_MM) / cellMm) * Math.round(insideWidthMm(bench) / cellMm);
}
/**
 * Air cell size, mm, for the device in the case of this shape (the device's case margin is that case's air room): finer
 * than the usual cell where the case's openings are too narrow for it (a grille's slots), as far as
 * OWN_CASE_MOST_CELLS_SHARE of the bench's starter box cells allows. An import calls this with a shape not yet on the
 * device, so it reads the cells from the new case and never from the one the device had before.
 */
export function ownCaseAirCellMm(d: Device, geometry: THREE.BufferGeometry): number {
  return airCellForOpenings(geometry, { ...d.board, tallestPartMm: tallestPartMm(d) }, usualAirCellMm(d), AIR_CELL_MIN_MM, OWN_CASE_MOST_CELLS_SHARE * benchStarterBoxCells(d));
}
/**
 * Air cell size for a device, mm: in your own case, ownCaseAirCellMm for its shape. Open air sizes its cells as a board
 * opened in open air from the bench does (the bench's margin), since a margin kept from a case the board was in before
 * has nothing to do with the open-air grid, which has its own room round the board (openAirGrid).
 */
export function airCellMm(d: Device): number {
  const s = surroundingsOf(d);
  if (s === 'open_air') return usualAirCellMm({ ...d, caseMarginMm: BENCH_CASE_MARGIN_MM });
  const geometry = s === 'own_case' && d.enclosure ? meshRegistry.get(d.enclosure.meshId) : undefined;
  return geometry ? ownCaseAirCellMm(d, geometry) : usualAirCellMm(d);
}
/**
 * The open-air grid on cells of cellMm: the board plus the room margin the preregistration sets (20 mm, or a quarter of
 * the board's longer side), centered on the board, every edge open to the room.
 */
function openAirGrid(d: Device, cellMm: number): { nx: number; ny: number; originMm: [number, number] } {
  const marginMm = Math.max(20, 0.25 * Math.max(d.board.lengthMm, d.board.widthMm));
  const nx = Math.round((d.board.lengthMm + 2 * marginMm) / cellMm);
  const ny = Math.round((d.board.widthMm + 2 * marginMm) / cellMm);
  return { nx, ny, originMm: [(d.board.lengthMm - nx * cellMm) / 2, (d.board.widthMm - ny * cellMm) / 2] };
}
/**
 * The sealed twin (DeviceSim.relaxSealedTwin) has settled once its films shed its parts' watts to within this share,
 * or, with next to no watts, within what this share of a degree over the whole board would shed, and it has run
 * SEALED_TWIN_TIME_CONSTANTS of the board's time constants since it last woke. Its heat books are the measure of the
 * heat it holds, not a sweep's largest change, since that stops falling at the float grid's own noise, which grows
 * with the board's temperature (on a board near 350 °C some cell moves by more than 1e-4 °C in every sweep).
 */
const SEALED_TWIN_BOOKS_SHARE = 1e-4;
/**
 * The board's time constants in heat sweeps (relaxTimeConstantSweeps) the sealed twin runs after it wakes before it may
 * count as settled. The books alone can't see a change that only moves heat about on the board: more copper or a
 * thicker board leaves the twin shedding its parts' watts exactly, from the old spread of temperatures, so its books
 * close at once though it has not moved toward the new board (BUILD-LOG-R8-heat.md). After this many time constants
 * any change has shrunk by e^-10, under 0.005 °C for a 100 °C change.
 */
const SEALED_TWIN_TIME_CONSTANTS = 10;
/**
 * Heat sweeps a tick for the sealed twin while it holds no reading (DeviceSim.relaxSealedTwin): it settles within a few
 * hundred ticks at this rate, and costs a few percent of a tick (S11) until it stops.
 */
const SEALED_TWIN_SWEEPS = 5;
/** Film coefficient of the board's underside, W/(m²·K): still air in the case below the board. */
const H_UNDERSIDE = 6;
/** Lattice inlet speed used for every real inlet speed (results scale with it). */
const U_LATTICE = 0.08;
/**
 * The lattice's relaxation time in the starter box and your case: with the same cells (airCellMm) and the same lattice
 * speed (U_LATTICE, slowed the same way on a breakdown), both run at the starter box's lattice Reynolds number,
 * u·L/ν with ν = (τ − ½)/3, so your case settles and separates round parts as the starter box does.
 */
const FLOW_TAU = 0.53;
/**
 * Open air does not follow that rule yet. At the starter box's lattice Reynolds number the open grid's wake behind the
 * demo's parts never settles (it sheds), and the heat the air carries off swings by a few percent from tick to tick,
 * past S5's 1 % books. It keeps the build's slower, more viscous lattice (about a third of the starter box's lattice
 * Reynolds number), which settles on the demo board, by the referee's ruling for 0.3.1 (BUILD-LOG.md, fix round 2): the
 * open-air notes say it is a more damped solve. Behind a real board's parts its wake can still shed (a known limit for
 * 0.3.1, BUILD-LOG-R4-physics.md); a steadier collision model at one shared rule is the next step.
 */
const OPEN_AIR_TAU = 0.56;
const OPEN_AIR_U_LATTICE_MOST = 0.05;
/** Into the open-air grid from each of its edges. */
const OPEN_AIR_INWARD: Record<CaseWall, [number, number]> = { xMin: [1, 0], xMax: [-1, 0], yMin: [0, 1], yMax: [0, -1] };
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
  /**
   * The air inside the case before the board's own heat moves through it, °C: the room, plus sun and, sealed, the
   * board. In your case with every reading held at the case solved sealed (readingsAllSealed), the sealed case's air.
   */
  caseAirC: number;
  /**
   * Your case only (absent in the other surroundings): true when air moves through it but some part's reading is held at
   * the same case solved sealed, where that reads cooler than the moving solve, or the air solve gave up
   * (sealedReadingNote). The board's drawn field is held the same way, cell by cell.
   */
  sealedReadingShown?: boolean;
  /** Your case only: the ids of the parts whose reading is held at its value in the same case solved sealed. */
  partsHeldAtSealed?: string[];
  /** Your case only: true when the air solve gave up on the finest cells, so every reading is the case solved sealed. */
  flowGaveUp?: boolean;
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

/**
 * What the air solve's drive reads off the device: the starter box's vents and their speed, the surroundings and case,
 * and the fan's place, way and, in your case, the openings under its bore (a bigger fan covers more of a grille). A
 * change here starts the lattice again at its usual speed.
 */
const driveKey = (d: Device) => JSON.stringify([d.inlet, d.outlet, d.inletMps, surroundingsOf(d), d.enclosure?.meshId ?? null, d.fan?.onOpening ?? null, d.fan?.fromSide ?? null, !!d.fan, d.fan?.blows ?? null,
  d.fan?.onOpening !== undefined && surroundingsOf(d) === 'own_case' ? fanOpeningsOf(d) : null]);
/**
 * The board's thickness where it lays out the air grid: in your own case it sets the board's top face, and with it the
 * slice height, so a thicker board can read other walls and openings from the same case (caseFitInputs). The starter
 * box and open air lay out their grids from the board's outline alone.
 */
const caseSliceThicknessMm = (d: Device) => (surroundingsOf(d) === 'own_case' ? d.board.thicknessMm : null);
/** What the air solve reads off the device: its drive, the parts that stand in the air, which way the air runs, and in your case the board's thickness. */
const flowKey = (d: Device) => JSON.stringify([driveKey(d), d.parts, airEntersRight(d), caseSliceThicknessMm(d)]);
/** What lays out the air grid and its boundaries: while it holds (and the cells and lattice speed too), the settled flow is kept. */
const flowLayoutKey = (d: Device) => JSON.stringify([surroundingsOf(d), d.enclosure?.meshId ?? null, d.fan?.onOpening ?? null, d.fan?.fromSide ?? null, airEntersRight(d), caseSliceThicknessMm(d)]);

export class DeviceSim {
  device: Device;
  private dMm: number;
  private thermal!: { board: ThermalBoard; grid: ThermalGrid };
  private flow!: FlowState;
  private airHeat!: AirHeatState;
  /** True when the air solve runs end for end (air entering at the right): see resetFlow. */
  private mirrored = false;
  /** Lower-left corner of the air grid in board mm. */
  private flowOriginMm: [number, number] = [0, 0];
  /** Cached slice for own_case flow setup and openingFlows. */
  private ownSlice: EnclosureSlice | null = null;
  /** Area-weighted mean convective film coefficient of the board's top face from the last tick, W/(m²·K). */
  private lastMeanTopFilmWm2K = 6;
  /**
   * The board's length along the way the air runs over it, mm, for the forced film's flat plate in the starter box and
   * your case: the starter box always blows along x (the board's length); your case along its drive opening's inward
   * direction, so a fan on a front or back opening takes the board's width (open air picks its own, openAirFilmMap).
   */
  private filmLengthAlongFlowMm = 0;
  /** True when the last tick's film map took the board's heat into moving air (see heatBooks). */
  private lastFilmMoving = false;
  /**
   * Open air with a fan: 1 for each board cell whose top face gave its heat to the room's still air in the last film map,
   * where that loses more than the fan's air would (see openAirFilmMap), 0 where it gave it to the moving air.
   */
  private lastTopToRoom = new Uint8Array(0);
  /** The air speed coming into the solve, m/s (airSpeedInMps), read once per device (readDrive). */
  private inletMps = 0;
  /** The case air the board sees, °C (caseAirC), read once per device (readDrive). */
  private insideC = 25;
  /** Air cell size in use, mm: airCellMm(device), halved if the flow ever breaks down on it. */
  private airCell = 2;
  /** Lattice inlet speed in use: U_LATTICE, halved if the flow ever breaks down at it (see tick). */
  private uLattice = U_LATTICE;
  /** True once the flow broke down at the slowest lattice and the finest cells: the board is cooled as in still air until the device changes. */
  private flowGaveUp = false;
  /**
   * Your case with air meant to move through it: the same board solved as the same case sealed, side by side with the
   * moving solve, to hold each reading at (sealedReadingNote says why). Null in any other surroundings.
   */
  private sealedTwin: { board: ThermalBoard; grid: ThermalGrid } | null = null;
  /**
   * True once the sealed twin has settled for the device as it is now. It then stops relaxing, since nothing it is
   * solved from changes until the device does (set wakes it).
   */
  private sealedTwinSettled = false;
  /** Heat sweeps the sealed twin has run since it last woke (set) or started. */
  private sealedTwinSweepsSinceWake = 0;
  /**
   * The sweeps it must run since then before it may count as settled (SEALED_TWIN_TIME_CONSTANTS), read off the board
   * on its first sweeps after it wakes: only a change to the device, which wakes it, changes the board it is read off.
   */
  private sealedTwinSweepsToSettle: number | null = null;
  /** The drawn board's temperatures where the sealed twin holds it, reused from tick to tick (shownBoard). */
  private flooredBoardC = new Float32Array(0);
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
    const insideBefore = this.insideC;
    this.readDrive();
    this.wakeSealedTwin();
    this.thermal.board.sheetConductanceWPerK = sheetConductance(device.board.thicknessMm, device.board.copperLayers);
    this.thermal.board.airC = this.insideC;
    // A sealed case's air is never swept, so it starts again at the new inside temperature.
    if (insideBefore !== this.insideC) this.resetFlow(true);
    if (JSON.stringify([old.traces, old.parts, old.antenna]) !== JSON.stringify([device.traces, device.parts, device.antenna])) this.thermal.board.extraG = this.traceG();
    if (flowKey(old) !== flowKey(device)) {
      const cellBefore = this.airCell, speedBefore = this.uLattice;
      this.airCell = airCellMm(device);
      if (driveKey(old) !== driveKey(device)) this.uLattice = U_LATTICE;
      this.flowGaveUp = false;
      const keep = flowLayoutKey(old) === flowLayoutKey(device) && cellBefore === this.airCell && speedBefore === this.uLattice;
      this.resetFlow(keep);
    }
    if (JSON.stringify([old.screws, old.press, old.board]) !== JSON.stringify([device.screws, device.press, device.board])) this.flexDirty = true;
    this.antennaModel = patchModel(device.antenna);
  }

  /**
   * Read, once per device, what every tick and reading takes from it: the air speed coming into the solve and the case
   * air. In your case both come from the case's slice, which is too dear to read on every tick.
   */
  private readDrive(): void {
    this.inletMps = airSpeedInMps(this.device);
    this.insideC = caseAirC(this.device);
  }

  private rebuild(): void {
    const d = this.device;
    this.readDrive();
    const board: ThermalBoard = { lengthMm: d.board.lengthMm, widthMm: d.board.widthMm, sheetConductanceWPerK: sheetConductance(d.board.thicknessMm, d.board.copperLayers), airC: this.insideC };
    this.thermal = { board, grid: emptyGrid(board, this.dMm) };
    board.extraG = this.traceG();
    this.sealedTwin = null;
    this.wakeSealedTwin();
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
    const surr = surroundingsOf(d);
    const a = this.airCell;
    const prev = keepVelocities ? this.flow : null;
    if (surr === 'open_air') this.resetOpenAirFlow(prev);
    else if (surr === 'own_case') this.resetOwnCaseFlow(prev);
    else this.resetStarterBoxFlow(prev, a);
  }

  /**
   * Parts that stand in the air (blocksTheAir) as solid cells on an open grid whose lower-left corner is originMm, clipped to the
   * board (an overhanging connector doesn't seal the gap beside the board) and never thinner than one cell, so a narrow
   * tall part stays in the air's way on a coarse grid.
   */
  private addParts(setup: FlowSetup, originMm: [number, number]): void {
    const d = this.device, cell = setup.dMm;
    const clipX = (mm: number) => Math.min(Math.max(mm, 0), d.board.lengthMm);
    const clipY = (mm: number) => Math.min(Math.max(mm, 0), d.board.widthMm);
    for (const p of d.parts) {
      if (!blocksTheAir(p)) continue;
      const i0 = Math.round((clipX(p.xMm) - originMm[0]) / cell), j0 = Math.round((clipY(p.yMm) - originMm[1]) / cell);
      const i1 = Math.max(i0 + 1, Math.round((clipX(p.xMm + p.wMm) - originMm[0]) / cell));
      const j1 = Math.max(j0 + 1, Math.round((clipY(p.yMm + p.dMm) - originMm[1]) / cell));
      addSolid(setup, i0, j0, i1, j1);
    }
  }

  /** Keep the settled flow where a cell is still open air: a change re-settles in a few hundred steps, not thousands. */
  private keepSettledFlow(prev: FlowState | null): void {
    if (!prev || prev.f.length !== this.flow.f.length) return;
    const solid = this.flow.setup.solid;
    for (let k = 0; k < solid.length; k++) if (!solid[k] && !prev.setup.solid[k]) for (let q = 0; q < 9; q++) this.flow.f[k * 9 + q] = prev.f[k * 9 + q];
  }

  /**
   * Open air: the open-air grid (openAirGrid). A fan sets a uniform breeze coming into the grid across one edge, and
   * every other edge is open to the room: blowing in, the breeze comes in across the fan's own edge; drawing air toward
   * it, the fan pulls room air across the board from the far side, so the same breeze comes in across the opposite edge
   * (the referee's ruling for 0.3.1, which replaced an outflow edge that never settled). Still room air moves no air in
   * the solve (its film coefficients come from the plate correlations instead).
   */
  private resetOpenAirFlow(prev: FlowState | null): void {
    const d = this.device;
    this.ownSlice = null;
    this.mirrored = false;
    const cell = this.airCell;
    const { nx, ny, originMm } = openAirGrid(d, cell);
    this.flowOriginMm = originMm;
    const solid = new Uint8Array(nx * ny);
    const velocityCells: VelocityCell[] = [];
    const pressureCells: PressureCell[] = [];
    const fan = d.fan;
    const uIn = fan ? Math.min(this.uLattice, OPEN_AIR_U_LATTICE_MOST) : 0;
    const setup: FlowSetup = { nx, ny, dMm: cell, inlet: [0, 0], outlet: [0, 0], uIn, tau: OPEN_AIR_TAU, solid, velocityCells, pressureCells };
    this.addParts(setup, originMm);
    let inletCells: Uint8Array | undefined;
    if (fan) {
      const inflowSide = openAirInflowSide(fan);
      const [inX, inY] = OPEN_AIR_INWARD[inflowSide];
      const vx = inX * uIn, vy = inY * uIn;
      setup.initVelocity = [vx, vy];
      inletCells = new Uint8Array(nx * ny);
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const onLeft = i === 0, onRight = i === nx - 1, onBottom = j === 0, onTop = j === ny - 1;
          if (!onLeft && !onRight && !onBottom && !onTop) continue;
          const k = j * nx + i;
          const neighbor = (onBottom ? 1 : onTop ? ny - 2 : j) * nx + (onLeft ? 1 : onRight ? nx - 2 : i);
          const onInflowEdge = (inflowSide === 'xMin' && onLeft) || (inflowSide === 'xMax' && onRight) || (inflowSide === 'yMin' && onBottom) || (inflowSide === 'yMax' && onTop);
          if (onInflowEdge) {
            velocityCells.push({ k, neighbor, ux: vx, uy: vy });
            inletCells[k] = 1;
          } else {
            pressureCells.push({ k, neighbor });
          }
        }
      }
    }
    this.flow = startFlow(setup);
    this.airHeat = startAirHeat({ nx, ny, dM: cell * 1e-3, layerM: AIR_LAYER_MM * 1e-3, solid, inlet: [0, 0], outlet: [0, 0], openEdges: true, inletCells }, d.airC, prev ? this.airHeat : null);
    this.keepSettledFlow(prev);
  }

  /**
   * Your case: its sliced walls on a grid with a ring of room air whose edges are open to the room. A fan over one
   * opening sets the air's speed there (in or out); with no fan and two or more openings the natural draft comes in by
   * the opening nearest the board's left end; with fewer the case is sealed and no air moves.
   */
  private resetOwnCaseFlow(prev: FlowState | null): void {
    const d = this.device;
    const a = this.airCell;
    const slice = caseSlice(d, a);
    this.ownSlice = slice;
    this.mirrored = false;
    const { nx, ny, originMm } = slice;
    this.flowOriginMm = [originMm[0], originMm[1]];
    const solid = slice.wall.slice();
    const velocityCells: VelocityCell[] = [];
    const pressureCells: PressureCell[] = [];
    let inletCells: Uint8Array | undefined;
    const moving = !ownCaseSealed(d);
    const uIn = moving ? this.uLattice : 0;
    const setup: FlowSetup = { nx, ny, dMm: a, inlet: [0, 0], outlet: [0, 0], uIn, tau: FLOW_TAU, solid, velocityCells, pressureCells };
    this.addParts(setup, originMm);
    this.filmLengthAlongFlowMm = d.board.lengthMm;
    if (moving) {
      // The fan drives every opening under its bore (a grille's holes); the natural draft comes in by one opening.
      const drives = (d.fan ? fanOpeningsOf(d, slice.openings) : [draftEntryIndex(d)]).map((i) => slice.openings[i]);
      if (drives[0].inwardY !== 0) this.filmLengthAlongFlowMm = d.board.widthMm;
      const dir = d.fan?.blows === 'out' ? -1 : 1;
      if (dir === 1) inletCells = new Uint8Array(nx * ny);
      for (const drive of drives) {
        for (const k of drive.cells) {
          const neighbor = k + drive.inwardX + drive.inwardY * nx;
          // A part just inside the opening shuts that cell of it, as a part across a starter box vent does.
          if (solid[neighbor]) {
            solid[k] = 1;
            continue;
          }
          velocityCells.push({ k, neighbor, ux: drive.inwardX * dir * uIn, uy: drive.inwardY * dir * uIn });
          if (inletCells) inletCells[k] = 1;
        }
      }
      // Every outer edge cell of the grid is open to room pressure.
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const onLeft = i === 0, onRight = i === nx - 1, onBottom = j === 0, onTop = j === ny - 1;
          if (!onLeft && !onRight && !onBottom && !onTop) continue;
          pressureCells.push({ k: j * nx + i, neighbor: (onBottom ? 1 : onTop ? ny - 2 : j) * nx + (onLeft ? 1 : onRight ? nx - 2 : i) });
        }
      }
    }
    this.flow = startFlow(setup);
    this.airHeat = startAirHeat({ nx, ny, dM: a * 1e-3, layerM: AIR_LAYER_MM * 1e-3, solid, inlet: [0, 0], outlet: [0, 0], wall: slice.wall, openEdges: true, inletCells }, this.insideC, prev ? this.airHeat : null);
    this.keepSettledFlow(prev);
  }

  /** The starter box: 0.3.0's box, unchanged. */
  private resetStarterBoxFlow(prev: FlowState | null, a: number): void {
    const d = this.device;
    this.ownSlice = null;
    this.filmLengthAlongFlowMm = d.board.lengthMm;
    this.flowOriginMm = [-d.caseMarginMm, -d.caseMarginMm];
    const nx = Math.round((d.board.lengthMm + 2 * d.caseMarginMm) / a);
    const ny = Math.round(insideWidthMm(d) / a);
    const cell = (mm: number) => Math.round((mm + d.caseMarginMm) / a);
    const opening = (v: Device['inlet']): [number, number] => (v ? [Math.max(1, cell(v.yMm - v.openMm / 2)), Math.min(ny - 1, cell(v.yMm + v.openMm / 2))] : [0, 0]);
    // The air solve always takes air in at its left wall. Air going right to left is solved mirrored end for end: the
    // right vent becomes its inlet, and each part sits at the board's length less its far edge.
    this.mirrored = airEntersRight(d);
    const [entry, exit] = this.mirrored ? [d.outlet, d.inlet] : [d.inlet, d.outlet];
    const setup = boxSetup(nx, ny, a, opening(entry), opening(exit), d.inlet && d.outlet ? this.uLattice : 0, FLOW_TAU);
    // Parts block the air only over the board: one that overhangs the edge (an edge-mount connector) must not seal a vent,
    // because the gap between board and case wall is where the air goes round.
    const clipX = (mm: number) => Math.min(Math.max(mm, 0), d.board.lengthMm), clipY = (mm: number) => Math.min(Math.max(mm, 0), d.board.widthMm);
    const solveX = (mm: number) => (this.mirrored ? d.board.lengthMm - mm : mm);
    for (const p of d.parts) {
      if (!blocksTheAir(p)) continue;
      const [x0, x1] = [solveX(p.xMm), solveX(p.xMm + p.wMm)].sort((m, n) => m - n);
      addSolid(setup, cell(clipX(x0)), cell(clipY(p.yMm)), cell(clipX(x1)), cell(clipY(p.yMm + p.dMm)));
    }
    // A vent cell with a part just inside it is shut by that part.
    for (const [j0, j1, i, inner] of [[...setup.inlet, 0, 1], [...setup.outlet, nx - 1, nx - 2]]) for (let j = j0; j < j1; j++) if (setup.solid[j * nx + inner]) setup.solid[j * nx + i] = 1;
    this.flow = startFlow(setup);
    this.airHeat = startAirHeat({ nx, ny, dM: a * 1e-3, layerM: AIR_LAYER_MM * 1e-3, solid: setup.solid, inlet: setup.inlet, outlet: setup.outlet }, this.insideC, prev ? this.airHeat : null);
    this.keepSettledFlow(prev);
  }

  /** A bend solve in progress, run a slice per tick so the page keeps drawing. */
  private flexJob: FlexJob | null = null;

  /**
   * Run a slice of work: some flow steps, heat sweeps fed by the current air, and the flex solve when it changed.
   * flexBudgetMs caps the time the bend solve may take in this tick; the board bends in over the next frames.
   */
  tick(flowSteps = 20, heatSweeps = 30, flexBudgetMs = Infinity): void {
    const d = this.device;
    const moving = this.inletMps > 0 && !this.flowGaveUp;
    if (moving) {
      stepFlow(this.flow, flowSteps);
      // A gap a few cells wide that the air must all squeeze through (a part across the vent) can outrun what the
      // lattice can carry, and the flow breaks down. Then slow the lattice (down to U_LATTICE_LEAST), or after that
      // halve the cells (down to AIR_CELL_MIN_MM), and start over.
      if (!this.flowFinite()) {
        if (this.uLattice / 2 >= U_LATTICE_LEAST) this.uLattice /= 2;
        else if (this.airCell / 2 >= AIR_CELL_MIN_MM) this.airCell /= 2;
        else this.flowGaveUp = true;
        this.resetFlow(false);
        if (!this.flowGaveUp) stepFlow(this.flow, flowSteps);
      }
    }
    // If even the finest cells cannot carry it, the board is cooled as in still air rather than by a broken flow.
    const flowing = moving && !this.flowGaveUp && this.flowFinite();
    const h = this.filmMap(flowing, heatSweeps);
    const sources: HeatSource[] = d.parts.filter((p) => p.watts > 0).map((p) => ({ xMm: p.xMm, yMm: p.yMm, wMm: p.wMm, hMm: p.dMm, watts: p.watts }));
    // In open air the sun heats the board's whole top face, evenly.
    const sunW = openAirSunW(d);
    if (sunW > 0) sources.push({ xMm: 0, yMm: 0, wMm: d.board.lengthMm, hMm: d.board.widthMm, watts: sunW });
    relax(this.thermal.grid, this.thermal.board, sources, h, heatSweeps);
    this.relaxSealedTwin(sources, heatSweeps);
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
   * airSweeps times from the board as it is; the underside sees the room. Still air: the room on both faces. Open air
   * has its own map (openAirFilmMap); the starter box and your case keep 0.3.0's, your case with the flat plate's
   * length taken along the way its air runs (filmLengthAlongFlowMm).
   */
  private filmMap(moving: boolean, airSweeps: number): Float32Array {
    this.lastFilmMoving = moving;
    if (surroundingsOf(this.device) === 'open_air') return this.openAirFilmMap(moving, airSweeps);
    const g = this.thermal.grid, a = this.flow.setup;
    const inletMps = this.inletMps;
    const speed = moving ? speedMps(this.flow, inletMps) : null;
    const out = new Float32Array(g.nx * g.ny);
    // The air cell over each board cell (the air grid is coarser and starts at the case wall).
    const airOf = this.airCellOfBoard();
    const n = a.nx * a.ny, cellArea = (g.dMm * 1e-3) ** 2;
    const boardG = new Float32Array(n), boardGT = new Float32Array(n), tops = new Float32Array(g.nx * g.ny);
    let topSum = 0;
    for (let k = 0; k < g.nx * g.ny; k++) {
      const ka = airOf[k], top = airFilmCoefficient(speed ? speed[ka] : 0, this.filmLengthAlongFlowMm);
      out[k] = top + H_UNDERSIDE;
      tops[k] = top;
      topSum += top;
      boardG[ka] += top * cellArea; boardGT[ka] += top * cellArea * g.t[k];
    }
    this.lastMeanTopFilmWm2K = topSum / (g.nx * g.ny);
    // Still air (or a flow that broke down for now): the board sees the case's air, and so does the drawn air layer.
    if (!speed) { this.thermal.board.ambientC = undefined; this.airHeat.t.fill(this.insideC); return out; }
    const scale = inletMps / a.uIn;
    const ux = new Float32Array(n), uy = new Float32Array(n);
    for (let k = 0; k < n; k++) { ux[k] = this.flow.ux[k] * scale; uy[k] = this.flow.uy[k] * scale; }
    // Air comes in at the room's temperature, warmed by the sun on the case.
    const insideC = this.insideC;
    sweepAirHeat(this.airHeat, ux, uy, boardG, boardGT, insideC, airSweeps);
    const amb = (this.thermal.board.ambientC ??= new Float32Array(g.nx * g.ny));
    for (let k = 0; k < g.nx * g.ny; k++) {
      const top = tops[k];
      amb[k] = (top * this.airHeat.t[airOf[k]] + H_UNDERSIDE * insideC) / (top + H_UNDERSIDE);
    }
    return out;
  }

  /**
   * Open air: each face loses heat by natural convection and by radiation to the room (the plate correlations of
   * stillPlateFilmCoefficients), and a fan only adds to that. On each board cell the top face's convection is whichever
   * loses more heat: the fan's forced film (the flat plate, along the way it blows) into the air layer's temperature,
   * h_forced·(T − T_air), or still air's natural film into the room, h_natural·(T − T_room). In a warm wake the air
   * layer is close to the board, and the forced film into it can lose less than still air would, so taking the larger
   * loss means a fan can never make a cell do worse than still air. Radiation stays on both faces in every mode, to
   * the room, and so does the underside's convection.
   *
   * Taking the larger is the limit of the mixed-convection power law (h_f^n + h_n^n)^(1/n) as n grows. The common
   * n = 3 adds about 5 % to the forced film over a board in a fan's air, which would take the film off the flat plate
   * formula that S6 holds it to (see BUILD-LOG.md, fix round 1, F3).
   */
  private openAirFilmMap(moving: boolean, airSweeps: number): Float32Array {
    const d = this.device, g = this.thermal.grid, a = this.flow.setup;
    const plate = stillPlateConstants(d.board.lengthMm, d.board.widthMm, d.airC);
    const out = new Float32Array(g.nx * g.ny);
    const speed = moving ? speedMps(this.flow, this.inletMps) : null;
    const airOf = speed ? this.airCellOfBoard() : null;
    const fromSide = d.fan?.fromSide;
    const lengthAlongFlowMm = fromSide === 'yMin' || fromSide === 'yMax' ? d.board.widthMm : d.board.lengthMm;
    const n = a.nx * a.ny, cellArea = (g.dMm * 1e-3) ** 2;
    const boardG = new Float32Array(n), boardGT = new Float32Array(n), intoAir = new Float32Array(g.nx * g.ny);
    if (this.lastTopToRoom.length !== g.nx * g.ny) this.lastTopToRoom = new Uint8Array(g.nx * g.ny);
    let topSum = 0;
    for (let k = 0; k < g.nx * g.ny; k++) {
      const still = stillPlateFilmCoefficients(g.t[k], d.airC, d.board.lengthMm, d.board.widthMm, plate);
      let top = still.topConv;
      this.lastTopToRoom[k] = 1;
      if (speed) {
        const forced = forcedPlateFilm(speed[airOf![k]], lengthAlongFlowMm);
        // Each loss at this tick's start: the board as it is, the air layer as the last sweep left it.
        if (forced * (g.t[k] - this.airHeat.t[airOf![k]]) >= still.topConv * (g.t[k] - d.airC)) {
          top = forced;
          intoAir[k] = forced;
          this.lastTopToRoom[k] = 0;
          boardG[airOf![k]] += forced * cellArea;
          boardGT[airOf![k]] += forced * cellArea * g.t[k];
        }
      }
      out[k] = top + still.rad + still.bottomConv + still.rad;
      topSum += top;
    }
    this.lastMeanTopFilmWm2K = topSum / (g.nx * g.ny);
    if (!speed) { this.thermal.board.ambientC = undefined; this.airHeat.t.fill(d.airC); return out; }
    const scale = this.inletMps / a.uIn;
    const ux = new Float32Array(n), uy = new Float32Array(n);
    for (let k = 0; k < n; k++) { ux[k] = this.flow.ux[k] * scale; uy[k] = this.flow.uy[k] * scale; }
    sweepAirHeat(this.airHeat, ux, uy, boardG, boardGT, d.airC, airSweeps);
    const amb = (this.thermal.board.ambientC ??= new Float32Array(g.nx * g.ny));
    for (let k = 0; k < g.nx * g.ny; k++) {
      const toRoom = out[k] - intoAir[k];
      amb[k] = (intoAir[k] * this.airHeat.t[airOf![k]] + toRoom * d.airC) / out[k];
    }
    return out;
  }

  /**
   * Your case with air meant to move through it: relax the sealed twin as the sealed case is solved (no air moving,
   * both faces' still films into the sealed case's air, ownCaseSealedAirC). The board shown (shownBoard) holds each
   * part's reading, and each drawn cell, at the twin's wherever the twin is cooler; once the air solve has given up,
   * the twin is the whole reading. Anywhere else the twin is dropped.
   *
   * It is weighed from the first tick. While it holds a reading it relaxes at the tick's own heat sweeps, so it warms
   * (or cools, from a hotter board) in step with the moving solve, and a reading never shows the moving solve above the
   * sealed one and then drops to it; while it holds none, a few sweeps a tick (SEALED_TWIN_SWEEPS) settle it at little
   * cost (S11). Once settled it stops, so it costs nothing until a change to the device wakes it.
   */
  private relaxSealedTwin(sources: HeatSource[], heatSweeps: number): void {
    const d = this.device;
    if (surroundingsOf(d) !== 'own_case' || this.inletMps <= 0) {
      this.sealedTwin = null;
      this.wakeSealedTwin();
      return;
    }
    if (this.sealedTwinSettled) return;
    const main = this.thermal;
    // The twin starts from the moving solve's board, so it settles from where the person's board is now.
    this.sealedTwin ??= { board: main.board, grid: { ...main.grid, t: main.grid.t.slice() } };
    const twin = this.sealedTwin;
    // The board as the moving solve has it now (a thicker board, a trace), round the sealed case's air on both faces.
    twin.board = { ...main.board, airC: ownCaseSealedAirC(d), ambientC: undefined };
    const h = airFilmCoefficient(0, d.board.lengthMm) + H_UNDERSIDE;
    const sealed = this.partMaxima(twin.grid), moving = this.partMaxima(main.grid);
    // Once the air solve has given up, the twin is the whole reading; before, it holds the parts it reads cooler.
    const holdsAReading = this.flowGaveUp || Object.keys(moving).some((id) => sealed[id] < moving[id]);
    const sweeps = holdsAReading ? heatSweeps : Math.min(heatSweeps, SEALED_TWIN_SWEEPS);
    relax(twin.grid, twin.board, sources, h, sweeps);
    this.sealedTwinSweepsSinceWake += sweeps;
    this.sealedTwinSweepsToSettle ??= SEALED_TWIN_TIME_CONSTANTS * relaxTimeConstantSweeps(twin.grid, twin.board, h);
    if (this.sealedTwinSweepsSinceWake < this.sealedTwinSweepsToSettle) return;
    const partsW = sources.reduce((sum, s) => sum + s.watts, 0);
    const cellArea = (twin.grid.dMm * 1e-3) ** 2;
    let shedW = 0;
    for (let k = 0; k < twin.grid.t.length; k++) shedW += h * cellArea * (twin.grid.t[k] - twin.board.airC);
    const filmWPerK = h * cellArea * twin.grid.t.length;
    this.sealedTwinSettled = Math.abs(shedW - partsW) <= SEALED_TWIN_BOOKS_SHARE * Math.max(partsW, filmWPerK);
  }

  /** The device changed (or the twin started or was dropped): the sealed twin relaxes again, its sweeps counted afresh. */
  private wakeSealedTwin(): void {
    this.sealedTwinSettled = false;
    this.sealedTwinSweepsSinceWake = 0;
    this.sealedTwinSweepsToSettle = null;
  }

  /**
   * The board the readings, the drawn field and the heat books come from. In your case with air moving, each part's
   * reading is the cooler of its moving and its sealed reading, and each drawn cell the cooler of the two solves' (the
   * referee's ruling, fix round 7): parts that really cool keep their moving reading. Once the air solve has given up,
   * the sealed twin is the whole board. Anywhere else, the moving solve as it is.
   */
  private shownBoard(): { grid: ThermalGrid; partTempC: Record<string, number>; held: string[]; flowGaveUp: boolean } {
    const main = this.thermal.grid, moving = this.partMaxima(main), twin = this.sealedTwin?.grid;
    if (!twin) return { grid: main, partTempC: moving, held: [], flowGaveUp: false };
    const sealed = this.partMaxima(twin);
    if (this.flowGaveUp) return { grid: twin, partTempC: sealed, held: Object.keys(sealed), flowGaveUp: true };
    const held = Object.keys(moving).filter((id) => sealed[id] < moving[id]);
    const partTempC: Record<string, number> = {};
    for (const id of Object.keys(moving)) partTempC[id] = Math.min(moving[id], sealed[id]);
    if (this.flooredBoardC.length !== main.t.length) this.flooredBoardC = new Float32Array(main.t.length);
    const t = this.flooredBoardC;
    for (let k = 0; k < t.length; k++) t[k] = Math.min(main.t[k], twin.t[k]);
    return { grid: { ...main, t }, partTempC, held, flowGaveUp: false };
  }

  /** Each part's hottest board cell on this grid, °C. */
  private partMaxima(g: ThermalGrid): Record<string, number> {
    const partTempC: Record<string, number> = {};
    for (const p of this.device.parts) {
      let max = -Infinity;
      for (let j = Math.floor(p.yMm / g.dMm); j < Math.ceil((p.yMm + p.dMm) / g.dMm); j++)
        for (let i = Math.floor(p.xMm / g.dMm); i < Math.ceil((p.xMm + p.wMm) / g.dMm); i++)
          if (i >= 0 && j >= 0 && i < g.nx && j < g.ny) max = Math.max(max, g.t[j * g.nx + i]);
      partTempC[p.id] = max;
    }
    return partTempC;
  }

  /**
   * True when the air the solve carries is moving air to draw and read: air comes in, and the flow hasn't given up
   * (the board is then cooled as in still air, so the fan's first, never settled air must not show).
   */
  private airDrawnMoving(): boolean {
    return this.inletMps > 0 && !this.flowGaveUp;
  }

  private flowFinite(): boolean {
    const u = this.flow.ux;
    for (let k = 0; k < u.length; k++) if (!Number.isFinite(u[k])) return false;
    return true;
  }

  private airOfKey = '';
  private airOf = new Int32Array(0);
  private airCellOfBoard(): Int32Array {
    const g = this.thermal.grid, a = this.flow.setup;
    const ox = this.flowOriginMm[0], oy = this.flowOriginMm[1];
    const key = `${g.nx},${g.ny},${g.dMm},${a.nx},${a.ny},${a.dMm},${ox},${oy},${this.mirrored}`;
    if (key !== this.airOfKey) {
      this.airOfKey = key;
      this.airOf = new Int32Array(g.nx * g.ny);
      for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
        const iaUnmirrored = Math.min(a.nx - 1, Math.max(0, Math.floor(((i + 0.5) * g.dMm - ox) / a.dMm)));
        const ia = this.mirrored ? a.nx - 1 - iaUnmirrored : iaUnmirrored;
        const ja = Math.min(a.ny - 1, Math.max(0, Math.floor(((j + 0.5) * g.dMm - oy) / a.dMm)));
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
    const g = this.thermal.grid, f = this.flow;
    const { nx, ny } = f.setup;
    // A mirrored solve is turned back end for end for drawing, its air going the other way.
    const drawn = <T extends Float32Array | Uint8Array>(v: T, sign = 1): T => {
      if (!this.mirrored) return v;
      const out = v.slice() as T;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = sign * v[j * nx + nx - 1 - i];
      return out;
    };
    const moving = this.airDrawnMoving();
    const inletMps = this.inletMps;
    return {
      board: { nx: g.nx, ny: g.ny, dMm: g.dMm, tempC: this.shownBoard().grid.t, deflectMm: this.deflect, strainMicro: this.strain },
      air: { nx, ny, dMm: f.setup.dMm, originMm: [this.flowOriginMm[0], this.flowOriginMm[1]], uIn: f.setup.uIn, speed: drawn(moving ? speedMps(f, inletMps) : new Float32Array(f.ux.length)), ux: drawn(f.ux, -1), uy: drawn(f.uy), solid: drawn(f.setup.solid), tempC: drawn(this.airHeat.t) },
      antenna: this.antennaModel,
    };
  }

  /**
   * Flow through each opening in own_case, m³/s of air at the room's density, positive into the case. It is the mass
   * flow the solve itself carries through the opening: density times velocity into the case, summed over every open
   * cell of the solver's grid on the opening's line through the wall's gap (its own cells, and any open cell beside
   * them on that line within a cell of the opening's ends, where a partly covered cell lets air by too). On the opening
   * that drives the air (the fan's, or the natural draft's way in) the line is one cell further in, and runs on along
   * the wall's inside face: the drive sets the velocity on the opening's own cells, so the air that really crosses is
   * what the cells just inside carry, and some of it spreads along the wall before it does. The lattice is slightly
   * compressible at a fan's speeds, so velocity alone, without density, would not balance. A cell on two openings'
   * lines counts once, for the nearer opening.
   */
  openingFlows(): Array<CaseOpening & { inM3s: number }> {
    const d = this.device;
    if (surroundingsOf(d) !== 'own_case' || !this.ownSlice) throw new Error('Flows through openings are read in your own case only.');
    if (!airMoving(d) || this.flow.setup.uIn <= 0 || this.flowGaveUp) {
      return this.ownSlice.openings.map(({ wall, centerMm, widthMm }) => ({ wall, centerMm, widthMm, inM3s: 0 }));
    }
    const { nx, ny, dMm, solid, uIn } = this.flow.setup;
    const scale = airSpeedInMps(d) / uIn;
    const cellAreaM2 = (dMm * 1e-3) * (AIR_LAYER_MM * 1e-3);
    const drives = new Set(d.fan ? fanOpeningsOf(d, this.ownSlice.openings) : [draftEntryIndex(d)]);
    const openings = this.ownSlice.openings.map((o, index) => {
      const alongX = o.wall === 'yMin' || o.wall === 'yMax';
      const alongStep = alongX ? 1 : nx, alongCells = alongX ? nx : ny;
      const alongOf = (k: number) => (alongX ? k % nx : Math.floor(k / nx));
      const originAlong = alongX ? this.flowOriginMm[0] : this.flowOriginMm[1];
      const firstAlong = Math.floor((o.centerMm - o.widthMm / 2 - originAlong) / dMm) - 1;
      const lastAlong = Math.ceil((o.centerMm + o.widthMm / 2 - originAlong) / dMm);
      const inward = o.inwardX + o.inwardY * nx;
      const drive = drives.has(index);
      const line = new Set((drive ? o.cells.map((k) => k + inward) : o.cells).filter((k) => !solid[k]));
      // The line runs on along the wall while it is open air: within a cell of the opening's ends, and on the drive's
      // line also wherever the wall lies just outside it, so the drive's air that spreads along the wall's inside face
      // is counted where it crosses, but another opening's mouth on the same wall is not.
      const stays = (m: number, along: number) => (along >= firstAlong && along <= lastAlong) || (drive && solid[m - inward] === 1);
      for (const k of [...line]) {
        for (const dir of [1, -1]) {
          for (let along = alongOf(k) + dir, m = k + dir * alongStep; along >= 0 && along < alongCells && !solid[m] && !line.has(m) && stays(m, along); along += dir, m += dir * alongStep) line.add(m);
        }
      }
      // How far a cell's middle is from the opening's middle along its wall, mm.
      const offCenterMm = (k: number) => Math.abs((alongOf(k) + 0.5) * dMm + originAlong - o.centerMm);
      return { o, line, offCenterMm };
    });
    // A grille's webs can be thinner than an air cell, so the cell between two of its holes is open and lies on both
    // holes' lines: each cell is counted once, for the opening whose middle it is nearest, or the case's books would
    // count that air twice (fix round 7, A/P3-2: a honeycomb read more air out than in).
    const ownerOf = new Map<number, number>();
    openings.forEach(({ line, offCenterMm }, index) => {
      for (const k of line) {
        const owner = ownerOf.get(k);
        if (owner === undefined || offCenterMm(k) < openings[owner].offCenterMm(k)) ownerOf.set(k, index);
      }
    });
    return openings.map(({ o, line }, index) => {
      let inM3s = 0;
      for (const k of line) if (ownerOf.get(k) === index) inM3s += this.flow.rho[k] * (this.flow.ux[k] * o.inwardX + this.flow.uy[k] * o.inwardY) * scale * cellAreaM2;
      return { wall: o.wall, centerMm: o.centerMm, widthMm: o.widthMm, inM3s };
    });
  }

  /**
   * Energy balance of the board and air model: parts' watts and the sun the board's top face takes in (open air only,
   * openAirSunW) in, and each loss route out. Where your case shows its sealed reading (sealedReadingShown), these are
   * the sealed solve's books.
   */
  heatBooks(): { partsW: number; sunW: number; lossesW: Record<string, number> } {
    const d = this.device;
    const g = this.thermal.grid;
    const cellArea = (g.dMm * 1e-3) ** 2;
    const partsW = d.parts.reduce((w, p) => w + p.watts, 0);
    const sunW = openAirSunW(d);
    const airCarries = () => {
      const scale = this.inletMps / this.flow.setup.uIn;
      const ux = Float32Array.from(this.flow.ux, (v) => v * scale);
      const uy = Float32Array.from(this.flow.uy, (v) => v * scale);
      return boundaryHeatOutW(this.airHeat, ux, uy, surroundingsOf(d) === 'open_air' ? d.airC : this.insideC);
    };
    if (surroundingsOf(d) === 'open_air') {
      // The routes of openAirFilmMap: radiation from both faces and the underside's convection go to the room; the top
      // face's convection goes into the air that the fan carries off, or straight to the room in still air and on the
      // cells where still air's film loses more than the fan's (topConvection, which is then often 0).
      const plate = stillPlateConstants(d.board.lengthMm, d.board.widthMm, d.airC);
      let topConvection = 0, topRadiation = 0, underside = 0;
      for (let k = 0; k < g.t.length; k++) {
        const dT = g.t[k] - d.airC;
        const h = stillPlateFilmCoefficients(g.t[k], d.airC, d.board.lengthMm, d.board.widthMm, plate);
        if (!this.lastFilmMoving || this.lastTopToRoom[k]) topConvection += h.topConv * cellArea * dT;
        topRadiation += h.rad * cellArea * dT;
        underside += (h.bottomConv + h.rad) * cellArea * dT;
      }
      return { partsW, sunW, lossesW: this.lastFilmMoving ? { topConvection, topRadiation, underside, carriedOutByAir: airCarries() } : { topConvection, topRadiation, underside } };
    }
    // Where every reading is the sealed one, the books are the sealed twin's: both faces' still films into the sealed
    // case's air. Otherwise they are the moving solve's, so they are always one whole solve's and close.
    const shownBoard = this.shownBoard();
    const sealedTwin = this.sealedTwin && readingsAllSealed(d, { partsHeldAtSealed: shownBoard.held, flowGaveUp: shownBoard.flowGaveUp }) ? this.sealedTwin : null;
    const shown = sealedTwin ? sealedTwin.grid : g, insideC = sealedTwin ? sealedTwin.board.airC : this.insideC;
    let underside = 0;
    for (let k = 0; k < shown.t.length; k++) underside += H_UNDERSIDE * cellArea * (shown.t[k] - insideC);
    if (!this.lastFilmMoving || sealedTwin) {
      let topFace = 0;
      for (let k = 0; k < shown.t.length; k++) topFace += airFilmCoefficient(0, d.board.lengthMm) * cellArea * (shown.t[k] - insideC);
      return { partsW, sunW, lossesW: { topFace, underside } };
    }
    return { partsW, sunW, lossesW: { underside, carriedOutByAir: airCarries() } };
  }

  /** Area-weighted mean convective film coefficient of the board's top face from the last tick, W/(m²·K) (radiation,
   *  a route of its own in heatBooks, is not in it). */
  meanTopFilmWm2K(): number {
    return this.lastMeanTopFilmWm2K;
  }

  readings(): DeviceReadings {
    const d = this.device, shown = this.shownBoard(), g = shown.grid;
    let maxStrainMicro = 0, maxDeflectMm = 0;
    for (let k = 0; k < this.strain.length; k++) { maxStrainMicro = Math.max(maxStrainMicro, this.strain[k]); maxDeflectMm = Math.max(maxDeflectMm, Math.abs(this.deflect[k])); }
    const air = this.airDrawnMoving() ? speedMps(this.flow, this.inletMps) : new Float32Array(1);
    const airPeak = peakFinite(air), fanLimitMps = d.fan ? fanFastestMps(d.fan.sizeMm) : Infinity;
    const sealedReading = surroundingsOf(d) === 'own_case'
      ? { sealedReadingShown: shown.flowGaveUp || shown.held.length > 0, partsHeldAtSealed: shown.held, flowGaveUp: shown.flowGaveUp }
      : {};
    const r: DeviceReadings = { partTempC: shown.partTempC, caseAirC: this.insideC, ...sealedReading, hottest: hottest(g), maxStrainMicro, maxDeflectMm, airPeakMps: Math.min(airPeak, fanLimitMps), airPeakAtFanLimit: airPeak > fanLimitMps, traceStrainMicro: traceStrain(d, this.strain, g.nx, g.ny, g.dMm) };
    // Where every reading is the sealed one, so is the case air they stand in; otherwise it is the air coming in.
    if (this.sealedTwin && readingsAllSealed(d, r)) r.caseAirC = this.sealedTwin.board.airC;
    return r;
  }
}

/** The largest finite value (0 if none): a flow that broke down must not print NaN, and a loop avoids spreading a big array into Math.max. */
function peakFinite(v: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i]) && v[i] > m) m = v[i];
  return m;
}
