import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { demoDevice } from '../src/live/device/device';
import { MOVE_LABEL } from '../src/live/device/moves';

const LENSES = ['all', 'radio', 'heat', 'air', 'flex'] as const;

interface BenchEval {
  ask: string;
  lens: string;
  mustCallout: string[];
  wrongMoves: string[];
}

const evals: BenchEval[] = JSON.parse(readFileSync(new URL('./fixtures/live/bench-evals.json', import.meta.url), 'utf8'));
const extraTargets = ['antenna', 'inlet', 'outlet', 'press', 'hottest'];
const targets = new Set([...demoDevice().parts.map((p) => p.id), ...extraTargets]);
const moveKinds = new Set(Object.keys(MOVE_LABEL));

describe('bench eval fixture', () => {
  it('has 30 entries with non-empty, unique asks', () => {
    expect(evals).toHaveLength(30);
    for (const e of evals) expect(typeof e.ask).toBe('string');
    expect(evals.every((e) => e.ask.trim().length > 0)).toBe(true);
    expect(new Set(evals.map((e) => e.ask)).size).toBe(30);
  });

  it('uses only the five lenses, each at least five times', () => {
    for (const e of evals) expect((LENSES as readonly string[]).includes(e.lens)).toBe(true);
    for (const lens of LENSES) expect(evals.filter((e) => e.lens === lens).length).toBeGreaterThanOrEqual(5);
  });

  it('calls out only known targets, one to three each', () => {
    for (const e of evals) {
      expect(e.mustCallout.length).toBeGreaterThanOrEqual(1);
      expect(e.mustCallout.length).toBeLessThanOrEqual(3);
      for (const t of e.mustCallout) expect(targets.has(t)).toBe(true);
    }
  });

  it('names only real move kinds as wrong moves, none to three each', () => {
    for (const e of evals) {
      expect(Array.isArray(e.wrongMoves)).toBe(true);
      expect(e.wrongMoves.length).toBeLessThanOrEqual(3);
      for (const m of e.wrongMoves) expect(moveKinds.has(m)).toBe(true);
    }
  });
});