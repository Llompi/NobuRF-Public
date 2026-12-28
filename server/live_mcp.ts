/**
 * NobuRF Live MCP server: lets your own AI (Claude Desktop, Claude Code, any
 * MCP client) drive the NobuRF Live tab open in your browser, while you watch.
 *
 *   MCP client --stdio--> this server --WebSocket, 127.0.0.1 only--> live.html#agent=<key>
 *
 * The server is a relay with no state of its own: each tool call goes to the
 * tab, which acts on the device the way a hand does and answers with what
 * changed (src/live/agent). Only a tab that brings this server's key, from this machine or noburf.com, may
 * connect as the tab. Setup: docs/live-agent.md. Start it with
 *   node <repo>/scripts/live/mcp.mjs        (or npm run live:mcp)
 * Logs go to stderr; stdout carries MCP.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { serveMcpStdio, type McpRequest } from '../src/design/mcp_stdio';
import { dropConnectionOnError } from './bridge';
import { AGENT_PORT, PROTOCOL_VERSION, TOOLS, TOOL_NAMES, type FromTab, type ToServerTab, type ToolName } from '../src/live/agent/protocol';

export interface LiveMcpOptions {
  port?: number;
  /** The key a tab must bring (#agent=<key> in its address): without it any page on a dev-server port could take over. */
  token: string;
  /** Where the page is opened, named in the help text when no tab is connected (default: the dev server with the key). */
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

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,64}$/;

/**
 * This machine's NobuRF Live key: made once (random, 144 bits) and kept in ~/.noburf/live-agent-token, readable by
 * you only, so the page address with it stays the same across runs and can be bookmarked. NOBURF_LIVE_TOKEN overrides it.
 */
export function liveToken(file = join(homedir(), '.noburf', 'live-agent-token')): string {
  try {
    const kept = readFileSync(file, 'utf8').trim();
    if (TOKEN_SHAPE.test(kept)) return kept;
  } catch { /* none yet */ }
  const token = randomBytes(18).toString('base64url');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

/** The key a connecting tab brought, compared in constant time. */
export function tokenMatches(url: string | undefined, token: string): boolean {
  const got = new URL(url ?? '/', 'http://127.0.0.1').searchParams.get('key') ?? '';
  const a = Buffer.from(got), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The Live page address that carries the key (and the port, when it is not the default). */
export function livePageUrl(token: string, port = AGENT_PORT, base = 'http://localhost:5173/live.html'): string {
  // After the #, so the key stays in the browser: it never reaches a server log or a Referer header.
  return `${base}#agent=${token}${port === AGENT_PORT ? '' : `&port=${port}`}`;
}

/** MCP versions this server speaks; a client asking for another gets the newest. */
const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type Content = { type: 'text'; text: string };
type ToolResult = { content: Content[]; isError?: boolean };
const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });

export function createLiveMcp(opts: LiveMcpOptions) {
  if (!TOKEN_SHAPE.test(opts.token)) throw new Error('the NobuRF Live key must be 20 to 64 letters, digits, - or _');
  const log = opts.log ?? ((m: string) => process.stderr.write(`[noburf-live] ${m}\n`));
  const pageUrl = opts.pageUrl ?? livePageUrl(opts.token, opts.port ?? AGENT_PORT);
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
    verifyClient: ({ origin, req }: { origin?: string; req: { url?: string } }) => {
      if (!originAllowed(origin, extra)) { log(`refused a page from ${origin}`); return false; }
      // Every Vite project uses these ports: the key is what says this page is the one the person opened for their AI.
      if (!tokenMatches(req.url, opts.token)) { log(`refused a page from ${origin ?? 'a local program'} without this server's key`); return false; }
      return true;
    },
  });
  const ready = new Promise<number>((resolve, reject) => {
    wss.once('listening', () => resolve((wss.address() as { port: number }).port));
    wss.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new Error(`port ${opts.port ?? AGENT_PORT} is taken: is another NobuRF Live MCP server running? Set NOBURF_LIVE_PORT to a free port, then open the page address your AI gives you (it ends in &port=<port>)`) : e));
  });
  const send = (ws: WebSocket, m: ToServerTab) => ws.send(JSON.stringify(m));

  wss.on('connection', (ws) => {
    dropConnectionOnError(ws, (m) => log(`dropped a tab connection: ${m}`));
    // One tab drives at a time: the newest one, so a reload or a second window just takes over.
    if (tab && tab.readyState === WebSocket.OPEN) { send(tab, { type: 'bye', reason: 'Another NobuRF Live tab took over' }); tab.close(); }
    tab = ws;
    log('a NobuRF Live tab connected');
    if (client) send(ws, { type: 'hello', client, version: PROTOCOL_VERSION });
    for (const w of tabWaiters) w();
    tabWaiters.clear();
    ws.on('message', (data) => {
      let m: FromTab;
      try { m = JSON.parse(String(data)); } catch (e) { log(`ignored a tab message that is not JSON: ${(e as Error).message}`); return; }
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
      return text(`No NobuRF Live tab is connected. Ask the person to open ${pageUrl} in their browser (the key in that address lets only that tab connect; a tab opened without it cannot), then try again. The tab shows "Waiting for your AI" until it connects.`, true);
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
          instructions: "These tools drive NobuRF Live, a wireless sensor board in its case simulated live (heat, airflow, flex, antenna) in a tab the person is watching. Every change animates on screen with your cursor, so make one change per call and let the person follow. Start with look; if no tab is connected, ask the person to open ${pageUrl}. The bench composes cards about each change; use show_screen (after card_language) to compose them yourself.",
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
  const token = process.env.NOBURF_LIVE_TOKEN || liveToken();
  const pageUrl = livePageUrl(token, port, process.env.NOBURF_LIVE_URL);
  const server = createLiveMcp({
    port,
    token,
    pageUrl,
    origins: (process.env.NOBURF_LIVE_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  });
  try {
    await server.ready;
  } catch (e) {
    process.stderr.write(`[noburf-live] ${(e as Error).message}\n`);
    process.exit(1);
  }
  process.stderr.write(`[noburf-live] waiting for a NobuRF Live tab on ws://127.0.0.1:${port}/live\n[noburf-live] open ${pageUrl}\n`);
  await serveMcpStdio(server.handle);
  await server.close();
}
