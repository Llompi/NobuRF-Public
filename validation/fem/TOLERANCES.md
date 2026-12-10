# Where the FEM pass/fail limits came from

Generated from `tolerance-trace.json` and the reference files by `npx tsx scripts/fem/tolerance_trace.ts`. Do not edit by hand.

The reference set was frozen in commit 16164f8. The first FEM result was committed in 68783ac at 2026-11-29 09:24 UTC.

Two tests keep this page honest. `tests/fem_tolerance_trace.test.ts` fails if a band limit or a grader limit differs from this trace, has no entry, or was set after the first result other than as a rule-derived value that J signed off and MANIFEST.json names with its value. Planted edits of each kind are part of the test. A history test in the development repository, where the commits named here live, reads the git history: every value must equal its value at the commit named here, every date must match that commit, and every per-case limit must equal its value just before the first result, unless its case is listed as added after.

## Summary

- 44 band limits, 8 limits the grader applies to every case, and 45 per-case choices (the band each case uses, overrides, stated reference uncertainties).
- 42 band limits and all 8 grader limits were set before any FEM result existed.
- 2 band limits were set after: straight_exact.order_second_order, s_param_exact.order_second_order. J chose them on Nov 30 (amendment 4), after the first order-2 driven result failed only its order row. They follow the rule 2p - 0.4 to 2p + 0.6, which gives the first-order windows frozen before any result; the rule itself was first written down in amendment 4.
- 3 per-case choices belong to cases added after the first result (M08b-microstrip-boxed-uncertainty). Each copies a frozen case under a new name with its stated reference uncertainty, and the original keeps its grade.

## What a result file chooses

Two limits are picked by what a result says about itself, and the trace cannot check that claim: `element_order` (2 or more selects the second-order window) and `port_modes` (`analytic` selects the looser 2e-3 unitarity limit, `discrete` the 1e-5 one). The adapters in `scripts/fem/` set both, not the solvers. The frozen `symmetry` text (|S11 - S22| within default_abs) is not graded as written: the grader checks S11 and S22 each against the reference, which allows a difference up to twice that.

## Rules

- **order_window:** [2p - 0.4, 2p + 0.6] for elements of order p, stated in amendment 4 (MANIFEST.json amendments_4), after the first FEM result. Edge elements of order p converge eigenvalues as h^(2p) on smooth problems. At p = 1 the rule gives [1.6, 2.6], the window frozen before any result; amendment 4 applies it at p = 2. For S-parameters the same rate is the amendment's own reasoning; the cited paper covers eigenvalues only. Source: D. Boffi, Finite element approximation of eigenvalue problems, Acta Numerica 19 (2010), https://www.cambridge.org/core/journals/acta-numerica/article/finite-element-approximation-of-eigenvalue-problems/4BD87CC520C7E11CF402981AA58D77E2.

## Band straight_exact

- **Grades:** M01-wr90-empty, M04-slab-loaded-guide, M07-wr90-lossy-fill, M09-square-pi, E01-rect-cavity, E02-cube, E05-slab-loaded-cavity, E06-cavity-q.
- **In the latest scorecard:** 78 graded values; 3 over their limit. Largest error relative to its limit: 199.0 % (M09-square-pi, union_kc2_spectrum_per_mm2 12: TE/TM, default mesh).

### straight_exact.default_rel = 0.005

- **Means:** At the default mesh, an eigenvalue or cutoff frequency on a straight-walled shape may be off by at most 0.5 %.
- **Origin:** A judgement made when the limit was set: What a user should get without refining.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### straight_exact.converged_rel = 0.0005

- **Means:** After refining (the extrapolated value), an eigenvalue or cutoff frequency on a straight-walled shape may be off by at most 0.05 %.
- **Origin:** A judgement made when the limit was set: Ten times tighter: refining must actually remove the error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### straight_exact.order = [1.6, 2.6]

