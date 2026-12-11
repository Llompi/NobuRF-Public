import { describe, expect, it } from 'vitest';
import { demoDevice } from '../src/live/device/device';
import { antennaGHz, applyMove, fixedTitle, moveIsMade, MOVE_LABEL, POUR_BACK_HEIGHTS } from '../src/live/device/moves';
import { readingAt } from '../src/live/device/lens_read';
import { pourAnchor, pourMatters, pourPullMHz } from '../src/live/device/pour';
import { composeBenchOffline } from '../src/live/device/offline';
import { menuFor, suggestionFor } from '../src/live/device/suggest';

// The physics (physics/pour.ts) pulls the demo patch hard only inside about a third of a millimeter; 0.3 mm is "close".
const poured = (gapMm: number) => ({ ...demoDevice(), antennaPour: { gapMm } });

describe('pulling a nearby pour back from the antenna', () => {
  it('holds the pour three substrate heights from the patch', () => {
    const d = poured(0.5);
    const back = applyMove(d, { kind: 'pour_back' });
    expect(back.antennaPour?.gapMm).toBeCloseTo(POUR_BACK_HEIGHTS * d.antenna.hMm, 9);
    expect(moveIsMade(back, 'pour_back')).toBe(true);
    expect(moveIsMade(d, 'pour_back')).toBe(false);
    expect(MOVE_LABEL.pour_back).toBe('Pull the copper back');
    expect(fixedTitle('pour_back', true)).toBe('Copper pulled back');
  });
  it('leaves a pour already far enough back, and a board with no pour, as they are', () => {
    const far = poured(10);
    expect(applyMove(far, { kind: 'pour_back' })).toBe(far);
    const none = demoDevice();
    expect(applyMove(none, { kind: 'pour_back' })).toBe(none);
    expect(moveIsMade(none, 'pour_back')).toBe(true);
  });
});

describe('the pour callout target', () => {
  it('reads the gap and how far the pour pulls the antenna down, in any lens, before the solves settle', () => {
    const d = poured(0.3);
    const pull = pourPullMHz(d);
    expect(pull).toBeCloseTo((antennaGHz({ ...d, antennaPour: null }) - antennaGHz(d)) * 1000, 9);
    expect(pull).toBeGreaterThan(20);
    for (const lens of ['all', 'radio', 'heat']) {
      const r = readingAt('pour', lens, d, null, null, antennaGHz(d));
      expect(r).toEqual({ label: `gap · about −${10 * Math.round(pull / 10)} MHz`, value: 0.3, unit: 'mm', digits: 1 });
    }
  });
  it('has no reading and no pin without a pour or an antenna', () => {
    expect(readingAt('pour', 'radio', demoDevice(), null, null, 2.44)).toBeNull();
    expect(pourAnchor(demoDevice())).toBeNull();
    expect(pourAnchor({ ...poured(1), hasAntenna: false })).toBeNull();
    expect(pourPullMHz(demoDevice())).toBe(0);
  });
  it('pins on the pour edge facing the inboard radiating edge of the patch, at its middle', () => {
    const d = poured(2);
    const a = d.antenna;
    expect(pourAnchor(d)).toEqual([a.xMm + a.lMm + 2, a.yMm + a.wMm / 2, 0.3]);
    // A patch at the right end of the board: the pin moves to the pour edge on the patch's left.
    const right = { ...d, antenna: { ...a, xMm: d.board.lengthMm - a.lMm - 4 } };
    expect(pourAnchor(right)![0]).toBe(right.antenna.xMm - 2);
  });
  it('points at the pour only when it eats more than half the antenna margin, and not once it is pulled back', () => {
    expect(pourMatters(poured(0.3))).toBe(true);
    expect(pourMatters(poured(8))).toBe(false);
    expect(pourMatters(demoDevice())).toBe(false);
    expect(pourMatters({ ...poured(0.5), hasAntenna: false })).toBe(false);
    expect(pourMatters(applyMove(poured(0.5), { kind: 'pour_back' }))).toBe(false);
  });
});

describe('the scripted screens and the hover point at a close pour', () => {
  const pourLine = 'cp = Callout("pour", "Copper close to antenna", ["pour_back"])';
  it('a radio screen pins the pour callout first and offers to pull the copper back', () => {
    const p = composeBenchOffline('Is the antenna still in band?', undefined, poured(0.3));
    expect(p).toContain(pourLine);
    expect(p).toMatch(/^root = Bench\("The antenna", "radio", \[cp, c1, /m);
    expect(p).toContain('Callout("antenna"');
    expect(composeBenchOffline('Show me everything', undefined, poured(0.3))).toContain(pourLine);
  });
  it('stays quiet for copper far enough back, no pour, and screens about other things', () => {
    const ask = 'Is the antenna still in band?';
    expect(composeBenchOffline(ask, undefined, poured(8))).toBe(composeBenchOffline(ask));
    expect(composeBenchOffline(ask, undefined, demoDevice())).toBe(composeBenchOffline(ask));
    expect(composeBenchOffline('What runs hot?', undefined, poured(0.5))).not.toContain('Callout("pour"');
  });
  it('the callout words are short and carry no numbers', () => {
    const text = /Callout\("pour", "([^"]*)"/.exec(composeBenchOffline('antenna', undefined, poured(0.3)))![1];
    expect(text.split(/\s+/).length).toBeLessThanOrEqual(5);
    expect(text).not.toMatch(/\d/);
  });
  it('hovering the antenna offers pulling the copper back before a retune, only while the pour matters', () => {
    const near = poured(0.3);
    expect(suggestionFor(near, null, antennaGHz(near), { kind: 'antenna' }, 'radio')).toEqual({ move: 'pour_back', label: 'Pull the copper back' });
    expect(menuFor(near, null, antennaGHz(near), { kind: 'antenna' }, 'radio').map((o) => o.move)).toEqual(['pour_back', 'retune_antenna']);
    expect(suggestionFor(near, null, antennaGHz(near), { kind: 'antenna' }, 'heat')).toBeNull();
    const back = applyMove(near, { kind: 'pour_back' });
    const s = suggestionFor(back, null, antennaGHz(back), { kind: 'antenna' }, 'radio');
    expect(s && 'move' in s ? s.move : null).not.toBe('pour_back');
  });
});
