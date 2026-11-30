/**
 * The maintainer's copy rules as a check, so an agent can't forget them: US spelling, no stock AI words, and no orange
 * for interface text or accents. They cover the prose people read (the site, the docs, AGENTS.md, README.md, the
 * app pages) and the strings in the browser UI code. Code is out of scope: inline code, code blocks, link targets
 * and HTML tags are masked first, so `rasterise` the module name is fine and "rasterise" in a sentence is not.
 * Orange is allowed for data (plot traces, the copper swatch) and only refused where it would color text or an
 * accent. Loosening a rule or adding to ALLOWED needs the maintainer's review.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const UK_SPELLING = new RegExp(
  '\\b(?:\\w*(?:colour|behaviour|favour|neighbour|honour)\\w*' +
    '|\\w*(?:optim|polar|normal|discret|raster|organ|recogn|minim|maxim|initial|visual|parametr|character|summar|serial|real|util|priorit|final|standard|special|general|stabil|custom|author|categor|local|symmetr|linear)is(?:e|ed|es|er|ers|ing|ation|ations)' +
    '|\\w*analys(?:e|ed|ing)|synthesis(?:e|ed|es|ing)' +
    '|\\w*(?:centre|metre|litre|fibre)(?:s|d)?|licence[sd]?|\\w*(?:modell|travell|labell|cancell|signall|channell|tunnell)(?:ed|ing|er|ers)' +
    '|grey\\w*|aluminium|defence|catalogue[sd]?|programmes?|whilst|amongst)\\b',
  'gi',
);

/** Words that read as machine-written copy (Wikipedia, "Signs of AI writing"). Kept short: each must be rare in honest technical prose. */
const AI_WORDS = /\b(?:delv(?:e|es|ed|ing)|seamless(?:ly)?|robust(?:ly|ness)?|showcas(?:e|es|ed|ing)|pivotal|leverag(?:e|es|ed|ing)|tapestry|testament|game[- ]chang(?:er|ing)|cutting[- ]edge|embark(?:s|ed|ing)?|realm|bustling|meticulous(?:ly)?|empower(?:s|ed|ing)?|supercharg(?:e|es|ed|ing)|effortless(?:ly)?)\b/gi;

/** Known exceptions: [path, text on the same line, why]. Every entry needs a reason a reviewer can check. */
const ALLOWED: [string, string, string][] = [
  ['docs/textbook-exam.md', 'Centre', 'scorecard rows printed by scripts/textbook_exam/scorecard.py from frozen exam labels'],
  ['docs/validation.md', 'up to millimetre-wave frequencies', 'the published title of the Kirschning & Jansen paper, quoted as printed'],
  ['src/project/rasterise.ts', "sit on a line merged with a neighbour's", 'a solver warning: fix it in a solver PR, which needs validation evidence'],
  ['src/project/rasterise.ts', 'not the centres of its pads', 'a solver error message: same as above'],
];

const PROSE_ROOT_FILES = ['AGENTS.md', 'README.md', 'CONTRIBUTING.md', 'index.html', 'workbench.html', 'codesign.html', 'race.html', 'selftest.html'];
/** Code whose strings reach people: the app pages, and the solver messages the workbench prints. */
const UI_CODE = ['src/workbench', 'src/ui', 'src/codesign', 'src/viewer', 'src/project', 'src/engine', 'src/main.ts', 'src/race.ts', 'src/selftest.ts'];
const STYLE_DIRS = ['src', 'site', 'docs/flows'];

function walk(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return walk(path, keep);
    return keep(e.name) ? [path] : [];
  });
}

/** Records kept as they were written: outside reviewers' notes and archived self-verify run reports. */
const RECORD_DIRS = /^docs\/(?:reviews|self-verify)\//;

function proseFiles(): string[] {
  const docs = walk('docs', (n) => n.endsWith('.md')).filter((p) => !RECORD_DIRS.test(p));
  return [...PROSE_ROOT_FILES, ...docs, ...walk('site', (n) => /\.(html|md|txt)$/.test(n))];
}

function uiCodeFiles(): string[] {
  return UI_CODE.flatMap((p) => (p.endsWith('.ts') ? [p] : walk(p, (n) => n.endsWith('.ts'))));
}

const blank = (text: string) => text.replace(/[^\n]/g, ' ');

