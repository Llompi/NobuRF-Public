/**
 * How far to trust the view on show (see view_trust.ts): a card at the foot of the notes column on a wide screen; on a
 * phone, a one-word badge at the edge that opens the full line when tapped.
 */
import { useEffect, useRef, useState } from 'react';
import { ownSolveOf, useOwnAntennaCheck } from '../own_antenna_check';
import { useDevice } from './state';
import { TRUST_WORD, viewTrust } from './view_trust';

/** The badge's full line, which its button opens. */
const TRUST_LINE_ID = 'view-trust-line';

export function ViewTrustCard({ badge }: { badge: boolean }) {
  const lens = useDevice((s) => s.lens);
  const device = useDevice((s) => s.device);
  const allShowsRadio = useDevice((s) => s.allShows.radio);
  const [lineOpen, setLineOpen] = useState(false);
  const badgeBox = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useOwnAntennaCheck(); // re-render when the antenna solve finishes
  const trust = viewTrust(lens, device, ownSolveOf(device), allShowsRadio);
  // The open line closes in another view, on a tap anywhere else, on Escape and when focus leaves the badge; a solve
  // finishing changes its words but leaves it open.
  useEffect(() => { setLineOpen(false); }, [lens]);
  useEffect(() => {
    if (!lineOpen) return;
    const away = (e: Event) => { if (!badgeBox.current?.contains(e.target as Node)) setLineOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { setLineOpen(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('focusin', away);
    window.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('focusin', away); window.removeEventListener('keydown', escape); };
  }, [lineOpen]);
  if (!trust) return null;
  if (!badge) return <p className={`view-trust view-trust-${trust.kind}`}><strong>{TRUST_WORD[trust.kind]}</strong> {trust.line}</p>;
  return (
    <div ref={badgeBox} className={`view-trust view-trust-badge view-trust-${trust.kind}`}>
      <button ref={button} type="button" aria-expanded={lineOpen} aria-controls={lineOpen ? TRUST_LINE_ID : undefined} title={trust.line} onClick={() => setLineOpen((open) => !open)}>{TRUST_WORD[trust.kind]}</button>
      {lineOpen && <p id={TRUST_LINE_ID} className="view-trust-line">{trust.line}</p>}
    </div>
  );
}
