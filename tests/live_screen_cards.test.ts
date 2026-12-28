/**
 * Live 0.3.1 laptop check (docs/research/live-enclosure/LAPTOP-BATCH-RESULTS.md, point 1): in Hot spots on a desktop,
 * once a part was tapped the Case bar went and never came back, not with the card's ×, a second tap or a switch of
 * view; only Start over brought it. The bench drew the view's heading (its headline, the Case bar, the trace check) only
 * while no screen was on show at all.
 *
 * Now a screen holds the heading's place only while it comes in and while its lead cards are on show
 * (src/live/device/screen_cards.ts). These tests render the real screens: the program the bench composes for a tap on
 * U2 on the demo board, parsed by the Renderer with the bench's own library and drawn to markup (no browser runs here,
 * so a press of × is the call its button makes). The screen's headline is drawn from the same value the bench reads to
 * leave out the view's heading, so it says whether the heading shows.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import './live_dock_arrivals'; // The bench library's modules read the page's address and the window: give them bare ones.
import type { Lens } from '../src/live/device/state';

const { createStreamingParser, Renderer } = await import('@openuidev/react-lang');
const { benchLibrary } = await import('../src/live/device/library');
const { composeBenchOffline } = await import('../src/live/device/offline');
const { deviceStore } = await import('../src/live/device/state');
const { gestureAsk, gestures } = await import('../src/live/device/gestures');
const { holdsHeadingPlace, leadCards, READINGS, screenAway, screenCards } = await import('../src/live/device/screen_cards');
const { upFrontDevice } = await import('../src/live/device/demo_board');
const { CaseAirPicks, caseBarToggled } = await import('../src/live/device/case_air');

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const BENCH = source('../src/live/bench.tsx'), LIBRARY = source('../src/live/device/library.tsx'), PART_INFO = source('../src/live/device/part_info.tsx'), SCENE = source('../src/live/device/scene3d.tsx');

/** The screen a program draws, as markup (isStreaming: the program still coming in). */
const draw = (program: string, isStreaming = false) => renderToStaticMarkup(createElement(Renderer, { response: program, library: benchLibrary, isStreaming }));
/** What the markup shows: the screen's headline (drawn exactly while the screen holds the heading's place), its pins'
 *  targets (a pinned card's dot on the board, with or without its card), its pinned cards' and part cards' targets, and
 *  whether its readings are drawn. */
