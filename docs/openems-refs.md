# The openEMS reference set

When NobuRF and a textbook disagree, there are two possible explanations. NobuRF
may have it wrong, or the book's model may leave something out, such as a
junction, an open end, dispersion or a finite board. A second field solver on
the same structure tells the two apart, but only once its own answer has
stopped moving with the mesh. A reference that is itself too coarse can point
at a "fix" for a bug that isn't there. That happened on Nov 21 with a Chang
patch reference that had 8 substrate cells.

This reference set makes that check routine. openEMS solves the exam's own
project files at a ladder of meshes. The exam's own code reads each row off the
openEMS curves. A fixed rule then decides whether openEMS has converged far
enough to arbitrate the row.

## How it works

- **The same structure.** [`project_to_openems.py`](../validation/openems/refset/project_to_openems.py)
  reads a NobuRF project file and draws it in CSXCAD: the board outline, each
  dielectric layer, zero-thickness PEC copper and a lumped port in one vertical
  column at each port's (x, y). The air around the board and the frequency
  grid come from the project. Anything it can't draw exactly stops it with an
  error that names the field. That includes cut shapes, vias, solids, coax
  ports, lossy copper, dispersive materials, ports other than 50 Ω and a PML
  other than 8 cells.
- **The same loss model.** Since #96, NobuRF draws a bare `tan_delta` with the
  wideband Djordjevic-Sarkar model. Before #96 it drew a constant conductivity,
  exact at `loss_reference_ghz`. openEMS draws only the second. So a lossy
  substrate is drawn only when NobuRF's own result for that project was solved
  on a commit before #96. The exam's results were solved on `0858537`.
- **The same measurement.** [`refset.py`](../validation/openems/refset/refset.py)
  runs the exam's case functions in `scripts/textbook_exam/exam.py` with
  openEMS standing in for `noburf solve`. Calibration kits, TRL de-embedding,
  load terminations and curve readers are the exam's own, so both solvers'
  numbers are read the same way. The lumped ports differ between the solvers,
  and TRL removes them. Before solving, `refset.py` checks that the exam
  builds exactly the committed project file NobuRF solved.
- **The book grading is untouched.** `docs/textbook-exam/results/grades.json`
  is only read. The verdict that the exam's code gives the openEMS value is
  openEMS's own book verdict. If openEMS also misses the book, the book's model
  is what's incomplete.

## The rules

**Current revision: the rules of `20dd88a` (Nov 22), the post-review rules.** Commit ids on this
page are from NobuRF's development history; the public port is commits c2fb52de to 94f37131.
They replace the first revision, `12d67be`. A later change, `6357439`, was
reverted. The change log gives the differences and when each revision came
relative to the runs.

The rules live in [`rules.py`](../validation/openems/refset/rules.py). The
first revision (`12d67be`) was committed before any reference run. The current
one (`20dd88a`) came after the Ex. 3.7 line's levels 1 to 3 had been seen, and
it changed one of those rows (see the change log). Any change goes in the
change log below, with its reason and every row whose outcome it changes. A
change is never made to change one row's outcome. The header of `rules.py` still says
"fixed before the first reference run". It is left that way on purpose, so
the file stays byte-identical to `20dd88a`, the copy that main's exam rows
cite.

- **Ladder.** At level k, the project's edge cell is divided by k and its
  substrate cells are multiplied by k, for k = 1, 2, 3, 4 and 6. Level 1 is the
  exam's own mesh. The largest cell stays the project's, capped at a twentieth
  of the shortest wavelength in the densest dielectric. The ladder refines the
  copper edges and the substrate, where the fields vary fastest. It does not
  refine the air and the cells along a line, which every level shares with
  NobuRF's solve. "Converged" therefore means converged for that largest cell. Copper edges get
  openEMS's thirds rule: one line a third of the edge cell inside the copper and
  one two thirds outside. A step or junction edge gets a single line on the
  edge. The energy stop is 60 dB, against 50 dB in the exam.
