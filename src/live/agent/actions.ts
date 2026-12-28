/**
 * What each tool does on the page. Every tool goes through the same doors a
 * hand does: the device store (checkpoint, update, apply, lens, undo), the
 * bench's moves, and gestures (press, drag, tap, reroute), so the screen
 * answers your AI exactly as it answers a person. The cursor and the clock
 * come in through AgentEnv, so these run in tests without a page.
 */
import { deviceStore, strainOn, type Lens } from '../device/state';
import { MOVE_LABEL, moveBlocked, moveIsMade, placePart, RADIO_BAND, type MoveKind } from '../device/moves';
import { gestures, lowerFirst } from '../device/gestures';
import { traceLengthMm, type Trace } from '../device/traces';
import { groundGapMm, traceSignal } from '../device/trace_signal';
import { traceCapacityA, traceCurrent, traceRiseC, traceWidthNeededMm } from '../device/trace_current';
import { airSpeedInMps, antennaBoxMm, caseOpenings, FAN_SIZES_MM, fanFreeAirCfm, fanGrilleNote, fanInCaseCfm, fanOpeningNote, fanShareOf, groundGapAssumed, NEW_FAN, OPEN_AIR_SUN_ABSORBED, openAirBreezeCfm, openAirSunW, openingWords, ownCaseRefusal, sealedReadingNote, SETTING_LABEL, settingOf, SIDE_WORD, SURROUNDINGS_LABEL, surroundingsChange, surroundingsLabels, surroundingsOf, VENTING_LABEL, ventingNotes, ventingOf, type Device, type DeviceReadings, type Fan, type Setting, type Surroundings, type Venting } from '../device/device';
import type { Cite } from '../device/catalog';
import { powerOrigin, readPowerSource } from '../device/power_from';
import { readSolidAgainIn, solidUnitOnBench } from '../device/open_file';
import { PICKABLE_UNITS, unitWords, type PickableUnit } from '../device/meshes';
import { ownAntennaSolvedFor } from '../own_antenna_check';
import { benchPort } from './port';
import { LENS_NAMES, MOVE_NAMES, type ToolName } from './protocol';

export interface AgentEnv {
  /** Glide the drawn cursor to a target on the device (a part or trace id, antenna, press, inlet, board, at:x,y) and wait until it is there. */
  point(target: string): Promise<void>;
  /** Glide the cursor to an element of the interface; false when there is none on screen. */
  pointEl(el: Element | null): Promise<boolean>;
  /** The cursor clicks (a ring where it lands). */
  click(): void;
  /** The cursor rides along with what it holds (a part being dragged) instead of gliding behind it. */
  hold(on: boolean): void;
  /** Wait for the next frame (or a short tick when the tab is hidden). */
  frame(): Promise<void>;
  /** Wait for the live solves to settle after a change; false when they had not settled by the deadline. */
  settle(): Promise<boolean>;
  /** True once the person pressed Stop (or the link dropped) during this call: whatever is moving stops. */
  aborted(): boolean;
  /** OpenUI Lang reference for the bench cards. */
  cardLanguage(): string;
  /** Parser errors for a program, empty when it is a valid bench screen. */
  checkScreen(program: string): string[];
  /** A fix button on a card on screen that makes this move, if any. */
  fixButton(move: MoveKind): HTMLButtonElement | null;
  /** The lens button in the top bar. */
  lensButton(lens: Lens): Element | null;
  /** The screen's title, once a screen is up. */
  screenTitle(): Element | null;
}

export class ToolError extends Error {}
const fail = (msg: string): never => { throw new ToolError(msg); };

const r1 = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const inBand = (ghz: number) => ghz >= RADIO_BAND[0] && ghz <= RADIO_BAND[1];

/** The numbers a change moves, for before and after. */
export interface Vitals { partsC: Record<string, number | null>; hottestC: number | null; peakStrainMicro: number | null; airPeakMps: number | null; antennaGHz: number | null }

export function vitals(): Vitals {
  const { device: d, readings: r, antennaGHz } = deviceStore.get();
  const partsC: Record<string, number | null> = {};
  for (const p of d.parts) if (p.watts > 0) partsC[p.id] = r1(r?.partTempC[p.id]);
  return {
    partsC,
    hottestC: r1(r?.hottest.c),
    peakStrainMicro: r ? Math.round(r.maxStrainMicro) : null,
    airPeakMps: r ? Math.round(r.airPeakMps * 100) / 100 : null,
    // The stand-in patch on a board with its own antenna is no reading of that antenna, so no change to it is reported.
    antennaGHz: d.hasAntenna === false || d.ownAntenna ? null : Math.round(antennaGHz * 1000) / 1000,
  };
}

