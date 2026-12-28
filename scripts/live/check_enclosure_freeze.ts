/**
 * Checks that the Live 0.3.1 enclosure acceptance files are byte-for-byte what was frozen before the build
 * (docs/research/live-enclosure/FROZEN.sha256). Line endings are read as LF, so a Windows checkout hashes the same.
 * Run: `npx tsx scripts/live/check_enclosure_freeze.ts`. Exits 1 on any difference.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const sha = (path: string) => createHash('sha256').update(readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g, '\n')).digest('hex');
const manifest = readFileSync(new URL('docs/research/live-enclosure/FROZEN.sha256', root), 'utf8').replace(/\r\n/g, '\n').trim().split('\n');
const changed = manifest.map((line) => line.split(/\s+/)).filter(([want, path]) => sha(path) !== want).map(([, path]) => path);
if (changed.length) { console.error(`FROZEN FILES CHANGED:\n${changed.join('\n')}`); process.exit(1); }
console.log(`All ${manifest.length} frozen files match.`);