- **Converged.** Only levels finer than the exam's own count (k ≥ 2), and
  at least three of them are needed. The threshold is a quarter of the row's
  own pass tolerance: 0.5 % for a frequency the exam passes within 2 %, or
  0.125 dB for a level graded within 0.5 dB.
  - The last step must be within the threshold, and no larger than the step
    before it.
  - The finest value's remaining error must also be within the threshold. That
    error comes from a Richardson fit of the three finest levels (h = 1/k, with
    the order clamped to 0.5 to 4). When the steps change sign, the larger of
    the last two steps stands in for it.
  - A reading missing at any level above the lowest, or a reading that never
    moves with the mesh, is not converged.

  Rows the exam grades only pass or fail, without a tolerance, use 0.5 dB for
  levels, 2 % for frequencies and 3° for phases. A row in any other unit is not
  arbitrable. A row that is not converged is not arbitrated.
- **Band.** This is the largest of three quantities: the range of openEMS
  values over the levels with k ≥ 2, the Richardson error and the threshold.
- **Settled.** "Agrees" means NobuRF lies within the band around the finest
  openEMS value. Otherwise the row is "differs".
- **Ring-down.** A run whose excited port voltage has not fallen 40 dB below
  its peak by the end of the record stops the case with an error. openEMS
  itself stops at a 60 dB energy decay.

## Results

`python3 validation/openems/refset/refset.py column` prints this table and
writes `docs/textbook-exam/openems/column.json`. The per-level Touchstone files
are in `docs/textbook-exam/openems/L<k>/`. NobuRF's values are the exam's, on
main at `0858537` with the exam's default mesh.

As of Nov 22, these rows come from the cloud runs:

| Row | Book | NobuRF | openEMS by level (L1, L2, L3, L4) | Converged | openEMS vs book | NobuRF vs openEMS |
| --- | --- | --- | --- | --- | --- | --- |
| Ex. 3.7 εe of the 50 Ω line | 1.871 | 1.9017 | 1.9025, 1.9022, 1.9024, 1.9023 | yes | close (+1.7 %) | agrees |
| Ex. 3.7 phase of the 21.9 mm line at 2.5 GHz | 90° | 90.78° | 90.798, 90.796, 90.803, 90.802 | yes | pass | agrees |
| Ex. 3.7 Z0 | 50 Ω | 50.12 Ω | 49.68, 50.00, 50.10, 50.16 | no (Richardson error 0.27 Ω > 0.25 Ω; extrapolates to about 50.4 Ω) | pass | not arbitrated |
| Open-stub notch, S21 null | 2.5 GHz | 2.4826 GHz | 2.4853, 2.4870, 2.4873, 2.4873 | yes | pass | agrees (0.19 % apart, band 0.012 GHz) |

Three rows converge and agree with NobuRF: εe, the line's phase and the notch.
The εe row is the one that explains a grade. openEMS lands where NobuRF does,
at +1.7 % over Pozar's eq. 3.195, and it doesn't move with the mesh, so the
exam's "close" on εe comes from the book's closed form (a static,
infinite-board formula), not from the solver. The notch's band is the 0.0124 GHz
threshold, which exceeds both the spread (0.0003 GHz) and the Richardson error
(0.00005 GHz). It is about 2.6 times NobuRF's 0.0048 GHz gap.

Z0 is the kind of row the stricter rules exist for. Each step looks small, but
the strip-edge singularity converges slowly, and the Richardson estimate says
the finest value is still 0.27 Ω from its limit. That's just outside a quarter
of the 1 Ω pass tolerance (0.25 Ω), so openEMS doesn't arbitrate the row. A
level-6 run might settle it; none has been made.

## Adding a series measured elsewhere

A reference run on another machine, or with another script, goes in through
`refset.py ingest <file.json>` and is arbitrated by the same rules:

