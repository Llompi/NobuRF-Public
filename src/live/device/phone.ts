/**
 * Phone layout switches. A phone either way up (narrow, or short when turned sideways) shows pins with a number on the
 * parts, one panel at a time (the rest fold into chips) and the line on how far to trust the view as a small badge. On a
 * narrow portrait screen the panels sit in the dock at the bottom, and your finger is the load on the board; turned
 * sideways they sit in the notes column at the left.
 */
import { useSyncExternalStore } from 'react';
import { pickPanel } from './dock';

const PHONE_QUERY = '(max-width: 640px)';
const PHONE_EITHER_WAY_UP_QUERY = '(max-width: 640px), (max-height: 500px)';
/** A screen worked by touch (a finger, not a mouse): pinch and two-finger drags, no right-click or keys. */
const COARSE_POINTER_QUERY = '(pointer: coarse)';
const phoneMedia = typeof window !== 'undefined' ? window.matchMedia(PHONE_QUERY) : null;
const phoneEitherWayUpMedia = typeof window !== 'undefined' ? window.matchMedia(PHONE_EITHER_WAY_UP_QUERY) : null;
const coarsePointerMedia = typeof window !== 'undefined' ? window.matchMedia(COARSE_POINTER_QUERY) : null;
/** A screen that takes touch at all, a laptop with a touch screen too: a pinch can reach the view. */
const ANY_TOUCH_QUERY = '(any-pointer: coarse)';
const anyTouchMedia = typeof window !== 'undefined' ? window.matchMedia(ANY_TOUCH_QUERY) : null;

export function isPhone(): boolean {
  return phoneMedia?.matches ?? false;
}

export function isPhoneEitherWayUp(): boolean {
  return phoneEitherWayUpMedia?.matches ?? false;
}

export function takesTouch(): boolean {
  return anyTouchMedia?.matches ?? false;
}

/** Call back when a screen starts or stops taking touch (a tablet's keyboard docked or undocked); returns the stop. */
export function onTouchChange(cb: () => void): () => void {
  anyTouchMedia?.addEventListener('change', cb);
  return () => anyTouchMedia?.removeEventListener('change', cb);
}

function useMedia(media: MediaQueryList | null): boolean {
  return useSyncExternalStore(
    (cb) => { media?.addEventListener('change', cb); return () => media?.removeEventListener('change', cb); },
    () => media?.matches ?? false,
    () => false,
  );
}

/** A narrow portrait screen: the dock at the bottom holds the panels. */
export function usePhone(): boolean {
  return useMedia(phoneMedia);
}

/** A phone upright or turned sideways: pins with a number, one panel at a time, and the trust line as a badge. */
export function usePhoneEitherWayUp(): boolean {
  return useMedia(phoneEitherWayUpMedia);
}

/** A screen worked by touch. */
export function useCoarsePointer(): boolean {
  return useMedia(coarsePointerMedia);
}

/** The sheet of cards on a phone, in the dock upright and in the notes column sideways (BenchApp renders it). */
export const SHEET_ID = 'bench-sheet';
/** The place for the view's own controls on a phone, such as the radio field's Arrows, Shells and Lines: in the dock
 *  right above the tabs upright, under the heading sideways (BenchApp renders it). */
export const VIEW_CONTROLS_ID = 'phone-view-controls';

/** Bring a target's card to the front (a tap on its pin). */
export function showCard(target: string) {
  const card = document.querySelector(`#${SHEET_ID} [data-target="${CSS.escape(target)}"]`);
  if (card) pickPanel(card);
}
