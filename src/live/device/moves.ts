/**
 * Design moves on the device: the buttons on a callout. Each is a plain
 * function from one device to the next, so a tap changes the design and the
 * live sims re-settle on screen. The model picks which moves to offer; the app
 * owns what each one does.
 */
import { redesign } from '../analysis';
import { bestMatchGHz, patchModel } from '../patch_estimate';
import type { Device, Part } from './device';

/** The radio band the demo antenna must cover (2.4 GHz Wi-Fi and Bluetooth). */
export const RADIO_BAND: [number, number] = [2.4, 2.4835];
export const RADIO_CENTER_GHZ = (RADIO_BAND[0] + RADIO_BAND[1]) / 2;

export type MoveKind = 'fan' | 'wider_vents' | 'copper_pour' | 'thicker_board' | 'add_screw' | 'retune_antenna' | 'move_part' | 'set_power';

export const MOVE_LABEL: Record<MoveKind, string> = {
  fan: 'Add a small fan',
  wider_vents: 'Widen the vents',
  copper_pour: 'Pour copper on four layers',
  thicker_board: 'Use a 2.4 mm board',
  add_screw: 'Add a screw by the press',
  retune_antenna: 'Retune the antenna',
  move_part: 'Move it',
  set_power: 'Set its power',
};

export interface Move { kind: MoveKind; part?: string; xMm?: number; yMm?: number; watts?: number }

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
      if (d.hasAntenna === false) return d;
      const a = d.antenna;
      const g = redesign(a, a, RADIO_CENTER_GHZ, 1, RADIO_BAND);
      // Keep the patch's center where it was, and on the board.
      const xMm = Math.max(1, a.xMm + (a.lMm - g.lMm) / 2), yMm = Math.max(1, a.yMm + (a.wMm - g.wMm) / 2);
      return { ...d, antenna: { ...a, ...g, xMm, yMm: Math.min(yMm, d.board.widthMm - g.wMm - 1) } };
    }
    case 'move_part': {
      const p = d.parts.find((x) => x.id === m.part);
      if (!p || m.xMm === undefined || m.yMm === undefined) return d;
      const at = placePart(d, p, m.xMm, m.yMm);
      return at ? { ...d, parts: d.parts.map((x) => (x.id === p.id ? { ...x, ...at } : x)) } : d;
    }
    case 'set_power': {
      if (m.watts === undefined || !(m.watts >= 0) || !d.parts.some((p) => p.id === m.part)) return d;
      const watts = Math.min(10, Math.round(m.watts * 100) / 100);
      return { ...d, parts: d.parts.map((p) => (p.id === m.part ? { ...p, watts } : p)) };
    }
    default:
      return d;
  }
}

/** The antenna's best-match frequency now, from the estimate. */
export function antennaGHz(d: Device): number {
  return bestMatchGHz(patchModel(d.antenna));
}
