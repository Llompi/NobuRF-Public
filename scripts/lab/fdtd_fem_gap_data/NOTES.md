# FDTD vs FEM on the workbench line template: where the gap comes from

Status: recommendations 1 and 2 at the end are done; the FEM cut and the Line view changed with them (docs/fem.md section 4.5). The tables below are the study as run, on the earlier cut.

Scripts:

- `scripts/lab/fdtd_fem_gap_fem.ts`: FEM side. It runs the workbench's own cut and variants that each change one thing, and prints the Hammerstad-Jensen and Kirschning-Jansen closed forms.
- `scripts/lab/fdtd_fem_gap_fdtd.ts <scale> [override] [tag]`: FDTD side. It solves the template exactly as the workbench does (`solveWorkbenchProject(..., 'cpu', ..., 'off', true)`), then `analyseLine` → `lineFromFields`. It also tries extra fit margins (ports moved inward for the fit only) and V = ∫Ez dz taken from the field volume. Mesh scale uses `scaledMeshJson`, the same function the mesh check uses. Overrides: `pec`, `lossless_eps`, `air_margin_cells`, `analysis`.
- `scripts/lab/fdtd_fem_gap_table.py <dir>`: compares the FDTD outputs with the like-for-like FEM reference.

Template: 2.45 GHz, FR-4 εr 4.4 / tan δ 0.02 (Djordjevic-Sarkar at 2.45 GHz in the 3D solve), h 1.6 mm, W 3.059 mm (W/h 1.912), board 23 × 38 mm, ports at y = ±18 mm. Default mesh: cell 1.5 mm, edge 0.35 mm, 5 substrate cells, 67 × 73 × 44 = 215 k cells. The default run reproduced the reported numbers exactly: εeff 3.4209 / 3.4183 / 3.4391, Z0 50.36 / 51.07 / 51.88 Ω.

## Bottom line

- **Most of the gap comes from the FEM side.** The workbench's 2D cut puts PEC walls and a PEC lid too close to the line.
- **The workbench cut:**
  - Its walls sit 9.2 mm from each strip edge (window 21.4 mm wide), and the lid sits 9.6 mm above the strip.
  - That pulls εeff down by 1.1 to 2.1 % and Z down by 0.9 to 2.3 % (Z_VI 0.9 to 1.7 %, Z_PI 1.9 to 2.3 %).
  - Its "0.02 %" error bar covers only the mesh (refine 0 → 1), not where the box ends, so it reads more confident than it is.
- **The FEM gets it right in a big open box.**
  - On the same infinite-board cross-section it agrees with Kirschning-Jansen within 0.1 %: 3.348 / 3.381 / 3.421 against KJ 3.351 / 3.382 / 3.418.
  - So the FEM solver itself is fine. The cut's box is what needs changing.
- **Like-for-like, FDTD reads εeff 0.8 to 1.0 % high and Z0 0.2 to 0.3 % high.** "Like-for-like" means the FDTD's own finite 23 mm board, an open box, the D-S values per frequency, and Z_VI. This is the known FDTD εeff excess (validation.md 7.3 / 7.8: +0.55 to +0.67 % on alumina). It shrinks as the mesh is refined, slowly and roughly first order. A linear fit through the 2.45 GHz values extrapolates to the FEM value.
- **The Z0 that rises with frequency is real.** Z_VI rises with frequency (FEM Z_VI 50.1 → 51.7 Ω), while Z_PI stays flat. The FDTD fit measures V/I, which is Z_VI.

## 1. Definitions and geometry

### What each solver measures

| | FDTD fit (`lineFromFields`) | FEM (`solveLineSection`) |
| --- | --- | --- |
| V | Ez at mid-substrate × h, under the strip centre | ∫E down from the strip centre to the ground (Z_VI) |
| I | ∫ surface current across the strip (H jump), plus the falling tail | Total strip current |
| Z | V/I from a telegrapher fit, i.e. **Z_VI** | The workbench shows **Z_PI** = 2P/\|I\|² |

Ez(mid)·h against the full ∫Ez dz, measured from the FDTD field volume: the ratio is 0.9976 to 0.9979 at every mesh. Integrating V properly changes εeff by less than 1e-4 and raises Z0 by about 0.12 Ω (+0.24 %). So the Ez sampling is not the cause, and fixing it would push Z0 slightly further up.