/** The reader-facing text of a file, with code, tags and link targets blanked out. Offsets and line numbers are kept. */
export function readableText(path: string, source: string): string {
  let text = source;
  if (path.endsWith('.md')) {
    text = text
      .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1/gm, blank)
      .replace(/`[^`\n]*`/g, blank)
      .replace(/\]\([^)\n]*\)/g, blank)
      .replace(/^\s*\[[^\]\n]+\]:.*$/gm, blank)
      .replace(/<(code|pre)\b[\s\S]*?<\/\1>/gi, blank)
      .replace(/<[^>\n]*>/g, blank);
  } else if (path.endsWith('.html')) {
    text = text.replace(/<(script|style|code|pre)\b[\s\S]*?<\/\1>/gi, blank).replace(/<[^>]*>/g, blank);
  } else if (path.endsWith('.ts')) {
    // String literals only, minus template holes and import paths; comments and identifiers are code.
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, blank)
      .replace(/(^|\s)\/\/.*$/gm, blank)
      .replace(/^\s*import\b.*$|^\s*export\b[^'"`]*\bfrom\s*['"].*$/gm, blank);
    const strings = code.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [];
    text = strings.map((s) => s.replace(/\$\{[^}]*\}/g, blank)).join('\n');
  }
  return text.replace(/https?:\/\/\S+/g, blank);
}

export function findWords(text: string, pattern: RegExp): { line: number; word: string }[] {
  return [...text.matchAll(pattern)].map((m) => ({ line: text.slice(0, m.index).split('\n').length, word: m[0] }));
}

const lineAt = (text: string, line: number) => text.split('\n')[line - 1] ?? '';

function violations(files: string[], pattern: RegExp): string[] {
  return files.flatMap((path) => {
    const text = readableText(path, readFileSync(join(ROOT, path), 'utf8'));
    return findWords(text, pattern)
      .filter(({ line, word }) => !ALLOWED.some(([p, context]) => p === path && context.includes(word) && lineAt(text, line).includes(context)))
      .map(({ line, word }) => `${path}${path.endsWith('.ts') ? '' : `:${line}`}: ${word}`);
  });
}

/** Hue (degrees), saturation and lightness of an sRGB color, each channel 0 to 255. */
function hsl(r: number, g: number, b: number): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), lightness = (max + min) / 2, chroma = max - min;
  if (chroma === 0) return [0, 0, lightness];
  const saturation = chroma / (1 - Math.abs(2 * lightness - 1));
  const sector = max === rn ? ((gn - bn) / chroma + 6) % 6 : max === gn ? (bn - rn) / chroma + 2 : (rn - gn) / chroma + 4;
  return [sector * 60, saturation, lightness];
}

/** True for the oranges and ambers the maintainer reads as a generic AI-tool accent. Reds, yellows, browns and grays pass. */
export function isOrange(color: string): boolean {
  const named = NAMED_WARM[color.toLowerCase()];
  if (named) return isOrange(named);
  let hue: number, saturation: number, lightness: number;
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color);
  const rgbFn = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  const hslFn = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i.exec(color);
  if (hex) {
    const digits = hex[1].length <= 4 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    [hue, saturation, lightness] = hsl(...([0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number]));
  } else if (rgbFn) [hue, saturation, lightness] = hsl(Number(rgbFn[1]), Number(rgbFn[2]), Number(rgbFn[3]));
  else if (hslFn) [hue, saturation, lightness] = [Number(hslFn[1]) % 360, Number(hslFn[2]) / 100, Number(hslFn[3]) / 100];
  else return false;
  return hue >= 15 && hue <= 50 && saturation >= 0.45 && lightness >= 0.25 && lightness <= 0.8;
}

/** CSS properties that color interface text or accents. Fills, strokes and backgrounds are left to data and materials. */
const TEXT_OR_ACCENT = /^(?:color|caret-color|outline-color|text-decoration-color|accent-color|--[\w-]*(?:accent|text|link|focus|brand|primary|button)[\w-]*)$/i;
const NAMED_WARM: Record<string, string> = { orange: '#ffa500', darkorange: '#ff8c00', coral: '#ff7f50', sandybrown: '#f4a460', goldenrod: '#daa520', chocolate: '#d2691e', peru: '#cd853f', orangered: '#ff4500', tomato: '#ff6347' };
const COLOR_VALUE = new RegExp(`#[0-9a-f]{3,8}\\b|rgba?\\([^)]*\\)|hsla?\\([^)]*\\)|\\b(?:${Object.keys(NAMED_WARM).join('|')})\\b`, 'gi');

/** A declaration's value with `var(--x, fallback)` replaced by every value the same stylesheet gives `--x` (any rule, a few levels deep) and the fallback. Erring wide is fine: it only ever flags. */
function resolveVars(value: string, custom: Map<string, string[]>, depth = 0): string {
  if (depth > 4) return value;
  return value.replace(/var\(\s*(--[\w-]+)\s*(?:,([^)]*))?\)/g, (_, name: string, fallback = '') =>
    [...(custom.get(name) ?? []), fallback].map((v) => resolveVars(v, custom, depth + 1)).join(' '));
}

