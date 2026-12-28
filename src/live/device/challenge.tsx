/**
 * The fix-it challenge, where a visit starts: the sensor runs at 74 °C in a 25 °C room, and the goal is under
 * 40 °C. One big number, one line saying what to do, one "tap it" on the hot part, and a card of fixes a
 * designer controls on this board (no part swaps). Taps alone get you through, so it works on a phone too.
 * Once it is cool, the rest of Live (other views, your own board) opens up.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { swapPart } from './catalog';
import { demoDevice, type Device } from './device';
import { gestures } from './gestures';
import { applyMove, moveBlocked, type Move } from './moves';
import { pinToPart } from './scene3d';
import { deviceStore, useDevice, type Lens } from './state';

/** The goal: the hottest spot on the board below this, °C. */
export const GOAL_C = 40;

/** The demo board with library parts (ESP32-C3 sending, AMS1117, USB4105), so every heat figure traces to a datasheet. */
export function libraryBoard(): Device {
  let d = demoDevice();
  for (const [id, cat, mode] of [['mcu', 'esp32-c3', 'tx'], ['reg', 'ams1117-3.3', undefined], ['usb', 'usb4105', undefined]] as const) d = swapPart(d, id, cat, mode) ?? d;
  return d;
}

type Phase = 'off' | 'fresh' | 'fixing' | 'done';
let phase: Phase = 'off';
let startC: number | null = null;
const subs = new Set<() => void>();
const set = (p: Phase) => { phase = p; for (const s of subs) s(); };

export const challenge = {
  phase: () => phase,
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  /** Load the board and open the Heat view on it. */
  start() {
    startC = null;
    deviceStore.load(libraryBoard(), 'Library parts');
    deviceStore.setLens('heat');
    set('fresh');
  },
  /** Leave the challenge, optionally into a view. */
  leave(lens?: Lens) { set('off'); if (lens) deviceStore.setLens(lens); },
  /** Whether the challenge owns the screen (gestures don't ask for AI screens while it does). */
  active: () => phase === 'fresh' || phase === 'fixing',
};

export const useChallenge = () => useSyncExternalStore(challenge.subscribe, challenge.phase);

/**
 * The fixes, in the order a designer would try them: air first, then copper, then the source. A fix whose move is null
 * on this board isn't one the card offers.
 */
interface Fix { id: string; label: string; why: string; move: (d: Device) => Move | null }
const FIXES: Fix[] = [
  // Only the starter box has vents to widen (moveBlocked says why elsewhere), so the card leaves the fix out there.
  { id: 'vents', label: 'Widen the vents', why: 'More air through the case', move: (d) => (moveBlocked(d, 'wider_vents') ? null : { kind: 'wider_vents' }) },
  { id: 'copper', label: 'Add more copper', why: 'Four copper layers instead of two spread the heat across the board', move: () => ({ kind: 'copper_pour' }) },
  {
    id: 'radio', label: 'Make the radio send less', why: 'A firmware setting, not a new part. It sends Wi-Fi nonstop; listening takes a quarter of the power (datasheet: 335 mA sending, 84 mA listening)',
    move: (d) => (d.parts.some((p) => p.id === 'mcu' && p.catalogId === 'esp32-c3') ? { kind: 'set_mode', part: 'mcu', mode: 'rx' } : null),
  },
];

/** The fixes the card offers for this device, with the move each makes, in the card's order. */
export const fixesOffered = (d: Device): Array<{ fix: Fix; move: Move }> =>
  FIXES.flatMap((fix) => { const move = fix.move(d); return move ? [{ fix, move }] : []; });

const whole = (c: number) => `${Math.round(c)} °C`;
/** A before and after: whole degrees, or tenths when they would read the same. */
const delta = (a: number, b: number) => (Math.round(a) === Math.round(b) ? `${a.toFixed(1)} → ${b.toFixed(1)} °C` : `${whole(a)} → ${whole(b)}`);