FEM Z_VI against Z_PI on the workbench cut (refine 1): 49.55 vs 49.17, 50.27 vs 49.11, 51.23 vs 49.35 Ω, i.e. +0.8 / +2.4 / +3.8 %. **Comparing FDTD with Z_PI therefore puts 0.8 to 3.8 % of definition into the Z0 gap**, and that share grows with frequency. The rest of the Z0 gap is the box (below).

### Geometry differences between the workbench FEM cut and the FDTD

| | Workbench FEM cut (`crossSectionOfProject` defaults) | FDTD template |
| --- | --- | --- |
| Width | Window 21.41 mm (strip + 2 × max(5h, 3W) = 2 × 9.18 mm), with **PEC side walls** | Board and ground 23 mm, then 3 mm (2 cells) of air, then CPML |
| Substrate and ground | Fill the whole window and touch the walls; the ground is the box floor | Finite, 23 mm wide |
| Above | 9.6 mm of air (6 stack heights), then a **PEC lid** | 16.5 mm (11 cells) of air, then CPML |
| Below the ground | Nothing (the ground is the floor) | 3 mm of air, then CPML |
| Copper | Zero-thickness PEC sheets (the `'sheet'` default) | Zero-thickness sheets with copper σ 5.8e7 (surface impedance) |
| Material | Constant 4.4 / 0.02 | D-S anchored at 2.45 GHz |
| Line | 2D, infinite | 36 mm between lumped ports; the fit uses the middle 23.6 mm |

### FEM box study (constant 4.4 / 0.02, refine 0)

| Section | εeff 1.225 / 2.45 / 3.675 | Z_PI | Z_VI |
| --- | --- | --- | --- |
| Workbench cut (21.4 × 11.2) | 3.2877 / 3.3320 / 3.3872 | 49.07 / 49.02 / 49.25 | 49.45 / 50.17 / 51.13 |
| Workbench cut, refine 1 | 3.2876 / 3.3318 / 3.3869 | 49.17 / 49.11 / 49.35 | 49.55 / 50.27 / 51.23 |
| Full-width substrate, box 19.06 × air 9.6 | 3.2823 / 3.3232 / 3.3770 | 49.05 / 48.96 / 49.11 | 49.39 / 50.07 / 51.01 |
| Same, air 30 | 3.3027 / 3.3375 / 3.3852 | 49.35 / 49.27 / 49.37 | 49.64 / 50.24 / 51.10 |
| Box 60, air 9.6 | 3.3134 / 3.3677 / 3.4154 | 49.18 / 49.59 / 50.00 | 49.76 / 50.61 / 51.46 |
| Box 60, air 30 | 3.3441 / 3.3803 / 3.4204 | 49.75 / 49.91 / 50.14 | 50.10 / 50.72 / 51.49 |
| Box 100, air 50 | 3.3478 / 3.3811 / 3.4205 | 49.84 / 49.95 / 50.15 | 50.14 / 50.73 / 51.49 |
| Box 100, air 50, refine 1 | 3.3483 / 3.3814 / 3.4207 | 49.95 / 50.06 / 50.26 | 50.24 / 50.84 / 51.60 |
| FDTD-like: 23 mm board, PEC box 29 × (3 + 1.6 + 16.5) | 3.3359 / 3.3732 / 3.4170 | 49.75 / 49.79 / 50.04 | 50.04 / 50.67 / 51.48 |
| FDTD-like: 23 mm board, box 60 × (10 + 1.6 + 30) | 3.3574 / 3.3885 / 3.4251 | 50.03 / 50.15 / 50.33 | 50.28 / 50.84 / 51.57 |
| Same, lossless, refine 1 | 3.3577 / 3.3888 / 3.4252 | 50.12 / 50.25 / 50.43 | 50.37 / 50.94 / 51.66 |
| FDTD-like, box 100 × (20 + 1.6 + 50) | 3.3614 / 3.3896 / 3.4253 | 50.11 / 50.20 / 50.35 | 50.32 / 50.85 / 51.57 |
| Workbench cut, real 35 µm copper | 3.2663 / 3.3107 / 3.3663 | 48.67 / 48.62 / 48.85 | 49.05 / 49.78 / 50.74 |
| Workbench cut, tan δ 0 | 3.2875 / 3.3317 / 3.3870 | 49.08 / 49.02 / 49.26 | 49.45 / 50.18 / 51.13 |

What the box study shows:

