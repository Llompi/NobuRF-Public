"""Tabulate fdtd_fem_gap_fdtd.ts outputs against the like-for-like FEM reference.

    python3 scripts/lab/fdtd_fem_gap_table.py <dir with fdtd_*.json>

The references are the FEM numbers of fdtd_fem_gap_fem.ts for the FDTD's own
geometry (23 mm board and ground, open box 60-100 mm wide): with the
Djordjevic-Sarkar values per frequency for the template's runs, constant
eps_r 4.4 lossless for the 'pl' (PEC, lossless) runs. Z is FEM Z_VI, the
definition the FDTD fit uses, with the refine-1 shift added.
"""
import json
import os
import sys

REF = {
    'ds': ([3.388, 3.390, 3.409], [50.2, 50.95, 51.77]),
    'const': ([3.361, 3.390, 3.425], [50.4, 50.95, 51.66]),
}
d = sys.argv[1]
for t in ['s1', 's1_e80', 's1_pec', 's0.707', 's0.5', 's0.354', 's1_pec_lossless', 's1_pl_bigair', 's05_pl']:
    p = os.path.join(d, f'fdtd_{t}.json')
    if not os.path.exists(p):
        continue
    s = json.load(open(p))
    eps_ref, z_ref = REF['const' if ('_pl' in t or 'lossless' in t) else 'ds']
    for m in s['margins']:
        if m['extraMarginMm'] not in (0, 4):
            continue
        row = ' | '.join(
            f"{f['epsEff']:.4f} ({100 * (f['epsEff'] / eps_ref[i] - 1):+.2f}%) {f['z0']:.2f} ({100 * (f['z0'] / z_ref[i] - 1):+.2f}%) r{100 * f['residual']:.1f}"
            for i, f in enumerate(m['fit']))
        print(f"{t:16s} {s['cells']:8d} cells {round(s['solveS']):5d} s {s['steps'][0]:5d} steps m+{m['extraMarginMm']} | {row}")
