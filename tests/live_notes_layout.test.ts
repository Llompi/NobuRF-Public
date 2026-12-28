/**
 * The bench's layout over the board, as a model.
 *
 * Fix round 13, H2 (docs/research/live-enclosure/FIX-BRIEF-13.md): the file note and its unit buttons are never hidden
 * under the trust card ("Estimated") or another card, and sideways the headline, Case bar and notes leave the board
 * readable. Fix round 14 (FIX-BRIEF-14.md, from the owner's iPhone screens): on a phone nothing sits over the middle of the
 * board, which is framed in the room left between the top bar and heading above and the dock below; Estimated is a
 * one-line badge at an edge; one panel shows at a time; nothing runs off the screen and no button text is cut; the radio
 * picker sits with its view's controls; headings render once; toasts show one at a time above the Drag / Hold bar. Fix
 * round 15 (FIX-BRIEF-15.md): the same holds with the heading's sections open (the Case bar, the trace list) and on
 * Safari's 402 x 664 page; the panels and the one in front come from the app's own dock fed the answers as they stream
 * in, Readings included (tests/live_dock_arrivals.ts); chips are sized by their own words and keep to one row; sideways,
 * no headline has an offset copy and the cards keep to the notes column, one at a time. Fix round 16
 * (BUILD-LOG-R16.md): each panel's × is a 44 px touch target on a phone; sideways the heading and the radio picker
 * keep off the board in its case; and the bench's markup runs in reading order, so Tab does. Fix round 17 (BUILD-LOG.md):
 * sideways, that column (the heading and the picker under it) stops above the Drag / Hold bar with its sections open.
 *
 * No browser runs here, so this is a layout model, not a render: it reads the rules of src/live/live.css that place
 * these boxes (by viewport, media queries included, in source order with !important first), lays the boxes out as the
 * page's flex rules do, and sizes text by line count from an average glyph width (IBM Plex Sans about 0.56 em, 0.6 em
 * semibold, the serif headline 0.5 em; on the wide side, so the model wraps sooner than a browser). Which boxes sit in
 * the phone's dock, and in what order, comes from the bench's markup (src/live/bench.tsx); the heading's Case bar and
 * trace list are the app's own, rendered to markup; where the board is drawn comes from the scene's own camera numbers
 * and phone framing (view_framing.ts). What a browser must still confirm is listed in BUILD-LOG.md (fix rounds 14 and
 * 15) and BUILD-LOG-R16.md, and checked by PHONE-CHECK.md.
 */
import { BenchDock, FILE_NOTE, offlineScreen, SINCE_NOTE, type DockShows } from './live_dock_arrivals';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CaseAirPicks } from '../src/live/device/case_air';
import { demoDevice, type Device } from '../src/live/device/device';
import { moveLabel, type MoveKind } from '../src/live/device/moves';
import { SolidUnitPicks } from '../src/live/device/solid_unit_picks';
import { deviceStore } from '../src/live/device/state';
import { madeUpSensorOnBench } from './live_made_up_sensor';
import { UP_FRONT_DEMO, upFrontDevice } from '../src/live/device/demo_board';
import { TraceCheck, TraceSignalCheck } from '../src/live/device/trace_check';
import { CAMERA_TARGET_Y_MM, frameDevice, framedCornersMm, OPENING_POSES, projectedBox, REST_VIEW, type Point3 } from '../src/live/device/view_framing';
import { TRUST_WORD, viewTrust } from '../src/live/device/view_trust';
import { FullSolvePanel } from '../src/live/device/library';
import { boardArt } from '../src/live/device/formats/board_design';
import { matchOf, ownAntennaBoardKey, type OwnAntennaCheck } from '../src/live/own_antenna_check';
import { ownAntennaProject } from '../src/live/own_antenna_project';

/** The own antenna's finished solve the panel draws, set by the test that sizes it (no GPU runs here); null leaves the
 *  app's own state. */
type SolvedOwnAntenna = Extract<OwnAntennaCheck, { status: 'done' }>;
const solveShown = vi.hoisted(() => ({ result: null as unknown }));
vi.mock('../src/live/own_antenna_check', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/live/own_antenna_check')>();
  return {
    ...real,
    useOwnAntennaCheck: () => (solveShown.result as SolvedOwnAntenna | null) ?? real.useOwnAntennaCheck(),
    ownAntennaSolvedFor: (d: Device) => (solveShown.result as SolvedOwnAntenna | null) ?? real.ownAntennaSolvedFor(d),
  };
});


interface Declaration { value: string; important: boolean }
interface Rule { selectors: string[]; media: string | null; declarations: Map<string, Declaration> }
/** touch: a screen worked by finger ((pointer: coarse)); unset, the model's phones (under 1000 px wide) are and its
 *  desktops are not. */
interface Viewport { name: string; width: number; height: number; touch?: boolean }
type Box = [number, number, number, number];

const DESKTOP: Viewport = { name: 'desktop 1440 x 900', width: 1440, height: 900 };
const SIDEWAYS: Viewport = { name: 'phone sideways 844 x 390', width: 844, height: 390 };
const UPRIGHT: Viewport[] = [
  { name: 'phone 360 x 740', width: 360, height: 740 },
  { name: 'phone 375 x 667', width: 375, height: 667 },
  { name: 'phone 390 x 844', width: 390, height: 844 },
  { name: 'phone 402 x 874', width: 402, height: 874 },
  { name: 'phone 402 x 664 (Safari page)', width: 402, height: 664 },
  { name: 'phone 430 x 932', width: 430, height: 932 },
];

