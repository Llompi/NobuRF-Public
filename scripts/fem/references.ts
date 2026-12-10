/** Loads the frozen FEM reference set and verifies it against MANIFEST.json before anything reads it. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Band, RefCase } from '../../src/verify/fem_grade';
import type { BlindCase } from './adapters';

export const FEM_DIR = join(import.meta.dirname, '../../validation/fem');
export const STAGES = ['modes2d', 'eigen3d', 'driven3d', 'any'] as const;

export function verifyManifest(): void {
  const manifest = JSON.parse(readFileSync(join(FEM_DIR, 'MANIFEST.json'), 'utf8')) as { files: Record<string, string> };
  for (const [name, sha] of Object.entries(manifest.files)) {
    const got = createHash('sha256').update(readFileSync(join(FEM_DIR, 'references', name))).digest('hex');
    if (got !== sha) throw new Error(`frozen FEM reference ${name} changed (sha256 ${got} != manifest ${sha}); add new case ids instead of editing`);
  }
}

export function loadReferences(): { cases: RefCase[]; bands: Record<string, Band> } {
  verifyManifest();
  const cases = STAGES.flatMap((s) => (JSON.parse(readFileSync(join(FEM_DIR, 'references', `${s}.json`), 'utf8')) as { cases: RefCase[] }).cases);
  const bands = (JSON.parse(readFileSync(join(FEM_DIR, 'references', 'tolerances.json'), 'utf8')) as { bands: Record<string, Band> }).bands;
  return { cases, bands };
}

/**
 * How many spectrum entries to ask an adapter for: at least twice the listed
 * count, rounded up to a multiple of 10, so that the hint covers five possible
 * counts and never reveals the exact completeness answer.
 */
export const spectrumCountHint = (listedCount: number) => Math.ceil((2 * listedCount) / 10) * 10;

/**
 * Strips expected values so an adapter cannot read them. Sweep rows keep only
 * their inputs (frequency, sphere, ka); spectra keep only a rounded hint of how
 * many entries to return (see spectrumCountHint).
 */
export function blind(c: RefCase): BlindCase {
  return {
    id: c.id, stage: c.stage, problem: (c as unknown as { problem: Record<string, unknown> }).problem,
    report: c.quantities.map((q) => ({
      name: q.name, units: q.units, kind: q.kind,
      f_GHz: (q as unknown as { f_GHz?: number }).f_GHz,
      sweep: q.rows?.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => ['f_GHz', 'sphere', 'ka'].includes(k)))),
      count_hint: q.values ? spectrumCountHint(q.values.length) : undefined,
    })),
  };
}
