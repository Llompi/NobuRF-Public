/**
 * What the pointer is on, and the move worth offering there. The bench shows
 * it beside the pointer as you hover (F applies it) and lists the moves for
 * that spot in the right-click menu. A fix the model pinned on a card for the
 * same target wins over these rules; the rules keep the page useful between
 * answers and without a model.
 */
import { BLOCKS_AIR_MM, type Device, type DeviceReadings } from './device';
import { focusLens, gapToAntenna, NEAR_ANTENNA_MM, type FocusLens } from './lens_read';
import { moveBlocked, moveIsMade, moveLabel, RADIO_BAND, type Move, type MoveKind } from './moves';
import { catalogPart } from './catalog';
import { pourMatters } from './pour';

/** What lies under the pointer. */
export type PointerTarget =
  | { kind: 'part'; id: string }
  | { kind: 'trace'; id: string }
  | { kind: 'antenna' }
  | { kind: 'vent'; id: 'inlet' | 'outlet' }
  | { kind: 'board'; xMm: number; yMm: number }
  | null;

/** A move to offer; `args` carries what the move needs beyond its kind (the part, the library part, the mode). */
export type Offer = { move: MoveKind; label: string; args?: Omit<Move, 'kind'> };
export type Suggestion = Offer | { hint: string } | null;

/** The move an offer makes. */
export const offerMove = (o: Offer): Move => ({ kind: o.move, ...o.args });

/**
 * Make a hot radio from the library make less heat without changing the part: drop it
 * to its lowest-power mode (how often it sends is the firmware's call). Swapping
 * parts is never offered: picking a part turns on cost, stock and footprint the app
 * can't see, so a swap is something the designer brings, not something offered.
 */
export function sourceFix(d: Device, partId: string): Offer | null {
  const p = d.parts.find((x) => x.id === partId), c = catalogPart(p?.catalogId);
  if (!p || !c) return null;
  if (c.modes) {
    const now = c.modes.find((m) => m.id === p.mode) ?? c.modes[0];
    const low = [...c.modes].sort((a, b) => a.currentA * a.measuredV - b.currentA * b.measuredV)[0];
    return low.id !== now.id && low.currentA * low.measuredV < now.currentA * now.measuredV / 2
      ? { move: 'set_mode', label: `Switch to ${low.label.replace(/^[A-Z][a-z]+(?![-\w])/, (w) => w.toLowerCase())}`, args: { part: p.id, mode: low.id } }
      : null;
  }
  return null;
}

/** The id a callout would pin to for this target (cards use the same ids). */
export const targetId = (t: PointerTarget): string | null => (!t ? null : t.kind === 'antenna' ? 'antenna' : t.kind === 'board' ? 'press' : t.id);

const HOT_C = 60;
const STRAINED_MICRO = 800;

const offer = (d: Device, move: MoveKind): Suggestion => (moveBlocked(d, move) || moveIsMade(d, move) ? null : { move, label: moveLabel(move, d) });
const first = (d: Device, moves: MoveKind[]): Suggestion => { for (const m of moves) { const s = offer(d, m); if (s) return s; } return null; };
const outOfBand = (ghz: number) => ghz < RADIO_BAND[0] || ghz > RADIO_BAND[1];
/** Retune when the antenna is out of band (or say why it cannot be retuned now). */
const retune = (d: Device, ghz: number): Suggestion => (d.hasAntenna === false || d.ownAntenna || !outOfBand(ghz) ? null : d.press ? { hint: moveBlocked(d, 'retune_antenna')! } : offer(d, 'retune_antenna'));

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
  // Copper pulling the patch well down is what changed, so pulling it back comes before a retune around it.
  if (t.kind === 'antenna') return L === 'heat' || L === 'air' ? null : (pourMatters(d) && offer(d, 'pour_back')) || retune(d, ghz);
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
    if (L === 'flex') return d.press && r && r.maxStrainMicro > 0 ? first(d, LENS_MOVES.flex) : null;
    return hot ? sourceFix(d, t.id) ?? first(d, LENS_MOVES.heat) : null;
  }
  if (t.kind === 'trace') {
    if (L === 'radio') { const tr = d.traces?.find((x) => x.id === t.id); return tr && (tr.to === 'antenna' || tr.from === 'antenna') ? retune(d, ghz) : null; }
    if (L === 'heat' || L === 'air') return null;
    return d.press && (r?.traceStrainMicro[t.id] ?? 0) > STRAINED_MICRO ? { hint: 'Drag it away from the press' } : null;
  }
  // The bare board.
  if (L === 'radio') return retune(d, ghz);
  if (L === 'heat' || L === 'air') return r && r.hottest && r.hottest.c >= HOT_C ? first(d, LENS_MOVES[L]) : null;
  if (d.press && r && r.maxStrainMicro > 0) return first(d, LENS_MOVES.flex);
  return null;
}

/** Everything the right-click menu offers on this target, the suggestion first, then the lens's own moves. */
export function menuFor(d: Device, r: DeviceReadings | null, ghz: number, t: PointerTarget, lens: string = 'all'): Offer[] {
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
  // A fix at the source (a part from the library) leads in the heat and plain views, hot or not, so it can be found.
  const src = t.kind === 'part' && L !== 'radio' && L !== 'flex' && L !== 'air' ? sourceFix(d, t.id) : null;
  const lead: Offer[] = [...(src ? [src] : []), ...(s && 'move' in s && s.move !== src?.move ? [s] : [])];
  const rest = [...new Set(kinds)].filter((k) => !lead.some((o) => o.move === k) && !moveBlocked(d, k) && !moveIsMade(d, k)).map((move): Offer => ({ move, label: moveLabel(move, d) }));
  return [...lead.filter((o) => o.args || (!moveBlocked(d, o.move) && !moveIsMade(d, o.move))), ...rest];
}

/**
 * What the pointer rests on now and the move offered there. The scene writes
 * it as you hover; F and the right-click menu read it. `card` is the fix
 * button a model card already offers for this target, so F taps that button
 * (the card then reads "Applied") instead of making the move behind its back.
 */
export const hovered: { target: PointerTarget; suggestion: Suggestion; card: HTMLButtonElement | null } = { target: null, suggestion: null, card: null };
