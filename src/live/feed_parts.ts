/**
 * The parts between an imported board's antenna and its radio chip, as the board file gives them, and what they do to
 * the solved antenna. The solve's port goes at the first part fitted in series on the feed, on that part's antenna
 * side, so the copper from the antenna to it is solved in series as on the board (ownAntennaProject), and Live shows the
 * antenna there against 50 ohm. The validation scripts put the parts from there to the chip on as ideal parts and read
 * the match against the chip's own RF impedance from its maker's hardware design guide (readingWithParts). The same rule on
 * every board: values are read from the file, never guessed; a part marked not fitted is left out and named; a part
 * whose value can't be read stops the walk there.
 */
import type { FeedPart, OwnAntenna } from './device/device';

/** A net that is ground by its name, the way boards name it. */
export const isGroundNet = (net: string) => /^(GND|AGND|DGND|PGND|RFGND|GROUND|VSS|0)$|GND$|^GND/i.test(net.trim());

// ---------------------------------------------------------------- reading a part

/** A part's value as the solve takes it: a capacitor (F), an inductor (H) or a resistor (ohm), in SI units. */
export interface PartValue { kind: 'C' | 'L' | 'R'; si: number }

/** What a part on the feed is, from its value, its footprint and the file's not-fitted mark. */
export type PartState =
  | { is: 'fitted'; value: PartValue }
  | { is: 'not fitted' }
  /** A solder jumper closed by copper or paste: a short. */
  | { is: 'closed' }
  /** A solder jumper left open. */
  | { is: 'open' }
  /** A value the solve can't read (TBD, a part number): neither fitted nor not, so nothing past it is used. */
  | { is: 'unknown' };

/** Words boards use for a part left off (DNP, N.C., NF, do not place). */
const NOT_FITTED = /^(DNP|DNF|DNI|DNM|DNS|NC|NF|NP|NM|NOFIT|NOPOP|NOTFITTED|NOTPLACED|NOTMOUNTED|DONOTPLACE|DONOTPOPULATE|DONOTFIT|DONOTMOUNT)$/;
const SI_PREFIX: Record<string, number> = { '': 1, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6 };

/** The unit a part's reference letter gives a bare number: C1 farads, L1 henries, R1 ohms. */
const unitOfRef = (ref: string): PartValue['kind'] | null => { const m = /^(C|L|R)\d/i.exec(ref); return m ? (m[1].toUpperCase() as PartValue['kind']) : null; };

/**
 * A part's value: 5.6pF, 0.8 pF, 3.9nH, 4n7 (on C or L), 0R, 4R7, 10k, 0 Ω. A unit the value names wins over its
 * reference letter; a bare number takes the reference letter's unit. Null when it can't be read.
 */
export function readPartValue(ref: string, value: string): PartValue | null {
  const v = value.trim().replace(/,/g, '.');
  const unit = (u: string | undefined): PartValue['kind'] | null => {
    if (!u) return unitOfRef(ref);
    const x = u.toUpperCase();
    return x === 'F' ? 'C' : x === 'H' ? 'L' : /^(R|Ω|OHMS?)$/.test(x) ? 'R' : null;
  };
  // 5.6pF, 0.8 pF, 3.9 nH, 10k, 0R, 0 Ω, 1.5 kOhm
  let m = /^(\d+(?:\.\d+)?)\s*([pnuµmkKM]?)\s*([FfHhRrΩ]|[Oo]hms?)?$/.exec(v);
  if (m) {
    const kind = unit(m[3]), prefix = m[2];
    if (!kind) return null;
    // k and M are for ohms only; p, n and u for capacitors and inductors only.
    if (/^[kKM]$/.test(prefix) && kind !== 'R') return null;
    if (/^[pnuµ]$/.test(prefix) && kind === 'R') return null;
    return { kind, si: Number(m[1]) * SI_PREFIX[prefix] };
  }
  // RKM code: 4n7, 5p6, 4R7, 1k5 (the letter stands for the decimal point).
  m = /^(\d+)([pnuµRkK])(\d+)\s*([FfHh])?$/.exec(v);
  if (m) {
    const ohms = /^[RkK]$/.test(m[2]), kind = ohms ? 'R' : unit(m[4]);
    if (!kind || (kind === 'R') !== ohms) return null;
    return { kind, si: Number(`${m[1]}.${m[3]}`) * (m[2] === 'R' ? 1 : SI_PREFIX[m[2]]) };
  }
  return null;
}

