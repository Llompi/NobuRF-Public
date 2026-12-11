/**
 * What the pointer is on, and the move worth offering there. The bench shows
 * it beside the pointer as you hover (F applies it) and lists the moves for
 * that spot in the right-click menu. A fix the model pinned on a card for the
 * same target wins over these rules; the rules keep the page useful between
 * answers and without a model.
 */
import { BLOCKS_AIR_MM, type Device, type DeviceReadings } from './device';
import { focusLens, gapToAntenna, NEAR_ANTENNA_MM, type FocusLens } from './lens_read';
import { moveBlocked, moveIsMade, MOVE_LABEL, RADIO_BAND, type MoveKind } from './moves';

/** What lies under the pointer. */
export type PointerTarget =
  | { kind: 'part'; id: string }
  | { kind: 'trace'; id: string }
  | { kind: 'antenna' }
  | { kind: 'vent'; id: 'inlet' | 'outlet' }
  | { kind: 'board'; xMm: number; yMm: number }
  | null;

export type Suggestion = { move: MoveKind; label: string } | { hint: string } | null;

/** The id a callout would pin to for this target (cards use the same ids). */
export const targetId = (t: PointerTarget): string | null => (!t ? null : t.kind === 'antenna' ? 'antenna' : t.kind === 'board' ? 'press' : t.id);

const HOT_C = 60;
const STRAINED_MICRO = 800;

const offer = (d: Device, move: MoveKind): Suggestion => (moveBlocked(d, move) || moveIsMade(d, move) ? null : { move, label: MOVE_LABEL[move] });
const first = (d: Device, moves: MoveKind[]): Suggestion => { for (const m of moves) { const s = offer(d, m); if (s) return s; } return null; };
const outOfBand = (ghz: number) => ghz < RADIO_BAND[0] || ghz > RADIO_BAND[1];
/** Retune when the antenna is out of band (or say why it cannot be retuned now). */
const retune = (d: Device, ghz: number): Suggestion => (d.hasAntenna === false || !outOfBand(ghz) ? null : d.press ? { hint: moveBlocked(d, 'retune_antenna')! } : offer(d, 'retune_antenna'));

/** The moves each lens reaches for first: what that lens is about. */
const LENS_MOVES: Record<FocusLens, MoveKind[]> = {
  radio: ['retune_antenna'],
  heat: ['copper_pour', 'fan', 'wider_vents'],
  air: ['wider_vents', 'fan'],
  flex: ['add_screw', 'thicker_board'],
};

/**
 * The one move (or hint) worth offering on this target now, in the lens you
 * are looking through: Radio offers antenna moves, Heat copper and air, Air
 * the vents and the fan, Flex screws and a stiffer board. All (or a plain
 * view) offers what the target needs most.
 */
export function suggestionFor(d: Device, r: DeviceReadings | null, ghz: number, t: PointerTarget, lens: string = 'all'): Suggestion {
  if (!t) return null;
  const L = focusLens(lens);
  if (t.kind === 'vent') return L === 'radio' || L === 'flex' ? null : first(d, ['wider_vents', 'fan']);
  if (t.kind === 'antenna') return L === 'heat' || L === 'air' ? null : retune(d, ghz);
  if (t.kind === 'part') {
    const p = d.parts.find((x) => x.id === t.id);
    const hot = !!r && (r.partTempC[t.id] ?? 0) >= HOT_C;
    if (L === 'radio') {
      if (p && d.hasAntenna !== false && gapToAntenna(d, p) < NEAR_ANTENNA_MM) return { hint: 'Drag it away from the antenna' };
      return retune(d, ghz);
    }
    if (L === 'air') {
      if (hot) return first(d, LENS_MOVES.air);
      return p && p.heightMm >= BLOCKS_AIR_MM ? { hint: 'It stands in the stream: drag it aside' } : null;
    }
    if (L === 'flex') return d.press && r && r.maxStrainMicro > 1000 ? first(d, LENS_MOVES.flex) : null;
    return hot ? first(d, LENS_MOVES.heat) : null;
  }
  if (t.kind === 'trace') {
    if (L === 'radio') { const tr = d.traces?.find((x) => x.id === t.id); return tr && (tr.to === 'antenna' || tr.from === 'antenna') ? retune(d, ghz) : null; }
    if (L === 'heat' || L === 'air') return null;
    return d.press && (r?.traceStrainMicro[t.id] ?? 0) > STRAINED_MICRO ? { hint: 'Drag it away from the press' } : null;
  }
  // The bare board.
  if (L === 'radio') return retune(d, ghz);
  if (L === 'heat' || L === 'air') return r && r.hottest && r.hottest.c >= HOT_C ? first(d, LENS_MOVES[L]) : null;
  if (d.press && r && r.maxStrainMicro > 1000) return first(d, LENS_MOVES.flex);
  return null;
}

/** Everything the right-click menu offers on this target, the suggestion first, then the lens's own moves. */
export function menuFor(d: Device, r: DeviceReadings | null, ghz: number, t: PointerTarget, lens: string = 'all'): Array<{ move: MoveKind; label: string }> {
  if (!t) return [];
  const L = focusLens(lens);
  const base: MoveKind[] = t.kind === 'antenna' ? ['retune_antenna']
    : t.kind === 'vent' ? ['wider_vents', 'fan']
    : t.kind === 'part' ? ['copper_pour', 'fan', 'wider_vents']
    : t.kind === 'board' ? (d.press ? ['add_screw', 'thicker_board'] : ['thicker_board'])
    // A trace under a press is strained by the bend, so the board's own fixes help it too.
    : d.press ? ['thicker_board', 'add_screw'] : [];
  // In a lens, the lens's moves lead, and moves for other lenses stay out (the right-click is about what you are looking at).
  const kinds: MoveKind[] = !L ? base
    : t.kind === 'antenna' ? base
    : L === 'radio' ? (d.hasAntenna === false ? [] : ['retune_antenna'])
    : [...LENS_MOVES[L], ...(t.kind === 'vent' && L !== 'flex' ? base : [])];
  const s = suggestionFor(d, r, ghz, t, lens);
  const lead = s && 'move' in s ? [s.move] : [];
  return [...new Set([...lead, ...kinds])].filter((k) => !moveBlocked(d, k) && !moveIsMade(d, k)).map((move) => ({ move, label: MOVE_LABEL[move] }));
}

/**
 * What the pointer rests on now and the move offered there. The scene writes
 * it as you hover; F and the right-click menu read it. `card` is the fix
 * button a model card already offers for this target, so F taps that button
 * (the card then reads "Applied") instead of making the move behind its back.
 */
export const hovered: { target: PointerTarget; suggestion: Suggestion; card: HTMLButtonElement | null } = { target: null, suggestion: null, card: null };
