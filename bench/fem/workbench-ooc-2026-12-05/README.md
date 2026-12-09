# Workbench FEM with the factor on disk (Dec 5 2026)

The wide-section line example (`examples/fem/wide-section-line.json`; these runs loaded the same board
from a local file named `step-open.json`) solved by the app's FEM path in two settings, on a cloud
container with 4 CPU threads (Intel Xeon, 2.1 GHz) and no GPU.

| Run | Factor | Passes | Stopped because | Time |
|---|---|---|---|---|
| `in-memory.txt` | in memory, 2 GiB budget (workbench code before f5ad1b2, run in Node) | 115k → 168k | the 425,284-unknown mesh's factorization needs 3,433 MB (MiB) | 573 s |
| `in-tab-on-disk-*` | browser file storage, 0.75 GiB resident (commit ebaf233, Chromium, "FEM, CPU only") | 115k → 168k → 425k | the next mesh has 814,696 unknowns, over 450,000 | 56 min 21 s |
| `in-tab-gpu-else-cpu*` | the same, from Examples > fem/wide-section-line.json with "FEM, GPU else CPU" and no WebGPU adapter (commit 018532c); the machine was also busy with other work | 115k → 168k → 425k | the same | 65 min 5 s |

The on-disk run's facts and console lines are in `in-tab-on-disk-facts.txt`, its Touchstone file in
`in-tab-on-disk.s2p` (S11 −4.35 dB, S21 −2.07 dB at 3 GHz, ΔS 0.041, "Still moving"). The second run gave the same S-parameters to every printed digit at the frequencies both files list (the files differ in point count and in the project name in the header); its facts, Touchstone file and the progress bar's text every 15 s are the `in-tab-gpu-else-cpu*` files, and the guide's `fem-line-*.webp` screenshots are from it (`scripts/guides/specs/fem.json`, `scripts/guides/fem_progress.py`).

The 1.43M-unknown reference solve of the same board, and FDTD on it, are in the FEM release notes' evidence
(32-vCPU machine, `noburf fem` with 16 threads): S11 −3.76 dB, S21 −2.46 dB at 3 GHz.

![comparison](comparison.png)

`comparison.png`: the tab's S11 and S21 against the 1.43M-unknown solve and ideal transmission lines
(Hammerstad–Jensen impedance and effective permittivity of the 5.57 mm section, 50 Ω ports, no step
capacitance). At 3 GHz the tab is about 0.6 dB from the larger solve in S11, and the larger solve about 0.25 dB
from the ideal lines; the tab's trend across the band has not settled either.

Rerun: in the workbench, Examples > fem/wide-section-line.json, Solver "FEM, CPU only", Solve. On the command
line, `npm run noburf -- fem examples/fem/wide-section-line.json` (add `--max-unknowns` and `--memory-gb` to go
past the tab's limits). The board was not tuned to these results: it is a textbook 50 Ω line with one wide
section, chosen to fit a tab.
