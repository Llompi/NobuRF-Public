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
3. **Adaptive passes.** After each solve, an error indicator marks the
   tetrahedra holding half the total error (bulk marking). The next mesh is
   finer there, both in the plane and through the layers. Passes stop when S
   changes by less than `--delta-s` (default 0.02) between passes, or when
   the next mesh would exceed `--max-unknowns` or the memory limit.
4. **Sweep.** On the final mesh, an adaptive rational fit picks the
   frequencies to solve, and each solve reuses an earlier factorization as a
   preconditioner where it can.
5. **Solver.** A supernodal sparse LDLᵀ factorization on all CPU threads
   (`--threads`). With `--gpu`, its large dense blocks run on WebGPU in
   float32, and GMRES brings the answer back to double precision. If there
   is no GPU adapter, it falls back to the CPU and says so.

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
| openEMS, feed-wide port, 0.25 mm mesh, lines on edges | 4.670 GHz | 5.41 GHz, −5.2 dB |
| openEMS, feed-wide port, 0.5 mm mesh, lines on edges | 4.640 GHz | 5.32 GHz, −4.9 dB |
| FEM, line port (571k unknowns, not converged) | 4.700 GHz | 5.22 GHz, −9.3 dB |
| openEMS, line port, 0.25 mm, lines on edges | 4.680 GHz | 5.27 GHz, −7.5 dB |
| openEMS, line port, 0.25 mm, its own edge rule | 4.740 GHz | 5.34 GHz, −8.2 dB |

Compare the peak of Re Z_in rather than the S11 dip. The peak is the
patch's resonance seen through 3.8 mm of feed line, which pulls it well
below the patch's own resonance near 5.3 GHz, but it is a sharp feature
that each solver must reproduce. The dip is where Z_in passes closest to
50 Ω, and the port model moves it: openEMS's own dip shifts 90 MHz
between its two meshes and 140 MHz between its two port models.

The openEMS runs here put mesh lines on the drawn copper edges, which
docs/validation.md shows reads about 1 % low. With openEMS's own edge rule
(lines a third of a cell inside), its line-port peak moves to 4.74 GHz,
and the FEM line-port run sits 0.8 % below it. No feed-wide openEMS run with that rule
exists yet, so FEM and openEMS agree to about 1 %.

The blind-graded validation set (`validation/fem`, frozen before any FEM
result) checks the solver against exact answers. The straight WR-90 guide
(D01) passes every S-parameter at the default mesh. Extrapolated, |S21|
reaches 1 − 1e-7, and the S21 phase is within 0.0005°.

## Sizes and times

These were measured in a 4-core cloud container, second order:

| Model | Unknowns | One pass | Whole run |
| --- | --- | --- | --- |
| Patch, pass 0 | 244k | 2 min | |
| Patch, 2.5 mm port, converged | 428k | 6 min | 59 min, 12 frequencies |
| Patch, line port, pass 2 | 571k | 10 min | 96 min, 12 frequencies |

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
