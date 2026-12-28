/**
 * Design moves on the device: the buttons on a callout. Each is a plain
 * function from one device to the next, so a tap changes the design and the
 * live sims re-settle on screen. The model picks which moves to offer; the app
 * owns what each one does.
 */
import { redesign } from '../analysis';
import { bestMatchGHz, patchModel } from '../patch_estimate';
import { pourCostLimit } from '../claims';
import { pourCost, pourEffect, type PourCost, type PourLayout, type PourSide } from '../physics/pour';
import { antennaKeepOutMm, caseOpenings, NEW_FAN, surroundingsOf, widestVentMm, withFan, withSetting, withSurroundings, withVenting, type Device, type Fan, type Part, type PowerFrom, type Setting, type Surroundings, type Venting } from './device';
import { addPart, powerParts, setMode, swapPart, type Cite } from './catalog';

/** The radio band the demo antenna must cover (2.4 GHz Wi-Fi and Bluetooth). */
export const RADIO_BAND: [number, number] = [2.4, 2.4835];
export const RADIO_CENTER_GHZ = (RADIO_BAND[0] + RADIO_BAND[1]) / 2;

export type MoveKind = 'fan' | 'wider_vents' | 'copper_pour' | 'thicker_board' | 'add_screw' | 'retune_antenna' | 'pour_back' | 'move_part' | 'set_power' | 'swap_part' | 'add_part' | 'set_mode' | 'set_venting' | 'set_setting' | 'set_fan' | 'set_surroundings';

export const MOVE_LABEL: Record<MoveKind, string> = {
  fan: 'Add a small fan',
  wider_vents: 'Widen the vents',
  copper_pour: 'Pour copper on four layers',
  thicker_board: 'Use a 2.4 mm board',
  add_screw: 'Add a screw by the press',
  retune_antenna: 'Retune the antenna',
  pour_back: 'Pull the copper back',
  move_part: 'Move it',
  set_power: 'Set its power',
  swap_part: 'Swap the part',
  add_part: 'Add a part',
  set_mode: 'Change its mode',
  set_venting: 'Change how the case vents',
  set_setting: 'Change where it stands',
  set_fan: 'Change the fan',
  set_surroundings: 'Change surroundings',
};

/** A move's words for this device: the screw sits by the connector when a USB cable is what pushes. */
export function moveLabel(kind: MoveKind, d?: { press: { by?: 'usb' } | null } | null): string {
  if (kind === 'add_screw' && d?.press?.by === 'usb') return 'Add a screw by the connector';
  return MOVE_LABEL[kind];
}

/** source (set_power only): the datasheet your AI says it read; without one the watts read as set by you. */
export interface Move { kind: MoveKind; part?: string; xMm?: number; yMm?: number; watts?: number; source?: Cite; catalogId?: string; mode?: string; venting?: Venting; setting?: Setting; fan?: Fan | null; surroundings?: Surroundings }

const overlaps = (a: { xMm: number; yMm: number; wMm: number; dMm: number }, b: { xMm: number; yMm: number; wMm: number; dMm: number }) =>
  a.xMm < b.xMm + b.wMm && b.xMm < a.xMm + a.wMm && a.yMm < b.yMm + b.dMm && b.yMm < a.yMm + a.dMm;

/** Where a part may sit: on the board, off the antenna, off other parts on its side. Returns the clamped spot or null. */
export function placePart(d: Device, part: Part, xMm: number, yMm: number): { xMm: number; yMm: number } | null {
  const x = Math.min(Math.max(1, xMm), d.board.lengthMm - part.wMm - 1);
  const y = Math.min(Math.max(1, yMm), d.board.widthMm - part.dMm - 1);
  const next = { ...part, xMm: x, yMm: y };
  const keepOut = antennaKeepOutMm(d);
  if (keepOut && overlaps(next, keepOut)) return null;
  // A part on top and one on the underside can share a place.
  if (d.parts.some((p) => p.id !== part.id && !p.underside === !part.underside && overlaps(next, p))) return null;
  return { xMm: x, yMm: y };
}

/**
 * Why a move cannot be made right now, or null when it can. A press is a thumb
 * that lets go, so the antenna is not retuned against a temporary bend.
 */
