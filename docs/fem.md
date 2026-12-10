# Finite-element cross sections (2D FEM)

**Short version.** NobuRF's main solver is FDTD: it marches Maxwell's equations in time on a grid.
Next to it sits a second, independent method: a 2D finite-element mode solver for the cross
section of a transmission line or waveguide. Give it the cut through a line and a frequency, and it
returns the line's modes: propagation constant, εeff, dielectric and conductor loss, and the line
impedance in three definitions. On exact references it lands within 0.003 % on the WR-90 fundamental's β, to
1e-7 on stripline εeff and dielectric loss, and within 0.14 % on stripline Z0 at the default mesh
plus one refinement. On a differential pair that openEMS also solved, it agrees on Zdiff to
0.02 % (97.27 against 97.25 Ω). Two methods with nothing in common but Maxwell's equations
agreeing is the point: a shared FDTD error can't hide in both.

Everything here is reproducible:

```bash
npx tsx scripts/validate/fem_modes.ts           # sections 4.1 to 4.3 (~15 min, one CPU core)
npx tsx scripts/validate/fem_vs_openems.ts      # section 4.4 (~10 min)
npx vitest run tests/fem_                       # unit tests (~40 s)
npm run noburf -- modes board.json --at 0,5 --along y
```

The 3D finite-element solvers have their own pages: the driven solver behind `noburf fem` and the
workbench's FEM entries is in [fem-driven.md](fem-driven.md), and the eigenmode solver behind
`noburf eigen` is checked in [validation/eigenmode-analytic.md](validation/eigenmode-analytic.md).

## 1. What it solves

A line that runs along z, uniform in z, carries modes E(x, y) e^(−jβz). The solver finds them on a
triangle mesh of the cross section, after Lee, Sun and Cendes (IEEE T-MTT 39(8), 1991):
first-order edge (Whitney) elements for the transverse field and nodal elements for the
longitudinal one. Edge elements matter: nodal elements for the transverse field produce spurious
modes, and edge elements don't.

- **Materials.** Any number of rectangular dielectrics with εr, tan δ and μr, constant or given per
  frequency. A project cut takes each layer's εr and tan δ at every solve frequency from the same
  material model the 3D solve uses (Djordjevic-Sarkar for a plain loss tangent), so the two
  solvers see the same medium. Anything left is air.
- **Conductors.** Rectangles. A zero-height rectangle is a sheet (a PCB trace drawn at zero
  thickness); a solid one is a hole in the mesh. Either can be a ground or a signal. The box walls
  are PEC, so the cut is a shielded line; section 5 says how big the box needs to be.
- **Answers per mode.** β (complex), εeff = (Re β / k0)², attenuation in dB/mm, the voltage and
  current on each signal conductor, and the impedance three ways: Z_PI = 2P / Σ|I|², Z_PV =
  Σ|V|² / 2P*, and Z_VI = V / I. For a TEM line they agree to 1e-6; for microstrip they differ
  because the line is only quasi-TEM, by 1.6 % on the FR-4 pair of section 4.4 at 5 GHz. Which one another tool matches depends on
  how it reads V and I: openEMS's pair readings match Z_PI, its microstrip port Z_VI (section 4.4). Two signal conductors give even and odd modes, Zdiff = 2 Z_odd
  and Zcomm = Z_even / 2. In one homogeneous dielectric (stripline) the two TEM modes share one β and
  the eigensolver returns an arbitrary mix of them; the solver recombines such a pair into the mode with
  equal line voltages and the one with opposite voltages, so even and odd are well defined there too.
- **Conductor loss** by the perturbation method, from the surface current on every metal face:
  α_c = Rs ∮|J|² / 2P, Rs = √(ωμ0 / 2σ). It needs real copper thickness (`--thickness real`): on
  a zero-thickness sheet the edge current is singular and the loss grows without limit as the mesh
  refines, so it isn't reported there.

### Numerics, for the reviewer

- **Variables.** The pencil K x = −β² M x is assembled in the congruent variables v = e_t + ∇u,
  u = E_z / (jβ). That makes K − σM quasi-definite for σ = −1.1 k0² max(εμ): positive definite on
  the edges, negative definite on the nodes. Such a matrix factors stably without pivoting in any
  order (Vanderbei, SIAM J. Optim. 5(1), 1995), which the original pencil does not at low
  frequency.
- **Linear solver.** Complex-symmetric LDLᵀ (`src/fem/sparse.ts`) with a geometric nested-dissection
  ordering, symmetric diagonal scaling and iterative refinement to a normwise backward error of
  1e-12.
