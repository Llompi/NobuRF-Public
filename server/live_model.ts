/**
 * POST /api/live: one NobuRF Live answer, streamed as plain OpenUI Lang text.
 * Calls any OpenAI-compatible chat endpoint; by default the OpenUI Gateway,
 * which repairs invalid OpenUI Lang as it streams. The key stays here, on the
 * server: LIVE_API_KEY (or THESYS_API_KEY), with LIVE_BASE_URL and LIVE_MODEL
 * to point elsewhere (for example Nebius Token Factory). Without a key it
 * answers 503 and the page composes the screen itself, without a model.
 */
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { isLocalHost } from './bridge';

const SYSTEM_PROMPT = readFileSync(new URL('../src/live/system_prompt.txt', import.meta.url), 'utf8');
const MAX_BODY_BYTES = 32_000;
const MAX_TURNS = 12;
/**
 * The longest the model may stay silent: before its first byte, or between two pieces of a streamed
 * answer. Past it the call is cut off. A healthy answer that keeps streaming is never cut, however long.
 */
const IDLE_TIMEOUT_MS = 60_000;

export interface LiveTurn { role: 'user' | 'assistant'; content: string }

export function liveConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    apiKey: env.LIVE_API_KEY || env.THESYS_API_KEY || '',
    baseUrl: (env.LIVE_BASE_URL || 'https://api.thesys.dev/v1').replace(/\/$/, ''),
    model: env.LIVE_MODEL || 'google/gemini-3.6-flash-free',
  };
}

/** The turns the page sent, checked: roles, sizes, at most MAX_TURNS, ending with the person's ask. */
export function readTurns(body: unknown): LiveTurn[] {
  const turns = (body as { turns?: unknown })?.turns;
  if (!Array.isArray(turns) || turns.length === 0) throw new Error('turns: expected a non-empty list');
  const out = turns.slice(-MAX_TURNS).map((t, i) => {
    const role = (t as LiveTurn)?.role, content = (t as LiveTurn)?.content;
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string' || content.length > 8000) throw new Error(`turns[${i}]: expected { role, content }`);
    return { role, content };
  });
  if (out[out.length - 1].role !== 'user') throw new Error('turns: the last turn must be the ask');
  return out;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('request too large');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Why a request may not spend the server's key, or null when it may.
 * - The Host must be this machine by name (localhost) or an IP address, such as a LAN or Tailscale IP.
 *   A DNS-rebinding page always arrives under its own host name, so it is refused here, whatever
 *   Vite's server.allowedHosts says.
 * - A browser page must be the one this server serves: its Origin (host and port) must equal the Host,
 *   so a page on another site or on another localhost port is refused.
 * - A request with no Origin is a program, not a page: it must address this machine as localhost.
 * - The body must be declared JSON.
 */
function refusal(req: IncomingMessage): { status: number; message: string } | null {
  const { origin, host } = req.headers;
  const hostAllowed = isLocalHost(host) || isIpHost(host);
  // No Origin: a program, not a page; only one that addressed this machine by name, as before.
  const pageAllowed = origin === undefined ? isLocalHost(host) : hostOf(origin) === host;
  if (!hostAllowed || !pageAllowed) return { status: 403, message: 'only the page this server serves may use this endpoint' };
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return { status: 415, message: 'expected content-type: application/json' };
  return null;
}

/** A Host header that names an IP address (with or without a port), not a host name. */
function isIpHost(host: string | undefined): boolean {
  if (host === undefined) return false;
  const name = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
  return isIP(name) !== 0;
}

/** The host and port of an Origin header, or null when it is not a URL (an opaque "null" origin, say). */
function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

export async function handleLive(req: IncomingMessage, res: ServerResponse, idleTimeoutMs = IDLE_TIMEOUT_MS): Promise<void> {
  const cfg = liveConfig();
  if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
  const refused = refusal(req);
  if (refused) { res.statusCode = refused.status; res.end(refused.message); return; }
  if (!cfg.apiKey) { res.statusCode = 503; res.end('No model key on this server'); return; }
  // Cut the call off when the page goes away or the model stays silent too long, so neither a slow page
  // nor a stuck provider holds the server.
  const pageGone = new AbortController();
  res.on('close', () => pageGone.abort());
  req.setTimeout(idleTimeoutMs, () => req.destroy()); // a page that stops sending its body
  let turns: LiveTurn[];
  try { turns = readTurns(await readBody(req)); } catch (e) { res.statusCode = 400; res.end((e as Error).message); return; }
  req.setTimeout(0); // the body is in: from here the wait is on the model, timed below
  if (pageGone.signal.aborted) return; // the page left while sending: nothing to call the model for
  const stalled = new AbortController();
  const idleTimer = setTimeout(() => stalled.abort(new DOMException(`no answer for ${idleTimeoutMs / 1000} s`, 'TimeoutError')), idleTimeoutMs);
  const signal = AbortSignal.any([stalled.signal, pageGone.signal]);
  try {
    const upstream = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model, stream: true, messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...turns] }),
      signal,
    });
    if (!upstream.ok || !upstream.body) {
      res.statusCode = 502;
      res.end(`model endpoint answered ${upstream.status}`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      idleTimer.refresh();
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const data = line.startsWith('data:') ? line.slice(5).trim() : '';
        if (!data || data === '[DONE]') continue;
        try {
          const delta = JSON.parse(data).choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) res.write(delta);
        } catch { /* a keep-alive or partial line: skip */ }
      }
    }
    res.end();
  } catch (e) {
    if (pageGone.signal.aborted) return; // the page left: nobody to answer
    endWithError(res, e);
  } finally {
    clearTimeout(idleTimer);
  }
}

/**
 * Ends a request whose call to the model failed (unreachable, cut off, reset mid-stream). Before any text
 * went out the page gets a 502 or 504 and composes the screen itself; after, the stream is cut short and
 * the page sees an incomplete answer.
 */
function endWithError(res: ServerResponse, e: unknown): void {
  const timedOut = (e as Error)?.name === 'TimeoutError';
  console.error(`[live] model call ${timedOut ? 'cut off' : 'failed'}: ${(e as Error)?.message ?? e}`);
  if (res.writableEnded || res.destroyed) return;
  if (res.headersSent) { res.destroy(); return; }
  res.statusCode = timedOut ? 504 : 502;
  res.end(timedOut ? 'model endpoint took too long' : 'model endpoint unreachable');
}
