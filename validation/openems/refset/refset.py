"""The standing openEMS reference set for the textbook exam: openEMS solves the exam's own
project files up a mesh ladder, the exam's own code reads each row off the openEMS curves, and
rules.py decides whether openEMS has converged far enough to arbitrate the row.

    # openEMS at ladder levels until every row of the case converges (results are reused)
    /opt/oems/venv/bin/python validation/openems/refset/refset.py run line,stub-notch
    # one level only
    /opt/oems/venv/bin/python validation/openems/refset/refset.py run line --levels 1,2
    # add a series measured elsewhere (another machine, another script); see docs/openems-refs.md
    python3 validation/openems/refset/refset.py ingest path/to/series.json
    # print the openEMS column (also written to docs/textbook-exam/openems/column.json)
    python3 validation/openems/refset/refset.py column

The book grading is not touched: docs/textbook-exam/results/grades.json is only read, and the
exam's grading code runs unchanged on the openEMS S-parameters. The verdict it gives there is
openEMS's own book verdict, which is what tells a book-model gap from a NobuRF error.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(REPO / 'scripts' / 'textbook_exam'))
sys.path.insert(0, str(HERE))

from pinned_rules import rules  # noqa: E402

OUT = REPO / 'docs' / 'textbook-exam' / 'openems'
SERIES = OUT / 'series.json'        # level -> value per (case, quantity), from runs here and ingested ones
NOBU_GRADES = REPO / 'docs' / 'textbook-exam' / 'results' / 'grades.json'


def project_sha(project: dict) -> str:
    return hashlib.sha256((json.dumps(project, indent=2) + '\n').encode()).hexdigest()


# The last main commit before #96 made the Djordjevic-Sarkar model the default for a bare tan_delta.
# Up to it, NobuRF drew a bare tan_delta as a constant conductivity exact at loss_reference_ghz,
# which is what the converter draws.
BEFORE_DS_DEFAULT = 'd9d4ce0^1'


def nobu_loss_was_conductivity(name: str) -> bool:
    """Whether NobuRF's own solve of this project drew a bare tan_delta as a conductivity."""
    import subprocess
    result = REPO / 'docs' / 'textbook-exam' / 'results' / name / 'result.json'
    if not result.exists():
        return False
    commit = json.loads(result.read_text())['provenance'].get('git_commit')
    if not commit:
        return False
    run = subprocess.run(['git', 'merge-base', '--is-ancestor', commit, BEFORE_DS_DEFAULT], cwd=REPO,
                         capture_output=True)
    return run.returncode == 0


def openems_solver(k: int, threads: int):
    """A stand-in for build.solve that runs openEMS at ladder level k instead of NobuRF."""
    import build
    import project_to_openems as p2o

    def solve(project: dict) -> build.Solved:
        name = project['name']
        committed = build.PROJECT_DIR / f'{name}.json'
        if not committed.exists() or json.loads(committed.read_text()) != project:
            raise RuntimeError(f'{name}: the exam would build a project that differs from {committed}; '
                               'a reference must be of the structure NobuRF solved')
        out_dir = OUT / f'L{k}' / name
        result_path = out_dir / 'result.json'
        if result_path.exists():
            previous = json.loads(result_path.read_text())
            if (previous['provenance']['project_sha256'] == project_sha(project)
                    and previous['provenance'].get('converter_sha256') == p2o.converter_sha()):
                return build.Solved(name, out_dir, previous, previous['solve_ms'] / 1e3)
        start = time.time()
        print(f'  openEMS L{k} {name} ...', flush=True)
        result = p2o.solve(project, k, out_dir, threads, lossy_as_conductivity=nobu_loss_was_conductivity(name))
        print(f'  openEMS L{k} {name}: {time.time() - start:.0f} s', flush=True)
        return build.Solved(name, out_dir, result, time.time() - start)

    return solve


