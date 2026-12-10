# FEM validation set

An independent check of NobuRF's finite element solvers (2D port modes, 3D eigenmode, driven 3D). The reference values were frozen before any FEM solver produced a result, and they are graded by fixed rules, so nothing here can be tuned to make a run pass.

## Layout

| Path | What it holds |
|---|---|
| `references/modes2d.json` | 12 cross-section cases: waveguide and coax cutoffs, slab-loaded guide, Cohn stripline and coupled stripline, lossy fill, boxed microstrip, four Dauge 2D benchmarks |
| `references/eigen3d.json` | 8 cavity cases: box, cube, cylinder, sphere, slab-loaded box, copper and dielectric Q, Dauge thick L, Fichera corner |
| `references/driven3d.json` | 5 driven cases: straight WR-90, WR-90 dielectric block (lossless and lossy), coax bead, Mie sphere |
| `references/any.json` | Manufactured solutions (2D and 3D) and the constant-field patch test |
| `references/tolerances.json` | Pass bands and generic checks, fixed with the references |
| `tolerance-trace.json`, `TOLERANCES.md` | Where every pass/fail limit came from: meaning, rule or reason, commit and date, before or after the first result, sign-off. Checked by `tests/fem_tolerance_trace.test.ts` and, against git, by a history test in the development repository, where the commits named here live |
| `MANIFEST.json` | sha256 of every reference file; the loader refuses to run if one changed |
| `derive/` | The Python that computes every value, each one by two independent methods |
| `scorecard.md`, `scorecard.json` | The latest graded run |

## How each value was obtained

Every number comes from two derivations that share no code path, and `derive/build.py` stops before writing anything if a pair disagrees.

- **Closed forms** (rectangular, cylinder, sphere and cube spectra; coax and Cohn stripline Z0; waveguide and coax losses) are computed in double precision with scipy and again at 30 digits with mpmath. Cavity Q and conductor attenuation are checked against numerical integrals of the mode fields.
- **Transcendental problems** (slab-loaded guide and cavity, coax TE11, sphere TM roots, annular sector) are solved with bracketing root finders and checked by a 1D finite-difference eigen solve or by mpmath.
- **Boxed microstrip** has no closed form, so two independent 2D Laplace solvers were written for this set: node finite differences and scikit-fem P2 elements on a graded mesh. Their extrapolated values agree within 3e-5.
- **Dauge benchmarks** (Rennes, 9 to 12 correct digits) are copied verbatim from the published page, then recomputed here with scikit-fem P2 on corner-graded meshes. They agree within 1e-5. The Fichera corner values carry Dauge's own count of reliable digits, from 1 to 4, which sets each value's band.
- **Driven two-ports** use closed-form single-section S-parameters, checked by an ABCD cascade. A dielectric that fills the whole cross-section keeps the mode profile, so the transmission-line model is exact.
- **Mie** uses the Bohren-Huffman series, computed with scipy and with mpmath.

Two slab-loaded cases (M04 and E05) come with a proof that no other mode exists below a stated frequency. That turns them into exact spurious-mode tests: the solver has to return exactly the listed modes below the bound.

## Grading rules (fixed up front)

- **Default mesh:** the solver's out-of-the-box mesh (the level marked `is_default`, or else the coarsest) is graded against the `default` band.
- **Converged:** with three or more levels at a constant refinement ratio, a Richardson extrapolation from the finest three is graded against the `converged` band. If the sequence is not monotone, the finest level is graded instead.
- **Order:** the observed order on the finest two levels, computed from the errors against the reference, must fall in the band's order window. For example, smooth cases must converge at 1.6 to 2.6 for lowest-order edge elements.
- **Verdicts:** inside the band is a pass, inside twice the band is close, anything else is a fail. A case takes its worst row. A fail outranks a missing value, so an omitted quantity cannot hide a failed one.
- **Spectra in mm^-2:** these are graded on the square root, so a band always means a relative error in frequency or wavenumber.
- **Completeness:** on cases marked `spurious_check`, the count of nonzero eigenvalues below `complete_below` must match exactly. Gradient null-space eigenvalues must sit below 1e-6 of the first physical one.
- **Driven runs:** every driven run must report all four S entries on every row. It is then checked for passivity (sigma_max(S) <= 1 + 1e-6) and reciprocity (|S12 - S21| <= 1e-5). Lossless runs are also checked for unitarity (|S^H S - I| <= 1e-5).
- **Conventions:** time dependence is e^{+j omega t} and S is power-normalized at the stated reference planes. |S| does not depend on the convention; the phase of S21 does.

## Change policy