export function moveBlocked(d: Device, kind: MoveKind): string | null {
  if (kind === 'retune_antenna' && d.ownAntenna) return `The patch only stands in for ${d.ownAntenna.ref}, your own antenna, so there is nothing to retune`;
  // Only the starter box has vents to widen: open air has no case, and your own case's openings come from its shape.
  if (kind === 'wider_vents' && surroundingsOf(d) === 'open_air') return 'Open air has no case, so there are no vents to widen';
  if (kind === 'wider_vents' && surroundingsOf(d) === 'own_case') return "Your case's openings come from its shape, so widen them in the case file";
  if (kind === 'fan' && !d.fan && surroundingsOf(d) === 'own_case') {
    const found = caseOpenings(d).length;
    if (found < 2) return `Your case has ${found === 0 ? 'no side openings' : 'one side opening'} at board height, and a fan needs two: one to blow through and one for the air to leave by`;
  }
  return kind === 'retune_antenna' && d.press ? 'Let go of the press first' : null;
}

/** How far pour_back holds a nearby pour from the patch, in substrate heights. */
export const POUR_BACK_HEIGHTS = 3;

/** Apply a move. Unknown or impossible moves return the device unchanged. */
export function applyMove(d: Device, m: Move): Device {
  switch (m.kind) {
    case 'fan': {
      // A new fan, or the one already there.
      if (d.fan) return withFan(d, d.fan);
      const surr = surroundingsOf(d);
      if (surr === 'open_air') return withFan(d, { ...NEW_FAN, fromSide: 'xMin' });
      if (surr === 'own_case') return moveBlocked(d, m.kind) ? d : withFan(d, { ...NEW_FAN, onOpening: 0 });
      return withFan(d, NEW_FAN);
    }
    case 'set_fan':
      return m.fan === undefined ? d : withFan(d, m.fan);
    case 'wider_vents': {
      // Outside the starter box the vents aren't the air's way in, so widening them would change nothing the solve reads.
      if (moveBlocked(d, m.kind)) return d;
      const open = (v: Device['inlet']) => {
        const openMm = Math.min(widestVentMm(d), (v?.openMm ?? 0) + 14);
        return { yMm: (d.board.widthMm) / 2, openMm };
      };
      return { ...d, inlet: open(d.inlet), outlet: open(d.outlet) };
    }
    case 'copper_pour':
      return { ...d, board: { ...d.board, copperLayers: 4 } };
    case 'thicker_board':
      // The antenna is etched on the same board, so it sits on the thicker substrate too.
      return { ...d, board: { ...d.board, thicknessMm: 2.4 }, antenna: { ...d.antenna, hMm: 2.4 } };
    case 'add_screw': {
      if (!d.press) return d;
      // A pushed USB connector gets its screw just inboard of the connector, where boards put a standoff.
      const port = d.press.by === 'usb' ? d.parts.find((q) => q.id === 'usb') : undefined;
      if (port) return { ...d, screws: [...d.screws, { xMm: Math.max(2, port.xMm - 4), yMm: port.yMm + port.dMm / 2 }] };
      const x = Math.min(Math.max(2, d.press.xMm + 6), d.board.lengthMm - 2);
      return { ...d, screws: [...d.screws, { xMm: x, yMm: d.press.yMm }] };
    }
    case 'retune_antenna': {
      if (d.hasAntenna === false || moveBlocked(d, m.kind)) return d;
      const a = d.antenna;
      // Aim so the patch lands on the band center with any nearby pour still pulling it down.
      const g = redesign(a, a, RADIO_CENTER_GHZ / pourShift(d), 1, RADIO_BAND);
      // Keep the patch's center where it was, and on the board.
      const xMm = Math.max(1, a.xMm + (a.lMm - g.lMm) / 2), yMm = Math.max(1, a.yMm + (a.wMm - g.wMm) / 2);
      const antenna = { ...a, ...g, xMm, yMm: Math.min(yMm, d.board.widthMm - g.wMm - 1) };
      remember(retuned, JSON.stringify(antenna));
      return { ...d, antenna };
    }
    case 'pour_back': {
      // Hold the pour back to a few substrate heights, where its pull on the patch has mostly faded.
      const p = d.antennaPour;
      if (!p || d.hasAntenna === false) return d;
      const min = POUR_BACK_HEIGHTS * d.antenna.hMm;
      const gapMm = Math.max(p.gapMm, min);
      // A real board's per-side gaps move back too; a side already far enough stays where it is.
      const sides = p.sides && (Object.fromEntries(Object.entries(p.sides).map(([k, s]) => [k, s && { ...s, gapMm: Math.max(s.gapMm, min) }])) as typeof p.sides);
      const next = { ...p, gapMm, ...(sides ? { sides } : {}) };
      return JSON.stringify(next) === JSON.stringify(p) ? d : { ...d, antennaPour: next };
    }
    case 'move_part': {
      const p = d.parts.find((x) => x.id === m.part);
      if (!p || m.xMm === undefined || m.yMm === undefined) return d;
      const at = placePart(d, p, m.xMm, m.yMm);
      return at ? { ...d, parts: d.parts.map((x) => (x.id === p.id ? { ...x, ...at } : x)) } : d;
    }
    case 'set_power': {
      if (m.watts === undefined || !(m.watts >= 0) || !d.parts.some((p) => p.id === m.part)) return d;
      // A catalog part's power comes from its datasheet and the board; swap it or change its mode instead.
      if (d.parts.find((p) => p.id === m.part)?.catalogId) return d;
      const watts = Math.min(10, Math.round(m.watts * 1000) / 1000);
      const powerFrom: PowerFrom = m.source ? { by: 'your_ai', source: m.source } : { by: 'you' };
      // A catalog regulator carries what the chips draw, so it follows a chip's new power.
      return powerParts({ ...d, parts: d.parts.map((p) => (p.id === m.part ? { ...p, watts, powerFrom } : p)) });
    }
    case 'swap_part':
      return (m.part && m.catalogId && swapPart(d, m.part, m.catalogId, m.mode)) || d;
    case 'add_part':
      return (m.catalogId && addPart(d, m.catalogId)) || d;
    case 'set_mode':
      return (m.part && m.mode && setMode(d, m.part, m.mode)) || d;
    case 'set_venting':
      return m.venting ? withVenting(d, m.venting) : d;
    case 'set_setting':
      return m.setting ? withSetting(d, m.setting) : d;
    case 'set_surroundings':
      return m.surroundings ? withSurroundings(d, m.surroundings) : d;
    default:
      return d;
  }
}

