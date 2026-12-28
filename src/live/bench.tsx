/**
 * The device bench: the whole window is the device in 3D with its physics
 * running; the model's answer is laid over it (lens, pinned callouts, moves,
 * readings), composed with OpenUI from benchLibrary. Taps on next-step chips
 * come back through the Renderer's onAction as the next ask.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { Renderer } from '@openuidev/react-lang';
import { DeviceScene, enableTilt, tiltNeedsTap } from './device/scene3d';
import { benchLibrary, BENCH_PROMPT_OPTIONS, LENS_TITLE } from './device/library';
import { composeBenchOffline } from './device/offline';
import { deviceStore, useDevice, type Lens } from './device/state';
import { ViewTrustCard } from './device/view_trust_card';
import { askModel, byoKey, type Turn } from './model_client';
import { KeyPanel } from './keys';
import { ACCEPT, OPENS, openFiles, readSolidAgainIn, solidNoteOnBench, type Opened } from './device/open_file';
import type { PickableUnit } from './device/meshes';
import { solidNoteReplaces, SolidUnitPicks } from './device/solid_unit_picks';
import type { ImportReport } from './device/formats/board_design';
import { isPhone, SHEET_ID, useCoarsePointer, usePhone, usePhoneEitherWayUp, VIEW_CONTROLS_ID } from './device/phone';
import { dockScreenStarts, useDock } from './device/dock';
import { screenCards, useScreenHoldsHeadingPlace } from './device/screen_cards';
import { gestureAsk, gestures } from './device/gestures';
import { traceLengthMm, traceStrain } from './device/traces';
import { airInWords, antennaShownAsCopper } from './device/device';
import { hovered, offerMove } from './device/suggest';
import { pourPullMHz } from './device/pour';
import { Challenge, challenge, libraryBoard, useChallenge } from './device/challenge';
import { replay } from './replay';
import { benchPort } from './agent/port';
import { CaseButton, PartsButton, SaveButton } from './device/parts_panel';
import { PowerCheck } from './device/power_check';
import { CaseAirPicks } from './device/case_air';
import { TraceCheck, TraceSignalCheck } from './device/trace_check';
import { BoardCredit, DeviceIntro } from './device/device_intro';
import { BoardsButton, SinceCard, WelcomeBack } from './device/boards_panel';
import { dismissWelcome, sinceLine, startBoards, useBoards } from './device/board_session';
import helixMark from '../ui/assets/helix-mark.webp';

/** The looks: pop charge (default), studio (dark), blueprint, liquid glass, electric glass. */
/** The headings a view or a challenge opens with, at the top left, or a screen's headline in their place: the notes
 *  column starts below whichever shows. */
const INTRO_HEADS = '.device-intro-head, .challenge-head, .bench > .bench-title';
const THEMES = { studio: 'Studio', pop: 'Pop charge', blueprint: 'Blueprint', glass: 'Liquid glass', electric: 'Electric glass' } as const;
type Theme = keyof typeof THEMES;
const initialTheme = (() => { const t = new URLSearchParams(location.search).get('theme'); return t && t in THEMES ? (t as Theme) : 'pop'; })();
/** Each lens's signature color, which the interface picks up (rgb triplet for CSS). */
const LENS_RGB: Record<Lens, string> = { device: '120 140 190', all: '150 200 255', radio: '95 208 239', heat: '255 120 150', air: '122 214 234', flex: '180 110 230' };