- **Means:** Lowest-order elements: the error must shrink between h^1.6 and h^2.6 (theory: h^2).
- **Origin:** A judgement made when the limit was set: Lowest-order edge elements converge eigenvalues as h^2 (the frozen text); the window allows 0.4 below for meshes not yet in the asymptotic range and 0.6 above.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### straight_exact.order_second_order = [3.6, 4.6]

- **Means:** Second-order elements: the error must shrink between h^3.6 and h^4.6 (theory: h^4).
- **Origin:** Computed by the rule [2p - 0.4, 2p + 0.6] for elements of order p, with p = 2. Amendment 4: the frozen windows were stated for lowest-order elements only. J chose, on a decision card after the first order-2 driven result, to shift them by 2 for second-order elements (h^4 in place of h^2).
- **Set:** 2026-11-30 17:04 UTC, commit 32328cc (decided 2026-11-30 05:24 UTC, committed later), **after** the first FEM result, signed off by J (amendment 4).

## Band curved_exact

- **Grades:** M02-circular-empty, M03-coax-ptfe, M11-ring-sector-dauge, E03-cylinder-cavity, E04-sphere-cavity.
- **In the latest scorecard:** no graded result in scorecard.json.

### curved_exact.default_rel = 0.005

- **Means:** At the default mesh, a value on a shape with curved walls may be off by at most 0.5 %.
- **Origin:** A judgement made when the limit was set: What a user should get without refining; curved walls add a facet error that refining removes.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### curved_exact.converged_rel = 0.001

- **Means:** After refining (the extrapolated value), a value on a shape with curved walls may be off by at most 0.1 %.
- **Origin:** A judgement made when the limit was set: Twice the straight-wall limit: flat facets on a curved wall leave a geometry error floor.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### curved_exact.order = [1.4, 2.6]

- **Means:** The error must shrink with mesh size h at an observed rate between h^1.4 and h^2.6.
- **Origin:** A judgement made when the limit was set: Lower bound 0.2 under straight walls: the facet error competes with the field error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band edge_singular_exact

- **Grades:** M05-stripline-cohn, M06-coupled-stripline-cohn.
- **In the latest scorecard:** 8 graded values; 0 over their limit. Largest error relative to its limit: 36.0 % (M06-coupled-stripline-cohn, Z0o_ohm , default mesh).

### edge_singular_exact.default_rel = 0.01

- **Means:** At the default mesh, an impedance with zero-thickness strips may be off by at most 1 %.
- **Origin:** A judgement made when the limit was set: Strip edges put a 1/sqrt(r) singularity in the field, which a uniform mesh resolves slowly.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### edge_singular_exact.converged_rel = 0.002

- **Means:** After refining (the extrapolated value), an impedance with zero-thickness strips may be off by at most 0.2 %.
- **Origin:** A judgement made when the limit was set: Same reasoning as the default-mesh limit, tightened because refining must remove most of the error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### edge_singular_exact.order = [0.8, 2.2]

- **Means:** The error must shrink with mesh size h at an observed rate between h^0.8 and h^2.2.
- **Origin:** A judgement made when the limit was set: The edge singularity limits the rate to about h^1 unless the mesh is graded.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band edge_singular_numeric

- **Grades:** M08-microstrip-boxed, M08b-microstrip-boxed-uncertainty.
- **In the latest scorecard:** 8 graded values; 0 over their limit. Largest error relative to its limit: 21.9 % (M08-microstrip-boxed, Z0_ohm_static , default mesh).

### edge_singular_numeric.default_rel = 0.01

- **Means:** At the default mesh, an impedance whose reference is itself a numerical solve may be off by at most 1 %.
- **Origin:** A judgement made when the limit was set: Strip edges put a 1/sqrt(r) singularity in the field, which a uniform mesh resolves slowly.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### edge_singular_numeric.converged_rel = 0.003

