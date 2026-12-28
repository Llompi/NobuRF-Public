/**
 * On a phone one panel shows at a time: in the dock at the foot of an upright phone, and in the notes column of a phone
 * turned sideways. The others fold into chips beside it, and a chip or a part's pin brings its panel back.
 *
 * Which panel shows follows what the person just did, not the order an answer's parts stream in: after a move or an
 * ask, the answer's lead card (the part card after a tap on a part, else the first card on the screen); after a file is
 * opened, its note. Panels that come with nearly every answer or change (the live readings, the full solve, what changed
 * since the board was opened) come up folded and show only when nothing else does. While one of the heading's sections
 * is open on an upright phone (the Case bar, the trace check), the dock shows no panel, so the heading and the dock
 * never squeeze the board between them; a chip, a pin or a panel arriving that isn't quiet (a note, an answer's card)
 * closes those sections again.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';

/** Panels that come with nearly every answer or change: they fold as they come up and show when nothing else does. A
 *  failed save (the error variant of what changed) is not one of them. */
const QUIET_PANELS = '.since-card:not(.bad), .rail-panel.readings, .rail-panel.proof';
/** The card about the part the person tapped: of an answer's cards, it leads. */
const PART_CARD = '.rail-panel.part-info';

/** A panel in the dock: the round it belongs to (an answer's panels share one), its place in the dock, whether it is
 *  quiet, whether it is the card about a tapped part, and whether the person put it away to its chip. */
export interface DockEntry { round: number; place: number; quiet: boolean; partCard: boolean; putAway: boolean }

/** The panel that shows: the picked one while it is still there; else, of those not put away, loud before quiet, the
 *  newest round, the part card before the other cards, then the first in place. Null when every panel is put away. */
export function frontOf<Entry extends DockEntry>(entries: readonly Entry[], picked: Entry | null): Entry | null {
  if (picked && entries.includes(picked)) return picked;
  const ahead = (a: Entry, b: Entry) => (a.quiet !== b.quiet ? !a.quiet : a.round !== b.round ? a.round > b.round : a.partCard !== b.partCard ? a.partCard : a.place < b.place);
  let front: Entry | null = null;
  for (const entry of entries) if (!entry.putAway && (!front || ahead(entry, front))) front = entry;
  return front;
}

/** A panel as the dock sees it on each look: whether it sits in the sheet (an answer's cards) or the notes, and whether
 *  it is quiet or the part card. */
export interface DockArrival<Panel> { panel: Panel; inSheet: boolean; quiet: boolean; partCard: boolean }
export type DockLook<Panel> = DockEntry & { panel: Panel };

/** How the dock sees a panel by its markup: whether it is quiet, or the card about a tapped part. */
export function arrivalOf<Panel extends Element>(panel: Panel, inSheet: boolean): DockArrival<Panel> {
  return { panel, inSheet, quiet: panel.matches(QUIET_PANELS), partCard: panel.matches(PART_CARD) };
}

/**
 * The dock's memory between looks: which round each panel belongs to, the one the person picked and those they put
 * away. Kept apart from the page, so a test can feed it panels in the order the app adds them.
 */
export class DockRounds<Panel extends object> {
  private round = 0;
  private screenRound = 0;
  private readonly roundOf = new WeakMap<Panel, number>();
  private readonly putAway = new WeakSet<Panel>();
  private picked: Panel | null = null;
  private pickedSinceLook = false;

  /** A new screen starts (an answer to a move or an ask): the cards on show now and those that arrive with it are one
   *  round, and its lead card takes the front from whatever was picked. */
  screenStarts(sheetPanels: readonly Panel[]): void {
    this.screenRound = ++this.round;
    for (const panel of sheetPanels) this.roundOf.set(panel, this.screenRound);
    this.picked = null;
  }

  /** A chip or a pin brings this panel to the front. */
  pick(panel: Panel): void { this.picked = panel; this.putAway.delete(panel); this.pickedSinceLook = true; }

  putAwayToChip(panel: Panel): void { this.putAway.add(panel); if (this.picked === panel) this.picked = null; }

