/** How far to trust the view on show, as a card at the foot of the notes column (see view_trust.ts). */
import { ownSolveOf, useOwnAntennaCheck } from '../own_antenna_check';
import { useDevice } from './state';
import { TRUST_WORD, viewTrust } from './view_trust';

export function ViewTrustCard() {
  const lens = useDevice((s) => s.lens);
  const device = useDevice((s) => s.device);
  const allShowsRadio = useDevice((s) => s.allShows.radio);
  useOwnAntennaCheck(); // re-render when the antenna solve finishes
  const trust = viewTrust(lens, device, ownSolveOf(device), allShowsRadio);
  return trust && <p className={`view-trust view-trust-${trust.kind}`}><strong>{TRUST_WORD[trust.kind]}</strong> {trust.line}</p>;
}