- **Means:** After refining (the extrapolated value), an impedance whose reference is itself a numerical solve may be off by at most 0.3 %.
- **Origin:** A judgement made when the limit was set: Looser than edge_singular_exact (0.002) by 0.001, which covers the up to 2e-4 uncertainty of the reference (two independent Laplace solves) with margin.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### edge_singular_numeric.order = [0.8, 2.2]

- **Means:** The error must shrink with mesh size h at an observed rate between h^0.8 and h^2.2.
- **Origin:** A judgement made when the limit was set: The same strip-edge singularity as edge_singular_exact limits the rate to about h^1.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band singular_published

- **Grades:** M10-lshape-dauge, M12-checkerboard-dauge, E07-thick-l-dauge, E08-fichera-dauge.
- **In the latest scorecard:** 20 graded values; 0 over their limit. Largest error relative to its limit: 33.6 % (M12-checkerboard-dauge, te_lambda_spectrum 10: TE10, default mesh).

### singular_published.default_rel = 0.01

- **Means:** At the default mesh, an eigenvalue on a shape with re-entrant corners may be off by at most 1 %.
- **Origin:** A judgement made when the limit was set: Corner singularities converge slowly.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### singular_published.converged_rel = 0.001

- **Means:** After refining (the extrapolated value), an eigenvalue on a shape with re-entrant corners may be off by at most 0.1 %.
- **Origin:** A judgement made when the limit was set: Dauge's published values carry 9 to 12 digits, except Fichera (E08), whose values carry their own stated uncertainty (see the case limits below). Source: M. Dauge, benchmark computations for Maxwell equations, https://perso.univ-rennes1.fr/monique.dauge/benchmax.html.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### singular_published.order = [1, 2.6]

- **Means:** The error must shrink with mesh size h at an observed rate between h^1 and h^2.6.
- **Origin:** A judgement made when the limit was set: The L-shape first eigenvalue converges at h^(4/3); the window starts below that.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band homogeneous_eps_eff

- **Grades:** M03-coax-ptfe, M05-stripline-cohn.
- **In the latest scorecard:** 2 graded values; 0 over their limit. Largest error relative to its limit: 0.0 % (M05-stripline-cohn, eps_eff , refined mesh).

### homogeneous_eps_eff.default_rel = 0.0001

- **Means:** At the default mesh, eps_eff of a line in a uniform fill may be off by at most 0.01 %.
- **Origin:** A judgement made when the limit was set: A TEM mode in a uniform fill has beta = k0 sqrt(eps_r) on any mesh; more than 1e-4 means a formulation bug.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### homogeneous_eps_eff.converged_rel = 0.0001

- **Means:** After refining (the extrapolated value), eps_eff of a line in a uniform fill may be off by at most 0.01 %.
- **Origin:** A judgement made when the limit was set: Same as default.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### homogeneous_eps_eff.order = none

- **Means:** No convergence-rate check: the value should be exact on any mesh.
- **Origin:** A judgement made when the limit was set: Exact on any mesh, so there is no rate to measure.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band loss

- **Grades:** M03-coax-ptfe, M07-wr90-lossy-fill.
- **In the latest scorecard:** 4 graded values; 0 over their limit. Largest error relative to its limit: 0.6 % (M07-wr90-lossy-fill, alpha_c_TE10_Np_per_m , default mesh).

### loss.default_rel = 0.03

- **Means:** At the default mesh, an attenuation constant may be off by at most 3 %.
- **Origin:** A judgement made when the limit was set: Loss needs the fields at the walls, which converge more slowly than eigenvalues.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### loss.converged_rel = 0.005

- **Means:** After refining (the extrapolated value), an attenuation constant may be off by at most 0.5 %.
- **Origin:** A judgement made when the limit was set: Same reasoning as the default-mesh limit, tightened because refining must remove most of the error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### loss.order = [0.8, 2.6]

- **Means:** The error must shrink with mesh size h at an observed rate between h^0.8 and h^2.6.
- **Origin:** A judgement made when the limit was set: Wall fields converge about one order below eigenvalues.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band q_factor