const isJumper = (p: Pick<FeedPart, 'ref' | 'footprint'>) => /^(SJ|JP)\d/i.test(p.ref) || /jumper/i.test(p.footprint);

/**
 * A part's state. A jumper is closed when its footprint or value says so (SparkFun's PAD-JUMPER-2-NC, KiCad's
 * SolderJumper ... Bridged, a value of TRACE) and nothing on it says open; open the other way round; unknown otherwise.
 */
export function partState(p: Pick<FeedPart, 'ref' | 'value' | 'footprint' | 'dnp'>): PartState {
  if (p.dnp) return { is: 'not fitted' };
  const word = p.value.toUpperCase().replace(/[\s._/-]/g, '');
  if (isJumper(p)) {
    const closed = /JUMPER-\d+-NC|BRIDGED|[-_]CLOSED|NORMALLY[-_ ]?CLOSED/i.test(p.footprint) || /^(TRACE|CLOSED|SHORT|BRIDGED)$/.test(word);
    const open = /JUMPER-\d+-NO|[-_]OPEN|NORMALLY[-_ ]?OPEN/i.test(p.footprint) || word === 'OPEN';
    return closed && !open ? { is: 'closed' } : open && !closed ? { is: 'open' } : { is: 'unknown' };
  }
  if (NOT_FITTED.test(word)) return { is: 'not fitted' };
  const value = readPartValue(p.ref, p.value);
  // A capacitor or inductor of 0 is no part a board fits (a link is written 0R), so it is read as no value.
  return value && (value.kind === 'R' || value.si > 0) ? { is: 'fitted', value } : { is: 'unknown' };
}

// ---------------------------------------------------------------- the radio chip's RF impedance

/** The impedance the chip's RF pin wants to see, from its maker (source says where, as the notes put it after the
 *  figure): a fixed one, or the conjugate of what a network built
 *  for a 50 ohm antenna shows it with 50 ohm on the far side (Nordic gives no chip impedance, only that network). */
export type ChipReference = { chip: string; ohm: [number, number]; source: string } | { chip: string; from50AtGHz: number; source: string };

/** Chip makers' RF impedances, first match wins. Chips not here are read against 50 ohm, and the notes say so. */
const CHIP_REFERENCES: Array<{ name: RegExp; ref: ChipReference | null }> = [
  { name: /ESP32-?S3/i, ref: { chip: 'ESP32-S3', ohm: [35, 0], source: 'the chip conjugate point in Espressif\'s ESP32-S3 Hardware Design Guidelines, Schematic Checklist, RF' } },
  // The other ESP32 family chips (S2, C3, C6, H2, P4) and the PICO system-in-package have their own figures, not read yet.
  { name: /ESP32-?(S2|C\d|H\d|P\d|PICO)/i, ref: null },
  { name: /ESP32/i, ref: { chip: 'ESP32', ohm: [25, 0], source: 'the chip conjugate point in Espressif\'s ESP32 Hardware Design Guidelines v1.9, section 1.3.6' } },
  { name: /ESP8266/i, ref: { chip: 'ESP8266', ohm: [39, 6], source: 'the chip output impedance in Espressif\'s ESP8266 Hardware Design Guidelines v2.8, Table 1-2 and section 1.4.5' } },
  { name: /nRF52832/i, ref: { chip: 'nRF52832', from50AtGHz: 2.44, source: 'what the board\'s network shows the chip with 50 Ω on the antenna side at 2.44 GHz: Nordic\'s nRF52832 Product Specification gives no chip impedance, and says its reference network is "designed for use with a 50 ohm single end antenna"' } },
];

