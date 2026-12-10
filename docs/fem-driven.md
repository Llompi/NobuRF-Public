# Driven 3D FEM

`noburf fem` solves a project in the frequency domain with the finite element
method. It works on the same project file as `noburf solve` (FDTD) and writes
the same Touchstone files. Use it when you want the S-parameters directly
at each frequency rather than from a time-domain run. Its mesh refines
itself where the error estimate is largest, and each frequency is a sparse
solve, so a narrow band or a high-Q structure costs no extra time steps.

```bash
npm run -s noburf -- fem examples/patch-5g8-graded.json --max-unknowns 700000 --memory-gb 12
```

It writes `s11.s1p` (or `sparams.s<N>p`) and `fem_result.json` into
`<project>.results/`, next to the FDTD results.

## What it does

1. **Mesh.** The board is cut into tetrahedra: one plane triangulation with
   the copper outlines, ports and vias as constraints, extruded through the
   stackup with at least one layer per dielectric, then coarser levels in the
   air and the PML.
2. **Elements.** Second-order Nedelec (edge) elements by default
   (`--order 1` for first order). On smooth fields, second order's error
   falls as h⁴ in S, against h² for first order.
3. **Adaptive passes.** Each pass solves the mesh at its check
   frequencies, starting with the middle of the band. At each one, an error
   indicator marks the tetrahedra holding half the total error (bulk
   marking), and the next mesh is finer where any of them marked, both in the
   plane and through the layers. When S changes by less than `--delta-s`
   (default 0.02) between passes at every check frequency, the band is swept
   on that mesh and S is checked again where it changes fastest with
   frequency (a resonance, a dip): if it moved there too, those frequencies
   join the checks and refinement goes on. The run reports converged only
   when S held still at all of them (`checks` in `fem_result.json`).
   Refinement also stops when the next mesh would exceed `--max-unknowns` or
   the memory limit; the run then says it did not converge, and where S was
   still moving, in the log, `fem_result.json` and the Touchstone header.
4. **Sweep.** On the final mesh, an adaptive rational fit picks the
   frequencies to solve, and each solve reuses an earlier factorization as a
   preconditioner where it can.
5. **Solver.** A supernodal sparse LDLᵀ factorization on all CPU threads
   (`--threads`). With `--gpu`, its large dense blocks run on WebGPU in
   float32, and GMRES brings the answer back to double precision. If there
   is no GPU adapter, it falls back to the CPU and says so. With
   `--float32-factor`, the factorization is stored in float32 (half the
   memory, so about 1.6 times the unknowns fit under `--memory-gb`), and
   GMRES again restores double precision.

## Ports: give them a width

A lumped port in the project file is one line of zero width by default.
That works in FDTD, where the line is one grid cell wide. In FEM, a line's
inductance grows without limit as the mesh around it gets finer, so the
adaptive passes keep refining at the port, and S11 moves with each pass.

Give the port the width of the trace it feeds:

```json
{ "id": "feed", "x": "0 mm", "y": "port_y", "between": ["gnd", "top"],
  "reference_impedance_ohm": 50, "width": "feed_w", "across": "x" }
```

`across` names the axis the width runs along. The port becomes a sheet of
current across the trace end, which has a finite inductance, and the
passes converge. The sheet must sit on copper of both layers across its
whole width. FDTD refuses a port width for now.

On the 5.8 GHz edge-fed patch, here is what each port model gave:

| Port | Passes | Unknowns | ΔS between last passes |
| --- | --- | --- | --- |
| Line (zero width) | 3 | 571k | 0.055, then 0.092: not converging |
| 2.5 mm wide | 2 | 428k | 0.010: converged |

## Results against openEMS

On the edge-fed patch (examples/patch-5g8-graded.json), each code is compared using the same port
model:

