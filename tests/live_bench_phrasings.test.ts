import { describe, expect, it } from 'vitest';
import { composeBenchOffline } from '../src/live/device/offline';

/** The lens the offline bench opens, read from its root line. */
const lensOf = (ask: string) => /^root = Bench\("[^"]*", "(\w+)"/m.exec(composeBenchOffline(ask))?.[1];

// Each row is the lens a person means, decided by meaning, not by the current keywords.
const ROWS: Array<[string, string]> = [
  // all
  ['show me everything', 'all'],
  ['give me an overview of the device', 'all'],
  ['all of it at once please', 'all'],
  ['the whole device, every layer on top', 'all'],
  ['overview', 'all'],
  ['show me the whole thing', 'all'],
  ['what does everything look like together?', 'all'],
  ['give me the big picture', 'all'],
  ['full picture, all the physics', 'all'],
  ['evrything at once', 'all'],
  ['a summary of the whole board', 'all'],
  // radio
  ['how is the antenna doing?', 'radio'],
  ['will the signal reach the router?', 'radio'],
  ['is it still in the 2.4 GHz band?', 'radio'],
  ['what range will I get', 'radio'],
  ['is the bluetooth ok', 'radio'],
  ['wifi coverage?', 'radio'],
  ['tune the radio', 'radio'],
  ['antena range', 'radio'],
  ['is the reception ok', 'radio'],
  ['will it connect from the next room', 'radio'],
  ['how far can it transmit', 'radio'],
  ['check the RF match', 'radio'],
  // heat
  ['what runs hot?', 'heat'],
  ['will it cook itself?', 'heat'],
  ['how warm does it get', 'heat'],
  ['temperature of the regulator', 'heat'],
  ['is cooling enough', 'heat'],
  ['thermal check', 'heat'],
  ['will it overheat in the sun', 'heat'],
  ['which part gets the hottest', 'heat'],
  ['does the chip get toasty', 'heat'],
  ['is it going to burn my hand', 'heat'],
  ['tempreture', 'heat'],
  ['wats the hotest part', 'heat'],
  // air
  ['where does the air go?', 'air'],
  ['show me the airflow', 'air'],
  ['are the vents big enough', 'air'],
  ['would a fan help the flow', 'air'],
  ['how does it breathe', 'air'],
  ['ventilation through the case', 'air'],
  ['does the battery block the stream', 'air'],
  ['where does the breeze come in', 'air'],
  ['teh vents', 'air'],
  ['is there enough draft through the box', 'air'],
  ['air flow', 'air'],
  // flex
  ['what if I press the case?', 'flex'],
  ['will the board bend', 'flex'],
  ['what happens if I drop it', 'flex'],
  ['squeeze it', 'flex'],
  ['is the board stiff enough', 'flex'],
  ['how much strain on the solder joints', 'flex'],
  ['mechanical stress check', 'flex'],
  ['push on it with my thumb', 'flex'],
  ['what happens if I sit on it', 'flex'],
  ['will it crack if I step on it', 'flex'],
  ['does it flex', 'flex'],
  ['prss the case', 'flex'],
  ['thumb test on the lid', 'flex'],
  ['signal strength please', 'radio'],
  ['is the fan worth it', 'air'],
];

// Rows the current keywords miss. Every miss falls through to the default (heat) lens, so any
// ask the keywords don't know opens the heat view.
const MISSES = new Set<string>([]);

describe('offline bench: which lens an ask opens', () => {
  it('has at least 60 phrasings, at least 10 per lens', () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(60);
    for (const lens of ['all', 'radio', 'heat', 'air', 'flex']) expect(ROWS.filter((r) => r[1] === lens).length).toBeGreaterThanOrEqual(10);
  });
  it.each(ROWS.filter(([ask]) => !MISSES.has(ask)))('%s -> %s', (ask, lens) => expect(lensOf(ask)).toBe(lens));
  it.fails.each(ROWS.filter(([ask]) => MISSES.has(ask)))('%s -> %s (known miss)', (ask, lens) => expect(lensOf(ask)).toBe(lens));
});
