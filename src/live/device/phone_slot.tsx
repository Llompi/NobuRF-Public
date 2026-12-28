/**
 * Moving a panel into the phone's dock: the cards into its sheet (in the dock upright, in the notes column sideways), a
 * view's own controls into its row above the tabs (upright) or under the heading (sideways).
 */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePhone, usePhoneEitherWayUp } from './phone';

/** On an upright phone (and with sidewaysToo, one turned sideways too), its children move into the element with this
 *  id; on a wider screen they stay where they are. */
export function InPhoneSlot({ id, sidewaysToo = false, children }: { id: string; sidewaysToo?: boolean; children: ReactNode }) {
  const upright = usePhone(), eitherWayUp = usePhoneEitherWayUp();
  const moved = sidewaysToo ? eitherWayUp : upright;
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // Turning the phone swaps the dock for the notes column, each with its own sheet: look the slot up again.
  useLayoutEffect(() => {
    if (!moved) { setSlot(null); return; }
    const found = document.getElementById(id);
    if (!found) throw new Error(`The phone dock has no #${id} to hold this panel`);
    setSlot(found);
  }, [moved, upright, id]);
  if (!moved) return <>{children}</>;
  return slot ? createPortal(children, slot) : null;
}
