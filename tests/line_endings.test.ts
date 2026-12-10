/**
 * Windows clones default to core.autocrlf=true, which writes CRLF into text files on checkout. Files
 * checked by SHA-256 (validation/fem/MANIFEST.json, the pinned openEMS rules, hashed site assets) then
 * stop matching on that machine only. .gitattributes pins `* text=auto eol=lf`, so every OS checks out
 * the committed bytes; a file committed with CRLF is either renormalized or marked `-text` there, by name.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');

/** `git ls-files --eol`: index line ending (i/lf, i/crlf, i/mixed, i/-text for binary, i/none) and attributes, per file. */
function eolInfo(): { index: string; attr: string; path: string }[] {
  return execFileSync('git', ['ls-files', '--eol', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [info, path] = line.split('\t');
      const [index, , ...attr] = info.trim().split(/\s+/);
      return { index, attr: attr.join(' '), path };
    });
}

describe('line endings', () => {
  it('.gitattributes checks text out with LF on every OS', () => {
    const lines = readFileSync(resolve(ROOT, '.gitattributes'), 'utf8').split(/\r?\n/).map((l) => l.trim());
    expect(lines).toContain('* text=auto eol=lf');
  });

  it('every text file is committed with LF, or marked -text to keep its bytes', () => {
    const files = eolInfo();
    expect(files.length).toBeGreaterThan(100);
    const converted = files.filter((f) => (f.index === 'i/crlf' || f.index === 'i/mixed') && !f.attr.includes('-text'));
    expect(converted.map((f) => `${f.path} (${f.index})`)).toEqual([]);
  });

  it('every file checks out as LF text or as its committed bytes', () => {
    // An allow-list of what `git ls-files --eol` can print. A later `*.json eol=crlf` writes CRLF on every
    // OS, and a rule that unsets eol (`-eol`, `!eol`, `eol=native`) falls back to core.autocrlf, which is
    // CRLF on Windows. Both would pass the tests above, which read the committed bytes.
    const ok = new Set(['attr/-text', 'attr/text eol=lf', 'attr/text=auto eol=lf']);
    const others = eolInfo().filter((f) => !ok.has(f.attr));
    expect(others.map((f) => `${f.path} (${f.attr})`)).toEqual([]);
  });

  it('files pinned by hash keep their bytes on checkout', () => {
    const pinned = ['validation/fem/MANIFEST.json', 'validation/openems/refset/rules.py'];
    const byPath = new Map(eolInfo().map((f) => [f.path, f]));
    for (const path of pinned) {
      const f = byPath.get(path);
      expect(f, path).toBeDefined();
      expect(f!.index === 'i/lf' || f!.attr.includes('-text'), `${path}: ${f!.index} ${f!.attr}`).toBe(true);
    }
  });
});
