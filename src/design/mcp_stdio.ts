/** One JSON-RPC 2.0 request from an MCP client. */
export interface McpRequest {
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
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
      let req: McpRequest;
      try {
        req = JSON.parse(line);
      } catch {
        send({ id: null, error: { code: -32700, message: 'parse error' } });
        continue;
      }
      if (req.id === undefined) continue;
      if (IMMEDIATE.has(req.method)) void answer(req);
      else queue = queue.then(() => answer(req));
    }
  });
  await new Promise<void>((done) => process.stdin.on('end', () => void queue.then(done)));
}
