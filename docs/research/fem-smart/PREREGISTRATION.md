# Smarter driven FEM: pre-registration

Written 2026-12-03 (cdc68e5), before any experiment run. Intended home: `docs/research/fem-smart/PREREGISTRATION.md` (the path `validation/fem/heldout/README.md` already points to). Results due Sat 2026-12-05.

Labels: **[F]** fact checked in the repo or a log, **[I]** inference, **[P]** proposal that the project owner must accept or change before the first run.

## 1. Frame

- **Audience:** the project owner, the agent that runs the work, and the two reviewers.
- **Job:** decide which ideas get this week's compute, and fix how each is judged.
- **Constraints:** one free 8-core, 15 GB machine, about 45 machine-hours to Saturday, one large solve at a time.
- **Must not happen:** a threshold, option or case list chosen after seeing a result; a held-out case run twice for one method; a win that comes from a looser port or a coarser sweep.

### What I found that changes the plan

1. **[F] Today's solver cannot run most of the held-out set on this machine.** Mesh-only counts (no solve) at default second-order sizing:

| Case | Pass-0 unknowns at 4 / 3 / 2.5 edges per wavelength |
|---|---|
| dev `examples/patch-5g8-graded.json` | 244k |
| dev `scripts/colab/patch-peak.json` | 156k |
| chang 57x38 | 247k / 168k / 136k |
| chang 45.5x30.5 | 342k / 227k / 205k |
| chang 29.5x19.5 | 489k / 336k / 315k |
| chang 17x11-h9.525 | 629k / 274k / 248k |
| sheen patch | 297k / 195k / 154k |
| chang 19.5x13 | 803k / 592k / 429k |
| chang 17x11 | 920k / 695k / 473k |
| chang 14x9, 12x8, 10.5x7, 17x11-h1.524 | 1.07M to 1.15M / 781k to 838k / 581k to 721k |
| chang 9x6 | 1.54M / 927k / 772k |
| sheen coupler | 1.55M / 889k / 526k |
| sheen low-pass filter | 5.94M (PML sized at 0.5 GHz, mesh at 20 GHz) |

   The known ceiling is about 806k unknowns with `--float32-factor --memory-gb 12`; 1.58M does not fit (docs/fem-driven.md).
2. **[F] Pure CLI defaults run nothing relevant.** The default cap is 250k unknowns (`project_driven.ts:69`) and the default factor limit is 2,048 MB. The dev patch needs 2,797 MB at pass 0, and `validation/projects/patch_baseline_graded_e0.25_d6.json` starts at 413,776 unknowns. Every past dev run passed `--memory-gb 12`.
3. **[F] Gate 1 has nothing to run.** `scripts/fem/adapters.ts` registers no adapter (`FEM_ADAPTERS = []`) and `scorecard.md` reads "not run 26". None of the 26 cases goes through `solveProjectFem`, so no adaptive change can move them.
4. **[F] Every held-out port is a zero-width line port.** docs/fem-driven.md says a line port does not converge in FEM (ΔS 0.055 then 0.092), and the files are hash-frozen, so a `width` cannot be added.
5. **[F] The sweep is most of the wall time.** In `adapt3.log` the 12 sweep solves took 4,835 s of 5,749 s (84 %), and 6 of them refactorized at 620 to 905 s each. In `run-band.log` the sweep took 1,377 s of 2,094 s (66 %).
6. **[F] The dev history is not monotone.** With the 2.5 mm port the Re Z_in peak read 4.675 GHz (428k, adapted at 6 GHz), 4.700 (468k, at 5.05 GHz) and 4.683 (474k, at 4.75 GHz). **[I]** Run-to-run scatter near 470k is about 0.4 %, so a claimed gain under 0.5 % is noise.
7. **[F]** `HELDOUT.json` first named `patch_baseline_graded_e0.25_d6.json` as the dev patch; commit 2 of this branch corrected it to `examples/patch-5g8-graded.json` and its variants, which the history runs used.

### Operational definitions [P]