  /**
   * The panels on the page now, in their place order, and whether a section of the heading is open: the entries, the
   * one in front (none while the heading is open, unless a chip or pin was just used or a loud panel just arrived, which
   * close the heading's sections), whether to close them, and whether a chip or pin brought the front up.
   */
  look(arrivals: ReadonlyArray<DockArrival<Panel>>, headingOpen: boolean): { entries: Array<DockLook<Panel>>; front: DockLook<Panel> | null; closeHeading: boolean; picked: boolean } {
    const fresh = arrivals.filter(({ panel }) => !this.roundOf.has(panel));
    // An answer's cards stream in over several frames and share the screen's round; each arrival of notes is a round.
    const noteRound = fresh.some(({ inSheet }) => !inSheet) ? ++this.round : 0;
    for (const { panel, inSheet } of fresh) this.roundOf.set(panel, inSheet ? this.screenRound : noteRound);
    const loudArrived = fresh.some(({ quiet }) => !quiet);
    // A loud panel takes the front from the one picked.
    if (loudArrived) this.picked = null;
    const picked = this.pickedSinceLook;
    this.pickedSinceLook = false;
    const entries = arrivals.map(({ panel, quiet, partCard }, place) => ({ panel, place, quiet, partCard, round: this.roundOf.get(panel)!, putAway: this.putAway.has(panel) }));
    const closeHeading = headingOpen && (picked || loudArrived);
    const front = headingOpen && !closeHeading ? null : frontOf(entries, entries.find((entry) => entry.panel === this.picked) ?? null);
    return { entries, front, closeHeading, picked: picked && front !== null };
  }
}

/** Where the chips take their words, the first found: a card's line, a panel's heading, a note's title. A part's card
 *  goes by its own label ("About" and the part), so its chip and the callout card on the same part read apart. */
const PANEL_LABELS = ['.callout-text', '.rail-panel h2', '.pc-head h2', '.import-toast > strong', '.since-card header strong', '.since-card.bad > span'];

export function panelLabel(panel: Element): string {
  if (panel.matches(PART_CARD)) {
    const label = panel.getAttribute('aria-label');
    if (!label) throw new Error('A part card in the phone dock has no label to name its chip by');
    return label;
  }
  for (const where of PANEL_LABELS) {
    const words = panel.querySelector(where)?.textContent?.trim();
    if (words) return words;
  }
  // A card still being written has no line yet: its target names it.
  const target = panel.getAttribute('data-target');
  if (target) return target;
  throw new Error(`A panel in the phone dock has nothing to name its chip by (class "${panel.className}")`);
}

/** The places panels arrive in: the notes, and the sheet of cards. */
const NOTES_PLACE = ':scope > .import-notes', SHEET_PLACE = ':scope > .bench-sheet';
/** The heading's sections that open below it on an upright phone. */
const OPEN_HEADING_SECTIONS = '.device-intro-head details[open]';

export interface DockChip { key: number; label: string; show: () => void }
export interface DockState { chips: DockChip[]; hasPanel: boolean; headingOpen: boolean; announcement: string }
const NO_DOCK: DockState = { chips: [], hasPanel: false, headingOpen: false, announcement: '' };

/** The open dock's controls, for the pins, the panels' own × and the bench (one dock is open at a time). */
let openDock: { pick: (panel: Element) => void; putAway: (panel: Element) => void; screenStarts: () => void } | null = null;

/** Bring this panel to the front of the dock. */
export function pickPanel(panel: Element): void {
  if (!openDock) throw new Error('No phone dock is open to show this panel in');
  openDock.pick(panel);
}

/** Put this panel away to its chip (its × on a phone). */
export function putPanelAway(panel: Element): void {
  if (!openDock) throw new Error('No phone dock is open to put this panel away in');
  openDock.putAway(panel);
}

/** A new screen starts (an answer to a move or an ask): its lead card takes the front. With no dock open, nothing to do. */
export function dockScreenStarts(): void {
  openDock?.screenStarts();
}

/**
 * Keeps one panel showing in the host (the others get data-folded) and lists the folded ones as chips. heading is the
 * layer the view's heading is drawn in. layout names the host's arrangement (the upright dock, or the sideways notes
 * column), null for none: a new layout is a new host.
 */