- **Grades:** E06-cavity-q.
- **In the latest scorecard:** no graded result in scorecard.json.

### q_factor.default_rel = 0.02

- **Means:** At the default mesh, a cavity Q may be off by at most 2 %.
- **Origin:** A judgement made when the limit was set: Q from wall losses depends on tangential H at the walls.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### q_factor.converged_rel = 0.003

- **Means:** After refining (the extrapolated value), a cavity Q may be off by at most 0.3 %.
- **Origin:** A judgement made when the limit was set: Same reasoning as the default-mesh limit, tightened because refining must remove most of the error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### q_factor.order = [0.8, 2.6]

- **Means:** The error must shrink with mesh size h at an observed rate between h^0.8 and h^2.6.
- **Origin:** A judgement made when the limit was set: Q depends on wall fields, which converge about one order below eigenvalues.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band closed_form_fit

- **Grades:** no case yet.
- **In the latest scorecard:** no graded result in scorecard.json.

### closed_form_fit.default_rel = 0.015

- **Means:** At the default mesh, eps_eff against the Kirschning-Jansen formula may be off by at most 1.5 %.
- **Origin:** A judgement made when the limit was set: The formula is a curve fit quoted at 0.6 % for an open line, applied here to a boxed line; 1.5 % covers fit plus box. Source: M. Kirschning and R. H. Jansen, Electronics Letters 18(6), 1982, accuracy 0.6 % quoted by the authors.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### closed_form_fit.converged_rel = 0.015

- **Means:** After refining (the extrapolated value), eps_eff against the Kirschning-Jansen formula may be off by at most 1.5 %.
- **Origin:** A judgement made when the limit was set: Refining cannot beat the formula's own error, so the same 1.5 %.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### closed_form_fit.order = none

- **Means:** No convergence-rate check: the reference is a curve fit, so the rate of the error against it means nothing.
- **Origin:** A judgement made when the limit was set: The fit itself is only good to about 0.6 %, so the error stops shrinking long before the mesh is fine.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band s_param_exact

- **Grades:** D01-wr90-straight, D02-wr90-dielectric-slab, D02b-wr90-lossy-slab, D03-coax-bead.
- **In the latest scorecard:** no graded result in scorecard.json.

### s_param_exact.default_abs = 0.01

- **Means:** At the default mesh, each |S| may be off by at most 0.01 (absolute).
- **Origin:** A judgement made when the limit was set: A driven run should be usable without refining.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### s_param_exact.converged_abs = 0.002

- **Means:** After refining, each |S| may be off by at most 0.002.
- **Origin:** A judgement made when the limit was set: Five times tighter: refining must remove the error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### s_param_exact.default_phase_deg = 1

- **Means:** At the default mesh, S21 phase may be off by 1 degree, or by default_phase_rel times the electrical length if that is larger.
- **Origin:** A judgement made when the limit was set: A fixed floor so that very short lines are not held to an impossibly small phase error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### s_param_exact.converged_phase_deg = 0.2

- **Means:** After refining: 0.2 degree, or converged_phase_rel times the electrical length if larger.
- **Origin:** A judgement made when the limit was set: A fixed floor so that very short lines are not held to an impossibly small phase error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### s_param_exact.default_phase_rel = 0.005

- **Means:** The phase limit grows with line length: 0.5 % of the electrical length at the default mesh.
- **Origin:** A judgement made when the limit was set: The same 0.5 % asked of beta in the eigen cases, since phase = beta x length.
- **Set:** 2026-11-29 06:49 UTC, commit e24fbac, **before** the first FEM result, signed off by J (amendment 2).

### s_param_exact.converged_phase_rel = 0.0005

- **Means:** After refining: 0.05 % of the electrical length.
- **Origin:** A judgement made when the limit was set: The same 0.05 % asked of refined eigenvalues on straight walls, since phase = beta x length.
- **Set:** 2026-11-29 06:49 UTC, commit e24fbac, **before** the first FEM result, signed off by J (amendment 2).