/** The chip maker's RF impedance for a part, by its value and footprint, or null when Live has none for it. */
export function chipReference(part: Pick<FeedPart, 'value' | 'footprint'>): ChipReference | null {
  const text = `${part.value} ${part.footprint}`;
  return CHIP_REFERENCES.find((c) => c.name.test(text))?.ref ?? null;
}

// ---------------------------------------------------------------- walking the feed

/** A part of the network after the solve, from the antenna side toward the chip. A shunt goes from its node to ground. */
export interface ChainPart { part: string; place: 'series' | 'shunt'; value: string; si: PartValue | 'short' }

/** Where the walk along the feed puts the port, and the network that goes on after the solve. */
export interface FeedWalk {
  /** The first part fitted in series on the feed, and its pad on the antenna's side: the port goes there. Null: none. */
  port: { part: FeedPart; pad: FeedPart['pads'][number]; net: string } | null;
  /** Why the port stays at the antenna's feed pad when the feed has parts but none is taken, said in the notes. */
  portStaysBecause: string | null;
  /** Closed solder jumpers between the antenna and the port: their copper is bridged in the solve, as solder closes them. */
  bridged: FeedPart[];
  /** Fitted parts to ground between the antenna and the port: they go on at the port. */
  shuntsBeforePort: Array<{ part: FeedPart; pad: FeedPart['pads'][number] }>;
  /** From the antenna side to the chip: the parts that go on after the solve (the port part first, then on). */
  chain: ChainPart[];
  /** Why the parts can't be put on after the solve, or null when they can. */
  chainWhyNot: string | null;
  /** Parts left out because they aren't fitted (or are open jumpers), named in the notes. */
  notFitted: FeedPart[];
  /** Parts whose value the file doesn't give (TBD), named in the notes. */
  unread: FeedPart[];
  /** The radio chip at the end of the walk, and its maker's RF impedance (null: not in Live's table). */
  chip: { part: FeedPart; reference: ChipReference | null } | null;
}

const otherPad = (p: FeedPart, net: string) => p.pads.find((q) => q.net !== net)!;
const padOn = (p: FeedPart, net: string) => p.pads.find((q) => q.net === net)!;
const isTwoPad = (p: FeedPart) => p.padCount === 2 && p.pads.length === 2 && p.pads[0].net !== p.pads[1].net;
/** Most nets the walk passes from the antenna to the chip. */
const MAX_WALK_NETS = 8;

/** How a part's value reads in the notes: as the file writes it. */
export const valueWords = (p: Pick<FeedPart, 'value'>) => p.value.trim();
const refsInWords = (ps: Array<Pick<FeedPart, 'ref'>>) => ps.map((p) => p.ref).join(', ');

/**
 * Walk the antenna's feed net toward the radio chip: past closed solder jumpers, to the first part fitted in series,
 * then on through the parts to the chip. Parts to ground on a net are shunts; a part not fitted, or an open jumper, is
 * an open branch; a part with a value it can't read stops the walk (before the port: the port stays at the feed pad;
 * after it: the network isn't put on), as does a net with two ways on.
 */
