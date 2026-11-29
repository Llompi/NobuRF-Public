"""Arbitrates, with openEMS, the exam rows whose book reference is an ideal circuit, beside their book grades.

Some book references are ideal circuits that the drawn structure cannot match (junctions, step
discontinuities, open-end fringing). For those counted rows a blind openEMS solve of the same structure, run
up a mesh ladder, is the arbiter. The rule is the reference set's own, as it stood before the k = 3 and k = 4
runs: validation/openems/refset/rules.py, imported from there unchanged since commit 20dd88a (pinned_rules.py
stops the run if its sha256 differs). In short: only levels finer than level 1 (k >= 2) count and at least
three are needed;
the last step and a Richardson error estimate must each be within a quarter of the row's pass tolerance; a
converged row "agrees" when NobuRF lies within the band of the finest openEMS value, else "differs". Neither
says who is right about the book: openEMS's own value graded against the book says that, and only for a
converged row.

The openEMS values are read off the openEMS S-parameters by the exam's own read-off code
(openems/circuits/exam_readoff.py), on the openEMS runs' own 5 MHz grid. The openEMS solves themselves were
made by circuits/circuit_openems.py, not by exam.py as the rule's docstring describes for the
reference set's own runs. The exam's grades and tally are not changed.

    python3 scripts/textbook_exam/openems_grades.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from exam import FREQUENCY_TOL_PCT, verdict_for
from scorecard import GRADES, VERDICT, labels, number

sys.path.insert(0, str(Path(__file__).resolve().parent / 'openems'))
sys.path.insert(0, str(Path(__file__).resolve().parent / 'openems' / 'circuits'))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'validation' / 'openems' / 'refset'))
from exam_readoff import all_levels  # noqa: E402
from pinned_rules import rules  # noqa: E402

LADDER, arbitrate = rules.LADDER, rules.arbitrate

REFS = GRADES.parent / 'openems-refs.json'
# A later, uncounted NobuRF run of some rows (main at ed09944); shown under the counted rows.
LATER = GRADES.parent / 'after-98' / 'grades.json'


def us(text: str) -> str:
    return text.replace('Centre', 'Center')


def main() -> None:
    grades = json.loads(GRADES.read_text())
    later = json.loads(LATER.read_text())
    refs = json.loads(REFS.read_text())['refs']
    levels_of = all_levels()
    tolerance = FREQUENCY_TOL_PCT[0]  # every arbitrated row is a frequency graded relative to the book
    print('| Problem | Quantity | Book | NobuRF vs book | openEMS levels, GHz | openEMS vs book '
          '| NobuRF vs openEMS | Rule outcome |')
    print('| --- | --- | --- | --- | --- | --- | --- | --- |')
    outcomes: dict[str, int] = {}
    for ref in refs:
        values = levels_of.get((ref['case'], ref['quantity']))
        if not values or sorted(values) != list(LADDER[:len(values)]):
            raise SystemExit(f"{ref['case']} / {ref['quantity']}: openEMS levels {sorted(values or {})} are not "
                             f"the start of the ladder {LADDER}")
        rows = [(case, g, record) for record in (grades, later) for case in (ref['case'], ref['case'] + '-r2')
                for g in record.get(case, []) if g['quantity'] == ref['quantity']]
        if not any(record is grades for _, _, record in rows):
            raise SystemExit(f"openems-refs.json: no grade row for {ref['case']} / {ref['quantity']}")
        for case, g, _ in rows:
            if g['post_hoc'] or g['unit'] != 'GHz' or g['absolute']:
                raise SystemExit(f"{case} / {g['quantity']}: not a counted frequency row")
        shown = ', '.join(f"k{k} {'no reading' if v is None else f'{v:.4f}'}" for k, v in sorted(values.items()))
        reference = arbitrate(values, tolerance, True, None)
        if not reference.converged and max(values) != LADDER[-1]:
            raise SystemExit(f"{ref['case']} / {ref['quantity']}: not converged at k{max(values)}; the rule runs it "
                             f"up the ladder to k{LADDER[-1]} first")
        book = rows[0][1]['book']
        finest = values[max(values)]
        if finest is None:
            raise SystemExit(f"{ref['case']} / {ref['quantity']}: the finest openEMS level k{max(values)} has no reading")
        oe_err = 100 * (finest - book) / book
        oe_text = (f"{oe_err:+.1f} %, {VERDICT[verdict_for(oe_err, *FREQUENCY_TOL_PCT)].lower()}" if reference.converged
                   else f'{oe_err:+.1f} % at k{max(values)}, not graded (not converged)')
        for case, g, record in rows:
            v = arbitrate(values, tolerance, True, g['nobu'])
            outcome = v.settled + (f' ({v.note})' if v.settled == 'not converged' else '')
            source, quantity = labels(case, g)
            if record is later:
                source += ', main at ed09944 (not counted)'
            elif not case.endswith('-r2'):
                outcomes[v.settled] = outcomes.get(v.settled, 0) + 1
            print(f"| {source} | {us(quantity)} | {number(g['book'], g['unit'])} "
                  f"| {g['error_pct']:+.1f} %, {VERDICT[g['verdict']].lower()} | {shown} | {oe_text} "
                  f"| {100 * (g['nobu'] - finest) / finest:+.1f} % | {outcome} |")
    print()
    print('Exam-mesh rows by rule outcome:', ', '.join(f'{k} {n}' for k, n in outcomes.items()))


if __name__ == '__main__':
    main()