```json
{
  "source": "blind openEMS run (who ran it, date)",
  "provenance": {"openems_version": "...", "script": "...", "commit": "...", "levels": "how level k was meshed"},
  "rows": [
    {"case": "stepped-lpf", "quantity": "-3 dB cutoff", "levels": {"2": 2.18, "3": 2.17, "4": 2.168}}
  ]
}
```

`case` and `quantity` must name a row in `grades.json`. The book value and the
NobuRF value always come from there, never from the file. The tolerance comes
from the exam's own `graded()` call, so the case must have been run here at
least once, at any level. A file can't set the tolerance, and it can't use the
source name `cloud`. Nothing checks that each level refines the one before it,
so the provenance must say how the levels were built, and a reviewer reads it.

## Running it

openEMS builds from public source in a cloud container in about 15 minutes
with [`build_openems.sh`](../validation/openems/refset/build_openems.sh). The
references so far were made with openEMS v0.37.0-87-gccb4472 and CSXCAD
v0.7.0-11-g7a24c75, at about 200 Mcells/s on 4 cores. A two-port line costs
about 1 minute per run at level 1 and about 10 minutes at level 4, and every
port is excited in turn.

```sh
/opt/oems/venv/bin/python validation/openems/refset/refset.py run line,stub-notch   # climbs the ladder until converged
/opt/oems/venv/bin/python validation/openems/refset/refset.py run line --levels 4   # one level
python3 validation/openems/refset/test_refset.py                                     # rules and mesh, no openEMS needed
```

Results are reused when both the project file and the converter are unchanged.

## Change log

- Nov 22, the rules pin is enforced where the rules are used. No rule or
  converter changed and no result moved. The repository's CI runs no Python,
  so the test that pins `rules.py` to the `20dd88a` file never ran on its own.
  [`pinned_rules.py`](../validation/openems/refset/pinned_rules.py) now checks
  the file's sha256 every time the rules are loaded, and stops the run if it
  differs. `refset.py`, the exam's `openems_grades.py` and the tests load the
  rules only through it, and it compiles the bytes it hashed, so a stale
  `__pycache__` file cannot stand in for them. The pin is on the file's exact
  bytes, with LF line endings: `.gitattributes` marks `rules.py` `-text` so Git
  for Windows does not convert it to CRLF. A Windows checkout made before this
  change still has CRLF and stops; `rm validation/openems/refset/rules.py && git checkout -- validation/openems/refset/rules.py`
  restores the LF file.

- Nov 22, converter follow-up from the review of the reference set. No rule changed. The
  converter's edge rule used to sample seven points along each copper edge.
  Where a stub met a line, the junction made the edge look two-sided, so the
  notch's feed line got a single line on its top edge where the calibration
  kit's identical line got thirds lines. The DUT feed and the TRL kits were
  therefore meshed differently at every level. Edges are now split at the
  layer's vertices, and pieces with copper on both sides are ignored. A test
  checks that the notch's feed edges get the kit's lines. Slanted copper,
  expression lengths and unknown materials now stop the converter instead of
  passing silently or raising raw errors.
  - The same rule also changes an edge that another shape only partly
    covers, such as the wide side of a step between widths: it now gets
    thirds lines where it used to get one line on the edge. Edges that are
    fully free or fully covered mesh as before. No reference-set row has a step.
    The exam's branch-line, binomial, Chebyshev, quarter-wave and stub-tuner
    projects do, and they would mesh differently from before when run here.
    The converter's docstring still says a step gets one line on the edge, and
    the branch that would place that line cannot be reached. Both will be
    removed with the next converter change, because any edit to that
    file changes its hash and forces every reference to be recomputed. The same
    change will make `length_mm` refuse "nan mm", "inf mm" and a bare `true`
    (which it now reads as 1 mm).
  - `rules.py` is now imported by the exam's arbitration
    (`scripts/textbook_exam/openems_grades.py`) instead of copied. Its sha256
    is pinned to the `20dd88a` file by a test. A cloud run whose exam
    tolerance differs from the stored one now stops instead of overwriting it.
  - Every reference was recomputed. The Ex. 3.7 line has no junctions and
    reads the same to every printed digit. The kits' meshes are bitwise
    identical; their S-parameters moved by about 1e-6 at most, because
    openEMS's energy end criterion stops at a slightly different step from
    run to run.
  - `refset.py run` states its stop condition explicitly (`fine_done`, the
    levels with k ≥ 2 already run). The ladder stops at the same levels as
    before.
  - The notch moved from 2.4920, 2.4904, 2.4896 and 2.4891 GHz to 2.4853,
    2.4870, 2.4873 and 2.4873 GHz on L1 to L4. The finest value is now 0.19 %
    from NobuRF, where it had been 0.26 %. The row agrees
    under both converters.