export function walkFeed(own: OwnAntenna, feedNet: string): FeedWalk {
  const parts = own.feedParts ?? [];
  const walk: FeedWalk = { port: null, portStaysBecause: null, bridged: [], shuntsBeforePort: [], chain: [], chainWhyNot: null, notFitted: [], unread: [], chip: null };
  const used = new Set<string>([own.ref]);
  let net = feedNet;
  const stop = (why: string) => { if (walk.port) walk.chainWhyNot = why; else walk.portStaysBecause = why; };
  for (let step = 0; step < MAX_WALK_NETS; step++) {
    const here = parts.filter((p) => !used.has(p.ref) && p.pads.some((q) => q.net === net));
    for (const p of here) used.add(p.ref);
    const onward: Array<{ part: FeedPart; state: PartState }> = [], unreadSeries: FeedPart[] = [], ends: FeedPart[] = [];
    for (const part of here) {
      if (!isTwoPad(part)) { ends.push(part); continue; }
      const state = partState(part), toGround = isGroundNet(otherPad(part, net).net);
      if (state.is === 'not fitted' || state.is === 'open') { walk.notFitted.push(part); continue; }
      // A shunt with no value it can read keeps the network off (below); one in series stops the walk.
      if (state.is === 'unknown') { walk.unread.push(part); if (!toGround) unreadSeries.push(part); continue; }
      if (toGround) {
        const si = state.is === 'closed' ? 'short' : state.value;
        if (walk.port) walk.chain.push({ part: part.ref, place: 'shunt', value: state.is === 'closed' ? 'closed' : valueWords(part), si });
        else walk.shuntsBeforePort.push({ part, pad: padOn(part, net) });
        continue;
      }
      onward.push({ part, state });
    }
    if (unreadSeries.length) { stop(`${refsInWords(unreadSeries)} in series ${unreadSeries.length === 1 ? 'has' : 'have'} no value Live can read (${unreadSeries.map((p) => valueWords(p) || 'none').join(', ')})`); break; }
    if (onward.length > 1) { stop(`the feed splits at ${refsInWords(onward.map((o) => o.part))}, so it can't tell which way the chip is`); break; }
    if (!onward.length) {
      // The chip: the one part of three or more pads where the feed ends (a one-pad test point isn't one).
      const chips = ends.filter((p) => p.padCount >= 3);
      if (chips.length === 1) walk.chip = { part: chips[0], reference: chipReference(chips[0]) };
      else if (walk.port) stop(chips.length ? `the feed ends on ${refsInWords(chips)}, so it can't tell which is the radio chip` : 'the feed ends with no radio chip on it');
      break;
    }
    const { part, state } = onward[0];
    if (state.is === 'closed') {
      if (walk.port) walk.chain.push({ part: part.ref, place: 'series', value: 'closed', si: 'short' });
      else walk.bridged.push(part);
    } else if (state.is === 'fitted') {
      if (!walk.port) walk.port = { part, pad: padOn(part, net), net };
      walk.chain.push({ part: part.ref, place: 'series', value: valueWords(part), si: state.value });
    }
    net = otherPad(part, net).net;
    if (step === MAX_WALK_NETS - 1) stop(`the feed runs past ${MAX_WALK_NETS} nets without reaching the radio chip`);
  }
  if (walk.port && walk.unread.length && !walk.chainWhyNot) walk.chainWhyNot = `${refsInWords(walk.unread)} ${walk.unread.length === 1 ? 'has' : 'have'} no value Live can read`;
  // Fitted shunts before the port go on at the port node, first in the chain.
  if (walk.port) walk.chain.unshift(...walk.shuntsBeforePort.map(({ part }) => {
    const state = partState(part);
    return { part: part.ref, place: 'shunt' as const, value: state.is === 'closed' ? 'closed' : valueWords(part), si: state.is === 'fitted' ? state.value : 'short' as const };
  }));
  return walk;
}

// ---------------------------------------------------------------- the network on the solved impedance

type Complex = [number, number];
const add = (a: Complex, b: Complex): Complex => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Complex, b: Complex): Complex => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const div = (a: Complex, b: Complex): Complex => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
const conj = (a: Complex): Complex => [a[0], -a[1]];
const abs = (a: Complex) => Math.hypot(a[0], a[1]);

/** An ideal part's impedance at fHz (no ESR, no self-resonance); a closed jumper is a short. */
export function partImpedance(si: ChainPart['si'], fHz: number): Complex {
  if (si === 'short') return [0, 0];
  const w = 2 * Math.PI * fHz;
  return si.kind === 'C' ? [0, -1 / (w * si.si)] : si.kind === 'L' ? [0, w * si.si] : [si.si, 0];
}

