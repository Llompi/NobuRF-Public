/**
 * The bench's screen without a model: the ask is read for what it is about
 * (heat, air, flex, radio) and answered in OpenUI Lang with the same library,
 * so the page works with no key. The page says when this answered.
 */
import { antennaShownAsCopper, type Device } from './device';
import { pourMatters } from './pour';
const SCREENS: Array<{ match: RegExp; program: string }> = [
  {
    match: /ev(e)?rything|all of it|all at once|overview|whole (device|thing|board)|on top|big picture|full picture|summary|all the physics/i,
    program: [
      'root = Bench("Everything at once", "all", [c1, c2, c3, r, n])',
      'c1 = Callout("reg", "Hottest part on the board", ["fan"])',
      'c2 = Callout("antenna", "Patch antenna and the field near it", ["retune_antenna"])',
      'c3 = Callout("inlet", "Air comes in here", ["wider_vents"])',
      'r = Readings()',
      'n = NextSteps(["What if I press the board?", "What runs hot?"])',
    ].join('\n'),
  },
  {
    match: /usb cable|plugged in|plug in/i,
    program: [
      'root = Bench("A cable bends the board", "flex", [c1, c2, r])',
      'c1 = Callout("press", "The cable pushes here", ["add_screw", "thicker_board"])',
      'c2 = Callout("antenna", "Etched on the same board", ["retune_antenna"])',
      'r = Readings()',
    ].join('\n'),
  },
  {
    match: /press|prss|bend|flex|stress|strain|thumb|drop|squeez|stiff|sit on|step on|crack|break/i,
    program: [
      'root = Bench("Thumb bends the board", "flex", [c1, c2, r, n])',
      'c1 = Callout("press", "A thumb pressing the board", ["add_screw", "thicker_board"])',
      'c2 = Callout("antenna", "Etched on the same board", ["retune_antenna"])',
      'r = Readings()',
      'n = NextSteps(["What runs hot?", "Is the antenna still in band?"])',
    ].join('\n'),
  },
  {
    match: /air|flow|vent|fan|breath|stream|breeze|draft|draught/i,
    program: [
      'root = Bench("Air through the case", "air", [c1, c2, r, n])',
      'c1 = Callout("inlet", "Air comes in here", ["wider_vents", "fan"])',
      'c2 = Callout("bat", "The battery blocks the stream")',
      'r = Readings()',
      'n = NextSteps(["What runs hot?", "What if I press the board?"])',
    ].join('\n'),
  },
  {
    match: /antenna|radio|range|signal|tune|band|wifi|wi-fi|bluetooth|ghz|reception|connect|transmit|\brf\b|match/i,
    program: [
      'root = Bench("The antenna", "radio", [c1, r, f, n])',
      'c1 = Callout("antenna", "Patch antenna for 2.4 GHz", ["retune_antenna"])',
      'r = Readings()',
      'f = FullSolve()',
      'n = NextSteps(["What if I use a thicker board?", "What runs hot?"])',
    ].join('\n'),
  },
];

const HEAT = [
  'root = Bench("What runs hot", "heat", [c1, c2, r, n])',
  'c1 = Callout("reg", "Hottest part on the board", ["fan", "copper_pour"])',
  'c2 = Callout("mcu", "The radio chip warms its neighbor")',
  'r = Readings()',
  'n = NextSteps(["Where does the air go?", "What if I press the board?"])',
].join('\n');

/** The view the gesture was made in: the line gestureAsk adds ("I am looking at the heat view"). */
const VIEW = /I am looking at the (radio|heat|air|flex) view/;
export const viewOf = (ask: string): string | null => VIEW.exec(ask)?.[1] ?? null;

/** The lens a tap was made in, read back from the words gestureAsk put after the part (see ABOUT in gestures.ts), when the view line is missing. */
const TAP_LENS: Array<[RegExp, string]> = [[/how hot does it run/, 'heat'], [/is the air reaching it/, 'air'], [/how much does it strain/, 'flex'], [/does it affect the antenna/, 'radio']];

/** What a part is called on screen: its kind, so the words still fit after a swap. */
const KIND_NAME: Record<string, string> = { chip: 'Radio chip', regulator: 'Regulator', battery: 'Battery', connector: 'Connector' };