function Invite({ target, onTap }: { target: string; onTap: () => void }) {
  const el = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => (el.current ? pinToPart(el.current, target) : undefined), [target]);
  return <button ref={el} type="button" className="challenge-invite" aria-label="Tap the hottest part to cool it" onClick={onTap}><span className="challenge-ring" aria-hidden="true" /></button>;
}

export function Challenge() {
  const p = useChallenge();
  const hottest = useDevice((s) => s.shownReadings?.hottest ?? null);
  const d = useDevice((s) => s.device);
  const [open, setOpen] = useState(false);
  // Each fix made: the hottest spot just before it, and just before the next fix (so its own effect stays put).
  const [made, setMade] = useState<Record<string, { before: number; after?: number }>>({});
  // A tap on a part opens the card too, so the board itself answers.
  useEffect(() => gestures.on((g) => { if (challenge.active() && g.kind === 'tap') setOpen(true); }), []);
  useEffect(() => { if (p === 'fresh') { setOpen(false); setMade({}); } }, [p]);
  if (p === 'off') return null;
  const now = hottest?.c ?? null;
  // Where it started: the hottest spot just before the first fix (a part dragged around first can run hotter or cooler).
  if (now !== null && p === 'fresh') startC = now;
  if (now !== null && now < GOAL_C && p !== 'done') queueMicrotask(() => set('done'));
  const hot = d.parts.filter((x) => x.watts > 0).sort((a, b) => b.watts - a.watts)[0];
  const apply = (f: Fix) => {
    const m = f.move(d);
    if (!m || now === null) return;
    if (deviceStore.apply(m, f.label)) {
      setMade((x) => ({ ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v.after === undefined ? { ...v, after: now } : v])), [f.id]: { before: now } }));
      if (phase === 'fresh') set('fixing');
    }
  };
  const done = p === 'done';
  return (
    <div className={`challenge${done ? ' won' : ''}`}>
      <div className="challenge-head">
        <p className="challenge-temp" aria-live="polite">{now === null ? '…' : Math.round(now)}<span className="challenge-unit">°C</span></p>
        <h1 className="bench-title challenge-goal">{done ? 'Fine to touch' : `Too hot. Cool it below ${GOAL_C} °C`}</h1>
        <p className="challenge-line">
          {done && startC !== null && now !== null
            ? `${whole(startC)} to ${whole(now)} in a 25 °C room, with the same parts and no fan`
            : 'A Wi-Fi sensor in its case, simulated live from its parts\' datasheets. Too hot to touch: drag a part or tap the hot one'}
        </p>
        {done && (
          <div className="challenge-more" aria-label="Try more">
            <span>Also try</span>
            <button type="button" onClick={() => challenge.leave('radio')}>Signal</button>
            <button type="button" onClick={() => challenge.leave('air')}>Airflow</button>
            <button type="button" onClick={() => challenge.leave('flex')}>Bending</button>
            <button type="button" onClick={() => { challenge.leave(); document.querySelector<HTMLButtonElement>('.bench-menu .bring')?.click(); }}>Your own KiCad board</button>
          </div>
        )}
        {!done && <button type="button" className="link challenge-skip" onClick={() => challenge.leave()}>Skip, just explore</button>}
      </div>
      {!done && !open && hot && <Invite target={hot.id} onTap={() => setOpen(true)} />}
      {!done && open && (
        <section className="challenge-card" aria-label="Ways to cool it">
          <h2>Ways to cool it</h2>
          <ol>
            {fixesOffered(d).map(({ fix: f, move: m }) => {
              const mk = made[f.id];
              const isMade = mk !== undefined || JSON.stringify(applyMove(structuredClone(d), m)) === JSON.stringify(d);
              return (
                <li key={f.id} className={isMade ? 'made' : ''}>
                  <button type="button" className="fix" disabled={isMade} onClick={() => apply(f)}>{f.label}</button>
                  <span className="challenge-why">{f.why}</span>
                  {mk && now !== null && <span className="challenge-delta">{delta(mk.before, mk.after ?? now)}</span>}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
