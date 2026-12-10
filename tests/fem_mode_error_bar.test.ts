import { describe, expect, it } from 'vitest';
import { solveLineSection, type LineSection } from '../src/fem/line_section';
import { MESH_ERROR_PER_CHANGE, meshChanges, meshErrorBar } from '../src/fem/mode_report';

/**
 * The `noburf modes` mesh error bar (mode_report.ts, audit F7): at refine r it
 * is MESH_ERROR_PER_CHANGE times what refine r to r + 1 moves each figure, and
 * it should cover the true error at refine 0 and 1 on lines with an
 * independent answer: a stripline against Cohn's exact Z0, and the boxed
 * microstrip of validation/fem/references/modes2d.json (M08) against its
 * extrapolated static eps_eff and Z0.
 *
 * eps_eff on the microstrip is the exception, pinned here as a measured gap:
 * at refine 1 it reads 2.4e-5 high while its bar is 5.7e-6 (refine 0 to 1
 * flips the error's sign, so one change underrates it). M08's static
 * reference allows 1e-4 of dispersion at 0.1 GHz, so the gap is not yet
 * shown to be mesh error, but the bar does not cover it.
 */
const cases: Array<{ name: string; section: LineSection; fGHz: number; epsEff: number; z0Ohm: number }> = [
  {
    name: 'stripline, b 2 mm, w 1 mm, eps_r 2.2 (Cohn: Z0 67.7115 ohm)',
    section: {
      widthMm: 16, heightMm: 2, dielectrics: [{ x0: 0, y0: 0, x1: 16, y1: 2, epsR: 2.2 }],
      conductors: [{ name: 's', x0: 7.5, x1: 8.5, y0: 1, y1: 1 }],
    },
    fGHz: 1, epsEff: 2.2, z0Ohm: 67.7115,
  },
  {
    name: 'boxed microstrip M08 (Pozar Ex. 3.7 line in a 5W x 8h box)',
    section: {
      widthMm: 19.55, heightMm: 10.16, dielectrics: [{ x0: 0, y0: 0, x1: 19.55, y1: 1.27, epsR: 2.2 }],
      conductors: [{ name: 's', x0: 19.55 / 2 - 3.91 / 2, x1: 19.55 / 2 + 3.91 / 2, y0: 1.27, y1: 1.27 }],
    },
    fGHz: 0.1, epsEff: 1.8579143812452745, z0Ohm: 49.16464620770016,
  },
];

describe('the modes mesh error bar covers the true error (audit F7)', () => {
  for (const c of cases) {
    it(c.name, () => {
      const levels = [0, 1, 2].map((refine) => solveLineSection(c.section, { frequenciesGHz: [c.fGHz], count: 1, mesh: { refine } }).modes);
      for (const refine of [0, 1]) {
        const bar = meshErrorBar(meshChanges(levels[refine], levels[refine + 1]));
        if (!bar.ok) throw new Error('no error bar');
        const mode = levels[refine][0];
        const errors = { epsEff: Math.abs(mode.epsEff - c.epsEff), zPiOhm: Math.abs(mode.zPiOhm![0] - c.z0Ohm), zPvOhm: Math.abs(mode.zPvOhm![0] - c.z0Ohm), zViOhm: Math.abs(mode.zViOhm![0] - c.z0Ohm) };
        // eps_eff of a homogeneous line is exact on any mesh, so its bar is checked on the microstrip only.
        if (c.epsEff !== 2.2) {
          if (refine === 0) expect(errors.epsEff).toBeLessThanOrEqual(bar.epsEff.absolute);
          else expect(errors.epsEff).toBeGreaterThan(2 * bar.epsEff.absolute);
        }
        expect(errors.zPiOhm).toBeLessThanOrEqual(bar.zPiOhm!.absolute);
        expect(errors.zPvOhm).toBeLessThanOrEqual(bar.zPvOhm!.absolute);
        expect(errors.zViOhm).toBeLessThanOrEqual(bar.zViOhm!.absolute);
      }
      expect(MESH_ERROR_PER_CHANGE).toBe(2);
    }, 400_000);
  }
});
