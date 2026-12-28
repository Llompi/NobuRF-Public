# SparkFun ESP32 Thing, 0.3.1 candidate: results of the laptop GPU run

Copied from the same folder on branch `claude/live-0.3.1-esp32thing-gpu`: `summary.json`, `matching.json`, `sweep.csv`
and `band-points.json`. The solve logs, pictures, field context and coarse mesh-check runs stay on that branch; the
fine-mesh runs are in `validation/live/esp32thing-candidate/mesh-check/fine/results/`.

Dec 25 2026, NVIDIA GTX 1660 Ti Max-Q (Turing), D3D12. Inputs: `claude/live-0.3.1-esp32thing-candidate` at a28858f4 (project
built by 624efcf3; the long run at f41b6632), see that branch's `validation/live/esp32thing-candidate/624efcf3/README.md`.
Packages already installed (the branch's `fflate ^0.8.4` ran with the installed 0.8.3). No solver changes.

## 1. The app solve (Chrome, Live's own WebGPU worker)

Checks before trusting it: the `projectText` the page posted hashes to `aea65a559f0a...f082` (as expected), and the panel
notes say "Fed at C8's pad on TRACE_ANT, the antenna side of C8 (5.6pF)...". Files: `sweep.csv`, `summary.json`,
`solve-log.txt`, `radio-view.png`.

- 206 x 331 x 116 = 7,909,576 cells, 0.267 mm. **30,000 steps, the limit: the ringing had not died down** (energy 29 dB
  down of the 40 dB stop). 293 s.
- Best match, bare against 50 ohm: **2.801 GHz, -8.88 dB** (Z = 30.2 + j22.6 ohm). Not -10 dB anywhere.
- Across 2.4 to 2.4835 GHz, bare against 50 ohm: best -7.05 dB at 2.401 GHz, worst -3.49 dB at 2.479 GHz.

| | 2.40 GHz | 2.44 GHz | 2.4835 GHz |
| --- | --- | --- | --- |
| Antenna impedance (ohm) | 28.8 - j31.2 | 23.1 - j39.4 | 14.1 - j31.9 |
| Bare, S11 against 50 ohm | -7.03 dB | -4.81 dB | -3.46 dB |
| Bare, against the chip's 25 ohm | -5.93 dB | -3.95 dB | -3.50 dB |
| With C8 (5.6 pF in series), against 25 ohm | -4.06 dB | -2.75 dB | -2.32 dB |

(Values at 2.40 and 2.4835 GHz are linear interpolations of the 201-point sweep, whose grid is 0.0098 GHz; `band-points.json`.)

## 2. Matching step (`matching.json`, `match_network.ts --plan`)

| | best | in 2.4 to 2.4835 GHz (best, worst) | at -10 dB or better |
| --- | --- | --- | --- |
| Bare vs 50 ohm | 2.801 GHz, -8.88 dB | -7.05, -3.49 dB | nowhere |
| Bare vs the chip's 25 ohm | 2.791 GHz, -8.22 dB | -5.91, -3.42 dB | nowhere |
| With C8 vs 25 ohm | 2.791 GHz, -12.57 dB | -4.05, -2.29 dB | 2.723 to 2.830 GHz |

The "with C8" curve is the first fitted series part only; L1 and L2 are not fitted on the board. It never reaches -10 dB
inside the 2.4 GHz band.

## 3. Mesh check (`mesh-check/`, Dawn route, `solve_gpu.ts`)

| Level | Cell | Cells | Steps | Rang down to 40 dB | Decay reached | Time | Best match, bare vs 50 ohm | With C8 vs 25 ohm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| core6 (the app's) | 0.267 mm | 7.9 M | 30,000 (limit) | no | 29.2 dB | 275 s | 2.801 GHz, -8.88 dB | 2.791 GHz, -12.57 dB |
| core7 | 0.229 mm | 11.8 M | 30,000 (limit) | no | 29.1 dB | 398 s | 2.713 GHz, -17.02 dB | 2.772 GHz, -25.12 dB |
| core8 | 0.200 mm | 17.2 M | 30,000 (limit) | no | 24.0 dB | 567 s | 2.557 GHz, -10.06 dB | 2.733 GHz, -20.00 dB |
| long-run (core6 project, step limit 90,000, sha256 c3819b06) | 0.267 mm | 7.9 M | 50,000 | **yes** | 40.0 dB | 445 s | 2.800 GHz, -8.73 dB | 2.782 GHz, -12.77 dB |

- **All three mesh levels hit the 30,000-step limit** (as the app's run did), so their readings are cut short, the finer
  ones more (core8 only 24 dB down).
- **The step limit does not explain the 2.80 GHz reading.** Run to the 40 dB stop (50,000 steps), the same project
  gives 2.7999 GHz at -8.73 dB, against 2.8006 GHz at -8.88 dB at the limit; the in-band numbers move by 0.2 dB.
- **core6 on Dawn reproduces the app's Chrome run** (2.801 GHz, -8.88 dB).
- **The mesh does move the resonance**: finer cells read lower in frequency and deeper (2.80, 2.71, 2.56 GHz), not
  converged. Port node, via snapping and copper edges change with the mesh (see the branch's mesh-check README).

## 4. Field export (`fields/context.json`; the `.npz` files stay on the laptop)

`export_fields.ts ... --ghz 2.44 --best --spacing 2`, exit 0, about 51 minutes. It solved twice (2.44 GHz and the best match
of the first solve, 2.801 GHz) and wrote `field_2g44.npz`, `farfield_2g44.npz`, `field_2g801.npz`, `farfield_2g801.npz` and
`context.json`. The `.npz` files are on the laptop only, in `%USERPROFILE%\.noburf\esp32thing\fields-624efcf3\`
(field files 9,317,856 bytes each, far-field files 200,146 bytes each, 19 MB in all). Cross-checks in the context file (per frequency, 2.44 GHz / 2.801 GHz): the box currents against the solver's own field one
cell outside the box, 486 points, median 1.8 % / 2.1 %, 90th percentile 4.2 % / 5.1 %, largest 6.9 % / 9.6 %; merged
blocks against unmerged currents agree to 0.5 % (blocks up to 16 x 16) and 0.9 to 1.2 % (32 x 32), and 3.5 % / 6.3 % for
the coarsest 64 x 64 blocks. Both solves stopped at the 30,000-step limit (29.2 dB down), like the app's. From the same
file: radiation efficiency 0.744 (2.44 GHz) and 0.778 (2.801 GHz); peak directivity 3.36 and 4.63 dBi, both near
theta 96, phi 330 to 332 degrees; the far-field sphere carries 0.999 and 1.002 of the box's power.

## 6. Olimex rerun (`npx tsx scripts/live/demo_antenna_solve.ts`, commit f41b6632)

Run on the CPU (the script's solver), 7.8 million cells, 30,000 steps (the step limit), 12,939 s (3 h 36 min). Part U5,
project sha256 `728bc076...08447` (written by the script, not edited). Result: deepest match **-10.28 dB at 2.928 GHz**
(matched band 2.908 to 2.948 GHz); inside 2.4 to 2.4835 GHz the match is only -1.56 dB worst and -1.91 dB best, so the
band is not covered. At a28858f4 the script's run-as-main check never matches on Windows (it exits silently), which
f41b6632 fixes; a first run through a launcher was cut off by the tool's 2-hour limit at step 12,100. The stand-in was
removed from Live on Dec 25, and with it this run's files (in git at 8431f097).