### s_param_exact.unitarity_discrete_ports = 0.00001

- **Means:** A lossless two-port must conserve power to 1e-5 when the ports use the solver's own computed port modes.
- **Origin:** A judgement made when the limit was set: With discrete port modes the only error left is the linear solve.
- **Set:** 2026-11-29 06:56 UTC, commit cfe2738, **before** the first FEM result, signed off by J (amendment 3).

### s_param_exact.unitarity_analytic_ports = 0.002

- **Means:** With textbook (analytic) port mode shapes, power must be conserved to 2e-3.
- **Origin:** A judgement made when the limit was set: A textbook profile on a mesh has an O(h^2) projection error, so it cannot reach 1e-5.
- **Set:** 2026-11-29 06:56 UTC, commit cfe2738, **before** the first FEM result, signed off by J (amendment 3).

### s_param_exact.matched_floor_db = -40

- **Means:** A straight matched guide must reflect below -40 dB at the default mesh.
- **Origin:** A judgement made when the limit was set: A reflection above -40 dB on a uniform guide means the port or mesh adds a mismatch.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### s_param_exact.order = [1.6, 2.6]

- **Means:** Lowest-order elements: S errors must shrink between h^1.6 and h^2.6.
- **Origin:** A judgement made when the limit was set: Set equal to the eigenvalue window: S-parameters were expected to converge at the same h^2 rate.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### s_param_exact.order_second_order = [3.6, 4.6]

- **Means:** Second-order elements: S errors must shrink between h^3.6 and h^4.6.
- **Origin:** Computed by the rule [2p - 0.4, 2p + 0.6] for elements of order p, with p = 2. Amendment 4: the frozen windows were stated for lowest-order elements only. J chose, on a decision card after the first order-2 driven result, to shift them by 2 for second-order elements (h^4 in place of h^2).
- **Set:** 2026-11-30 17:04 UTC, commit 32328cc (decided 2026-11-30 05:24 UTC, committed later), **after** the first FEM result, signed off by J (amendment 4).

## Band scattering_exact

- **Grades:** D04-mie-sphere.
- **In the latest scorecard:** no graded result in scorecard.json.

### scattering_exact.default_rel = 0.03

- **Means:** At the default mesh, a radar cross-section against the Mie series may be off by at most 3 %.
- **Origin:** A judgement made when the limit was set: RCS adds the absorbing boundary and the far-field transform to the volume error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### scattering_exact.converged_rel = 0.005

- **Means:** After refining (the extrapolated value), a radar cross-section against the Mie series may be off by at most 0.5 %.
- **Origin:** A judgement made when the limit was set: Same reasoning as the default-mesh limit, tightened because refining must remove most of the error.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### scattering_exact.order = [1, 2.6]

- **Means:** The error must shrink with mesh size h at an observed rate between h^1 and h^2.6.
- **Origin:** A judgement made when the limit was set: The absorbing boundary error can dominate and converge more slowly.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Band convergence_order

- **Grades:** X01-manufactured-solutions.
- **In the latest scorecard:** no graded result in scorecard.json.

### convergence_order.order_tolerance = 0.25

- **Means:** Manufactured solutions: the observed rate must be within 0.25 of theory.
- **Origin:** A judgement made when the limit was set: Two refinement steps on a smooth solution measure the rate to about +-0.1.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

### convergence_order.patch_test_rel = 1e-10

- **Means:** A constant field must be reproduced to 1e-10 (rounding only).
- **Origin:** A judgement made when the limit was set: Any element reproduces a constant exactly; more than rounding is a bug.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result.

## Limits the grader applies to every case

### passivity = 0.000001

- **Means:** Every driven run: no output power above input, to 1e-6.
- **Origin:** A judgement made when the limit was set: Rounding only; more is a bug.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result. Stated as "<= 1 + 1e-6" in validation/fem/references/bands.json at that commit.