- **Eigensolver.** Shift-invert Arnoldi with explicit restarts (`src/fem/eigen.ts`). The β = 0 null
  space (the discrete gradients, which carry no field) is projected out, so evanescent modes come
  back with their decay constant instead of being crowded out. Each pair is checked on the original
  problem by its normwise backward error; one above 1e-6 isn't returned.
- **Power and current.** The power is the exact Poynting integral of the discrete field. The current
  on a conductor is the flux of H around it, taken from the finite-element residual at the
  conductor's nodes (a consistent-flux method), so I needs no contour drawn one cell out.

## 2. Using it

**Command line.** `noburf modes` cuts a project at a point, across a line that runs along x or y,
and solves at the project's band edges and middle unless `--ghz` lists frequencies:

```bash
npm run noburf -- modes examples/line.json --at 0,10 --along y --ghz 1,5,10 [--count 2] [--refine 1] [--thickness real] [--json modes.json]
```

It prints the section it cut, the mesh, one row per frequency and mode, Zdiff and Zcomm for a pair,
a mesh error bar and notes on what the cut left out (roughness, components). `--json` writes the
same as data.

**From code.** `solveLineSection(section, { frequenciesGHz, count, mesh })` in
`src/fem/line_section.ts`; `crossSectionOfProject` in `src/fem/project_section.ts` builds the
section from a project.

## 3. The mesh and its error bar

The mesh is a graded rectilinear grid, each cell split into two triangles. Cells are smallest at
conductor edges, where the field is singular, and grow by 20 % per cell up to the largest size, a
twentieth of the wavelength or of the box. The finest cell defaults to the smallest feature
(strip width, gap, layer thickness) divided by 250. `refine` halves every cell size, the grading
slope included, so refine 1 is a true halving and has four times the unknowns.

Stripline Z0 against Cohn's exact value (b = 2 mm, εr 2.2, b/W 0.5 to 2):

| W/b | refine 0 | refine 1 | refine 2 | observed order | extrapolated |
| --- | --- | --- | --- | --- | --- |
| 0.5 | −0.34 % | −0.13 % | −0.051 % | 1.5 | −0.010 % |
| 1 | −0.34 % | −0.14 % | −0.059 % | 1.4 | −0.011 % |
| 2 | −0.20 % | −0.080 % | −0.035 % | 1.4 | −0.007 % |

Unknowns are about 32,000 to 38,000, 125,000 to 147,000 and 495,000 to 591,000; one solve takes 2 to 3, 12 to 15 and 74 to 105 s on one core.
Shrinking only the finest cell, from W/250 to W/10,000, moves Z0 from −0.34 % to −0.16 %: the error is
spread over the mesh, not only at the strip edge, so a uniform refinement is what converges it.

The error bar `noburf modes` prints is twice what refine r to r + 1 moves each figure. If the
error falls at least as fast as the cell size, the error left at refine r is at most twice the
change. It falls at order 1.4 to 1.5 here, so the bar holds on all three lines with room to spare
(0.43, 0.40 and 0.24 % bars over 0.34, 0.34 and 0.20 % errors).

**Lowest frequency.** The gradient directions of the edge unknowns sit at about (k0 h)² of the
diagonal, so below (k0 h_min)² = 1e-12 rounding swamps them. The solver then refuses with a
message naming the lowest frequency it can solve, about 11 MHz for 4 µm cells. A TEM or quasi-TEM
line's εeff and Z0 barely change below such a frequency, so solving there stands in for the static
limit.

## 4. Validation

Every reference is computed independently of the solver (`scripts/validate/fem_references.ts`) and
never adjusted after a run. "Exact" means an exact formula or a numerical solution converged
well past the FEM's own error; "comparison" means a published fit with its own error. The data is
`docs/validation/data/fem_modes.json`. The cases were picked from textbooks before any FEM result;
a separate, frozen reference set grades the 3D solvers ([validation/fem](../validation/fem/README.md)).

### 4.1 Waveguides (exact)

| Case | Mode | Error, refine 1 | Order |
| --- | --- | --- | --- |
| WR-90, 8 to 15 GHz | TE10 | 0.000 to 0.003 % | 2.0 |
| WR-90, 15 and 16 GHz | TE20, TE01 | 0.014 to 0.25 % | 2.0 |
| WR-90, 18 GHz | TE11, TM11 (degenerate) | +0.007, −0.14 % | 2.0 |
| WR-90 + εr 2.55 slab on one wall, 10 GHz | LSE10 (transcendental) | −0.001 % | 1.9 |
| WR-90 + centered εr 2.55 slab, 10 GHz | LSE10 (transcendental) | −0.003 % | 1.9 |
| WR-90, 10 GHz | TE20 below cutoff: decay constant | −0.15 % | |

