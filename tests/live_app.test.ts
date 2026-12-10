import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createParser } from '@openuidev/lang-core';
import { liveLibrary, LIVE_PROMPT_OPTIONS } from '../src/live/library';
import { composeOffline } from '../src/live/offline';
import { DEFAULT_GEOMETRY, seedGeometry } from '../src/live/store';
import { inputImpedance, patchModel } from '../src/live/patch_estimate';
import { liveConfig, readTurns } from '../server/live_model';
import { livePrompt, PROMPT_FILE } from '../scripts/live/write_prompt';

const parser = createParser(liveLibrary.toJSONSchema(), 'Studio');
function check(program: string) {
  const r = parser.parse(program);
  expect(r.meta.errors).toEqual([]);
  expect(r.meta.unresolved).toEqual([]);
  expect(r.meta.orphaned).toEqual([]);
  expect(r.root?.typeName).toBe('Studio');
  return r;
}

describe('NobuRF Live screens', () => {
  it('the prompt example is a valid screen', () => {
    for (const example of LIVE_PROMPT_OPTIONS.examples) check(example);
  });

  it('the no-model fallback writes valid screens for the page examples and follow-ups', () => {
    for (const ask of [
      '2.4 GHz patch on FR-4. Where does the current flow?',
      'Show me the radiation pattern of a 5.8 GHz patch on Rogers 4003',
      'Which edges radiate on a 10 GHz patch on 0.787 mm duroid?',
      'make it match better',
    ]) check(composeOffline(ask, DEFAULT_GEOMETRY, 2.4));
  });

  it('the fallback keeps the patch on screen when the ask names no new frequency or board', () => {
    const program = composeOffline('show the pattern cuts', { ...DEFAULT_GEOMETRY, lMm: 31.25 }, 2.4);
    expect(program).toMatch(/Patch\(4\.4, 1\.6, 2\.4, 0\.02, 31\.25, 38, 8\)/);
    expect(program).toContain('FarField("cuts")');
  });

  it('the system prompt file is the one OpenUI generates from the library', () => {
    expect(readFileSync(PROMPT_FILE, 'utf8')).toBe(livePrompt());
  });
});

describe('seeding a patch from the model', () => {
  it('sizes a patch for the target and probes it for 50 ohm, by the estimate', () => {
    const g = seedGeometry({ epsR: 4.4, hMm: 1.6, tanDelta: 0.02, targetGHz: 2.4 }, DEFAULT_GEOMETRY);
    const m = patchModel(g);
    expect(m.f10GHz).toBeCloseTo(2.4, 6);
    expect(inputImpedance(m, m.f10GHz).re).toBeCloseTo(50, 1);
  });

  it('keeps the sizes it is given', () => {
    const g = seedGeometry({ epsR: 3.55, hMm: 0.813, targetGHz: 5.8, lMm: 13, wMm: 17, feedXMm: 4 }, DEFAULT_GEOMETRY);
    expect([g.lMm, g.wMm, g.feedXMm]).toEqual([13, 17, 4]);
  });
});

describe('model endpoint', () => {
  it('takes the key from the server environment only', () => {
    expect(liveConfig({}).apiKey).toBe('');
    expect(liveConfig({ THESYS_API_KEY: 'k' }).apiKey).toBe('k');
    expect(liveConfig({}).baseUrl).toBe('https://api.thesys.dev/v1');
  });

  it('accepts only user and assistant turns ending with the ask', () => {
    expect(readTurns({ turns: [{ role: 'user', content: 'hi' }] })).toHaveLength(1);
    expect(() => readTurns({ turns: [{ role: 'system', content: 'x' }] })).toThrow();
    expect(() => readTurns({ turns: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] })).toThrow(/last turn/);
    expect(() => readTurns({})).toThrow();
  });
});

describe('bring-your-own-key client', () => {
  it('reads the text out of an OpenAI-style stream split at any byte', async () => {
    const { sseText } = await import('../src/live/model_client');
    const wire = 'data: {"choices":[{"delta":{"content":"root = "}}]}\n\n: keep-alive\n\ndata: {"choices":[{"delta":{"content":"Studio(\\"x\\", [])"}}]}\n\ndata: [DONE]\n\n';
    const bytes = new TextEncoder().encode(wire);
    const body = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close(); } });
    let text = '';
    for await (const piece of sseText(body)) text += piece;
    expect(text).toBe('root = Studio("x", [])');
  });

  it('keeps the key only in the URL-free places the visitor chose', () => {
    // Never in a URL or a cookie, whatever else changes.
    for (const file of ['src/live/model_client.ts', 'src/live/app.tsx', 'src/live/keys.tsx']) {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      expect(source).not.toMatch(/indexedDB|document\.cookie|searchParams\.set|location\.hash\s*=/);
    }
  });

  it('keeps the key for the tab by default, on the device only when asked, and Forget clears both', async () => {
    const fake = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };
    const local = fake(), session = fake();
    Object.assign(globalThis, { localStorage: local, sessionStorage: session });
    try {
      const { byoKey } = await import('../src/live/model_client');
      byoKey.set('sk-or-test', 'openrouter');
      expect(session.m.size).toBe(1);
      expect(local.m.size).toBe(0);
      byoKey.set('sk-or-test', 'openrouter', undefined, true);
      expect(local.m.size).toBe(1);
      expect(session.m.size).toBe(0);
      byoKey.forget();
      expect(local.m.size + session.m.size).toBe(0);
      expect(byoKey.has()).toBe(false);
    } finally {
      Object.assign(globalThis, { localStorage: undefined, sessionStorage: undefined });
    }
  });
});

describe('key routing', () => {
  it('sends an OpenRouter key to OpenRouter whatever the menu says', async () => {
    const { providerForKey } = await import('../src/live/model_client');
    expect(providerForKey('  sk-or-v1-abc')).toBe('openrouter');
    expect(providerForKey('sk-abc')).toBeNull();
    expect(providerForKey('')).toBeNull();
  });
});