export function useDock(host: RefObject<HTMLElement | null>, heading: RefObject<HTMLElement | null>, layout: 'upright' | 'sideways' | null): DockState {
  const [state, setState] = useState<DockState>(NO_DOCK);
  // Where focus goes once the chips are drawn: the panel a chip brought up, or the chip of a panel that folded with focus.
  const focusNext = useRef<{ panel: HTMLElement } | { chipKey: number } | null>(null);
  useEffect(() => {
    // A new host has new chips: a hand-off meant for the old one's is dropped.
    focusNext.current = null;
    if (!layout) { setState(NO_DOCK); return; }
    if (!host.current) throw new Error(`No ${layout} panel host on the page`);
    if (!heading.current) throw new Error('No heading layer on the page');
    const layer = heading.current;
    const notes = host.current.querySelector(NOTES_PLACE), sheet = host.current.querySelector(SHEET_PLACE);
    if (!notes || !sheet) throw new Error(`The ${layout} panel host has no place for ${notes ? 'cards' : 'notes'}`);
    const rounds = new DockRounds<HTMLElement>();
    const keyOf = new WeakMap<Element, number>();
    let keys = 0, focusTurns = 0, lastShown = '', frame = 0, announcement = '';
    const panelsNow = () => [...notes.children, ...sheet.children] as HTMLElement[];
    const update = () => {
      const headingSections = layout === 'upright' ? [...layer.querySelectorAll<HTMLDetailsElement>(OPEN_HEADING_SECTIONS)] : [];
      const looked = rounds.look(panelsNow().map((panel) => arrivalOf(panel, panel.parentElement === sheet)), headingSections.length > 0);
      const { front } = looked;
      // A chip, a pin or a loud panel arriving closes the heading's open sections; while one stays open, every panel is
      // a chip.
      if (looked.closeHeading) for (const section of headingSections) section.open = false;
      const headingOpen = headingSections.length > 0 && !looked.closeHeading;
      // The chips' words first, so a panel that can't be named throws before any panel is hidden.
      const chips = looked.entries.filter((entry) => entry !== front).map((entry) => {
        if (!keyOf.has(entry.panel)) keyOf.set(entry.panel, ++keys);
        return { key: keyOf.get(entry.panel)!, label: panelLabel(entry.panel), show: () => { rounds.pick(entry.panel); update(); } };
      });
      // A panel that folds while it holds focus hands focus to its chip; a panel a chip or pin brought up takes it.
      const folding = looked.entries.find((entry) => entry !== front && entry.panel.contains(document.activeElement));
      if (folding) { focusNext.current = { chipKey: keyOf.get(folding.panel)! }; focusTurns++; }
      if (looked.picked && front) {
        if (!front.panel.hasAttribute('tabindex')) front.panel.setAttribute('tabindex', '-1');
        focusNext.current = { panel: front.panel };
        focusTurns++;
        announcement = `Showing ${panelLabel(front.panel)}`;
      }
      for (const entry of looked.entries) entry.panel.toggleAttribute('data-folded', entry !== front);
      // The front card's pin lights up on the board, a pin drawn again since included.
      const target = front?.panel.getAttribute('data-target') ?? null;
      for (const pin of document.querySelectorAll<HTMLElement>('.callout[data-target]')) pin.classList.toggle('active', pin.dataset.target === target);
      // Cards change their words as they settle (a reading ticks every frame): draw again only when the chips change.
      const shown = JSON.stringify([front !== null, headingOpen, announcement, focusTurns, chips.map((chip) => [chip.key, chip.label])]);
      if (shown !== lastShown) { lastShown = shown; setState({ hasPanel: front !== null, headingOpen, announcement, chips }); }
    };
    const updateNextFrame = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); }); };
    openDock = {
      pick: (panel) => { rounds.pick(panel as HTMLElement); update(); },
      putAway: (panel) => { rounds.putAwayToChip(panel as HTMLElement); update(); },
      screenStarts: () => { rounds.screenStarts([...sheet.children] as HTMLElement[]); update(); },
    };
    // Panels arriving and leaving, and a card's line changing (a chip shows it), within the places; the heading's
    // sections opening and closing (toggle doesn't bubble, so it is caught on the way down).
    const changes = new MutationObserver(updateNextFrame);
    for (const place of [notes, sheet]) changes.observe(place, { childList: true, subtree: true, characterData: true });
    layer.addEventListener('toggle', updateNextFrame, true);
    update();
    return () => {
      changes.disconnect();
      layer.removeEventListener('toggle', updateNextFrame, true);
      cancelAnimationFrame(frame);
      openDock = null;
      for (const panel of panelsNow()) panel.removeAttribute('data-folded');
    };
  }, [host, heading, layout]);
  // Focus moves once the chip it may go to is drawn.
  useEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    if ('panel' in next) { next.panel.focus({ preventScroll: true }); return; }
    const chip = host.current?.querySelector<HTMLElement>(`[data-chip-key="${next.chipKey}"]`);
    if (!chip) throw new Error('A panel folded with focus, and its chip is not on the page to take it');
    chip.focus();
  }, [state, host]);
  return state;
}
