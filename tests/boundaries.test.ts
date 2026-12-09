/**
 * Which parts of src/ may import which. The solver core stays independent of the app, so an agent can't pull
 * workbench or browser code into it. src/fem is leaf numerics and an independent check on the FDTD engine:
 * it may read the board model but never the engine. The engine may call FEM (the wave port solves its
 * cross-section mode there, as the coax feed does with its own Laplace solve). src/shared holds the physics and
 * data types both solvers use (mesh lines, medium response, conductor loss, the Delta S default) and imports
 * nothing outside itself. Loosening a rule here is an
 * owner change (see the ship policy).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Top-level folder under src/ -> the other top-level folders it may import. Folders not listed are unchecked. */
const MAY_IMPORT: Record<string, string[]> = {
  shared: [],
  engine: ['fem', 'shared'],
  fem: ['project', 'shared'],
  project: ['engine', 'shared'],
  verify: ['engine', 'project', 'shared'],
  import: ['project'],
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(path);
    return /\.(ts|mts|js|mjs)$/.test(e.name) ? [path] : [];
  });
}

/** Relative specifiers in static imports, re-exports and dynamic imports. */
export function relativeImports(source: string): string[] {
  const specs: string[] = [];
  for (const m of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+)\1/g)) specs.push(m[2]);
  return specs;
}

/** The top-level src/ folder a path is in, or null when it is outside src/ or a file at the top of src/. */
function layerOf(path: string): string | null {
  const rel = relative(SRC, path);
  if (rel.startsWith('..')) return null;
  const [first, ...rest] = rel.split(/[\\/]/);
  return rest.length ? first : null;
}

describe('import boundaries', () => {
  it('finds static, re-export and dynamic imports', () => {
    const code = "import a from './a';\nexport { b } from \"../b/c\";\nconst d = await import('../d');\nimport './side';\nimport x from 'three';";
    expect(relativeImports(code)).toEqual(['./a', '../b/c', '../d', './side']);
  });

  it('keeps every src/ folder inside the imports its row allows', () => {
    const violations: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const from = layerOf(file);
      if (!from || !(from in MAY_IMPORT)) continue;
      for (const spec of relativeImports(readFileSync(file, 'utf8'))) {
        const target = resolve(dirname(file), spec);
        const to = layerOf(target);
        const outsideSrc = relative(SRC, target).startsWith('..');
        if (outsideSrc) violations.push(`${relative(SRC, file)} imports ${spec}, outside src/`);
        else if (to && to !== from && !MAY_IMPORT[from].includes(to)) violations.push(`${relative(SRC, file)} imports ${spec} (${from} may import: ${MAY_IMPORT[from].join(', ') || 'nothing outside itself'})`);
      }
    }
    expect(violations).toEqual([]);
  });
});
