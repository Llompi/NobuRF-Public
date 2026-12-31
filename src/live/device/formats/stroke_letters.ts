/**
 * Silkscreen lettering: board files keep text as words, a place and a size, and leave the letters to the tool's own
 * single-line font. This is a plain one of the same kind, drawn with the pen width the file gives.
 */
import type { InkBuilder } from './board_ink';

/** Letters drawn on one board at most: a name filled in many times over can ask for any number from a file of a few kilobytes. */
export const MAX_LETTERS = 100_000;

/**
 * Each glyph's strokes on a grid 6 units to a capital's height: digit pairs x y, the baseline at y 2 and a capital's top
 * at 8; '|' lifts the pen. A lone point drawn twice is a dot.
 */
const GLYPHS: Record<string, string> = {
  A: '02 28 42|14 34', B: '02 08 38 47 46 35 05|35 44 43 32 02', C: '47 38 18 07 03 12 32 43', D: '02 08 28 46 44 22 02',
  E: '42 02 08 48|05 35', F: '02 08 48|05 35', G: '47 38 18 07 03 12 32 43 45 25', H: '02 08|42 48|05 45', I: '02 08',
  J: '03 12 22 33 38', K: '02 08|04 48|15 42', L: '08 02 42', M: '02 08 25 48 42', N: '02 08 42 48',
  O: '12 03 07 18 38 47 43 32 12', P: '02 08 38 47 46 35 05', Q: '12 03 07 18 38 47 43 32 12|24 42', R: '02 08 38 47 46 35 05|25 42',
  S: '47 38 18 07 06 15 35 44 43 32 12 03', T: '08 48|28 22', U: '08 03 12 32 43 48', V: '08 22 48', W: '08 12 26 32 48',
  X: '02 48|08 42', Y: '08 25 48|25 22', Z: '08 48 02 42',
  a: '36 32|35 26 16 05 03 12 22 33', b: '08 02|05 16 26 35 33 22 12 03', c: '35 26 16 05 03 12 22 33', d: '38 32|35 26 16 05 03 12 22 33',
  e: '04 34 35 26 16 05 03 12 32', f: '28 17 12|06 26', g: '36 31 20 10|35 26 16 05 03 12 22 33', h: '08 02|05 16 26 35 32', i: '02 06|08 08',
  j: '16 11 00|18 18', k: '08 02|03 36|14 32', l: '08 03 12', m: '02 06|05 16 25 22|25 36 45 42', n: '02 06|05 16 26 35 32',
  o: '12 03 05 16 26 35 33 22 12', p: '06 00|05 16 26 35 33 22 12 03', q: '36 30|35 26 16 05 03 12 22 33', r: '02 06|05 16 26',
  s: '36 16 05 14 24 33 22 02', t: '18 13 22|06 26', u: '06 03 12 22 33|36 32', v: '06 12 26', w: '06 12 24 32 46', x: '02 36|06 32',
  y: '06 12|26 12 00', z: '06 36 02 32',
  0: '12 03 07 18 28 37 33 22 12', 1: '07 18 12|02 22', 2: '07 18 28 37 36 02 32', 3: '08 38 16 26 35 33 22 12 03', 4: '22 28 04 34',
  5: '38 08 05 15 25 34 33 22 12 03', 6: '28 18 06 03 12 22 33 34 25 05', 7: '08 38 12', 8: '15 06 07 18 28 37 36 25 15 04 03 12 22 33 34 25',
  9: '12 22 34 37 28 18 07 06 15 35',
  '.': '02 02', ',': '12 01', ':': '02 02|05 05', ';': '12 01|15 15', '-': '05 35', _: '01 41', '+': '05 45|23 27', '=': '06 36|04 34',
  '/': '01 38', '\\': '08 31', '(': '18 06 04 12', ')': '08 16 14 02', '[': '18 08 02 12', ']': '08 18 12 02', '{': '28 17 16 05 14 13 22',
  '}': '08 17 16 25 14 13 02', '<': '37 05 33', '>': '07 35 03', '*': '27 23|06 44|04 46', '#': '12 18|32 38|04 44|06 46',
  '%': '02 48|08 07 17 18 08|33 32 42 43 33', '&': '42 06 07 18 27 26 04 03 12 22 44', '!': '08 04|02 02', '?': '07 18 28 37 36 25 24|22 22',
  '@': '34 24 15 26 36 33 43 46 37 17 06 03 12 42', "'": '08 06', '"': '08 06|18 16', '`': '08 17', '^': '06 28 46', '~': '04 15 24 35', '|': '08 01',
  $: '47 38 18 07 06 15 35 44 43 32 12 03|29 21', '°': '07 18 27 16 07', µ: '06 00|03 12 22 33|36 32', Ω: '02 12 13 04 07 18 38 47 44 33 32 42',
  '±': '06 46|24 28|03 43', '©': '12 03 07 18 38 47 43 32 12|36 26 15 24 34', '®': '12 03 07 18 38 47 43 32 12|14 16 26 25 15|25 34',
};
/** Characters written another way in some files, by the one drawn for them. */
const SAME_AS: Record<string, string> = { μ: 'µ', Ω: 'Ω', '−': '-', '–': '-', '—': '-', '’': "'", '‘': "'", '“': '"', '”': '"', '\u00a0': ' ' };