/** What moved between two readings, in lines a person (or a model) can read. */
export function changes(a: Vitals, b: Vitals, d: Device): string[] {
  const out: string[] = [];
  const label = (id: string) => d.parts.find((p) => p.id === id)?.label ?? id;
  for (const id of Object.keys(b.partsC)) {
    const x = a.partsC[id], y = b.partsC[id];
    if (x != null && y != null && Math.abs(y - x) >= 0.3) out.push(`${label(id)} ${x} → ${y} °C`);
  }
  if (a.peakStrainMicro != null && b.peakStrainMicro != null && Math.abs(b.peakStrainMicro - a.peakStrainMicro) >= Math.max(20, a.peakStrainMicro * 0.03)) out.push(`Peak strain ${a.peakStrainMicro} → ${b.peakStrainMicro} µε`);
  if (a.airPeakMps != null && b.airPeakMps != null && Math.abs(b.airPeakMps - a.airPeakMps) >= 0.05) out.push(`Air through the case ${a.airPeakMps} → ${b.airPeakMps} m/s`);
  if (a.antennaGHz != null && b.antennaGHz != null && Math.abs(b.antennaGHz - a.antennaGHz) >= 0.002) out.push(`Antenna ${a.antennaGHz} → ${b.antennaGHz} GHz (${inBand(b.antennaGHz) ? 'in band' : 'out of band'})`);
  return out;
}

/**
 * The case as data, saying what the surroundings really do: the starter box's vents and venting pick; your case's
 * openings (found from its shape) and the fan on one; open air's fan blowing across. airInMps is the speed the air
 * solve takes in now. venting is the starter box's pick, so it is null elsewhere.
 */
function caseLook(d: Device, shown: boolean, r: DeviceReadings | null) {
  const surroundings = surroundingsOf(d);
  // In open air no case holds the fan back, so the air it moves is its breeze across the board, not an in-case flow.
  const fan = d.fan ? {
    ...d.fan,
    freeAirCfm: Math.round(fanFreeAirCfm(d.fan.sizeMm)),
    ...(surroundings === 'open_air'
      ? { breezeCfm: r1(openAirBreezeCfm(d)) }
      : { inCaseCfm: Math.round(fanInCaseCfm(d.fan.sizeMm)), thisCaseCfm: r1(fanInCaseCfm(d.fan.sizeMm) * fanShareOf(d)) }),
    ...(fanGrilleNote(d) ? { blowsThrough: fanGrilleNote(d) } : {}),
    ...(fanOpeningNote(d) ? { heldBackBy: fanOpeningNote(d) } : {}),
  } : null;
  const insideAirC = r?.caseAirC;
  // In open air the sun falls on the board itself; in a case it falls on the lid and warms the air inside.
  const sun = surroundings === 'open_air'
    ? { sunOnBoardWm2: d.sunWm2 ?? 0, sunTakenInByBoardW: Math.round(openAirSunW(d) * 100) / 100, sunAbsorbedShare: OPEN_AIR_SUN_ABSORBED }
    : { sunOnLidWm2: d.sunWm2 ?? 0 };
  return {
    surroundings,
    surroundingsLabel: surroundingsLabels(d)[surroundings],
    openings: caseOpenings(d),
    ...(r?.sealedReadingShown ? { sealedReadingShown: sealedReadingNote(d, r) } : {}),
    ...(surroundings === 'starter_box' ? { inlet: d.inlet, outlet: d.outlet } : {}),
    airInMps: Math.round(airSpeedInMps(d) * 100) / 100,
    screws: d.screws,
    airRoomMm: r1(d.caseMarginMm),
    // The demo's sample case is named as one (sample), so it is never called the person's own.
    yours: d.enclosure ? { label: d.enclosure.label, ...(d.enclosure.sample ? { sample: true } : {}), lengthMm: r1(d.enclosure.lengthMm), widthMm: r1(d.enclosure.widthMm), heightMm: r1(d.enclosure.heightMm) } : null,
    shown,
    fan,
    venting: surroundings === 'starter_box' ? ventingOf(d) : null,
    setting: settingOf(d),
    ...sun,
    roomC: d.airC,
    ...(insideAirC !== undefined ? { insideAirC: r1(insideAirC) } : {}),
  };
}

