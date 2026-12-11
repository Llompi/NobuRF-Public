/**
 * Design moves on the device: the buttons on a callout. Each is a plain
 * function from one device to the next, so a tap changes the design and the
 * live sims re-settle on screen. The model picks which moves to offer; the app
 * owns what each one does.
 */
import { redesign } from '../analysis';
import { bestMatchGHz, patchModel } from '../patch_estimate';
import type { Device, Part } from './device';
import { addPart, powerParts, setMode, swapPart } from './catalog';

/** The radio band the demo antenna must cover (2.4 GHz Wi-Fi and Bluetooth). */
export const RADIO_BAND: [number, number] = [2.4, 2.4835];
export const RADIO_CENTER_GHZ = (RADIO_BAND[0] + RADIO_BAND[1]) / 2;

export type MoveKind = 'fan' | 'wider_vents' | 'copper_pour' | 'thicker_board' | 'add_screw' | 'retune_antenna' | 'move_part' | 'set_power' | 'swap_part' | 'add_part' | 'set_mode';

export const MOVE_LABEL: Record<MoveKind, string> = {
  fan: 'Add a small fan',
  wider_vents: 'Widen the vents',
  copper_pour: 'Pour copper on four layers',
  thicker_board: 'Use a 2.4 mm board',
  add_screw: 'Add a screw by the press',
  retune_antenna: 'Retune the antenna',
  move_part: 'Move it',
  set_power: 'Set its power',
  swap_part: 'Swap the part',
  add_part: 'Add a part',
  set_mode: 'Change its mode',
};

export interface Move { kind: MoveKind; part?: string; xMm?: number; yMm?: number; watts?: number; catalogId?: string; mode?: string }

const overlaps = (a: { xMm: number; yMm: number; wMm: number; dMm: number }, b: { xMm: number; yMm: number; wMm: number; dMm: number }) =>
  a.xMm < b.xMm + b.wMm && b.xMm < a.xMm + a.wMm && a.yMm < b.yMm + b.dMm && b.yMm < a.yMm + a.dMm;

/** Where a part may sit: on the board, off the antenna, off other parts. Returns the clamped spot or null. */
export function placePart(d: Device, part: Part, xMm: number, yMm: number): { xMm: number; yMm: number } | null {
  const x = Math.min(Math.max(1, xMm), d.board.lengthMm - part.wMm - 1);
  const y = Math.min(Math.max(1, yMm), d.board.widthMm - part.dMm - 1);
  const next = { ...part, xMm: x, yMm: y };
  const a = d.antenna;
  if (overlaps(next, { xMm: a.xMm - 2, yMm: a.yMm - 2, wMm: a.lMm + 4, dMm: a.wMm + 4 })) return null;
  if (d.parts.some((p) => p.id !== part.id && overlaps(next, p))) return null;
  return { xMm: x, yMm: y };
}

/**
 * Why a move cannot be made right now, or null when it can. A press is a thumb
 * that lets go, so the antenna is not retuned against a temporary bend.
 */
export function moveBlocked(d: Device, kind: MoveKind): string | null {
  return kind === 'retune_antenna' && d.press ? 'Let go of the press first' : null;
}

/** Apply a move. Unknown or impossible moves return the device unchanged. */
export function applyMove(d: Device, m: Move): Device {
  switch (m.kind) {
    case 'fan':
      return { ...d, inletMps: 2, inlet: d.inlet ?? { yMm: d.board.widthMm / 2, openMm: 20 }, outlet: d.outlet ?? { yMm: d.board.widthMm / 2, openMm: 20 } };
    case 'wider_vents': {
      const open = (v: Device['inlet']) => {
        const openMm = Math.min(d.board.widthMm + 2 * d.caseMarginMm - 4, (v?.openMm ?? 0) + 14);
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
      const x = Math.min(Math.max(2, d.press.xMm + 6), d.board.lengthMm - 2);
      return { ...d, screws: [...d.screws, { xMm: x, yMm: d.press.yMm }] };
    }
    case 'retune_antenna': {
      if (d.hasAntenna === false || moveBlocked(d, m.kind)) return d;
      const a = d.antenna;
      const g = redesign(a, a, RADIO_CENTER_GHZ, 1, RADIO_BAND);
      // Keep the patch's center where it was, and on the board.
      const xMm = Math.max(1, a.xMm + (a.lMm - g.lMm) / 2), yMm = Math.max(1, a.yMm + (a.wMm - g.wMm) / 2);
      const antenna = { ...a, ...g, xMm, yMm: Math.min(yMm, d.board.widthMm - g.wMm - 1) };
      remember(retuned, JSON.stringify(antenna));
      return { ...d, antenna };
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
      const watts = Math.min(10, Math.round(m.watts * 100) / 100);
      // A catalog regulator carries what the chips draw, so it follows a chip's new power.
      return powerParts({ ...d, parts: d.parts.map((p) => (p.id === m.part ? { ...p, watts } : p)) });
    }
    case 'swap_part':
      return (m.part && m.catalogId && swapPart(d, m.part, m.catalogId, m.mode)) || d;
    case 'add_part':
      return (m.catalogId && addPart(d, m.catalogId)) || d;
    case 'set_mode':
      return (m.part && m.mode && setMode(d, m.part, m.mode)) || d;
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
  return bestMatchGHz(patchModel(d.antenna));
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