def run_case_at_level(case: str, k: int, threads: int) -> list[dict]:
    """The exam's own rows for `case`, computed from openEMS at level k, each with its pass tolerance."""
    import exam

    original_graded, original_solve = exam.graded, exam.solve

    def graded(case_, source, quantity, book, nobu, unit, tol_pass, tol_close, *args, **kwargs):
        g = original_graded(case_, source, quantity, book, nobu, unit, tol_pass, tol_close, *args, **kwargs)
        g.extra['tol_pass'] = tol_pass
        return g

    exam._kits.clear()  # kits are cached by label; each level needs its own
    exam.graded, exam.solve = graded, openems_solver(k, threads)
    try:
        grades = exam.CASES[case]()
    finally:
        exam.graded, exam.solve = original_graded, original_solve
        exam._kits.clear()
    rows = []
    for g in grades:
        if 'tol_pass' in g.extra:
            tol, relative = g.extra['tol_pass'], not g.absolute
        else:
            tol, relative = rules.DEFAULT_TOLERANCE.get(g.unit, (None, False))
        rows.append({'case': case, 'quantity': g.quantity, 'unit': g.unit, 'book': g.book, 'value': g.nobu,
                     'book_verdict': g.verdict, 'tolerance': tol, 'relative': relative, 'post_hoc': g.post_hoc})
    return rows


def load_series() -> dict:
    return json.loads(SERIES.read_text()) if SERIES.exists() else {}


def save_series(series: dict) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    SERIES.write_text(json.dumps(series, indent=1, sort_keys=True) + '\n')


def key(case: str, quantity: str, source: str) -> str:
    return f'{source} | {case} | {quantity}'


def record(series: dict, row: dict, k: int, source: str, provenance: dict) -> None:
    entry = series.setdefault(key(row['case'], row['quantity'], source), {
        'case': row['case'], 'quantity': row['quantity'], 'unit': row['unit'], 'book': row['book'],
        'tolerance': row['tolerance'], 'relative': row['relative'], 'post_hoc': row['post_hoc'],
        'source': source, 'levels': {}})
    if (entry['tolerance'], entry['relative']) != (row['tolerance'], row['relative']):
        # Levels already recorded were judged against the stored tolerance; never mix two silently.
        raise SystemExit(f'{entry["case"]} / {entry["quantity"]}: the exam now gives tolerance '
                         f'{row["tolerance"]} (relative {row["relative"]}), the series holds {entry["tolerance"]} '
                         f'(relative {entry["relative"]}). Log why in docs/openems-refs.md, then delete the entry.')
    entry['levels'][str(k)] = {'value': row['value'], 'book_verdict': row['book_verdict'], **provenance}


def current_levels(e: dict) -> dict[int, float | None]:
    """The entry's values by level. A cloud level drawn by another version of the converter is left out:
    it describes a different drawing of the structure."""
    import project_to_openems as p2o
    sha = p2o.converter_sha()
    return {int(k): v['value'] for k, v in e['levels'].items()
            if e['source'] != 'cloud' or v.get('converter_sha256') == sha}


def converged_all(series: dict, case: str, source: str) -> bool:
    entries = [e for e in series.values() if e['case'] == case and e['source'] == source and not e['post_hoc']]
    for e in entries:
        if not rules.arbitrate(current_levels(e), e['tolerance'], e['relative'], None).converged:
            return False
    return bool(entries)


def cmd_run(a) -> None:
    import project_to_openems as p2o

    levels = [int(v) for v in a.levels.split(',')] if a.levels else list(rules.LADDER)
    for case in a.cases.split(','):
        for k in levels:
            series = load_series()
            fine_done = [j for j in levels if 2 <= j < k]
            if not a.levels and len(fine_done) >= rules.MIN_FINE_LEVELS and converged_all(series, case, 'cloud'):
                print(f'{case}: every counted row converged below L{k}; stopping the ladder')
                break
            rows = run_case_at_level(case, k, a.threads)
            provenance = {'openems_version': p2o.openems_version(), 'converter_sha256': p2o.converter_sha()}
            series = load_series()  # another run may have written meanwhile
            for row in rows:
                record(series, row, k, 'cloud', provenance)
            save_series(series)
            for row in rows:
                print(f'{case:14} L{k} {row["quantity"]}: {row["value"]} {row["unit"]} (book {row["book"]}, {row["book_verdict"]})')


