/**
 * The right-hand panels (the part card, the readings) can be put away with a × and moved by their body, the way
 * the pinned cards are. A panel put away stays away until the screen or the target changes (the key).
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { isPhoneEitherWayUp } from './phone';

export interface Box { left: number; top: number; width: number; height: number }

/** Keep a panel moved by (x, y) inside the window: a little margin, and never taller than the window pushes it off. */
export function clampOffset(off: { x: number; y: number }, home: Box, vw: number, vh: number, margin = 8): { x: number; y: number } {
  const clamp1 = (v: number, pos: number, size: number, view: number) => {
    const minV = margin - pos, maxV = view - margin - size - pos;
    return maxV < minV ? minV : Math.min(maxV, Math.max(minV, v));
  };
  return { x: clamp1(off.x, home.left, home.width, vw), y: clamp1(off.y, home.top, home.height, vh) };
}

const SKIP = 'button, a, input, select, textarea, [role="radio"]';

export function useRailPanel(resetKey: string) {
  const [gone, setGone] = useState(false);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const drag = useRef<{ id: number; sx: number; sy: number; o: { x: number; y: number }; home: Box } | null>(null);
  useEffect(() => { setGone(false); setOff({ x: 0, y: 0 }); }, [resetKey]);
  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || isPhoneEitherWayUp() || drag.current) return;
    if ((e.target as Element).closest(SKIP)) return;
    const r = e.currentTarget.getBoundingClientRect();
    // Where the panel would sit with no offset: its box now, less the move so far.
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, o: off, home: { left: r.left - off.x, top: r.top - off.y, width: r.width, height: r.height } };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer may already be gone */ }
    e.currentTarget.classList.add('dragging');
    e.preventDefault();
  }, [off]);
  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    setOff(clampOffset({ x: d.o.x + e.clientX - d.sx, y: d.o.y + e.clientY - d.sy }, d.home, window.innerWidth, window.innerHeight));
  }, []);
  const onPointerUp = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (!drag.current || e.pointerId !== drag.current.id) return;
    drag.current = null;
    e.currentTarget.classList.remove('dragging');
  }, []);
  const moved = off.x !== 0 || off.y !== 0;
  return {
    gone,
    close: () => setGone(true),
    // The offset moves the panel's right and top edges (see .rail-panel in live.css); its slide-in animation owns `translate` and `transform`.
    panelProps: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, style: moved ? { ['--rp-x' as string]: `${off.x}px`, ['--rp-y' as string]: `${off.y}px` } : undefined },
  };
}
