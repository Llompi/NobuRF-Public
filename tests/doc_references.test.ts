/**
 * The docs agents and people follow must name things that exist: every repository path in backticks, every
 * relative Markdown link and every `npm run <script>`. A doc that points at a renamed file or a removed
 * script sends the next agent down a dead end, and prose review missed these (the gardener's "docs against
 * code" step). Records kept as written (outside reviews, run reports, launch drafts) are not checked.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const RECORDS = /^(docs\/(reviews|self-verify|textbook-exam|validation|benchmarks)\/|launch\/|validation\/.*results|scripts\/gemini_review\/plans\/|evals\/)/;
const TOP_DIRS = ['src', 'scripts', 'tests', 'docs', 'examples', 'bench', 'site', 'server', 'openclaw', 'validation', 'evals', '.claude', '.github'];

function markdownFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.git' || e.name === 'dist' || e.name === 'dist-site' ? [] : markdownFiles(path);
    return e.name.endsWith('.md') ? [path] : [];
  });
}

const docs = markdownFiles('').filter((p) => !RECORDS.test(p));
const scripts = new Set(Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts));

/** A backtick span that names a repository file or folder, not a pattern, placeholder or example output. */
function repoPath(span: string): string | null {
  const path = span.replace(/^\.\//, '').replace(/[:#].*$/, '').replace(/\/$/, '');
  if (!/^[\w./-]+$/.test(path) || !TOP_DIRS.some((d) => path === d || path.startsWith(`${d}/`))) return null;
  if (/[*]|\.\.\.|<|>/.test(span)) return null;
  if (/\.results$/.test(path)) return null; // the folder `noburf solve` writes next to a project

  return path;
}

/** A path names something real when it exists from the root or from the doc's folder, or is a generated output git ignores. */
function exists(doc: string, path: string): boolean {
  if (existsSync(join(ROOT, path)) || existsSync(join(ROOT, dirname(doc), path))) return true;
  return [path, `${path}/`].some((p) => spawnSync('git', ['check-ignore', '-q', '--no-index', p], { cwd: ROOT }).status === 0);
}

interface Dangling { doc: string; line: number; ref: string }

function danglingReferences(doc: string, text = readFileSync(join(ROOT, doc), 'utf8')): Dangling[] {
  const found: Dangling[] = [];
  let fenced = false;
  for (const [n, line] of text.split('\n').entries()) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) {
      for (const [, script] of line.matchAll(/\bnpm run (?:-s )?([\w:-]+)/g)) {
        if (!scripts.has(script)) found.push({ doc, line: n + 1, ref: `npm run ${script}` });
      }
      continue;
    }
    for (const [, span] of line.matchAll(/`([^`\n]+)`/g)) {
      const path = repoPath(span);
      if (path && !exists(doc, path)) found.push({ doc, line: n + 1, ref: span });
      for (const [, script] of span.matchAll(/\bnpm run (?:-s )?([\w:-]+)/g)) {
        if (!scripts.has(script)) found.push({ doc, line: n + 1, ref: `npm run ${script}` });
      }
    }
    for (const [, target] of line.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      const file = decodeURIComponent(target.replace(/#.*$/, ''));
      if (!existsSync(resolve(ROOT, dirname(doc), file))) found.push({ doc, line: n + 1, ref: target });
    }
  }
  return found;
}

describe('docs name things that exist', () => {
  it('finds the docs it checks', () => {
    expect(docs).toEqual(expect.arrayContaining(['AGENTS.md', 'README.md', 'docs/project-file.md']));
  });

  it('every path in backticks, relative link and npm script in a doc exists', () => {
    const dangling = docs.flatMap((doc) => danglingReferences(doc)).map((d) => `${d.doc}:${d.line} ${d.ref}`);
    expect(dangling).toEqual([]);
  });

  it('catches a renamed file, a broken link and a removed script, and lets patterns and outputs pass', () => {
    const text = [
      'See `src/project/schema.ts`, `src/project/schema_old.ts` and [the guide](workbench-guide.md).',
      'Run `npm run noburf -- solve` or `npm run race`; files match `src/*.ts`; results go to `examples/patch-5g8.results/`.',
      'The figures are in `validation/data/` and [the report](validation.md#section).',
      '```bash', 'npm run selfverify -- --gone', 'npm run rehearse', '```',
    ].join('\n');
    expect(danglingReferences('docs/x.md', text).map((d) => `${d.line} ${d.ref}`)).toEqual([
      '1 src/project/schema_old.ts', '1 workbench-guide.md', '2 npm run race', '6 npm run rehearse',
    ]);
  });
});
