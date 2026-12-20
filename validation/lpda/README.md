# Log-periodic antenna runs

Solves of `examples/lpda/abdulhameed2022-lpda.json` and variants of it, behind the comparison in
`site/log-periodic-antenna/`. Each folder holds the project as it was solved (`project.json`), NobuRF's
output, and `compare.txt` from `examples/lpda/compare_with_measurement.py`.

| Folder | What changes | Where it ran | Stop |
|---|---|---|---|
| `coarse-3mm` | 3 mm cells, 12 cells (36 mm) of air | cloud, lavapipe | 40 dB, reached |
| `r1` | the example: 2 mm cells, 18 cells (36 mm) of air | laptop, GTX 1660 Ti | 60 dB asked, 120,000 steps reached at 56.8 dB |
| `neck2` | `r1` with `neck_w` 2 mm | laptop, GTX 1660 Ti | as `r1`, 55.9 dB |
| `air-108mm` | `coarse-3mm` with 36 cells (108 mm) of air, to test the boundary at 0.7 GHz | laptop, GTX 1660 Ti | 40 dB, reached |
| `r2` | the example as shipped, with Mesh check. Its files hold the finer, 9.3 million cell mesh; `workbench.txt` has the project's own mesh solved in the workbench | laptop, GTX 1660 Ti | 50 dB, reached at 84,000 steps |
| `drawn-tapers` | `coarse-3mm` with the taper lengths read off the paper's Figure 10a where they differ from Table 1 (see its `build.py`) | cloud, lavapipe | 40 dB |
| `field-volume` | `coarse-3mm` with 1 mm cells at the copper edges and 24 cells (72 mm) of air above, so its 3D field fits the GPU; `field-volume-1.2.json` and `field-volume-1.2.txt` are the 1.2 GHz field solve (`site/figures/lpda_render/solve_field_volume.ts`) behind the guide's shells and arrows, the other files the same project solved with `noburf solve` | cloud, lavapipe | 40 dB, reached |

`field-volume` gives 5.05 dBi toward the feed end at 1.2 GHz, 73 % efficiency and 21.3 dB front to back, against `r1`'s 5.22 dBi, 74 % and 21.5 dB, so its field stands in for the guide's solve. `coarse-3mm`, `r1` and `r2` give the same realized gain toward the feed end within 0.6 dB at every far-field
frequency, so neither the cell size nor where the solve stops moves the result much. `r2`'s mesh check moves the
deepest S11 dip from 4.84 to 4.86 GHz. `air-108mm` matches `coarse-3mm` at 0.7 GHz, so the boundary is not why the
model's band starts higher than the prototype's. The guide's figures come from `r1`, the project's own mesh, which the workbench check in `r2/workbench.txt` matches: the same deepest dip, −31.1 dB at 4.84 GHz, and 5.22 dBi at 1.2 GHz.
