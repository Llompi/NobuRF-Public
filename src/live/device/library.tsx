/**
 * The OpenUI library for the device bench. The model answers an ask by
 * choosing a lens, pinning callouts to the parts that matter and offering
 * design moves on them; the app owns every number and every move, so the
 * screen is the answer and nothing on it is the model's arithmetic.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createLibrary, defineComponent, useIsStreaming } from '@openuidev/react-lang';
import { z } from 'zod/v4';
import { canPin, pinToPart } from './scene3d';
import { SHEET_ID, showCard, usePhoneEitherWayUp } from './phone';
import { putPanelAway } from './dock';
import { InPhoneSlot } from './phone_slot';
import { holdHeadingPlace, holdsHeadingPlace, leadCards, READINGS, ScreenAwayContext, screenAway, screenCards, usePutAway, type LeadCard } from './screen_cards';
import { deviceStore, useDevice, type DeviceState, type Lens } from './state';
import { UP_FRONT_DEMO } from './demo_board';
import { cardTitleNow, fixedTitle, moveBlocked, moveLabel, nextPressPhase, type PressPhase, moveIsMade, type MoveKind } from './moves';
import { runCheck } from '../check';
import { PartInfo } from './part_info';
import { useRailPanel } from './drag_panel';
import { inBand, readingAt, type LensReading } from './lens_read';
import { ownAntennaBoardKey, ownAntennaSolvedFor, runOwnAntennaCheck, stopOwnAntennaCheck, useOwnAntennaCheck, gpuAdapterOrWhyNot } from '../own_antenna_check';
import { clampGeometry, geometryKey, live, useLive } from '../store';
import type { PatchGeometry } from '../patch_estimate';

const LENSES = ['all', 'radio', 'heat', 'air', 'flex'] as const;
const MOVES = ['fan', 'wider_vents', 'copper_pour', 'thicker_board', 'add_screw', 'retune_antenna', 'pour_back'] as const;

/** A number that glides to its new value instead of jumping. */
export function Tween({ value, digits = 1 }: { value: number; digits?: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    // A reading that had no value yet (a part just loaded) appears at once rather than tweening from nothing.
    const start = performance.now(), a = Number.isFinite(from.current) ? from.current : value, b = value;
    let raf = 0;
    const step = (t: number) => {
      const u = Math.min(1, (t - start) / 450), e = 1 - (1 - u) ** 3;
      const v = a + (b - a) * e;
      from.current = v;
      setShown(v);
      if (u < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{Number.isFinite(shown) ? shown.toFixed(digits) : '–'}</>;
}

/** What the scene reads at a target, in the lens you are looking through (see readingAt). */
function useReading(target: string): LensReading | null {
  const r = useDevice((s) => s.shownReadings);
  const ghz = useDevice((s) => s.antennaGHz);
  const device = useDevice((s) => s.device);
  const lens = useDevice((s) => s.lens);
  return readingAt(target, lens, device, r, r ? deviceStore.sim.fields() : null, ghz);
}

/** The power a part turns into heat, with steps; a guess on imported boards until someone sets it. */
function PowerStepper({ part }: { part: string }) {
  const p = useDevice((s) => s.device.parts.find((x) => x.id === part));
  if (!p || p.kind === 'battery' || p.kind === 'connector' || p.catalogId) return null;
  const set = (w: number) => { const watts = Math.min(10, Math.max(0, w)); deviceStore.apply({ kind: 'set_power', part, watts }, `${p.label} at ${+watts.toFixed(3)} W`); };
  return (
    <div className="power" role="group" aria-label={`Power of ${p.label}`}>
      <button type="button" onClick={() => set(p.watts - 0.1)} aria-label="Less power" disabled={p.watts <= 0}>−</button>
      <span><Tween value={p.watts} digits={Math.abs(p.watts * 10 - Math.round(p.watts * 10)) < 1e-6 ? 1 : 3} /> W</span>
      <button type="button" onClick={() => set(p.watts + 0.1)} aria-label="More power">+</button>
    </div>
  );
}

function FixButton({ move }: { move: MoveKind }) {
  // A made move reads "Applied" on the card where it was tapped; another card offering the same move drops the button,
  // so one tap never looks like several.
  const device = useDevice((s) => s.device);
  const made = useMemo(() => moveIsMade(device, move), [device, move]);
  const ghz = useDevice((s) => s.antennaGHz);
  const [tapped, setTapped] = useState(false);
  useEffect(() => { if (!made) setTapped(false); }, [made]);
  if (made && !tapped) return null;
  // A retune is not offered where the card itself says the antenna is in band, or where the patch only stands in for the board's own antenna.
  if (move === 'retune_antenna' && !tapped && (inBand(ghz) || device.ownAntenna)) return null;
  // Vents to widen are the starter box's only: open air has none, and your own case's openings come from its shape.
  if (move === 'wider_vents' && moveBlocked(device, move)) return null;
  return (
    <button type="button" className={`fix${made ? ' done' : ''}`} onClick={() => { setTapped(true); if (!deviceStore.apply({ kind: move })) setTapped(false); }} disabled={made}>
      {made ? 'Applied' : moveLabel(move, device)}
    </button>
  );
}

/** Which callout shows each move: the first card to offer it keeps it. */
const fixOwners = new Map<string, string>();
let fixVersion = 0;
const fixListeners = new Set<() => void>();
const onFixOwners = (l: () => void) => { fixListeners.add(l); return () => { fixListeners.delete(l); }; };
const fixOwnersVersion = () => fixVersion;
const bumpFixes = () => { fixVersion++; for (const l of fixListeners) l(); };
function claimFixes(target: string, fixes: readonly string[]): () => void {
  const mine = fixes.filter((m) => !fixOwners.has(m));
  for (const m of mine) fixOwners.set(m, target);
  bumpFixes();
  return () => { for (const m of mine) if (fixOwners.get(m) === target) fixOwners.delete(m); bumpFixes(); };
}

const Callout = defineComponent({
  name: 'Callout',
  description: 'A card pinned in 3D to one target on the device, with its live reading (the app adds the number). target: a part id from the device description in the ask, a trace id from the device description (its power and RF traces, when it lists any), antenna, inlet or outlet vent, press (where a thumb presses the board), hottest (the hottest spot), pour (the edge of a copper pour by the antenna, when the device description lists one; it reads the gap and the pull on the antenna). text: what to look at in at most five words, no numbers. fixes: one or two design moves to offer here; each move belongs on one callout only.',
  props: z.object({ target: z.string(), text: z.string(), fixes: z.array(z.enum(MOVES)).optional() }),
  component: ({ props }) => {
    const el = useRef<HTMLDivElement>(null);
    const target = props.target === 'hottest' ? 'hottest' : props.target;
    useLayoutEffect(() => (el.current ? pinToPart(el.current, target) : undefined), [target]);
    const reading = useReading(target);
    // The card reacts when the physics moves its number: a surge of light in the lens's color.
    const last = useRef<number | null>(null);
    const [surge, setSurge] = useState(0);
    useEffect(() => {
      const v = reading?.value;
      if (v === undefined || !Number.isFinite(v)) return;
      const prev = last.current;
      last.current = v;
      if (prev !== null && Math.abs(v - prev) > Math.max(0.4, Math.abs(prev) * 0.012)) setSurge((n) => n + 1);
    }, [reading?.value]);
    useEffect(() => { deviceStore.select(target); }, [target]);
    // A move offered on two cards shows on the first one only: fewer words, one place to tap.
    // × puts the card away, pin and all, and the part card on the same target with it (screen_cards.ts); the next screen
    // brings them up again. Put away by the part card's ×, the pin stays (on a phone its tag, whose tap brings the cards
    // back). A put-away card lets go of its fixes, so another card can offer them.
    const putAway = usePutAway().get(target);
    const gone = putAway !== undefined;
    // A screen made in another view: the card steps back (gone from the page, its fixes too) until that view returns.
    const away = useContext(ScreenAwayContext);
    // A fix this card offered, made after it came up, retitles it with what the fix did (as Bench does).
    const [since, setSince] = useState(() => deviceStore.get().log[0]?.id ?? 0);
    // The press this card has seen: once that thumb lets go (or presses again), a strain card's words about the bend no
    // longer hold. A typed bend ask adds its press just after the card mounts, so the card watches rather than reads once.
    const pressedNow = useDevice((s) => !!s.device.press);
    const [press, setPress] = useState<PressPhase>(() => (deviceStore.get().device.press ? 'pressed' : 'none'));
    useEffect(() => { setSince(deviceStore.get().log[0]?.id ?? 0); setPress(deviceStore.get().device.press ? 'pressed' : 'none'); }, [target, props.text]);
    useEffect(() => { setPress((p) => nextPressPhase(p, pressedNow)); }, [pressedNow]);
    const newest = useDevice((s) => s.log[0]);
    const ghzNow = useDevice((s) => s.antennaGHz);
    const done = cardTitleNow({ text: props.text, fixes: props.fixes ?? [], newest: newest && newest.id > since ? newest : null, press: reading?.unit === 'µε' ? press : 'none', inBandNow: inBand(ghzNow) });
    const fixesKey = (props.fixes ?? []).join(',');
    useEffect(() => (gone || away ? undefined : claimFixes(target, (props.fixes ?? []).slice(0, 2))), [target, fixesKey, gone, away]); // eslint-disable-line react-hooks/exhaustive-deps
    useSyncExternalStore(onFixOwners, fixOwnersVersion, fixOwnersVersion);
    const mine = (props.fixes ?? []).slice(0, 2).filter((m) => fixOwners.get(m) === target);
    const phone = usePhoneEitherWayUp();
    const surgeClass = surge ? (surge % 2 ? ' surge-a' : ' surge-b') : '';
    const card = (
        <div className={`callout-card${surgeClass}`} data-target={target}>
          <button type="button" className="callout-close" aria-label="Dismiss this card" onClick={() => screenCards.putAway(target, 'cards and pin')}>×</button>
          <p className="callout-text">{done}</p>
          {reading && (
            <p className={`callout-reading ${reading.state ?? ''}`}>
              <span className="big"><Tween value={reading.value} digits={reading.digits} /></span> <span className="unit">{reading.unit}</span>
              <span className="callout-label">{reading.label}</span>
            </p>
          )}
          <PowerStepper part={target} />
          {mine.length > 0 && <div className="fixes">{mine.map((m) => <FixButton key={m} move={m} />)}</div>}
        </div>
    );
    // On a phone either way up the part keeps a tag with its live number, and the card moves to the dock's sheet.
    if (away || putAway === 'cards and pin') return null;
    // A put-away card's tag brings its cards back, drawn before the dock is asked to show this one.
    const showThisCard = () => { if (gone) flushSync(() => screenCards.bringBack(target)); showCard(target); };
    return (
      <div className="callout" ref={el} style={{ visibility: 'hidden' }} data-target={target}>
        {!phone && !gone && <svg className="callout-leader" aria-hidden="true"><line x1="0" y1="0" x2="0" y2="0" /></svg>}
        <span className="callout-dot" aria-hidden="true" />
        {phone ? (
          <>
            <button type="button" className={`callout-tag ${reading?.state ?? ''}${surgeClass}`} onClick={showThisCard}>
              {reading ? <><Tween value={reading.value} digits={Math.min(reading.digits, 1)} /> {reading.unit}</> : props.text}
            </button>
            {!gone && <InPhoneSlot id={SHEET_ID} sidewaysToo>{card}</InPhoneSlot>}
          </>
        ) : !gone && card}
      </div>
    );
  },
});

/** Parts listed by name in the readings panel, hottest first. */
const SHOWN_PARTS = 5;
/** Parts named in each change's before-and-after line. */
const SHOWN_DELTAS = 3;

/** Live readings with before and after for each move made. */
export function ReadingsPanel() {
  const r = useDevice((s) => s.shownReadings);
  const ghz = useDevice((s) => s.antennaGHz);
  const log = useDevice((s) => s.log);
  const parts = useDevice((s) => s.device.parts);
  const hasAntenna = useDevice((s) => s.device.hasAntenna !== false);
  const standInFor = useDevice((s) => s.device.ownAntenna?.ref ?? null);
  const sel = useDevice((s) => s.selected), lens = useDevice((s) => s.lens);
  const rail = useRailPanel(`${sel}|${lens}|${log[0]?.id ?? ''}`);
  // On a phone × folds the readings to their chip (and they come up folded again after a move, as quiet panels do); on
  // a wider screen it puts them away until the next move or pick. Either way, on a screen they lead, the view's heading
  // comes back for the rest of the screen (screen_cards.ts).
  const phone = usePhoneEitherWayUp();
  const putAway = (panel: HTMLElement) => { if (phone) putPanelAway(panel); else rail.close(); screenCards.putAway(READINGS, 'cards'); };
  if (!r || rail.gone) return null;
  // A big imported board has dozens of warm parts: list the hottest few so the panel stays on screen.
  const warm = parts.filter((p) => p.watts > 0 && Number.isFinite(r.partTempC[p.id])).sort((a, b) => r.partTempC[b.id] - r.partTempC[a.id]);
  const shown = warm.slice(0, SHOWN_PARTS);
  const rows: Array<[string, number, string, number]> = [
    ...shown.map((p): [string, number, string, number] => [p.label, r.partTempC[p.id], '°C', 1]),
    ...(hasAntenna ? [[standInFor ? `Stand-in patch at ${standInFor}` : 'Antenna', ghz, 'GHz', 3] as [string, number, string, number]] : []),
    ['Peak strain', r.maxStrainMicro, 'µε', 0],
    ['Air through the case', r.airPeakMps, 'm/s', 2],
  ];
  return (
    <section className="rail-panel readings" {...rail.panelProps}>
      <button type="button" className="callout-close" aria-label={phone ? 'Put the readings away' : 'Dismiss the readings'} onClick={(e) => putAway(e.currentTarget.parentElement!)}>×</button>
      <h2>Live</h2>
      <dl>{rows.map(([k, v, u, dg]) => <div key={k}><dt>{k}</dt><dd><Tween value={v} digits={dg} /> <span className="unit">{u}</span></dd></div>)}</dl>
      {warm.length > shown.length && <p className="more-parts">{warm.length - shown.length} cooler parts not listed</p>}
      {log.length > 0 && (
        <ol className="changes">
          {log.slice(0, 2).map((e, i) => {
            // Each move's effect ends where the board was next changed: by hand (after), or by the next move (the log is
            // newest first). The newest, untouched since, runs to now.
            const after = e.after !== undefined ? e.after ?? r : (i > 0 && log[i - 1].before) || r;
            const afterGHz = e.afterGHz ?? (i > 0 ? log[i - 1].beforeGHz : ghz);
            const deltas: string[] = [];
            // The few parts that moved most; a big board would otherwise list every part.
            const moved = e.before ? parts.filter((p) => p.watts > 0)
              .map((p) => ({ p, d: after.partTempC[p.id] - e.before!.partTempC[p.id] }))
              .filter(({ d }) => Math.abs(d) >= 0.5)
              .sort((a, b) => Math.abs(b.d) - Math.abs(a.d)) : [];
            // A swapped part's label is already the new one's; the line names what was swapped in, so the delta says "It".
            const self = (p: { id: string }) => e.move.kind === 'swap_part' && e.move.part === p.id;
            for (const { p, d } of moved.slice(0, SHOWN_DELTAS)) deltas.push(`${self(p) ? 'It' : p.label} ${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} °C`);
            if (moved.length > SHOWN_DELTAS) deltas.push(`${moved.length - SHOWN_DELTAS} more parts`);
            const dg = afterGHz - e.beforeGHz;
            if (e.before && hasAntenna && Math.abs(dg) >= 0.002) deltas.push(`${standInFor ? 'Stand-in patch' : 'Antenna'} ${dg > 0 ? '+' : '−'}${Math.abs(dg * 1000).toFixed(0)} MHz`);
            // Strain compares only while a thumb still presses: letting go zeroes it, which no move did.
            if (e.before && e.before.maxStrainMicro > 0 && after.maxStrainMicro > 0) {
              const ds = after.maxStrainMicro / e.before.maxStrainMicro - 1;
              if (Math.abs(ds) >= 0.05) deltas.push(`Strain ${ds > 0 ? '+' : '−'}${Math.abs(ds * 100).toFixed(0)} %`);
            }
            return <li key={e.id}><strong>{e.label}</strong>{deltas.length > 0 && <span>{deltas.join(' · ')}</span>}</li>;
          })}
        </ol>
      )}
    </section>
  );
}

/** The device's patch as the patch studio's geometry (the full solve takes the patch alone, on its board). */
function patchOf(a: PatchGeometry & { xMm: number; yMm: number }): PatchGeometry {
  return { lMm: a.lMm, wMm: a.wMm, hMm: a.hMm, epsR: a.epsR, tanDelta: a.tanDelta, feedXMm: a.feedXMm, feedYMm: a.feedYMm };
}

/** |S11| over the solved band, the -10 dB line, and the radio band the board is meant for shaded. */
function SolvedMatchChart({ fGHz, s11Db, bandGHz }: { fGHz: number[]; s11Db: number[]; bandGHz: readonly [number, number] }) {
  const W = 220, H = 92, f0 = fGHz[0], f1 = fGHz[fGHz.length - 1], dbFloor = Math.min(-20, Math.floor(Math.min(...s11Db) / 5) * 5);
  const x = (f: number) => ((f - f0) / (f1 - f0)) * W, y = (db: number) => (Math.min(0, db) / dbFloor) * H;
  const path = fGHz.map((f, i) => `${i ? 'L' : 'M'}${x(f).toFixed(1)},${y(s11Db[i]).toFixed(1)}`).join('');
  return (
    <svg className="solved-chart" viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label={`Match of your antenna from ${f0.toFixed(1)} to ${f1.toFixed(1)} GHz`}>
      <rect x={x(Math.max(f0, bandGHz[0]))} y={0} width={Math.max(0, x(Math.min(f1, bandGHz[1])) - x(Math.max(f0, bandGHz[0])))} height={H} className="solved-band" />
      <line x1={0} x2={W} y1={y(-10)} y2={y(-10)} className="solved-ten" />
      <path d={path} className="solved-curve" />
      <text x={0} y={H + 12} className="solved-axis">{f0.toFixed(1)} GHz</text>
      <text x={W} y={H + 12} textAnchor="end" className="solved-axis">{f1.toFixed(1)} GHz</text>
      <text x={W} y={y(-10) - 3} textAnchor="end" className="solved-axis">−10 dB</text>
    </svg>
  );
}

/** The band the antenna is meant for, in words: the 2.4 GHz band, or the band round another frequency. */
const bandName = (check: { centerGHz: number }) => `the ${check.centerGHz.toFixed(check.centerGHz < 1 ? 3 : 1)} GHz band`;

/** The share of the power going into the antenna at a reflection of s11Db, in whole percent. */
const powerTakenPercent = (s11Db: number) => Math.round((1 - 10 ** (s11Db / 10)) * 100);

/** The part of a solved result that scrolls under its headline: it takes focus, since Safari scrolls by keyboard only
 *  what can, and its foot fades while there is more below (live.css). */
function ProofMore({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  useEffect(() => {
    const el = box.current!;
    const check = () => setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
    const sizes = new ResizeObserver(check);
    sizes.observe(el);
    el.addEventListener('scroll', check, { passive: true });
    return () => { sizes.disconnect(); el.removeEventListener('scroll', check); };
  }, []);
  return <div ref={box} className={`proof-more${moreBelow ? ' more-below' : ''}`} tabIndex={0} role="region" aria-label="More on your antenna's solve">{children}</div>;
}

/** The full solve of an imported board's own antenna: their copper, solved in their browser on WebGPU. */
function OwnAntennaSolvePanel() {
  const device = useDevice((s) => s.device);
  const check = useOwnAntennaCheck();
  const key = ownAntennaBoardKey(device);
  const [gpuMissing, setGpuMissing] = useState<string | null>(null);
  useEffect(() => { let live = true; gpuAdapterOrWhyNot().then((adapter) => { if (live) setGpuMissing(typeof adapter === 'string' ? adapter : null); }); return () => { live = false; }; }, []);
  const own = device.ownAntenna!;
  const solved = ownAntennaSolvedFor(device);
  const mine = check.status !== 'idle' && check.boardKey === key;
  const cannot = solved ? null : own.unsolvableBecause ?? gpuMissing;
  return (
    <section className="rail-panel proof own-antenna">
      <h2>Your antenna</h2>
      {cannot ? (
        <p className="proof-note">{cannot}</p>
      ) : mine && check.status === 'unavailable' ? (
        <>
          <p className="proof-note">{check.reason}</p>
          <button type="button" className="fix proof-go" onClick={() => runOwnAntennaCheck(device)}>Try {own.ref} again</button>
        </>
      ) : mine && check.status === 'running' ? (
        <div className="proof-run">
          <div className="proof-bar"><span style={{ transform: `scaleX(${check.progress})` }} /></div>
          <p>{check.label}</p>
          <button type="button" className="proof-stop" onClick={stopOwnAntennaCheck}>Stop</button>
        </div>
      ) : solved ? (
        <div className="proof-done">
          <p className="proof-num"><span className="big"><Tween value={solved.worstInBandDb} digits={1} /></span> <span className="unit">dB at worst across {bandName(solved)}</span></p>
          {/* Taller than the room the panel has, the rest scrolls under the headline. */}
          <ProofMore>
            <p>{solved.coversBand
              ? `In this solve it is matched across ${bandName(solved)}: at least 90 % of the power goes into the antenna.`
              : `In this solve it is not matched across ${bandName(solved)}: ${solved.bestInBandDb <= -10 ? 'only part of the band takes the power' : `at best ${powerTakenPercent(solved.bestInBandDb)} % of the power goes in`}, before any parts between the chip and the antenna match it.`}
              {' '}{solved.matchedBandGHz ? `Its best match is at ${solved.bestGHz.toFixed(2)} GHz (${solved.bestDb.toFixed(1)} dB).` : `Its deepest dip is at ${solved.bestGHz.toFixed(2)} GHz (${solved.bestDb.toFixed(1)} dB), short of a match.`}</p>
            <SolvedMatchChart fGHz={solved.fGHz} s11Db={solved.s11Db} bandGHz={solved.bandGHz} />
            <ul className="solved-notes">{[...solved.roughBecause, ...solved.notes].map((n) => <li key={n}>{n}</li>)}</ul>
            <p>Full-wave FDTD on {solved.solver}, {solved.seconds.toFixed(0)} s. No measured board has checked this solve yet, so take its numbers as a guide.</p>
          </ProofMore>
        </div>
      ) : (
        <>
          {mine && check.status === 'error' && <p className="bad">The solve stopped: {check.message}</p>}
          <button type="button" className="fix proof-go" onClick={() => runOwnAntennaCheck(device)}>Solve {own.ref}, your antenna</button>
          <p className="proof-note">Runs NobuRF's field solver on your antenna's own copper and the ground round it, in your browser. A minute or more on a laptop GPU.</p>
        </>
      )}
    </section>
  );
}

/** The real NobuRF field solve of the antenna on screen, run in the browser, set against the live estimate. */
export function FullSolvePanel() {
  const own = useDevice((s) => !!s.device.ownAntenna);
  return own ? <OwnAntennaSolvePanel /> : <PatchSolvePanel />;
}

/** The full solve of the bench's own patch, set against the live estimate. */
function PatchSolvePanel() {
  const antenna = useDevice((s) => s.device.antenna);
  const hasAntenna = useDevice((s) => s.device.hasAntenna !== false);
  const check = useLive((s) => s.check);
  const key = geometryKey(clampGeometry(patchOf(antenna)));
  if (!hasAntenna) return null;
  const mine = check.status !== 'idle' && check.geometryKey === key;
  const start = () => { live.setGeometry(patchOf(antenna)); runCheck(); };
  return (
    <section className="rail-panel proof">
      <h2>Full solve</h2>
      {mine && check.status === 'running' ? (
        <div className="proof-run">
          <div className="proof-bar"><span style={{ transform: `scaleX(${check.progress})` }} /></div>
          <p>{check.label}</p>
        </div>
      ) : mine && check.status === 'done' ? (
        <div className="proof-done">
          <p className="proof-num"><span className="big"><Tween value={check.solvedPeakGHz} digits={3} /></span> <span className="unit">GHz solved</span></p>
          <p>The estimate said {check.estimatePeakGHz.toFixed(3)} GHz, {Math.abs(((check.estimatePeakGHz - check.solvedPeakGHz) / check.solvedPeakGHz) * 100).toFixed(1)} % {check.estimatePeakGHz > check.solvedPeakGHz ? 'high' : 'low'}. Full-wave FDTD on {check.solver}, {check.seconds.toFixed(0)} s, patch alone on its board.</p>
        </div>
      ) : (
        <>
          {mine && check.status === 'error' && <p className="bad">The solve stopped: {check.message}</p>}
          <button type="button" className="fix proof-go" onClick={start}>Check the antenna with a full solve</button>
          <p className="proof-note">Runs NobuRF's field solver on this exact patch in your browser.</p>
        </>
      )}
    </section>
  );
}

const FullSolve = defineComponent({
  name: 'FullSolve',
  description: 'Panel with a button that runs the NobuRF full-wave solve of the antenna on screen in the browser and shows how far the live estimate was off. Include it whenever the ask is about the antenna, tuning or trusting the numbers.',
  props: z.object({}),
  component: () => <InPhoneSlot id={SHEET_ID} sidewaysToo><FullSolvePanel /></InPhoneSlot>,
});

const Readings = defineComponent({
  name: 'Readings',
  description: 'Side panel of live readings (part temperatures, antenna frequency, strain, air) and what each move changed. Include it in most answers.',
  props: z.object({}),
  component: () => <InPhoneSlot id={SHEET_ID} sidewaysToo><ReadingsPanel /></InPhoneSlot>,
});

const NextSteps = defineComponent({
  name: 'NextSteps',
  description: 'Not shown any more (the person asks by pointing, not by reading questions); leave it out.',
  props: z.object({ items: z.array(z.string()) }),
  // Kept so older answers still parse; the next ask comes from the hands, so nothing is drawn.
  component: () => null,
});

/** Whether a screen's lead card has its place now: a pinned card's target on the board, a part card's part, readings. */
function leadOnBoard(card: LeadCard, s: DeviceState): boolean {
  if (card.typeName === 'Callout') return canPin(s.device, card.target);
  if (card.typeName === 'PartInfo') return s.device.parts.some((p) => p.id === card.target);
  return s.shownReadings !== null;
}

/** The headline a view shows while no screen holds its place. */
export const LENS_TITLE: Record<Lens, string> = { device: '', all: 'Everything at once', radio: 'How the antenna sends', heat: 'Where it runs hot', air: 'How air moves through it', flex: 'Where a thumb bends it' };

const Bench = defineComponent({
  name: 'Bench',
  description: 'The screen: the device in 3D seen through one lens. title: at most four plain words saying what the change means for the device, an outcome a non-engineer gets (like Cooler with a buck, Thumb bends the board, Antenna out of tune), never which hand move was made (not Regulator moved, not Trace rerouted), no jargon, no period. lens: all (every field layered at once: heat on the board, strain where a press bends it, antenna current and beam, airflow), radio (antenna current and beam), heat (board temperature), air (airflow through the case), flex (board bending under a press). children: one or two callouts, then Readings, then FullSolve when the antenna matters.',
  props: z.object({ title: z.string(), lens: z.enum(LENSES), children: z.array(z.union([Callout.ref, Readings.ref, FullSolve.ref, NextSteps.ref, PartInfo.ref])) }),
  component: ({ props, renderNode }) => {
    // The screen's lens applies only when the person is not already looking for one thing while asking by hand (see screenLens).
    // The view this screen came up in: its own lens, or the view a hand gesture was made in (that view keeps itself).
    const [home, setHome] = useState<Lens | null>(null);
    useEffect(() => {
      if (LENSES.includes(props.lens)) deviceStore.screenLens(props.lens as Lens);
      setHome(deviceStore.get().lens);
    }, [props.lens, props.title]);
    // Each view owns its answers: switch to another view and this screen's cards step back (they return with their
    // view), so a flex card never reads out a trace length under a radio headline.
    const lens = useDevice((s) => s.lens);
    const away = screenAway(home, lens);
    // A fix made after this screen came up retitles it with what the fix did (the newest one wins).
    const [since, setSince] = useState(() => deviceStore.get().log[0]?.id ?? 0);
    const programKey = JSON.stringify(props);
    useEffect(() => { setSince(deviceStore.get().log[0]?.id ?? 0); }, [programKey]);
    const newest = useDevice((s) => s.log[0]);
    const ghzNow = useDevice((s) => s.antennaGHz);
    const fixed = newest && newest.id > since ? fixedTitle(newest.move.kind, inBand(ghzNow)) : null;
    const title = fixed ?? props.title;
    // The headline stands with the screen's lead cards: once they are put away or stepped back, the view's own heading
    // shows in its place (bench.tsx). Taken before the page paints, so the two never show together for a frame.
    const putAway = usePutAway();
    const comingIn = useIsStreaming();
    const leads = leadCards(props.children);
    const holds = useDevice((s) => holdsHeadingPlace({ away, comingIn, leads, putAway }, (card) => leadOnBoard(card, s)));
    useLayoutEffect(() => (holds ? holdHeadingPlace() : undefined), [holds]);
    return (
      <div className="bench">
        {holds && <h1 className="bench-title" key={title}>{title}</h1>}
        <ScreenAwayContext.Provider value={away}>{renderNode(props.children)}</ScreenAwayContext.Provider>
      </div>
    );
  },
});

export const benchLibrary = createLibrary({
  root: 'Bench',
  components: [Bench, Callout, Readings, FullSolve, NextSteps, PartInfo],
  componentGroups: [
    { name: 'Screen', components: ['Bench'] },
    { name: 'On the device', components: ['Callout', 'Readings', 'FullSolve', 'NextSteps', 'PartInfo'], notes: [
      '- When the ask is about one part (Tell me about ...), pin one callout on it and add PartInfo for it instead of Readings.',
      '- Pin one or two callouts, on the targets the ask is about. Offer one or two fixes that address what each callout shows, and never the same fix on two callouts.',
      '- Never write numbers in text: the app shows every reading live and they change as the person edits.',
      '- When the ask says I am looking at the radio, heat, air or flex view, answer in that lens: use it in Bench, and pick callouts and fixes about what that view shows (the app keeps the person in that view either way).',
    ] },
  ],
});

export const BENCH_PROMPT_OPTIONS = {
  preamble: [
    `You are NobuRF Live. ${UP_FRONT_DEMO.aiIntro}`,
    'Live coarse solvers run on it as the person edits: heat spreading in the board, airflow through the case, board bending under a press, and the antenna estimate. Answer each ask with a screen, not prose: pick the lens that shows it, pin callouts on what matters, offer design moves.',
    'Physics to steer by: the part that burns the most power on the least copper runs hottest (the device description gives each part\'s temperature); a fan or wider vents cool it; four copper layers spread heat. A thumb pressing the middle of the board bends it most (the case is open, no lid); a screw near the press or a thicker board stiffens it, but the antenna sits on the same board, so where the bench\'s patch antenna is drawn a thicker board pulls it down out of the 2.4 GHz band and it then needs retuning. A press alone leaves the antenna estimate where it was: never say bending pulls the antenna off band. The strain on a trace is not the peak strain of the board: never call the strain on a trace the highest strain.',
    'The device description may list a copper pour on the antenna\'s own layer, a gap back from the patch: copper that close pulls the antenna down a little, which many shipping products live with, so the question is how close is too close, not whether copper may be there; when the pull eats into the band, pin a callout on pour and offer pour_back (pull the copper back), never a part swap.',
    'The person may load their own KiCad board or 3D solids; the device description that comes with each ask is the truth, so use its part ids. Write in US English, sentence case, no dashes as punctuation. Keep words few: the screen should show, not tell.',
  ].join(' '),
  examples: [
    'root = Bench("What runs hot", "heat", [c1, c2, r])\nc1 = Callout("reg", "Hottest part", ["copper_pour", "fan"])\nc2 = Callout("inlet", "Air comes in here", ["wider_vents"])\nr = Readings()',
    'root = Bench("The regulator", "heat", [c1, i])\nc1 = Callout("reg", "Turns 5 V into 3.3 V", ["fan"])\ni = PartInfo("reg")',
  ],
};
