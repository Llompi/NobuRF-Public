import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { handleLive } from '../server/live_model';

/**
 * The dev server's POST /api/live against a stand-in model provider on 127.0.0.1: who may spend the key,
 * and what the page gets when the provider fails or hangs.
 */
type Upstream = 'stream' | 'refuse' | 'hang' | 'reset' | 'slow';
let upstreamMode: Upstream = 'stream';
let upstreamCalls = 0;
let hungCallClosed = false;
const upstream = createServer((req, res) => {
  upstreamCalls++;
  req.resume();
  if (upstreamMode === 'refuse') { res.statusCode = 500; res.end(); return; }
  if (upstreamMode === 'hang') { res.on('close', () => { hungCallClosed = true; }); return; } // never answers
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: {"choices":[{"delta":{"content":"Board "}}]}\n\n');
  if (upstreamMode === 'reset') { setTimeout(() => res.socket?.destroy(), 20); return; }
  if (upstreamMode === 'slow') {
    // A healthy answer that takes longer than the idle limit in all, one piece every 400 ms.
    let pieces = 0;
    const timer = setInterval(() => {
      if (++pieces < 4) { res.write('data: {"choices":[{"delta":{"content":"."}}]}\n\n'); return; }
      clearInterval(timer);
      res.end('data: {"choices":[{"delta":{"content":"ready"}}]}\n\ndata: [DONE]\n\n');
    }, 400);
    return;
  }
  res.end('data: {"choices":[{"delta":{"content":"ready"}}]}\n\ndata: [DONE]\n\n');
});
const live: Server = createServer((req, res) => void handleLive(req, res, 1_000));
const port = (s: Server) => (s.address() as AddressInfo).port;

const BODY = JSON.stringify({ turns: [{ role: 'user', content: 'make it fit' }] });
const ask = (headers: Record<string, string>, signal?: AbortSignal) => fetch(`http://127.0.0.1:${port(live)}/api/live`, { method: 'POST', headers, body: BODY, signal });
/** The answer's status for a request with exactly these headers; fetch() will not set Host, node:http will. */
const statusWithHeaders = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port: port(live), path: '/api/live', method: 'POST', headers }, (res) => { res.resume(); resolve(res.statusCode); });
  req.on('error', reject);
  req.end(BODY);
});
/** The Live page's own request: same origin as the server it was served from. */
const fromLivePage = () => ({ origin: `http://127.0.0.1:${port(live)}`, 'content-type': 'application/json' });

beforeAll(async () => {
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => live.listen(0, '127.0.0.1', r));
  vi.stubEnv('LIVE_API_KEY', 'test-key');
  vi.stubEnv('LIVE_BASE_URL', `http://127.0.0.1:${port(upstream)}`);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { upstreamMode = 'stream'; upstreamCalls = 0; hungCallClosed = false; vi.mocked(console.error).mockClear(); });
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  upstream.closeAllConnections();
  await new Promise((r) => live.close(r));
  await new Promise((r) => upstream.close(r));
});

describe('Live model endpoint (dev server)', () => {
  it('streams the answer to a page served from this machine', async () => {
    const res = await ask(fromLivePage());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('Board ready');
    expect(upstreamCalls).toBe(1);
  });

  it('refuses a page from another site without calling the model', async () => {
    const res = await ask({ origin: 'https://evil.example', 'content-type': 'text/plain' });
    expect(res.status).toBe(403);
    expect((await ask({ origin: 'https://evil.example', 'content-type': 'application/json' })).status).toBe(403);
    expect(upstreamCalls).toBe(0);
  });

  it('refuses another dev page on this machine, on a different port', async () => {
    expect((await ask({ origin: 'http://localhost:3000', 'content-type': 'application/json' })).status).toBe(403);
    expect((await ask({ origin: 'http://127.0.0.1:1', 'content-type': 'application/json' })).status).toBe(403);
    expect(upstreamCalls).toBe(0);
  });

  it('cuts off the model call when the page leaves', async () => {
    upstreamMode = 'hang';
    const leaving = new AbortController();
    const asked = ask(fromLivePage(), leaving.signal);
    while (upstreamCalls === 0) await new Promise((r) => setTimeout(r, 10));
    leaving.abort();
    await expect(asked).rejects.toThrow();
    // The stand-in provider sees the call closed well before the 1 s idle limit would have cut it.
    const started = Date.now();
    while (!hungCallClosed && Date.now() - started < 700) await new Promise((r) => setTimeout(r, 10));
    expect(hungCallClosed).toBe(true);
    // Closed because the page left, not because the idle limit cut it.
    expect(vi.mocked(console.error).mock.calls.flat().join('\n')).not.toMatch(/cut off/);
  });

  it('refuses a page whose origin does not match the host it asked', async () => {
    const status = await statusWithHeaders({ ...fromLivePage(), host: 'evil.example:5173' });
    expect(status).toBe(403);
    expect(upstreamCalls).toBe(0);
  });

  it('refuses a body not declared as JSON, the kind another site can send without asking first', async () => {
    const res = await ask({ ...fromLivePage(), 'content-type': 'text/plain' });
    expect(res.status).toBe(415);
    expect(upstreamCalls).toBe(0);
  });

  it('answers 502 when the model endpoint fails, and 504 when it hangs', async () => {
    upstreamMode = 'refuse';
    expect((await ask(fromLivePage())).status).toBe(502);
    upstreamMode = 'hang';
    const started = Date.now();
    const hung = await ask(fromLivePage());
    expect(hung.status).toBe(504);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('lets a slow but steady answer finish past the idle limit', async () => {
    upstreamMode = 'slow';
    const started = Date.now();
    expect(await (await ask(fromLivePage())).text()).toBe('Board ...ready');
    expect(Date.now() - started).toBeGreaterThan(1_000);
  });

  it('serves the same page opened by a LAN or Tailscale IP address', async () => {
    expect(await statusWithHeaders({ origin: 'http://100.64.1.2:5173', host: '100.64.1.2:5173', 'content-type': 'application/json' })).toBe(200);
    expect(await statusWithHeaders({ origin: 'http://[fd7a:115c::1]:5173', host: '[fd7a:115c::1]:5173', 'content-type': 'application/json' })).toBe(200);
  });

  it('refuses a program that sends no Origin unless it addressed this machine as localhost', async () => {
    expect(await statusWithHeaders({ host: '100.64.1.2:5173', 'content-type': 'application/json' })).toBe(403);
    expect(upstreamCalls).toBe(0);
    expect(await statusWithHeaders({ host: `127.0.0.1:${port(live)}`, 'content-type': 'application/json' })).toBe(200);
  });

  it('refuses a page under any other host name, even its own (DNS rebinding)', async () => {
    expect(await statusWithHeaders({ origin: 'http://evil.example:5173', host: 'evil.example:5173', 'content-type': 'application/json' })).toBe(403);
    expect(await statusWithHeaders({ host: 'evil.example:5173', 'content-type': 'application/json' })).toBe(403);
    expect(upstreamCalls).toBe(0);
  });

  it('cuts the stream short when the model endpoint drops mid-answer, and keeps serving', async () => {
    upstreamMode = 'reset';
    const res = await ask(fromLivePage());
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow();
    upstreamMode = 'stream';
    expect(await (await ask(fromLivePage())).text()).toBe('Board ready');
  });
});