const UNITS_PER_CAPITAL = 6, BASELINE_UNIT = 2;
/** Clear width after each glyph, and a space's width, in grid units. */
const LETTER_GAP_UNITS = 2, SPACE_UNITS = 3;
/** One line's baseline to the next's, in capital heights. */
const LINE_SPACING = 1.6;
/** An overbar's height over the baseline, in grid units. */
const OVERBAR_UNIT = 9.4;

interface Glyph { widthUnits: number; strokes: number[][] }
const drawn = new Map<string, Glyph | null>();
function glyphOf(character: string): Glyph | null {
  const known = drawn.get(character);
  if (known !== undefined) return known;
  const source = GLYPHS[character];
  const strokes = source?.split('|').map((stroke) => stroke.split(' ').flatMap((pair) => [Number(pair[0]), Number(pair[1])]));
  const glyph = strokes ? { strokes, widthUnits: Math.max(...strokes.flatMap((points) => points.filter((_, i) => i % 2 === 0))) } : null;
  drawn.set(character, glyph);
  return glyph;
}

export interface Lettering {
  text: string;
  /** The anchor, mm (y up), and the text's turn, counterclockwise. */
  x: number; y: number; angleRad: number;
  /** A capital's height and (for the same letter) width scale, mm, and the pen's width. */
  heightMm: number; widthMm: number; penMm: number;
  /** Where the anchor sits in the text: 0 at its left or baseline, 0.5 in its middle, 1 at its right or top. */
  alongLine: number; upLines: number;
  /** Read from the other side of the board. */
  mirrored?: boolean;
}

/** One line's glyphs with KiCad's overbars taken off: "~{RST}", and "~RST~" before KiCad 6. */
function overbarred(line: string): Array<{ character: string; barred: boolean }> {
  const out: Array<{ character: string; barred: boolean }> = [];
  const plain = (text: string, barred: boolean) => { for (const c of text.normalize('NFD').replace(/\p{M}/gu, '')) out.push({ character: SAME_AS[c] ?? c, barred }); };
  const barredText = /~\{([^}]{0,200})\}|~([^~\s]+)~/g;
  let from = 0;
  for (let m = barredText.exec(line); m; m = barredText.exec(line)) { plain(line.slice(from, m.index), false); plain(m[1] ?? m[2], true); from = m.index + m[0].length; }
  plain(line.slice(from), false);
  return out;
}

/** Draw text into a layer. Returns the characters it has no letter for, which are left as a gap. */
export function drawLettering(ink: InkBuilder, t: Lettering): string[] {
  const missing: string[] = [];
  const lines = t.text.split('\n').map(overbarred);
  const cos = Math.cos(t.angleRad), sin = Math.sin(t.angleRad), across = t.widthMm / UNITS_PER_CAPITAL, up = t.heightMm / UNITS_PER_CAPITAL;
  const blockHeightMm = t.heightMm * (1 + LINE_SPACING * (lines.length - 1));
  lines.forEach((line, row) => {
    const advanceOf = (c: string) => (c === ' ' ? SPACE_UNITS : (glyphOf(c)?.widthUnits ?? UNITS_PER_CAPITAL / 2) + LETTER_GAP_UNITS);
    const lineUnits = line.reduce((sum, { character }) => sum + advanceOf(character), 0) - (line.length ? LETTER_GAP_UNITS : 0);
    const baselineMm = (lines.length - 1 - row) * LINE_SPACING * t.heightMm - t.upLines * blockHeightMm;
    const place = (unitX: number, unitY: number): [number, number] => {
      const alongMm = (unitX - t.alongLine * lineUnits) * across * (t.mirrored ? -1 : 1), upMm = baselineMm + (unitY - BASELINE_UNIT) * up;
      return [t.x + alongMm * cos - upMm * sin, t.y + alongMm * sin + upMm * cos];
    };
    let at = 0;
    line.forEach(({ character, barred }, i) => {
      const glyph = character === ' ' ? null : glyphOf(character);
      if (!glyph && character !== ' ') missing.push(character);
      for (const points of glyph?.strokes ?? []) ink.path(points.flatMap((_, k) => (k % 2 ? [] : place(at + points[k], points[k + 1]))), t.penMm);
      const next = at + advanceOf(character);
      if (barred) ink.path([...place(at, OVERBAR_UNIT), ...place(line[i + 1]?.barred ? next : next - LETTER_GAP_UNITS, OVERBAR_UNIT)], t.penMm);
      at = next;
    });
  });
  return missing;
}