/** A tap on a part: a callout on it and the card about it, in the lens the tap was made in. The antenna has its own screens. */
function partScreen(ask: string, parts?: Array<{ id: string; kind?: string }>): string | null {
  const m = /^Tell me about ([A-Za-z0-9_-]+) \(([^)]*)\)/.exec(ask);
  if (!m || m[1] === 'antenna' || (parts && !parts.some((p) => p.id === m[1]))) return null;
  const lens = viewOf(ask) ?? TAP_LENS.find(([re]) => re.test(ask))?.[1] ?? 'all';
  const kind = parts?.find((p) => p.id === m[1])?.kind;
  const name = (kind && KIND_NAME[kind]) || m[2].replace(/["\\]/g, '').slice(0, 40);
  const low = name.toLowerCase();
  const title = ({ heat: `How hot the ${low} runs`, air: `Air around the ${low}`, flex: `Strain under the ${low}`, radio: `The ${low} and the signal` } as Record<string, string>)[lens] ?? `What the ${low} does`;
  return [`root = Bench("${title.replace(/"/g, '')}", "${lens}", [c1, i])`, `c1 = Callout("${m[1]}", "${name}")`, `i = PartInfo("${m[1]}")`].join('\n');
}

/** A tap on a vent: the air through it, in the lens it was made in (Air when there is none). */
function ventScreen(ask: string): string | null {
  const m = /^Tell me about the (inlet|outlet) vent/.exec(ask);
  if (!m) return null;
  const lens = viewOf(ask) ?? 'air';
  const [title, text] = m[1] === 'inlet' ? ['Where air gets in', 'Air comes in here'] : ['Where air leaves', 'Warm air leaves here'];
  return [`root = Bench("${title}", "${lens}", [c1, r])`, `c1 = Callout("${m[1]}", "${text}", ["wider_vents", "fan"])`, 'r = Readings()'].join('\n');
}

/** The antenna tapped in Heat, Air or Flex: what that view sees at the patch (Radio and All keep the radio screen). */
const ANTENNA_IN: Record<string, { title: string; text: string }> = {
  heat: { title: 'Heat by the antenna', text: 'Warmth reaching the patch' },
  air: { title: 'Air past the antenna', text: 'Air over the patch' },
  flex: { title: 'Bend under the antenna', text: 'Bends with the board' },
};
function antennaScreen(ask: string): string | null {
  if (!/^Tell me about antenna \(/.test(ask)) return null;
  const a = ANTENNA_IN[viewOf(ask) ?? ''];
  if (!a) return null;
  return [`root = Bench("${a.title}", "${viewOf(ask)}", [c1, r])`, `c1 = Callout("antenna", "${a.text}")`, 'r = Readings()'].join('\n');
}

/** A press made in Radio, Heat or Air stays in that view: the bend's effect on what it shows (Flex and All keep the bend screen). */
const PRESS_IN: Record<string, string> = {
  radio: [
    'root = Bench("Bend and the antenna", "radio", [c1, c2, r])',
    'c1 = Callout("antenna", "Etched on the bent board")',
    'c2 = Callout("press", "A thumb pressing the board", ["add_screw"])',
    'r = Readings()',
  ].join('\n'),
  heat: [
    'root = Bench("A press barely warms", "heat", [c1, c2, r])',
    'c1 = Callout("press", "The bend shows in Flex")',
    'c2 = Callout("reg", "Hottest part on the board", ["fan"])',
    'r = Readings()',
  ].join('\n'),
  air: [
    'root = Bench("A press barely moves air", "air", [c1, c2, r])',
    'c1 = Callout("press", "The bend shows in Flex")',
    'c2 = Callout("inlet", "Air comes in here", ["wider_vents"])',
    'r = Readings()',
  ].join('\n'),
};

/** Put the screen in the view the gesture was made in. */
const inView = (program: string, view: string | null) => (view ? program.replace(/^(root = Bench\("[^"]*", )"\w+"/m, `$1"${view}"`) : program);

/**
 * A radio (or everything) screen on a board whose copper pour pulls the antenna well into its margin points at the
 * pour too: its callout reads the gap and the pull, and offers to pull the copper back. Near copper is common and
 * often fine, so this comes up only past the pourMatters line.
 */
function withPour(program: string, d?: Device): string {
  if (!d || !pourMatters(d) || !/^root = Bench\("[^"]*", "(radio|all)"/m.test(program)) return program;
  return program
    .replace(/^(root = Bench\("[^"]*", "\w+", \[)/m, '$1cp, ')
    .replace(/^(root = .*)$/m, '$1\ncp = Callout("pour", "Copper close to antenna", ["pour_back"])');
}

/** On a board whose own antenna is shown as its copper, a callout on the antenna says so: there is no patch to describe or retune. */
function withOwnCopper(program: string, d?: Device): string {
  const copper = d && antennaShownAsCopper(d);
  return copper ? program.replace(/Callout\("antenna", [^\n]*\)$/m, `Callout("antenna", "${copper.ref}, in the board's own copper")`) : program;
}

/**
 * parts: the device's parts, hottest first, when it is not the demo board; the
 * demo's part ids in the canned screens are swapped for the hottest ones, and
 * callouts on parts the board lacks are dropped. A gesture made in Radio, Heat,
 * Air or Flex gets a screen in that view. d: the device now, so a radio screen
 * can point at a copper pour that pulls the antenna well down.
 */
export function composeBenchOffline(ask: string, parts?: Array<{ id: string; label: string; kind?: string }>, d?: Device): string {
  const about = partScreen(ask, parts) ?? ventScreen(ask) ?? antennaScreen(ask);
  if (about) return withOwnCopper(about, d);
  const view = viewOf(ask);
  const pressed = /^I just pressed the board/.test(ask) && view ? PRESS_IN[view] : undefined;
  const program = withOwnCopper(withPour(inView(pressed ?? (/hot|heat|temp|cool|warm|therm/i.test(ask) ? HEAT : SCREENS.find((s) => s.match.test(ask))?.program ?? HEAT), view), d), d);
  if (!parts || ['reg', 'mcu', 'bat'].every((id) => parts.some((p) => p.id === id))) return program;
  // On another board the canned words would be wrong, so a swapped callout says which part it is.
  const swap: Record<string, { id: string; label: string } | undefined> = { reg: parts[0], mcu: parts[1], bat: parts[2] };
  const lines = program.split('\n').map((l) => l.replace(/Callout\("(reg|mcu|bat)", "[^"]*"/, (m, id) => {
    const p = swap[id];
    return p ? `Callout("${p.id}", "${(id === 'reg' ? `Hottest: ${p.label}` : p.label).replace(/"/g, '')}"` : m;
  }));
  const dropped = lines.filter((l) => /Callout\("(reg|mcu|bat)"/.test(l)).map((l) => l.split(' = ')[0]);
  return lines.filter((l) => !dropped.includes(l.split(' = ')[0]))
    .map((l) => (l.startsWith('root =') ? dropped.reduce((r, n) => r.replace(new RegExp(`\\b${n}, `), ''), l) : l))
    .join('\n');
}
