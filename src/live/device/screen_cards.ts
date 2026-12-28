/**
 * Whether a screen holds the view's heading's place (its headline, the Case bar, the trace check), and how its cards
 * are put away. A screen holds the place while it comes in, then while one of its lead cards is on show: a pinned card
 * with a place on the board, a part's card, or, on a screen with neither, its readings. A part's cards go together: the
 * × on its pinned card or on its part card puts both away. The part card's × leaves the part's pin on the board (on a
 * phone its tag with the live number, whose tap brings the cards back), as that × did before the cards went together;
 * the pinned card's own × takes the pin with it, as it always did. With its leads put away, or with the view switched
 * (the screen's cards step back until its view returns), the view's heading comes back. Kept apart from the cards'
 * markup, so a test can follow it without a page.
 */
import { createContext, useSyncExternalStore } from 'react';
import type { Lens } from './state';

/** Whether the screen these cards belong to was made in another view than the one on now: its cards step back until
 *  that view returns (the Bench screen in library.tsx provides it). */
export const ScreenAwayContext = createContext(false);

/** A screen made in one view is away in every other, All and Device included. */
export const screenAway = (home: Lens | null, lens: Lens): boolean => home !== null && lens !== home;

/** The readings' target, to put them away by: they belong to no one part. */
export const READINGS = 'Readings';

/** A card that holds the heading's place while it is on show, by its kind and the target it is put away by. */
export interface LeadCard { typeName: 'Callout' | 'PartInfo' | 'Readings'; target: string }

/** A screen's children as the program has them (Bench's children). */
type ScreenChild = { typeName: string; props: Record<string, unknown> } | null;

/** The cards a screen leads with: its pinned cards and part cards, or, with neither, its readings. Full solve has no ×,
 *  so it never holds the place (the heading would never come back). */
export function leadCards(children: readonly ScreenChild[]): LeadCard[] {
  const cards: LeadCard[] = [];
  for (const child of children) {
    if (child?.typeName === 'Callout') cards.push({ typeName: 'Callout', target: String(child.props.target) });
    else if (child?.typeName === 'PartInfo') cards.push({ typeName: 'PartInfo', target: String(child.props.part) });
  }
  if (cards.length === 0 && children.some((child) => child?.typeName === 'Readings')) cards.push({ typeName: 'Readings', target: READINGS });
  return cards;
}

/** Whether a screen holds the heading's place: while it comes in, then while one of its leads is not put away and is
 *  on the board (onBoard). A screen made in another view holds nothing: its cards have stepped back. */
export function holdsHeadingPlace(screen: { away: boolean; comingIn: boolean; leads: readonly LeadCard[]; putAway: { has(target: string): boolean } }, onBoard: (card: LeadCard) => boolean): boolean {
  if (screen.away) return false;
  return screen.comingIn || screen.leads.some((card) => !screen.putAway.has(card.target) && onBoard(card));
}

const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** How a target's cards were put away: by a part card's × or the readings' ('cards': the part's pin stays on the
 *  board), or by the pinned card's own × ('cards and pin'). */
export type PutAway = 'cards' | 'cards and pin';

/** The targets whose cards the person put away on the screen on show, and how. */
let putAwayTargets: ReadonlyMap<string, PutAway> = new Map();

export const screenCards = {
  /** A new screen's first frame draws: its cards all come up. */
  start() { putAwayTargets = new Map(); changed(); },
  /** A card's ×: every card of the screen on this target goes (a part's pinned card and its part card together). */
  putAway(target: string, how: PutAway) { putAwayTargets = new Map([...putAwayTargets, [target, how]]); changed(); },
  /** A tap on a put-away part's tag (a phone's): its cards come up again. */
  bringBack(target: string) { const kept = new Map(putAwayTargets); kept.delete(target); putAwayTargets = kept; changed(); },
};

const putAwayNow = () => putAwayTargets;
export function usePutAway(): ReadonlyMap<string, PutAway> {
  return useSyncExternalStore(subscribe, putAwayNow, putAwayNow);
}

const holders = new Set<symbol>();

/** The screen on show takes the heading's place; the call it returns gives the place back. */
export function holdHeadingPlace(): () => void {
  const holder = Symbol('heading place holder');
  holders.add(holder);
  changed();
  return () => { holders.delete(holder); changed(); };
}

const placeHeld = () => holders.size > 0;
export function useScreenHoldsHeadingPlace(): boolean {
  return useSyncExternalStore(subscribe, placeHeld, placeHeld);
}
