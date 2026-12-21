/**
 * A limitation written only as a comment is a defect: the FEM brick adapter's "first order, does not converge"
 * header sat unmeasured until it was found to cost 5 to 12 % on curved cavities. So a comment that says the code
 * approximates, neglects, staircases or does not converge must name what measures it: a test file (tests/...) or a
 * validation or self-verify script (scripts/validate, scripts/selfverify, scripts/lab) that exists. A gap with no
 * measurement yet goes in OPEN_GAPS below, with what would measure it, so it is a tracked item, not prose.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['src', 'server'];

/** Words that state a shortcut in the physics or numerics. Narrow on purpose: each hit is a claim about accuracy. */
const LIMITATION = /\b(?:approximat\w*\b(?! (?:inverse|degrees?))|neglect\w*|staircas\w*|first[- ]order|(?:does not|doesn't|do not|not) converge\w*|known (?:limitation|issue|gap)s?|not (?:measured|validated|checked) (?:yet|on its own)|unmeasured|unverified|ignores|roughly|within a few percent)\b/i;
/** A citation of something that measures it. */
const CITATION = /\b(?:tests\/[\w./-]+\.test\.ts|scripts\/(?:validate|selfverify|lab)\/[\w./-]+|npm run selfverify)\b/g;

/** [file, words in the comment block, what would measure it]. Each entry is an open item, not an excuse. */
const OPEN_GAPS: [string, string, string][] = [
  ['src/project/rasterise.ts', 'The second, for microstrip, is not measured yet', 'a microstrip Z0 / eps_eff check against a 2D field solve with unequal z cells either side of the strip'],
  ['src/design/patch_template.ts', 'it ignores the feed line and the finite ground', 'the patch template solved at its own inset, S11 at f0 against the -10 dB the template aims for'],
  ['src/verify/envelope.ts', 'the loss itself is unverified against measurement', 'a lossy board measured for S11 depth or Q (or an openEMS lossy patch) against the same project, then a loss row in the envelope'],
  ['src/fem/brick3d.ts', 'which a coordinate split of edge midpoints only approximates', 'the factor fill of brickOrdering against separatorNestedDissection on one brick model'],
  ['src/fem/from_project.ts', 'Conformal copper is meshed as a', 'a conformal patch solved by noburf eigen against the conformal FDTD resonance of the same project'],
  ['src/fem/line_section.ts', 'constant per triangle for first-order edge elements', 'alpha_c of a thick stripline against a closed form (Wheeler incremental inductance) at two refinements'],
  ['src/fem/project_driven.ts', 'edge elements need about ten edges per wavelength to start', 'pass-0 delta S on D01 and the patch against edges per wavelength, 6 to 14'],
  ['src/node/eigen_command.ts', 'staircased copper and sheet edges converge at order 1', 'noburf eigen --mesh-check 3 on a patch and a via cavity, reporting the observed order'],
  ['src/live/device/device.ts', '5 V fans rate roughly 20 Pa at 25 mm', 'the shut-off pressure of the 30 mm fan Live adds, from its datasheet or a manometer, against FAN_PA_PER_MM * 30'],
  ['src/ui/format.ts', 'dip depth is not converged at 3000 steps', 'the demo patch solved at 3000 steps and to its energy stop, comparing dip depth (docs/validation.md, Step budget, measured it once: -16.5 against -19.4 dB)'],
];

function walk(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return walk(path);
    return /\.(ts|wgsl|mjs)$/.test(e.name) ? [path] : [];
  });
}

/** Consecutive comment lines as one block, with the line it starts on. */
function commentBlocks(source: string): { line: number; text: string }[] {
  const blocks: { line: number; text: string }[] = [];
  let current: { line: number; text: string } | null = null;
  source.split('\n').forEach((raw, n) => {
    const comment = /^\s*(?:\/\/|\/\*\*?|\*(?!\/))(.*)$/.exec(raw) ?? /\/\/(.*)$/.exec(raw);
    if (comment && !/^\s*\*\/\s*$/.test(raw)) {
      if (!current) blocks.push((current = { line: n + 1, text: '' }));
      current.text += ' ' + comment[1].trim();
    } else current = null;
  });
  return blocks;
}

describe('limitation comments', () => {
  const found = DIRS.flatMap(walk).flatMap((path) =>
    commentBlocks(readFileSync(join(ROOT, path), 'utf8')).filter((b) => LIMITATION.test(b.text)).map((b) => ({ path, ...b })));

  it('name the test or script that measures them, or are listed as open gaps', () => {
    const unmeasured = found.filter((b) => {
      if (OPEN_GAPS.some(([file, words]) => file === b.path && b.text.includes(words))) return false;
      const cited = [...b.text.matchAll(CITATION)].map((m) => m[0]);
      return !cited.some((c) => c === 'npm run selfverify' || existsSync(join(ROOT, c)));
    });
    expect(unmeasured.map((b) => `${b.path}:${b.line}: ${b.text.trim().slice(0, 160)}`)).toEqual([]);
  });

  it('keeps every open gap pointing at a comment that still exists', () => {
    for (const [file, words] of OPEN_GAPS) expect(found.some((b) => b.path === file && b.text.includes(words)), `${file}: ${words}`).toBe(true);
  });
});