- **Box size:** the lid and the side walls each take about 1 % off εeff at the workbench's sizes. The box converges by about 60 × 30 mm (within 0.1 %).
- **Closed forms:** Hammerstad-Jensen gives static εeff 3.331 and Z0 50.07 Ω. Kirschning-Jansen dispersion gives 3.351 / 3.382 / 3.418. The big-box FEM matches KJ within 0.1 %, while the workbench cut sits 1.9 % below it at 1.225 GHz.
- **Finite board:** the FDTD's 23 mm board raises εeff by +0.3 % at 1.225 GHz over an infinite board. That is real, and the like-for-like reference includes it.
- **Loss:** tan δ has no visible effect on εeff (< 1e-4).
- **Copper thickness:** real copper would lower both solvers. The template's 3D strip is a sheet, so the sheet is the like-for-like choice.

## 2. Dispersion model

The template's D-S model (`djordjevicSarkarExact`, corners 1 kHz / 1 THz, anchored at 2.45 GHz) gives:

| f | εr′ | tan δ |
| --- | --- | --- |
| 1.225 GHz | 4.4389 | 0.019840 |
| 2.45 GHz | 4.4000 | 0.020000 |
| 3.675 GHz | 4.3772 | 0.020088 |

FEM with these values per frequency:

| Section | εeff 1.225 / 2.45 / 3.675 | Z_PI | Z_VI |
| --- | --- | --- | --- |
| Workbench cut | 3.3139 / 3.3320 / 3.3708 (+0.80 / 0 / −0.48 %) | 48.88 / 49.02 / 49.37 | 49.26 / 50.17 / 51.24 |
| FDTD-like 60 box | 3.3842 / 3.3885 / 3.4087 | 49.83 / 50.15 / 50.45 | 50.08 / 50.84 / 51.68 |
| Box 100 × 50, infinite board | 3.3746 / 3.3811 / 3.4040 | 49.64 / 49.95 / 50.27 | 49.94 / 50.73 / 51.60 |

D-S moves εeff by +0.8 % at 1.225 GHz and −0.5 % at 3.675 GHz, and Z by −0.4 to +0.2 %. It explains why the gap the workbench shows is largest at the low frequency. It is not the bulk of the gap.

**Like-for-like reference used below:** the FDTD-like FEM (23 mm board, open box) plus the refine-1 shift.

| | 1.225 GHz | 2.45 GHz | 3.675 GHz |
| --- | --- | --- | --- |
| εeff, D-S | 3.388 | 3.390 | 3.409 |
| εeff, constant 4.4 | 3.361 | 3.390 | 3.425 |
| Z_VI, D-S | 50.2 Ω | 50.95 Ω | 51.77 Ω |
| Z_VI, constant 4.4 | 50.4 Ω | 50.95 Ω | 51.66 Ω |

## 3. FDTD: mesh, fit, run checks

CPU reference solver, one process per core, 4 cores, run concurrently. Times are wall-clock, so they include sharing the machine.

- **"m+0"** is the workbench fit: margin max(3h, 1 mm) = 4.8 mm from each port.
- **"m+4"** is the same fit with 4 mm more margin (fit window 15.6 mm instead of 23.6 mm).
- Percentages are against the like-for-like reference above: D-S for the template's runs, constant for the PEC + lossless runs.
- "r" is the fit residual.

