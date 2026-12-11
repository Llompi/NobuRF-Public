import { describe, expect, it } from 'vitest';
import { replay } from '../src/live/replay';

describe('video takes', () => {
  it('keeps model screens in order and plays them back one per ask', () => {
    replay.play(null);
    replay.record('drag', 'A'); replay.record('press', 'B'); replay.record('empty', '  ');
    const take = replay.take();
    expect(take.map((t) => t.answer)).toEqual(['A', 'B']);
    replay.play(take);
    expect(replay.next()?.answer).toBe('A');
    expect(replay.next()?.answer).toBe('B');
    expect(replay.next()).toBeNull();
    replay.play(null);
    expect(replay.next()).toBeNull();
  });

  it('asks the model for a beat the take lacks, then plays on in step and keeps both', () => {
    replay.play(null);
    replay.play([
      { ask: 'I just moved reg (Regulator) from (1, 2) to (3, 4) mm.', answer: 'MOVE' },
      { ask: 'I just pressed the case near reg, at (5, 6) mm with 20 N.', answer: 'PRESS' },
    ]);
    expect(replay.next('I just moved reg (Regulator) from (1, 2) to (9, 9) mm.')?.answer).toBe('MOVE');
    expect(replay.next('Tell me about reg (Regulator): what runs hot')).toBeNull();
    replay.record('Tell me about reg (Regulator): what runs hot', 'INFO');
    expect(replay.next('I just pressed the case near reg, at (5, 6) mm with 20 N.')?.answer).toBe('PRESS');
    expect(replay.take().map((t) => t.answer)).toEqual(['MOVE', 'INFO', 'PRESS']);
    replay.play(null);
  });
});
