/**
 * Gestures are the questions. Pressing the board, dropping a part somewhere
 * new or tapping a part ends in a Gesture; the bench turns it into a plain
 * ask (gestureAsk) for the model, which answers by composing the cards, so
 * nobody has to type. The words also show on screen as a caption, so a
 * viewer can read what the hand just asked.
 */
import { antennaName, type Device } from './device';
import { focusLens } from './lens_read';

export type Gesture =
  | { kind: 'press'; xMm: number; yMm: number; newtons: number }
  /** A USB cable plugged into the port, pushing down on the connector. */
  | { kind: 'plug'; id: string; newtons: number }
  | { kind: 'drag'; id: string; fromMm: [number, number]; toMm: [number, number] }
  | { kind: 'tap'; id: string }
  /** The ground pour's inner edge dragged toward or away from the patch: its gap before and after, mm. */
  | { kind: 'pour'; fromGapMm: number; toGapMm: number }
  | { kind: 'reroute'; id: string; fromLenMm: number; toLenMm: number; /** Peak strain on the trace before and after, µε (only under a press). */ fromStrainMicro?: number; toStrainMicro?: number };

const listeners = new Set<(g: Gesture) => void>();
const sayers = new Set<(text: string) => void>();

export const gestures = {
  on(fn: (g: Gesture) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  emit(g: Gesture) { for (const l of listeners) l(g); },
  /** A change made from a menu or key that asks nothing: the bench only shows the words. */
  onSay(fn: (text: string) => void) { sayers.add(fn); return () => { sayers.delete(fn); }; },
  say(text: string) { for (const l of sayers) l(text); },
};

const mm = (v: number) => Math.round(v);
/** "Battery to regulator" reads "battery to regulator" mid-sentence; "USB power in" keeps its capitals. */
export const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** Where on the board a point is, in words ("near the middle", "by the left edge"). */
export function whereOnBoard(d: Device, x: number, y: number): string {
  const u = x / d.board.lengthMm, v = y / d.board.widthMm;
  if (Math.abs(u - 0.5) < 0.18 && Math.abs(v - 0.5) < 0.22) return 'near the middle';
  const side = (Math.abs(u - 0.5) >= Math.abs(v - 0.5))
    ? (u < 0.5 ? 'left' : 'right')
    : (v < 0.5 ? 'front' : 'back');
  const nearest = [...d.parts].sort((a, b) => Math.hypot(a.xMm + a.wMm / 2 - x, a.yMm + a.dMm / 2 - y) - Math.hypot(b.xMm + b.wMm / 2 - x, b.yMm + b.dMm / 2 - y))[0];
  const close = nearest && Math.hypot(nearest.xMm + nearest.wMm / 2 - x, nearest.yMm + nearest.dMm / 2 - y) < Math.max(nearest.wMm, nearest.dMm);
  return close ? `by the ${nearest.label.toLowerCase()}` : `toward the ${side} edge`;
}

/** The farthest a dragged pour edge can be pulled back from the patch, mm. */
export const POUR_GAP_MAX_MM = 15;

/**
 * How far a board point sits out from the patch outline, mm, measured the way the pour's edge is drawn: along a
 * side it is the distance to that side, off a corner the larger of the two. Inside the patch it goes negative.
 * The pour's inner edge is every point exactly its gap out.
 */
export function outFromPatchMm(d: Device, x: number, y: number): number {
  const a = d.antenna;
  const dx = Math.max(a.xMm - x, x - (a.xMm + a.lMm)), dy = Math.max(a.yMm - y, y - (a.yMm + a.wMm));
  return dx > 0 || dy > 0 ? Math.max(dx, dy, 0) : Math.max(dx, dy);
}

/** Whether a board point is on the pour's inner edge, within tolMm: that edge is the handle that sets the gap. */
export function onPourEdge(d: Device, x: number, y: number, tolMm = 1): boolean {
  const g = d.antennaPour?.gapMm;
  if (g === undefined || g === null || d.hasAntenna === false) return false;
  return Math.abs(outFromPatchMm(d, x, y) - Math.max(0, g)) <= tolMm;
}

/**
 * The gap a pour-edge drag sets with the pointer at (x, y): how far out from the patch the pointer is, less how far
 * off the edge it was when grabbed (so the edge does not jump to the pointer), held to 0.1..POUR_GAP_MAX_MM (touching copper is not a gap) and
 * rounded to 0.1 mm.
 */
export function pourGapForDrag(d: Device, x: number, y: number, grabOffsetMm = 0): number {
  const g = Math.min(POUR_GAP_MAX_MM, Math.max(0.1, outFromPatchMm(d, x, y) - grabOffsetMm));
  return Math.round(g * 10) / 10;
}

/** The lens a gesture was made in: it says what the person is looking for. */
export type GestureLens = 'all' | 'radio' | 'heat' | 'air' | 'flex';

/** What a part or trace change should be checked for, by lens. */
const LOOKING_FOR: Record<GestureLens, string> = {
  all: 'What did that change: how hot things run, the air, the bend and the antenna?',
  heat: 'How hot does it run now, and what is the cheapest way to cool it?',
  air: 'How does the air get around it now, and does it still reach the parts that need it?',
  flex: 'Is it in a high-strain spot now if the board is pressed?',
  radio: 'Is the antenna still in band with it there?',
};
const ABOUT: Record<GestureLens, string> = {
  all: 'what limits it right now, and what is the cheapest fix?',
  heat: 'how hot does it run, what heats it, and what cools it cheapest?',
  air: 'is the air reaching it, and what would bring more?',
  flex: 'how much does it strain when the board is pressed, and what would stiffen it?',
  radio: 'does it affect the antenna, and how far is the antenna from the band center?',
};

/** The antenna in each lens: the band in Radio (and All), else what that lens looks for at the patch. */
const ABOUT_ANTENNA: Record<GestureLens, string> = {
  all: ABOUT.radio,
  radio: ABOUT.radio,
  heat: 'does it warm up from the hot parts near it, and would that heat shift its tuning?',
  air: 'how does the air pass over it, and does anything near it block the stream?',
  flex: 'does bending the board under a press detune it, and how much does it strain?',
};
/** A vent in each lens. */
const ABOUT_VENT: Record<GestureLens, string> = {
  all: 'how much air comes through it, and what would bring more?',
  air: 'how much air comes through it, where does that air go, and what would bring more?',
  heat: 'does the air through it cool the hot parts, and would a wider vent or a fan help?',
  flex: 'does it matter when the board is pressed? It sits in the case wall, not on the board.',
  radio: 'does it matter for the antenna?',
};
/** A press in each lens: Flex (and All) asks about the bend; elsewhere, whether the bend matters for what the lens shows. */
const PRESS: Record<GestureLens, string> = {
  all: 'What does that bend, and does it break anything else?',
  flex: 'What does that bend, and does it break anything else?',
  radio: 'Does the bend pull the antenna off its tune, and how far?',
  heat: 'Does the press matter for how hot things run? If it barely does, say so, show the bend in the readings, and point to Flex for the bend itself.',
  air: 'Does the press matter for the air through the case? If it barely does, say so, show the bend in the readings, and point to Flex for the bend itself.',
};

export const VENT_NAME: Record<string, string> = { inlet: 'Inlet vent', outlet: 'Outlet vent' };

/** The line that tells the model which view the person is in, so its screen answers in that view. */
export const viewLine = (lens: GestureLens) => (lens === 'all' ? '' : ` I am looking at the ${lens} view: answer in it.`);

/**
 * The ask a gesture stands for: what the hand did, in the lens it was done in,
 * then the question that lens raises. The same drag means "cooler?" in Heat
 * and "still in band?" in Radio. In a lens that looks for one thing the ask
 * also says which view it was made in, so the answer stays in that view.
 */
export function gestureAsk(g: Gesture, d: Device, lensIn: string = 'all'): { caption: string; ask: string } {
  // A pour by the patch matters only to the antenna, so its drag is answered in the Radio view whichever is on show.
  const lens: GestureLens = g.kind === 'pour' ? 'radio' : focusLens(lensIn) ?? 'all';
  const { caption, ask } = askFor(g, d, lens);
  // In the plain Device view a tap asks what the thing is and does, in words anyone gets.
  if (lensIn === 'device' && g.kind === 'tap') return { caption, ask: `${ask.split(':')[0]}: what is it, what does it do in this device, and which view shows what matters about it?` };
  return { caption, ask: ask + viewLine(lens) };
}

function askFor(g: Gesture, d: Device, lens: GestureLens): { caption: string; ask: string } {
  if (g.kind === 'press') {
    const where = whereOnBoard(d, g.xMm, g.yMm);
    return {
      caption: `Pressed the board ${where}, ${mm(g.newtons)} N`,
      ask: `I just pressed the board ${where}, at (${mm(g.xMm)}, ${mm(g.yMm)}) mm with ${mm(g.newtons)} N. ${PRESS[lens]}`,
    };
  }
  if (g.kind === 'plug') {
    const why = lens === 'radio' ? 'Does that push pull the antenna off its tune?'
      : lens === 'heat' || lens === 'air' ? 'Does that push matter here? If it barely does, say so and point to Flex for the bend.'
      : 'What does that bend by the connector, and which holds it better: a screw by the connector or a thicker board?';
    return {
      caption: `Plugged in a USB cable: it pushes the port, ${mm(g.newtons)} N`,
      ask: `A USB cable was just plugged into the ${g.id} connector and pushes down on it with ${mm(g.newtons)} N. ${why}`,
    };
  }
  if (g.kind === 'reroute') {
    const t = d.traces?.find((x) => x.id === g.id);
    const name = t ? t.label : g.id;
    const why = lens === 'flex' ? 'Is it out of the strain now, and what is the peak strain on it?'
      : lens === 'radio' ? 'Does the new route matter for the antenna?'
      : lens === 'air' ? 'Does that change anything for the air?'
      : 'Do the parts at its ends run cooler or hotter now, and is there a better route?';
    // Measured, not guessed: a longer route can still strain less once it leaves the bend.
    const strain = d.press && g.fromStrainMicro != null && g.toStrainMicro != null
      ? ` Measured peak strain on it: ${Math.round(g.fromStrainMicro)} µε before, ${Math.round(g.toStrainMicro)} µε now.` : '';
    return {
      caption: `Rerouted ${lowerFirst(name)} (${mm(g.fromLenMm)} to ${mm(g.toLenMm)} mm)`,
      ask: `I just rerouted the trace ${g.id} (${name}) by hand: it was ${mm(g.fromLenMm)} mm long, now ${mm(g.toLenMm)} mm.${strain} ${why}`,
    };
  }
  if (g.kind === 'pour') {
    const gap = (v: number) => v.toFixed(1);
    return {
      caption: `Moved the pour edge: gap ${gap(g.fromGapMm)} to ${gap(g.toGapMm)} mm`,
      ask: `I just dragged the ground pour beside the patch antenna from ${gap(g.fromGapMm)} mm to ${gap(g.toGapMm)} mm from the patch. How far does that pull the antenna's tuning, and is it still in band?`,
    };
  }
  if (g.kind === 'tap' && VENT_NAME[g.id]) {
    return { caption: `Picked the ${VENT_NAME[g.id].toLowerCase()}`, ask: `Tell me about the ${g.id} vent: ${ABOUT_VENT[lens]}` };
  }
  const p = d.parts.find((x) => x.id === g.id);
  const name = p ? p.label : g.id === 'antenna' ? antennaName(d) : d.traces?.find((x) => x.id === g.id)?.label ?? g.id;
  if (g.kind === 'drag') {
    const moved = Math.hypot(g.toMm[0] - g.fromMm[0], g.toMm[1] - g.fromMm[1]);
    return {
      caption: `Moved the ${name.toLowerCase()} ${mm(moved)} mm`,
      ask: `I just moved ${g.id} (${name}) from (${mm(g.fromMm[0])}, ${mm(g.fromMm[1])}) to (${mm(g.toMm[0])}, ${mm(g.toMm[1])}) mm. ${LOOKING_FOR[lens]}`,
    };
  }
  return {
    caption: `Picked the ${lowerFirst(name)}`,
    ask: `Tell me about ${g.id} (${name}): ${g.id === 'antenna' ? ABOUT_ANTENNA[lens] : ABOUT[lens]}`,
  };
}
