/**
 * The OpenUI library for the device bench. The model answers an ask by
 * choosing a lens, pinning callouts to the parts that matter and offering
 * design moves on them; the app owns every number and every move, so the
 * screen is the answer and nothing on it is the model's arithmetic.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createLibrary, defineComponent, useTriggerAction } from '@openuidev/react-lang';
import { z } from 'zod/v4';
import { pinToPart } from './scene3d';
import { SHEET_ID, showCard, usePhone } from './phone';
import { deviceStore, useDevice, type Lens } from './state';
import { applyMove, MOVE_LABEL, RADIO_BAND, type MoveKind } from './moves';
import { runCheck } from '../check';
import { clampGeometry, geometryKey, live, useLive } from '../store';
import type { PatchGeometry } from '../patch_estimate';

const LENSES = ['all', 'radio', 'heat', 'air', 'flex'] as const;
const MOVES = ['fan', 'wider_vents', 'copper_pour', 'thicker_board', 'add_screw', 'retune_antenna'] as const;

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

/** What the scene reads at a target, as a value, its unit and a short label. */
function useReading(target: string): { label: string; value: number; unit: string; digits: number; state?: 'good' | 'bad' } | null {
  const r = useDevice((s) => s.readings);
  const ghz = useDevice((s) => s.antennaGHz);
  const device = useDevice((s) => s.device);
  if (target === 'antenna') {
    if (device.hasAntenna === false) return null;
    const inBand = ghz >= RADIO_BAND[0] && ghz <= RADIO_BAND[1];
    return { label: inBand ? 'estimate in band' : 'estimate out of band', value: ghz, unit: 'GHz', digits: 2, state: inBand ? 'good' : 'bad' };
  }
  if (!r) return null;
  if (target === 'press') return { label: 'peak strain', value: r.maxStrainMicro, unit: 'µε', digits: 0, state: r.maxStrainMicro > 1000 ? 'bad' : 'good' };
  if (target === 'inlet' || target === 'outlet') return { label: 'air speed', value: r.airPeakMps, unit: 'm/s', digits: 2 };
  if (target === 'hottest') return { label: 'hottest spot', value: r.hottest.c, unit: '°C', digits: 1, state: r.hottest.c > 70 ? 'bad' : 'good' };
  const t = r.partTempC[target];
  if (t === undefined) return null;
  const part = device.parts.find((p) => p.id === target);
  return { label: part?.label ?? target, value: t, unit: '°C', digits: 1, state: t > 70 ? 'bad' : 'good' };
}

/** The power a part turns into heat, with steps; a guess on imported boards until someone sets it. */
function PowerStepper({ part }: { part: string }) {
  const p = useDevice((s) => s.device.parts.find((x) => x.id === part));
  if (!p || p.kind === 'battery' || p.kind === 'connector') return null;
  const set = (w: number) => deviceStore.apply({ kind: 'set_power', part, watts: Math.max(0, w) }, `${p.label} at ${Math.max(0, w).toFixed(1)} W`);
  return (
    <div className="power" role="group" aria-label={`Power of ${p.label}`}>
      <button type="button" onClick={() => set(p.watts - 0.1)} aria-label="Less power" disabled={p.watts <= 0}>−</button>
      <span><Tween value={p.watts} digits={1} /> W</span>
      <button type="button" onClick={() => set(p.watts + 0.1)} aria-label="More power">+</button>
    </div>
  );
}

function FixButton({ move }: { move: MoveKind }) {
  const [clicked, setClicked] = useState(false);
  // A move another card already made shows as applied here too: making it again would change nothing.
  const device = useDevice((s) => s.device);
  const done = clicked || JSON.stringify(applyMove(structuredClone(device), { kind: move })) === JSON.stringify(device);
  return (
    <button type="button" className={`fix${done ? ' done' : ''}`} onClick={() => { if (deviceStore.apply({ kind: move })) setClicked(true); }} disabled={done}>
      {done ? 'Applied' : MOVE_LABEL[move]}
    </button>
  );
}

/** On a phone, its children join the card sheet; elsewhere they stay put. */
function PhoneSheet({ children }: { children: ReactNode }) {
  return usePhone() ? <InSheet>{children}</InSheet> : <>{children}</>;
}

/** Moves its children into the phone's card sheet. */
function InSheet({ children }: { children: ReactNode }) {
  const [sheet, setSheet] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setSheet(document.getElementById(SHEET_ID)); }, []);
  return sheet ? createPortal(children, sheet) : null;
}

