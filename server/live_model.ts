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

const SYSTEM_PROMPT = readFileSync(new URL('../src/live/system_prompt.txt', import.meta.url), 'utf8');
const MAX_BODY_BYTES = 32_000;
const MAX_TURNS = 12;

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

export async function handleLive(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const cfg = liveConfig();
  if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
  if (!cfg.apiKey) { res.statusCode = 503; res.end('No model key on this server'); return; }
  let turns: LiveTurn[];
  try { turns = readTurns(await readBody(req)); } catch (e) { res.statusCode = 400; res.end((e as Error).message); return; }
  const upstream = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({ model: cfg.model, stream: true, messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...turns] }),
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
}
