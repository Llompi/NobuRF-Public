import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Every module path a TypeScript file imports or re-exports from. */
function importsOf(text: string): string[] {
  return [...text.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
}

describe('module boundaries', () => {
  it('src/fem imports only itself and src/project, so the 2D solver runs in node, a worker or the page alike', () => {
    const dir = join(__dirname, '..', 'src', 'fem');
    const offending = readdirSync(dir).filter((f) => f.endsWith('.ts')).flatMap((file) =>
      importsOf(readFileSync(join(dir, file), 'utf8')).filter((path) => !/^\.\/[^/]+$/.test(path) && !/^\.\.\/project\/[^/]+$/.test(path)).map((path) => `${file}: ${path}`));
    expect(offending).toEqual([]);
  });
});
