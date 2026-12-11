/**
 * NobuRF Live MCP server: lets your own AI (Claude Desktop, Claude Code, any
 * MCP client) drive the NobuRF Live tab open in your browser, while you watch.
 *
 *   MCP client --stdio--> this server --WebSocket, 127.0.0.1 only--> live.html?agent
 *
 * The server is a relay with no state of its own: each tool call goes to the
 * tab, which acts on the device the way a hand does and answers with what
 * changed (src/live/agent). Only pages from this machine or noburf.com may
 * connect as the tab. Setup: docs/live-agent.md. Start it with
 *   node <repo>/scripts/live/mcp.mjs        (or npm run live:mcp)
 * Logs go to stderr; stdout carries MCP.
 */
import { WebSocketServer, WebSocket } from 'ws';
import { serveMcpStdio, type McpRequest } from '../src/design/mcp_stdio';
import { AGENT_PORT, PROTOCOL_VERSION, TOOLS, TOOL_NAMES, type FromTab, type ToServerTab, type ToolName } from '../src/live/agent/protocol';

export interface LiveMcpOptions {
  port?: number;
  /** Where the page is opened, named in the help text when no tab is connected. */
  pageUrl?: string;
  /** Extra page origins allowed to connect as the tab (besides this machine and noburf.com). */
  origins?: string[];
  /** How long a call waits for a tab to connect before it says how to open one. */
  waitForTabMs?: number;
  /** How long one call may take on the page. */
  callTimeoutMs?: number;
  log?: (msg: string) => void;
}

/**
 * The Vite dev server (5173, and the next ports it falls back to) and vite preview (4173) on this machine. Not any
 * localhost port: another local app's page could otherwise take over as the tab and feed the AI made-up readings.
 */
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(517[3-9]|4173)$/;
const SITE_ORIGINS = ['https://noburf.com', 'https://www.noburf.com'];

/** A page origin that may connect as the tab. No Origin header means a local program, not a web page (browsers always send one). */
export function originAllowed(origin: string | undefined, extra: string[] = []): boolean {
  if (!origin) return true;
  return LOCAL_ORIGIN.test(origin) || SITE_ORIGINS.includes(origin) || extra.includes(origin);
}

/** MCP versions this server speaks; a client asking for another gets the newest. */
const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type Content = { type: 'text'; text: string };
type ToolResult = { content: Content[]; isError?: boolean };
const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });

