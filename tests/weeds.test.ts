import { describe, expect, it } from 'vitest';
import { bodyStart, duplicateFunctions, weedsIn } from '../scripts/weeds';

describe('weeds report', () => {
  it('finds silent fallbacks, type escapes and workaround comments, and timers only in UI code', () => {
    const code = ["p.catch(() => undefined);", "const x = y as any;", "// hack: wait a frame", "setTimeout(go, 0);", "p.catch((e) => report(e));"].join('\n');
    expect(weedsIn('src/workbench/a.ts', code).map((f) => `${f.at} ${f.weed}`).sort()).toEqual(['src/workbench/a.ts:1 silent fallback', 'src/workbench/a.ts:2 type escape', 'src/workbench/a.ts:3 workaround comment', 'src/workbench/a.ts:4 timer in UI code']);
    expect(weedsIn('src/a.ts', 'try {\n  go();\n} catch {\n}\n').map((f) => f.at)).toEqual(['src/a.ts:3']);
    expect(weedsIn('src/engine/a.ts', code).map((f) => f.weed)).not.toContain('timer in UI code');
  });

  it('finds the body after a return type that is itself a type literal', () => {
    const one = 'function pack(dir: string): { root: string; files: string[] } {\n  return one(dir) + 1000000000000000000000000000000;\n}\n';
    const two = 'function pack(dir: string): { root: string; files: string[] } {\n  return two(dir, 3) + 1000000000000000000000000000000;\n}\n';
    expect(one[bodyStart(one, one.indexOf('('))!]).toBe('{');
    expect(one.slice(bodyStart(one, one.indexOf('('))!)).toMatch(/^\{\n  return one/);
    expect(duplicateFunctions([{ path: 'a.ts', source: one }, { path: 'b.ts', source: two }])).toEqual([]);
    expect(weedsIn('x.py', "d = {'ok': any(xs)}")).toEqual([]);
    expect(weedsIn('x.ts', 'type Bag = { [k: string]: any };').map((f) => f.weed)).toEqual(['type escape']);
    expect(duplicateFunctions([{ path: 'a.ts', source: `export ${one}` }, { path: 'b.ts', source: one }])).toEqual([{ name: 'pack', paths: ['a.ts', 'b.ts'] }]);
  });

  it('calls a helper duplicated only when the name and the body match', () => {
    const helper = 'export function niceStep(span: number) {\n  const raw = span / 5;\n  return 10 ** Math.floor(Math.log10(raw));\n}\n';
    const other = 'function niceStep(span: number) {\n  return span / 4 + 1000000000000000000000;\n}\n';
    expect(duplicateFunctions([{ path: 'a.ts', source: helper }, { path: 'b.ts', source: `// copy\n${helper}` }, { path: 'c.ts', source: other }]))
      .toEqual([{ name: 'niceStep', paths: ['a.ts', 'b.ts'] }]);
  });
});
