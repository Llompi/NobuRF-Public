/**
 * Live 0.3.1 fix round 13 (docs/research/live-enclosure/FIX-BRIEF-13.md), H1: one press of a unit button is one undo
 * step. The laptop's hands-on check (docs/reviews/live-enclosure-0.3.1/hands-on-0fea499-laptop.md, step 7) pressed
 * Inches, then Millimeters, then Z once, and expected the guessed reading back, as the checklist then said; Z took back
 * only the Millimeters press, and a second Z brought the guess. That is one step per press. These tests pin it with the
 * hands-on check's own case files (the vented demo case drawn in centimeters and in inches, ASCII STL with no unit). They
 * pass on 2ea9413 as well: nothing in the press or the undo changed in this round (see BUILD-LOG-R13.md).
 */
import { describe, expect, it } from 'vitest';
import { openFiles, readSolidAgainIn, solidNoteOnBench } from '../src/live/device/open_file';
import { deviceStore } from '../src/live/device/state';
import { scaledBy, stlFile, ventedShelledBox } from './fixtures/live/enclosure/realistic_cases';

const handsOnCase = (drawnIn: 'cm' | 'inches') => stlFile(`guess-vented-demo-case-drawn-in-${drawnIn}`, scaledBy(ventedShelledBox(), drawnIn === 'cm' ? 1 / 10 : 1 / 25.4));

describe('Fix round 13, H1: one press of a unit button, one Z', () => {
  it.each(['cm', 'inches'] as const)('the case drawn in %s: after each single press, one Z brings back the guessed reading and its note', async (drawnIn) => {
    deviceStore.reset();
    await openFiles([stlFile('mm vented shelled box', ventedShelledBox())]);
    const beforeDrop = deviceStore.get().device;
    const [dropped] = await openFiles([handsOnCase(drawnIn)]);
    const guessed = deviceStore.get().device;
    const guessedNote = dropped.opened!;
    for (const unit of guessedNote.solidUnit!.reading.canReadIn) {
      await readSolidAgainIn(unit);
      expect(deviceStore.get().device).not.toBe(guessed);
      expect(deviceStore.undo()).toBe(true);
      expect(deviceStore.get().device).toBe(guessed);
      expect(solidNoteOnBench()).toBe(guessedNote);
    }
    // One more Z takes the drop itself back.
    expect(deviceStore.undo()).toBe(true);
    expect(deviceStore.get().device).toBe(beforeDrop);
  }, 300_000);

  it('the checklist\'s sequence, Inches then Millimeters: the first Z goes back to the Inches reading, the second to the guess', async () => {
    deviceStore.reset();
    const [dropped] = await openFiles([handsOnCase('cm')]);
    const guessed = deviceStore.get().device;
    const inchesNote = await readSolidAgainIn('inch');
    const inInches = deviceStore.get().device;
    await readSolidAgainIn('millimeter');
    expect(deviceStore.undo()).toBe(true);
    expect(deviceStore.get().device).toBe(inInches);
    expect(solidNoteOnBench()).toBe(inchesNote);
    expect(deviceStore.undo()).toBe(true);
    expect(deviceStore.get().device).toBe(guessed);
    expect(solidNoteOnBench()).toBe(dropped.opened);
  }, 300_000);
});

describe('the Device view headline names where the board really sits', () => {
  it('says starter box only in the starter box, and your case or open air otherwise', async () => {
    const { deviceHeadline } = await import('../src/live/device/headline');
    expect(deviceHeadline('A wireless sensor', 'starter_box')).toBe('A wireless sensor in the starter box');
    expect(deviceHeadline('A wireless sensor', 'open_air')).toBe('A wireless sensor in open air');
    expect(deviceHeadline('A wireless sensor', 'own_case')).toBe('A wireless sensor in your case');
    expect(deviceHeadline(null, 'own_case')).toBe('Your board in your case');
    expect(deviceHeadline(null, 'starter_box')).toBe('Your board in the starter box');
  });
});