- **Today's solver (baseline B):** commit cdc68e5, `solveProjectFem`, order 2, 8 threads, 12 GB limit, float32 factor, `maxUnknowns` 650,000, everything else default (deltaS 0.02, 6 passes, bulk 0.5, shrink 0.6, sweep tolerance 2e-3, adapt at band middle).
- **Sizing rule, fixed now:** start at the first of 4, 3, 2.5 edges per wavelength whose pass-0 mesh has at most 325,000 unknowns (half the cap, so one refinement fits). If none does, the case is "out of reach" and no arm runs it.
- **Held-out set as runnable (H5):** chang 57x38 (4), 45.5x30.5 (3), 29.5x19.5 (2.5), 17x11-h9.525 (3), sheen patch (4). The other nine are reported as out of reach.
- **Accuracy:** relative error of the case's feature frequency (lowest Re Z_in maximum for Chang, S11 minimum for the Sheen patch, Re Z_in peak for the dev patch), read by one shared reader on the swept grid.
- **References:** dev patch 4.74 GHz (openEMS line port, 0.25 mm, edge rule). Held-out: the measured value. The FDTD "Refined" column of docs/validation.md 7.4 is reported beside it as a same-feed reference.
- **Model-error rule:** chang 17x11-h9.525 is run and must complete, but its accuracy is not graded: FDTD with the same feed is 14.6 % off there, so any agreement would be accidental.
- **Equal accuracy:** within 0.5 points of error on a frequency (two grid steps of a Chang band; the scatter in finding 6). For S-parameters, max |ΔS| of 2e-3 against direct solves.
- **Beats:** at most 0.67 times the unknowns or the wall time. Unknown claims are tested by giving the arm a cap of 433,000 against B at 650,000.
- **Gate 1 in practice:** the existing `tests/fem_*.test.ts` stay green, plus the dev-patch comparison below. It is a non-regression check. Only the sweep experiment touches code the 26 cases could exercise.

## 2. Ranked experiments

| Rank | Experiment | Why here |
|---|---|---|
| 1 | E-SWEEP: cheaper sweep solves (idea 5) | 66 to 84 % of wall time; accuracy is exactly testable |
| 2 | E-ADAPT: adapt at the features, several frequencies (idea 1 + multi-frequency) | fixes a known false stop; prior for an unknowns win is weak (finding 6) |
| 3 | E-PORT: stop refining into the line port (new) | 38 % of the indicator sits there, and every held-out port is a line |
| 4 | E-FLAG: FDTD/FEM disagreement (idea 3) | free analysis on baseline output; reported, not gated |

Deferred, with reasons:

- **Goal-oriented refinement (idea 2).** **[I]** For a one-port, complex-symmetric system the dual solution for Z_in is the primal field, so the dual-weighted indicator reduces to today's. All five runnable held-out cases and the dev patch are one-ports, so the predicted effect is nil, and the goal itself contains the port singularity. It needs a two-port dev case first. Anchor: Becker and Rannacher, Acta Numerica 2001. (Ingelström and Bondeson, CMAME 2003, on Maxwell: I believe this exists; verify.)
- **Solver choice (idea 4).** Fifteen cases cannot both fit and test a rule. The table above already gives one: if no ladder step fits, use FDTD.
- **z-limited refinement.** Needs mesher work in `tet_mesh.ts`. **[I]** It is the likeliest way to bring the nine out-of-reach cases in; next week's first item.

### E-SWEEP

- **Hypothesis:** the sweep on a fixed mesh can be at least 1.5 times faster with S unchanged within 2e-3.
- **Mechanism:** `reusingFactorize` (`krylov.ts:119`) starts GMRES from zero, at tolerance 1e-10 and 40 iterations, then refactorizes on failure. Start instead from the Galerkin projection onto earlier sweep solutions, and stop at a tolerance tied to the sweep's (fixed now: 1e-6, 80 iterations). Anchors: Parks, de Sturler et al., "Recycling Krylov subspaces", SIAM J. Sci. Comput. 2006; AAA: Nakatsukasa, Sète, Trefethen 2018. A reduced-basis surrogate (de la Rubia, Razafison, Maday, IEEE T-MTT 2009; verify) is a stretch goal and a separate method.
- **Files:** `krylov.ts`, `sweep.ts`, the sweep closure in `project_driven.ts:462`.
- **Compute:** in the same process as B, on B's final mesh: about 0.5 h per case.
- **Failure mode:** time moves from refactorizations into long GMRES runs.
- **PASS:** on the dev patch and each H5 case, max |ΔS| against B's sweep on the output grid is at most 2e-3, and against two fresh double-precision direct solves at 1/3 and 2/3 of the band at most 2e-3; median sweep wall-time ratio at most 0.67; no case above 1.0. All five held-out cases count.
- **Control:** the tolerance change alone, with no projection, to show which part gives the gain.

