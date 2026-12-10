/**
 * The bench's screen without a model: the ask is read for what it is about
 * (heat, air, flex, radio) and answered in OpenUI Lang with the same library,
 * so the page works with no key. The page says when this answered.
 */
const SCREENS: Array<{ match: RegExp; program: string }> = [
  {
    match: /ev(e)?rything|all of it|all at once|overview|whole (device|thing|board)|on top|big picture|full picture|summary|all the physics/i,
    program: [
      'root = Bench("Everything at once", "all", [c1, c2, c3, r, n])',
      'c1 = Callout("reg", "Hottest part on the board", ["fan"])',
      'c2 = Callout("antenna", "Patch antenna and its beam", ["retune_antenna"])',
      'c3 = Callout("inlet", "Air comes in here", ["wider_vents"])',
      'r = Readings()',
      'n = NextSteps(["What if I press the case?", "What runs hot?"])',
    ].join('\n'),
  },
  {
    match: /press|prss|bend|flex|stress|strain|thumb|drop|squeez|stiff|sit on|step on|crack|break/i,
    program: [
      'root = Bench("Pressing the case", "flex", [c1, c2, r, n])',
      'c1 = Callout("press", "A thumb pressing the case", ["add_screw", "thicker_board"])',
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
      'n = NextSteps(["What runs hot?", "What if I press the case?"])',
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
  'n = NextSteps(["Where does the air go?", "What if I press the case?"])',
].join('\n');

/**
 * parts: the device's parts, hottest first, when it is not the demo board; the
 * demo's part ids in the canned screens are swapped for the hottest ones, and
 * callouts on parts the board lacks are dropped.
 */
export function composeBenchOffline(ask: string, parts?: Array<{ id: string; label: string }>): string {
  const program = /hot|heat|temp|cool|warm|therm/i.test(ask) ? HEAT : SCREENS.find((s) => s.match.test(ask))?.program ?? HEAT;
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