/** Everything look returns: the device as data, with its live numbers. */
export function snapshot() {
  const s = deviceStore.get(), d = s.device, r = s.readings;
  return {
    board: { name: d.name ?? 'Demo sensor board', ...d.board },
    parts: d.parts.map((p) => ({ id: p.id, label: p.label, kind: p.kind, ...(p.pkg ? { pkg: p.pkg } : {}), xMm: r1(p.xMm), yMm: r1(p.yMm), wMm: p.wMm, dMm: p.dMm, ...(p.underside ? { underside: true } : {}), watts: p.watts, wattsFrom: powerOrigin(p), tempC: r1(r?.partTempC[p.id]) })),
    traces: (d.traces ?? []).map((t) => ({ id: t.id, label: t.label, from: t.from, to: t.to, bends: t.bends, lengthMm: r1(traceLengthMm(d, t)), ...currentLook(d, t), ...signalLook(d, t), ...(d.press && r ? { strainMicro: Math.round(r.traceStrainMicro[t.id] ?? 0) } : {}) })),
    antenna: d.hasAntenna === false ? null : { xMm: r1(d.antenna.xMm), yMm: r1(d.antenna.yMm), lMm: r1(d.antenna.lMm), wMm: r1(d.antenna.wMm), substrateMm: d.antenna.hMm, bestMatchGHz: Math.round(s.antennaGHz * 1000) / 1000, band: RADIO_BAND, ...(d.ownAntenna ? { standInFor: d.ownAntenna.ref } : { inBand: inBand(s.antennaGHz) }) },
    ownAntenna: d.ownAntenna ? ownAntennaLook(d) : null,
    case: caseLook(d, s.caseShown, r),
    press: d.press,
    lens: s.lens,
    readings: r ? { hottestC: r1(r.hottest.c), hottestAtMm: [r1(r.hottest.xMm), r1(r.hottest.yMm)], peakStrainMicro: Math.round(r.maxStrainMicro), maxDeflectMm: Math.round(r.maxDeflectMm * 1000) / 1000, airPeakMps: Math.round(r.airPeakMps * 100) / 100, airPeakAtFanLimit: r.airPeakAtFanLimit } : null,
    movesSoFar: s.log.map((e) => e.label),
    solidUnit: solidUnitOnBench(),
    screen: benchPort.get()?.screen() ?? null,
  };
}

/** The board's own antenna as look reports it: whether it can be solved, and what its solve found once it has run. */
function ownAntennaLook(d: Device) {
  const own = d.ownAntenna!, solved = ownAntennaSolvedFor(d);
  return {
    ref: own.ref, label: own.label,
    xMm: r1(own.x0Mm), yMm: r1(own.y0Mm), lMm: r1(own.x1Mm - own.x0Mm), wMm: r1(own.y1Mm - own.y0Mm),
    ...(own.unsolvableBecause ? { cannotSolveBecause: own.unsolvableBecause } : {}),
    solved: solved ? { worstInBandDb: r1(solved.worstInBandDb), coversBand: solved.coversBand, bestMatchGHz: Math.round(solved.bestGHz * 1000) / 1000, bestMatchDb: r1(solved.bestDb), bandGHz: solved.bandGHz, roughBecause: solved.roughBecause } : null,
  };
}

const num = (v: unknown, name: string): number => (typeof v === 'number' && Number.isFinite(v) ? v : fail(`${name} must be a number`));
const str = (v: unknown, name: string): string => (typeof v === 'string' && v.trim() ? v.trim() : fail(`${name} must be a non-empty string`));

function partOf(d: Device, id: unknown) {
  const key = str(id, 'part');
  return d.parts.find((p) => p.id === key) ?? fail(`no part "${key}" on this board; parts: ${d.parts.map((p) => p.id).join(', ')}`);
}
function onBoard(d: Device, x: number, y: number) {
  if (x < 0 || y < 0 || x > d.board.lengthMm || y > d.board.widthMm) fail(`(${x}, ${y}) mm is off the board, which is ${d.board.lengthMm} x ${d.board.widthMm} mm`);
}

const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
/** Run fn(u) for u from 0 to 1 over ms, a frame at a time. */
async function animate(env: AgentEnv, ms: number, fn: (u: number) => void) {
  const t0 = performance.now();
  for (;;) {
    if (env.aborted()) fail('stopped: the person pressed Stop');
    const u = Math.min(1, (performance.now() - t0) / ms);
    fn(ease(u));
    if (u >= 1) return;
    await env.frame();
  }
}

/** Glide the cursor there, then stop if the person pressed Stop meanwhile. */
async function pointAt(env: AgentEnv, target: string) {
  await env.point(target);
  if (env.aborted()) fail('stopped: the person pressed Stop');
}

