import { describe, expect, it } from 'vitest';
import { cardRect, nudgeIntoView, pickQuads } from '../src/live/device/card_layout';

const overlapArea = (a: number[], b: number[]) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

describe('callout card layout', () => {
  it('two cards pinned to neighboring parts take different sides and do not cover each other', () => {
    const cards = [
      { x: 700, y: 420, w: 220, h: 150, quad: 'ur' as const },
      { x: 760, y: 440, w: 220, h: 150, quad: 'ur' as const },
    ];
    const q = pickQuads(cards, 1600, 900);
    const r = cards.map((c, i) => cardRect(q[i], c.x, c.y, c.w, c.h));
    expect(overlapArea(r[0], r[1])).toBe(0);
  });

  it('a card keeps its side when nothing is in the way', () => {
    expect(pickQuads([{ x: 800, y: 500, w: 200, h: 120, quad: 'dl' }], 1600, 900)).toEqual(['dl']);
  });

  it('a card moves off a fixed panel and back inside the view', () => {
    const panel = [1300, 60, 1590, 360];
    const [q] = pickQuads([{ x: 1250, y: 300, w: 220, h: 150, quad: 'ur' }], 1600, 900, [panel]);
    const r = cardRect(q, 1250, 300, 220, 150);
    expect(overlapArea(r, panel)).toBe(0);
    expect(r[0]).toBeGreaterThanOrEqual(8);
  });

  it('a card leaves a part on the device in view when a clear side exists, but a panel still outranks the part', () => {
    const part = { r: [840, 260, 1000, 380], weight: 0.6 };
    const [q] = pickQuads([{ x: 800, y: 420, w: 200, h: 120, quad: 'ur' }], 1600, 900, [], [part]);
    expect(overlapArea(cardRect(q, 800, 420, 200, 120), part.r)).toBe(0);
    // Hemmed in by panels on three sides, the card takes the side over the part rather than over a panel.
    const panels = [[560, 260, 780, 400], [560, 440, 780, 600], [820, 440, 1040, 600]];
    expect(pickQuads([{ x: 800, y: 420, w: 200, h: 120, quad: 'dl' }], 1600, 900, panels, [part])).toEqual(['ur']);
  });

  it('a card that still runs off the screen is nudged back inside it', () => {
    expect(nudgeIntoView([400, 950, 620, 1100], 1600, 900)).toEqual([0, -208]);
    expect(nudgeIntoView([-30, 100, 190, 200], 1600, 900)).toEqual([38, 0]);
    expect(nudgeIntoView([100, 100, 300, 200], 1600, 900)).toEqual([0, 0]);
  });
});