/** Antennas a retune produced, so a button can tell it was made without running the redesign again. */
const retuned = new Set<string>();
function remember(set: Set<string>, key: string): void {
  if (set.size > 64) set.delete(set.values().next().value as string);
  set.add(key);
}

/**
 * Whether making the move now would change nothing, so its button shows as
 * applied. Cheap enough to run on every render: the retune's redesign takes
 * about 0.1 s and is not exactly idempotent, so a retuned antenna is
 * recognized by having come out of a retune instead of by running it again.
 */
export function moveIsMade(d: Device, kind: MoveKind): boolean {
  if (kind === 'retune_antenna') return d.hasAntenna === false || retuned.has(JSON.stringify(d.antenna));
  return JSON.stringify(applyMove(structuredClone(d), { kind })) === JSON.stringify(d);
}

/** The antenna's best-match frequency now, from the estimate. */
export function antennaGHz(d: Device): number {
  return bestMatchGHz(patchModel(d.antenna)) * pourShift(d);
}

/** How far a pour reaches out from its edge when the device does not say, mm (what the board view draws). */
export const POUR_REACH_MM = 7;
/** Copper closer than this touches the patch: the gap model no longer holds, so gaps are held at or above it. */
export const POUR_GAP_MIN_MM = 0.1;

/**
 * Where the pour sits around the patch: on each side, its gap and how wide it is, clipped at the board's edge
 * (the demo patch sits 4 mm from the left edge, so a 1 mm gap leaves 3 mm of copper there). null = no copper there.
 */
export function pourLayout(d: Device): PourLayout | null {
  const g = d.antennaPour?.gapMm;
  if (g === undefined || g === null || d.hasAntenna === false) return null;
  const a = d.antenna, gap = Math.max(POUR_GAP_MIN_MM, g), reach = d.antennaPour?.reachMm ?? POUR_REACH_MM;
  const given = d.antennaPour?.sides;
  const side = (k: keyof PourLayout, room: number): PourSide | null => {
    const s = given ? given[k] : { gapMm: gap, reachMm: reach };
    if (!s) return null;
    const w = Math.min(s.reachMm, room - s.gapMm);
    return w > 0 ? { gapMm: Math.max(POUR_GAP_MIN_MM, s.gapMm), widthMm: w } : null;
  };
  return {
    left: side('left', a.xMm), right: side('right', d.board.lengthMm - a.xMm - a.lMm),
    bottom: side('bottom', a.yMm), top: side('top', d.board.widthMm - a.yMm - a.wMm),
  };
}

