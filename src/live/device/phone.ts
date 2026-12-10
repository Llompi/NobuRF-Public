/**
 * Phone layout switch. On a narrow portrait screen the bench shows one thing at a time:
 * pins with a number on the parts, the cards in a sheet you swipe at the bottom, and
 * your finger as the load on the board.
 */
import { useSyncExternalStore } from 'react';

const QUERY = '(max-width: 640px)';
const mq = typeof window !== 'undefined' ? window.matchMedia(QUERY) : null;

export function isPhone(): boolean {
  return mq?.matches ?? false;
}

export function usePhone(): boolean {
  return useSyncExternalStore(
    (cb) => { mq?.addEventListener('change', cb); return () => mq?.removeEventListener('change', cb); },
    isPhone,
    () => false,
  );
}

/** The sheet the cards move into on a phone (BenchApp renders it). */
export const SHEET_ID = 'bench-sheet';

/** Bring a target's card into view in the sheet. */
export function showCard(target: string) {
  const card = document.querySelector<HTMLElement>(`#${SHEET_ID} [data-target="${CSS.escape(target)}"]`);
  card?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
}
