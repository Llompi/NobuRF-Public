# Let your own AI drive NobuRF Live

NobuRF Live shows a circuit board (a real ESP32 dev board until you open your own)
with heat, airflow, flex and the antenna solved live as you press, drag and reroute. With the NobuRF
Live MCP server, the AI you already use (Claude Desktop, Claude Code, or any
MCP client) can do the same things, and you watch it happen in the tab: a
cursor with your AI's name goes to each part before it acts, the part moves,
the fields re-settle, and the cards on screen answer it the way they answer
your own hand.

```
your AI --stdio MCP--> scripts/live/mcp.mjs --WebSocket, 127.0.0.1 only--> live.html#agent=<key>
```

The link stays on your machine. The server listens on 127.0.0.1 only. A tab
connects only when its address carries the server's key (`#agent=<key>`): the
server makes the key once, keeps it in `~/.noburf/live-agent-token` (readable
by you only), and refuses any page without it, so another dev page on the same
ports cannot take over and feed your AI made-up readings. On top of the key,
only pages from the NobuRF dev or preview server (ports 5173 to 5179, 4173) or
noburf.com are accepted. Anything that can read your files can read the key,
so this guards against web pages, not against programs already on your
machine. The server keeps no state; every number comes from the tab. As with your own gestures, if you gave the page a model key, the bench
sends its model the ask and a description of the board to compose its cards.

## Set it up

You need Node 20 or newer and this repository.

```bash
npm install
npm run dev:web          # serves http://localhost:5173
```

Add the server to your AI. Use the full path to this repository.

**Claude Code**

```bash
claude mcp add noburf-live -- node /path/to/NobuRF/scripts/live/mcp.mjs
```

**Claude Desktop**: Settings, Developer, Edit Config, and add to
`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "noburf-live": {
      "command": "node",
      "args": ["C:\\path\\to\\NobuRF\\scripts\\live\\mcp.mjs"]
    }
  }
}
```

Restart Claude Desktop. Any other MCP client: run `node
/path/to/NobuRF/scripts/live/mcp.mjs` as a stdio server.

Then ask your AI to open NobuRF Live. Its first call answers with the page
address and key, like `http://localhost:5173/live.html#agent=Xk2…`; open that
in Chrome, Edge or Firefox. The key sits after the `#`, so the browser never
sends it to a server (it stays out of server logs); it does stay in the
address bar and the browser's history, like the rest of the address. The key
stays the same from run to run, so you can bookmark the address; older
`?agent=<key>` addresses still work. (Or run
`node scripts/live/mcp.mjs` yourself once: it prints the address, then stop it
with Ctrl+C.) An address without the key shows *This address has no key* and
does not connect.

