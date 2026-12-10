/**
 * What a line's solved modes report beyond each mode's own numbers, shared by
 * `noburf modes` (node/modes_command.ts) and the workbench Line view
 * (workbench/cross_section.ts): a pair's Zdiff and Zcomm, and the mesh error
 * bar from one refinement.
 */
import type { LineMode } from './line_section';

/** What the mesh error bar covers, as the 3D mesh check says of its own (verify/accuracy.ts BAND_SCOPE). */
export const MODES_SCOPE = 'mesh discretization uncertainty only; it excludes the conductor loss and the material models the notes name';

/**
 * A first-order bound on the mesh error from one refinement: refine r+1 halves
 * every cell, and when the error falls at least as fast as the cell size, the
 * error left at refine r is at most twice what the halving moves.
 * tests/fem_mode_error_bar.test.ts checks that it covers the true Z0 error at
 * refine 0 and 1 on a stripline (Cohn's exact Z0) and the M08 boxed microstrip;
 * on M08 at refine 1 it does not cover eps_eff (2.4e-5 against a bar of
 * 5.7e-6), and that test pins the gap.
 */
export const MESH_ERROR_PER_CHANGE = 2;

/** Zdiff = 2 Z_odd and Zcomm = Z_even / 2 at each frequency that has both pair modes (the first of each parity). */
export function pairImpedances(modes: LineMode[]): Array<{ frequencyGHz: number; zDiffPiOhm: number; zCommPiOhm: number; zDiffPvOhm: number; zCommPvOhm: number }> {
  const frequencies = [...new Set(modes.map((m) => m.frequencyGHz))];
  return frequencies.flatMap((f) => {
    const at = modes.filter((m) => m.frequencyGHz === f);
    const even = at.find((m) => m.parity === 'even');
    const odd = at.find((m) => m.parity === 'odd');
    if (!even?.zPiOhm || !odd?.zPiOhm) return [];
    return [{
      frequencyGHz: f,
      zDiffPiOhm: 2 * odd.zPiOhm[0], zCommPiOhm: even.zPiOhm[0] / 2,
      zDiffPvOhm: 2 * odd.zPvOhm![0], zCommPvOhm: even.zPvOhm![0] / 2,
    }];
  });
}

/** Each mode of `coarse` beside its match on the finer mesh: same frequency, same parity (or same place without one). */
export function meshChanges(coarse: LineMode[], fine: LineMode[]) {
  const checked = new Set(fine.map((q) => q.frequencyGHz));
  return coarse.flatMap((m, index) => (checked.has(m.frequencyGHz) ? [m] : []).map(() => {
    const atF = (list: LineMode[]) => list.filter((q) => q.frequencyGHz === m.frequencyGHz);
    const place = atF(coarse).filter((q) => q.parity === m.parity).indexOf(m);
    const match = atF(fine).filter((q) => q.parity === m.parity)[place];
    const zPv = m.zPvOhm;
    const zPvFine = match?.zPvOhm;
    return {
      index,
      frequencyGHz: m.frequencyGHz,
      parity: m.parity,
      epsEff: match ? match.epsEff - m.epsEff : null,
      zPiOhm: match?.zPiOhm && m.zPiOhm ? match.zPiOhm[0] - m.zPiOhm[0] : null,
      zPvOhm: zPv && zPvFine ? zPvFine[0] - zPv[0] : null,
      zViOhm: match?.zViOhm && m.zViOhm ? match.zViOhm[0] - m.zViOhm[0] : null,
      relative: {
        epsEff: match ? Math.abs(match.epsEff - m.epsEff) / m.epsEff : null,
        zPiOhm: match?.zPiOhm && m.zPiOhm ? Math.abs(match.zPiOhm[0] - m.zPiOhm[0]) / Math.abs(m.zPiOhm[0]) : null,
        zPvOhm: zPv && zPvFine ? Math.abs(zPvFine[0] - zPv[0]) / Math.abs(zPv[0]) : null,
        zViOhm: match?.zViOhm && m.zViOhm ? Math.abs(match.zViOhm[0] - m.zViOhm[0]) / Math.abs(m.zViOhm[0]) : null,
      },
    };
  }));
}

export type MeshChange = ReturnType<typeof meshChanges>[number];

/** One figure's error bar: MESH_ERROR_PER_CHANGE times its largest change, absolute and relative. */
export interface FigureErrorBar { absolute: number; relative: number }

export type MeshErrorBar =
  | { ok: true; epsEff: FigureErrorBar; zPiOhm: FigureErrorBar | null; zPvOhm: FigureErrorBar | null; zViOhm: FigureErrorBar | null; checkedAtGHz: number[] }
  /** The finer mesh found fewer modes than the coarse one, so some mode has nothing to compare with. */
  | { ok: false };

/** The mesh error bar over every frequency and mode in `changes`: the largest change of each figure, times MESH_ERROR_PER_CHANGE. */
export function meshErrorBar(changes: MeshChange[]): MeshErrorBar {
  if (!changes.length) throw new Error('the mesh error bar needs at least one mode checked on the finer mesh');
  if (changes.some((c) => c.epsEff === null)) return { ok: false };
  const largest = (key: 'epsEff' | 'zPiOhm' | 'zPvOhm' | 'zViOhm'): FigureErrorBar | null => {
    const with_ = changes.filter((c) => c[key] !== null);
    if (!with_.length) return null;
    const worst = with_.reduce((a, b) => (Math.abs(b[key]!) > Math.abs(a[key]!) ? b : a));
    return { absolute: MESH_ERROR_PER_CHANGE * Math.abs(worst[key]!), relative: MESH_ERROR_PER_CHANGE * worst.relative[key]! };
  };
  return { ok: true, epsEff: largest('epsEff')!, zPiOhm: largest('zPiOhm'), zPvOhm: largest('zPvOhm'), zViOhm: largest('zViOhm'), checkedAtGHz: [...new Set(changes.map((c) => c.frequencyGHz))] };
}