| | Re Z_in peak at the port | S11 dip |
| --- | --- | --- |
| FEM, 2.5 mm port (428k unknowns, 59 min on 4 cores) | 4.675 GHz | 5.35 GHz, −5.4 dB |
| FEM, 2.5 mm port (806k unknowns, refined at the peak, 4.55-4.95 GHz) | 4.730 GHz | outside the band |
| openEMS, feed-wide port, 0.25 mm mesh, edge rule | 4.73 GHz | 5.48 GHz, −5.6 dB |
| openEMS, feed-wide port, 0.5 mm mesh, edge rule | 4.74 GHz | 5.46 GHz, −5.6 dB |
| openEMS, feed-wide port, 0.25 mm mesh, lines on edges | 4.67 GHz | 5.41 GHz, −5.2 dB |
| openEMS, feed-wide port, 0.5 mm mesh, lines on edges | 4.64 GHz | 5.32 GHz, −4.9 dB |
| FEM, line port (571k unknowns, not converged) | 4.700 GHz | 5.22 GHz, −9.3 dB |
| openEMS, line port, 0.25 mm, edge rule | 4.74 GHz | 5.34 GHz, −8.2 dB |
| openEMS, line port, 0.25 mm, lines on edges | 4.68 GHz | 5.27 GHz, −7.5 dB |

"Edge rule" is openEMS's own advice for zero-thickness copper: mesh lines a
third of a cell inside each edge (`patch_openems.py --edges thirds`). The
older runs put lines on the drawn edges, which docs/validation.md shows reads
about 1 % low.

Compare the peak of Re Z_in, and the dip second. The peak is the patch's
resonance seen through 3.8 mm of feed line, which pulls it well below the
patch's own resonance near 5.3 GHz, but it is a sharp feature that each
solver must reproduce. The dip is where Z_in passes closest to 50 Ω, so the
port model moves it.

With its edge rule, openEMS's two meshes agree within 10 MHz on the peak
and 20 MHz on the dip. The FEM reads 1.2 % below that on the peak and 2.4 %
below on the dip, with the same dip depth within 0.2 dB. It lands on the
older lines-on-edges runs instead.

That FEM run was less converged than it looked. The mesh then adapted at
the middle of the band only, here 6 GHz, where S changes little between
meshes, so it stopped after two passes. Since Dec 4 2026 a run also checks
S where it changes fastest across the band, and does not report converged
until S holds still there (step 3 above). With the band set to 4.5-5.6 GHz (adapting at
5.05 GHz), S still changed by 0.10 between the last two passes, and at
468k unknowns the peak moved up to 4.700 GHz.

With `--float32-factor` (the factorization stored in single precision, half
the memory), a run refined at the peak (band 4.55-4.95 GHz)
reached 806k unknowns in 74 min on 4 cores
with `--memory-gb 12`. The peak went from 4.683 GHz (474k) to 4.730 GHz,
on openEMS's edge-rule value (docs/validation/data/fem_driven_patch_peak_806k.*).
S still changed by 0.07 on that pass, so it has not settled; the next pass
(1.6M unknowns) does not fit 15 GB. On meshes under 500k unknowns, read the
FEM's patch frequencies as up to 1 to 2.5 % low, and set the band close to
the frequencies you care about.

The blind-graded validation set (`validation/fem`, frozen before any FEM
result) checks the solver against exact answers. The straight WR-90 guide
(D01) passes every S-parameter at the default mesh. Extrapolated, |S21|
reaches 1 − 1e-7, and the S21 phase is within 0.0005°.

## Sizes and times

These were measured in a 4-core cloud container, second order:

| Model | Unknowns | One pass | Whole run |
| --- | --- | --- | --- |
| Patch, pass 0 | 244k | 2 min | |
| Patch, 2.5 mm port, adapted at 6 GHz | 428k | 6 min | 59 min, 12 frequencies |
| Patch, line port, pass 2 | 571k | 10 min | 96 min, 12 frequencies |
| Patch, 2.5 mm port, pass 3, `--float32-factor` | 806k | 23 min | 74 min, 8 frequencies |

The pass times include meshing and assembly; the factorization is most of
each. Peak memory was 5.4 GB at 320k unknowns. `--memory-gb` caps
the factor. A pass that would exceed the cap ends refinement, and the last
mesh that fit is the result. On a laptop GTX 1660 Ti, `--gpu` cut a factor
from 203 s to 84 s.

## Limits today

- Lumped ports only (line or wide). SMA and coax-probe feeds are FDTD only.
- Copper is a zero-thickness sheet. Solid copper is FDTD only.
- No far field yet.
- In the validation set, the coax bead converges at order 3, not 4,
  because its round conductors are polygons in the mesh; the Mie-sphere
  and manufactured-solution cases have not run yet.
