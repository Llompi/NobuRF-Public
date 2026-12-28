/**
 * What each view's picture is, said plainly so a person knows how far to
 * trust it: estimated (Live's solves: the coarse ones that run as you move
 * things, and the full-wave solve of your own antenna, which no measured
 * board has checked yet), or a stand-in (something drawn in place of the
 * person's own part, like the bench's patch where their antenna is). No view
 * says solved until a solve is checked against a measured board.
 */
import type { Device } from './device';
import { powerOrigin } from './power_from';
import type { Lens } from './state';

export type TrustKind = 'estimated' | 'stand-in';

export interface ViewTrust { kind: TrustKind; line: string }

/** The board's own antenna once solved: rough when the solve didn't ring down or left an inner ground out. */
export interface OwnSolve { rough: boolean }

export const TRUST_WORD: Record<TrustKind, string> = { estimated: 'Estimated', 'stand-in': 'Stand-in' };

/** How many heat-making parts carry a power nobody sourced (an import's guess from the name). */
function guessedPowers(d: Device): number {
  return d.parts.filter((p) => (p.kind === 'chip' || p.kind === 'regulator') && powerOrigin(p) === 'assumed').length;
}

/** The radio view's label, and how the All view's line names the radio picture. */
function radioTrust(d: Device, ownSolved: OwnSolve | null): (ViewTrust & { inAll: string }) | null {
  const own = d.ownAntenna;
  // The board's own copper with nothing solved on it yet is the board as it is: nothing to trust or doubt.
  if (d.hasAntenna === false && !(own && ownSolved)) return null;
  if (own && ownSolved) return { kind: 'estimated', inAll: `${own.ref}'s full-wave solve`, line: `${own.ref}'s own copper, solved full-wave on your GPU${ownSolved.rough ? ', roughly (its panel says why)' : ''}. No measured board has checked this solve yet.` };
  if (own?.unsolvableBecause) return { kind: 'stand-in', inAll: 'a stand-in patch', line: `A 2.4 GHz patch drawn where ${own.ref} is, not your antenna, which can't be solved from this file.` };
  if (own) return { kind: 'stand-in', inAll: 'a stand-in patch', line: `A 2.4 GHz patch drawn where ${own.ref} is, not your antenna. Ask about your antenna to open the panel that solves it.` };
  return { kind: 'estimated', inAll: 'a quick model', line: 'A quick model of the patch. Full solve checks it.' };
}

/**
 * The label for a view of this device; null where the view shows nothing to trust (the plain Device view).
 * allShowsRadio: whether the All view has its radio layer on (a stand-in patch on it makes the whole picture partly a stand-in).
 */
export function viewTrust(lens: Lens, d: Device, ownSolved: OwnSolve | null, allShowsRadio = false): ViewTrust | null {
  const guessed = guessedPowers(d);
  const fromPowers = guessed ? `, from part powers: ${guessed} guessed from names` : ', from each part\'s power';
  switch (lens) {
    case 'device': return null;
    case 'heat': return { kind: 'estimated', line: `A coarse heat solve on your computer${fromPowers}.` };
    case 'air': return { kind: 'estimated', line: 'A coarse airflow solve through the case, flat across the board.' };
    case 'flex': return { kind: 'estimated', line: 'A coarse bending solve of the board under the press.' };
    case 'radio': {
      const radio = radioTrust(d, ownSolved);
      return radio && { kind: radio.kind, line: radio.line };
    }
    case 'all': {
      const radio = radioTrust(d, ownSolved);
      return { kind: radio?.kind === 'stand-in' && allShowsRadio ? 'stand-in' : 'estimated', line: `Heat, air and bending are coarse solves${guessed ? ` (${guessed} part powers guessed)` : ''}${radio ? `; the radio is ${radio.inAll}` : ''}.` };
    }
  }
}
