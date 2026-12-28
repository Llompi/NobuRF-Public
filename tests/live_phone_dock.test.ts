/**
 * On a phone one panel shows at a time (src/live/device/dock.ts). Fix round 14 (FIX-BRIEF-14.md) set the rule; fix round
 * 15 (FIX-BRIEF-15.md, P2-1, P2-3 and the P3s) makes the panel in front follow what the person just did, and checks it
 * against the order the app really adds panels: an answer's program streamed through the Renderer's parser frame by
 * frame, Readings and Full solve included (tests/live_dock_arrivals.ts), not panels handed over in a tidy order.
 */
import { describe, expect, it } from 'vitest';
import { BenchDock, FILE_NOTE, offlineScreen, panelElement, SINCE_NOTE, streamedFrames, TRICKLE_CHARS } from './live_dock_arrivals';
import { frontOf, panelLabel, type DockEntry } from '../src/live/device/dock';

const HEAT_ASK = 'I moved bat 18 mm. What runs hot now? I am looking at the heat view';
const TAP_BATTERY = 'Tell me about bat (Battery): how hot does it run? I am looking at the all view';
const FILE = 'guess-vented-demo-case-drawn-in-inches.stl';
/** The frame sizes an answer may arrive in: one character, the bench's offline stream, a model's whole reply at once. */
const FRAMINGS = [1, TRICKLE_CHARS, Infinity];

describe('Fix round 15: the panel in front follows what the person did, whatever order the answer streams in', () => {
  it('an answer\'s cards arrive over several frames, and Readings, defined last, arrives last', () => {
    const frames = streamedFrames(offlineScreen(HEAT_ASK), TRICKLE_CHARS);
    // Each panel by the statement it comes from, in the order it first draws (a card's line streams in after it does).
    const arrival = [...new Set(frames.flatMap((frame) => frame.map((panel) => panel.id)))];
    expect(arrival).toEqual(['c1:Callout', 'c2:Callout', 'r:Readings']);
    expect(frames.at(-1)!.map((panel) => panel.label)).toEqual(['Hottest part on the board', 'The radio chip warms its neighbor', 'Live']);
    // Each came up in a frame of its own: the order the review found (round 14 put the newest frame in front).
    const firstFrame = (id: string) => frames.findIndex((frame) => frame.some((panel) => panel.id === id));
    expect(new Set(arrival.map(firstFrame)).size).toBe(3);
  });

  it.each(FRAMINGS)('Hot spots after moving the battery (%s characters a frame): the hottest part\'s card shows, the rest are chips', (chars) => {
    const dock = new BenchDock();
    // The move brings what changed; the answer to it streams in after.
    expect(dock.note(SINCE_NOTE).front?.label).toBe(SINCE_NOTE.label);
    const frames = dock.answer(offlineScreen(HEAT_ASK), chars);
    const last = frames.at(-1)!;
    expect(last.front?.label).toBe('Hottest part on the board');
    expect(last.chips).toEqual([SINCE_NOTE.label, 'The radio chip warms its neighbor', 'Live']);
    // From the frame the card arrives in, it stays in front as the rest stream in.
    const from = frames.findIndex((shows) => shows.front?.label === 'Hottest part on the board');
    expect(frames.slice(from).every((shows) => shows.front?.label === 'Hottest part on the board')).toBe(true);
  });

  it.each(FRAMINGS)('Everything after picking the battery (%s characters a frame): the part card shows over the callout on the same part', (chars) => {
    const dock = new BenchDock();
    dock.answer(offlineScreen('everything'), chars);
    dock.note(SINCE_NOTE);
    const last = dock.answer(offlineScreen(TAP_BATTERY), chars).at(-1)!;
    expect(last.front?.label).toBe('About Battery');
    // The chip of the callout on the same part reads apart from the part card's.
    expect(last.chips).toEqual([SINCE_NOTE.label, 'Battery']);
  });

  it('the radio screen: the antenna\'s card shows; Readings and Full solve come up folded', () => {
    const dock = new BenchDock();
    const last = dock.answer(offlineScreen('Is the antenna in band?')).at(-1)!;
    expect(last.front?.label).toBe('Patch antenna for 2.4 GHz');
    expect(last.chips).toEqual(['Live', 'Full solve']);
  });

  it('a chip brings its panel to the front until the next answer, whose lead card takes the front back', () => {
    const dock = new BenchDock();
    dock.note(SINCE_NOTE);
    dock.answer(offlineScreen(HEAT_ASK));
    expect(dock.pick('Live').front?.label).toBe('Live');
    expect(dock.shows().front?.label).toBe('Live');
    expect(dock.answer(offlineScreen(HEAT_ASK)).at(-1)!.front?.label).toBe('Hottest part on the board');
  });

  it('a file opened takes the front from the cards on show; a fix made from the card on show leaves it in front', () => {
    const dock = new BenchDock();
    dock.answer(offlineScreen(HEAT_ASK));
    // What changed comes up after the fix, quiet.
    expect(dock.note(SINCE_NOTE).front?.label).toBe('Hottest part on the board');
    expect(dock.note(FILE_NOTE(FILE)).front?.label).toBe(FILE);
  });

  it('a failed save is not quiet: it shows over the cards', () => {
    const dock = new BenchDock();
    dock.answer(offlineScreen(HEAT_ASK));
    expect(dock.note({ className: 'since-card bad', label: 'Saving failed' }).front?.label).toBe('Saving failed');
  });

  it('Hot spots with the Case bar open: what changed comes up as a chip; a chip or a new note closes the heading\'s sections', () => {
    const dock = new BenchDock();
    dock.openHeading();
    const changed = dock.note(SINCE_NOTE);
    expect(changed.front).toBeNull();
    expect(changed.chips).toEqual([SINCE_NOTE.label]);
    expect(changed.headingOpen).toBe(true);
    const picked = dock.pick(SINCE_NOTE.label);
    expect(picked.front?.label).toBe(SINCE_NOTE.label);
    expect(picked.headingOpen).toBe(false);
    dock.openHeading();
    const opened = dock.note(FILE_NOTE(FILE));
    expect(opened.front?.label).toBe(FILE);
    expect(opened.headingOpen).toBe(false);
  });

  it('what changed can be put away to its chip; with every panel put away the dock shows only chips', () => {
    const dock = new BenchDock();
    expect(dock.note(SINCE_NOTE).front?.label).toBe(SINCE_NOTE.label);
    const away = dock.putAway(SINCE_NOTE.label);
    expect(away.front).toBeNull();
    expect(away.chips).toEqual([SINCE_NOTE.label]);
    // Its chip brings it back.
    expect(dock.pick(SINCE_NOTE.label).front?.label).toBe(SINCE_NOTE.label);
  });
});

