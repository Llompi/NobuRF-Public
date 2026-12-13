/**
 * NobuRF Live (/app/live.html) keeps the visitor's model key in the page and draws screens from model
 * output, so site/_headers gives it a script policy that the rest of the site (inline scripts on the
 * landing page) can't have. This checks the policy is there on both paths Pages serves the page at,
 * that it allows exactly the connections the page makes, and that live.html has no inline script it
 * would block.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const LIVE_PAGE_PATHS = ['/app/live', '/app/live.html'];

function headersForPath(headersFile: string, path: string): string[] {
  const lines = headersFile.split('\n');
  const found: string[] = [];
  let inRule = false;
  for (const line of lines) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) inRule = line.trim() === path;
    else if (inRule) found.push(line.trim());
  }
  return found;
}

function directive(policy: string, name: string): string[] {
  const part = policy.split(';').map((p) => p.trim()).find((p) => p.startsWith(`${name} `));
  return part ? part.split(/\s+/).slice(1) : [];
}

describe('NobuRF Live script policy', () => {
  const headersFile = readFileSync(resolve(ROOT, 'site/_headers'), 'utf8');

  for (const path of LIVE_PAGE_PATHS) {
    it(`${path} lets only this site's scripts run and talks only to the providers and the agent link`, () => {
      const policies = headersForPath(headersFile, path).filter((h) => h.startsWith('Content-Security-Policy:'));
      expect(policies.length).toBe(1);
      const policy = policies[0].slice('Content-Security-Policy:'.length);
      expect(directive(policy, 'script-src')).toEqual(["'self'"]);
      expect(directive(policy, 'worker-src')).toEqual(["'self'"]);
      // blob: and data: for three.js reading an imported glTF's embedded buffers and textures.
      expect(directive(policy, 'connect-src')).toEqual(["'self'", 'blob:', 'data:', 'https://api.thesys.dev', 'https://openrouter.ai', 'ws://127.0.0.1:*']);
    });
  }

  it('allows the hosts the model client calls and nothing else', () => {
    const modelClient = readFileSync(resolve(ROOT, 'src/live/model_client.ts'), 'utf8');
    const calledHosts = [...modelClient.matchAll(/url: 'https:\/\/([^/']+)\//g)].map((m) => m[1]).sort();
    expect(calledHosts).toEqual(['api.thesys.dev', 'openrouter.ai']);
  });

  it('allows the agent link the page opens', () => {
    const drive = readFileSync(resolve(ROOT, 'src/live/agent/drive.ts'), 'utf8');
    expect([...drive.matchAll(/new WebSocket\(`(ws:\/\/[^:/`]+):/g)].map((m) => m[1])).toEqual(['ws://127.0.0.1']);
  });

  it('live.html loads only module scripts from files, which the policy allows', () => {
    const livePage = readFileSync(resolve(ROOT, 'live.html'), 'utf8');
    const scriptTags = [...livePage.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
    expect(scriptTags.length).toBeGreaterThan(0);
    for (const [tag, body] of scriptTags) {
      expect(tag).toContain('src=');
      expect(body.trim()).toBe('');
    }
    expect(/\son[a-z]+\s*=/i.test(livePage)).toBe(false);
  });
});
