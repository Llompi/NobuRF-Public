// Counts the patterns agents copy and spread: silent fallbacks, type escapes, timer hacks, workaround
// comments and helpers defined twice. None is always wrong, so this is a report, not a check: run it
// after a batch of changes and compare the counts with the last run. A count
// that grew is a weed spreading. Usage: npm run weeds [-- --json]
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['src', 'server', 'scripts', 'openclaw'];
const UI_DIRS = /^src\/(workbench|ui|viewer|codesign)\//;

/** Each weed: what it is, why it spreads harm, and a line test. `where` limits it to some paths. */
interface Weed { name: string; why: string; test: RegExp; where?: (path: string) => boolean }

export const WEEDS: Weed[] = [
  { name: 'silent fallback', why: 'an error turns into a missing value with no message (fail fast)', test: /\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*(?:null|undefined|\{\s*\}|\[\s*\]|false)\s*\)|catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*(?:return\s*(?:null|undefined)?\s*;?\s*)?\}/ },
  { name: 'type escape', why: 'switches the type checker off where an agent will copy it', test: /\bas\s+any\b|[\w)\]?]\s*:\s*any\b(?!\s*\()|@ts-ignore|@ts-expect-error|@ts-nocheck|\bas\s+unknown\s+as\b/, where: (path) => !path.endsWith('.py') },
  { name: 'timer in UI code', why: 'a setTimeout or zero-delay wait in the app often papers over an ordering problem', test: /\bsetTimeout\s*\(|\bsetInterval\s*\(/, where: (path) => UI_DIRS.test(path) },
  { name: 'workaround comment', why: 'marks a patch over a cause, which the next change copies', test: /(?:\/\/|\/\*|\*|#)[^\n]*\b(?:hack|fudge|workaround|kludge|magic number|FIXME|XXX)\b/i },
  { name: 'TODO', why: 'left-for-later work that nothing tracks', test: /(?:\/\/|\/\*|\*|#)[ \t]*TODO\b/ },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|mts|mjs|js|py)$/.test(e.name) ? [path] : [];
  });
}

/** Each match of each weed in one file, by the line it starts on. A match may span lines (an empty `catch {\n}`). */
export function weedsIn(path: string, source: string): { weed: string; at: string }[] {
  const lineOf = (index: number) => source.slice(0, index).split('\n').length;
  return WEEDS.filter((weed) => !weed.where || weed.where(path)).flatMap((weed) =>
    [...source.matchAll(new RegExp(weed.test.source, `${weed.test.flags}gm`))].map((m) => ({ weed: weed.name, at: `${path}:${lineOf(m.index!)}` })),
  );
}

/** The text from an opening brace to its match, without comments or whitespace. Braces in strings can confuse it; it is a report. */
function bodyAt(source: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open, i + 1).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/\s+/g, '');
  }
  return null;
}

/**
 * Where a function's body opens, given the index of its parameter list's `(`. Skips the parameters and
 * a return type, including type literals such as `): { a: string } {`.
 */
export function bodyStart(source: string, paren: number): number | null {
  let depth = 0;
  let i = paren;
  for (; i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')' && --depth === 0) break;
  }
  for (i++; i < source.length; i++) {
    const c = source[i];
    if (c === '(' || c === '[' || c === '<') depth++;
    else if (c === ')' || c === ']' || (c === '>' && source[i - 1] !== '=')) depth--;
    else if (c === '{' && depth === 0) {
      const before = source.slice(0, i).trimEnd().at(-1);
      if (before && ':|&,<(='.includes(before)) {
        const literal = bodyAt(source, i);
        if (literal === null) return null;
        let close = i, braces = 0;
        for (; close < source.length; close++) {
          if (source[close] === '{') braces++;
          else if (source[close] === '}' && --braces === 0) break;
        }
        i = close;
      } else return i;
    }
  }
  return null;
}

/** Top-level functions whose name and body appear in more than one file: copies to share as one helper (DRY after the second copy). */
export function duplicateFunctions(files: { path: string; source: string }[]): { name: string; paths: string[] }[] {
  const where = new Map<string, Set<string>>();
  for (const { path, source } of files) {
    for (const m of source.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/gm)) {
      const open = bodyStart(source, m.index + m[0].length - 1);
      const body = open === null ? null : bodyAt(source, open);
      if (!body || body.length < 40) continue;
      // The signature counts too: two functions with one name and body but different types are not one helper.
      const signature = source.slice(m.index, open!).replace(/^(?:export\s+)?(?:async\s+)?/, '').replace(/\s+/g, '');
      const key = `${m[1]}\n${signature}${body}`;
      if (!where.has(key)) where.set(key, new Set());
      where.get(key)!.add(path);
    }
  }
  return [...where].filter(([, paths]) => paths.size > 1).map(([key, paths]) => ({ name: key.split('\n')[0], paths: [...paths].sort() }));
}

function report() {
  const self = relative(ROOT, fileURLToPath(import.meta.url)).replaceAll('\\', '/');
  const files = DIRS.flatMap(sourceFiles).filter((path) => path !== self).map((path) => ({ path, source: readFileSync(join(ROOT, path), 'utf8') }));
  const found = files.flatMap(({ path, source }) => weedsIn(path, source));
  const duplicates = duplicateFunctions(files.filter((f) => /\.(ts|mts|mjs|js)$/.test(f.path)));
  const counts: Record<string, number> = Object.fromEntries([...WEEDS.map((w) => [w.name, found.filter((f) => f.weed === w.name).length]), ['helper defined twice', duplicates.length]]);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ counts, found, duplicates }, null, 2));
    return;
  }
  console.log(`Weeds in ${DIRS.join(', ')} (${files.length} files)\n`);
  console.log('| Weed | Count | Why it matters |\n| --- | --- | --- |');
  for (const w of WEEDS) console.log(`| ${w.name} | ${counts[w.name]} | ${w.why} |`);
  console.log(`| helper defined twice | ${duplicates.length} | two copies drift apart; share one after the second |`);
  for (const w of WEEDS) {
    const lines = found.filter((f) => f.weed === w.name);
    if (lines.length) console.log(`\n${w.name}:\n${lines.map((f) => `  ${relative('.', join(ROOT, f.at))}`).join('\n')}`);
  }
  if (duplicates.length) console.log(`\nhelper defined twice:\n${duplicates.map((d) => `  ${d.name}: ${d.paths.join(', ')}`).join('\n')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) report();
