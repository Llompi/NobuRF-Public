/**
 * Your own AI drives NobuRF Live: the words both ends share.
 *
 *   your AI (Claude Desktop, Claude Code, any MCP client)
 *     --stdio MCP--> server/live_mcp.ts --WebSocket on 127.0.0.1--> the Live tab (src/live/agent/link.ts)
 *
 * The tab connects only when its URL carries the server's key (#agent=<key>), and only to this machine.
 * Each tool call becomes one Call; the tab acts on the device the way a hand
 * would (the same store, moves and gestures), and answers with a Reply that
 * says what changed. The server is a relay: every number comes from the tab.
 */
import { PICKABLE_UNITS } from '../device/meshes';
import { SOURCE_LIMITS } from '../device/power_from';

/** Where the server listens for the tab, on 127.0.0.1 only. */
export const AGENT_PORT = 8788;

/** Server to tab: who is driving (from the MCP client's own name), sent once the tab connects. */
export interface Hello { type: 'hello'; client: string; version: number }
/** Server to tab: one tool call. */
export interface Call { type: 'call'; id: number; tool: ToolName; args: Record<string, unknown> }
/** Server to tab: the client asked the tab to hand over (a newer tab connected). */
export interface Bye { type: 'bye'; reason: string }
export type ToServerTab = Hello | Call | Bye;

/** Tab to server. */
export interface Ready { type: 'ready'; page: 'live'; version: number }
export type Reply = { type: 'reply'; id: number; ok: true; result: unknown } | { type: 'reply'; id: number; ok: false; error: string };
export type FromTab = Ready | Reply;

export const PROTOCOL_VERSION = 1;

type Schema = Record<string, unknown>;
export interface ToolSpec { name: ToolName; description: string; inputSchema: Schema }

const MOVES = ['fan', 'wider_vents', 'copper_pour', 'thicker_board', 'add_screw', 'retune_antenna'] as const;
const LENSES = ['device', 'all', 'radio', 'heat', 'air', 'flex'] as const;
const mm = (what: string): Schema => ({ type: 'number', description: `${what}, mm from the board's lower-left corner` });
const quiet: Schema = { type: 'boolean', description: 'true: make the change without the bench composing a new screen about it (default false: the screen answers it, as it does a hand)' };