/**
 * A stitched ground pour near the patch: the factor on the antenna's frequency (1 = no pour). From two 2D field
 * solves across the patch's edges (physics/pour.ts): the pour's capacitance at the radiating edges reads as extra
 * length, and beside the other edges it shifts the effective permittivity.
 */
export function pourShift(d: Device): number {
  const layout = pourLayout(d);
  if (!layout) return 1;
  return pourEffect(d.antenna, patchModel(d.antenna).leMm, layout).factor;
}

/**
 * What the pour near the antenna does, as numbers for the engineer to weigh (not a verdict): the frequency it moves
 * the antenna by, and the bandwidth and radiation efficiency without and with it. The cost is left out (cost null,
 * with the reason) on boards thicker than the solver comparison backs (claims.ts pourCostLimit). null without a pour.
 */
export type PourReport = { shiftMHz: number } & (PourCost | { cost: null; why: string });
export function pourReport(d: Device): PourReport | null {
  const layout = pourLayout(d);
  if (!layout) return null;
  const m = patchModel(d.antenna);
  const e = pourEffect(d.antenna, m.leMm, layout);
  const shiftMHz = bestMatchGHz(m) * (e.factor - 1) * 1000;
  const hOverLambdaD = (d.antenna.hMm * m.f10GHz * Math.sqrt(d.antenna.epsR)) / 299.792458;
  if (hOverLambdaD > pourCostLimit()) return { shiftMHz, cost: null, why: pourCostLimit() > 0 ? `bandwidth and efficiency are not estimated on a board this thick (${hOverLambdaD.toFixed(3)} λ)` : 'bandwidth and efficiency are not estimated yet: the estimate missed the full solver on some compared boards' };
  return { shiftMHz, ...pourCost(m, e) };
}

/** The antenna's radiation efficiency now (0-1), from the cavity estimate's Q, with any nearby pour's cost included;
 *  null where a pour's cost isn't backed by the solver comparison (pourReport says why). */
export function antennaEfficiency(d: Device): number | null {
  const r = pourReport(d);
  if (r) return 'efficiency' in r ? r.efficiency[1] : null;
  const m = patchModel(d.antenna);
  return 1 / (1 / m.qRad + 1 / m.qCopper + 1 / m.qDielectric) / m.qRad;
}

/**
 * What a fix made on this screen did, in the same plain words as a headline. A screen that said "Antenna out of tune"
 * must not still say so once its own retune put the antenna back in band.
 */
export function fixedTitle(kind: MoveKind, inBandNow: boolean): string | null {
  switch (kind) {
    case 'retune_antenna': return inBandNow ? 'Antenna back in band' : 'Antenna retuned';
    case 'thicker_board': return 'Stiffer 2.4 mm board';
    case 'add_screw': return 'A screw holds the board';
    case 'fan': return 'A fan moves the air';
    case 'wider_vents': return 'Wider vents let air through';
    case 'copper_pour': return 'Copper spreads the heat';
    case 'pour_back': return 'Copper pulled back';
    default: return null;
  }
}

/**
 * What a callout says now. The model wrote its words for the device as it was when the screen came up; once the
 * device changes, those words may no longer hold, so the card says what changed and lets its live number speak:
 * its own fix retitles it with what the fix did, a thumb letting go says so, and any other later change names itself.
 */
/** What a card has seen of the press: none, the press it came up with (or that came just after), that press let go, a new one. */
export type PressPhase = 'none' | 'pressed' | 'released' | 'again';
export function nextPressPhase(p: PressPhase, pressedNow: boolean): PressPhase {
  if (pressedNow) return p === 'none' ? 'pressed' : p === 'released' ? 'again' : p;
  return p === 'pressed' || p === 'again' ? 'released' : p;
}

export function cardTitleNow(o: { text: string; fixes: readonly string[]; newest: { label: string; move: { kind: string } } | null; press: PressPhase; inBandNow: boolean }): string {
  if (o.newest && o.fixes.includes(o.newest.move.kind)) return fixedTitle(o.newest.move.kind as MoveKind, o.inBandNow) ?? o.newest.label;
  if (o.press === 'released') return 'Thumb off, the board is flat';
  if (o.press === 'again') return 'Pressed again';
  // Move labels are offers ("Use a 2.4 mm board"); a card says they were made. Swaps and moves already read as done.
  if (o.newest) return /^\S+ed\b/.test(o.newest.label) ? o.newest.label : `Applied: ${o.newest.label}`;
  return o.text;
}