const LENS_LABEL: Record<Lens, string> = { device: 'Device', all: 'All', radio: 'Radio', heat: 'Heat', air: 'Air', flex: 'Flex' };
/** What each view shows before any gesture, and the first thing to try in it (no model needed). */
const LENS_HINT: Record<Lens, string> = {
  device: '',
  all: 'Heat, signal, airflow and bending, layered. Click All again to pick which.',
  radio: 'Brighter copper carries more current. Tap a part to see if it disturbs the antenna.',
  heat: 'Brighter is hotter. Drag the hottest part somewhere else, or tap it to see why.',
  air: 'Streaks follow the air from vent to vent. Tap a part or a vent to see what reaches it.',
  flex: 'Hold anywhere on the board to press it with a thumb. The bend is drawn larger than life.',
};
/** The Radio view's line on a board shown with its own antenna's copper, true before and after its solve. */
const COPPER_ANTENNA_HINT = "The antenna, lit in the board's own copper. Once it is solved, brighter copper carries more current.";
const LENS_KEYS: Lens[] = ['all', 'radio', 'heat', 'air', 'flex'];
/** On a phone the lenses become a tab bar named for what you are looking for. */
const LENS_ASK: Record<Lens, string> = { device: 'What it is', all: 'Everything', radio: 'Signal', heat: 'Hot spots', air: 'Airflow', flex: 'Bending' };
function LensIcon({ lens }: { lens: Lens }) {
  const d = {
    device: 'M4 7.5h16v9H4zM7.5 10.5h3v3h-3zM14 11h3M14 13.5h2',
    all: 'M12 4 3 8.5l9 4.5 9-4.5L12 4Zm-9 8.5 9 4.5 9-4.5M3 16.5 12 21l9-4.5',
    radio: 'M12 13v8m-3.5-11.5a5 5 0 0 1 7 0M5.6 7a9 9 0 0 1 12.8 0M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
    heat: 'M12 3a2.5 2.5 0 0 0-2.5 2.5v8.3a4.5 4.5 0 1 0 5 0V5.5A2.5 2.5 0 0 0 12 3Zm0 8v6',
    air: 'M3 8h11a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7',
    flex: 'M3 9c5 0 5 6 9 6s4-6 9-6M3 9v2m18-2v2M12 4v4',
  }[lens];
  return <svg className="lens-icon" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

/** Small line icons for the hint strip: a grabbing hand, a pressing finger, a menu. */
function Glyph({ name }: { name: 'grab' | 'press' | 'menu' }) {
  const d = {
    grab: 'M7 11V6.5a1.5 1.5 0 0 1 3 0V10m0-4.5v-1a1.5 1.5 0 0 1 3 0V10m0-4a1.5 1.5 0 0 1 3 0v4.5m0-2a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-5-2.7L4.6 14a1.5 1.5 0 0 1 2.4-1.8L8 13.5',
    press: 'M12 3v9m0 0-3-3m3 3 3-3M5 17c2-1.6 4.3-2.4 7-2.4s5 .8 7 2.4M8 20h8',
    menu: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 0v3m0 10v3M4 12h3m10 0h3',
  }[name];
  return <svg className="glyph" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
/** Click the first fix on screen that is not made yet (the F key); the same button a hand would tap. */
function tapFirstFix(): boolean {
  const b = document.querySelector<HTMLButtonElement>('.callout .fix:not(:disabled)');
  b?.click();
  return !!b;
}

/** F with the pointer on something: make the move offered beside the pointer (the card's own button when a card offers it). */
function applyHovered(): string | null {
  const { card, suggestion } = hovered;
  if (card?.isConnected && !card.disabled) { const label = card.textContent ?? ''; card.click(); return label; }
  if (suggestion && 'move' in suggestion && deviceStore.apply(offerMove(suggestion), suggestion.label)) return suggestion.label;
  return null;
}

/** What the device looks like now, in words the model can act on. */
// Dev builds expose the store, so browser checks can read the physics.
if (import.meta.env.DEV) Object.assign(window, { deviceStore, __replay: replay, __libraryBoard: () => deviceStore.load(libraryBoard(), 'Library parts'), __challenge: challenge });

function deviceContext(): string {
  const { device: d, readings: r, antennaGHz, log } = deviceStore.get();
  const since = sinceLine();
  // Strain on every trace read once off the bend field now (not last frame's readings), only under a press.
  const strain = d.press ? (() => { const b = deviceStore.sim.fields().board; return traceStrain(d, b.strainMicro, b.nx, b.ny, b.dMm); })() : null;
  const parts = d.parts.map((p) => `${p.id} at (${p.xMm.toFixed(0)}, ${p.yMm.toFixed(0)}) mm${r ? ` ${r.partTempC[p.id].toFixed(1)} °C` : ''}`).join('; ');
  return `(Device now: board ${d.board.thicknessMm} mm, ${d.board.copperLayers} copper layers; ${parts}; ${airInWords(d, r)}; ${antennaShownAsCopper(d) ? `antenna ${d.ownAntenna!.ref} is the board's own copper, drawn as it is with no patch in its place; the FullSolve panel solves it` : d.hasAntenna === false ? 'no antenna found on this board' : d.ownAntenna ? `antenna ${d.ownAntenna.ref} is the board's own copper, which the FullSolve panel solves; the patch drawn there is a stand-in at ${antennaGHz.toFixed(3)} GHz` : `antenna best match ${antennaGHz.toFixed(3)} GHz${d.antennaPour ? `, copper pour ${d.antennaPour.gapMm.toFixed(1)} mm from the patch pulling it down ${Math.round(pourPullMHz(d))} MHz` : ''}`}; ${d.press ? `press ${d.press.newtons} N at (${d.press.xMm.toFixed(0)}, ${d.press.yMm.toFixed(0)})` : 'no press'}; traces: ${d.traces?.length ? d.traces.map((t) => `${t.id} (${t.label}, ${t.wMm} mm wide, ${traceLengthMm(d, t).toFixed(0)} mm long${strain ? `, ${Math.round(strain[t.id] ?? 0)} µε peak strain` : ''})`).join('; ') : 'none named'}; moves so far: ${log.map((e) => e.label).join(', ') || 'none'})${since ? `\n${since}` : ''}${isPhone() ? '\n(Screen: a phone in portrait. Pin one or two callouts at most, keep each text to six words, and give at most three NextSteps.)' : ''}`;
}

/** The device's parts, hottest first, for the keyword screens. */
function hottestParts() {
  const { device, shownReadings } = deviceStore.get();
  return [...device.parts].sort((a, b) => (shownReadings?.partTempC[b.id] ?? b.watts) - (shownReadings?.partTempC[a.id] ?? a.watts));
}

async function trickle(text: string, onText: (t: string) => void): Promise<void> {
  for (let i = 18; i < text.length + 18; i += 18) {
    onText(text.slice(0, i));
    await new Promise((r) => setTimeout(r, 14));
  }
}

/** The fix-it challenge (74 °C, cool it below 40) is opt-in with ?challenge; a visit opens on the free bench. */
const challengeMode = () => new URLSearchParams(location.search).has('challenge');
/** A returning visit reopens the board you had last, unless the challenge or ?fresh (a clean bench, e.g. for a recording) asks otherwise. */
const resumeOnOpen = () => !challengeMode() && !new URLSearchParams(location.search).has('fresh');

/** What a file import read, guessed and left out, a group each (a problem's notes show without headings). */
function ImportGroups({ report, bad = false }: { report: ImportReport; bad?: boolean }) {
  return (
    <>
      {([['read', 'Read from the file'], ['guessed', 'Guessed'], ['skipped', 'Left out']] as const).map(([k, head]) => report[k].length > 0 && (
        <section key={k} className={`import-group ${k}`}>
          {!bad && <h3>{head}</h3>}
          {report[k].map((n) => <p key={n}>{n}</p>)}
        </section>
      ))}
    </>
  );
}

/** The note on a file opened, or on one that could not be opened (bad). */
interface FileNote { id: number; title: string; report: ImportReport; bad?: boolean; solidUnit?: Opened['solidUnit'] }

export function BenchApp() {
  const prompt = useMemo(() => benchLibrary.prompt(BENCH_PROMPT_OPTIONS), []);
  // The conversation lives in a ref, so a queued gesture ask sees the turn that just finished.
  const turnsRef = useRef<Turn[]>([]);
  const setTurns = (t: Turn[]) => { turnsRef.current = t; };
  const [response, setResponse] = useState<string | null>(null);
  // A screen takes the view's heading's place (its headline, the Case bar, the trace check) while it comes in and while
  // its lead cards are up (screen_cards.ts): with them put away, or stepped back for another view, the heading comes back.
  const screenHoldsHeadingPlace = useScreenHoldsHeadingPlace();
  /** An ask is out: the Ask button reads Composing and the caption shows its dots, from the ask to the answer's end. */
  const [streaming, setStreaming] = useState(false);
  /** The new screen is coming in: from its first frame to the answer's end. Until that frame the last screen stays on
   *  show as it was left (its cards put away stay away, and it is not taken for a screen coming in). */
  const [screenComingIn, setScreenComingIn] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState('');
  /** The typing bar stays out of the way until / (or the Type button) asks for it. */
  const [typing, setTyping] = useState(false);
  const askInput = useRef<HTMLInputElement>(null);
  /** What the last gesture asked, in a few words, shown while the screen composes and after. */
  const [caption, setCaption] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyed, setKeyed] = useState(byoKey.has());
  const lens = useDevice((s) => s.lens);
  const copperAntenna = useDevice((s) => antennaShownAsCopper(s.device) !== null);
  const allShows = useDevice((s) => s.allShows);
  const [allOpen, setAllOpen] = useState(false);
  const allFilter = useRef<HTMLDivElement>(null);
  // The All filter closes on a click outside it, on Escape, and when another lens is picked.
  useEffect(() => { if (lens !== 'all') setAllOpen(false); }, [lens]);
  useEffect(() => {
    if (!allOpen) return;
    const away = (e: PointerEvent) => { const t = e.target as Element | null; if (!allFilter.current?.contains(t) && !t?.closest?.('.lens-all')) setAllOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAllOpen(false); document.querySelector<HTMLElement>('.lens-switch .lens-all')?.focus(); } };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc); };
  }, [allOpen]);
  const phone = usePhone();
  const phoneEitherWayUp = usePhoneEitherWayUp();
  const touch = useCoarsePointer();
  // On a phone one panel shows at a time (in the dock upright, in the notes column sideways); the rest fold into chips.
  // The layer holds the view's heading, whose open sections the dock makes room for.
  const panelHost = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const dock = useDock(panelHost, layer, phoneEitherWayUp ? (phone ? 'upright' : 'sideways') : null);
  // On an upright phone the dock's top is kept in --dock-top on the bench, so the heading's open sections stop short of
  // it and leave the board its room (live.css).
  useEffect(() => {
    if (!phone) return;
    const dockBox = panelHost.current!, bench = dockBox.parentElement!;
    const place = () => bench.style.setProperty('--dock-top', `${Math.round(dockBox.getBoundingClientRect().top - bench.getBoundingClientRect().top)}px`);
    const sizes = new ResizeObserver(place);
    sizes.observe(dockBox);
    sizes.observe(bench);
    place();
    return () => { sizes.disconnect(); bench.style.removeProperty('--dock-top'); };
  }, [phone]);
  // Turned sideways, the heading's column stops above the Drag / Hold bar's footer with the view's own controls under
  // it: the footer's top is kept in --ask-top on the bench and the controls' height in --view-controls-height (live.css).
  const askFooterBox = useRef<HTMLElement>(null);
  const viewControlsSlot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phone || !phoneEitherWayUp) return;
    const footer = askFooterBox.current!, controls = viewControlsSlot.current!, bench = footer.parentElement!;
    const place = () => {
      bench.style.setProperty('--ask-top', `${Math.round(footer.getBoundingClientRect().top - bench.getBoundingClientRect().top)}px`);
      bench.style.setProperty('--view-controls-height', `${controls.offsetHeight}px`);
    };
    const sizes = new ResizeObserver(place);
    for (const box of [bench, footer, controls]) sizes.observe(box);
    place();
    return () => { sizes.disconnect(); bench.style.removeProperty('--ask-top'); bench.style.removeProperty('--view-controls-height'); };
  }, [phone, phoneEitherWayUp]);
  const [menuOpen, setMenuOpen] = useState(false);
  const chall = useChallenge();
  // A visit opens on the free bench (every view, the gestures, the AI); ?challenge starts the fix-it challenge.
  useEffect(() => { if (challengeMode()) challenge.start(); }, []);
  // Your boards: kept in this browser as you work; a returning visit picks up where it left off. The challenge's
  // board is not yours, so nothing is saved while it runs.
  useEffect(() => { void startBoards({ resume: resumeOnOpen(), paused: () => challenge.active() }); }, []);
  const welcome = useBoards((s) => s.welcome);
  // The welcome card stands in for the Device view's heading until the first screen; with a screen's cards put away,
  // the view's own heading comes back in its place.
  const welcomeShown = welcome && response === null;
  useEffect(() => { if (lens !== 'device') dismissWelcome(); }, [lens]);
  // A different board on the bench (a file, a saved board, Start over): the last screen and talk were about the old one.
  const generation = useDevice((s) => s.generation);
  const lastGeneration = useRef(generation);
  useEffect(() => { if (generation !== lastGeneration.current) { lastGeneration.current = generation; setResponse(null); setTurns([]); setCaption(null); pending.current = null; } }, [generation]);
  const [tilting, setTilting] = useState(false);
  // On a phone, tilting it turns the view a little (Android straight away; iOS asks after a tap in the menu).
  useEffect(() => { if (phone && !tiltNeedsTap) void enableTilt().then(setTilting); }, [phone]);
  const theme = initialTheme;
  useEffect(() => {
    for (const t of Object.keys(THEMES)) document.body.classList.toggle(`theme-${t}`, t === theme);
  }, [theme]);
  const busy = useRef(false);
  // A new view starts without the last chapter's "Picked the regulator": a switch made while nothing is being
  // answered clears the gesture line (an answer that changes the view keeps its own).
  const lastLens = useRef(lens);
  const showing = useRef(false);
  useEffect(() => { if (lens !== lastLens.current && !busy.current && !showing.current) setCaption(null); lastLens.current = lens; }, [lens]);
  const picker = useRef<HTMLInputElement>(null);
  // The notes column starts below whichever intro (or challenge heading) is showing, however tall its picks make it
  // (below the top bar when none is): that bottom is kept in --intro-bottom on the bench. On a wider screen the Your
  // antenna panel stops below the readings card in the right rail while it shows: its bottom is kept in
  // --readings-bottom. Both are measured again whenever the intro or the card changes size or is swapped for another,
  // and the card when it is dragged.
  useEffect(() => {
    const host = layer.current!, bench = host.parentElement!;
    let head: Element | null = null, readings: HTMLElement | null = null;
    const place = () => {
      // A headline the screen's size hides (a phone's) takes no room: the column starts below the top bar.
      const above = head?.getClientRects().length ? head : bench.querySelector('.bench-bar')!;
      bench.style.setProperty('--intro-bottom', `${Math.round(above.getBoundingClientRect().bottom - bench.getBoundingClientRect().top)}px`);
      // From the screen's top, as the panel's own top is: its offset parent is the screen (.bench), and the card's
      // turn toward the camera (a transform) moves nothing.
      if (readings) bench.style.setProperty('--readings-bottom', `${readings.offsetTop + readings.offsetHeight}px`);
      else bench.style.removeProperty('--readings-bottom');
    };
    const sizes = new ResizeObserver(place);
    const drags = new MutationObserver(place);
    sizes.observe(host);
    const watch = () => {
      const headNow = host.querySelector(INTRO_HEADS), readingsNow = host.querySelector<HTMLElement>('.rail-panel.readings');
      if (headNow === head && readingsNow === readings) return;
      if (headNow !== head) { if (head) sizes.unobserve(head); head = headNow; if (head) sizes.observe(head); }
      if (readingsNow !== readings) {
        if (readings) sizes.unobserve(readings);
        drags.disconnect();
        readings = readingsNow;
        if (readings) { sizes.observe(readings); drags.observe(readings, { attributes: true, attributeFilter: ['style'] }); }
      }
      place();
    };
    const swaps = new MutationObserver(watch);
    swaps.observe(host, { childList: true, subtree: true });
    watch();
    place();
    return () => { sizes.disconnect(); drags.disconnect(); swaps.disconnect(); };
  }, []);
  const [dragging, setDragging] = useState(false);
  /** The note on the last file opened; each opening gets its own id, so its fold starts fresh. */
  const [toast, setToast] = useState<FileNote | null>(null);
  const toastsShown = useRef(0);
  /** The board (by generation) whose power check is open: it opens after a board import and goes with that board. */
  const [powerCheckFor, setPowerCheckFor] = useState<number | null>(null);

  async function take(files: FileList | null) {
    for (const r of await openFiles(Array.from(files ?? []))) {
      if (r.error) { setToast({ id: ++toastsShown.current, title: r.title, report: { read: [], guessed: [], skipped: [r.error] }, bad: true }); continue; }
      // A new board makes the old screen and conversation about a device that is gone: start the talk afresh.
      if (r.opened!.replacesBoard) { setResponse(null); setTurns([]); setCaption(null); pending.current = null; if (r.opened!.fromBoardFile) setPowerCheckFor(deviceStore.get().generation); }
      showFileNote(r.opened!);
    }
  }
  function showFileNote(opened: Opened) {
    setToast({ id: ++toastsShown.current, title: opened.title, report: opened.report, solidUnit: opened.solidUnit });
  }
  // After a unit picked and then Z (by key, by the AI or in the scene), the note shows the reading back on the bench
  // again, with its buttons. Watched on the store, so the bench doesn't draw again on every change to the device.
  useEffect(() => {
    let seen = deviceStore.get().device;
    const stopWatching = deviceStore.subscribe(() => {
      const now = deviceStore.get().device;
      if (now === seen) return;
      seen = now;
      const onBench = solidNoteOnBench();
      if (onBench) setToast((shown) => solidNoteReplaces(shown, onBench) ? { id: ++toastsShown.current, title: onBench.title, report: onBench.report, solidUnit: onBench.solidUnit } : shown);
    });
    return () => { stopWatching(); };
  }, []);
  async function readSolidIn(unit: PickableUnit) {
    try { showFileNote(await readSolidAgainIn(unit)); }
    catch (e) { setToast({ id: ++toastsShown.current, title: 'Read again', report: { read: [], guessed: [], skipped: [(e as Error).message] }, bad: true }); }
  }
  useEffect(() => {
    let depth = 0;
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const enter = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { depth++; setDragging(true); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const drop = (e: DragEvent) => { e.preventDefault(); depth = 0; setDragging(false); void take(e.dataTransfer?.files ?? null); };
    window.addEventListener('dragover', over); window.addEventListener('dragenter', enter); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragenter', enter); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(text: string, byHand = false) {
    const words = text.trim();
    if (!words || busy.current) return;
    busy.current = true;
    // A screen answering a hand gesture keeps the lens it was made in; a typed ask lets the screen pick.
    deviceStore.answering(byHand);
    // On a phone the new screen's lead card takes the dock's front, however its parts stream in.
    dockScreenStarts();
    setError(null);
    setStreaming(true);
    setAsk('');
    const turns = turnsRef.current;
    let history: Turn[] = turns;
    let answer = '';
    // The new screen's first frame starts its cards afresh (none of the last screen's put away, screen_cards.ts) and
    // marks it coming in, in the same commit as the frame, so the last screen's put-away cards never flash back.
    let drawn = false;
    const draw = (program: string) => {
      if (drawn) { setResponse(program); return; }
      drawn = true;
      flushSync(() => { screenCards.start(); setScreenComingIn(true); setResponse(program); });
    };
    try {
      history = [...turns, { role: 'user' as const, content: `${words}\n\n${deviceContext()}` }];
      // Dev only: a video take can play back the screens the model composed in an earlier run.
      const canned = import.meta.env.DEV ? replay.next(words) : null;
      const reply = canned ? null : await askModel(history, prompt);
      if (canned) {
        setOffline(false);
        answer = canned.answer;
        await new Promise((r) => setTimeout(r, 900));
        await trickle(answer, draw);
      } else if (!reply) {
        setOffline(true);
        answer = composeBenchOffline(words, hottestParts(), deviceStore.get().device);
        await trickle(answer, draw);
      } else {
        setOffline(false);
        for await (const piece of reply.text) { answer += piece; draw(answer); }
        if (import.meta.env.DEV) replay.record(words, answer);
      }
    } catch (e) {
      setError(`The model did not answer (${(e as Error).message}), so this screen was picked from keywords instead.`);
      setOffline(true);
      answer = composeBenchOffline(words, hottestParts(), deviceStore.get().device);
      draw(answer);
    } finally {
      // Keep turns paired: if the ask never made it into the history, its answer stays out too.
      if (history !== turns) setTurns([...history, { role: 'assistant' as const, content: answer }].slice(-8));
      setStreaming(false);
      setScreenComingIn(false);
      busy.current = false;
      // A gesture made while the last screen was composing is asked now (only the latest one).
      const next = pending.current;
      pending.current = null;
      if (next) void submit(next, true);
    }
  }

  // Gestures are the questions: a press, a part dropped somewhere new, a tap on a part.
  useEffect(() => gestures.onSay((text) => setCaption(text)), []);
  useEffect(() => gestures.on((g) => {
    // The challenge answers on its own card; the AI's screens come back once it's done or skipped.
    if (challenge.active()) return;
    const { caption: c, ask: a } = gestureAsk(g, deviceStore.get().device, deviceStore.get().lens);
    setCaption(c);
    if (busy.current) pending.current = a; else void submit(a, true);
  }));

  // A driver that is not a hand (your own AI, through src/live/agent): asks like a gesture, or shows a screen it composed.
  useEffect(() => benchPort.register({
    ask: async (text, c) => { setCaption(c ?? text); while (busy.current) await new Promise((r) => setTimeout(r, 100)); await submit(text); },
    show: (program, c) => { dockScreenStarts(); showing.current = true; setTimeout(() => { showing.current = false; }, 1000); deviceStore.answering(false); setCaption(c ?? null); setError(null); setOffline(false); flushSync(() => { screenCards.start(); setResponse(program); }); setTurns([...turnsRef.current, { role: 'user' as const, content: `(Your AI composed this screen.)\n\n${deviceContext()}` }, { role: 'assistant' as const, content: program }].slice(-8)); },
    clear: () => { setResponse(null); setTurns([]); setCaption(null); pending.current = null; },
    screen: () => response,
    busy: () => busy.current,
    showFileNote,
  }));

  // Keys: 1-5 lenses, F the first fix on screen, Z undo, / type, Esc put the typing away.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t && (t.closest('input, textarea, select, [contenteditable]'))) {
        if (e.key === 'Escape' && t === askInput.current) { setTyping(false); askInput.current?.blur(); }
        return;
      }
      const k = e.key.toLowerCase();
      if (k >= '1' && k <= '5') deviceStore.setLens(LENS_KEYS[Number(k) - 1]);
      else if (k === '0') deviceStore.setLens('device');
      else if (k === 'f') { const done = applyHovered() ?? (tapFirstFix() ? 'the suggested fix' : null); if (done) setCaption(`Applied: ${done}`); }
      else if (k === 'z') { if (deviceStore.undo()) setCaption('Took back the last change'); }
      else if (k === '/') { setTyping(true); requestAnimationFrame(() => askInput.current?.focus()); }
      else if (k === 'escape') setTyping(false);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function startOver() { deviceStore.reset(); if (challengeMode()) challenge.start(); setResponse(null); setTurns([]); setCaption(null); pending.current = null; }

  const onSubmit = (e: FormEvent) => { e.preventDefault(); setCaption(ask.trim() || null); setTyping(false); void submit(ask); };

  /* Notes that come and go: what an import read (first, so its buttons are the first thing in view), the power check,
     and what changed since the board was opened. On a wide screen they stack in a column at the left between the intro
     and the view's legend, scrolling in their own box above the card on how far to trust the view; on a phone one shows
     at a time (in the dock upright, in the column sideways) and the trust line is a badge. */
  const notes = (
    <div className="import-notes">
      {toast && (
        <aside key={toast.id} className={`import-toast${toast.bad ? ' bad' : ''}`} role="status">
          <strong>{toast.title}</strong>
          {toast.solidUnit && <SolidUnitPicks solidUnit={toast.solidUnit} onRead={readSolidIn} />}
          {/* On a phone what was read folds to one line, so the note stays short; a problem shows whole. */}
          {toast.bad ? <ImportGroups report={toast.report} bad /> : (
            <details className="import-groups" open={!phone}>
              <summary>What it read</summary>
              <ImportGroups report={toast.report} />
            </details>
          )}
          <button type="button" className="link" onClick={() => setToast(null)}>Dismiss</button>
        </aside>
      )}
      {powerCheckFor === generation && <PowerCheck onClose={() => setPowerCheckFor(null)} />}
      {chall === 'off' && <SinceCard />}
    </div>
  );
  // The folded panels' chips sit in one row that scrolls sideways when they outrun it (upright, after the badge); a
  // chip's panel is announced as it comes up.
  const panelChips = phoneEitherWayUp && (
    <>
      <div className="dock-chips">
        {phone && <ViewTrustCard badge />}
        {dock.chips.length > 0 && (
          <div className="dock-chip-row">
            {dock.chips.map((chip) => <button key={chip.key} type="button" className="dock-chip" data-chip-key={chip.key} title={chip.label} onClick={chip.show}>{chip.label}</button>)}
          </div>
        )}
      </div>
      <p className="visually-hidden" aria-live="polite">{dock.announcement}</p>
    </>
  );
  const askFooter = (
    <footer ref={askFooterBox} className="bench-ask">
      {caption && !typing && <p className={`gesture-caption${streaming ? ' composing' : ''}`} role="status">{caption}{streaming && <span className="dots" aria-label="composing" />}</p>}
      {!typing && (
        <div className="gesture-hints" aria-label="How to ask">
          <span title="Drag a part or a trace"><Glyph name="grab" /><b>Drag</b></span>
          <span title="Hold the board to press it"><Glyph name="press" /><b>Hold</b></span>
          {/* A touch screen has no right-click or keys to show; a short desktop window keeps them. */}
          {!touch && <span title="Right-click for actions"><Glyph name="menu" /><b>Right-click</b></span>}
          {!touch && <span className="keys" title="Lenses, apply the suggested fix, undo"><kbd>1</kbd>–<kbd>5</kbd> <kbd>F</kbd> <kbd>Z</kbd></span>}
          <button type="button" className="type-open" onClick={() => { setTyping(true); requestAnimationFrame(() => askInput.current?.focus()); }}>{touch ? 'Type' : <kbd>/</kbd>}</button>
          <button type="button" className={`key-toggle${keyed ? ' on' : ''}`} onClick={() => setKeyOpen((o) => !o)} aria-expanded={keyOpen} title={keyed ? undefined : 'Screens come from built-in rules now. Add your own AI model key to have the AI compose each screen.'}>{keyed ? byoKey.model() : 'Let an AI compose'}</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {typing && <form className="ask-bar" onSubmit={onSubmit}>
        <label htmlFor="ask" className="visually-hidden">Ask about the device</label>
        <input id="ask" ref={askInput} value={ask} autoComplete="off" placeholder="Ask about the device, or tell it what to change" onChange={(e) => setAsk(e.target.value)} />
        <button type="submit" className="primary" disabled={streaming || !ask.trim()}>{streaming ? 'Composing' : 'Ask'}</button>
        <button type="button" className={`key-toggle${keyed ? ' on' : ''}`} onClick={() => setKeyOpen((o) => !o)} aria-expanded={keyOpen}>
          {keyed ? byoKey.model() : 'Model'}
        </button>
      </form>}
      {typing && offline && !keyed && response !== null && <p className="mode-note">Picked from keywords in your ask. Add a model key to have a model compose the screen.</p>}
      {keyOpen && <div className="key-pop"><KeyPanel keyed={keyed} onChange={(k) => { setKeyed(k); if (k) setKeyOpen(false); }} /></div>}
    </footer>
  );

  // The view tabs: in the top bar on a wider screen, at the foot of an upright phone. There they come last in the
  // markup too, so Tab takes the page in the order it reads: the top bar, the heading, the board, the dock, the tabs.
  const viewTabs = (
    <nav className="lens-switch" aria-label="Lens">
      {(Object.keys(LENS_LABEL) as Lens[]).map((l) => (
        <button key={l} type="button" className={`lens-${l}${lens === l ? ' on' : ''}`} aria-pressed={lens === l}
          {...(l === 'all' ? { 'aria-expanded': allOpen && lens === 'all', 'aria-controls': 'all-filter' } : {})}
          onClick={() => { if (l === 'all' && lens === 'all') setAllOpen((o) => !o); else { setAllOpen(false); deviceStore.setLens(l); } }}>
          <span className="lens-dot" aria-hidden="true" /><LensIcon lens={l} /><span className="lens-name">{LENS_LABEL[l]}</span><span className="lens-ask">{LENS_ASK[l]}</span>
        </button>
      ))}
      {allOpen && lens === 'all' && (
        <div id="all-filter" ref={allFilter} className="all-filter" role="group" aria-label="What All shows">
          {(['heat', 'radio', 'air', 'flex'] as const).map((v) => (
            <label key={v} className={`lens-${v}`}>
              <input type="checkbox" checked={allShows[v]} disabled={allShows[v] && Object.values(allShows).filter(Boolean).length === 1} onChange={(e) => deviceStore.setAllShows(v, e.target.checked)} />
              <span className="lens-dot" aria-hidden="true" />{LENS_LABEL[v]}
            </label>
          ))}
        </div>
      )}
    </nav>
  );

  return (
    <div className={`bench-app${chall !== 'off' ? ` challenge-on challenge-${chall}` : ''}${dock.hasPanel ? ' panel-open' : ''}${dock.headingOpen ? ' heading-open' : ''}`} style={{ ['--lens-rgb' as string]: LENS_RGB[lens] }} data-lens={lens}>
      <DeviceScene />
      <div className="bench-vignette" aria-hidden="true" />
      <header className="bench-bar">
        <h1 className="wordmark"><img src={helixMark} width="13" height="19" alt="" /><span className="wordmark-name">Nobu<b className="wordmark-rf">RF</b></span> <span>Live</span><small className="prealpha" title="Early preview: rough estimates, changing fast">Pre-alpha</small></h1>
        {!phone && viewTabs}
        <BoardsButton onBring={() => picker.current?.click()} onDemo={startOver} />
        <PartsButton />
        <CaseButton />
        <SaveButton />
        <button type="button" className="menu-toggle" aria-expanded={menuOpen} aria-controls="bench-menu" onClick={() => setMenuOpen((o) => !o)}><span className="visually-hidden">Menu</span><span aria-hidden="true">⋯</span></button>
        <div id="bench-menu" className={`bench-menu${menuOpen ? ' open' : ''}`} onClick={(e) => { if ((e.target as HTMLElement).closest('button')) setMenuOpen(false); }}>
        <label className="theme-pick"><span className="visually-hidden">Look</span>
          <select value={theme} onChange={(e) => { const url = new URL(location.href); url.searchParams.set('theme', e.target.value); location.href = url.toString(); }}>
            {(Object.keys(THEMES) as Theme[]).map((t) => <option key={t} value={t}>{THEMES[t]}</option>)}
          </select>
        </label>
        <button type="button" className="bring" onClick={() => picker.current?.click()}>Bring your own board or solid</button>
        <input ref={picker} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { void take(e.target.files); e.target.value = ''; }} />
        {phone && tiltNeedsTap && !tilting && <button type="button" className="menu-key" onClick={() => void enableTilt().then(setTilting)}>Tilt the phone to look around</button>}
        {phone && <button type="button" className="menu-key" onClick={() => setKeyOpen(true)}>{keyed ? `Model: ${byoKey.model()}` : 'Screens come from keywords. Add a model key'}</button>}
        <button type="button" className="link reset" onClick={startOver}>Start over</button>
        {/* Short phones hide the opening's credit line, so the menu keeps it within reach on every screen. */}
        <BoardCredit className="bench-menu-credit" />
        </div>
      </header>
      <div className="bench-layer" ref={layer}>
        {chall !== 'off' && <Challenge />}
        {chall === 'off' && lens === 'device' && welcomeShown && <WelcomeBack onDemo={startOver} />}
        {chall === 'off' && lens === 'device' && <DeviceIntro withTitle={!screenHoldsHeadingPlace && !welcomeShown} onBring={() => picker.current?.click()} />}
        {chall === 'off' && lens !== 'device' && !screenHoldsHeadingPlace && (
          <div className="device-intro-head lens-intro" key={`${lens}-${generation}`}>
            <h1 className="bench-title device-intro-title">{LENS_TITLE[lens]}</h1>
            <p className="device-intro-line">{lens === 'radio' && copperAntenna ? COPPER_ANTENNA_HINT : LENS_HINT[lens]}</p>
            {(lens === 'heat' || lens === 'air') && <CaseAirPicks />}
            {lens === 'heat' && <TraceCheck />}
            {lens === 'radio' && <TraceSignalCheck />}
          </div>
        )}
        {response !== null && (
          <Renderer
            response={response} library={benchLibrary} isStreaming={screenComingIn}
            onAction={(e) => { if (e.humanFriendlyMessage) void submit(e.humanFriendlyMessage); }}
          />
        )}
      </div>
      {dragging && <div className="drop-veil"><p>Drop {OPENS}</p></div>}
      {phone ? (
        <div ref={panelHost} className={`phone-dock${dock.hasPanel ? ' has-panel' : ''}`}>
          {panelChips}
          {notes}
          <div id={SHEET_ID} className="bench-sheet" />
          {askFooter}
          <div id={VIEW_CONTROLS_ID} className="view-controls" />
        </div>
      ) : (
        <>
          {/* Sideways the view's own controls sit under the heading, so they come next in the markup too. */}
          {phoneEitherWayUp && <div ref={viewControlsSlot} id={VIEW_CONTROLS_ID} className="view-controls" />}
          <div ref={panelHost} className="import-stack">
            {panelChips}
            {notes}
            {phoneEitherWayUp && <div id={SHEET_ID} className="bench-sheet" />}
            <ViewTrustCard badge={phoneEitherWayUp} />
          </div>
          {askFooter}
        </>
      )}
      {phone && viewTabs}
    </div>
  );
}