Second order, as smooth fields should give: each halving cuts the error by four.

### 4.2 Stripline (exact)

| Quantity | Reference | Refine 1 | Error |
| --- | --- | --- | --- |
| εeff, W/b 0.25, 0.5, 1 | 2.2 | 2.2000000 | < 1e-6 % |
| α_d, tan δ 0.002, 1 GHz | k0 √εr tan δ / 2 = 2.7001e-4 dB/mm | 2.7001e-4 | 1e-7 % |
| Z0, W/b 0.25 (Cohn) | 94.332 Ω | 94.219 | −0.12 % |
| Z0, W/b 0.5 (Cohn) | 67.712 Ω | 67.625 | −0.13 % |
| Z0, W/b 1 (Cohn) | 44.061 Ω | 44.001 | −0.14 % |

Z_PI, Z_PV and Z_VI agree to six digits on every stripline, as they must for a TEM line. Against a
finite-difference Laplace solve of the same 20 mm box, instead of Cohn's infinitely wide one, the
gap is −0.08 to −0.10 %, inside the Laplace solve's own uncertainty of 0.03 to 0.2 Ω.

### 4.3 Microstrip on FR-4

The static references are an independent finite-difference Laplace solve of the same box (the
capacitance with and without the dielectric), converged by Richardson extrapolation over three
grids. At 0.1 GHz, where dispersion is negligible:

| Line | εeff error | Z_PI error |
| --- | --- | --- |
| W 3 mm, h 1.6 mm | −0.001 % | −0.05 % |
| W 0.5 mm, h 1.6 mm | −0.010 % | −0.014 % |
| Coupled, W 1 mm, gap 0.5 mm: even mode | −0.007 % | −0.021 % |
| Coupled: odd mode | −0.004 % | −0.001 % |

All inside the Laplace solve's own uncertainty. With frequency, against Kirschning–Jansen's
dispersion fit (applied to the same static value): within 0.06 % at 1 GHz, and +0.5 to +0.7 % at 5
and 10 GHz, which doesn't move with the mesh. That is about the fit's own stated accuracy (0.6 %),
and the fit is for an open line, not one in a box, so it isn't read as an FEM error.

### 4.4 Against openEMS and NobuRF's own FDTD

openEMS is an independent open-source FDTD code. These runs predate the FEM solver and weren't
repeated for it.

