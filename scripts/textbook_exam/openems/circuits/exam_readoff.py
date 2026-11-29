"""Reads each openEMS circuit run with the exam's own read-off code, next to analyze.py's reading.

The reference-set rule (../refset_rules.py, a copy of validation/openems/refset/rules.py at
20dd88a) takes a row's openEMS value from the same exam code that reads NobuRF's, so both curves
are read the same way. The exam's graders in exam.py
read the quantities below; the calls here are theirs, applied to the openEMS S-parameters:

  binomial, chebyshev  grade_match: midpoint of nw.band_below(|Gamma|, 0.1, around 3 GHz), the load
                       100 ohm applied with nw.gamma_in_terminated
  stepped-lpf          case_stepped_lpf: nw.first_crossing(|S21| dB, -3 dB, from 0.5 GHz)
  branch-line          case_branch_line: nw.refine_minimum(|S41|) and (|S11|) over 2 to 4 GHz
  resonator            case_resonator: nw.refine_minimum(-|S21|) over 4 to 5.5 GHz

The openEMS runs are sampled every 5 MHz (1.9 MHz for the resonator). The exam samples NobuRF every
50 MHz (exam.BAND; the resonator every 5 MHz), so the table also reads each run resampled to the exam's
own grid (S interpolated linearly in real and imaginary parts). openems_grades.py uses the full grid.

    python3 exam_readoff.py            # every run in results_v2 and results_ladder
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Callable

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))  # scripts/textbook_exam
import network as nw  # noqa: E402
from analyze import s_matrix  # noqa: E402

RUNS = (HERE / 'results_v2', HERE / 'results_ladder')
LEVEL = {'coarse': 1, 'fine': 2, 'k3': 3, 'k4': 4, 'k6': 6}
BAND_CENTER = 'Centre of the matched band (|Gamma| <= 0.1)'  # grades.json's own spelling
EXAM_GRID = np.linspace(0.25, 6.5, 126)  # exam.BAND
RESONATOR_GRID = np.linspace(4.0, 5.5, 301)  # case_resonator's sweep

Key = tuple[str, str]
ReadOff = Callable[[np.ndarray, np.ndarray], 'float | None']


def band_center(f: np.ndarray, s: np.ndarray) -> float | None:
    mag = np.abs(nw.gamma_in_terminated(s, nw.gamma_of(100, 50)))
    band = nw.band_below(f, mag, 0.1, 3.0) or nw.band_below(f, mag, 0.1, nw.refine_minimum(f, mag, 1.8, 4.2))
    return (band[0] + band[1]) / 2 if band else None


READOFFS: dict[str, tuple[np.ndarray, list[tuple[Key, ReadOff]]]] = {
    'pozar-ex5.6-binomial': (EXAM_GRID, [(('binomial', BAND_CENTER), band_center)]),
    'pozar-ex5.7-chebyshev': (EXAM_GRID, [(('chebyshev', BAND_CENTER), band_center)]),
    'pozar-ex8.6-stepped-lpf': (EXAM_GRID, [(('stepped-lpf', '-3 dB cutoff'),
                                             lambda f, s: nw.first_crossing(f, nw.db(s[:, 1, 0]), -3, 0.5))]),
    'pozar-7.5-branch-line': (EXAM_GRID, [
        (('branch-line', 'Isolation (S41) null'), lambda f, s: nw.refine_minimum(f, np.abs(s[:, 3, 0]), 2.0, 4.0)),
        (('branch-line', 'Input match (S11) null'), lambda f, s: nw.refine_minimum(f, np.abs(s[:, 0, 0]), 2.0, 4.0))]),
    'pozar-6.3-halfwave-resonator': (RESONATOR_GRID, [(('resonator', 'Resonant frequency'),
                                                      lambda f, s: nw.refine_minimum(f, -np.abs(s[:, 1, 0]), 4.0, 5.5))]),
}


def s_of(npz: Path) -> tuple[np.ndarray, np.ndarray]:
    d = np.load(npz)
    z = np.array([v @ np.linalg.inv(i) for v, i in zip(d['V'], d['I'])])
    return d['f'] / 1e9, s_matrix(z, np.full(z.shape[-1], 50.0))


def resampled(f: np.ndarray, s: np.ndarray, grid: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    g = grid[(grid >= f[0] - 1e-9) & (grid <= f[-1] + 1e-9)]
    flat = s.reshape(len(f), -1)
    out = np.array([np.interp(g, f, c.real) + 1j * np.interp(g, f, c.imag) for c in flat.T]).T
    return g, out.reshape((len(g),) + s.shape[1:])


def runs() -> list[tuple[str, int, Path]]:
    seen: dict[tuple[str, int], Path] = {}
    for folder in RUNS:
        for npz in sorted(folder.glob('*.npz')):
            name, res = npz.stem.rsplit('_', 1)
            if name not in READOFFS or res not in LEVEL:
                raise SystemExit(f'{npz}: unknown circuit or level')
            if (name, LEVEL[res]) in seen:
                raise SystemExit(f'{npz}: level {LEVEL[res]} also in {seen[name, LEVEL[res]]}')
            seen[name, LEVEL[res]] = npz
    return [(name, k, npz) for (name, k), npz in sorted(seen.items())]


def all_levels(exam_grid: bool = False) -> dict[Key, dict[int, float | None]]:
    """Row -> level -> openEMS value, read the exam's way (None where the read-off finds nothing)."""
    out: dict[Key, dict[int, float | None]] = {}
    for name, k, npz in runs():
        grid, reads = READOFFS[name]
        f, s = s_of(npz)
        if exam_grid:
            f, s = resampled(f, s, grid)
        for key, read in reads:
            out.setdefault(key, {})[k] = read(f, s)
    return out