| Run | Cells | Time | Steps/run | Fit | 1.225 GHz εeff / Z0 | 2.45 GHz | 3.675 GHz |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Template (scale 1) | 215 k | 181 s | 2100 | m+0 | 3.4209 (+0.97 %) / 50.36 (+0.33 %), r 1.9 % | 3.4183 (+0.83 %) / 51.07 (+0.24 %), r 0.8 % | 3.4391 (+0.88 %) / 51.88 (+0.21 %), r 1.1 % |
| | | | | m+4 | 3.4155 (+0.81 %) / 50.26 (+0.12 %) | 3.4165 (+0.78 %) / 51.01 (+0.13 %) | 3.4349 (+0.76 %) / 51.84 (+0.14 %) |
| Energy stop 80 dB instead of 40 | 215 k | 317 s | 5100 | m+0 | 3.4174 (+0.87 %) / 50.27, r 0.6 % | 3.4179 (+0.82 %) / 50.99, r 0.6 % | 3.4405 (+0.92 %) / 51.80, r 1.0 % |
| PEC instead of copper | 215 k | 170 s | 2100 | m+0 | 3.4151 (+0.80 %) / 50.32 | 3.4142 (+0.71 %) / 51.04 | 3.4357 (+0.78 %) / 51.85 |
| PEC, lossless 4.4 (vs the constant reference) | 215 k | 137 s | 2400 | m+0 | 3.3800 (+0.56 %) / 50.49 (+0.17 %) | 3.4141 (+0.71 %) / 50.93 (−0.05 %) | 3.4552 (+0.88 %) / 51.64 (−0.04 %) |
| Same, air margin 8 / 8 / 22 cells | 410 k | 312 s | 2400 | m+0 | 3.3798 / 50.49 | 3.4139 / 50.93 | 3.4550 / 51.64 |
| Scale 0.707 | 394 k | 404 s | 3000 | m+0 | 3.4224 (+1.01 %) / 50.36 (+0.32 %) | 3.4197 (+0.88 %) / 51.00 (+0.09 %) | 3.4352 (+0.77 %) / 51.71 (−0.11 %) |
| | | | | m+4 | 3.4075 (+0.58 %) / 50.34 | 3.4100 (+0.59 %) / 50.91 | 3.4216 (+0.37 %) / 51.64 |
| Scale 0.5 | 758 k | 921 s | 4500 | m+0 | 3.4213 (+0.98 %) / 49.97 (−0.46 %) | 3.4102 (+0.60 %) / 50.58 (−0.72 %) | 3.4262 (+0.50 %) / 51.31 (−0.89 %) |
| | | | | m+4 | 3.3950 (+0.21 %) / 49.85 (−0.69 %) | 3.4014 (+0.34 %) / 50.56 (−0.76 %) | 3.4105 (+0.04 %) / 51.29 (−0.93 %) |
| Scale 0.5, PEC, lossless 4.4 | 758 k | 675 s | 4700 | m+0 | 3.3934 (+0.96 %) / 50.14 (−0.52 %) | 3.4085 (+0.54 %) / 50.58 (−0.73 %) | 3.4362 (+0.33 %) / 51.15 (−0.98 %) |
| | | | | m+4 | 3.3781 (+0.51 %) / 50.02 | 3.3848 (−0.15 %) / 50.52 | 3.4194 (−0.16 %) / 51.13 |
| Scale 0.354 | 1.60 M | 1804 s | 5900 | m+0 | 3.4160 (+0.83 %) / 50.31 (+0.21 %), r 1.7 % | 3.4049 (+0.44 %) / 50.93 (−0.03 %), r 0.9 % | 3.4217 (+0.37 %) / 51.65 (−0.24 %), r 1.4 % |
| | | | | m+4 | 3.3926 (+0.14 %) / 50.21 (+0.01 %) | 3.3967 (+0.20 %) / 50.92 (−0.07 %) | 3.4080 (−0.03 %) / 51.63 (−0.27 %) |

What the runs show:

- **Boundaries are not it.** Moving the CPML 4 times further from the board changes nothing (< 1e-4).
- **Run length matters a little.** The default 40 dB energy stop ends after 2100 steps (1.1 ns). Running to 80 dB changes εeff by up to −0.1 % and Z0 by −0.1 Ω, and cuts the residual at 1.225 GHz from 1.9 to 0.6 %.
- **Copper's surface impedance is a small real effect.** Copper vs PEC adds +0.17 / +0.12 / +0.10 % to εeff (its internal inductance). The FEM's PEC strips leave this out.
- **The fit margin biases εeff high, more so on finer meshes.** Widening the margin by 4 mm lowers εeff by 0.05 to 0.16 % at the template mesh, but by 0.4 to 0.8 % at scale 0.5. There the default window starts at −13.0 instead of −11.8 mm, because the graded lines sit closer to the ports. Residuals fall from 1 to 2 % to 0.3 to 0.7 %. So max(3h, 1 mm) still leaves some port near-field in the fit window.
- **FDTD converges onto the FEM, slowly and roughly first order.** At 2.45 GHz with m+4, εeff goes 3.4165 → 3.4100 → 3.4014 → 3.3967 at scales 1 → 0.707 → 0.5 → 0.354, against the like-for-like FEM's 3.390. At scale 0.354 all three frequencies are within +0.2 % (m+4), or +0.4 to +0.8 % with the workbench's own margin.
- **Z0 does not move monotonically, but ends on the FEM.** It goes 51.01 → 50.91 → 50.56 → 50.92 Ω at 2.45 GHz. The scale-0.5 dip (−0.8 %) is gone at 0.354, where Z0 is within 0.3 % of FEM Z_VI at every frequency.