/** Wait for the bench to finish composing a screen it may be starting (a gesture's ask), at most maxMs. */
async function composed(env: AgentEnv, maxMs = 25_000) {
  const port = benchPort.get();
  if (!port) return;
  const t0 = performance.now();
  // The ask starts on the gesture's own tick; give it a moment to begin.
  for (let i = 0; i < 3; i++) await env.frame();
  while (port.busy() && performance.now() - t0 < maxMs) await new Promise((r) => setTimeout(r, 120));
}

/** After a change: let the solves settle (and the bench answer, unless quiet), then report what moved. */
async function report(env: AgentEnv, did: string, before: Vitals, quiet: boolean) {
  const [ok] = await Promise.all([env.settle(), quiet ? Promise.resolve() : composed(env)]);
  const after = vitals();
  return {
    did, changed: changes(before, after, deviceStore.get().device), now: after,
    ...(ok ? {} : { note: 'the live solves had not settled yet, so these numbers may still move; look again in a moment' }),
    ...(quiet ? {} : { screen: benchPort.get()?.screen() ?? null }),
  };
}

/** A trace's current against its copper (IPC-2221, outer layer, 10 °C rise), when the bench can tell what it carries. */
function currentLook(d: Device, t: Trace) {
  const c = traceCurrent(d, t);
  return c ? { currentA: Math.round(c.amps * 1000) / 1000, currentIs: c.what, carriesAt10CRiseA: Math.round(traceCapacityA(t) * 100) / 100, warmsC: Math.round(traceRiseC(t, c.amps) * 10) / 10, widthFor10CRiseMm: Math.round(traceWidthNeededMm(t, c.amps) * 100) / 100, currentGuessed: c.guessed } : {};
}

/** A fast trace's flags: whether it acts like a transmission line, and the rough impedance its width gives. */
function signalLook(d: Device, t: Trace) {
  const s = traceSignal(d, t);
  return s ? { signalGHz: Math.round(s.ghz * 1000) / 1000, actsLikeTransmissionLine: s.transmissionLine, wavelengthsLong: Math.round((s.lengthMm / s.wavelengthMm) * 100) / 100, roughOhms: Math.round(s.ohms), overGroundMm: groundGapMm(d), groundGapAssumed: groundGapAssumed(d), widthFor50OhmsMm: Math.round(s.width50Mm * 100) / 100 } : {};
}

const MOVE_TARGET: Record<string, string> = { fan: 'inlet', wider_vents: 'inlet', copper_pour: 'hottest', thicker_board: 'board', add_screw: 'press', retune_antenna: 'antenna' };

