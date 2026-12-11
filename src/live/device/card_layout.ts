/** Where callout cards sit around their pins so they stay readable: off each other and off the page's panels. */
export type Quad = 'ur' | 'dl' | 'ul' | 'dr';
const QUADS: Quad[] = ['ur', 'dl', 'ul', 'dr'];
/** A card's offset from its pin, px (the leader runs from the card's near corner back to the pin). */
const CARD_DX = 34, CARD_DY = 40;

/** Where a card of size w x h sits for each side of a pin at (x, y): [left, top, right, bottom]. */
export function cardRect(q: Quad, x: number, y: number, w: number, h: number, reach = 0): [number, number, number, number] {
  const l = q === 'ur' || q === 'dr' ? x + CARD_DX + reach : x - CARD_DX - w - reach;
  const t = q === 'ur' || q === 'ul' ? y - CARD_DY - h : y + CARD_DY;
  return [l, t, l + w, t + h];
}

/** A card cut off by the screen edge can't be read at all, so running off the view costs more than covering something. */
const OFF_VIEW = 3;
/** The page's panels (headline, readings, suggestions, ask bar) are controls and text: covering them costs twice a card. */
const PANEL = 2;
/** Breathing room kept between a card and the cards and panels around it, px. */
const GAP = 18;
const pad = (r: number[]) => [r[0] - GAP, r[1] - GAP, r[2] + GAP, r[3] + GAP];

const overlap = (a: number[], b: number[]) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/** Something a card may cover when it must, at a cost per px² of `weight` (a card or a panel weighs 1). */
export interface Soft { r: number[]; weight: number }

/**
 * Pick a side for each card so cards don't cover each other: in order, each takes the side that overlaps the cards
 * placed before it and runs off the view least, keeping its current side unless another is clearly clearer.
 * soft: what the card should rather leave in view (the device and its parts), weighted below cards and panels.
 */
export function pickQuads(cards: Array<{ x: number; y: number; w: number; h: number; quad: Quad }>, viewW: number, viewH: number, fixed: number[][] = [], soft: Soft[] = []): Quad[] {
  return pickSpots(cards, viewW, viewH, fixed, soft, [0]).map((s) => s.quad);
}

/** How far out a card may sit from its pin, px, past the near spot: the open space beside the device, on a leader line. */
export const REACHES = [0, 150, 320];
/** Each step farther out costs this share of the card's area, so a card stays near its pin unless that covers something. */
const FAR = 0.06;

/**
 * Like pickQuads, but a card may also sit farther out along its side (reach, px), where the page is empty:
 * the leader line then runs back to the pin. cards with `reach` keep it unless another spot is clearly clearer.
 */
export function pickSpots(cards: Array<{ x: number; y: number; w: number; h: number; quad: Quad; reach?: number }>, viewW: number, viewH: number, fixed: number[][] = [], soft: Soft[] = [], reaches = REACHES): Array<{ quad: Quad; reach: number }> {
  const placed: number[][] = [];
  const view = [8, 8, viewW - 8, viewH - 8];
  return cards.map((c) => {
    const area = c.w * c.h;
    const cost = (q: Quad, reach: number) => {
      const r = cardRect(q, c.x, c.y, c.w, c.h, reach);
      const roomy = pad(r);
      return placed.reduce((sum, p) => sum + overlap(roomy, p), 0) + fixed.reduce((sum, p) => sum + PANEL * overlap(roomy, p), 0) + OFF_VIEW * (area - overlap(r, view)) + soft.reduce((sum, o) => sum + o.weight * overlap(r, o.r), 0) + FAR * area * reaches.indexOf(reach);
    };
    const keep = reaches.includes(c.reach ?? 0) ? (c.reach ?? 0) : 0;
    let best = { quad: c.quad, reach: keep }, bestCost = cost(c.quad, keep) - area * 0.12;
    for (const q of QUADS) for (const reach of reaches) { const k = cost(q, reach); if (k < bestCost) { best = { quad: q, reach }; bestCost = k; } }
    placed.push(cardRect(best.quad, c.x, c.y, c.w, c.h, best.reach));
    return best;
  });
}

/** How far to move a card at rect r so it sits inside the view with an 8 px margin: [dx, dy]. */
export function nudgeIntoView(r: number[], viewW: number, viewH: number): [number, number] {
  const fit = (lo: number, hi: number, max: number) => (lo < 8 ? 8 - lo : hi > max - 8 ? Math.max(8 - lo, max - 8 - hi) : 0);
  return [fit(r[0], r[2], viewW), fit(r[1], r[3], viewH)];
}
