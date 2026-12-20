/**
 * Open every board in tests/fixtures/live/boards/real/ (openly licensed boards from outside the repo, listed in
 * tests/fixtures/live/boards/SOURCES.md) the way a drop on the bench does, and write what each import read, guessed
 * and left out to validation/live/real-board-set.json.
 * Usage: npm run live:real-boards
 */
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordImport } from './import_record';

const dir = 'tests/fixtures/live/boards/real';
const results = [];
for (const name of readdirSync(dir).filter((f) => /\.(gz|zip)$/.test(f)).sort()) {
  const result = await recordImport(join(dir, name), name);
  results.push(result);
  console.log('error' in result ? `${name}: ${result.error}` : `${name}: ${result.ms} ms, ${result.boardMm[0]} x ${result.boardMm[1]} mm, ${result.parts} parts, antenna ${result.antenna.found ? 'found' : 'none'}`);
}
const out = 'validation/live/real-board-set.json';
writeFileSync(out, JSON.stringify({ source: 'tests/fixtures/live/boards/SOURCES.md', results }, null, 2) + '\n');
console.log(`Wrote ${out}`);