The reference files and bands are frozen, and the vitest suite fails if a hash changes. A better or extra reference becomes a new case with a new id, added next to the original, and the original's grade stays as it is. A reference later shown to be wrong is fixed the same way: add a corrected case with a new id, and note the error here. This follows the textbook-exam rule. Failing cases can only turn into passes through solver fixes that are general, never by editing a reference or a band.

### Known reference defects

None open. (The ungradable `D03-coax-bead` `Z0_air_ohm` row was removed in Amendment 1; coax Z0 is graded in M03.)

## Running

```bash
npm run fem:refs                              # recompute every reference and compare with the frozen files
npm run fem:validate                          # grade validation/fem/results/<solver>/*.json, write the scorecard
npm run fem:validate -- --run --jobs 8        # run every registered adapter first, one process per case
npm run fem:validate -- --only E01-rect-cavity,M05-stripline-cohn
npx vitest run tests/fem_references.test.ts   # manifest, blinding and grader tests
```

Cases run as plain processes, so they spread across the cores of whichever machine runs them. That is a cloud container by default; a laptop with a GPU only runs adapters that need WebGPU.

## Adding a solver (adapter)

Register an adapter in `scripts/fem/adapters.ts`:

```ts
FEM_ADAPTERS.push({
  solver: 'noburf-fem-modes2d',
  caseIds: ['M01-wr90-empty', 'M05-stripline-cohn'],
  async run(blind) { /* build the problem from blind.problem, solve, return a ResultFile */ },
});
```

The adapter receives a **blinded** case: the `problem` block plus the names, units and inputs of the quantities to report. It never receives expected values. A solver run outside the runner (for example, a GPU run on the laptop) can write the same JSON straight into `validation/fem/results/<solver>/<case_id>.json`.

### Result file format

```jsonc
{
  "solver": "noburf-fem-eigen3d",
  "solver_commit": "abc1234",
  "case_id": "E01-rect-cavity",
  "port_modes": "discrete",          // driven runs only: "discrete" or "analytic" port mode shapes
  "element_order": 1,                  // Nedelec order; sets the manufactured-solution expectation
  "levels": [                          // coarse to fine, constant ratio for Richardson (e.g. h, h/2, h/4)
    { "h_mm": 2.0, "dofs": 5123, "is_default": true,
      "values": { "resonance_spectrum_GHz": [8.25, 11.96, ...] },   // full computed list, any order
      "zero_eigenvalues": [1e-13, ...] },                            // what the solver classed as null space
    { "h_mm": 1.0, "values": { ... } },
    { "h_mm": 0.5, "values": { ... } }
  ]
}
```

- **Scalars:** a number under the quantity name, for example `"Z0_ohm_W2.60": 50.31`.
- **Spectra:** the full computed list. Return more modes than listed, so that the completeness count can be checked.
- **Driven:** `"s_parameters": [{ "f_GHz": 8, "S11": [re, im], "S21": [...], "S12": [...], "S22": [...] }, ...]`.
- **Mie:** `"rcs": [{ "sphere": "PEC", "ka": 1, "sigma_back_over_pi_a2": ..., "sigma_total_over_pi_a2": ... }]`.
- **Manufactured solutions:** `order_L2_E_2d`, `order_L2_E_3d`, `order_L2_curlE_2d`, `order_L2_curlE_3d` and `patch_test_rel_error`.

## What this set does not cover

Real boards, with their ports, feeds and finite substrates, stay with the existing cross-solver set. That set covers FDTD against openEMS (`validation/openems`), the Chang 1986 and Sheen 1990 measurements (`examples/benchmarks`), and the textbook exam. The FEM solvers join those comparisons as additional columns. TEAM benchmarks are low-frequency magnetics problems, so they are out of scope here.

## Amendment 1 (2026-11-29 06:45 UTC, before any FEM result existed)

An adversarial review recomputed every value from scratch. No solver had produced or seen a result yet, so the set was corrected in place once (recorded in MANIFEST.json `amendments`), not by adding new case ids:

- **Cohn stripline (M05, M06):** the textbook prefactor 30 pi is eta0/4 rounded. The values were 6.9e-4 high and now use eta0/4. They are confirmed by an independent scikit-fem Laplace solve (within 2e-6) and by the reviewer's spectral-domain solve.
- **M11:** a 6th mode sat below the old bound. The bound now sits halfway to it.
- **Completeness bounds:** all bounds now sit at least 1 % from any mode (asserted in derive). The sphere list now runs to 35 modes. Bounds were moved for E07, M01, M02 and M12, and M01, M02, M11 and M12 now run the spurious-mode count.
- **Fichera (E08):** lambda_1 is informative only, since Dauge gives it 1 digit. The uncertainty is now relative to the value's magnitude.
- **M08:** the Kirschning-Jansen dispersion values are informative only, because the box is multimode above 7.7 GHz.
- **Independent cross-checks:** stripline gets a Laplace FEM, coax Z0 and alpha_c get quadratures, and Mie gets an optical-theorem assertion.
- **Spec clarifications:** M06 strip position, the X01 patch-test domain and source, and the meaning of Nedelec degree 2. Two-port cases now carry `lossless` and `electrical_length_deg`.

