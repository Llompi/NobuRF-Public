/** One JSON-RPC 2.0 request from an MCP client. */
export interface McpRequest {
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

/** What one input line asks for: a request to answer, an error to send back, or nothing (a notification). */
export type McpLine = { request: McpRequest } | { reply: { id: number | string | null; error: { code: number; message: string } } } | null;

const invalid = (id: number | string | null, message: string): McpLine => ({ reply: { id, error: { code: -32600, message } } });

/**
 * One line from the client, checked before any field is read: valid JSON that is not a request object
 * (null, a list, a number, a string) is answered with a JSON-RPC invalid-request error instead of
 * throwing, so one bad line cannot end the server.
 */
export function readMcpLine(line: string): McpLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { reply: { id: null, error: { code: -32700, message: 'parse error' } } };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return invalid(null, 'invalid request: expected one JSON-RPC object per line');
  const msg = parsed as { id?: unknown; method?: unknown; result?: unknown; error?: unknown };
  if (msg.id === undefined) return null; // a notification: nothing to answer
  // The client's answer to a request of ours: this server sends none, so there is nothing to do with it.
  if (msg.method === undefined && ('result' in msg || 'error' in msg)) return null;
  if (typeof msg.id !== 'number' && typeof msg.id !== 'string' && msg.id !== null) return invalid(null, 'invalid request: id must be a number, a string or null');
  if (typeof msg.method !== 'string') return invalid(msg.id, 'invalid request: method must be a string');
  return { request: msg as McpRequest };
}

/** Methods answered at once, even while a long tool call holds the queue. */
const IMMEDIATE = new Set(['ping', 'tools/list', 'initialize']);

/**
 * A stdio MCP server loop: one JSON message per line in, one per line out on stdout. Tool calls run one at a time
 * (they may share a session and a solver); ping, tools/list and initialize answer at once. Notifications are ignored
 * (cancellation is not supported: a started call finishes). Resolves when stdin ends and the last call has answered.
 */
export async function serveMcpStdio(handle: (req: McpRequest) => Promise<unknown>): Promise<void> {
  const send = (msg: object): void => void process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const answer = async (req: McpRequest) => {
    try {
      send({ id: req.id, result: await handle(req) });
    } catch (e) {
      send({ id: req.id, error: { code: (e as { code?: number }).code ?? -32603, message: (e as Error).message } });
    }
  };
  let queue = Promise.resolve();
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const read = readMcpLine(line);
      if (read === null) continue;
      if ('reply' in read) {
        send(read.reply);
        continue;
      }
      const req = read.request;
      if (IMMEDIATE.has(req.method)) void answer(req);
      else queue = queue.then(() => answer(req));
    }
  });
  await new Promise<void>((done) => process.stdin.on('end', () => void queue.then(done)));
}