export function orangeTextDeclarations(css: string): string[] {
  const declarations = [...css.matchAll(/([\w-]+)\s*:\s*([^;{}]+)/g)];
  const custom = new Map<string, string[]>();
  for (const [, property, value] of declarations) if (property.startsWith('--')) custom.set(property, [...(custom.get(property) ?? []), value]);
  return declarations
    .filter(([, property, value]) => TEXT_OR_ACCENT.test(property) && (resolveVars(value, custom).match(COLOR_VALUE) ?? []).some(isOrange))
    .map(([declaration]) => declaration.trim());
}

function styleSheets(): { path: string; css: string }[] {
  const files = STYLE_DIRS.flatMap((dir) => walk(dir, (n) => /\.(css|html)$/.test(n)));
  return [...files, ...PROSE_ROOT_FILES.filter((f) => f.endsWith('.html'))].map((path) => {
    const source = readFileSync(join(ROOT, path), 'utf8');
    const css = path.endsWith('.css') ? source : [...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>|style="([^"]*)"/gi)].map((m) => m[1] ?? m[2]).join('\n');
    return { path, css };
  });
}

describe('copy rules', () => {
  it('masks code, tags and links before matching', () => {
    const md = 'Run `rasterise` first.\n```\ncolour = 1\n```\nSee [the code](../src/project/rasterise.ts).\nThe colour map.';
    expect(findWords(readableText('x.md', md), UK_SPELLING)).toEqual([{ line: 6, word: 'colour' }]);
    expect(findWords(readableText('x.html', '<code>optimise</code><p class="colour">Optimise it</p>'), UK_SPELLING).map((w) => w.word)).toEqual(['Optimise']);
    expect(findWords(readableText('x.ts', "import { a } from '../project/rasterise';\nconst behaviour = `centre ${behaviour}`;"), UK_SPELLING).map((w) => w.word)).toEqual(['centre']);
    expect(findWords(readableText('x.ts', "// it's the neighbour's\nexport const L = 'Colour';\nexport { b } from './rasterise';"), UK_SPELLING).map((w) => w.word)).toEqual(['Colour']);
    expect(findWords(readableText('x.md', '~~~\ncolour\n~~~\n[ref]: ../rasterise.ts\n<code>optimise</code> greyscale'), UK_SPELLING).map((w) => w.word)).toEqual(['greyscale']);
    expect(findWords(readableText('x.md', '1. Step\n\n   ```sh\n   colour --x\n   ```\nDone.'), UK_SPELLING)).toEqual([]);
  });

  it('knows US spelling from UK spelling', () => {
    const uk = 'colour behaviour optimised polarisation analysed centre millimetres modelled cancelled labelled relabelling realised greyscale grey licence aluminium whilst';
    const us = 'color behavior optimized polarization analyzed analyses center millimeters modeled canceled cancellation labeled gray license aluminum while analysis characteristic optimism parameters organism promise realism';
    expect(findWords(uk, UK_SPELLING)).toHaveLength(uk.split(' ').length);
    expect(findWords(us, UK_SPELLING)).toEqual([]);
  });

  it('tells orange from the other warm colors', () => {
    for (const c of ['#f2a33a', '#f0894f', '#ea580c', '#ff8c00cc', 'orange', 'darkorange', 'coral', 'rgb(249, 115, 22)', 'hsl(30 90% 55%)']) expect(isOrange(c), c).toBe(true);
    for (const c of ['#ec6b62', '#62cde8', '#f5e050', '#7a5a3a', '#9ba3af', '#ffffff']) expect(isOrange(c), c).toBe(false);
    expect(orangeTextDeclarations('a { color: #f2a33a; } .trace { stroke: #f2a33a; --trace-1: #f2a33a; --accent: #ea580c }')).toEqual(['color: #f2a33a', '--accent: #ea580c']);
    expect(orangeTextDeclarations(':root { --slow: #e3a33b } .n { --group-color: var(--slow) } .n h3 { color: var(--group-color) }')).toEqual(['color: var(--group-color)']);
    expect(orangeTextDeclarations('a { color: var(--unset, #f97316) }')).toEqual(['color: var(--unset, #f97316)']);
  });

  it('uses US spelling in prose and UI strings', () => {
    expect(violations([...proseFiles(), ...uiCodeFiles()], UK_SPELLING)).toEqual([]);
  });

  it('keeps stock AI words out of prose and UI strings', () => {
    expect(violations([...proseFiles(), ...uiCodeFiles()], AI_WORDS)).toEqual([]);
  });

  it('never uses orange for interface text or accents', () => {
    const found = styleSheets().flatMap(({ path, css }) => orangeTextDeclarations(css).map((d) => `${path}: ${d}`));
    expect(found).toEqual([]);
  });
});