### Still open

- Done: the pass bands now live in `references/tolerances.json`, so the ship gate requires J's sign-off for any change to them.

## Amendment 2 (2026-11-29 06:48 UTC, signed off by J, before any FEM result)

The S21 phase band now grows with the line length. The default band is max(1 deg, 5e-3 x electrical length), and the converged band is max(0.2 deg, 5e-4 x electrical length). This keeps it consistent with the beta accuracy that the eigen cases ask for. Each two-port row carries `electrical_length_deg`.

Note on `npm run fem:refs`: cross-check values that come from shift-invert eigen solves can vary in the last few bits between runs. Compare such drift numerically. Primary values are deterministic.

## Amendment 3 (2026-11-29 06:56 UTC, chosen by J, before any FEM result)

The lossless unitarity limit now depends on the port model. Ports built from the solver's own discrete port eigenmodes keep 1e-5. Analytic (textbook) mode shapes projected onto the mesh get 2e-3, because their projection error is O(h^2). Every driven result must state `"port_modes": "discrete"` or `"analytic"`. Without it, the unitarity row is reported as missing.

## Amendment 4 (2026-11-30 05:24 UTC, chosen by J, after the first driven result)

The order windows were stated for lowest-order edge elements only, and the grader applied them to every element order. The first driven run used second-order elements. D01, the straight WR-90 guide, passed every value at the default mesh and after extrapolation, and failed only the order rows, at an observed 3.8 to 4.6. Eigenvalues and S-parameters converge as h^(2p), so a second-order run should show about 4. The bands `straight_exact` and `s_param_exact` now carry `order_second_order` [3.6, 4.6], the existing rule (2p, -0.4/+0.6) at p = 2, and the grader uses it for results with `element_order` 2 or more. Order-1 runs keep [1.6, 2.6]. No reference value changed. Bands without a second-order window still apply `order` to every element order.

## Additions after the first results

The cases below were added after a solver result had been seen, so their originals stay in the set with their original grades.

- **M08b-microstrip-boxed-uncertainty** (2026-11-29 10:30 UTC). The first 2D modes run read eps_eff 1.857888, 1.857938 and 1.857941 on three levels, against 1.857914. That error sits at about 1.4e-5 and does not converge, so M08's order row failed. M08 allows dispersion below 1e-4 at its 0.1 GHz solve frequency but states no reference uncertainty, so the order row was measuring that allowance rather than the solver. M08b keeps every value and states `uncertainty_rel` 1e-4, which equals the case's own allowance and covers the 2e-6 to 8e-6 spread between the two Laplace references. M08 keeps its fail.
- **Grader:** scalar quantities can now carry `uncertainty_rel`. It widens the bands, and errors below ten times it carry no order information, the same rule spectra already use.

## Open: D03 coax bead fails on the harness's port model (Dec 5 2026)

`D03-coax-bead` (order 2, commit ccdbbb8) fails, and its references and bands stay as frozen. Every |S| and S21
phase value is inside its default band (worst |S11| error 0.0069 against 0.01), and the Richardson-extrapolated
values agree with the reference to 6e-5. Two rows fail:

- Observed order 2.6 to 3.3 against the window [3.6, 4.6]. The adapter (`solveCoax` in
  `scripts/fem/adapter_driven3d.ts`) draws both conductors as polygons with 12·m sides (m = 1, 2, 4 for the three levels), so a geometry error that falls
  as h^2 competes with the order-2 element error.
- Lossless unitarity |S^H S - I| = 0.017 at the default mesh against 2e-3 for analytic ports. It falls to 2.1e-3
  and 2.7e-4 on the two finer levels (about h^3), which is the round-coax 1/r port profile projected onto polygonal
  conductors, not lost power.

The app has no wave ports, so the port-profile mismatch is not in it; it does draw via barrels as 12-sided
polygons, the same geometry shortcut. The general fix is port modes solved on the port face of the mesh
(`port_modes: "discrete"`, which also moves D03 to the stricter 1e-5 unitarity limit), and curved (isoparametric)
conductor faces for the order row. Until then D03 stays a fail in the scorecard.