export async function runTool(tool: ToolName, args: Record<string, unknown>, env: AgentEnv): Promise<unknown> {
  const d = deviceStore.get().device;
  const quiet = args.quiet === true;
  switch (tool) {
    case 'look':
      return snapshot();

    case 'move_part': {
      const p = partOf(d, args.part);
      const x = num(args.xMm, 'xMm'), y = num(args.yMm, 'yMm');
      const noRoom = () => fail(`${p.label} does not fit at (${x}, ${y}) mm: it would sit on the antenna or another part, or off the board. Look at the parts and pick a clear spot.`);
      placePart(d, p, x, y) ?? noRoom();
      const before = vitals();
      await pointAt(env, p.id);
      // The person may have moved things while the cursor glided: start from the board as it is now.
      const now = deviceStore.get().device, q0 = partOf(now, p.id);
      const at = placePart(now, q0, x, y) ?? noRoom();
      const from: [number, number] = [q0.xMm, q0.yMm];
      env.click();
      deviceStore.checkpoint();
      deviceStore.select(p.id);
      env.hold(true);
      let last = from;
      try {
        await animate(env, 900, (u) => {
          // A hand that grabs the part mid-glide wins: stop instead of dragging it back.
          const cur = partOf(deviceStore.get().device, p.id);
          if (cur.xMm !== last[0] || cur.yMm !== last[1]) fail(`stopped: the person moved the ${lowerFirst(p.label)} by hand`);
          last = [from[0] + (at.xMm - from[0]) * u, from[1] + (at.yMm - from[1]) * u];
          deviceStore.update((dev) => ({ ...dev, parts: dev.parts.map((q) => (q.id === p.id ? { ...q, xMm: last[0], yMm: last[1] } : q)) }));
        });
      } finally { env.hold(false); }
      const moved = Math.round(Math.hypot(at.xMm - from[0], at.yMm - from[1]));
      if (quiet) gestures.say(`Moved the ${lowerFirst(p.label)} ${moved} mm`);
      else gestures.emit({ kind: 'drag', id: p.id, fromMm: from, toMm: [at.xMm, at.yMm] });
      return report(env, `Moved ${p.id} from (${r1(from[0])}, ${r1(from[1])}) to (${r1(at.xMm)}, ${r1(at.yMm)}) mm`, before, quiet);
    }

    case 'press': {
      const x = num(args.xMm, 'xMm'), y = num(args.yMm, 'yMm');
      onBoard(d, x, y);
      const n = Math.min(60, Math.max(1, args.newtons === undefined ? 20 : num(args.newtons, 'newtons')));
      const before = vitals();
      await pointAt(env, `at:${x},${y}`);
      env.click();
      deviceStore.checkpoint();
      await animate(env, 800, (u) => deviceStore.update((dev) => ({ ...dev, press: { xMm: x, yMm: y, newtons: Math.max(1, Math.round(n * u)) } })));
      if (quiet) gestures.say(`Pressed the board, ${Math.round(n)} N`);
      else gestures.emit({ kind: 'press', xMm: x, yMm: y, newtons: n });
      return report(env, `Pressing ${Math.round(n)} N at (${x}, ${y}) mm`, before, quiet);
    }

    case 'release_press': {
      if (!d.press) return { did: 'Nothing was pressed', changed: [] };
      const before = vitals();
      await pointAt(env, 'press');
      deviceStore.checkpoint();
      deviceStore.update((dev) => ({ ...dev, press: null }));
      gestures.say('Let go: the board springs back');
      return report(env, 'Let go of the press', before, true);
    }

    case 'reroute_trace': {
      const id = str(args.trace, 'trace');
      const t = d.traces?.find((x) => x.id === id) ?? fail(`no trace "${id}"; traces: ${(d.traces ?? []).map((x) => x.id).join(', ') || 'none on this board'}`);
      const raw = Array.isArray(args.bends) ? args.bends : fail('bends must be a list of [x, y] points');
      if (raw.length > 6) fail('at most 6 bend points');
      const bends = raw.map((b, i): [number, number] => {
        if (!Array.isArray(b) || b.length !== 2) fail(`bend ${i + 1} must be [x, y]`);
        const [x, y] = [num(b[0], `bend ${i + 1} x`), num(b[1], `bend ${i + 1} y`)];
        onBoard(d, x, y);
        return [Math.round(x * 2) / 2, Math.round(y * 2) / 2];
      });
      const before = vitals(), fromLen = traceLengthMm(d, t);
      await pointAt(env, t.id);
      env.click();
      deviceStore.checkpoint();
      const fromStrain = strainOn(d, id);
      const start = t.bends;
      // Same number of bends: they glide to the new spots; otherwise the new route lands at once.
      if (start.length === bends.length && bends.length) {
        await animate(env, 800, (u) => deviceStore.update((dev) => ({ ...dev, traces: dev.traces?.map((x) => (x.id === id ? { ...x, bends: bends.map(([bx, by], i): [number, number] => [start[i][0] + (bx - start[i][0]) * u, start[i][1] + (by - start[i][1]) * u]) } : x)) })));
      }
      deviceStore.update((dev) => ({ ...dev, traces: dev.traces?.map((x) => (x.id === id ? { ...x, bends } : x)) }));
      const now = deviceStore.get().device, toLen = traceLengthMm(now, now.traces!.find((x) => x.id === id)!);
      if (quiet) gestures.say(`Rerouted ${lowerFirst(t.label)}`);
      else gestures.emit({ kind: 'reroute', id, fromLenMm: fromLen, toLenMm: toLen, fromStrainMicro: fromStrain, toStrainMicro: strainOn(now, id) });
      return report(env, `Rerouted ${id}: ${Math.round(fromLen)} → ${Math.round(toLen)} mm`, before, quiet);
    }

    case 'make_move': {
      const move = str(args.move, 'move');
      if (!MOVE_NAMES.includes(move)) fail(`move must be one of ${MOVE_NAMES.join(', ')}`);
      const kind = move as MoveKind;
      if (kind === 'add_screw' && !d.press) fail('add_screw puts a screw by the press: press the board first');
      if (kind === 'retune_antenna' && d.hasAntenna === false) fail('this board has no patch antenna to retune');
      const blocked = moveBlocked(d, kind);
      if (blocked) fail(kind === 'retune_antenna' && !d.ownAntenna ? `${blocked} (release_press, then retune)` : blocked);
      if (moveIsMade(d, kind)) return { did: `${MOVE_LABEL[kind]}: already made, nothing changed`, changed: [] };
      const before = vitals();
      // The button on a card when one offers it (the same tap a person makes); otherwise the move itself.
      const button = env.fixButton(kind);
      if (button && (await env.pointEl(button))) { env.click(); button.click(); }
      else {
        await pointAt(env, MOVE_TARGET[kind]);
        env.click();
        deviceStore.apply({ kind });
      }
      gestures.say(`Applied: ${MOVE_LABEL[kind]}`);
      // A thicker board re-seats the board in your case: the move list's line then says where the board or its fan went
      // and why, so the answer is that line.
      return report(env, deviceStore.get().log[0].label, before, true);
    }

    case 'set_power': {
      const p = partOf(d, args.part);
      if (p.catalogId) fail(`${p.id} is a library part: its power comes from its datasheet and the board. Swap it or change its mode on its card instead`);
      const asked = num(args.watts, 'watts');
      if (asked < 0 || asked > 10) fail('watts must be from 0 to 10');
      // Kept to the milliwatt, as the part stores it, so the reply says what was set.
      const w = Math.round(asked * 1000) / 1000;
      let source: Cite | undefined;
      if (args.source !== undefined) {
        try { source = readPowerSource(args.source); } catch (e) { fail((e as Error).message); }
      }
      const before = vitals();
      await pointAt(env, p.id);
      env.click();
      deviceStore.apply({ kind: 'set_power', part: p.id, watts: w, ...(source ? { source } : {}) }, `${p.label} at ${+w.toFixed(3)} W`);
      gestures.say(`${p.label} at ${+w.toFixed(3)} W${source ? ', from your AI with a source' : ''}`);
      return report(env, `${p.id} now turns ${w} W into heat${source ? `, sourced to ${source.doc}` : ', with no source'}`, before, true);
    }

    case 'set_case': {
      if (args.surroundings === undefined && args.venting === undefined && args.setting === undefined) fail('give surroundings, venting, setting, or some of them');
      const surroundings = args.surroundings === undefined ? undefined : str(args.surroundings, 'surroundings');
      const venting = args.venting === undefined ? undefined : str(args.venting, 'venting');
      const setting = args.setting === undefined ? undefined : str(args.setting, 'setting');
      if (surroundings !== undefined && !Object.hasOwn(SURROUNDINGS_LABEL, surroundings)) fail(`surroundings must be one of ${Object.keys(SURROUNDINGS_LABEL).join(', ')}`);
      if (surroundings === 'own_case' && !d.enclosure) fail('Cannot switch to own_case without an imported case.');
      const refusal = surroundings === 'own_case' ? ownCaseRefusal(d) : null;
      if (refusal) fail(`${refusal.why}, so it can't stand as your own case.`);
      if (venting !== undefined && !Object.hasOwn(VENTING_LABEL, venting)) fail(`venting must be one of ${Object.keys(VENTING_LABEL).join(', ')}`);
      if (setting !== undefined && !Object.hasOwn(SETTING_LABEL, setting)) fail(`setting must be one of ${Object.keys(SETTING_LABEL).join(', ')}`);
      const target = (surroundings as Surroundings | undefined) ?? surroundingsOf(d);
      if (venting !== undefined && target === 'own_case') fail("venting picks the starter box's vents; your own case's openings come from its shape, so it has no venting to pick. Put a fan on one of its openings with set_fan instead.");
      if (venting !== undefined && target === 'open_air') fail('venting picks the starter box\'s vents; open air has no case to vent.');
      const newSurroundings = surroundings !== undefined && surroundings !== surroundingsOf(d) ? (surroundings as Surroundings) : null;
      const newVenting = venting !== undefined && venting !== ventingOf(d) ? (venting as Venting) : null;
      const newSetting = setting !== undefined && setting !== settingOf(d) ? (setting as Setting) : null;
      if (!newSurroundings && !newVenting && !newSetting) return { did: 'The case was already so: nothing changed', changed: [] };
      const before = vitals();
      const did: string[] = [];
      if (newSurroundings) {
        const { notes } = surroundingsChange(d, newSurroundings);
        const label = surroundingsLabels(d)[newSurroundings].toLowerCase();
        const words = [`Surroundings: ${label}`, ...notes].join('. ');
        deviceStore.apply({ kind: 'set_surroundings', surroundings: newSurroundings }, words);
        did.push([`surroundings ${label}`, ...notes].join('; '));
      }
      if (newVenting) {
        const notes = ventingNotes(deviceStore.get().device, newVenting);
        deviceStore.apply({ kind: 'set_venting', venting: newVenting }, [`Case: ${VENTING_LABEL[newVenting].toLowerCase()}`, ...notes].join('. '));
        did.push([`case ${VENTING_LABEL[newVenting].toLowerCase()}`, ...notes].join('; '));
      }
      if (newSetting) { deviceStore.apply({ kind: 'set_setting', setting: newSetting }, SETTING_LABEL[newSetting]); did.push(SETTING_LABEL[newSetting].toLowerCase()); }
      gestures.say(did.join(', '));
      return report(env, `Now ${did.join(', ')}`, before, true);
    }

    case 'set_fan': {
      if (args.size_mm === undefined && args.on === undefined && args.blows === undefined && args.on_opening === undefined && args.from_side === undefined) fail('give size_mm, on, on_opening, from_side, blows, or some of them');
      const sizeMm = args.size_mm === undefined ? undefined : num(args.size_mm, 'size_mm');
      if (sizeMm !== undefined && sizeMm !== 0 && !(FAN_SIZES_MM as readonly number[]).includes(sizeMm)) fail(`size_mm must be 0 (no fan) or one of ${FAN_SIZES_MM.join(', ')}`);
      const on = args.on === undefined ? undefined : str(args.on, 'on');
      const blows = args.blows === undefined ? undefined : str(args.blows, 'blows');
      const fromSide = args.from_side === undefined ? undefined : str(args.from_side, 'from_side');
      const onOpening = args.on_opening === undefined ? undefined : num(args.on_opening, 'on_opening');
      if (on !== undefined && on !== 'inlet' && on !== 'outlet') fail('on must be inlet or outlet');
      if (blows !== undefined && blows !== 'in' && blows !== 'out') fail('blows must be in or out');
      // Each surroundings places a fan its own way: a vent of the starter box, an opening of your case, a side in open air.
      const surroundings = surroundingsOf(d), openings = caseOpenings(d);
      if (on !== undefined && surroundings !== 'starter_box') fail(`on picks a starter box vent; in ${SURROUNDINGS_LABEL[surroundings].toLowerCase()} give ${surroundings === 'own_case' ? 'on_opening' : 'from_side'} instead`);
      if (onOpening !== undefined && surroundings !== 'own_case') fail(`on_opening picks one of your own case's openings; in ${SURROUNDINGS_LABEL[surroundings].toLowerCase()} give ${surroundings === 'open_air' ? 'from_side' : 'on'} instead`);
      if (fromSide !== undefined && surroundings !== 'open_air') fail(`from_side picks the side a fan blows from in open air; in ${SURROUNDINGS_LABEL[surroundings].toLowerCase()} give ${surroundings === 'own_case' ? 'on_opening' : 'on'} instead`);
      if (fromSide !== undefined && !Object.hasOwn(SIDE_WORD, fromSide)) fail(`from_side must be one of ${Object.keys(SIDE_WORD).join(', ')}`);
      if (onOpening !== undefined && openings.length === 0) fail('your case has no side openings at board height, so there is no opening to put a fan on');
      if (onOpening !== undefined && (!Number.isInteger(onOpening) || onOpening < 0 || onOpening >= openings.length)) fail(`on_opening must be the number of one of the case's openings, 0 to ${openings.length - 1} (case.openings in look)`);
      const now = d.fan ?? null;
      if (sizeMm === 0) {
        if (!now) return { did: 'There was no fan: nothing changed', changed: [] };
        const before = vitals();
        deviceStore.apply({ kind: 'set_fan', fan: null }, 'No fan');
        gestures.say('Fan taken off');
        return report(env, 'Took the fan off', before, true);
      }
      if (surroundings === 'own_case' && openings.length < 2) fail(`your case has ${openings.length} side ${openings.length === 1 ? 'opening' : 'openings'} at board height, and a fan needs two: one to blow through and one for the air to leave by`);
      const base = now ?? NEW_FAN;
      // Built on the fan as it is, so what the surroundings keep with it (the starter box's front or back side) carries
      // over, as the case picks keep it.
      const next: Fan = { ...base, onVent: (on as Fan['onVent'] | undefined) ?? base.onVent, blows: (blows as Fan['blows'] | undefined) ?? base.blows, sizeMm: sizeMm ?? base.sizeMm, directionKnown: blows !== undefined || (now?.directionKnown ?? true) };
      if (surroundings === 'own_case') next.onOpening = onOpening ?? base.onOpening ?? 0;
      if (surroundings === 'open_air') next.fromSide = (fromSide as Fan['fromSide']) ?? base.fromSide ?? 'xMin';
      const sameFan = now && next.sizeMm === now.sizeMm && next.blows === now.blows && next.directionKnown === now.directionKnown
        && (surroundings === 'starter_box' ? next.onVent === now.onVent : surroundings === 'own_case' ? next.onOpening === now.onOpening : next.fromSide === now.fromSide);
      if (sameFan) return { did: 'The fan was already so: nothing changed', changed: [] };
      const words = surroundings === 'own_case'
        ? `${next.sizeMm} mm fan on the ${openingWords(openings[next.onOpening!])}, blowing ${next.blows}`
        : surroundings === 'open_air'
          ? `${next.sizeMm} mm fan ${next.blows === 'in' ? 'blowing room air across the board from' : 'drawing the air across the board toward'} its ${SIDE_WORD[next.fromSide!]} edge`
          : `${next.sizeMm} mm fan on the ${next.onVent}, blowing ${next.blows}`;
      const before = vitals();
      if (surroundings === 'starter_box') await pointAt(env, next.onVent);
      deviceStore.apply({ kind: 'set_fan', fan: next }, words);
      gestures.say(words);
      const placed = deviceStore.get().device;
      const notes = [fanGrilleNote(placed), fanOpeningNote(placed)].filter(Boolean).join(' ');
      return report(env, notes ? `${words}. ${notes}` : words, before, true);
    }

    case 'read_solid_in': {
      const unit = str(args.unit, 'unit');
      if (!(PICKABLE_UNITS as readonly string[]).includes(unit)) fail(`unit must be one of ${PICKABLE_UNITS.join(', ')}`);
      const shown = solidUnitOnBench() ?? fail("the bench shows no solid read in a unit its file doesn't name (a file that names its unit, or one read in millimeters, is read only so; and a change since the drop ends the choice): there is nothing to read again");
      if (!shown.canReadIn.includes(unit as PickableUnit)) fail(`it is read in ${unitWords(shown.readIn)} now; it can be read in ${shown.canReadIn.join(', ')}`);
      const before = vitals();
      const opened = await readSolidAgainIn(unit as PickableUnit);
      benchPort.get()?.showFileNote(opened);
      gestures.say(`Read ${opened.title} in ${unitWords(unit)}`);
      return { ...(await report(env, `Read ${opened.title} in ${unitWords(unit)}`, before, true)), notes: opened.report.guessed };
    }

    case 'set_lens': {
      const lens = str(args.lens, 'lens');
      if (!LENS_NAMES.includes(lens)) fail(`lens must be one of ${LENS_NAMES.join(', ')}`);
      if (await env.pointEl(env.lensButton(lens as Lens))) env.click();
      deviceStore.setLens(lens as Lens);
      return { did: `Looking through the ${lens} lens`, lens };
    }

    case 'point_at': {
      const target = str(args.target, 'target');
      const known = target === 'antenna' ? antennaBoxMm(d) !== null : d.parts.some((p) => p.id === target) || !!d.traces?.some((t) => t.id === target);
      if (!known) fail(`nothing called "${target}" on this board; try a part id, a trace id or antenna`);
      await pointAt(env, target);
      env.click();
      gestures.emit({ kind: 'tap', id: target });
      await composed(env);
      return { did: `Asked the bench about ${target}`, screen: benchPort.get()?.screen() ?? null };
    }

    case 'ask_bench': {
      const text = str(args.text, 'text');
      const port = benchPort.get() ?? fail('the bench is not on screen (open live.html without ?patch)');
      await port.ask(text);
      // The bench registers a fresh port each render: read the screen from the newest one, after React has drawn the answer.
      for (let i = 0; i < 3; i++) await env.frame();
      return { did: 'Asked the bench', screen: benchPort.get()?.screen() ?? null };
    }

    case 'card_language':
      return { language: env.cardLanguage(), targets: { parts: d.parts.map((p) => p.id), traces: (d.traces ?? []).map((t) => t.id), other: ['antenna', 'inlet', 'outlet', 'press', 'hottest', ...(d.antennaPour ? ['pour'] : [])] } };

    case 'show_screen': {
      const program = str(args.program, 'program');
      const errors = env.checkScreen(program);
      if (errors.length) fail(`not a valid bench screen:\n${errors.join('\n')}`);
      const port = benchPort.get() ?? fail('the bench is not on screen (open live.html without ?patch)');
      await composed(env);
      port.show(program, typeof args.caption === 'string' ? args.caption : undefined);
      // Point at the new screen's title once it has drawn.
      for (let i = 0; i < 6; i++) await env.frame();
      await env.pointEl(env.screenTitle());
      return { did: 'Showing your screen', screen: program };
    }

    case 'undo': {
      const before = vitals();
      if (!deviceStore.undo()) return { did: 'Nothing to take back', changed: [] };
      gestures.say('Took back the last change');
      return report(env, 'Took back the last change', before, true);
    }

    case 'start_over':
      deviceStore.reset();
      benchPort.get()?.clear();
      return { did: 'Back to the demo board as it started' };

    default:
      return fail(`unknown tool ${String(tool)}`);
  }
}