const Callout = defineComponent({
  name: 'Callout',
  description: 'A card pinned in 3D to one target on the device, with its live reading (the app adds the number). target: a part id from the device description in the ask (on the demo board: mcu radio chip, reg regulator, bat battery, usb connector), antenna, inlet or outlet vent, press (where a thumb presses the case), hottest (the hottest spot). text: what to look at in at most eight words, no numbers. fixes: design moves to offer here.',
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
    const phone = usePhone();
    const surgeClass = surge ? (surge % 2 ? ' surge-a' : ' surge-b') : '';
    const card = (
        <div className={`callout-card${surgeClass}`} data-target={target}>
          <p className="callout-text">{props.text}</p>
          {reading && (
            <p className={`callout-reading ${reading.state ?? ''}`}>
              <span className="big"><Tween value={reading.value} digits={reading.digits} /></span> <span className="unit">{reading.unit}</span>
              <span className="callout-label">{reading.label}</span>
            </p>
          )}
          <PowerStepper part={target} />
          {props.fixes && props.fixes.length > 0 && <div className="fixes">{props.fixes.slice(0, 3).map((m) => <FixButton key={m} move={m} />)}</div>}
        </div>
    );
    // On a phone the part keeps a tag with its live number, and the card moves to the sheet at the bottom.
    return (
      <div className="callout" ref={el} style={{ visibility: 'hidden' }} data-target={target}>
        <span className="callout-dot" aria-hidden="true" />
        {phone ? (
          <>
            <button type="button" className={`callout-tag ${reading?.state ?? ''}${surgeClass}`} onClick={() => showCard(target)}>
              {reading ? <><Tween value={reading.value} digits={Math.min(reading.digits, 1)} /> {reading.unit}</> : props.text}
            </button>
            <InSheet>{card}</InSheet>
          </>
        ) : card}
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
  const r = useDevice((s) => s.readings);
  const ghz = useDevice((s) => s.antennaGHz);
  const log = useDevice((s) => s.log);
  const parts = useDevice((s) => s.device.parts);
  const hasAntenna = useDevice((s) => s.device.hasAntenna !== false);
  if (!r) return null;
  // A big imported board has dozens of warm parts: list the hottest few so the panel stays on screen.
  const warm = parts.filter((p) => p.watts > 0 && Number.isFinite(r.partTempC[p.id])).sort((a, b) => r.partTempC[b.id] - r.partTempC[a.id]);
  const shown = warm.slice(0, SHOWN_PARTS);
  const rows: Array<[string, number, string, number]> = [
    ...shown.map((p): [string, number, string, number] => [p.label, r.partTempC[p.id], '°C', 1]),
    ...(hasAntenna ? [['Antenna', ghz, 'GHz', 3] as [string, number, string, number]] : []),
    ['Peak strain', r.maxStrainMicro, 'µε', 0],
    ['Air through the case', r.airPeakMps, 'm/s', 2],
  ];
  return (
    <section className="rail-panel readings">
      <h2>Live</h2>
      <dl>{rows.map(([k, v, u, dg]) => <div key={k}><dt>{k}</dt><dd><Tween value={v} digits={dg} /> <span className="unit">{u}</span></dd></div>)}</dl>
      {warm.length > shown.length && <p className="more-parts">{warm.length - shown.length} cooler parts not listed</p>}
      {log.length > 0 && (
        <ol className="changes">
          {log.map((e, i) => {
            // Each move's effect ends where the next move began (the log is newest first); the newest runs to now.
            const after = (i > 0 && log[i - 1].before) || r;
            const afterGHz = i > 0 ? log[i - 1].beforeGHz : ghz;
            const deltas: string[] = [];
            // The few parts that moved most; a big board would otherwise list every part.
            const moved = e.before ? parts.filter((p) => p.watts > 0)
              .map((p) => ({ p, d: after.partTempC[p.id] - e.before!.partTempC[p.id] }))
              .filter(({ d }) => Math.abs(d) >= 0.5)
              .sort((a, b) => Math.abs(b.d) - Math.abs(a.d)) : [];
            for (const { p, d } of moved.slice(0, SHOWN_DELTAS)) deltas.push(`${p.label} ${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} °C`);
            if (moved.length > SHOWN_DELTAS) deltas.push(`${moved.length - SHOWN_DELTAS} more parts`);
            const dg = afterGHz - e.beforeGHz;
            if (e.before && hasAntenna && Math.abs(dg) >= 0.002) deltas.push(`Antenna ${dg > 0 ? '+' : '−'}${Math.abs(dg * 1000).toFixed(0)} MHz`);
            if (e.before && e.before.maxStrainMicro > 0) {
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

/** The real NobuRF field solve of the antenna on screen, run in the browser, set against the live estimate. */
export function FullSolvePanel() {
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
  description: 'Panel with a button that runs the real NobuRF full-wave solve of the antenna on screen in the browser and shows how far the live estimate was off. Include it whenever the ask is about the antenna, tuning or trusting the numbers.',
  props: z.object({}),
  component: () => <PhoneSheet><FullSolvePanel /></PhoneSheet>,
});

const Readings = defineComponent({
  name: 'Readings',
  description: 'Side panel of live readings (part temperatures, antenna frequency, strain, air) and what each move changed. Include it in most answers.',
  props: z.object({}),
  component: () => <PhoneSheet><ReadingsPanel /></PhoneSheet>,
});

const NextSteps = defineComponent({
  name: 'NextSteps',
  description: 'Two to four short follow-up asks as chips; tapping one asks it.',
  props: z.object({ items: z.array(z.string()) }),
  component: ({ props }) => {
    const trigger = useTriggerAction();
    const list = (props.items ?? []).filter((x) => typeof x === 'string' && x.trim()).slice(0, 4);
    return list.length ? <nav className="next-steps" aria-label="Ask next">{list.map((x) => <button key={x} type="button" onClick={() => void trigger(x)}>{x}</button>)}</nav> : null;
  },
});

const Bench = defineComponent({
  name: 'Bench',
  description: 'The screen: the device in 3D seen through one lens. title names what this view shows in a few words (no period). lens: all (every field layered at once: heat on the board, strain where a press bends it, antenna current and beam, airflow), radio (antenna current and beam), heat (board temperature), air (airflow through the case), flex (board bending under a press). children: callouts, then Readings, then FullSolve when the antenna matters, then NextSteps.',
  props: z.object({ title: z.string(), lens: z.enum(LENSES), children: z.array(z.union([Callout.ref, Readings.ref, FullSolve.ref, NextSteps.ref])) }),
  component: ({ props, renderNode }) => {
    useEffect(() => { if (LENSES.includes(props.lens)) deviceStore.setLens(props.lens as Lens); }, [props.lens]);
    return (
      <div className="bench">
        <h1 className="bench-title" key={props.title}>{props.title}</h1>
        {renderNode(props.children)}
      </div>
    );
  },
});

export const benchLibrary = createLibrary({
  root: 'Bench',
  components: [Bench, Callout, Readings, FullSolve, NextSteps],
  componentGroups: [
    { name: 'Screen', components: ['Bench'] },
    { name: 'On the device', components: ['Callout', 'Readings', 'FullSolve', 'NextSteps'], notes: [
      '- Pin one to three callouts, on the targets the ask is about. Offer fixes that address what the callout shows.',
      '- Never write numbers in text: the app shows every reading live and they change as the person edits.',
    ] },
  ],
});

export const BENCH_PROMPT_OPTIONS = {
  preamble: [
    'You are NobuRF Live. On screen is a small wireless sensor in a case, in 3D: a 90 x 56 mm FR-4 board with a 2.4 GHz patch antenna at the left end, a radio chip (mcu, 0.6 W), a regulator (reg, 0.9 W), a coin cell (bat) and a USB connector (usb), a vent in each end wall, four corner screws.',
    'Live coarse solvers run on it as the person edits: heat spreading in the board, airflow through the case, board bending under a press, and the antenna estimate. Answer each ask with a screen, not prose: pick the lens that shows it, pin callouts on what matters, offer design moves.',
    'Physics to steer by: the regulator runs hottest; a fan or wider vents cool it; four copper layers spread heat. A press in the middle of the case bends the board most; a screw near the press or a thicker board stiffens it, but the antenna sits on the same board, so a thicker board pulls the antenna down out of the 2.4 GHz band and it then needs retuning.',
    'The person may load their own KiCad board or 3D solids; the device description that comes with each ask is the truth, so use its part ids. Write in US English, sentence case, no dashes as punctuation. Use the person\'s words for the title.',
  ].join(' '),
  examples: [
    'root = Bench("What runs hot", "heat", [c1, c2, r, n])\nc1 = Callout("reg", "Hottest part on the board", ["fan", "copper_pour"])\nc2 = Callout("inlet", "Air comes in here", ["wider_vents"])\nr = Readings()\nn = NextSteps(["Where does the air go?", "What if I press the case?"])',
  ],
};