function parseRules(text: string, media: string | null, rules: Rule[]): Rule[] {
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf('{', at);
    if (open < 0) break;
    const head = text.slice(at, open).trim();
    let depth = 1, close = open + 1;
    for (; depth > 0; close++) { if (text[close] === '{') depth++; else if (text[close] === '}') depth--; }
    const body = text.slice(open + 1, close - 1);
    if (head.startsWith('@media')) parseRules(body, head.slice('@media'.length).trim(), rules);
    else if (!head.startsWith('@')) {
      const declarations = new Map<string, Declaration>();
      for (const piece of body.split(';')) {
        const colon = piece.indexOf(':');
        if (colon < 0) continue;
        const value = piece.slice(colon + 1).trim();
        declarations.set(piece.slice(0, colon).trim(), { value: value.replace(/\s*!important$/, ''), important: value.endsWith('!important') });
      }
      rules.push({ selectors: head.split(',').map((s) => s.trim().replace(/\s+/g, ' ')), media, declarations });
    }
    at = close;
  }
  return rules;
}
const LIVE_CSS = parseRules(readFileSync(new URL('../src/live/live.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), null, []);
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
/** The bench's markup, for what it draws where and in what order; the scene's, for where the radio picker goes on a
 *  phone; the cards' and the part card's, for where they go on a phone turned sideways. */
const BENCH = source('../src/live/bench.tsx'), SCENE = source('../src/live/device/scene3d.tsx'), LIBRARY = source('../src/live/device/library.tsx'), PART_INFO = source('../src/live/device/part_info.tsx');
const SPACE = Object.fromEntries([...source('../src/ui/style.css').matchAll(/(--space-\d): (\d+)px/g)].map((m) => [m[1], Number(m[2])]));


/** Whether a media query list matches: conditions joined by "and", lists by commas (any one matching). */
function mediaMatches(media: string | null, viewport: Viewport): boolean {
  if (media === null || media === 'all') return true;
  return media.split(',').some((list) => list.trim().split(/\s+and\s+/).every((condition) => {
    if (condition.trim() === '(pointer: coarse)') return viewport.touch ?? viewport.width < 1000;
    const feature = /^\((min|max)-(width|height): (\d+)px\)$/.exec(condition.trim());
    if (!feature) {
      if (/^\(prefers-/.test(condition.trim())) return false;
      throw new Error(`The layout model doesn't read the media condition ${condition}`);
    }
    const size = feature[2] === 'width' ? viewport.width : viewport.height, limit = Number(feature[3]);
    return feature[1] === 'min' ? size >= limit : size <= limit;
  }));
}

/** The value that wins for any of these selectors (as written in the CSS) and properties: !important first, then the last in source order. */
function winning(selectors: string[], properties: string[], viewport: Viewport): { property: string; value: string } | null {
  let best: { property: string; value: string; important: boolean } | null = null;
  for (const rule of LIVE_CSS) {
    if (!rule.selectors.some((s) => selectors.includes(s)) || !mediaMatches(rule.media, viewport)) continue;
    for (const property of properties) {
      const declared = rule.declarations.get(property);
      if (declared && (!best || declared.important || !best.important)) best = { property, ...declared };
    }
  }
  return best;
}

/** A length in px: px, vh, vw and % (of percentOf) inside calc, max and min, with custom properties from vars. */
function px(expression: string, viewport: Viewport, vars: Record<string, number> = {}, percentOf = viewport.height): number {
  let e = expression;
  for (let guard = 0; /var\(/.test(e); guard++) {
    if (guard > 8) throw new Error(`Unresolved custom property in ${expression}`);
    e = e.replace(/var\((--[\w-]+)(?:,\s*([^()]*))?\)/g, (_, name: string, fallback?: string) => {
      const known = { ...SPACE, ...vars }[name];
      if (known !== undefined) return `${known}px`;
      if (fallback === undefined) throw new Error(`No value for ${name} in ${expression}`);
      return fallback;
    });
  }
  e = e.replace(/env\([^)]*\)/g, '0px')
    .replace(/(-?[\d.]+)px/g, '$1')
    .replace(/(-?[\d.]+)vh/g, (_, n: string) => String((Number(n) * viewport.height) / 100))
    .replace(/(-?[\d.]+)vw/g, (_, n: string) => String((Number(n) * viewport.width) / 100))
    .replace(/(-?[\d.]+)%/g, (_, n: string) => String((Number(n) * percentOf) / 100))
    .replace(/calc\(/g, '(').replace(/max\(/g, 'Math.max(').replace(/min\(/g, 'Math.min(');
  if (!/^[\d\s.+\-*/(),]*$/.test(e.replace(/Math\.(max|min)/g, ''))) throw new Error(`The layout model can't read the length ${expression}`);
  return Function(`return (${e})`)() as number;
}

const valueOf = (selectors: string[], property: string, viewport: Viewport) => winning(selectors, [property], viewport)?.value ?? null;
/** The four sides of a padding or border width, px: [top, right, bottom, left]. */
function sides(selectors: string[], property: 'padding' | 'border', viewport: Viewport): [number, number, number, number] {
  const value = valueOf(selectors, property, viewport);
  if (value === null || value === '0') return [0, 0, 0, 0];
  const lengths = value.split(/\s+/).filter((part) => /^-?[\d.]+(px)?$/.test(part)).map((part) => parseFloat(part));
  if (property === 'border') return [lengths[0], lengths[0], lengths[0], lengths[0]];
  const [t, r = t, b = t, l = r] = lengths;
  return [t, r, b, l];
}
function fontSize(selectors: string[], viewport: Viewport): number {
  const found = winning(selectors, ['font-size', 'font'], viewport);
  if (!found) throw new Error(`No font size for ${selectors.join(', ')}`);
  // A font shorthand without a size (font: inherit) leaves the size to font-size.
  const size = found.property === 'font' ? /([\d.]+)px/.exec(found.value)?.[1] ?? valueOf(selectors, 'font-size', viewport) : found.value;
  if (size === null) throw new Error(`No font size for ${selectors.join(', ')}`);
  return parseFloat(size);
}
const shown = (selectors: string[], viewport: Viewport) => valueOf(selectors, 'display', viewport) !== 'none';

/** Lines a text takes at this size and width, wrapped at the average glyph width (in em). */
const lines = (text: string, size: number, width: number, glyphEm = 0.56) => Math.max(1, Math.ceil((text.length * glyphEm * size) / width));
/** Rows of buttons of these widths wrapped in a line this wide with this gap. */
function rowsOf(widths: number[], width: number, gap: number): number {
  let rows = 1, used = 0;
  for (const w of widths) { if (used > 0 && used + gap + w > width) { rows++; used = w; } else used += (used > 0 ? gap : 0) + w; }
  return rows;
}
const overlapArea = (a: number[], b: number[]) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const area = (r: number[]) => (r[2] - r[0]) * (r[3] - r[1]);
const rounded = (box: number[]) => box.map(Math.round).join(', ');

/** The demo board in a case dropped from a file, as the hands-on check had it (the longest of its file names). */
const CASE_FILE = 'guess-vented-demo-case-drawn-in-inches.stl';

type View = 'device' | 'all' | 'heat' | 'radio';
/** Which of the heading's sections are open: none; in the Heat view the Case bar, or the Case bar and the trace list; in
 *  the Signal view its signal trace list. */
type Sections = 'folded' | 'case' | 'case and traces' | 'signal traces';
/** The bench's state the heading is laid out in: whether a panel shows in the phone's dock (panel-open), whether a
 *  section of the heading is open (heading-open, which caps the heading by the dock's top), which ones, and the dock's
 *  top, px. */
interface HeadingState { panelOpen: boolean; headingOpen: boolean; sections: Sections; dockTop: number | null }
const FOLDED: HeadingState = { panelOpen: false, headingOpen: false, sections: 'folded', dockTop: null };

const textOf = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').trim();
/** A trace list as the app renders it (the Heat view's current, the Signal view's signal traces), as text: its summary,
 *  its lines and its note. */
function traceList(html: string) {
  if (!html) throw new Error('The trace list rendered nothing on the demo board');
  return { summary: textOf(/<summary>([\s\S]*?)<\/summary>/.exec(html)![1]), lines: [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1])), note: textOf(/<p class="case-air-note">([\s\S]*?)<\/p>/.exec(html)![1]) };
}
/** The heading's sections as the app renders them on the demo board, as text: the Heat view's Case bar (its summary,
 *  rows of picks and note) and trace list, and the Signal view's signal trace list. */
function headingSections() {
  madeUpSensorOnBench();
  const caseBar = renderToStaticMarkup(createElement(CaseAirPicks));
  const rows = [...caseBar.matchAll(/<div class="case-air-row">([\s\S]*?)<\/div><\/div>/g)].map((m) => [...m[1].matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((b) => textOf(b[1])));
  return {
    caseSummary: textOf(/<summary>([\s\S]*?)<\/summary>/.exec(caseBar)![1]), caseRows: rows, caseNote: textOf(/<p class="case-air-note">([\s\S]*?)<\/p>/.exec(caseBar)![1]),
    traces: traceList(renderToStaticMarkup(createElement(TraceCheck))), signalTraces: traceList(renderToStaticMarkup(createElement(TraceSignalCheck))),
  };
}

/** The bottom of a view's intro, px from the top (the Device view's headline, line, buttons and hint; the All view's
 *  headline and line; the Heat view's headline, line, Case bar and trace check, open or folded; the Signal view's
 *  headline, line and signal trace list), its box, and the height its content would take uncapped. */
function introBottom(viewport: Viewport, view: View, state: HeadingState = FOLDED): { bottom: number; box: Box; contentHeight: number } {
  const head = ['.device-intro-head'];
  const headingTop = valueOf(head, '--heading-top', viewport);
  const vars: Record<string, number> = headingTop ? { '--heading-top': px(headingTop, viewport) } : {};
  const top = px(valueOf(head, 'top', viewport)!, viewport, vars);
  // Placed from the left (as wide as the room to its right, or its own max-width), or by its width from the right.
  const leftValue = valueOf(head, 'left', viewport)!, right = valueOf(head, 'right', viewport);
  const fromRight = leftValue === 'auto';
  const width = fromRight ? px(valueOf(head, 'width', viewport)!, viewport, {}, viewport.width)
    : right ? viewport.width - px(leftValue, viewport) - px(right, viewport) : Math.min(px(valueOf(head, 'max-width', viewport)!, viewport), viewport.width - px(leftValue, viewport) - SPACE['--space-5']);
  const left = fromRight ? viewport.width - px(right!, viewport) - width : px(leftValue, viewport);
  const titleSelectors = ['.bench-title', '.theme-pop .bench-title', '.device-intro-head .device-intro-title'];
  const titleSize = fontSize(titleSelectors, viewport);
  // The bench's classes in play: panel-open, heading-open.
  const open = (selectors: string[]) => [...selectors, ...(state.panelOpen ? selectors.map((s) => `.panel-open ${s}`) : []), ...(state.headingOpen ? selectors.map((s) => `.heading-open ${s}`) : [])];
  const title = (text: string) => (shown(open(['.bench-title', '.device-intro-head .device-intro-title']), viewport) ? lines(text, titleSize, width, 0.5) * titleSize * 1.08 : 0);
  const hidden = (selector: string) => !shown(open([selector, `.device-intro-head > ${selector}`]), viewport);
  const paragraph = (selector: string, text: string, lineHeight: number) => {
    if (hidden(selector)) return 0;
    const size = fontSize([selector], viewport);
    return px(valueOf([selector], 'margin', viewport)!.split(' ')[0], viewport) + lines(text, size, Math.min(width, px(valueOf([selector], 'max-width', viewport)!, viewport))) * size * lineHeight;
  };
  const sectionBox = (selector: string) => {
    const [padTop, padSide] = sides([selector], 'padding', viewport), border = Math.max(sides([selector, `.theme-pop ${selector}`], 'border', viewport)[0], 0);
    return { margin: px(valueOf([selector], 'margin-top', viewport)!, viewport), padTop, inner: Math.min(width, px(valueOf([selector], 'max-width', viewport)!, viewport)) - 2 * padSide - 2 * border, border };
  };
  const note = (text: string, inner: number) => 2 + lines(text, 13, Math.min(inner, px(valueOf(['.case-air-note'], 'max-width', viewport)!, viewport))) * 13 * 1.4;
  const capped = (selector: string, height: number) => { const cap = valueOf([selector], 'max-height', viewport); return cap ? Math.min(height, px(cap, viewport)) : height; };
  let height: number;
  if (view === 'device') {
    const go = ['.device-intro-go', '.bench-app .device-intro-go'];
    const goSize = fontSize(go, viewport), [goTop, goSide] = sides(go, 'padding', viewport), goBorder = sides(go, 'border', viewport)[0];
    const goMargin = px(valueOf(go, 'margin-top', viewport)!, viewport);
    const goWidths = ['See where it runs hot', 'Try your own board'].map((t) => t.length * 0.6 * goSize + 2 * goSide + 2 * goBorder);
    const actions = goMargin + rowsOf(goWidths, width, 10) * (goSize + 2 * goTop + 2 * goBorder) + (rowsOf(goWidths, width, 10) - 1) * (10 - goMargin);
    height = title('A wireless sensor in the starter box')
      + paragraph('.device-intro-line', 'It measures, then sends the readings over Wi-Fi from its antenna. Each view shows one thing at work: heat, signal, airflow, bending.', 1.45)
      + actions
      + paragraph('.device-intro-hint', `Inside your case (${CASE_FILE.replace(/\.stl$/, '')}). The Case button up top hides it.`, 1.4)
      // The up-front board's license credit, taken on top of the made-up sensor's longer line, so the intro is its tallest.
      + paragraph('.device-intro-credit', `${UP_FRONT_DEMO.credit!.line} Source License`, 1.4);
  } else if (view === 'all') {
    height = title('Everything at once') + paragraph('.device-intro-line', 'Heat, signal, airflow and bending, layered. Click All again to pick which.', 1.45);
  } else {
    const text = headingSections();
    const traceList = sectionBox('.trace-check');
    const traceHeight = (list: ReturnType<typeof headingSections>['traces'], open: boolean) => {
      let height = traceList.margin + lines(list.summary, 13, traceList.inner, 0.6) * 13 * 1.3;
      if (open) {
        const listWidth = traceList.inner - px(valueOf(['.trace-check ul'], 'padding-left', viewport)!, viewport);
        const listHeight = list.lines.reduce((sum, line) => sum + lines(line, 13, listWidth) * 13 * 1.45, 0);
        height += px(valueOf(['.trace-check[open] summary'], 'margin-bottom', viewport)!, viewport) + capped('.trace-check ul', listHeight) + note(list.note, traceList.inner);
      }
      return height;
    };
    if (view === 'radio') {
      height = title('How the antenna sends')
        + paragraph('.device-intro-line', 'Brighter copper carries more current. Tap a part to see if it disturbs the antenna.', 1.45)
        + traceHeight(text.signalTraces, state.sections === 'signal traces');
    } else {
      const caseBar = sectionBox('.case-air');
      let caseHeight = caseBar.margin + 2 * caseBar.padTop + 2 * caseBar.border + lines(text.caseSummary, 13, caseBar.inner, 0.6) * 13 * 1.3;
      if (state.sections === 'case' || state.sections === 'case and traces') {
        // Each row: its label, then its picks wrapping beside it; the rows and the note stack with the rows' gap, and
        // scroll past the rows' cap.
        const pick = ['.pi-modes button'], [pickPad, pickSide] = sides(pick, 'padding', viewport), pickSize = fontSize(pick, viewport), pickBorder = 1;
        const labelWidth = px(valueOf(['.case-air-label'], 'min-width', viewport)!, viewport), rowGap = px(valueOf(['.case-air-row'], 'gap', viewport)!, viewport);
        const pickGap = px(valueOf(['.pi-modes'], 'gap', viewport)!, viewport), rowsGap = px(valueOf(['.case-air-rows'], 'gap', viewport)!, viewport);
        const rowHeights = text.caseRows.map((picks) => {
          const rows = rowsOf(picks.map((p) => p.length * 0.56 * pickSize + 2 * pickSide + 2 * pickBorder), caseBar.inner - labelWidth - rowGap, pickGap);
          return rows * (pickSize * 1.3 + 2 * pickPad + 2 * pickBorder) + (rows - 1) * pickGap;
        });
        const rowsContent = rowHeights.reduce((sum, h) => sum + h + rowsGap, 0) + note(text.caseNote, caseBar.inner);
        caseHeight += px(valueOf(['.case-air-rows'], 'margin-top', viewport)!, viewport) + capped('.case-air-rows', rowsContent);
      }
      height = title('Where it runs hot')
        + paragraph('.device-intro-line', 'Brighter is hotter. Drag the hottest part somewhere else, or tap it to see why.', 1.45)
        + caseHeight + traceHeight(text.traces, state.sections === 'case and traces');
    }
  }
  // With a section open on an upright phone, the heading stops short of the dock's top by the board's least room and
  // scrolls; turned sideways, short of the Drag / Hold bar's footer with the radio picker's slot under it (the bench
  // measures both into --ask-top and --view-controls-height; the picker shows in Everything and Signal).
  const cap = state.headingOpen ? valueOf(['.heading-open .device-intro-head'], 'max-height', viewport)
    : state.sections !== 'folded' ? valueOf(['.device-intro-head:has(details[open])'], 'max-height', viewport) : null;
  const least = valueOf(['.bench-app'], '--board-room-least', viewport);
  const measured: Record<string, number> = cap?.includes('--ask-top') ? { '--ask-top': wideAskBar(viewport).footerTop, '--view-controls-height': view === 'all' || view === 'radio' ? viewControlsHeight(viewport) : 0 } : {};
  const shownHeight = cap ? Math.min(height, px(cap, viewport, { ...vars, ...measured, '--dock-top': state.dockTop!, ...(least ? { '--board-room-least': px(least, viewport) } : {}) })) : height;
  return { bottom: top + shownHeight, box: [left, top, left + width, top + shownHeight], contentHeight: height };
}

/** The bottom of the top bar on a phone: its top padding and its tallest button, the menu's. */
function phoneBarBottom(viewport: Viewport): number {
  const padding = valueOf(['.bench-bar'], 'padding', viewport)!;
  const top = /^max\(([\d.]+)px/.exec(padding) ?? /^([\d.]+)px/.exec(padding);
  return Number(top![1]) + px(valueOf(['.menu-toggle'], 'height', viewport)!, viewport);
}

// ---------------------------------------------------------------- the panels the owner's screens show, sized by the CSS

/** A part's card in the sheet (a callout's card): its line, its reading beside the power steps, and its moves; and how
 *  far down the row of the reading and the power steps starts, px. */
function sheetCard(text: string, moves: string[], width: number, viewport: Viewport): { height: number; movesFit: boolean; powerRowTop: number } {
  const card = ['.callout-card', '.bench-sheet .callout-card', '.theme-pop .callout-card'];
  const [padTop, padSide, padBottom] = sides(card, 'padding', viewport), border = sides(card, 'border', viewport)[0];
  const inner = width - 2 * padSide - 2 * border;
  const line = ['.callout-text', '.bench-sheet .callout-text'];
  const textSize = fontSize(line, viewport);
  const lineMinHeight = valueOf(line, 'min-height', viewport);
  const lineHeight = Math.max(lineMinHeight ? px(lineMinHeight, viewport) : 0, lines(text, textSize, inner - px(valueOf(line, 'padding-right', viewport)!, viewport)) * textSize * 1.35);
  const big = fontSize(['.callout-reading .big', '.bench-sheet .callout-reading .big'], viewport);
  const reading = Math.max(big * 1.1 + 12 * 1.35, 36);
  // Each move's button: its words, its padding (the arrow takes 26 px on the right) and its border.
  const moveSize = fontSize(['.callout-card .fix', '.bench-sheet .fix'], viewport);
  const widths = moves.map((m) => m.length * 0.56 * moveSize + 11 + 26 + 4);
  const wraps = valueOf(['.bench-sheet .fixes'], 'flex-wrap', viewport) === 'wrap' && valueOf(['.bench-sheet .fix'], 'flex', viewport) !== 'none';
  // A row that doesn't wrap scrolls sideways, and whatever passes the card's edge is cut.
  const movesFit = wraps || widths.reduce((sum, w) => sum + w, 0) + 6 * (widths.length - 1) <= inner;
  const rows = moves.length === 0 ? 0 : wraps ? rowsOf(widths.map((w) => Math.min(w, inner)), inner, 6) : 1;
  const movesHeight = rows === 0 ? 0 : 8 + rows * 40 + (rows - 1) * 6;
  return { height: 2 * border + padTop + padBottom + lineHeight + 2 + reading + movesHeight, movesFit, powerRowTop: border + padTop + lineHeight + 2 };
}

/** The part card (Battery): its name, the lens's line on it, what it is, and the catalog part to swap in. */
function partCardHeight(width: number, viewport: Viewport): number {
  const panel = ['.rail-panel', '.theme-pop .rail-panel'];
  const [padTop, padSide, padBottom] = sides(panel, 'padding', viewport), border = sides(panel, 'border', viewport)[0];
  const inner = width - 2 * padSide - 2 * border;
  return 2 * border + padTop + padBottom + 17 * 1.3 + 10 + lines('Stands 6 mm tall, so it blocks the air', 13.5, inner, 0.6) * 13.5 * 1.4
    + 10 + lines('No datasheet behind it. Pick a catalog part:', 12.5, inner) * 12.5 * 1.4 + 6 + (12.5 * 1.4 + 10 + 4);
}

/** What changed since the board was opened, with three changes on it. */
function sinceHeight(viewport: Viewport): number {
  const since = ['.since-card', '.theme-pop .since-card'];
  const [pad] = sides(since, 'padding', viewport), size = fontSize(['.since-card'], viewport);
  return 2 * pad + 2 * sides(since, 'border', viewport)[0] + 13.5 * 1.5 + 6 + 3 * size * 1.5 + 2 * 3 + 6 + 12 * 1.5;
}

/** The file note: its title, the unit line and buttons (as SolidUnitPicks renders them), then what it read. */
function fileNote(width: number, viewport: Viewport) {
  const toast = ['.import-toast', '.theme-pop .import-toast'];
  const [padTop, padSide] = sides(toast, 'padding', viewport), border = sides(toast, 'border', viewport)[0];
  const size = fontSize(['.import-toast'], viewport);
  const inner = width - 2 * padSide - 2 * border;
  madeUpSensorOnBench();
  const markup = renderToStaticMarkup(createElement(SolidUnitPicks, { solidUnit: { device: deviceStore.get().device, reading: { readIn: 'inch', picked: false, canReadIn: ['millimeter', 'centimeter'] } }, onRead: async () => {} }));
  const unitLine = /<p>([^<]*)<\/p>/.exec(markup)![1];
  const buttonWords = [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
  const buttonWidths = buttonWords.map((w) => w.length * 0.56 * 12 + 2 * 10 + 2);
  const buttonRows = rowsOf(buttonWidths, inner, 4);
  const unitPicks = lines(unitLine, size, inner) * size * 1.4 + 4 + buttonRows * (12 * 1.5 + 8 + 2) + (buttonRows - 1) * 4;
  // What it read: its summary line, and on a wider screen (open there) a group of three lines under its heading.
  const whatItRead = 12 * 1.5 + (viewport.width > 640 ? 6 + 11 * 1.5 + 4 + 3 * size * 1.4 : 0);
  const note = BENCH.slice(BENCH.indexOf('<aside key={toast.id}'), BENCH.indexOf('</aside>'));
  const readBeforeButtons = note.indexOf('<details className="import-groups"') < note.indexOf('<SolidUnitPicks');
  const titleOnOneLine = valueOf(['.phone-dock .import-toast > strong'], 'white-space', viewport) === 'nowrap';
  const buttonsBottom = border + padTop + (titleOnOneLine ? 1 : lines(CASE_FILE, size, inner, 0.6)) * size * 1.5 + 6 + (readBeforeButtons ? whatItRead + 6 : 0) + unitPicks;
  // Then what it read (when it comes after the buttons), the Dismiss link, and the note's foot.
  const height = buttonsBottom + (readBeforeButtons ? 0 : 6 + whatItRead) + 6 + 12 * 1.5 + padTop + border;
  return { height, buttonsBottom, buttonWords };
}

/** The live readings: their heading, a row per warm part (the five hottest at most), the antenna, strain and air, and
 *  the line counting the warm parts not listed. */
function readingsHeight(viewport: Viewport, device: Device = demoDevice()): number {
  const panel = ['.rail-panel', '.theme-pop .rail-panel'];
  const [padTop, , padBottom] = sides(panel, 'padding', viewport), border = sides(panel, 'border', viewport)[0];
  const warm = device.parts.filter((p) => p.watts > 0).length, rows = Math.min(5, warm) + 3;
  const [rowPad] = sides(['.readings dl > div'], 'padding', viewport);
  const notListed = warm > 5 ? 4 + fontSize(['.readings .more-parts'], viewport) * 1.5 : 0;
  return 2 * border + padTop + padBottom + fontSize(['.rail-panel h2'], viewport) * 1.3 + 6 + rows * (14 * 1.3 + 2 * rowPad) + (rows - 1) + notListed;
}

/** The height of the panel in front, by what it is (its classes, as the dock sees it). */
function frontHeight(front: NonNullable<DockShows['front']>, width: number, viewport: Viewport): { height: number; movesFit: boolean } {
  if (front.className === 'callout-card') return sheetCard(front.label, front.sheet!.moves.map((move) => moveLabel(move as MoveKind)), width, viewport);
  const height = { 'rail-panel part-info': () => partCardHeight(width, viewport), 'rail-panel readings': () => readingsHeight(viewport), 'since-card': () => sinceHeight(viewport), 'import-toast': () => fileNote(width, viewport).height }[front.className];
  if (!height) throw new Error(`The layout model doesn't size a ${front.className} panel`);
  return { height: height(), movesFit: true };
}

// ---------------------------------------------------------------- the owner's screens, and the ones the review added

const HEAT_ASK = 'I moved bat 18 mm. What runs hot now? I am looking at the heat view';
const TAP_BATTERY = 'Tell me about bat (Battery): how hot does it run? I am looking at the all view';
/** What happened on a screen, in order: a note came up, an answer streamed in, a section of the heading opened, a chip
 *  was used. */
type Step = { note: { className: string; label: string } } | { answer: string } | { openHeading: true } | { pick: string };

/** One of the screens: the view, whether its heading shows (none once a screen is up) and which of its sections the
 *  person opened, whether the trust badge and the radio picker show, the gesture line, what happened, and the panel
 *  the dock should show in front (null for none). */
interface Screen { name: string; view: View; heading: boolean; sections: Sections; trust: boolean; picker: boolean; toast: string | null; steps: Step[]; front: string | null }
const SCREENS: Screen[] = [
  { name: 'What it is', view: 'device', heading: true, sections: 'folded', trust: false, picker: false, toast: null, steps: [], front: null },
  { name: 'Everything', view: 'all', heading: true, sections: 'folded', trust: true, picker: true, toast: null, steps: [], front: null },
  { name: 'Hot spots', view: 'heat', heading: true, sections: 'folded', trust: true, picker: false, toast: null, steps: [], front: null },
  // The move brings what changed; the answer to it brings the hottest part's card, the radio chip's and the readings.
  { name: 'Hot spots after moving the battery', view: 'heat', heading: false, sections: 'folded', trust: true, picker: false, toast: 'Moved the battery 18 mm', steps: [{ note: SINCE_NOTE }, { answer: HEAT_ASK }], front: 'Hottest part on the board' },
  { name: 'Everything after picking the battery', view: 'all', heading: false, sections: 'folded', trust: true, picker: true, toast: 'Picked the battery', steps: [{ answer: 'everything' }, { note: SINCE_NOTE }, { answer: TAP_BATTERY }], front: 'About Battery' },
  { name: 'Everything with the readings picked', view: 'all', heading: false, sections: 'folded', trust: true, picker: true, toast: 'everything', steps: [{ answer: 'everything' }, { note: SINCE_NOTE }, { pick: 'Live' }], front: 'Live' },
  { name: 'Hot spots with a file opened', view: 'heat', heading: true, sections: 'folded', trust: true, picker: false, toast: null, steps: [{ note: SINCE_NOTE }, { note: FILE_NOTE(CASE_FILE) }], front: CASE_FILE },
  // The review's repro: open the Case bar, change a pick (what changed comes up), open the trace list.
  { name: 'Hot spots, Case open after a change', view: 'heat', heading: true, sections: 'case', trust: true, picker: false, toast: null, steps: [{ openHeading: true }, { note: SINCE_NOTE }], front: null },
  { name: 'Hot spots, Case and trace list open after a change', view: 'heat', heading: true, sections: 'case and traces', trust: true, picker: false, toast: null, steps: [{ openHeading: true }, { note: SINCE_NOTE }], front: null },
  // Then its chip: what changed comes up, and the heading's sections close.
  { name: 'Hot spots, what changed brought up from its chip', view: 'heat', heading: true, sections: 'case and traces', trust: true, picker: false, toast: null, steps: [{ openHeading: true }, { note: SINCE_NOTE }, { pick: SINCE_NOTE.label }], front: SINCE_NOTE.label },
];

/** What the dock shows once a screen's steps have happened, as the app's dock chooses. */
function dockAfter(screen: Screen): DockShows {
  const dock = new BenchDock();
  let shows = dock.shows();
  for (const step of screen.steps) {
    if ('note' in step) shows = dock.note(step.note);
    else if ('answer' in step) shows = dock.answer(offlineScreen(step.answer)).at(-1)!;
    else if ('openHeading' in step) shows = dock.openHeading();
    else shows = dock.pick(step.pick);
  }
  return shows;
}

/** Whether the panels behind the one in front are folded away (one at a time) in this container at this size. */
const foldsPanels = (container: '.phone-dock' | '.import-stack', viewport: Viewport) => valueOf([`${container} [data-folded]`], 'display', viewport) === 'none';

/** Whether the scene moves the radio picker into the bench's slot for a view's own controls on a phone (upright, and
 *  with sidewaysToo turned sideways as well). */
const PICKER_IN_SLOT = /<InPhoneSlot id=\{VIEW_CONTROLS_ID\}( sidewaysToo)?>/;
/** The dock's block in the bench's markup. */
const DOCK_MARKUP = BENCH.slice(BENCH.indexOf('className={`phone-dock'), BENCH.indexOf(') : (', BENCH.indexOf('className={`phone-dock')));
/** Whether the bench shows the trust line as a badge: among the dock's chips upright, at the column's foot sideways. */
const BADGE_IN_DOCK = BENCH.includes('{phone && <ViewTrustCard badge />}');
const BADGE_SIDEWAYS = BENCH.includes('<ViewTrustCard badge={phoneEitherWayUp} />');

/** The view tabs at the foot of an upright phone: their top, px. */
function tabsTop(viewport: Viewport): number {
  const tabs = ['.lens-switch', '.theme-pop .lens-switch'];
  const button = px(valueOf(['.lens-switch button'], 'min-height', viewport)!, viewport);
  return viewport.height - px(valueOf(tabs, 'bottom', viewport)!, viewport) - button - 2 * sides(tabs, 'padding', viewport)[0] - 2 * sides(tabs, 'border', viewport)[0];
}

/** The Drag / Hold bar and the toast above it: their heights, the toast's width, and the gap between them, px. */
function askSizes(screen: Screen, width: number, viewport: Viewport) {
  const hints = ['.gesture-hints', '.theme-pop .gesture-hints'];
  const hintsHeight = fontSize(['.gesture-hints'], viewport) * 1.5 + 2 * sides(hints, 'padding', viewport)[0] + 2 * sides(hints, 'border', viewport)[0];
  const caption = ['.gesture-caption', '.theme-pop .gesture-caption'];
  const [capPad, capSide] = sides(caption, 'padding', viewport), capBorder = sides(caption, 'border', viewport)[0];
  const capSize = fontSize(['.gesture-caption'], viewport);
  const toastHeight = screen.toast ? lines(screen.toast, capSize, width - 2 * capSide - 2 * capBorder, 0.6) * capSize * 1.5 + 2 * capPad + 2 * capBorder : 0;
  const toastWidth = screen.toast ? Math.min(width, screen.toast.length * 0.6 * capSize + 2 * capSide + 2 * capBorder) : 0;
  return { hintsHeight, hintsWidth: Math.min(width, 190), toastHeight, toastWidth, gap: px(valueOf(['.bench-ask'], 'gap', viewport)!, viewport) };
}

/** The radio picker's size, px. */
function pickerSize(viewport: Viewport): { width: number; height: number } {
  const size = fontSize(['.field-style-switch button'], viewport), [padTop, padSide] = sides(['.field-style-switch button'], 'padding', viewport);
  const [boxPad] = sides(['.field-style-switch'], 'padding', viewport), border = sides(['.field-style-switch'], 'border', viewport)[0];
  const buttons = ['Arrows', 'Shells', 'Lines'].map((label) => label.length * 0.56 * size + 2 * padSide + 2);
  return { width: buttons.reduce((sum, w) => sum + w, 0) + 2 * 2 + 2 * boxPad + 2 * border, height: size * 1.25 + 2 * padTop + 2 + 2 * boxPad + 2 * border };
}

/** Where the radio picker floats on a wide or sideways screen, px, under the heading's bottom: in the slot for a view's
 *  own controls where that slot is placed (from the right, the gap above as its padding), or on its own, placed from
 *  the left (centered on that point where it is moved back by half its width) or from the right. */
function pickerBox(viewport: Viewport, introBottomPx: number): Box {
  const slot = ['.view-controls'], inSlot = valueOf(slot, 'position', viewport) === 'absolute';
  const picker = inSlot ? slot : ['.field-style-switch'], size = pickerSize(viewport), vars = { '--intro-bottom': Math.round(introBottomPx) };
  const left = valueOf(picker, 'left', viewport) ?? 'auto', centered = valueOf(picker, 'transform', viewport) === 'translateX(-50%)';
  const x = left === 'auto' ? viewport.width - px(valueOf(picker, 'right', viewport)!, viewport) - size.width : px(left, viewport, {}, viewport.width) - (centered ? size.width / 2 : 0);
  const top = px(valueOf(picker, 'top', viewport)!, viewport, vars) + (inSlot ? px(valueOf(slot, 'padding-top', viewport)!, viewport) : 0);
  return [x, top, x + size.width, top + size.height];
}
/** The slot for a view's own controls on a sideways screen with the radio picker in it: its height, the gap above the
 *  picker (its padding) included, px. */
const viewControlsHeight = (viewport: Viewport) => px(valueOf(['.view-controls'], 'padding-top', viewport)!, viewport) + pickerSize(viewport).height;

/** The Drag / Hold bar on a wider screen, px: the footer's top (with no gesture line showing, the bar is all it holds),
 *  the bar, and its "Let an AI compose" button. On a desktop the bar runs centered along the foot, its items Drag,
 *  Hold and Right-click with their 16 px glyphs, the 1–5 F Z keys, the / key and the button, in one row. On a phone
 *  turned sideways (the footer placed from the right) it sits at the foot of the right-hand column, as wide as the
 *  footer, its items Drag, Hold, Type and the button wrapping onto rows. Widths come from the words. */
function wideAskBar(viewport: Viewport): { footerTop: number; bar: Box; compose: Box } {
  const hints = ['.gesture-hints', '.theme-pop .gesture-hints'], size = fontSize(['.gesture-hints'], viewport);
  const [padTop, padRight, padBottom, padLeft] = sides(hints, 'padding', viewport), border = sides(hints, 'border', viewport)[0];
  const gaps = valueOf(['.gesture-hints'], 'gap', viewport)!.split(/\s+/), rowGap = px(gaps[0], viewport), itemGap = px(gaps.at(-1)!, viewport);
  const glyphItem = (word: string) => 16 + px(valueOf(['.gesture-hints span'], 'gap', viewport)!, viewport) + word.length * 0.6 * size;
  const key = ['.gesture-hints kbd'], [, keySide] = sides(key, 'padding', viewport), keyWidth = 0.6 * fontSize(key, viewport) + 2 * keySide + 2;
  const keys = 4 * keyWidth + 4 * 0.56 * size;
  const toggle = ['.gesture-hints .key-toggle'], [toggleTop, toggleSide] = sides(toggle, 'padding', viewport), toggleSize = fontSize(['.key-toggle'], viewport);
  const composeWidth = 'Let an AI compose'.length * 0.56 * toggleSize + 2 * toggleSide + 2, composeHeight = toggleSize * 1.2 + 2 * toggleTop + 2;
  const bottom = viewport.height - px(valueOf(['.bench-ask'], 'bottom', viewport)!, viewport);
  const fromRight = valueOf(['.bench-ask'], 'left', viewport) === 'auto';
  if (!fromRight) {
    const items = [glyphItem('Drag'), glyphItem('Hold'), glyphItem('Right-click'), keys, keyWidth, composeWidth];
    const width = items.reduce((sum, w) => sum + w, 0) + itemGap * (items.length - 1) + padLeft + padRight + 2 * border;
    const height = Math.max(size * 1.5, composeHeight) + padTop + padBottom + 2 * border;
    const left = (viewport.width - width) / 2, composeRight = left + width - border - padRight;
    return { footerTop: bottom - height, bar: [left, bottom - height, left + width, bottom], compose: [composeRight - composeWidth, bottom - height + border + padTop, composeRight, bottom - border - padBottom] };
  }
  // Sideways: the items wrap in the footer's width (flex-wrap), one row after another.
  const width = px(valueOf(['.bench-ask'], 'width', viewport)!, viewport), right = viewport.width - px(valueOf(['.bench-ask'], 'right', viewport)!, viewport);
  const inner = width - padLeft - padRight - 2 * border;
  // The button's rows taken at a 1.5 line height with the pop theme's 2 px border, a little over what Chromium draws
  // (32.75 px at 844 x 390), so the model's bar is never shorter than the real one.
  const wrappedComposeHeight = toggleSize * 1.5 + 2 * toggleTop + 4;
  const items = [{ w: glyphItem('Drag'), h: size * 1.5 }, { w: glyphItem('Hold'), h: size * 1.5 }, { w: 'Type'.length * 0.56 * size, h: size * 1.5 }, { w: composeWidth, h: wrappedComposeHeight }];
  const rows: Array<{ w: number; h: number }> = [];
  for (const item of items) {
    const row = rows.at(-1);
    if (row && row.w + itemGap + item.w <= inner) { row.w += itemGap + item.w; row.h = Math.max(row.h, item.h); } else rows.push({ ...item });
  }
  const height = rows.reduce((sum, row) => sum + row.h, 0) + rowGap * (rows.length - 1) + padTop + padBottom + 2 * border;
  const top = bottom - height, left = right - width;
  // The button wraps onto the last row, centered in it.
  const composeLeft = left + width / 2 - composeWidth / 2;
  return { footerTop: top, bar: [left, top, right, bottom], compose: [composeLeft, bottom - border - padBottom - wrappedComposeHeight, composeLeft + composeWidth, bottom - border - padBottom] };
}

/** The trust line's height: one line as a badge, or its label over its line as a card (Hot spots' and Everything's lines). */
function trustHeight(view: View, width: number, viewport: Viewport, badge: boolean): number {
  if (badge) return px(valueOf(['.view-trust-badge > button'], 'min-height', viewport)!, viewport) + 2;
  const trust = viewTrust(view === 'all' ? 'all' : 'heat', demoDevice(), null, true)!;
  const [padTop, padSide] = sides(['.view-trust'], 'padding', viewport);
  return 2 * padTop + 2 + 11 * 1.4 + lines(trust.line, 11.5, width - 2 * padSide - 2) * 11.5 * 1.4;
}

/** The trust badge's width, px: its one word as the badge's button sets it (semibold capitals with letter spacing). */
function badgeWidth(view: View, viewport: Viewport): number {
  const word = TRUST_WORD[viewTrust(view === 'all' ? 'all' : 'heat', demoDevice(), null, true)!.kind];
  const button = ['.view-trust-badge > button'], size = fontSize(button, viewport), [, side] = sides(button, 'padding', viewport);
  return word.length * (0.62 + parseFloat(valueOf(button, 'letter-spacing', viewport)!)) * size + 2 * side + 2;
}

/** The chips of the folded panels in the row beside the badge: each one's width by its words (up to the chip's cap),
 *  the rows they take (one where the row scrolls sideways), and whether they run past the row (so it scrolls). */
function chipsRow(labels: string[], room: number, viewport: Viewport) {
  const chip = ['.dock-chip', '.theme-pop .dock-chip'], size = fontSize(['.dock-chip'], viewport), [, side] = sides(chip, 'padding', viewport), border = sides(chip, 'border', viewport)[0];
  const cap = valueOf(['.dock-chip'], 'max-width', viewport)!;
  const capPx = px(cap.replace(/100%/g, `${room}px`).replace(/([\d.]+)em/g, (_, n: string) => `${Number(n) * size}px`), viewport);
  const widths = labels.map((label) => Math.min(capPx, label.length * 0.56 * size + 2 * side + 2 * border));
  const gap = px(valueOf(['.dock-chips'], 'gap', viewport)!, viewport);
  const scrolls = valueOf(['.dock-chip-row'], 'overflow-x', viewport) === 'auto' && valueOf(['.dock-chip-row'], 'flex-wrap', viewport) !== 'wrap';
  const rows = labels.length === 0 ? 0 : scrolls || valueOf(['.dock-chips'], 'flex-wrap', viewport) !== 'wrap' ? 1 : rowsOf(widths, room, gap);
  const total = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, labels.length - 1);
  return { widths, capPx, rows, scrolls, runsPast: total > room, height: px(valueOf(['.dock-chip'], 'min-height', viewport)!, viewport) + 2 * border };
}

/** Everything that floats over the board on an upright phone (px boxes by name), the bottom of what is above the board,
 *  where the view tabs start, what the dock shows, the heading as laid out, the chips' row, and whether the card in
 *  front's moves fit. */
interface Floating {
  boxes: Array<{ name: string; box: Box; panel?: boolean }>; aboveBottom: number; tabsTop: number; shows: DockShows;
  heading: ReturnType<typeof introBottom> | null; dockTop: number; chips: ReturnType<typeof chipsRow> | null; movesFit: boolean;
}

function uprightFloating(screen: Screen, viewport: Viewport): Floating {
  const W = viewport.width, H = viewport.height;
  const shows = dockAfter(screen);
  const boxes: Floating['boxes'] = [];
  let movesFit = true, chips: Floating['chips'] = null;
  // The dock: one column stacked from its foot up, in the markup's order read upward (the view's controls, the ask
  // bar, the sheet's and the notes' one panel, the chips with the Estimated badge).
  const order = ['{panelChips}', '{notes}', 'id={SHEET_ID}', '{askFooter}', 'id={VIEW_CONTROLS_ID}'].map((piece) => DOCK_MARKUP.indexOf(piece));
  expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), 'the dock\'s order in bench.tsx').toBe(true);
  expect(valueOf(['.phone-dock'], 'position', viewport)).toBe('fixed');
  const left = px(valueOf(['.phone-dock'], 'left', viewport)!, viewport), width = W - left - px(valueOf(['.phone-dock'], 'right', viewport)!, viewport);
  const gap = px(valueOf(['.phone-dock'], 'gap', viewport)!, viewport);
  let bottom = H - px(valueOf(['.phone-dock'], 'bottom', viewport)!, viewport);
  const stack = (name: string, height: number, boxWidth = width, panel = false) => {
    const x = left + (width - boxWidth) / 2;
    boxes.push({ name, box: [x, bottom - height, x + boxWidth, bottom], panel });
    bottom -= height + gap;
  };
  const picker = pickerSize(viewport);
  if (screen.picker && PICKER_IN_SLOT.test(SCENE)) stack('radio picker', picker.height, picker.width);
  const ask = askSizes(screen, width, viewport);
  const hintsTop = bottom - ask.hintsHeight;
  boxes.push({ name: 'Drag / Hold bar', box: [left + (width - ask.hintsWidth) / 2, hintsTop, left + (width + ask.hintsWidth) / 2, bottom] });
  if (screen.toast) boxes.push({ name: 'toast', box: [left + (width - ask.toastWidth) / 2, hintsTop - ask.gap - ask.toastHeight, left + (width + ask.toastWidth) / 2, hintsTop - ask.gap] });
  bottom = hintsTop - (screen.toast ? ask.gap + ask.toastHeight : 0) - gap;
  if (shows.front) {
    const cap = px(valueOf(['.phone-dock'], '--dock-panel-most', viewport)!, viewport);
    const front = frontHeight(shows.front, width, viewport);
    movesFit = front.movesFit;
    stack(shows.front.label, Math.min(cap, front.height), width, true);
  }
  // Every other panel on the page folds into a chip.
  expect(foldsPanels('.phone-dock', viewport), 'the dock folds the panels behind the one in front').toBe(true);
  const badge = screen.trust && BADGE_IN_DOCK;
  const chipLabels = shows.chips;
  if (badge || chipLabels.length > 0) {
    const badgeW = badge ? badgeWidth(screen.view, viewport) : 0, rowGap = px(valueOf(['.dock-chips'], 'gap', viewport)!, viewport);
    chips = chipsRow(chipLabels, width - (badge ? badgeW + rowGap : 0), viewport);
    const rowHeight = Math.max(badge ? trustHeight(screen.view, width, viewport, true) : 0, chips.rows * chips.height + Math.max(0, chips.rows - 1) * rowGap);
    if (badge) boxes.push({ name: 'Estimated', box: [left, bottom - rowHeight, left + badgeW, bottom] });
    if (chipLabels.length) boxes.push({ name: 'chips', box: [left + (badge ? badgeW + rowGap : 0), bottom - rowHeight, left + width, bottom] });
    bottom -= rowHeight + gap;
  }
  const dockTop = bottom + gap;
  // The heading, laid out in the bench's state (panel-open, heading-open with the dock's top).
  const heading = screen.heading ? introBottom(viewport, screen.view, { panelOpen: shows.front !== null, headingOpen: shows.headingOpen, sections: shows.headingOpen ? screen.sections : 'folded', dockTop }) : null;
  if (heading) boxes.unshift({ name: 'heading', box: heading.box });
  return { boxes, aboveBottom: Math.max(phoneBarBottom(viewport), heading?.bottom ?? 0), tabsTop: tabsTop(viewport), shows, heading, dockTop, chips, movesFit };
}


/** The notes column on a wide or sideways screen: its box and gap, px. */
function notesColumn(viewport: Viewport, introBottomPx: number) {
  const stack = ['.import-stack'];
  const vars: Record<string, number> = { '--intro-bottom': Math.round(introBottomPx) };
  const top = px(valueOf(stack, 'top', viewport)!, viewport, vars);
  const bottomInset = px(valueOf(stack, 'bottom', viewport)!, viewport, vars);
  const minHeight = valueOf(stack, 'min-height', viewport);
  const height = Math.max(viewport.height - bottomInset - top, minHeight && minHeight !== '0' ? px(minHeight, viewport) : 0);
  const left = px(valueOf(stack, 'left', viewport)!, viewport);
  const width = px(valueOf(stack, 'width', viewport)!, viewport);
  const gap = px(valueOf(stack, 'gap', viewport)!, viewport);
  return { top, height, left, width, gap, box: [left, top, left + width, top + height] as Box };
}
/** The file note in the notes column of a wide or sideways screen, below the taller intro (the Device view's or Heat's). */
function noteInColumn(viewport: Viewport) {
  const intro = [introBottom(viewport, 'device'), introBottom(viewport, 'heat')].reduce((a, b) => (a.bottom > b.bottom ? a : b));
  const column = notesColumn(viewport, intro.bottom);
  const trust = trustHeight('heat', column.width, viewport, BADGE_SIDEWAYS && viewport.height <= 500);
  const note = fileNote(column.width, viewport);
  // One note at a time where the column folds the rest away (their chips in a row above it); else "what changed"
  // stacks under the note.
  const folds = foldsPanels('.import-stack', viewport);
  const chipsRow = folds ? px(valueOf(['.dock-chip'], 'min-height', viewport)!, viewport) + 3 + column.gap : 0;
  const notesRoom = column.height - trust - column.gap - chipsRow;
  const cap = valueOf(['.import-toast'], 'max-height', viewport)!;
  return {
    intro, column, trust, notesRoom, notesHeight: note.height + (folds ? 0 : sinceHeight(viewport) + column.gap),
    toastCap: cap === 'none' ? Infinity : px(cap, viewport), buttonsBottom: note.buttonsBottom, buttonWords: note.buttonWords,
  };
}

/**
 * Where the device's board and its case are drawn, px [left, top, right, bottom], at the resting view, framed as the
 * scene frames it (frameDevice): fitted clear of the page's boxes at every pose of the opening move.
 */
function drawnBoxes(viewport: Viewport, pageBoxes: Box[], device: Device = demoDevice()): { board: Box; case: Box } {
  const fromLook = ([x, y, z]: Point3): Point3 => [x, y - CAMERA_TARGET_Y_MM, z];
  const framed = framedCornersMm(device).map(fromLook);
  const fit = frameDevice(viewport.width, viewport.height, pageBoxes, framed, OPENING_POSES);
  const { lengthMm: L, widthMm: W } = device.board;
  const board = ([[-L / 2, 0, -W / 2], [L / 2, 0, -W / 2], [-L / 2, 0, W / 2], [L / 2, 0, W / 2]] as Point3[]).map(fromLook);
  return { board: projectedBox(viewport.width, viewport.height, board, REST_VIEW, fit), case: projectedBox(viewport.width, viewport.height, framed, REST_VIEW, fit) };
}

/** The bottom of the top bar on a wider screen (a desktop, a phone turned sideways): its padding and its menu button. */
const wideBarBottom = (viewport: Viewport) => 2 * SPACE['--space-4'] + px(valueOf(['.menu-toggle'], 'height', viewport)!, viewport);
/** The page's boxes on a wider screen, as the scene reads them: the top bar, the heading, the notes column (when it
 *  holds a note), the radio picker under the heading, and the Drag / Hold bar. */
const widePageBoxes = (viewport: Viewport, heading: Box, ...more: Array<Box | null>): Box[] =>
  [[0, 0, viewport.width, wideBarBottom(viewport)], heading, ...more.filter((b): b is Box => b !== null), wideAskBar(viewport).bar];

/** An upright phone's framing: the case fitted between what is above it and the dock's top, as the scene measures them. */
function settledOnPhone(viewport: Viewport, floating: Floating) {
  const panelsBelowTop = Math.min(viewport.height, floating.dockTop);
  const pageBoxes: Box[] = [[0, 0, viewport.width, floating.aboveBottom], [0, panelsBelowTop, viewport.width, viewport.height], ...floating.boxes.map((b) => b.box)];
  return { panelsBelowTop, ...drawnBoxes(viewport, pageBoxes) };
}

/** The offset copies a text-shadow draws behind a headline: shadows with no blur and a nonzero offset. */
function offsetCopies(textShadow: string | null): number {
  if (!textShadow || textShadow === 'none') return 0;
  return textShadow.split(/,(?![^(]*\))/).filter((shadow) => {
    const lengths = shadow.replace(/rgba?\([^)]*\)/g, '').trim().split(/\s+/).filter((part) => /^-?[\d.]+(px)?$/.test(part)).map(parseFloat);
    return (lengths[2] ?? 0) === 0 && (lengths[0] !== 0 || lengths[1] !== 0);
  }).length;
}


/** The bench's notes column block in the markup, and whether the sheet of cards sits in it (sideways, every panel
 *  goes through the column's one-at-a-time rule) with the cards and rail panels moved into it on a phone either way up. */
const COLUMN_MARKUP = BENCH.slice(BENCH.indexOf('className="import-stack"'), BENCH.indexOf('</div>', BENCH.indexOf('className="import-stack"')));
const SHEET_SIDEWAYS = COLUMN_MARKUP.includes('id={SHEET_ID}')
  && (LIBRARY.match(/<InPhoneSlot id=\{SHEET_ID\} sidewaysToo>/g)?.length ?? 0) === 3 && PART_INFO.includes('<InPhoneSlot id={SHEET_ID} sidewaysToo>');

/** Sideways, after a screen's steps: the panels showing at once, the one in front, and how the column's chips, front
 *  panel and trust badge fit its height (the front scrolls in the room left where the column lets it shrink). */
function sidewaysColumn(screen: Screen) {
  const viewport = SIDEWAYS;
  const column = notesColumn(viewport, introBottom(viewport, screen.view).bottom);
  const shows = dockAfter(screen);
  // Where the sheet isn't in the column, an answer's cards float beside their pins and its rail panels at the right.
  const showing = SHEET_SIDEWAYS ? (shows.front ? 1 : 0) : (shows.front && shows.front.sheet === null ? 1 : 0) + shows.sheetPanels;
  const trust = trustHeight(screen.view, column.width, viewport, BADGE_SIDEWAYS);
  const chips = chipsRow(shows.chips, column.width, viewport);
  const chipsHeight = chips.rows * chips.height;
  const front = shows.front ? frontHeight(shows.front, column.width, viewport).height : 0;
  const room = column.height - trust - chipsHeight - column.gap * (chips.rows ? 2 : 1);
  const shrinks = ['.import-stack > .import-notes > *', '.import-stack > .bench-sheet > *'].every((panel) => valueOf([panel], 'min-height', viewport) === '0' && valueOf([panel], 'overflow-y', viewport) === 'auto');
  const shownFront = shrinks ? Math.min(front, room) : front;
  return { column, shows, showing, trust, chips, front, room, shrinks, used: chipsHeight + shownFront + trust + column.gap * (chips.rows ? 2 : 1) };
}


describe('Fix round 13, H2: the file note and its buttons stay in view above the trust card', () => {
  beforeAll(madeUpSensorOnBench);

  it('the notes scroll in their own box above the trust card, which no longer sits over them', () => {
    expect(LIVE_CSS.some((r) => r.selectors.some((s) => s.includes('view-trust')) && r.declarations.get('position')?.value === 'sticky')).toBe(false);
    expect(valueOf(['.import-notes'], 'overflow-y', DESKTOP)).toBe('auto');
    expect(valueOf(['.import-notes'], 'min-height', DESKTOP)).toBe('0');
    expect(valueOf(['.import-stack > .view-trust'], 'flex-shrink', DESKTOP)).toBe('0');
    expect(valueOf(['.import-stack'], 'overflow-y', DESKTOP)).toBeNull();
    // The note's buttons come right after its title, before what it read; the notes come before the trust card.
    const note = BENCH.slice(BENCH.indexOf('<aside key={toast.id}'), BENCH.indexOf('</aside>'));
    expect(note.indexOf('<SolidUnitPicks')).toBeGreaterThan(note.indexOf('<strong>'));
    expect(note.indexOf('<SolidUnitPicks')).toBeLessThan(note.indexOf('<ImportGroups'));
    expect(COLUMN_MARKUP.indexOf('{notes}')).toBeGreaterThan(0);
    expect(BENCH.slice(BENCH.indexOf('className="import-stack"')).indexOf('{notes}')).toBeLessThan(BENCH.slice(BENCH.indexOf('className="import-stack"')).indexOf('<ViewTrustCard'));
  });

  it.each([DESKTOP, SIDEWAYS])('at $name, the note\'s buttons are in view and tappable without scrolling', (viewport) => {
    const at = noteInColumn(viewport);
    console.log(`${viewport.name}: intro bottom ${Math.round(at.intro.bottom)} px; notes column x ${at.column.left}..${at.column.left + at.column.width}, y ${Math.round(at.column.top)}..${Math.round(at.column.top + at.column.height)}; trust ${Math.round(at.trust)} px; room for notes ${Math.round(at.notesRoom)} px; buttons (${at.buttonWords.join(', ')}) end ${Math.round(at.buttonsBottom)} px into the note`);
    expect(at.buttonWords).toEqual(['Inches', 'Millimeters', 'Centimeters']);
    // Sideways the intro is a band beside the column, not above it: it must clear the column instead.
    if (at.intro.box[0] < at.column.left + at.column.width) expect(at.column.top).toBeGreaterThanOrEqual(at.intro.bottom);
    else expect(at.intro.box[0]).toBeGreaterThanOrEqual(at.column.left + at.column.width + 8);
    expect(at.column.top + at.column.height).toBeLessThanOrEqual(viewport.height);
    expect(at.buttonsBottom + 4).toBeLessThanOrEqual(at.notesRoom);
    expect(at.buttonsBottom + 4).toBeLessThanOrEqual(at.toastCap);
  });

  it('sideways, the headline, Case bar and notes leave the board readable and keep above the ask bar', () => {
    const at = noteInColumn(SIDEWAYS);
    const board = drawnBoxes(SIDEWAYS, widePageBoxes(SIDEWAYS, at.intro.box, at.column.box)).board;
    const covered = (overlapArea(at.intro.box, board) + overlapArea(at.column.box, board)) / area(board);
    console.log(`phone sideways: board drawn at x ${rounded(board)} (left, top, right, bottom); the intro and notes cover ${(100 * covered).toFixed(1)} % of it`);
    expect(covered).toBeLessThanOrEqual(0.05);
    // The Drag / Hold bar sits at the foot of the right-hand column, so the notes column runs to the screen's foot
    // beside it.
    expect(at.column.top + at.column.height).toBeLessThanOrEqual(SIDEWAYS.height - SPACE['--space-5']);
    expect(overlapArea(at.column.box, wideAskBar(SIDEWAYS).bar)).toBe(0);
  });

  it('at 1440 x 900 the notes still cover little of the board, as before', () => {
    const at = noteInColumn(DESKTOP);
    const board = drawnBoxes(DESKTOP, widePageBoxes(DESKTOP, at.intro.box, at.column.box)).board;
    console.log(`desktop: board drawn at x ${rounded(board)}; the notes column covers ${(100 * overlapArea(at.column.box, board) / area(board)).toFixed(1)} % of it`);
    expect(overlapArea(at.column.box, board) / area(board)).toBeLessThanOrEqual(0.1);
  });
});

describe('Fix rounds 14 and 15: on a phone the board keeps the middle, and one panel shows at a time', () => {
  beforeAll(madeUpSensorOnBench);

  const cases = UPRIGHT.flatMap((viewport) => SCREENS.map((screen) => ({ viewport, screen, label: `${viewport.name}, ${screen.name}` })));

  it.each(cases)('$label: nothing overlaps or leaves the screen, and the board fills the room left', ({ viewport, screen }) => {
    const floating = uprightFloating(screen, viewport);
    const settled = settledOnPhone(viewport, floating);
    const share = (settled.case[2] - settled.case[0]) / viewport.width;
    console.log(`${viewport.name}, ${screen.name}: case drawn ${rounded(settled.case)} (${Math.round(100 * share)} % of the width) in the room ${Math.round(floating.aboveBottom)}..${Math.round(settled.panelsBelowTop)}; in front: ${floating.shows.front?.label ?? 'none'}; chips: ${floating.shows.chips.join(' | ') || 'none'}; ${floating.boxes.map((b) => `${b.name} ${rounded(b.box)}`).join('; ')}`);
    // The panel in front is the one the person's last move or tap called up, as the app's dock picks it.
    expect(floating.shows.front?.label ?? null, 'the panel in front').toBe(screen.front);
    // One panel at a time.
    expect(floating.boxes.filter((b) => b.panel).length, 'panels showing at once').toBeLessThanOrEqual(1);
    // No two boxes overlap, and each sits inside the screen above the view tabs.
    for (const [i, a] of floating.boxes.entries()) {
      expect(a.box[0], `${a.name}'s left edge`).toBeGreaterThanOrEqual(0);
      expect(a.box[2], `${a.name}'s right edge`).toBeLessThanOrEqual(viewport.width);
      expect(a.box[1], `${a.name}'s top`).toBeGreaterThanOrEqual(0);
      expect(a.box[3], `${a.name}'s foot, above the view tabs`).toBeLessThanOrEqual(floating.tabsTop);
      for (const b of floating.boxes.slice(i + 1)) expect(overlapArea(a.box, b.box), `${a.name} over ${b.name}`).toBe(0);
    }
    // Nothing floats over the board: the case is drawn in the room between the boxes above and below it, and it fills
    // most of the width (the owner's Hot spots screen drew it at a third of the width between the heading and the trust card).
    for (const b of floating.boxes) expect(overlapArea(b.box, settled.case) / area(settled.case), `${b.name} over the board`).toBeLessThanOrEqual(0.02);
    // 0.3.1's resting view stands further round, so a fan on the case's side shows its face: a wide board's case is drawn a
    // little deeper there and, under a panel, a little narrower (0.47 of the width at 402 x 664 with Hot spots in front,
    // against 0.55 before), still well past the third the owner's screen showed. The up-front board clears 0.55 on every
    // upright phone (tests/live_first_view.test.ts).
    expect(share, 'the case\'s drawn width, as a share of the screen\'s').toBeGreaterThanOrEqual(0.45);
    // The toast, one at a time, sits above the Drag / Hold bar.
    const toasts = floating.boxes.filter((b) => b.name === 'toast'), hints = floating.boxes.find((b) => b.name === 'Drag / Hold bar')!;
    expect(toasts.length).toBe(screen.toast ? 1 : 0);
    if (toasts.length) expect(toasts[0].box[3], 'the toast\'s foot, above the Drag / Hold bar').toBeLessThanOrEqual(hints.box[1] - 4);
  });

  it.each(cases.filter(({ screen }) => screen.sections !== 'folded'))('$label: the heading\'s open sections scroll before the board gives up its least room', ({ viewport, screen }) => {
    const floating = uprightFloating(screen, viewport);
    const heading = floating.heading!;
    const least = valueOf(['.bench-app'], '--board-room-least', viewport);
    console.log(`${viewport.name}, ${screen.name}: heading ${Math.round(heading.contentHeight)} px of content shown in ${Math.round(heading.box[3] - heading.box[1])} px; dock top ${Math.round(floating.dockTop)}; heading open: ${floating.shows.headingOpen}`);
    expect(least, 'the board\'s least room under an open heading').not.toBeNull();
    if (floating.shows.headingOpen) {
      // The dock shows no panel while the heading's sections are open, and the heading stops the least room short of it.
      expect(floating.shows.front).toBeNull();
      expect(floating.dockTop - heading.bottom).toBeGreaterThanOrEqual(px(least!, viewport) - 1);
      expect(valueOf(['.heading-open .device-intro-head'], 'overflow-y', viewport)).toBe('auto');
    } else expect(heading.contentHeight, 'a chip closed the heading\'s sections').toBeLessThan(200);
  });

  it.each(cases.filter(({ screen }) => screen.trust))('$label: Estimated is a one-line badge at the left edge, sized by its word', ({ viewport, screen }) => {
    const floating = uprightFloating(screen, viewport);
    const badge = floating.boxes.find((b) => b.name === 'Estimated')!;
    const settled = settledOnPhone(viewport, floating);
    console.log(`${viewport.name}, ${screen.name}: Estimated ${rounded(badge.box)}; case ${rounded(settled.case)}`);
    expect(badge.box[3] - badge.box[1], 'the Estimated row\'s height').toBeLessThanOrEqual(34);
    expect(badge.box[0], 'at the left edge').toBeLessThanOrEqual(16);
    expect(badge.box[1], 'below the board, at the top of the dock').toBeGreaterThanOrEqual(settled.case[3]);
    // Its full line opens above it when tapped, without moving anything.
    expect(valueOf(['.view-trust-line'], 'position', viewport)).toBe('absolute');
  });

  it.each(cases.filter(({ screen }) => screen.steps.length > 0))('$label: the chips keep to one row, each named by its panel\'s own words', ({ viewport, screen }) => {
    const floating = uprightFloating(screen, viewport);
    const chips = floating.chips!;
    console.log(`${viewport.name}, ${screen.name}: chips ${floating.shows.chips.map((label, i) => `"${label}" ${Math.round(chips.widths[i])} px`).join(', ')}; ${chips.rows} row${chips.rows === 1 ? '' : 's'}${chips.scrolls && chips.runsPast ? ', scrolls sideways' : ''}`);
    expect(chips.rows, 'rows of chips').toBeLessThanOrEqual(1);
    // A chip shortens a long name to its cap; its title gives the name whole.
    expect(chips.widths.every((w) => w <= chips.capPx)).toBe(true);
    expect(valueOf(['.dock-chip'], 'text-overflow', viewport)).toBe('ellipsis');
    expect(BENCH).toContain('title={chip.label}');
  });

  it.each(cases.filter(({ screen }) => screen.picker))('$label: the radio picker sits with the view tabs', ({ viewport, screen }) => {
    const floating = uprightFloating(screen, viewport);
    const picker = floating.boxes.find((b) => b.name === 'radio picker')!;
    console.log(`${viewport.name}, ${screen.name}: radio picker ${rounded(picker.box)}; the view tabs start at ${Math.round(floating.tabsTop)}`);
    // Right above the tabs that pick the view it belongs to, centered over them.
    expect(floating.tabsTop - picker.box[3], 'gap between the picker and the view tabs').toBeLessThanOrEqual(8);
    expect(Math.abs((picker.box[0] + picker.box[2]) / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
  });

  it.each(cases.filter(({ screen }) => screen.front === 'Hottest part on the board'))('$label: the hottest part\'s moves are never cut', ({ viewport, screen }) => {
    expect(uprightFloating(screen, viewport).movesFit, '"Pour copper on four layers" fits or wraps').toBe(true);
  });

  it.each([...UPRIGHT, SIDEWAYS])('at $name, every headline renders once: no offset copy behind any of them', (viewport) => {
    // Each headline on its own (the screen's, and the view's opening one), its shadow by its own most specific rule.
    const headlines = [
      { name: 'the screen\'s headline', display: ['.bench-title', '.theme-pop .bench-title'], shadow: '.theme-pop .bench-title' },
      { name: 'the view\'s opening headline', display: ['.bench-title', '.device-intro-head .device-intro-title'], shadow: '.theme-pop .device-intro-head .device-intro-title' },
    ];
    for (const headline of headlines) {
      const copies = shown(headline.display, viewport) ? offsetCopies(valueOf([headline.shadow], 'text-shadow', viewport) ?? valueOf(['.theme-pop .bench-title'], 'text-shadow', viewport)) : 0;
      expect(copies, `${headline.name}'s offset copies`).toBe(0);
    }
    const intro = BENCH.indexOf('className="device-intro-head lens-intro"');
    expect(BENCH.slice(intro, BENCH.indexOf('</div>', intro)).match(/<h1/g)?.length).toBe(1);
  });

  it.each(UPRIGHT)('at $name, a file note in the dock keeps its buttons in view without scrolling the panel', (viewport) => {
    const note = fileNote(viewport.width - 16, viewport);
    const cap = valueOf(['.phone-dock'], '--dock-panel-most', viewport);
    expect(cap, 'the dock caps a panel\'s height').not.toBeNull();
    console.log(`${viewport.name}: file note ${Math.round(note.height)} px, its buttons end ${Math.round(note.buttonsBottom)} px in, panel cap ${Math.round(px(cap!, viewport))} px`);
    expect(note.buttonsBottom + 4).toBeLessThanOrEqual(px(cap!, viewport));
  });

  it.each(SCREENS.filter((screen) => screen.steps.length > 0 && !screen.steps.some((step) => 'openHeading' in step)))('sideways, $name: one panel at a time in the notes column, and nothing runs past its foot', (screen) => {
    const at = sidewaysColumn(screen);
    console.log(`phone sideways, ${screen.name}: ${at.showing} panel(s) showing; in front ${at.shows.front?.label ?? 'none'} (${Math.round(at.front)} px) over ${at.chips.rows} row of chips, ${Math.round(at.used)} of the column's ${Math.round(at.column.height)} px${at.shrinks ? '; the panel scrolls in the room left' : ''}`);
    expect(at.showing, 'panels showing at once').toBeLessThanOrEqual(1);
    expect(at.shows.front?.label ?? null).toBe(screen.front);
    expect(at.used, 'the column\'s chips, panel and badge, against its height').toBeLessThanOrEqual(at.column.height);
    expect(at.column.top + at.column.height).toBeLessThanOrEqual(SIDEWAYS.height);
  });

  it('sideways, Estimated is a badge at the column\'s foot, and the picker sits under the view\'s controls', () => {
    const at = noteInColumn(SIDEWAYS);
    console.log(`phone sideways: Estimated ${Math.round(at.trust)} px tall at the column's foot (y ${Math.round(at.column.top + at.column.height - at.trust)}); the note alone, ${Math.round(at.notesHeight)} px, scrolls in ${Math.round(at.notesRoom)} px of room`);
    expect(foldsPanels('.import-stack', SIDEWAYS)).toBe(true);
    expect(at.trust).toBeLessThanOrEqual(34);
    const band = introBottom(SIDEWAYS, 'all'), box = pickerBox(SIDEWAYS, band.bottom);
    const board = drawnBoxes(SIDEWAYS, widePageBoxes(SIDEWAYS, band.box, box)).board;
    console.log(`phone sideways: radio picker ${rounded(box)} under the heading ending ${Math.round(band.bottom)}; board ${rounded(board)}`);
    expect(box[1] - band.bottom).toBeLessThanOrEqual(16);
    expect(overlapArea(box, board) / area(board)).toBeLessThanOrEqual(0.02);
  });

  it('at 1440 x 900 the trust line stays a card, every note shows, and the picker stays under the intro', () => {
    expect(BADGE_SIDEWAYS).toBe(true);
    expect(foldsPanels('.import-stack', DESKTOP)).toBe(false);
    expect(valueOf(['.field-style-switch'], 'left', DESKTOP)).toBe('50%');
    expect(trustHeight('heat', 340, DESKTOP, false)).toBeGreaterThan(40);
  });
});


/** The heading sideways, by view and open sections, and whether the radio picker shows under it. */
const SIDEWAYS_HEADINGS: Array<{ name: string; view: View; sections: Sections; picker: boolean }> = [
  { name: 'What it is', view: 'device', sections: 'folded', picker: false },
  { name: 'Everything', view: 'all', sections: 'folded', picker: true },
  { name: 'Signal', view: 'radio', sections: 'folded', picker: true },
  { name: 'Signal, signal trace list open', view: 'radio', sections: 'signal traces', picker: true },
  { name: 'Hot spots', view: 'heat', sections: 'folded', picker: false },
  { name: 'Hot spots, Case open', view: 'heat', sections: 'case', picker: false },
  { name: 'Hot spots, Case and trace list open', view: 'heat', sections: 'case and traces', picker: false },
];

describe('Fix round 16: touch targets, the sideways heading clear of the board, and the order Tab takes', () => {
  beforeAll(madeUpSensorOnBench);

  /** A panel's ×: its box from the panel's top-right corner, and how far down and in from that corner its glyph's
   *  middle is drawn, px. */
  function closeButton(viewport: Viewport) {
    const close = ['.callout-close'];
    const width = px(valueOf(close, 'width', viewport)!, viewport), height = px(valueOf(close, 'height', viewport)!, viewport);
    const top = px(valueOf(close, 'top', viewport)!, viewport), right = px(valueOf(close, 'right', viewport)!, viewport);
    const [padTop, padRight, padBottom, padLeft] = sides(close, 'padding', viewport);
    return { width, height, top, right, glyphDown: top + padTop + (height - padTop - padBottom) / 2, glyphIn: right + padRight + (width - padLeft - padRight) / 2 };
  }

  it.each([...UPRIGHT, SIDEWAYS])('at $name, × on a panel is a 44 px touch target with its glyph where it was, clear of the power steps', (viewport) => {
    const close = closeButton(viewport), desktop = closeButton(DESKTOP);
    // The hottest part's card in the sheet, one line, with its power steps beside the reading (the dock's width
    // upright, the notes column's sideways).
    const width = viewport === SIDEWAYS ? notesColumn(viewport, introBottom(viewport, 'heat').bottom).width : viewport.width - 16;
    const card = sheetCard('Hottest part on the board', [], width, viewport);
    console.log(`${viewport.name}: × ${close.width} x ${close.height} px at the corner (top ${close.top}, right ${close.right}), glyph ${close.glyphDown} px down and ${close.glyphIn} px in (desktop ${desktop.glyphDown}, ${desktop.glyphIn}); the card's power steps start ${Math.round(card.powerRowTop)} px down`);
    expect(close.width, 'the touch target\'s width').toBeGreaterThanOrEqual(44);
    expect(close.height, 'the touch target\'s height').toBeGreaterThanOrEqual(44);
    // Inside the panel, which scrolls and so clips anything past its edge.
    expect(Math.min(close.top, close.right)).toBeGreaterThanOrEqual(0);
    expect(Math.abs(close.glyphDown - desktop.glyphDown), 'the glyph moved down').toBeLessThanOrEqual(1);
    expect(Math.abs(close.glyphIn - desktop.glyphIn), 'the glyph moved in').toBeLessThanOrEqual(1);
    // The power steps sit at the card's right, below its line: they start below the target's foot, so no tap meant for
    // one lands on the other.
    expect(card.powerRowTop, 'the power steps\' row, against the touch target\'s foot').toBeGreaterThanOrEqual(close.top + close.height);
  });

  it('at 1440 x 900, × keeps its 26 px size and place', () => {
    expect(closeButton(DESKTOP)).toMatchObject({ width: 26, height: 26, top: 3, right: 4 });
  });

  // Live 0.3.1 review: the ESP32 Thing opens the bench, and on a small phone turned sideways (667 x 375, 641 x 360) the
  // notes column and the heading's column ran over it; a screen's cards put away bring the heading back there.
  const ESP32_SIDEWAYS: Viewport[] = [
    { name: '641 x 360', width: 641, height: 360 },
    { name: '667 x 375', width: 667, height: 375 },
    SIDEWAYS,
    { name: '932 x 430', width: 932, height: 430 },
  ];
  it.each(ESP32_SIDEWAYS.flatMap((viewport) => SIDEWAYS_HEADINGS.map((heading) => ({ viewport, ...heading, label: `${viewport.name}, ${heading.name}` }))))('the ESP32 Thing sideways at $label: the heading, the radio picker and the notes column keep off the board', ({ viewport, view, sections, picker }) => {
    const heading = introBottom(viewport, view, { ...FOLDED, sections });
    const column = notesColumn(viewport, heading.bottom);
    const pickerAt = picker ? pickerBox(viewport, heading.bottom) : null;
    const board = drawnBoxes(viewport, widePageBoxes(viewport, heading.box, column.box, pickerAt), upFrontDevice()).board;
    console.log(`ESP32 Thing sideways ${viewport.name}, ${view} (${sections}): heading ${rounded(heading.box)}${pickerAt ? `, radio picker ${rounded(pickerAt)}` : ''}; board ${rounded(board)}; notes column ${rounded(column.box)}`);
    for (const [name, box] of [['the heading', heading.box], ['the radio picker', pickerAt], ['the notes column', column.box]] as const) {
      if (!box) continue;
      expect(overlapArea(box, board), `${name} over the board`).toBe(0);
      expect(box[2], `${name}'s right edge`).toBeLessThanOrEqual(viewport.width);
    }
    expect(overlapArea(heading.box, column.box), 'the heading over the notes column').toBe(0);
  });

  it.each(SIDEWAYS_HEADINGS)('sideways 844 x 390, $name: the heading and the radio picker sit in clear space, off the board in its case', ({ view, sections, picker }) => {
    const heading = introBottom(SIDEWAYS, view, { ...FOLDED, sections });
    const column = notesColumn(SIDEWAYS, heading.bottom);
    const pickerAt = picker ? pickerBox(SIDEWAYS, heading.bottom) : null;
    const drawn = drawnBoxes(SIDEWAYS, widePageBoxes(SIDEWAYS, heading.box, pickerAt));
    console.log(`phone sideways, ${view} (${sections}): heading ${rounded(heading.box)}${pickerAt ? `, radio picker ${rounded(pickerAt)}` : ''}; board ${rounded(drawn.board)}, its case ${rounded(drawn.case)}; notes column ${rounded(column.box)}`);
    for (const [name, box] of [['the heading', heading.box], ['the radio picker', pickerAt]] as const) {
      if (!box) continue;
      expect(overlapArea(box, drawn.case), `${name} over the board in its case`).toBe(0);
      expect(overlapArea(box, column.box), `${name} over the notes column`).toBe(0);
      expect(box[2], `${name}'s right edge`).toBeLessThanOrEqual(SIDEWAYS.width);
      expect(box[1], `${name}'s top, below the top bar`).toBeGreaterThanOrEqual(78);
      expect(box[3], `${name}'s foot, on the screen`).toBeLessThanOrEqual(SIDEWAYS.height);
    }
    // The bench keeps the heading's bottom in --intro-bottom rounded to a pixel.
    if (pickerAt) expect(pickerAt[1], 'the picker under the heading').toBeGreaterThanOrEqual(Math.round(heading.bottom));
  });

  /** The bench's returned markup, in the order the page gets it. */
  const MARKUP = BENCH.slice(BENCH.indexOf('<div className={`bench-app'));
  /** Where the view tabs are drawn on an upright phone: the nav itself, or the constant that holds it where the bench
   *  renders it on a phone. */
  const TABS_CONST = /const (\w+) = \(\s*<nav className="lens-switch"/.exec(BENCH)?.[1] ?? null;

  it('on an upright phone, Tab takes the page in the order it reads: top bar, heading and Case bar, board, dock, view tabs', () => {
    const header = MARKUP.slice(MARKUP.indexOf('<header className="bench-bar"'), MARKUP.indexOf('</header>'));
    const tabsOnPhone = TABS_CONST ? MARKUP.indexOf(`{phone && ${TABS_CONST}}`) : MARKUP.indexOf('<nav className="lens-switch"');
    const places = [
      { name: 'top bar', at: MARKUP.indexOf('<header className="bench-bar"') },
      { name: 'heading and Case bar, then the board\'s pins', at: MARKUP.indexOf('className="bench-layer"') },
      { name: 'dock', at: MARKUP.indexOf('className={`phone-dock') },
      { name: 'view tabs', at: tabsOnPhone },
    ];
    console.log(`the bench's markup on an upright phone: ${[...places].sort((a, b) => a.at - b.at).map((place) => place.name).join(', ')}${TABS_CONST ? ` (the tabs held in ${TABS_CONST})` : ''}`);
    expect(places.every((place) => place.at >= 0), 'every place found in the markup').toBe(true);
    expect([...places].sort((a, b) => a.at - b.at).map((place) => place.name)).toEqual(places.map((place) => place.name));
    // The top bar holds the tabs only on a wider screen.
    if (TABS_CONST) expect(header).toContain(`{!phone && ${TABS_CONST}}`);
    // The scene comes first in the markup: on a phone it holds nothing Tab reaches, its one control (the radio picker)
    // moving to the dock.
    const sceneMarkup = SCENE.slice(SCENE.indexOf('<div ref={host} className="device-scene">'));
    const slot = sceneMarkup.slice(sceneMarkup.search(PICKER_IN_SLOT), sceneMarkup.indexOf('</InPhoneSlot>'));
    expect(PICKER_IN_SLOT.test(sceneMarkup)).toBe(true);
    expect(slot.match(/<button/g)?.length).toBe(sceneMarkup.match(/<button/g)?.length);
  });

  it('turned sideways, the radio picker comes after the heading and before the notes column in the markup', () => {
    const column = MARKUP.indexOf('className="import-stack"'), slotSideways = MARKUP.lastIndexOf('id={VIEW_CONTROLS_ID}', column);
    console.log(`sideways: the picker's slot at ${slotSideways} in the markup, the heading at ${MARKUP.indexOf('className="bench-layer"')}, the notes column at ${column}`);
    expect(PICKER_IN_SLOT.exec(SCENE)?.[1], 'the scene moves the picker sideways too').toBe(' sidewaysToo');
    // Past the upright dock's block (which has a slot of its own), in the sideways layout's.
    expect(slotSideways).toBeGreaterThan(MARKUP.indexOf(') : (', MARKUP.indexOf('className={`phone-dock')));
    expect(slotSideways).toBeGreaterThan(MARKUP.indexOf('className="bench-layer"'));
  });
});


describe('Fix round 17: sideways, the heading\'s column stops above the Drag / Hold bar', () => {
  beforeAll(madeUpSensorOnBench);

  it.each(SIDEWAYS_HEADINGS)('sideways 844 x 390, $name: the heading and the radio picker keep off the Drag / Hold bar and its compose button', ({ view, sections, picker }) => {
    const heading = introBottom(SIDEWAYS, view, { ...FOLDED, sections });
    const pickerAt = picker ? pickerBox(SIDEWAYS, heading.bottom) : null;
    const ask = wideAskBar(SIDEWAYS);
    console.log(`phone sideways, ${view} (${sections}): heading ${rounded(heading.box)} (content ${Math.round(heading.contentHeight)} px)${pickerAt ? `, radio picker ${rounded(pickerAt)}` : ''}; Drag / Hold bar ${rounded(ask.bar)}, its compose button ${rounded(ask.compose)}`);
    for (const [name, box] of [['the heading', heading.box], ['the radio picker', pickerAt]] as const) {
      if (!box) continue;
      expect(overlapArea(box, ask.bar), `${name} over the Drag / Hold bar`).toBe(0);
      expect(overlapArea(box, ask.compose), `${name} over the compose button`).toBe(0);
      // The bar spans the column's width, so the column clears it by stopping above its footer's top.
      expect(box[3], `${name}'s foot, above the footer's top`).toBeLessThanOrEqual(ask.footerTop);
    }
    // Capped, the heading still shows its first rows (the Case bar's summary and a row of picks, or the trace list's
    // summary and its first lines) and scrolls for the rest.
    expect(heading.box[3] - heading.box[1], 'the heading\'s shown height').toBeGreaterThanOrEqual(Math.min(heading.contentHeight, 120));
  });

  it('the model\'s Drag / Hold bar covers what Chromium drew at 844 x 390 (x 608 to 820, y 294.5 to 366, first_view_page_boxes.json)', () => {
    const { bar } = wideAskBar(SIDEWAYS);
    expect(bar[0]).toBeLessThanOrEqual(608);
    expect(bar[1]).toBeLessThanOrEqual(294.5);
    expect(bar[2]).toBeGreaterThanOrEqual(820);
    expect(bar[3]).toBeGreaterThanOrEqual(366);
  });
});


// ---------------------------------------------------------------- the top bar's one row (the 0.3.1 laptop check)

/** A shorthand's lengths, px (padding: one to four of them, each may be a calc, max or min). */
function shorthandLengths(value: string, viewport: Viewport): number[] {
  const parts: string[] = [];
  let depth = 0, part = '';
  for (const char of value.trim()) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (/\s/.test(char) && depth === 0) { if (part) parts.push(part); part = ''; } else part += char;
  }
  if (part) parts.push(part);
  return parts.map((length) => px(length, viewport));
}
/** The four sides of a padding, px: [top, right, bottom, left]. */
function paddingOf(selectors: string[], viewport: Viewport): [number, number, number, number] {
  const value = valueOf(selectors, 'padding', viewport);
  if (value === null) return [0, 0, 0, 0];
  const [t, r = t, b = t, l = r] = shorthandLengths(value, viewport);
  return [t, r, b, l];
}
/** The top bar's markup: the mark, the view tabs (on a wider screen), the tools and the menu. */
const TOP_BAR = BENCH.slice(BENCH.indexOf('<header className="bench-bar"'), BENCH.indexOf('</header>'));
const WORDMARK = /<h1 className="wordmark">([\s\S]*?)<\/h1>/.exec(TOP_BAR)![1];
const LENS_NAMES = Object.values(Function(`return (${/const LENS_LABEL: Record<Lens, string> = (\{[^}]*\})/.exec(BENCH)![1]})`)() as Record<string, string>);

/**
 * The top bar's one row: from its left padding, each item in the markup's order and the bar's gap between them, to the
 * right edge of the last (the menu's toggle), px. Text is sized as elsewhere in the model, on the wide side: the mark's
 * words at 0.6 em (semibold), the tab names at 0.56 em, the Pre-alpha tag in its monospace at 0.6 em plus its letter
 * spacing. The tools are icon buttons; the menu's items sit in a popover off the row.
 */
function topBarRow(viewport: Viewport): { items: Array<[string, number]>; menuRight: number; padRight: number } {
  const bar = ['.bench-bar'];
  const [, padRight, , padLeft] = paddingOf(bar, viewport), gap = px(valueOf(bar, 'gap', viewport)!, viewport);
  const markSelectors = ['.bench-bar .wordmark'];
  const markSize = fontSize(markSelectors, viewport), markGap = px(valueOf(markSelectors, 'gap', viewport)!, viewport);
  const imageWidth = Number(valueOf(['.bench-bar .wordmark img'], 'width', viewport)?.replace('px', '') ?? /<img[^>]*width="(\d+)"/.exec(WORDMARK)![1]);
  const words = WORDMARK.replace(/<small[\s\S]*<\/small>/, '').replace(/<[^>]*>/g, ' ').trim().split(/\s+/);
  const tagSelectors = ['.wordmark .prealpha', '.bench-bar .wordmark .prealpha'];
  const tagSize = fontSize(tagSelectors, viewport), tagText = /<small className="prealpha"[^>]*>([^<]*)<\/small>/.exec(WORDMARK)![1];
  const tagSpacing = parseFloat(valueOf(tagSelectors, 'letter-spacing', viewport)!);
  const [, tagSide] = paddingOf(tagSelectors, viewport);
  const tag = parseFloat(valueOf(tagSelectors, 'margin-left', viewport)!) + tagText.length * (0.6 + tagSpacing) * tagSize + 2 * tagSide + 2 * 1.5;
  // The mark is a flex row: the image, each word and the tag, with its gap between them.
  const mark = imageWidth + words.reduce((sum, word) => sum + markGap + word.length * 0.6 * markSize, 0) + markGap + tag;
  const items: Array<[string, number]> = [['mark', mark]];
  // The view tabs ride in the top bar wherever the phone's tab bar doesn't hold them (the bench's usePhone, max-width 640).
  if (TOP_BAR.includes('{!phone && viewTabs}') && viewport.width > 640) {
    const tab = ['.lens-switch button'], tabSize = fontSize(tab, viewport), [, tabSide] = paddingOf(tab, viewport);
    const dot = shown(TAB_DOT, viewport) ? px(valueOf(['.lens-dot'], 'width', viewport)!, viewport) + px(valueOf(tab, 'gap', viewport)!, viewport) : 0;
    const [, switchSide] = paddingOf(['.lens-switch'], viewport), switchGap = px(valueOf(['.lens-switch'], 'gap', viewport)!, viewport);
    const tabs = LENS_NAMES.map((name) => 2 * tabSide + 2 + dot + name.length * 0.56 * tabSize);
    items.push(['view tabs', 2 * switchSide + 2 + tabs.reduce((sum, w) => sum + w, 0) + switchGap * (tabs.length - 1)]);
  }
  const toolWidth = px(valueOf(['.tool-btn'], 'width', viewport)!, viewport);
  for (const tool of TOP_BAR.match(/<\w+Button\b/g)!) items.push([tool.slice(1), toolWidth]);
  items.push(['menu', px(valueOf(['.menu-toggle'], 'width', viewport)!, viewport)]);
  const menuRight = padLeft + items.reduce((sum, [, w]) => sum + w, 0) + gap * (items.length - 1);
  return { items, menuRight, padRight };
}

/** The rules the model knows that reach a view tab's dot, and the dot by each of All's picks (inside the tabs' nav). */
const TAB_DOT = ['.lens-dot', '.lens-switch .lens-dot', '.lens-switch > button .lens-dot'];
const ALL_PICK_DOT = ['.lens-dot', '.lens-switch .lens-dot', '.all-filter .lens-dot'];

/** The sizes the 0.3.1 laptop check found the menu cut off at, the desktop window it fitted at, the narrowest window
 *  the tabs ride in the top bar at (641 px), and the usual desktop widths. */
const SIDEWAYS_MORE: Viewport[] = [
  { name: 'narrowest top bar with tabs 641 x 360', width: 641, height: 360 },
  { name: 'phone sideways 667 x 375', width: 667, height: 375 },
  { name: 'phone sideways 932 x 430', width: 932, height: 430 },
  { name: 'desktop window 1000 x 390', width: 1000, height: 390 },
  { name: 'desktop window 1100 x 390', width: 1100, height: 390 },
  { name: 'desktop 1280 x 800', width: 1280, height: 800 },
  { name: 'desktop 1536 x 864', width: 1536, height: 864 },
  { name: 'desktop 1920 x 1080', width: 1920, height: 1080 },
];

describe('Live 0.3.1 laptop check: the top bar keeps its tools and the menu on the screen', () => {
  it.each([DESKTOP, ...UPRIGHT, SIDEWAYS, ...SIDEWAYS_MORE])('at $name, the menu\'s toggle ends inside the bar\'s right padding', (viewport) => {
    const row = topBarRow(viewport);
    console.log(`${viewport.name}: ${row.items.map(([name, w]) => `${name} ${Math.round(w)}`).join(', ')}; the menu ends at x ${Math.round(row.menuRight)} of ${viewport.width}`);
    expect(row.menuRight, 'the menu\'s right edge').toBeLessThanOrEqual(viewport.width - row.padRight);
  });

  it.each([DESKTOP, SIDEWAYS, ...SIDEWAYS_MORE])('at $name, All\'s picks keep their dots wherever the tabs drop theirs', (viewport) => {
    expect(shown(ALL_PICK_DOT, viewport), 'the dot by an All pick').toBe(true);
  });
});

// ---------------------------------------------------------------- Live 0.3.1 laptop check, finding 6: Your antenna's result

/** The windows the result panel must fit: the laptop's (1536 x 864) and the usual desktop sizes, down to 600 px tall. */
const RESULT_DESKTOPS: Viewport[] = [
  { name: 'desktop 1536 x 864 (the laptop check)', width: 1536, height: 864 },
  { name: 'desktop 1280 x 720', width: 1280, height: 720 },
  { name: 'desktop 1366 x 768', width: 1366, height: 768 },
  { name: 'desktop 1920 x 1080', width: 1920, height: 1080 },
  DESKTOP,
  { name: 'desktop window 1280 x 600', width: 1280, height: 600 },
];

/** The ESP32 Thing's own antenna (E1) solved as the laptop check had it: the plan's own notes for this board, the
 *  step-limit line the solve adds when it stops at 30,000 steps, and a sweep with the laptop's shape (not matched in the
 *  2.4 GHz band, its deepest dip near 2.80 GHz short of -10 dB). */
function laptopSolveOfE1(): SolvedOwnAntenna {
  const device = upFrontDevice();
  const plan = ownAntennaProject(device, boardArt(device.art)!);
  const fGHz = Array.from({ length: 201 }, (_, i) => 1.8 + (i * 1.6) / 200);
  const s11Db = fGHz.map((f) => -2 - 6.9 * Math.exp(-(((f - 2.8) / 0.25) ** 2)));
  // The line runOwnAntennaCheck adds when the run stops at its step limit (checked against its source below).
  const stepLimit = 'The solve stopped at its 30,000-step limit before the antenna\'s ringing died down, so the curve\'s sharp parts are rough.';
  return {
    status: 'done', boardKey: ownAntennaBoardKey(device), fGHz, s11Db, centerGHz: plan.centerGHz, bandGHz: plan.bandGHz, ...matchOf(fGHz, s11Db, plan.bandGHz),
    seconds: 285, solver: 'WebGPU', notes: plan.notes, roughBecause: [...plan.roughBecause, stepLimit],
    current: { x0Mm: 0, y0Mm: 0, nodeXMm: new Float32Array(), nodeYMm: new Float32Array(), nx: 0, ny: 0, magnitude: new Float32Array() },
  };
}

/** A rail panel's selectors, the pop look's (the default) included. */
const RAIL_PANEL = ['.rail-panel', '.theme-pop .rail-panel'];
/** The result panel as the app draws it for that solve, sized by the CSS at this width: its whole height, the height of
 *  what stays put above the part that scrolls (its border, padding, heading and headline), and its markup. */
function ownAntennaResult(width: number, viewport: Viewport) {
  // On the bench afresh: the model's heading (introBottom) puts the made-up sensor there.
  deviceStore.reset();
  deviceStore.load(upFrontDevice(), 'Opened the ESP32 Thing', true);
  const markup = renderToStaticMarkup(createElement(FullSolvePanel));
  const [padTop, padSide, padBottom] = sides(RAIL_PANEL, 'padding', viewport), border = sides(RAIL_PANEL, 'border', viewport)[0];
  const inner = width - 2 * padSide - 2 * border;
  const lineHeight = 1.5;
  const heading = fontSize(['.rail-panel h2'], viewport) * lineHeight + px(valueOf(['.proof h2'], 'margin-bottom', viewport)!, viewport);
  const headline = fontSize(['.proof-num .big'], viewport) * lineHeight;
  const body = markup.slice(markup.indexOf('</p>', markup.indexOf('class="proof-num"')) + 4);
  const pSize = fontSize(['.proof-done p'], viewport), noteSize = fontSize(['.solved-notes'], viewport);
  const paragraphs = [...body.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => textOf(m[1]));
  const notes = [...body.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1]));
  const [, , , W, H] = /viewBox="([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)"/.exec(body)!.map(Number);
  const scrolled = paragraphs.reduce((sum, p) => sum + 8 + lines(p, pSize, inner) * pSize * lineHeight, 0)
    + 8 + (inner * H) / W
    + 8 + notes.reduce((sum, n) => sum + lines(n, noteSize, inner - 16) * noteSize * lineHeight, 0);
  const fixed = border + padTop + heading + headline;
  return { markup, fixed, height: fixed + scrolled + padBottom + border, paragraphs, notes };
}

describe('Live 0.3.1 laptop check, finding 6: Your antenna\'s result fits the window, its headline always in view', () => {
  beforeAll(() => { solveShown.result = laptopSolveOfE1(); });
  afterAll(() => { solveShown.result = null; madeUpSensorOnBench(); });

  it('the panel draws the laptop check\'s result: its headline, the feed-gap and step-limit notes, and the time', () => {
    expect(source('../src/live/own_antenna_check.ts')).toContain('`The solve stopped at its ${run0.steps.toLocaleString(\'en-US\')}-step limit before the antenna\'s ringing died down, so the curve\'s sharp parts are rough.`');
    const { markup, paragraphs, notes } = ownAntennaResult(280, DESKTOP);
    expect(markup).toContain('<h2>Your antenna</h2>');
    expect(markup).toContain('dB at worst across the 2.4 GHz band');
    expect(paragraphs[0]).toMatch(/not matched across the 2\.4 GHz band: at best \d+ % of the power goes in.*deepest dip is at 2\.8\d GHz/);
    expect(notes.some((n) => n.startsWith('The feed line from the port to the antenna runs 0.20 mm from the copper beside it'))).toBe(true);
    expect(notes.some((n) => n.startsWith('The solve stopped at its 30,000-step limit'))).toBe(true);
    expect(paragraphs.at(-1)).toMatch(/^Full-wave FDTD on WebGPU, 285 s\./);
  });

  it('the heading and headline sit above the part that scrolls, which takes the room the panel has left', () => {
    const { markup } = ownAntennaResult(280, DESKTOP);
    // The part that scrolls takes focus, so Safari scrolls it by keyboard too, and says what it is.
    expect(markup).toMatch(/<h2>Your antenna<\/h2><div class="proof-done"><p class="proof-num">[\s\S]*?<\/p><div class="proof-more" tabindex="0" role="region" aria-label="More on your antenna&#x27;s solve"><p>/);
    for (const viewport of [DESKTOP, UPRIGHT[0], SIDEWAYS]) {
      expect(valueOf(['.own-antenna:has(> .proof-done)'], 'display', viewport)).toBe('flex');
      expect(valueOf(['.own-antenna:has(> .proof-done)'], 'flex-direction', viewport)).toBe('column');
      expect(valueOf(['.own-antenna > .proof-done'], 'min-height', viewport)).toBe('0');
      expect(valueOf(['.own-antenna .proof-more'], 'min-height', viewport)).toBe('0');
      expect(valueOf(['.own-antenna .proof-more'], 'overflow-y', viewport)).toBe('auto');
    }
  });

  /** The readings card over the result in the right rail, as the ESP32 Thing has it (seven warm parts, the five
   *  hottest listed): its top and its bottom, capped as the CSS caps it while a solved result shows. */
  const readingsBox = (viewport: Viewport) => {
    const top = px(valueOf(['.rail-panel.readings', '.rail-panel'], 'top', viewport)!, viewport);
    const natural = readingsHeight(viewport, upFrontDevice());
    const cap = valueOf(['.bench:has(.own-antenna) .rail-panel.readings'], 'max-height', viewport);
    return { top, natural, bottom: top + Math.min(natural, cap === null ? Infinity : px(cap, viewport)) };
  };
  /** Where the result panel sits: from its bottom (above the ask bar) up by its height, capped as the CSS caps it, with
   *  the readings card's bottom (or none) as the bench keeps it in --readings-bottom. */
  const resultBox = (viewport: Viewport, readingsBottom: number | null) => {
    const width = px(valueOf(RAIL_PANEL, 'width', viewport)!, viewport, {}, viewport.width);
    const result = ownAntennaResult(width, viewport);
    const bottom = viewport.height - px(valueOf(['.bench .readings + .proof', '.bench .proof'], 'bottom', viewport)!, viewport);
    // (The cap before this fix was on every full solve: .bench .proof.)
    const cap = valueOf(['.bench .proof', '.bench .own-antenna'], 'max-height', viewport);
    const height = Math.min(result.height, cap === null ? Infinity : px(cap, viewport, readingsBottom === null ? {} : { '--readings-bottom': readingsBottom }));
    return { result, top: bottom - height, bottom, height };
  };

  it.each(RESULT_DESKTOPS)('at $name, the panel stays below the readings card and above the ask bar, its headline in view', (viewport) => {
    const readings = readingsBox(viewport);
    const { result, top, bottom, height } = resultBox(viewport, readings.bottom);
    console.log(`${viewport.name}: readings ${Math.round(readings.top)} to ${Math.round(readings.bottom)} px (${Math.round(readings.natural)} px drawn in full), Your antenna's result ${Math.round(result.height)} px drawn in full, shown ${Math.round(top)} to ${Math.round(bottom)} px`);
    // Both sit in the right rail, 280 px wide at the same right edge: one above the other, with a gap.
    expect(valueOf(['.rail-panel.readings', '.rail-panel'], 'right', viewport)).toBe('calc(var(--space-5) - var(--rp-x, 0px))');
    expect(valueOf(RAIL_PANEL, 'right', viewport)).toBe('var(--space-5)');
    expect(top - readings.bottom, 'the gap between the readings card and the result').toBeGreaterThanOrEqual(12);
    expect(bottom).toBeLessThanOrEqual(viewport.height);
    expect(result.fixed + 40, 'the heading, the headline and a few lines of the rest').toBeLessThanOrEqual(height);
    // The result keeps 240 px, or the whole of itself: on a short window the readings card gives up its height (its
    // rows scroll), and keeps its heading and three rows in view.
    expect(height).toBeGreaterThanOrEqual(Math.min(result.height, 240) - 0.5);
    const [padTop] = sides(RAIL_PANEL, 'padding', viewport);
    expect(readings.bottom - readings.top, 'the readings card\'s heading and three rows').toBeGreaterThanOrEqual(padTop + 12 * 1.3 + 6 + 3 * (14 * 1.3 + 14));
    if (readings.bottom - readings.top < readings.natural) expect(valueOf(['.bench:has(.own-antenna) .rail-panel.readings'], 'overflow-y', viewport)).toBe('auto');
  });

  it.each(RESULT_DESKTOPS)('at $name before a solve, the panel has room for its heading, Solve button and note', (viewport) => {
    // Before a solve the panel holds its heading, the Solve button and a note (about 160 px), and the readings card
    // gives up its height for it too, so nothing spills below the panel's box on a short window.
    const readings = readingsBox(viewport);
    const cap = valueOf(['.bench .proof', '.bench .own-antenna'], 'max-height', viewport)!;
    const room = px(cap, viewport, { '--readings-bottom': readings.bottom });
    expect(room, 'the panel\'s room below the readings card before a solve').toBeGreaterThanOrEqual(200);
  });

  it.each(RESULT_DESKTOPS)('at $name with the readings card put away, the panel reaches up to below the top bar', (viewport) => {
    const { top, height, result } = resultBox(viewport, null);
    expect(top, 'the panel\'s top, below the top bar').toBeGreaterThanOrEqual(px(valueOf(RAIL_PANEL, 'top', viewport)!, viewport));
    expect(Math.min(result.height, viewport.height - 76 - 112) - height, 'the room up to the top bar, all taken').toBeLessThan(0.5);
  });

  it('the cap is the screen\'s own height (the panel\'s parent is the screen, inset 0), not the largest viewport', () => {
    for (const viewport of RESULT_DESKTOPS) expect(valueOf(['.bench .own-antenna'], 'max-height', viewport)).not.toMatch(/vh/);
    expect(valueOf(['.bench'], 'position', DESKTOP)).toBe('fixed');
    expect(valueOf(['.bench'], 'inset', DESKTOP)).toBe('0');
    // The patch's full solve is short and has no part that scrolls: it keeps no cap.
    expect(valueOf(['.bench .proof'], 'max-height', DESKTOP)).toBeNull();
  });

  it('the bench keeps the readings card\'s bottom in --readings-bottom, from the screen\'s top, again on a resize, a swap or a drag', () => {
    expect(BENCH).toContain("host.querySelector<HTMLElement>('.rail-panel.readings')");
    expect(BENCH).toContain("bench.style.setProperty('--readings-bottom', `${readings.offsetTop + readings.offsetHeight}px`);");
    expect(BENCH).toContain("else bench.style.removeProperty('--readings-bottom');");
    expect(BENCH).toContain("drags.observe(readings, { attributes: true, attributeFilter: ['style'] });");
    expect(BENCH).toMatch(/if \(readings\) \{ sizes\.observe\(readings\);/);
  });

  it.each(UPRIGHT)('upright at $name, the dock caps the panel under the top bar, with its headline in view', (viewport) => {
    const left = px(valueOf(['.phone-dock'], 'left', viewport)!, viewport), width = viewport.width - left - px(valueOf(['.phone-dock'], 'right', viewport)!, viewport);
    const result = ownAntennaResult(width, viewport);
    expect(valueOf(['.phone-dock .bench-sheet > *'], 'overflow-y', viewport)).toBe('auto');
    const height = Math.min(result.height, px(valueOf(['.phone-dock'], '--dock-panel-most', viewport)!, viewport));
    // The dock's foot, then the Drag / Hold bar above it (no toast), then the panel.
    const askBar: Screen = { name: 'Radio', view: 'radio', heading: false, sections: 'folded', trust: true, picker: true, toast: null, steps: [], front: 'Full solve' };
    const ask = askSizes(askBar, width, viewport), gap = px(valueOf(['.phone-dock'], 'gap', viewport)!, viewport);
    const bottom = viewport.height - px(valueOf(['.phone-dock'], 'bottom', viewport)!, viewport) - pickerSize(viewport).height - gap - ask.hintsHeight - gap;
    expect(bottom - height, 'the panel\'s top, below the top bar').toBeGreaterThanOrEqual(phoneBarBottom(viewport));
    expect(result.fixed + 40, 'the heading, the headline and a few lines of the rest').toBeLessThanOrEqual(height);
  });

  it.each([SIDEWAYS, ...SIDEWAYS_MORE.filter((viewport) => viewport.height <= 500)])('sideways at $name, the panel shrinks into the notes column with its headline in view', (viewport) => {
    const column = notesColumn(viewport, introBottom(viewport, 'radio').bottom);
    const result = ownAntennaResult(column.width, viewport);
    expect(['.import-stack > .bench-sheet > *'].map((p) => [valueOf([p], 'min-height', viewport), valueOf([p], 'overflow-y', viewport)])).toEqual([['0', 'auto']]);
    const chips = px(valueOf(['.dock-chip'], 'min-height', viewport)!, viewport) + 3 + column.gap;
    const room = column.height - trustHeight('radio', column.width, viewport, BADGE_SIDEWAYS) - column.gap - chips;
    const height = Math.min(result.height, room);
    expect(result.fixed + 30, 'the heading, the headline and a line or two of the rest').toBeLessThanOrEqual(height);
  });
});

describe('Live 0.3.1 first view, round 3: a short desktop window keeps its right-click and keys', () => {
  const SHORT_DESKTOP: Viewport = { name: 'desktop window 1280 x 480', width: 1280, height: 480, touch: false };
  const SIDEWAYS_TOUCH: Viewport = { ...SIDEWAYS, touch: true };

  it('the right-click and key hints, and the / key, hide on touch screens only, not on short windows', () => {
    const hints = BENCH.slice(BENCH.indexOf('<div className="gesture-hints"'), BENCH.indexOf('</div>', BENCH.indexOf('<div className="gesture-hints"')));
    expect(hints).toMatch(/\{!touch && <span title="Right-click for actions">/);
    expect(hints).toMatch(/\{!touch && <span className="keys"/);
    expect(hints).toMatch(/\{touch \? 'Type' : <kbd>\/<\/kbd>\}/);
    expect(hints).not.toMatch(/phoneEitherWayUp/);
  });

  it('a short desktop window keeps the whole Drag / Hold bar centered at the foot; a phone sideways squeezes it into the right column', () => {
    expect(valueOf(['.bench-ask'], 'left', SHORT_DESKTOP)).not.toBe('auto');
    expect(valueOf(['.ask-bar .key-toggle'], 'display', SHORT_DESKTOP)).not.toBe('none');
    const bar = wideAskBar(SHORT_DESKTOP).bar;
    expect(bar[2] - bar[0], 'one row with right-click and the keys').toBeGreaterThan(400);
    expect(valueOf(['.bench-ask'], 'left', SIDEWAYS_TOUCH)).toBe('auto');
    expect(valueOf(['.ask-bar .key-toggle'], 'display', SIDEWAYS_TOUCH)).toBe('none');
  });
});
