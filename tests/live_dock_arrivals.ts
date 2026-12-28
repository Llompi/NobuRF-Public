/**
 * The order panels come up in on the bench, as the app adds them, for the dock test and the layout model: an answer's
 * program streamed through the OpenUI parser the Renderer uses, as many characters a frame as the bench streams the
 * offline screens (bench.tsx's trickle), read off for the panels each frame draws in the phone's sheet of cards. The
 * forward references (root names c1, c2, r before they are written) render as each is defined, so an answer's cards
 * arrive over several frames.
 */
import { readFileSync } from 'node:fs';

// The bench library's modules read the page's address and the window when they load: give them bare ones.
const quietMedia = { matches: false, addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { location: new URL('http://localhost/live.html'), window: globalThis, matchMedia: () => quietMedia });
const { createStreamingParser } = await import('@openuidev/react-lang');
const { benchLibrary } = await import('../src/live/device/library');
const { composeBenchOffline } = await import('../src/live/device/offline');
const { catalogPart } = await import('../src/live/device/catalog');
const { demoDevice } = await import('../src/live/device/device');
const { arrivalOf, DockRounds } = await import('../src/live/device/dock');

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const BENCH = source('../src/live/bench.tsx'), LIBRARY = source('../src/live/device/library.tsx'), PART_INFO = source('../src/live/device/part_info.tsx'), BOARDS = source('../src/live/device/boards_panel.tsx');

/** How many characters a frame the bench streams an offline screen. */
export const TRICKLE_CHARS = Number(/async function trickle[\s\S]*?i \+= (\d+)/.exec(BENCH)![1]);

/** Each panel component's root classes and the words its chip shows, as the app's markup has them (null: it draws
 *  nothing yet, as a part card does until its part's id has streamed in whole). */
const PANELS: Record<string, { className: string; label: (props: Record<string, unknown>) => string | null }> = {
  Callout: { className: 'callout-card', label: (props) => String(props.text) },
  Readings: { className: 'rail-panel readings', label: () => 'Live' },
  FullSolve: { className: 'rail-panel proof', label: () => 'Full solve' },
  PartInfo: {
    className: 'rail-panel part-info',
    label: (props) => { const part = demoDevice().parts.find((p) => p.id === props.part); return part ? `About ${catalogPart(part.catalogId)?.name ?? part.label}` : null; },
  },
};
const MARKUP: Array<[string, string]> = [
  [LIBRARY, 'className={`callout-card${surgeClass}`}'], [LIBRARY, 'className="rail-panel readings"'], [LIBRARY, '<h2>Live</h2>'],
  [LIBRARY, 'className="rail-panel proof"'], [LIBRARY, '<h2>Full solve</h2>'],
  [PART_INFO, 'className="rail-panel part-info"'], [PART_INFO, 'aria-label={`About ${c?.name ?? p.label}`}'],
];
for (const [text, piece] of MARKUP) if (!text.includes(piece)) throw new Error(`The panels' markup changed: no ${piece}`);

/** The notes that come up in the dock outside an answer, with their classes and chip words. */
export const SINCE_NOTE = { className: 'since-card', label: /opened: '([^']+)'/.exec(BOARDS)![1] };
export const FILE_NOTE = (title: string) => ({ className: 'import-toast', label: title });

/** A panel drawn in the sheet: its statement and kind (one element while it stays on screen), classes, chip words and,
 *  for a callout, its target and moves. */
export interface SheetPanel { id: string; typeName: string; className: string; label: string; target: string | null; moves: string[] }

/** The sheet's panels each frame as the program streams in, chars at a time (Infinity: the whole program at once). */
export function streamedFrames(program: string, chars: number): SheetPanel[][] {
  const parser = createStreamingParser(benchLibrary.toJSONSchema(), benchLibrary.root);
  const frames: SheetPanel[][] = [];
  for (let end = Math.min(chars, program.length); ; end = Math.min(end + chars, program.length)) {
    const { root } = parser.set(program.slice(0, end), end === program.length);
    const children = ((root?.props as { children?: unknown[] } | undefined)?.children ?? []) as Array<{ typeName: string; statementId?: string; props: Record<string, unknown> } | null>;
    frames.push(children.flatMap((node) => {
      if (!node) return [];
      const panel = PANELS[node.typeName];
      if (!panel) return []; // NextSteps draws nothing on the bench.
      const label = panel.label(node.props);
      if (label === null) return [];
      return [{ id: `${node.statementId}:${node.typeName}`, typeName: node.typeName, className: panel.className, label, target: (node.props.target as string | undefined) ?? null, moves: (node.props.fixes as string[] | undefined) ?? [] }];
    }));
    if (end === program.length) return frames;
  }
}

