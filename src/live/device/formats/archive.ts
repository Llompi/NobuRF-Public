/**
 * Fab packages come zipped (a Gerber set, an ODB++ job) or tarred and
 * gzipped (ODB++ .tgz). This opens either into a map of path to bytes, in the
 * tab, with limits so a zip bomb can't take the page down.
 */
import { Gunzip, unzipSync } from 'fflate';

/** Most bytes the files of one archive may unpack to, and the most files. */
export const MAX_UNPACKED_BYTES = 400 * 1024 * 1024;
export const MAX_FILES = 5000;

export type Files = Map<string, Uint8Array>;

const tooBig = () => new Error(`This archive unpacks to more than ${MAX_UNPACKED_BYTES / 1024 / 1024} MB or ${MAX_FILES} files; the bench reads fab packages smaller than that`);

/** What is left of one import's unpacking allowance, shared by an archive and the gzipped files inside it. */
export interface Budget { bytes: number }
export const newBudget = (): Budget => ({ bytes: MAX_UNPACKED_BYTES });

/** Gunzip in chunks, stopping as soon as the output passes the budget (a small .gz can inflate to gigabytes). */
export function gunzipCapped(bytes: Uint8Array, budget: Budget = newBudget()): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const g = new Gunzip((chunk) => {
    size += chunk.length;
    budget.bytes -= chunk.length;
    if (budget.bytes < 0) throw tooBig();
    chunks.push(chunk);
  });
  // Deflate inflates at most about 1032 to 1, so 1 KB in at a time overshoots the budget by 1 MB at most.
  const STEP = 1024;
  try {
    for (let i = 0; i < bytes.length; i += STEP) g.push(bytes.subarray(i, i + STEP), i + STEP >= bytes.length);
  } catch (e) {
    if (budget.bytes < 0) throw e;
    throw new Error('This .gz file is damaged or cut short; save it again and drop the new copy.');
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

export function unzip(bytes: Uint8Array, budget: Budget = newBudget()): Files {
  let total = MAX_UNPACKED_BYTES - budget.bytes, count = 0;
  const raw = unzipSync(bytes, {
    filter: (f) => {
      if (f.name.endsWith('/')) return false;
      total += f.originalSize; count++;
      if (total > MAX_UNPACKED_BYTES || count > MAX_FILES) throw tooBig();
      return true;
    },
  });
  return new Map(Object.entries(raw));
}

/** A POSIX (ustar or GNU) tar: regular files only, long GNU names honored. */
export function untar(bytes: Uint8Array): Files {
  const out: Files = new Map();
  const text = (a: number, n: number) => { let s = ''; for (let i = a; i < a + n && bytes[i]; i++) s += String.fromCharCode(bytes[i]); return s; };
  let at = 0, longName: string | null = null, total = 0;
  while (at + 512 <= bytes.length) {
    if (bytes[at] === 0) break; // two zero blocks end the archive
    const size = parseInt(text(at + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(bytes[at + 156] || 48);
    const prefix = text(at + 345, 155);
    let name = longName ?? (prefix ? `${prefix}/${text(at, 100)}` : text(at, 100));
    longName = null;
    const body = at + 512;
    if (!Number.isFinite(size) || body + size > bytes.length) throw new Error('This tar archive is cut short');
    if (type === 'L') longName = text(body, size);
    else if (type === '0' || type === '\0' || type === '7') {
      total += size;
      if (total > MAX_UNPACKED_BYTES || out.size >= MAX_FILES) throw tooBig();
      name = name.replace(/^\.\//, '');
      out.set(name, bytes.subarray(body, body + size));
    }
    at = body + Math.ceil(size / 512) * 512;
  }
  return out;
}

export const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
export const isGzip = (b: Uint8Array) => b[0] === 0x1f && b[1] === 0x8b;
export const isTar = (b: Uint8Array) => b.length >= 512 && String.fromCharCode(...b.subarray(257, 262)) === 'ustar';

/** Unpack whatever archive the bytes are (zip, tar, gzip of either or of one file), or null when they are none. */
export function unpack(bytes: Uint8Array, name: string): Files | null {
  if (isZip(bytes)) return unzip(bytes);
  if (isGzip(bytes)) {
    const budget = newBudget();
    const inner = gunzipCapped(bytes, budget);
    if (isTar(inner)) return untar(inner);
    if (isZip(inner)) return unzip(inner, budget); // a zip gzipped again
    // A gzipped single file (a .gz of an IPC-2581 or a Gerber): keep it under its name without .gz.
    return new Map([[name.replace(/\.(gz|tgz)$/i, (m) => (m.toLowerCase() === '.tgz' ? '.tar' : '')), inner]]);
  }
  if (isTar(bytes)) return untar(bytes);
  return null;
}

/** File bytes as text (UTF-8, falling back to Latin-1 for old CAM output). */
export function textOf(b: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
  catch { return new TextDecoder('latin1').decode(b); }
}