def cmd_ingest(a) -> None:
    """A series measured elsewhere: {"source": "...", "provenance": {...}, "rows": [{"case", "quantity",
    "levels": {"1": value, ...}}, ...]}. Case and quantity must name an exam row; the book value and the
    NobuRF value come from grades.json, and the tolerance from the exam's own graded() call (recorded by a
    cloud run of the case at any level), never from the file."""
    data = json.loads(Path(a.file).read_text())
    if data['source'] == 'cloud':
        raise SystemExit('source "cloud" is reserved for runs made by refset.py run')
    nobu = json.loads(NOBU_GRADES.read_text())
    series = load_series()
    for row in data['rows']:
        known = [g for g in nobu.get(row['case'], []) if g.get('quantity') == row['quantity']]
        if not known:
            raise SystemExit(f'{row["case"]} / {row["quantity"]}: not an exam row in {NOBU_GRADES}')
        g = known[0]
        cloud = series.get(key(row['case'], row['quantity'], 'cloud'))
        if cloud is None:
            raise SystemExit(f'{row["case"]} / {row["quantity"]}: run `refset.py run {row["case"]} --levels 1` first, '
                             'so the tolerance comes from the exam itself')
        for k, value in row['levels'].items():
            record(series, {'case': row['case'], 'quantity': row['quantity'], 'unit': g['unit'], 'book': g['book'],
                            'value': value, 'book_verdict': '', 'tolerance': cloud['tolerance'],
                            'relative': cloud['relative'], 'post_hoc': g.get('post_hoc', False)},
                   int(k), data['source'], data.get('provenance', {}))
    save_series(series)
    print(f'ingested {len(data["rows"])} rows from {data["source"]}')


def cmd_column(_a) -> None:
    nobu = json.loads(NOBU_GRADES.read_text())
    series = load_series()
    out = []
    print('| Problem | Quantity | Book | NobuRF | openEMS (finest) | openEMS levels | Converged | openEMS vs book | NobuRF vs openEMS | Source |')
    print('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for name, e in sorted(series.items(), key=lambda kv: (kv[1]['case'], kv[1]['quantity'], kv[1]['source'])):
        values = current_levels(e)
        match = [g for g in nobu.get(e['case'], []) if g.get('quantity') == e['quantity']]
        nobu_value = match[0]['nobu'] if match else None
        v = rules.arbitrate(values, e['tolerance'], e['relative'], nobu_value)
        finest = str(max(values)) if values else None
        book_verdict = e['levels'][finest].get('book_verdict', '') if finest else ''
        ladder = ', '.join(f'L{k} ' + ('none' if values[k] is None else f'{values[k]:.4g}') for k in sorted(values))
        out.append({**e, 'nobu': nobu_value, 'converged': v.converged, 'reference': v.reference, 'band': v.spread,
                    'extrapolated': v.extrapolated,
                    'settled': v.settled, 'note': v.note, 'openems_book_verdict': book_verdict})
        quantity = e['quantity'].replace('|', '\\|') + (' (not counted)' if e['post_hoc'] else '')
        print(f"| {e['case']} | {quantity} | {e['book']} {e['unit']} | {nobu_value if nobu_value is None else round(nobu_value, 4)} "
              f"| {'' if v.reference is None else round(v.reference, 4)} | {ladder} | {'yes' if v.converged else 'no: ' + v.note} "
              f"| {book_verdict} | {v.settled} | {e['source']} |")
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'column.json').write_text(json.dumps(out, indent=1) + '\n')


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='cmd', required=True)
    r = sub.add_parser('run')
    r.add_argument('cases')
    r.add_argument('--levels', default='')
    r.add_argument('--threads', type=int, default=0)
    i = sub.add_parser('ingest')
    i.add_argument('file')
    sub.add_parser('column')
    a = parser.parse_args()
    {'run': cmd_run, 'ingest': cmd_ingest, 'column': cmd_column}[a.cmd](a)


if __name__ == '__main__':
    main()