### reciprocity = 0.00001

- **Means:** Every driven run: S12 and S21 agree to 1e-5.
- **Origin:** A judgement made when the limit was set: Linear-solve tolerance.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result. Stated as "<= 1e-5." in validation/fem/references/bands.json at that commit.

### null_space_fraction = 0.000001

- **Means:** Eigenvalues below 1e-6 of the smallest listed reference value count as the zero (gradient) null space: they are left out of the mode count, and all of them must sit below that cut.
- **Origin:** A judgement made when the limit was set: Separates the null space from physical modes by six orders.
- **Set:** 2026-11-29 06:30 UTC, commit 16164f8, **before** the first FEM result. Stated as "below 1e-6 of the first physical one" in validation/fem/references/bands.json at that commit.

### close_factor = 2

- **Means:** An error between 1x and 2x its limit is graded "close", above 2x "fail". The validation run fails only on "fail".
- **Origin:** A judgement made when the limit was set: A near miss is reported apart from a clear failure, so a mesh that is almost fine is not hidden as broken nor passed as fine.
- **Set:** 2026-11-29 06:34 UTC, commit b20bd1f, **before** the first FEM result. Stated as "error <= 2 * band ? 'close'" in src/verify/fem_grade.ts at that commit.

### order_close_margin = 0.3

- **Means:** An observed order within 0.3 outside its window is graded "close", further out "fail".
- **Origin:** A judgement made when the limit was set: Two refinement steps measure an order to roughly +-0.1 to 0.3 on real meshes.
- **Set:** 2026-11-29 06:34 UTC, commit b20bd1f, **before** the first FEM result. Stated as "observed >= lo - 0.3 && observed <= hi + 0.3" in src/verify/fem_grade.ts at that commit.

### matched_close_db = 6

- **Means:** A matched line reflecting up to 6 dB above its floor is "close", more is "fail".
- **Origin:** A judgement made when the limit was set: 6 dB is a factor of 2 in |S11|, the same as close_factor.
- **Set:** 2026-11-29 06:34 UTC, commit b20bd1f, **before** the first FEM result. Stated as "band.matched_floor_db + 6 ? 'close'" in src/verify/fem_grade.ts at that commit.

### richardson_ratio_tolerance = 0.001

- **Means:** The convergence order is measured only when the mesh sizes shrink by a constant ratio, to 1e-3.
- **Origin:** A judgement made when the limit was set: Richardson extrapolation assumes a constant refinement ratio.
- **Set:** 2026-11-29 06:34 UTC, commit b20bd1f, **before** the first FEM result. Stated as "> 1e-3 * r12" in src/verify/fem_grade.ts at that commit.

### order_floor_factor = 10

- **Means:** The order is measured only while the error is more than 10 times the reference uncertainty (or 1e-12); below that the error is noise.
- **Origin:** A judgement made when the limit was set: An order fitted to noise is meaningless.
- **Set:** 2026-11-29 06:34 UTC, commit b20bd1f, **before** the first FEM result. Stated as "e2 > 10 * floor" in src/verify/fem_grade.ts at that commit.

## Per-case choices

Read from the reference files. `uncertainty_rel` widens a band to the reference's own stated uncertainty (halved where the grade is on a square root).