- Nov 22, the step-growth test: changed in `6357439`, then reverted. The
  binomial and Chebyshev transformers failed the test "last step no larger
  than the one before" with tiny steps. The binomial read 2.9864, 2.9864 and
  2.9851 GHz at L3, L4 and L6, and the Chebyshev 2.9821, 2.9813 and 2.9780 GHz.
  These are the circuit runs, in
  `scripts/textbook_exam/openems/circuits/results_ladder/`, arbitrated in
  docs/textbook-exam.md under "Rows openEMS arbitrates".
  - The change dropped the test and leaned on an order-0.5 Richardson estimate
    instead, which would have passed both rows.
  - It was reverted. It arrived right after those rows failed, and its
    argument doesn't hold. Steps 3 → 4 and 4 → 6 change h by the same 1/12,
    so a converging reading should take steps that are equal at first order and
    shrinking at higher orders. Steps that grow 40 times (binomial) and 3.8
    times (Chebyshev) mean the readings are not yet in their asymptotic range.
    That is exactly what the test is there to catch.
  - The rules of `20dd88a` stand, and both rows stay "not converged". A finer
    level (L8), or a reading that resolves the band center more finely, would
    be the way to settle them.

- Nov 22, `20dd88a`, after an independent adversarial review. The Ex. 3.7
  line's levels 1 to 3 had been seen, and the change was made after that. It
  came out of the review's findings, not out of a row, but it did change
  outcomes on rows already seen:
  - Z0 went from "converged, agrees" to "not converged". Under the `12d67be`
    rules it read 50.12 against openEMS 50.10 ± 0.25 Ω on L1 to L3, and it
    would still agree there with L4 added. Under `20dd88a`, L1 no longer
    counts, and the Richardson error of 0.27 Ω exceeds the 0.25 Ω threshold.
    This change goes against NobuRF.
  - The phase row read "not converged (step grew, 0.0018 → 0.0067°)" on L1 to
    L3. It converged and agrees once L4 was added, under either revision, so
    `20dd88a` did not change its outcome.
  - εe agreed under both revisions.

  The changes were:
  - Stricter rules. L1 no longer counts toward convergence, so three levels
    finer than it are needed. A Richardson error estimate of the finest value
    must also be within the threshold, and it widens the band. A missing reading
    or a reading that never moves with the mesh is not converged. Rows without a
    tolerance in other units are not arbitrable, and the 2 % default for
    frequencies is now relative, as intended.
  - Ingest takes the tolerance from the exam, not from the file.
  - Lossy substrates are drawn only where NobuRF's own solve predates #96 (see
    "The same loss model").
  - Levels are kept per converter version.
  - Runs are checked for ring-down, and PML size and port impedance are checked
    before solving.
  - The build script is pinned to the openEMS commit used here.
  - Every reference was recomputed with the new converter.

- Nov 21, before any converged result: the first level-1 run read the Ex. 3.7
  line's εe as 2.44 on an εr of 2.2. The mesher had tested "copper on one side
  of this edge" against the copper of every layer. The ground plane covers
  everything, so it dropped the strip-edge lines. Edges are now found layer by
  layer, and a test checks the thirds lines on the strip edges. The converter's
  hash is now part of each result's provenance, so results from the old
  converter are not reused. No rule changed.