def analyze_value(summary: dict, quantity: str) -> float | None:
    """The same quantity as analyze.py reported it, for the comparison column."""
    if quantity == BAND_CENTER:
        return summary.get('band_mid_ghz')
    if quantity == '-3 dB cutoff':
        return (summary.get('cutoff_3db_ghz') or [None])[0]
    if quantity == 'Resonant frequency':
        return summary.get('s21_peak_ghz')
    minima = summary['s41_minima' if 'S41' in quantity else 's11_minima']
    inside = [m for m, _ in minima if 2.0 <= m <= 4.0]
    return inside[0] if len(inside) == 1 else None


def analyze_levels() -> dict[Key, dict[int, float | None]]:
    """analyze.py's numbers at every level it was run on (results_ladder/analyze_all_levels.txt)."""
    out: dict[Key, dict[int, float | None]] = {}
    for line in (HERE / 'results_ladder' / 'analyze_all_levels.txt').read_text().splitlines():
        name, _, payload = line.partition(' ')
        summary = json.loads(payload)
        for key, _ in READOFFS[name][1]:
            out.setdefault(key, {})[LEVEL[summary['res']]] = analyze_value(summary, key[1])
    return out


def ghz(v: float | None) -> str:
    return 'none' if v is None else f'{v:.4f}'


def mhz(a: float | None, b: float | None) -> str:
    return 'n/a' if a is None or b is None else f'{1000 * (a - b):+.2f}'


def main() -> None:
    full, coarse, ana = all_levels(), all_levels(exam_grid=True), analyze_levels()
    print("| Row | Level k | exam read-off, GHz | on the exam's grid, GHz | difference, MHz "
          "| analyze.py, GHz | difference, MHz |")
    print('| --- | --- | --- | --- | --- | --- | --- |')
    for key in sorted(full):
        for k in sorted(full[key]):
            e, c, a = full[key][k], coarse[key][k], ana.get(key, {}).get(k)
            row = f"{key[0]} {key[1]}".replace('|', r'\|')
            print(f"| {row} | {k} | {ghz(e)} | {ghz(c)} | {mhz(c, e)} "
                  f"| {ghz(a)} | {mhz(a, e)} |")


if __name__ == '__main__':
    main()
