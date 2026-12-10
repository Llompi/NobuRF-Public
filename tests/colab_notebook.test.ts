/**
 * The Colab notebook embeds a tar.gz of the sources it runs (PACKED, base64), which no text scan of the
 * repository sees into. Check what is inside: only files this repository has, and no text the public
 * copy rules keep out.
 */
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const NOTEBOOK = 'scripts/colab/fem_patch_colab.ipynb';
const BLOCKED = /\b(HFSS|Ansys|CST Studio|CST Microwave|Keysight|Sonnet Software|COMSOL)\b|claude\.ai|Claude-Session|github\.com\/Llompi\/NobuRF(?!-Public)/i;

function packedFiles(): Map<string, string> {
  const cells = (JSON.parse(readFileSync(NOTEBOOK, 'utf8')) as { cells: { source: string[] | string }[] }).cells;
  const source = cells.map((c) => (Array.isArray(c.source) ? c.source.join('') : c.source)).join('\n');
  const match = /PACKED = '([A-Za-z0-9+/=]+)'/.exec(source);
  if (!match) throw new Error(`${NOTEBOOK} has no PACKED archive`);
  const tar = gunzipSync(Buffer.from(match[1], 'base64'));
  const files = new Map<string, string>();
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
    const type = String.fromCharCode(header[156]);
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const path = prefix ? `${prefix}/${name}` : name;
    if (type === '0' || type === '\0') files.set(path, tar.subarray(at + 512, at + 512 + size).toString('utf8'));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

describe('Colab notebook archive', () => {
  const files = packedFiles();

  it('packs the solver sources', () => {
    expect(files.has('scripts/noburf.ts')).toBe(true);
    expect([...files.keys()].filter((f) => f.startsWith('src/fem/')).length).toBeGreaterThan(5);
  });

  it('packs only files this repository has', () => {
    expect([...files.keys()].filter((f) => !existsSync(f))).toEqual([]);
  });

  it('packs no text the public copy rules keep out', () => {
    expect([...files].filter(([, text]) => BLOCKED.test(text)).map(([f]) => f)).toEqual([]);
  });
});