## 4. Conclusion

**Which side is off.** Mainly the workbench's FEM cut. Its default PEC box (walls 9.2 mm from the strip edges, lid 9.6 mm above) reads εeff 1.1 to 2.1 % low and Z 0.9 to 2.3 % low. It is 1.9 % below Kirschning-Jansen at 1.225 GHz. The mesh-only error bar of 0.02 % / 0.4 % hides this.

**How the reported 4.0 / 2.6 / 1.5 % εeff gap splits up** (at 1.225 / 2.45 / 3.675 GHz):

| Part | 1.225 GHz | 2.45 GHz | 3.675 GHz | Who |
| --- | --- | --- | --- | --- |
| FEM box (to an open box with the FDTD's 23 mm board) | +2.1 % | +1.7 % | +1.1 % | FEM |
| D-S vs constant εr | +0.8 % | 0 | −0.5 % | FEM |
| Remaining FDTD excess | +1.0 % | +0.8 % | +0.9 % | FDTD |

The remaining FDTD excess breaks down as:

- copper surface impedance (real physics the PEC FEM leaves out): about +0.1 to +0.2 %;
- the fit window being close to the ports: +0.05 to +0.16 % at the template mesh;
- energy-stop truncation: up to +0.1 %;
- mesh error: the rest, about +0.6 to +0.8 %, shrinking roughly linearly with the cell size (the 2.45 GHz m+4 values extrapolate to the FEM value). This is the same staircase/edge-capacitance excess as validation.md 7.3 / 7.8 (the sheet edge offset is solved for H only).

**The Z0 gap** (2.6 / 4.2 / 5.3 % against Z_PI) is mostly definition (Z_VI against Z_PI: 0.8 / 2.4 / 3.8 %) plus the box (Z_PI 1.9 to 2.3 %). Against like-for-like Z_VI, FDTD is +0.2 to +0.3 % at the template mesh, inside the FEM's own 0.4 % bar.

**Mesh.** Against the like-for-like FEM, the template mesh is already within 1 %: εeff +0.83 to +0.97 %, Z0 +0.2 to +0.3 %. Only just, though, at 1.225 GHz.

Costs of refining further (times are wall-clock on this machine, four runs sharing it):

| Scale | Cells | Time | εeff, workbench fit | εeff, 4 mm wider margin | Z0 |
| --- | --- | --- | --- | --- | --- |
| 1 (template) | 215 k | 181 s | +0.83 to +0.97 % | +0.76 to +0.81 % | +0.2 to +0.3 % |
| 0.5 | 758 k (3.5×) | 921 s (5×) | +0.5 to +1.0 % | +0.04 to +0.34 % | −0.5 to −0.9 % (a non-monotonic dip) |
| 0.354 | 1.6 M (7.4×) | 1804 s (10×) | +0.37 to +0.83 % | −0.03 to +0.20 % | −0.27 to +0.21 % |

No mesh change is needed to make the workbench comparison agree. The FEM box is what needs fixing.

## Recommendations (not done: src/fem is untouched)

1. **Widen the FEM cut's box in the workbench.** About 60 × 30 mm here, i.e. side walls and lid at about 20 h (or 10 W). The default (5 h / 3 W walls, 6-stack lid) is too tight for a 0.1 % answer on a 1.6 mm FR-4 line. Better still, follow the FDTD's board: a finite ground and substrate, with the box well beyond them. Cost: about 1.5 to 3 times the FEM time. Either way, the error bar should include a box check (for example, the box doubled once), not only the mesh refinement.
2. **Compare like with like.**
   - Put the FEM's Z_VI, not Z_PI, beside the FDTD fit. Or say that the two differ by 1 to 4 % on this dispersive line.
   - Give the FEM the D-S εr′ and tan δ per frequency, which `djordjevicSarkarExact` already provides. This is the material model the 3D solve uses.
3. **Consider a wider fit margin in `lineFromFields`.** For example max(3h, 1 mm) + a few mm, when the line is long enough. That drops 0.05 to 0.16 % of port near-field bias at the template mesh, and up to 0.8 % on a refined mesh.
