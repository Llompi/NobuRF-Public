# Verbatim copy of validation/openems/refset/rules.py at commit 20dd88a (branch claude/project-thread-x07mkp,
# the reference-set rule in force before the k=3 and k=4 runs). Not edited here: replace this file with an import
# once that file reaches main. Check with: git show 20dd88a:validation/openems/refset/rules.py | diff - <(tail -n +4 this file)
"""The rules that decide when an openEMS reference may arbitrate a row. Fixed before the first
reference run; any change after a run is logged in docs/openems-refs.md with the reason, and
never made to change one row's outcome (docs/textbook-exam.md, "The rules").

A row's openEMS value comes from the same exam code as NobuRF's (scripts/textbook_exam/exam.py
with openEMS solving every project file), so both are read off the curve the same way.
"""
from __future__ import annotations

from dataclasses import dataclass

# Ladder levels: level k divides the project's edge cell by k and multiplies its substrate cells by k.
# Level 1 is the exam's own mesh. Only levels finer than it (k >= 2) decide convergence, and at least
# MIN_FINE_LEVELS of them are needed. A case is run up the ladder until it converges or LADDER runs out.
LADDER = (1, 2, 3, 4, 6)
MIN_FINE_LEVELS = 3

# A row is converged when its last step, and the error left in its finest value (Richardson, below), are
# each at most this fraction of the row's own pass tolerance (2 % for a frequency the exam passes within
# 2 %, 0.5 dB for a dB level graded within 0.5 dB, ...), and the last step is no larger than the one before.
CONVERGED_FRACTION = 0.25

# Rows the exam grades pass/fail without a tolerance (the 4 GHz attenuation requirement) use these:
# (tolerance, relative). A unit not listed here makes such a row not arbitrable.
DEFAULT_TOLERANCE = {'dB': (0.5, False), 'GHz': (2.0, True), 'deg': (3.0, False)}

# The observed order is fitted in this range; a fit outside it is clamped (0.5 is the cautious end).
ORDER_RANGE = (0.5, 4.0)


@dataclass
class Verdict:
    converged: bool
    reference: float | None      # the finest level's value
    spread: float | None         # the band NobuRF is held to; see arbitrate()
    settled: str                 # 'agrees', 'differs', 'not converged', 'not arbitrable', 'no NobuRF value'
    note: str
    extrapolated: float | None = None


def richardson(ks: list[int], q: list[float]) -> tuple[float, float]:
    """(q_inf, order p) from the three finest levels, mesh size h = 1/k, error ~ C h^p.

    The order solves (q2 - q1) / (q3 - q2) = (h1^p - h2^p) / (h2^p - h3^p), clamped to ORDER_RANGE.
    Not monotone (the steps change sign): no order; q_inf is taken as q3 and the caller uses the steps.
    """
    h = [1 / k for k in ks]
    d1, d2 = q[1] - q[0], q[2] - q[1]
    if d1 == 0 or d2 == 0 or (d1 > 0) != (d2 > 0):
        return q[2], float('nan')

    def ratio(p: float) -> float:
        return (h[0] ** p - h[1] ** p) / (h[1] ** p - h[2] ** p)

    target = d1 / d2
    lo, hi = ORDER_RANGE
    # ratio(p) grows with p; clamp when the target lies outside [ratio(lo), ratio(hi)].
    if target <= ratio(lo):
        p = lo
    elif target >= ratio(hi):
        p = hi
    else:
        for _ in range(60):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if ratio(mid) < target else (lo, mid)
        p = (lo + hi) / 2
    q_inf = q[2] + d2 * h[2] ** p / (h[1] ** p - h[2] ** p)
    return q_inf, p


def arbitrate(values: dict[int, float | None], tolerance: float | None, relative: bool,
              nobu: float | None) -> Verdict:
    """values: level -> the row's openEMS value (None where the reading failed). tolerance: the row's pass
    tolerance, in percent of the value when relative, else in the row's units.

    - not arbitrable: the row has no tolerance.
    - not converged: a level above the lowest run has no reading; fewer than MIN_FINE_LEVELS levels with
      k >= 2; every step zero (a reading that does not move with the mesh, such as a grid sample, proves
      nothing); the last step or the Richardson error of the finest value above CONVERGED_FRACTION x
      tolerance; or a last step larger than the one before.
    - band: the largest of the spread over the levels k >= 2, the Richardson error and the convergence
      threshold. "agrees" when NobuRF lies within the band of the finest value, else "differs". Neither says
      who is right about the book; openEMS's own book verdict, from the same exam code, says that.
    """
    if tolerance is None:
        return Verdict(False, None, None, 'not arbitrable', 'the row has no tolerance')
    ks_all = sorted(values)
    missing = [k for k in ks_all[1:] if values[k] is None]
    if missing:
        return Verdict(False, None, None, 'not converged', f'no reading at L{missing[0]}')
    ks = [k for k in ks_all if k >= 2 and values[k] is not None]
    if len(ks) < MIN_FINE_LEVELS:
        last = values[ks_all[-1]] if ks_all else None
        return Verdict(False, last, None, 'not converged', f'{len(ks)} of {MIN_FINE_LEVELS} levels finer than L1')
    q = [values[k] for k in ks]
    scale = abs(q[-1]) / 100 if relative else 1.0
    threshold = CONVERGED_FRACTION * tolerance * scale
    steps = [abs(b - a) for a, b in zip(q[:-1], q[1:])]
    last, before = steps[-1], steps[-2]
    if not any(steps):
        return Verdict(False, q[-1], None, 'not converged', 'the reading does not move with the mesh')
    q_inf, p = richardson(ks[-3:], q[-3:])
    error = abs(q[-1] - q_inf) if p == p else max(last, before)
    band = max(max(q) - min(q), error, threshold)
    if last > threshold or error > threshold or last > before:
        why = (f'last step {last:.4g} > {threshold:.4g}' if last > threshold
               else f'error estimate {error:.4g} > {threshold:.4g}' if error > threshold
               else f'step grew ({before:.4g} -> {last:.4g})')
        return Verdict(False, q[-1], band, 'not converged', why, q_inf)
    if nobu is None:
        return Verdict(True, q[-1], band, 'no NobuRF value', '', q_inf)
    settled = 'agrees' if abs(nobu - q[-1]) <= band else 'differs'
    return Verdict(True, q[-1], band, settled, f'NobuRF {nobu:.4g} vs openEMS {q[-1]:.4g} +- {band:.3g}', q_inf)