/** The offline screen the bench composes for this ask on the demo board. */
export function offlineScreen(ask: string): string {
  const device = demoDevice();
  return composeBenchOffline(ask, [...device.parts], device);
}

/** A stand-in for a panel's element: its classes, matched against the dock's selectors (lists of class selectors,
 *  with :not() of one class). */
export function panelElement(className: string): Element {
  const classes = new Set(className.split(/\s+/));
  const matches = (selectors: string) => selectors.split(',').some((compound) => {
    const plain = compound.trim().replace(/:not\(\.[\w-]+\)/g, '');
    if (!/^(\.[\w-]+)+$/.test(plain)) throw new Error(`The stand-in panel can't match the selector ${compound}`);
    return [...plain.matchAll(/\.([\w-]+)/g)].every((m) => classes.has(m[1])) && [...compound.matchAll(/:not\(\.([\w-]+)\)/g)].every((m) => !classes.has(m[1]));
  });
  return { className, matches } as unknown as Element;
}

/** What the dock shows: the panel in front (its chip words and the panel), the chips of the folded ones, whether a
 *  section of the heading is still open, and how many of the panels are an answer's (in the sheet of cards). */
export interface DockShows { front: { label: string; sheet: SheetPanel | null; className: string } | null; chips: string[]; headingOpen: boolean; sheetPanels: number }

/**
 * The phone dock as the bench drives it, with stand-ins for the panels: notes arrive in the notes, an answer's panels
 * stream into the sheet frame by frame (a new screen unmounts the old screen's panels as its first frame draws), and the
 * dock's own rounds (dock.ts) choose what shows.
 */
export class BenchDock {
  private readonly rounds = new DockRounds<Element>();
  private notes: Array<{ element: Element; label: string; className: string }> = [];
  private sheet: Array<{ element: Element; panel: SheetPanel }> = [];
  private headingOpen = false;

  /** A section of the heading (the Case bar, the trace check) opens. */
  openHeading(): DockShows {
    this.headingOpen = true;
    return this.shows();
  }

  shows(): DockShows {
    const named = new Map<Element, { label: string; className: string; sheet: SheetPanel | null }>([
      ...this.notes.map((n): [Element, { label: string; className: string; sheet: null }] => [n.element, { label: n.label, className: n.className, sheet: null }]),
      ...this.sheet.map((s): [Element, { label: string; className: string; sheet: SheetPanel }] => [s.element, { label: s.panel.label, className: s.panel.className, sheet: s.panel }]),
    ]);
    const { entries, front, closeHeading } = this.rounds.look([...this.notes.map((n) => arrivalOf(n.element, false)), ...this.sheet.map((s) => arrivalOf(s.element, true))], this.headingOpen);
    if (closeHeading) this.headingOpen = false;
    return { front: front ? named.get(front.panel)! : null, chips: entries.filter((e) => e !== front).map((e) => named.get(e.panel)!.label), headingOpen: this.headingOpen, sheetPanels: this.sheet.length };
  }

  /** A note comes up (what changed after a move, a file's note). */
  note(note: { className: string; label: string }): DockShows {
    if (!this.notes.some((n) => n.className === note.className)) this.notes.push({ element: panelElement(note.className), ...note });
    return this.shows();
  }

  /** An answer's program streams in, chars a frame: what the dock shows after each frame. */
  answer(program: string, chars = TRICKLE_CHARS): DockShows[] {
    this.rounds.screenStarts(this.sheet.map((s) => s.element));
    return streamedFrames(program, chars).map((frame) => {
      const kept = new Map(this.sheet.map((s) => [s.panel.id, s.element]));
      this.sheet = frame.map((panel) => ({ panel, element: kept.get(panel.id) ?? panelElement(panel.className) }));
      return this.shows();
    });
  }

  /** A tap on a chip or a pin brings this panel to the front. */
  pick(label: string): DockShows {
    this.rounds.pick(this.elementNamed(label));
    return this.shows();
  }

  /** A panel's × on a phone puts it away to its chip. */
  putAway(label: string): DockShows {
    this.rounds.putAwayToChip(this.elementNamed(label));
    return this.shows();
  }

  private elementNamed(label: string): Element {
    const found = [...this.notes, ...this.sheet.map((s) => ({ element: s.element, label: s.panel.label }))].find((p) => p.label === label);
    if (!found) throw new Error(`No panel named ${label} in the dock`);
    return found.element;
  }
}