export function createLiveMcp(opts: LiveMcpOptions = {}) {
  const log = opts.log ?? ((m: string) => process.stderr.write(`[noburf-live] ${m}\n`));
  const pageUrl = opts.pageUrl ?? 'http://localhost:5173/live.html?agent';
  const extra = opts.origins ?? [];
  let client = '';
  let tab: WebSocket | null = null;
  let nextId = 1;
  const waiting = new Map<number, { ws: WebSocket; resolve: (r: FromTab & { type: 'reply' }) => void; reject: (e: Error) => void }>();
  const tabWaiters = new Set<() => void>();

  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: opts.port ?? AGENT_PORT,
    path: '/live',
    verifyClient: ({ origin }: { origin?: string }) => {
      const ok = originAllowed(origin, extra);
      if (!ok) log(`refused a page from ${origin}`);
      return ok;
    },
  });
  const ready = new Promise<number>((resolve, reject) => {
    wss.once('listening', () => resolve((wss.address() as { port: number }).port));
    wss.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new Error(`port ${opts.port ?? AGENT_PORT} is taken: is another NobuRF Live MCP server running? Set NOBURF_LIVE_PORT and open the page with ?agent=<port>`) : e));
  });
  const send = (ws: WebSocket, m: ToServerTab) => ws.send(JSON.stringify(m));

  wss.on('connection', (ws) => {
    // One tab drives at a time: the newest one, so a reload or a second window just takes over.
    if (tab && tab.readyState === WebSocket.OPEN) { send(tab, { type: 'bye', reason: 'Another NobuRF Live tab took over' }); tab.close(); }
    tab = ws;
    log('a NobuRF Live tab connected');
    if (client) send(ws, { type: 'hello', client, version: PROTOCOL_VERSION });
    for (const w of tabWaiters) w();
    tabWaiters.clear();
    ws.on('message', (data) => {
      let m: FromTab;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'ready') { if (!client) send(ws, { type: 'hello', client: 'Your AI', version: PROTOCOL_VERSION }); return; }
      if (m.type === 'reply') { const w = waiting.get(m.id); if (w && w.ws === ws) { waiting.delete(m.id); w.resolve(m); } }
    });
    ws.on('close', () => {
      // Calls this tab was running fail now, whether or not a newer tab has taken over.
      for (const [id, w] of waiting) if (w.ws === ws) { waiting.delete(id); w.reject(new Error('the NobuRF Live tab closed, reloaded or was replaced during the call')); }
      if (tab !== ws) return;
      tab = null;
      log('the NobuRF Live tab disconnected');
    });
  });

  const tabOpen = () => tab !== null && tab.readyState === WebSocket.OPEN;
  async function waitForTab(ms: number): Promise<boolean> {
    if (tabOpen()) return true;
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); resolve(tabOpen()); };
      const t = setTimeout(() => { tabWaiters.delete(done); resolve(tabOpen()); }, ms);
      tabWaiters.add(done);
    });
  }

  async function call(tool: ToolName, args: Record<string, unknown>): Promise<ToolResult> {
    if (!(await waitForTab(opts.waitForTabMs ?? 4000))) {
      return text(`No NobuRF Live tab is connected. Ask the person to open ${pageUrl} in their browser (keep ?agent in the address), then try again. The tab shows "Waiting for your AI" until it connects.`, true);
    }
    const ws = tab!;
    const id = nextId++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = new Promise<FromTab & { type: 'reply' }>((resolve, reject) => {
      waiting.set(id, { ws, resolve, reject });
      timer = setTimeout(() => { if (waiting.delete(id)) reject(new Error(`the page did not answer within ${Math.round((opts.callTimeoutMs ?? 60_000) / 1000)} s`)); }, opts.callTimeoutMs ?? 60_000);
    });
    send(ws, { type: 'call', id, tool, args });
    try {
      const r = await reply;
      return r.ok ? text(JSON.stringify(r.result)) : text(r.error, true);
    } catch (e) {
      return text((e as Error).message, true);
    } finally {
      clearTimeout(timer);
    }
  }

  async function handle(req: McpRequest): Promise<unknown> {
    switch (req.method) {
      case 'initialize': {
        const info = req.params?.clientInfo as { name?: string } | undefined;
        client = info?.name ?? '';
        if (tabOpen()) send(tab!, { type: 'hello', client: client || 'Your AI', version: PROTOCOL_VERSION });
        return {
          protocolVersion: MCP_VERSIONS.includes(req.params?.protocolVersion as string) ? req.params!.protocolVersion : MCP_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'noburf-live', version: '0.1.0' },
          instructions: "These tools drive NobuRF Live, a wireless sensor board in its case simulated live (heat, airflow, flex, antenna) in a tab the person is watching. Every change animates on screen with your cursor, so make one change per call and let the person follow. Start with look. The bench composes cards about each change; use show_screen (after card_language) to compose them yourself.",
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: TOOLS };
      case 'tools/call': {
        const name = String(req.params?.name);
        if (!TOOL_NAMES.has(name)) return text(`unknown tool ${name}`, true);
        return call(name as ToolName, (req.params?.arguments as Record<string, unknown>) ?? {});
      }
      default:
        throw Object.assign(new Error(`method not found: ${req.method}`), { code: -32601 });
    }
  }

  return {
    handle,
    ready,
    tabConnected: tabOpen,
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
    },
  };
}

/** Run as the stdio MCP server (scripts/live/mcp.mjs calls this). */
export async function runMain(): Promise<void> {
  const port = Number(process.env.NOBURF_LIVE_PORT) || AGENT_PORT;
  const server = createLiveMcp({
    port,
    pageUrl: process.env.NOBURF_LIVE_URL ?? `http://localhost:5173/live.html?agent${port === AGENT_PORT ? '' : `=${port}`}`,
    origins: (process.env.NOBURF_LIVE_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  });
  try {
    await server.ready;
  } catch (e) {
    process.stderr.write(`[noburf-live] ${(e as Error).message}\n`);
    process.exit(1);
  }
  process.stderr.write(`[noburf-live] waiting for a NobuRF Live tab on ws://127.0.0.1:${port}/live\n`);
  await serveMcpStdio(server.handle);
  await server.close();
}