**Differential pair** (the workbench's pair template: 0.5 mm FR-4 at εr 4.4, lossless, 0.956 mm
lines with a 1.912 mm gap, at 5 GHz; openEMS details in
[differential-pairs.md](differential-pairs.md#checked-against-openems)):

| | FEM, refine 0 / 1 | NobuRF FDTD | openEMS |
| --- | --- | --- | --- |
| Zdiff | 97.06 / 97.27 Ω | 97.1 Ω | 97.25 Ω |
| Zcomm | 25.59 / 25.64 Ω | 25.6 Ω | 25.64 Ω |

FEM values are Z_PI in a 30 × 15 mm box; a 50 × 25 mm box moves them by 0.003 Ω and 0.015 Ω.

**Microstrip on alumina** (Pozar Example 3.7's line as drawn in section 7.3 of
[validation.md](validation.md): 0.5 mm strip on 0.5 mm alumina, εr 9.9, 5.5 mm board, at
10 GHz). openEMS read it with its MSL port, which takes V across the substrate under the strip and I
around it, so the matching FEM figure is Z_VI. The lossy runs use tan δ 0.3 at 10 GHz, as the
benchmark does. openEMS defines εeff as Re(β²) / k0², so the FEM column does too.

| | FEM, refine 1 | openEMS, 0.05 mm / 0.025 mm edge cells | NobuRF FDTD |
| --- | --- | --- | --- |
| εeff, lossless | 6.888 | 6.896 / | |
| εeff, tan δ 0.3 | 6.873 | 6.881 / 6.876 | 6.93 (resonators, 9.4 GHz) |
| Z0, lossless | Z_VI 50.72, Z_PI 49.13 Ω | 49.69 Ω / | |
| Z0, tan δ 0.3 | Z_VI 49.36 + 6.45j Ω | 48.38 + 6.37j / 48.82 + 6.43j Ω* | |

*openEMS's real parts are at 10 GHz; its saved runs keep the imaginary part only as the 8 to 12 GHz mean.

- **εeff: FEM and openEMS agree to 0.04 to 0.12 %.** NobuRF's FDTD reads 0.8 % above both. Section
  7.3 of validation.md had already traced that excess to the FDTD side; a second method now says
  the same. It is open on the FDTD side.
- **Z0: openEMS sits 2.0 % below the FEM's Z_VI on its 0.05 mm mesh, lossless and lossy alike,
  and 1.1 % below on its 0.025 mm mesh.** It rises with refinement, toward the FEM value; openEMS
  wasn't run finer, so whether the gap closes is open. The reactive part, which comes from
  the dielectric loss, agrees within 0.3 %.
- The FEM box is 15 × 6 mm with PEC walls; 30 × 12 mm moves Z_PI by 0.03 % and εeff by 0.01 %.
  openEMS had a PML 2 mm beside the board and 5 mm above it.

### 4.5 Against NobuRF's FDTD on the workbench's line template

The workbench's Line view shows the FEM next to the FDTD field fit of the same line, which first
showed the FDTD's Z0 2.6 to 5 % above the FEM. Taking it apart (the study, its scripts and data
are in `scripts/lab/fdtd_fem_gap_*`, with the Line view):

- **Most of it was the FEM cut.** Its walls stood 9 mm from the strip and its lid 10 mm up, with
  the substrate and ground running into the walls. That read εeff 1.1 to 2.1 % low against an
  open box. The mesh error bar couldn't show it: it measures the mesh, not where the box ends.
  The cut now uses a box well clear of the field, the board's own width with air beyond it, and
  the 3D solve's material model at each frequency (section 5).
- **Definitions.** The FDTD fit reads V under the strip and I on it, so it compares with Z_VI, not
  Z_PI; on this line Z_VI is 0.8 to 3.8 % above Z_PI, and rises with frequency.
- **What's left is the FDTD's.** Like for like (the FDTD's own 23 mm board, an open box, the same
  material model, Z_VI), the FEM reads εeff 3.388 / 3.390 / 3.409 and Z_VI 50.1 / 50.9 / 51.7 Ω at
  1.225 / 2.45 / 3.675 GHz. The FDTD fit at the template mesh reads εeff 0.8 to 1.0 % above that
  and Z0 0.2 to 0.3 % above. Refining the FDTD mesh shrinks the εeff excess, roughly at first
  order: at 2.45 GHz, with the fit kept 4 mm further from the ports, it goes 3.4165, 3.4100,
  3.4014, 3.3967 as every cell shrinks to 0.71, 0.5 and 0.35 of its size, against the FEM's 3.390.
  At the finest mesh (1.6 million cells) every frequency is within 0.2 % in εeff and 0.3 % in Z0. That matches the FDTD εeff excess section 7.3 of
  [validation.md](validation.md) found on alumina.

## 5. Limits

- **The box is shielded.** The walls are PEC, so they must stand where the field has died away.
  A project cut (`noburf modes`, the Line view) puts them 20 substrate thicknesses or 10 strip
  widths beyond the outer strip, whichever is more, with 20 stack heights of air above (and below a
  ground plane that ends with the board). On the line template, doubling that box moves εeff by
  0.04 % at most. The first default, walls 5 substrates out and a lid 6 stacks up, read εeff 1 to
  2 % low there; section 4.5 tells how that was found. A section you build by hand needs the same
  room: in section 4.4, walls 14 or more substrates out and a lid 11 above moved every figure by
  under 0.03 % when the box doubled.
- **Z0 converges at first order and a half,** not second, because of the strip-edge singularity:
  at the default mesh it reads 0.2 to 0.35 % low, at refine 1 about 0.13 % low. Use refine 1 when
  that matters and read the error bar.
- **Conductor loss needs thickness.** See section 1.
- **Rectangles only,** on a structured grid. Trapezoidal etch profiles, curved coax and round wires
  are staircased.
- **Geometry.** Two touching conductors count as two signals, and strips stacked one above the
  other (broadside-coupled) aren't supported yet.

## 6. What's next

- A blind grading against a frozen set of 26 references written before any FEM result. A first
  run on the 8 rectangular 2D cases: 6 pass, 1 close (a coarse default mesh on a square guide's
  higher modes; the converged value passes), 1 fail (the convergence order of a boxed microstrip's
  static εeff, whose error stalls at 1.4e-5, inside the reference's own spread). The curved and
  L-shaped cases wait for a mesher. The grading found one real bug, now fixed: a coupled
  stripline's two degenerate modes came back mixed instead of even and odd.
- The 2D modes as an FDTD wave port: the FDTD line driven by its own exact mode, which removes the
  lumped port's error (section 6 of [validation.md](validation.md), item 3).