function shows(markup: string) {
  return {
    headline: /<h1 class="bench-title">([^<]*)<\/h1>/.exec(markup)?.[1] ?? null,
    pins: [...markup.matchAll(/<div class="callout" style="[^"]*" data-target="([^"]+)"/g)].map((m) => m[1]),
    pinned: [...markup.matchAll(/<div class="callout-card[^"]*" data-target="([^"]+)"/g)].map((m) => m[1]),
    partCards: [...markup.matchAll(/<section class="rail-panel part-info" data-target="([^"]+)"/g)].map((m) => m[1]),
    readings: markup.includes('class="rail-panel readings"'),
  };
}
const withReadings = () => { if (!deviceStore.get().shownReadings) deviceStore.ticked(true); };

/** What a desktop tap on U2 (the ESP32 radio module) in Hot spots draws on the demo board: the bench's own ask,
 *  answered offline. */
function tapU2Program(): string {
  const device = upFrontDevice();
  const { ask } = gestureAsk({ kind: 'tap', id: 'U2' }, device, 'heat');
  return composeBenchOffline(ask, [...device.parts], device);
}

describe('Live 0.3.1 laptop check: one × puts a tapped part\'s cards away and brings the view\'s heading back', () => {
  it('a tap on U2 draws its pinned card and its part card, and the screen holds the heading\'s place', () => {
    screenCards.start();
    expect(shows(draw(tapU2Program()))).toEqual({ headline: 'How hot the radio chip runs', pins: ['U2'], pinned: ['U2'], partCards: ['U2'], readings: false });
  });

  // What a button calls is the one thing read off the source: no page runs here to press it.
  it('the part card\'s × puts both cards away and gives the heading its place back; the part\'s pin stays on the board, as before', () => {
    expect(PART_INFO).toMatch(/aria-label="Dismiss this card" onClick=\{\(\) => screenCards\.putAway\(id, 'cards'\)\}>×<\/button>/);
    screenCards.start();
    screenCards.putAway('U2', 'cards');
    expect(shows(draw(tapU2Program()))).toEqual({ headline: null, pins: ['U2'], pinned: [], partCards: [], readings: false });
  });

  it('the pinned card\'s × puts both cards away, its pin with them, as it always did, and gives the heading its place back', () => {
    expect(LIBRARY).toMatch(/aria-label="Dismiss this card" onClick=\{\(\) => screenCards\.putAway\(target, 'cards and pin'\)\}>×<\/button>/);
    screenCards.start();
    screenCards.putAway('U2', 'cards and pin');
    expect(shows(draw(tapU2Program()))).toEqual({ headline: null, pins: [], pinned: [], partCards: [], readings: false });
  });

  it('on a phone a put-away part\'s tag brings its cards back, drawn before the dock is asked to show the card', () => {
    expect(LIBRARY).toContain('const showThisCard = () => { if (gone) flushSync(() => screenCards.bringBack(target)); showCard(target); };');
    expect(LIBRARY).toContain('onClick={showThisCard}>');
    screenCards.start();
    screenCards.putAway('U2', 'cards');
    screenCards.bringBack('U2');
    expect(shows(draw(tapU2Program()))).toEqual({ headline: 'How hot the radio chip runs', pins: ['U2'], pinned: ['U2'], partCards: ['U2'], readings: false });
  });

  it('the next screen brings its cards up again, the same part\'s too', () => {
    screenCards.start();
    screenCards.putAway('U2', 'cards and pin');
    screenCards.start();
    expect(shows(draw(tapU2Program()))).toMatchObject({ headline: 'How hot the radio chip runs', pinned: ['U2'], partCards: ['U2'] });
    // The bench starts a screen's cards afresh as its first frame draws, in the same commit as that frame, the AI's own
    // screens too.
    expect(BENCH).toContain('flushSync(() => { screenCards.start(); setScreenComingIn(true); setResponse(program); });');
    expect(BENCH).toContain('flushSync(() => { screenCards.start(); setResponse(program); });');
  });

  it('a screen coming in holds the place before its first card has streamed in', () => {
    screenCards.start();
    const firstFrame = 'root = Bench("How hot the radio chip runs", "heat", [c1, i])';
    expect(shows(draw(firstFrame, true)).headline).toBe('How hot the radio chip runs');
    expect(shows(draw(firstFrame, false)).headline).toBeNull();
  });

  it('while the next answer is asked for, the last screen stays as it was left: its cards put away stay away, and the heading keeps its place', () => {
    // Review of 431c3b39: the bench told the last screen it was coming in from the ask on, so a screen whose cards were
    // put away took the heading's place back (its headline over no cards) for the whole wait for the model.
    screenCards.start();
    screenCards.putAway('U2', 'cards');
    expect(shows(draw(tapU2Program(), false))).toMatchObject({ headline: null, pinned: [], partCards: [] });
    // Only the new screen is drawn as coming in: from its first frame (where its cards start afresh) to the answer's end.
    expect(BENCH).toContain('response={response} library={benchLibrary} isStreaming={screenComingIn}');
    expect(BENCH.match(/setScreenComingIn\(true\)/g)).toHaveLength(1);
    expect(BENCH).toContain('setStreaming(false);\n      setScreenComingIn(false);');
    // The ask's own flag still drives the Ask button's Composing and the caption's dots.
    expect(BENCH).toContain("{streaming ? 'Composing' : 'Ask'}");
  });

  it('the bench leaves out the view\'s heading, Case bar and all, exactly while a screen holds its place', () => {
    // The screen's headline and the bench read the same value (no page runs here to draw the bench, with its 3D scene).
    expect(LIBRARY).toMatch(/useLayoutEffect\(\(\) => \(holds \? holdHeadingPlace\(\) : undefined\), \[holds\]\);\s*return \(\s*<div className="bench">\s*\{holds && <h1 className="bench-title"/);
    const heading = /\{chall === 'off' && lens !== 'device' && ([^(]*)\(\s*<div className="device-intro-head lens-intro"/.exec(BENCH);
    expect(heading![1].trim()).toBe('!screenHoldsHeadingPlace &&');
    expect(BENCH.slice(heading!.index, BENCH.indexOf('</div>', heading!.index))).toContain('<CaseAirPicks />');
    expect(BENCH).toContain('<DeviceIntro withTitle={!screenHoldsHeadingPlace && !welcomeShown}');
  });

  it('the welcome card shows only before the first screen, as on f88e5b51: putting a screen\'s cards away brings the Device view\'s heading back instead', () => {
    expect(BENCH).toContain('const welcomeShown = welcome && response === null;');
    expect(BENCH).toContain("{chall === 'off' && lens === 'device' && welcomeShown && <WelcomeBack onDemo={startOver} />}");
  });
});

describe('Live 0.3.1 review: the Case bar comes back as it was left, on the same board only', () => {
  const caseBarOpen = () => /<details class="case-air" open=""/.test(renderToStaticMarkup(createElement(CaseAirPicks)));

  it('left open, the bar is drawn open again when the heading comes back', () => {
    caseBarToggled(true);
    expect(caseBarOpen()).toBe(true);
    caseBarToggled(false);
    expect(caseBarOpen()).toBe(false);
  });

  it('Start over and a new board start it folded', () => {
    caseBarToggled(true);
    deviceStore.reset();
    expect(caseBarOpen(), 'after Start over').toBe(false);
    caseBarToggled(true);
    deviceStore.load(upFrontDevice(), 'Opened a board', true);
    expect(caseBarOpen(), 'after a new board').toBe(false);
    // Start over and a board replaced both draw the bench's new board under a new generation.
    expect(BENCH).toContain('function startOver() { deviceStore.reset();');
  });
});

describe('Live 0.3.1: a card holds the heading\'s place only while it is shown', () => {
  it('a pinned card with no place on the board holds nothing: a part not on it, a press let go, the hottest spot before readings', () => {
    screenCards.start();
    expect(deviceStore.get().device.press).toBeNull();
    for (const target of ['reg', 'press']) {
      // The card is drawn, hidden until the scene places it, which it never can.
      expect(shows(draw(`root = Bench("Where it bends", "flex", [c1])\nc1 = Callout("${target}", "Look here")`)), target).toEqual({ headline: null, pins: [target], pinned: [target], partCards: [], readings: false });
    }
    const hottest = 'root = Bench("What runs hot", "heat", [c1])\nc1 = Callout("hottest", "Hottest spot")';
    expect(deviceStore.get().shownReadings).toBeNull();
    expect(shows(draw(hottest)).headline).toBeNull();
    withReadings();
    expect(shows(draw(hottest)).headline).toBe('What runs hot');
  });

  it('a screen of readings alone holds the place until they are put away', () => {
    withReadings();
    screenCards.start();
    const program = 'root = Bench("Live numbers", "heat", [r])\nr = Readings()';
    expect(shows(draw(program))).toMatchObject({ headline: 'Live numbers', readings: true });
    screenCards.putAway(READINGS, 'cards');
    expect(shows(draw(program)).headline).toBeNull();
    // The readings' × puts them away (on a phone, folds them to their chip) and gives the place back either way.
    expect(LIBRARY).toContain("const putAway = (panel: HTMLElement) => { if (phone) putPanelAway(panel); else rail.close(); screenCards.putAway(READINGS, 'cards'); };");
    expect(LIBRARY).toContain('onClick={(e) => putAway(e.currentTarget.parentElement!)}>×</button>');
  });

  it('beside Full solve the readings lead the same way; Full solve alone, with no × to put it away by, never holds the place', () => {
    // The demo board's own antenna panel can't draw outside a browser, so these screens are parsed, not drawn.
    const leadsOf = (program: string) => {
      const { root } = createStreamingParser(benchLibrary.toJSONSchema(), benchLibrary.root).set(program, true);
      return leadCards((root!.props as { children: Array<{ typeName: string; props: Record<string, unknown> }> }).children);
    };
    const holds = (program: string, putAway: string[]) => holdsHeadingPlace({ away: false, comingIn: false, leads: leadsOf(program), putAway: new Set(putAway) }, () => true);
    const both = 'root = Bench("Live numbers", "radio", [r, s])\nr = Readings()\ns = FullSolve()';
    expect(leadsOf(both)).toEqual([{ typeName: 'Readings', target: READINGS }]);
    expect(holds(both, [])).toBe(true);
    expect(holds(both, [READINGS])).toBe(false);
    expect(holds('root = Bench("Check the antenna", "radio", [s])\ns = FullSolve()', [])).toBe(false);
  });

  it('readings beside a pinned card don\'t hold the place: putting the pinned card away brings the heading back', () => {
    withReadings();
    screenCards.start();
    const program = 'root = Bench("Hot spot", "heat", [c1, r])\nc1 = Callout("U2", "Radio chip")\nr = Readings()';
    expect(shows(draw(program))).toMatchObject({ headline: 'Hot spot', pinned: ['U2'], readings: true });
    screenCards.putAway('U2', 'cards and pin');
    expect(shows(draw(program))).toMatchObject({ headline: null, pinned: [], readings: true });
  });
});

describe('Live 0.3.1: switching to any other view steps a screen\'s cards back until its view returns', () => {
  const LENSES: Lens[] = ['device', 'all', 'radio', 'heat', 'air', 'flex'];
  it.each(LENSES)('a screen made in %s is away in every other view, All and Device included', (home) => {
    for (const lens of LENSES) expect(screenAway(home, lens), `${home} seen in ${lens}`).toBe(lens !== home);
    // Before the screen knows its view (its first frame), it is on show.
    expect(screenAway(null, home)).toBe(false);
  });

  it('the screen and both its cards follow it', () => {
    expect(LIBRARY).toContain('const away = screenAway(home, lens);');
    expect(LIBRARY).toContain("if (away || putAway === 'cards and pin') return null;");
    expect(PART_INFO).toContain('if (!p || gone || away) return null;');
  });
});

describe('Live 0.3.1: no new ways to put a screen away', () => {
  it('a tap on nothing and Escape do what they did before the laptop check: nothing to the screen', () => {
    expect(Object.keys(gestures).sort()).toEqual(['emit', 'on', 'onSay', 'say']);
    expect(SCENE).not.toMatch(/tapAway|awayTap/);
    expect(BENCH).toContain("else if (k === 'escape') setTyping(false);");
    expect(BENCH).not.toMatch(/putScreenAway|ESCAPE_TAKERS/);
  });
});

describe('Live 0.3.1: the notes column starts below a screen\'s headline while one shows, so the headline keeps off Estimated', () => {
  it('the column measures the screen\'s headline as one of the headings it starts below', () => {
    const heads = /const INTRO_HEADS = '([^']*)'/.exec(BENCH)![1].split(',').map((s) => s.trim());
    expect(heads).toContain('.bench > .bench-title');
    // A headline the screen's size hides takes no room: the column starts below the top bar, as before.
    expect(BENCH).toContain("const above = head?.getClientRects().length ? head : bench.querySelector('.bench-bar')!;");
  });
});