/** The impedance seen from the chip's pin, through the chain (antenna side first), into the antenna's impedance. */
export function throughChain(chain: ChainPart[], antenna: Complex, fHz: number): Complex {
  let z = antenna;
  for (const p of chain) {
    const zp = partImpedance(p.si, fHz);
    if (p.place === 'series') z = add(z, zp);
    else z = abs(zp) === 0 ? [0, 0] : div(mul(z, zp), add(z, zp));
  }
  return z;
}

/** The power-wave reflection a source of impedance zs sees driving zin, dB: |(zin - zs*) / (zin + zs)|. */
export const reflectionDb = (zin: Complex, zs: Complex) => 20 * Math.log10(abs(div(sub(zin, conj(zs)), add(zin, zs))));

/** The chip's source impedance: its maker's figure, the conjugate of what the chain shows it with 50 ohm, or 50 ohm. */
function chipSourceOhm(reference: ChipReference | null, chain: ChainPart[]): Complex {
  if (!reference) return [50, 0];
  if ('ohm' in reference) return reference.ohm;
  return conj(throughChain(chain, [50, 0], reference.from50AtGHz * 1e9));
}

/** The match over a sweep: its best, its worst and best in the band, and the run round the best at -10 dB or better. */
export interface MatchSummary { bestGHz: number; bestDb: number; bandDb: [number, number]; under10GHz: [number, number] | null }

function summarize(fGHz: ArrayLike<number>, db: number[], bandGHz: readonly [number, number]): MatchSummary {
  // -Infinity is a perfect match; NaN or +Infinity means a part or the impedance gave no number.
  const broken = db.findIndex((x) => Number.isNaN(x) || x === Infinity);
  if (broken >= 0) throw new Error(`The match at ${fGHz[broken]} GHz reads ${db[broken]} dB: the impedance or a part's value gives no number there`);
  let best = 0;
  for (let i = 1; i < db.length; i++) if (db[i] < db[best]) best = i;
  const inBand = db.filter((_, i) => fGHz[i] >= bandGHz[0] && fGHz[i] <= bandGHz[1]);
  if (!inBand.length) throw new Error(`The sweep has no frequency inside ${bandGHz[0]} to ${bandGHz[1]} GHz`);
  let under10GHz: [number, number] | null = null;
  if (db[best] <= -10) {
    let lo = best, hi = best;
    while (lo > 0 && db[lo - 1] <= -10) lo--;
    while (hi < db.length - 1 && db[hi + 1] <= -10) hi++;
    under10GHz = [fGHz[lo], fGHz[hi]];
  }
  return { bestGHz: fGHz[best], bestDb: db[best], bandDb: [Math.min(...inBand), Math.max(...inBand)], under10GHz };
}

/** The readings of a solved antenna: bare against 50 ohm (what the solve shows), bare against the chip, and through the
 *  board's parts against the chip, each over the whole sweep. */
export function readingWithParts(chain: ChainPart[], reference: ChipReference | null, fGHz: ArrayLike<number>, zRe: ArrayLike<number>, zIm: ArrayLike<number>, bandGHz: readonly [number, number]) {
  const zs = chipSourceOhm(reference, chain);
  const bare50: number[] = [], bareChip: number[] = [], withParts: number[] = [];
  for (let i = 0; i < fGHz.length; i++) {
    const za: Complex = [zRe[i], zIm[i]];
    bare50.push(reflectionDb(za, [50, 0]));
    bareChip.push(reflectionDb(za, zs));
    withParts.push(reflectionDb(throughChain(chain, za, fGHz[i] * 1e9), zs));
  }
  return {
    chipSourceOhm: zs,
    bareAgainst50: summarize(fGHz, bare50, bandGHz), bareAgainstChip: summarize(fGHz, bareChip, bandGHz), withParts: summarize(fGHz, withParts, bandGHz),
    withPartsDb: withParts,
  };
}