/** The tools, as the MCP client lists them. Each one is something a hand can do on the page. */
export const TOOLS = [
  {
    name: 'look',
    description: 'Read the device on screen: board, parts (id, label, package when the board file gave one, position, size, watts and where they came from: library, your_ai, you or assumed, temperature), traces (id, label, length, strain), the antenna (the bench\'s patch: best match GHz, in band or not; null when no patch is drawn), ownAntenna (the board\'s own antenna, its place and its solve; a patch drawn over it is a stand-in, marked standInFor), vents, fan, press, the lens, the moves made so far, solidUnit (for a solid dropped whose file names no unit: the unit it was read in and the units it can be read in with read_solid_in), and the OpenUI screen now shown. Call this first, and whenever you need numbers.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'move_part',
    description: 'Drag a part to a new spot on the board (its lower-left corner, mm). The part glides there on screen, its traces follow, the heat, air and bend solves re-settle, and the reply has the readings before and after. A spot on the antenna or on another part is refused.',
    inputSchema: { type: 'object', properties: { part: { type: 'string', description: 'part id from look' }, xMm: mm('new x of the part'), yMm: mm('new y of the part'), quiet }, required: ['part', 'xMm', 'yMm'], additionalProperties: false },
  },
  {
    name: 'press',
    description: 'Press the board with a thumb at a spot, as holding the pointer down does. The board bends on screen; the reply has the peak strain, the strain on each trace and the antenna before and after. The press stays until release_press.',
    inputSchema: { type: 'object', properties: { xMm: mm('where to press, x'), yMm: mm('where to press, y'), newtons: { type: 'number', description: 'force, 1 to 60 N (a firm thumb is about 20)' }, quiet }, required: ['xMm', 'yMm'], additionalProperties: false },
  },
  {
    name: 'release_press',
    description: 'Let go of the press: the board springs back flat.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'reroute_trace',
    description: 'Redraw a named trace through new bend points (mm), as dragging a wire does. Its ends stay on their parts. The heat along it and the strain on it are re-solved.',
    inputSchema: { type: 'object', properties: { trace: { type: 'string', description: 'trace id from look' }, bends: { type: 'array', description: 'bend points between the ends, in order, at most 6', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, maxItems: 6 }, quiet }, required: ['trace', 'bends'], additionalProperties: false },
  },
  {
    name: 'make_move',
    description: 'Make one of the bench design moves, the same as tapping its button on a card: fan (a small fan at the inlet), wider_vents, copper_pour (four copper layers), thicker_board (2.4 mm; the antenna sits on it too, so it detunes), add_screw (by the press), retune_antenna (resize the patch back into the 2.4 GHz band).',
    inputSchema: { type: 'object', properties: { move: { type: 'string', enum: [...MOVES] } }, required: ['move'], additionalProperties: false },
  },
  {
    name: 'set_power',
    description: "Set how many watts a part turns into heat (0 to 10 W). Give source when the number comes from a datasheet you read: the part card and the readings export then show it, marked as from your AI and not checked by NobuRF. Without source the number reads as set by the person or their AI, with no source. Library parts take their power from their own datasheets and are refused.",
    inputSchema: {
      type: 'object',
      properties: {
        part: { type: 'string', description: 'part id from look' },
        watts: { type: 'number', minimum: 0, maximum: 10 },
        source: {
          type: 'object',
          description: 'the datasheet the number came from, as you read it',
          properties: {
            doc: { type: 'string', maxLength: SOURCE_LIMITS.doc, description: 'document title, e.g. the maker, part and datasheet revision' },
            url: { type: 'string', maxLength: SOURCE_LIMITS.url, description: 'the http or https link you read it at' },
            where: { type: 'string', maxLength: SOURCE_LIMITS.where, description: 'where in it: the table or section, and the conditions (voltage, mode)' },
          },
          required: ['doc', 'url', 'where'],
          additionalProperties: false,
        },
      },
      required: ['part', 'watts'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_case',
    description: 'Set what surrounds the board, how a starter box vents, and where the device stands. surroundings: open_air (board on a bench in room air), own_case (an imported case shape, with the openings found in it), starter_box (the labeled starter box). venting (starter box only: the openings of your own case come from its shape, and open air has no case): sealed (no holes that move air; mic and button holes count as sealed), vents (a few small slots), open (wide openings each end). setting: indoors (still 25 °C room air), outdoors (35 °C air and midday sun on the lid). Give any of them.',
    inputSchema: { type: 'object', properties: { surroundings: { type: 'string', enum: ['open_air', 'own_case', 'starter_box'] }, venting: { type: 'string', enum: ['sealed', 'vents', 'open'] }, setting: { type: 'string', enum: ['indoors', 'outdoors'] } }, additionalProperties: false },
  },
  {
    name: 'set_fan',
    description: 'Put a fan on, change it, or take it off, as the Fan picks in the heat and air views do. size_mm 0 takes it off; otherwise a frame size: 25, 30, 40 or 50 mm (its rough airflow in CFM follows from it). Where it sits depends on the surroundings (case.surroundings in look): in the starter box, on: inlet (the left end vent) or outlet (the right), and a sealed box gets vents to let the air through; in your own case, on_opening: the number of one of case.openings (a fan needs two openings); in open air, from_side: xMin, xMax, yMin or yMax, the side of the board it blows across from. blows: in (into the case, or across the board) or out. Give only what changes; a new fan blows in from the left.',
    inputSchema: { type: 'object', properties: { size_mm: { type: 'number', enum: [0, 25, 30, 40, 50] }, on: { type: 'string', enum: ['inlet', 'outlet'] }, on_opening: { type: 'integer', minimum: 0 }, from_side: { type: 'string', enum: ['xMin', 'xMax', 'yMin', 'yMax'] }, blows: { type: 'string', enum: ['in', 'out'] } }, additionalProperties: false },
  },
  {
    name: 'read_solid_in',
    description: "Read the solid just dropped on the bench again in another unit, as the unit buttons on its note do: millimeter, centimeter, inch, or micron (for a file far too large in millimeters). Only for a solid whose file names no unit, while its reading is on the bench: look's solidUnit gives the unit it was read in (a guess, or picked) and the units it can be read in, which hold the unit guessed itself when the guess chose how the solid stands. The file is read as a case or a part by the same rules as a file that names that unit, and the new reading replaces the earlier one, as one step undo takes back.",
    inputSchema: { type: 'object', properties: { unit: { type: 'string', enum: [...PICKABLE_UNITS] } }, required: ['unit'], additionalProperties: false },
  },
  {
    name: 'set_lens',
    description: 'Look through one lens: device (the plain view: what each part is, no fields), all (every field layered), radio (antenna current and beam), heat (board temperature), air (airflow through the case), flex (bending under a press).',
    inputSchema: { type: 'object', properties: { lens: { type: 'string', enum: [...LENSES] } }, required: ['lens'], additionalProperties: false },
  },
  {
    name: 'point_at',
    description: 'Point at a part, trace or the antenna and ask the bench about it, as tapping it does: the cursor goes there and the bench composes its screen about it.',
    inputSchema: { type: 'object', properties: { target: { type: 'string', description: 'part id, trace id, or antenna' } }, required: ['target'], additionalProperties: false },
  },
  {
    name: 'ask_bench',
    description: "Ask the bench a question in words, as typing behind / does. The bench's own model (or its keyword screens, with no model key) composes the cards on screen. Use show_screen instead to compose the cards yourself.",
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  },
  {
    name: 'card_language',
    description: 'Get the OpenUI Lang reference for the bench cards (components, their props, rules and an example), for show_screen.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'show_screen',
    description: "Compose the cards on screen yourself in OpenUI Lang (see card_language): a Bench root with a lens, callouts pinned to parts with fix buttons, Readings and FullSolve. The page draws it with the same Renderer and library as the bench's own answers, so every number on it stays live. Invalid programs are refused with the parser's errors.",
    inputSchema: { type: 'object', properties: { program: { type: 'string', description: 'OpenUI Lang, root = Bench(...)' }, caption: { type: 'string', description: 'a few words shown at the bottom while it appears' } }, required: ['program'], additionalProperties: false },
  },
  {
    name: 'undo',
    description: 'Take back the last change (as Z does).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'start_over',
    description: 'Put the demo board back as it started and clear the screen.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const satisfies ReadonlyArray<{ name: string; description: string; inputSchema: Schema }>;

export type ToolName = (typeof TOOLS)[number]['name'];
export const TOOL_NAMES = new Set<string>(TOOLS.map((t) => t.name));
export const MOVE_NAMES: readonly string[] = MOVES;
export const LENS_NAMES: readonly string[] = LENSES;

/** A friendly name for the driver, from the MCP client's clientInfo.name. */
export function driverName(client: string | undefined): string {
  const c = (client ?? '').toLowerCase();
  if (c.includes('claude-code') || c === 'claude code') return 'Claude Code';
  if (c.includes('claude')) return 'Claude';
  if (c.includes('cursor')) return 'Cursor';
  if (c.includes('vscode') || c.includes('visual studio code')) return 'VS Code';
  if (c.includes('opencode')) return 'OpenCode';
  if (c.includes('gemini')) return 'Gemini';
  if (c.includes('codex')) return 'Codex';
  return client?.trim() ? client.trim().slice(0, 24) : 'Your AI';
}