### E-ADAPT

- **Hypothesis:** adapting at the feature frequencies reaches B's accuracy with 0.67 times the unknowns.
- **Mechanism:** B adapts at the band middle, where S barely moves, and stops early (docs/fem-driven.md). The arm sums `errorIndicators` over up to three frequencies: the features found by a pass-0 sweep. Second arm: features from one FDTD run (`noburf solve`). Anchor: multi-frequency adaptive meshing is commercial practice; I know no paper I would cite with confidence.
- **Files:** `AdaptiveOptions.fAdaptHz` to a list; loop at `project_driven.ts:420-455`.
- **Compute:** about 1.5 h per case per arm.
- **Failure mode:** more factorizations per pass eat the time; finding 6 suggests the effect is inside the noise.
- **PASS, dev:** arm at cap 433k has error at most B's at 650k plus 0.2 points, and total wall time at most B's.
- **PASS, held-out:** on the four graded H5 cases, arm error at most B's plus 0.5 points on at least three, none worse by more than 1.5 points; all five complete; total wall time at most B's.
- **Control:** the FDTD-seeded arm must beat the self-seeded arm by 0.3 points or 20 % time on dev, or FDTD seeding is dropped as unneeded.

### E-PORT

- **Hypothesis:** refinement at a line port is wasted, because the quantity it chases diverges.
- **Mechanism:** no column touching a line port is refined below the project's own `mesh.graded.edge_cell`, the width FDTD gives the same port. No free parameter.
- **Files:** `refinementHints` (`project_driven.ts:327`).
- **PASS:** same rules and caps as E-ADAPT, plus last-pass ΔS no larger than B's on dev.
- **Control:** B on `scripts/colab/patch-peak.json` (the 2.5 mm sheet port), which shows what a regular port gives.
- **Stop:** runs on held-out only if dev passes by Sat 12:00 UTC.

### E-FLAG

Flag a case when FEM and FDTD feature frequencies differ by more than 2 %. Report the flag beside each solver's error to measurement. **[I]** I expect it to miss shared feed-model error (the thick Chang rows). With five cases this is a table, not a verdict.

## 3. Baseline protocol (runs first, in this order)

1. Commit this file and one harness script that applies the sizing rule and the shared reader. Record `nproc`, memory and Node version.
2. Dev: B on `examples/patch-5g8-graded.json`, on `scripts/colab/patch-peak.json`, and once more on the first to measure run-to-run time scatter.
3. Dev null control: no adaptive passes, uniform sizing scaled to land within 10 % of B's final unknowns. If its error is within 0.2 points of B's, the indicator is not earning its cost; stop and tell the project owner before any experiment.
4. Held-out: B once on each H5 case, with the E-SWEEP check solves in the same process only if E-SWEEP has passed dev.
5. `npx vitest run` on the FEM tests, before and after each method.

## 4. Anti-tuning rules

- **After dev results:** code may change freely, up to three named variants per experiment. Caps, tolerances, the sizing ladder, H5 and the pass rules may not.
- **Before a held-out run:** the method's commit hash and options go in the log. A dev fail means no held-out run.
- **After a held-out result:** nothing changes. A changed method has a new name and reruns all five cases, and both results are reported.
- **Off limits for development:** the ungraded twins in `examples/benchmarks/` (`chang1986-*.json`, `sheen1990-patch.json`, `sheen1990-branch-line-coupler-sma.json`). They are the held-out geometries.
- **Reporting:** every run, including fails, crashes and out-of-reach cases, goes in the results table.

## 5. Where I disagree with the brief

- **Gate 2 cannot be met as written this week.** Five of 14 held-out cases can run, all one-port patches. A pass means "holds on five patches".
- **Goal-oriented refinement is not the next step.** On one-ports it is today's indicator.
- **FDTD seeding is unproven as necessary.** A pass-0 FEM sweep may find the same features; the control decides.
- **The sweep, not the mesh, is where the time goes.** The brief ranks it last; I rank it first.
- **"Equal accuracy" against measurement cannot resolve 1 % effects** when the feed model alone moves the answer by 1.5 % or more. The held-out gate here is a do-no-harm check.
