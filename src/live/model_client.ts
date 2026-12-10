/**
 * The browser side of NobuRF Live's model call. Two routes, tried in order:
 *
 * 1. Bring your own key: the visitor pastes an OpenUI Gateway or OpenRouter
 *    key. It is kept for this tab (sessionStorage, so a reload keeps it and
 *    closing the tab forgets it), or on this device (localStorage) only when
 *    the visitor ticks "Remember"; never in a URL, and sent only to that
 *    provider. Both answer browsers (CORS headers; checked from noburf.com
 *    Dec 10 2026).
 * 2. In development only, the dev server's /api/live (server/live_model.ts),
 *    where the key sits in the server's environment.
 *
 * Neither: the page composes the screen itself (offline.ts) and says so.
 */
import systemPrompt from './system_prompt.txt?raw';

export const PROVIDERS = {
  /** OpenUI Gateway repairs invalid OpenUI Lang as it streams. Default: a promotionally free model (openui.com/cloud/gateway/models, Dec 10 2026). */
  gateway: { label: 'OpenUI Gateway', url: 'https://api.thesys.dev/v1/chat/completions', host: 'api.thesys.dev', defaultModel: 'google/gemini-3.6-flash-free', keysAt: 'https://console.thesys.dev/keys' },
  /** OpenRouter. Default: TypeSafe's Jev Router (openrouter.ai/api/v1/models, Dec 10 2026). */
  openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/chat/completions', host: 'openrouter.ai', defaultModel: 'typesafe/jev-router', keysAt: 'https://openrouter.ai/settings/keys' },
} as const;
export type Provider = keyof typeof PROVIDERS;
export const DEFAULT_MODEL = PROVIDERS.gateway.defaultModel;

export interface Turn { role: 'user' | 'assistant'; content: string }

let key: string | null = null;
let provider: Provider = 'gateway';
let model: string = DEFAULT_MODEL;
let remembered = false;

/** Where a kept key lives: one entry, the same shape in either store. */
const STORE_KEY = 'noburf-live-key';
type Kept = { key: string; provider: Provider; model: string };
function stores(): Array<[Storage, boolean]> {
  try { return [[localStorage, true], [sessionStorage, false]]; } catch { return []; }
}
// Pick up a key kept by an earlier visit (this device) or an earlier load of this tab.
for (const [store, onDevice] of stores()) {
  try {
    const kept = JSON.parse(store.getItem(STORE_KEY) ?? 'null') as Kept | null;
    if (kept && typeof kept.key === 'string' && kept.key && kept.provider in PROVIDERS) {
      key = kept.key; provider = kept.provider; model = typeof kept.model === 'string' && kept.model ? kept.model : PROVIDERS[kept.provider].defaultModel; remembered = onDevice;
      break;
    }
  } catch { /* storage blocked or a stale entry: start without a key */ }
}

/** The provider a pasted key belongs to, when its prefix says so (OpenRouter keys start "sk-or-"). */
export function providerForKey(value: string): Provider | null {
  return value.trim().startsWith('sk-or-') ? 'openrouter' : null;
}

export const byoKey = {
  /** Use a key; remember: keep it on this device, not just in this tab. */
  set(value: string, via: Provider, modelId?: string, remember = false) {
    key = value.trim() || null;
    provider = via;
    model = modelId?.trim() || PROVIDERS[via].defaultModel;
    remembered = remember && key !== null;
    for (const [store, onDevice] of stores()) {
      try {
        if (key && onDevice === remembered) store.setItem(STORE_KEY, JSON.stringify({ key, provider, model } satisfies Kept));
        else store.removeItem(STORE_KEY);
      } catch { /* storage full or blocked: the key still works for this page */ }
    }
  },
  forget() {
    key = null;
    remembered = false;
    for (const [store] of stores()) { try { store.removeItem(STORE_KEY); } catch { /* blocked */ } }
  },
  remembered: () => remembered,
  has: () => key !== null,
  model: () => model,
  provider: () => PROVIDERS[provider],
};

/** Text deltas out of an OpenAI-style SSE stream, as they arrive. */
export async function* sseText(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      const data = line.startsWith('data:') ? line.slice(5).trim() : '';
      if (!data || data === '[DONE]') continue;
      try {
        const delta = JSON.parse(data).choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta) yield delta;
      } catch { /* keep-alive or a partial line */ }
    }
  }
}

async function* plainText(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    yield decoder.decode(value, { stream: true });
  }
}

/** The answer as a text stream, or null when no model is reachable (no key, no server). */
/** prompt: another page's system prompt; those pages answer offline when no key is given (the dev server knows only the patch prompt). */
export async function askModel(turns: Turn[], prompt?: string): Promise<{ via: 'your key' | 'server'; text: AsyncGenerator<string> } | null> {
  if (key) {
    const res = await fetch(PROVIDERS[provider].url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, stream: true, messages: [{ role: 'system', content: prompt ?? systemPrompt }, ...turns] }),
    });
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '');
      const who = PROVIDERS[provider].label;
      throw new Error(res.status === 401 ? `${who} did not accept that key` : `${who} answered ${res.status} ${detail.slice(0, 200)}`);
    }
    return { via: 'your key', text: sseText(res.body) };
  }
  // The static site (noburf.com) has no server: only the dev server answers /api/live.
  if (!import.meta.env.DEV || prompt) return null;
  const res = await fetch('api/live', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ turns }) }).catch(() => null);
  if (!res || res.status === 503) return null;
  if (!res.ok || !res.body) throw new Error(`${res.status} ${await res.text()}`);
  return { via: 'server', text: plainText(res.body) };
}
