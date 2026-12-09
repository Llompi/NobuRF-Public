/**
 * The 2D FEM mode solver on two lines openEMS solved before the FEM existed
 * (docs/fem.md section 4.4): the workbench's differential pair and the
 * section 7.3 alumina microstrip. openEMS values are read from its saved runs
 * where they hold them, and quoted from docs/differential-pairs.md where the
 * figure is the output of `noburf pair` on its Touchstone file.
 *
 *   npx tsx scripts/validate/fem_vs_openems.ts     (~10 min, one CPU core)
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { solveLineSection } from '../../src/fem/line_section';

const DATA = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs/validation/data');
const openEms = (name: string) => JSON.parse(readFileSync(resolve(DATA, `${name}.json`), 'utf8'));

// docs/differential-pairs.md, "Checked against openEMS": noburf pair on openems_diffpair_lossless_line_r0.1_thirds.s4p.
const OPENEMS_PAIR = { zDiffOhm: 97.25, zCommOhm: 25.64 };

function pair(): void {
  const lineW = 0.956;
  const gap = 1.912;
  for (const [boxW, boxH] of [[30, 15], [50, 25]]) for (const refine of [0, 1]) {
    const c = boxW / 2;
    const r = solveLineSection({
      widthMm: boxW, heightMm: boxH,
      dielectrics: [{ x0: c - 5, y0: 0, x1: c + 5, y1: 0.5, epsR: 4.4 }],
      conductors: [
        { name: 'p', x0: c - gap / 2 - lineW, x1: c - gap / 2, y0: 0.5, y1: 0.5 },
        { name: 'n', x0: c + gap / 2, x1: c + gap / 2 + lineW, y0: 0.5, y1: 0.5 },
      ],
    }, { frequenciesGHz: [5], count: 2, mesh: { refine } });
    const odd = r.modes.find((m) => m.parity === 'odd')!;
    const even = r.modes.find((m) => m.parity === 'even')!;
    console.log(`pair, box ${boxW} x ${boxH} mm, refine ${refine}: Zdiff ${(2 * odd.zPiOhm![0]).toFixed(2)} ohm (openEMS ${OPENEMS_PAIR.zDiffOhm}), Zcomm ${(even.zPiOhm![0] / 2).toFixed(2)} ohm (openEMS ${OPENEMS_PAIR.zCommOhm})`);
  }
}

function alumina(): void {
  const k0 = (2 * Math.PI * 10) / 299.792458;
  const coarse = openEms('openems_msline_msl_side2.5_e0.05_d6_thirds');
  const fine = openEms('openems_msline_msl_side2.5_e0.025_d12_thirds');
  const lossless = openEms('openems_msline_msl_side2.5_e0.05_d6_thirds_tand0');
  for (const [boxW, boxH] of [[15, 6], [30, 12]]) for (const tanDelta of [0, 0.3]) {
    const c = boxW / 2;
    const r = solveLineSection({
      widthMm: boxW, heightMm: boxH,
      dielectrics: [{ x0: c - 2.75, y0: 0, x1: c + 2.75, y1: 0.5, epsR: 9.9, tanDelta }],
      conductors: [{ name: 's', x0: c - 0.25, x1: c + 0.25, y0: 0.5, y1: 0.5 }],
    }, { frequenciesGHz: [10], count: 1, mesh: { refine: 1 } });
    const m = r.modes[0];
    const [br, bi] = m.betaPerMm;
    // openEMS reports eps_eff as Re(beta^2) / k0^2.
    const epsEff = (br * br - bi * bi) / (k0 * k0);
    const ref = tanDelta === 0
      ? `openEMS eps ${lossless.eps_eff_at_10}, Re Z ${lossless.re_z_at_10_ohm}`
      : `openEMS eps ${coarse.eps_eff_at_10} / ${fine.eps_eff_at_10}, Re Z ${coarse.re_z_at_10_ohm} / ${fine.re_z_at_10_ohm}`;
    console.log(`alumina, box ${boxW} x ${boxH} mm, tan_d ${tanDelta}: eps ${epsEff.toFixed(4)}, Z_VI ${m.zViOhm![0].toFixed(2)} ${m.zViOhm![1] < 0 ? '-' : '+'} ${Math.abs(m.zViOhm![1]).toFixed(2)}j, Z_PI ${m.zPiOhm![0].toFixed(2)} ohm (${ref})`);
  }
}

pair();
alumina();