describe('Fix rounds 14 and 15: the dock\'s order and chips', () => {
  const entry = (round: number, place: number, kind: Partial<DockEntry> = {}): DockEntry => ({ round, place, quiet: false, partCard: false, putAway: false, ...kind });

  it('loud before quiet, then the newest round, then the part card, then the first in place', () => {
    const quietNewest = entry(5, 0, { quiet: true }), older = entry(1, 1), newer = entry(2, 3), newerPart = entry(2, 4, { partCard: true }), newerFirst = entry(2, 2);
    expect(frontOf([quietNewest, older], null)).toBe(older);
    expect(frontOf([older, newer, newerFirst], null)).toBe(newerFirst);
    expect(frontOf([older, newer, newerPart], null)).toBe(newerPart);
    // Alone, a quiet panel shows; put away, nothing does; picked, it shows while it is there.
    expect(frontOf([quietNewest], null)).toBe(quietNewest);
    expect(frontOf([entry(1, 0, { putAway: true })], null)).toBeNull();
    expect(frontOf([older, newer], older)).toBe(older);
    expect(frontOf([newer], older)).toBe(newer);
  });

  it('each folded panel\'s chip is named by its card\'s line, a part card\'s label, a heading or a note\'s title', () => {
    // A stand-in for a panel: its classes, the text at each selector it holds, and its attributes.
    const panel = (className: string, texts: Record<string, string>, attributes: Record<string, string> = {}) => {
      const element = panelElement(className) as unknown as Record<string, unknown>;
      element.getAttribute = (name: string) => attributes[name] ?? null;
      element.querySelector = (where: string) => (where in texts ? { textContent: ` ${texts[where]} ` } : null);
      return element as unknown as Element;
    };
    expect(panelLabel(panel('callout-card', { '.callout-text': 'Hottest part on the board' }))).toBe('Hottest part on the board');
    // The part card's heading names the maker ("Part" when it has none); its chip takes its own label.
    expect(panelLabel(panel('rail-panel part-info', { '.rail-panel h2': 'Part', '.pi-name': 'Battery' }, { 'aria-label': 'About Battery' }))).toBe('About Battery');
    expect(panelLabel(panel('rail-panel readings', { '.rail-panel h2': 'Live' }))).toBe('Live');
    expect(panelLabel(panel('since-card', { '.since-card header strong': SINCE_NOTE.label }))).toBe(SINCE_NOTE.label);
    // A card still being written names its target until its line arrives.
    expect(panelLabel(panel('callout-card', { '.callout-text': '' }, { 'data-target': 'reg' }))).toBe('reg');
    expect(() => panelLabel(panel('callout-card', {}))).toThrow(/nothing to name its chip by/);
  });
});