| case | quantity | choice | value | set |
|---|---|---|---|---|
| M01-wr90-empty | (whole case) | band | straight_exact | before the first result |
| M02-circular-empty | (whole case) | band | curved_exact | before the first result |
| M03-coax-ptfe | (whole case) | band | curved_exact | before the first result |
| M03-coax-ptfe | eps_eff | band_override | homogeneous_eps_eff | before the first result |
| M03-coax-ptfe | alpha_c_Np_per_m_at_10GHz | band_override | loss | before the first result |
| M04-slab-loaded-guide | (whole case) | band | straight_exact | before the first result |
| M05-stripline-cohn | (whole case) | band | edge_singular_exact | before the first result |
| M05-stripline-cohn | eps_eff | band_override | homogeneous_eps_eff | before the first result |
| M06-coupled-stripline-cohn | (whole case) | band | edge_singular_exact | before the first result |
| M07-wr90-lossy-fill | (whole case) | band | straight_exact | before the first result |
| M07-wr90-lossy-fill | alpha_d_TE10_Np_per_m | band_override | loss | before the first result |
| M07-wr90-lossy-fill | alpha_c_TE10_Np_per_m | band_override | loss | before the first result |
| M08-microstrip-boxed | (whole case) | band | edge_singular_numeric | before the first result |
| M08b-microstrip-boxed-uncertainty | (whole case) | band | edge_singular_numeric | after the first result |
| M08b-microstrip-boxed-uncertainty | eps_eff_static | uncertainty_rel | 0.0001 | after the first result |
| M08b-microstrip-boxed-uncertainty | Z0_ohm_static | uncertainty_rel | 0.0001 | after the first result |
| M09-square-pi | (whole case) | band | straight_exact | before the first result |
| M10-lshape-dauge | (whole case) | band | singular_published | before the first result |
| M11-ring-sector-dauge | (whole case) | band | curved_exact | before the first result |
| M12-checkerboard-dauge | (whole case) | band | singular_published | before the first result |
| E07-thick-l-dauge | (whole case) | band | singular_published | before the first result |
| E08-fichera-dauge | (whole case) | band | singular_published | before the first result |
| E08-fichera-dauge | lambda_spectrum_2_to_8_per_mm2 | skip_lowest | 1 | before the first result |
| E08-fichera-dauge | lambda_spectrum_2_to_8_per_mm2 | uncertainty_rel[0] | 0.000849 | before the first result |
| E08-fichera-dauge | lambda_spectrum_2_to_8_per_mm2 | uncertainty_rel[1] | 0.000849 | before the first result |
| E08-fichera-dauge | lambda_spectrum_2_to_8_per_mm2 | uncertainty_rel[2] | 0.000468 | before the first result |
| E08-fichera-dauge | lambda_spectrum_2_to_8_per_mm2 | uncertainty_rel[3] | 0.000468 | before the first result |
| E08-fichera-dauge | lambda_spectrum_2_to_8_per_mm2 | uncertainty_rel[4] | 0.0467 | before the first result |
| E08-fichera-dauge | lambda_spectrum_2_to_8_per_mm2 | uncertainty_rel[5] | 0.00405 | before the first result |
| E08-fichera-dauge | lambda_spectrum_2_to_8_per_mm2 | uncertainty_rel[6] | 0.00405 | before the first result |
| E01-rect-cavity | (whole case) | band | straight_exact | before the first result |
| E02-cube | (whole case) | band | straight_exact | before the first result |
| E03-cylinder-cavity | (whole case) | band | curved_exact | before the first result |
| E04-sphere-cavity | (whole case) | band | curved_exact | before the first result |
| E05-slab-loaded-cavity | (whole case) | band | straight_exact | before the first result |
| E06-cavity-q | (whole case) | band | straight_exact | before the first result |
| E06-cavity-q | Qc_rect_TE101 | band_override | q_factor | before the first result |
| E06-cavity-q | Qc_cyl_TM010 | band_override | q_factor | before the first result |
| E06-cavity-q | Qd_filled | band_override | q_factor | before the first result |
| D01-wr90-straight | (whole case) | band | s_param_exact | before the first result |
| D02-wr90-dielectric-slab | (whole case) | band | s_param_exact | before the first result |
| D02b-wr90-lossy-slab | (whole case) | band | s_param_exact | before the first result |
| D03-coax-bead | (whole case) | band | s_param_exact | before the first result |
| D04-mie-sphere | (whole case) | band | scattering_exact | before the first result |
| X01-manufactured-solutions | (whole case) | band | convergence_order | before the first result |