Once your AI starts the server, the badge reads *Claude is driving* (or your
client's name). **Stop** on the badge disconnects it, stops a change halfway
if one is moving, and keeps it disconnected until you press **Connect**. If
you grab a part the AI is dragging, your hand wins and the AI is told so.
Keep the tab in front: a background tab pauses the live solves, so the tools
that change things refuse until it is back.

Things to ask:

- "Look at the board in NobuRF Live and cool the regulator without moving it closer to the antenna."
- "Press the middle of the case, then stiffen the board and keep the antenna in band."
- "Reroute the 3.3 V trace away from where the board bends most."

## Tools

| Tool | What it does on screen |
| --- | --- |
| `look` | reads the device: board, parts with temperatures, watts and where each part's watts came from (`library`, `your_ai`, `you` or `assumed`), traces with lengths (and strain under a press), antenna best match and band, the case (`surroundings`: `open_air`, `own_case` or `starter_box`, with the openings found in your case), vents, fan, press, lens, moves so far, `solidUnit` (the unit a dropped solid with no unit of its own was read in, and the units it can be read in: the unit guessed too, where the guess chose how it stands), the screen now shown |
| `move_part` | the cursor grabs the part and drags it to `(xMm, yMm)`; refused on the antenna or another part |
| `press` | holds the case down at a spot with a force (1 to 60 N, default 20); the board bends |
| `release_press` | lets go; the board springs back |
| `reroute_trace` | redraws a named trace through new bend points |
| `make_move` | fan, wider_vents, copper_pour, thicker_board, add_screw, retune_antenna; taps the card's button when a card offers it |
| `set_power` | how many watts a part turns into heat; with `source` (`doc`, `url`, `where`: the datasheet title, the http or https link you read it at, and the table or section) the part card and the readings export show that source, marked as from your AI and not checked by NobuRF. Without `source` the number reads as set by you or your AI, with no source. Library parts are refused: their power comes from their own datasheets |
| `set_case` | sets what surrounds the board: `surroundings` (`open_air`, `own_case` or `starter_box`; `own_case` only with a case dropped in), the starter box's `venting` (`sealed`, `vents` or `open`), and `setting` (`indoors` or `outdoors`, with the sun); see [What surrounds your board](live-enclosures.md) |
| `set_fan` | puts a fan on (25, 30, 40 or 50 mm), changes it, or takes it off (`size_mm` 0): on the starter box's inlet or outlet, on one of your case's openings (`on_opening`), or across the board from one side in open air (`from_side`), blowing in or out |
| `read_solid_in` | reads the solid just dropped again in another unit (millimeter, centimeter, inch, or micron for a file far too large in millimeters), or in the unit guessed as a file naming it would be read, as the unit buttons on its note do; only for a file that names no unit, while its reading is on the bench (`look` gives `solidUnit`); the new reading replaces the earlier one, and `undo` takes it back |
| `set_lens` | device (plain view, parts labeled), all, radio, heat, air or flex |
| `point_at` | points at a part, trace or the antenna and asks the bench about it, like tapping it |
| `ask_bench` | asks the bench in words, like typing behind `/` |
| `card_language` | the OpenUI Lang reference for the bench cards |
| `show_screen` | puts cards your AI composed in OpenUI Lang on screen, drawn by the same Renderer and library as the bench's own; numbers on them stay live; invalid programs come back with the parser's errors |
| `undo`, `start_over` | as Z and Start over |

After a board import, the power check lists the parts that make heat, each
with its watts and where the number came from (guessed from its name, set by
you, from your AI with a source, or a library datasheet). **Ask my AI for the
real numbers** copies a prompt that names each part by id, name and package
and asks your AI to call `set_power` with the datasheet it read. It copies
rather than sends because the page can't start a request in your AI: your AI
calls the page's tools, not the other way round. Live shows a source as text
and never opens or fetches its link.

Every change answers with what moved, before and after, once the solves have
settled, for example `"Antenna 2.41 → 2.377 GHz (out of band)"`. Changes made
without `quiet: true` also make the bench compose its screen about them, as a
hand's gesture does; the answer includes that screen.

## Options

| Variable | Default | |
| --- | --- | --- |
| `NOBURF_LIVE_PORT` | 8788 | port on 127.0.0.1; the page address then adds `&port=<port>` |
| `NOBURF_LIVE_URL` | `http://localhost:5173/live.html` | the page your AI tells you to open (the key is added to it) |
| `NOBURF_LIVE_TOKEN` | the key in `~/.noburf/live-agent-token` | use this key instead (20 to 64 letters, digits, `-` or `_`) |
| `NOBURF_LIVE_ORIGINS` | none | more page origins allowed to connect, comma-separated (e.g. `http://localhost:3000` or a preview deploy) |

One tab at a time: a newer tab (a reload, a second window) takes over, and the
older one shows *disconnected* with a **Connect** button to take it back. If
the port is taken, the server says so and exits. Only checked so far in
Chromium against the dev server.

## For developers

- Server: `server/live_mcp.ts` (relay, origin check, timeouts).
- Page: `src/live/agent/` (`link.ts` gate, `drive.ts` socket, cursor and badge, `actions.ts` what each tool does, `protocol.ts` the tools and messages). The bench exposes one door for it, `src/live/agent/port.ts`, registered in `bench.tsx`.
- Tests: `npx vitest run tests/live_agent.test.ts`.
