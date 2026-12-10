# Large driven FEM solve in a browser tab: laptop run, 2026-12-03 (UTC)

`examples/patch-5g8.json`, solved by `fem-large.html` in Microsoft Edge and
then by the command line on the same laptop. Both at commit b4f050d.

- Laptop: GTX 1660 Ti with Max-Q, driver 32.0.15.9649, 16 GB RAM, Windows 11.
- Microsoft Edge 158.0.4370.45, `crossOriginIsolated` true, WebGPU adapter reported as "nvidia turing".
- Node 22.23.2. Page served by `vite preview`.
- Settings: at most 250,000 unknowns, 2 GiB factor budget, factor stored in float32.
- CLI: `npm run noburf -- fem examples/patch-5g8.json --gpu --float32-factor` (its defaults are the same limits).

| | Edge | CLI |
|---|---|---|
| Unknowns / tets, pass 0 | 243,730 / 39,730 | 243,730 / 39,730 |
| Pass 0 (mesh, factor and solve) | 123.6 s | 100.3 s |
| Sweep solves | 12 | 12, same frequencies |
| Total | 1,402.8 s | 1,277.8 s |
| Lowest free RAM sampled | 100 MB | 139 MB |

The two `s11.s1p` files are byte-identical (121 frequencies; SHA-256
`29a280a9f80e695d0fe3bbd35054fcc432cc8014cf5418aebac401b0c53fdebd`).
The comparison was checked to detect a 1e-9 change in one value.

## Limits

- One mesh pass only. Pass 1 would need 407,324 unknowns, so refinement
  stopped and the result is marked not converged. The frequency sweep converged.
- Identical output shows that the browser matches the CLI, not that the
  physics is right. The S11 dip is at 5.225 GHz, -6.7 dB; the 571k-unknown run
  in `docs/fem-driven.md` has it at 5.22 GHz, -9.3 dB.
- One run each, with about 1.7 GB of RAM free shortly before the browser run
  (other apps were open). Paging probably slowed both runs.
- The page's "tab memory" peaked at 0.24 GiB. That cannot include the factor
  (about 1.4 GB), so it is not the memory used.
- The log has no separate factor time.

## Out-of-core runs (commit 2f1ae5f)

Same laptop, Edge and settings, with the factor kept on disk (Origin Private File
System in Edge, a file for the CLI) and 0.75 GiB of it in memory. Budget 2 GiB.

| | Run A, Edge | Run B, Edge | CLI reference for B |
|---|---|---|---|
| Unknowns limit | 250,000 | 450,000 | 450,000 |
| Pass 0: 243,730 unknowns, 39,730 tets | 113.9 s | 147.3 s | 103.5 s |
| Pass 1: 407,324 unknowns, 65,824 tets | not allowed | 300.2 s, largest change in S 0.0591 | 239.4 s, 0.0591 |
| Sweep solves | 12 | 12 | 12 |
| Total | 2,151.9 s | 6,241.6 s | 5,672.3 s |
| Each factor on the final mesh, written / read back | 1.34 / 1.30 GiB | 2.62 / 33.04 GiB | not logged |
| Read from disk by the last factor and its solves | 76.05 GiB | 52.29 GiB | not logged |
| S11 dip | 5.225 GHz, -6.68 dB | 5.250 GHz, -7.80 dB | 5.250 GHz, -7.80 dB |
| Lowest free RAM sampled | 441 MB | 194 MB | 143 MB |

- Run A's `s11.s1p` is byte-identical to the in-core runs above.
- Run B's `s11.s1p` is byte-identical to its CLI reference (121 frequencies; SHA-256
  `33f1f3222436996c8cc4f3e6a01bc06ef8b79c6426361ba3f96ac7430a8f4109`).
- Run A took 1.53 times as long as the in-core browser run (1,402.8 s). Free RAM differed at the start.

Limits:

- Run B is also marked not converged: pass 2 would need 595,492 unknowns, over the limit.
  From pass 0 to pass 1 the dip moved from -6.68 to -7.80 dB, so the depth is still changing.
- The total memory is well above 0.75 GiB: the test's Edge processes together peaked at about
  3.3 GB of private memory in both runs (30 s samples). The in-core run was not measured that way,
  so there is no before and after.
- During one slow factorization in run B the disk was read at 260-350 MB/s with the GPU at 30 %
  use, so that stretch looked disk-bound. One spot check, not a profile.
- The Edge runs used a throwaway on-disk profile: a Playwright incognito context may keep the private
  file system in RAM. `ooc-244k/opfs-file-check.txt` records the 1.34 GiB file on disk.
  The `profileDiskMB` column in `ram.log` is stale while that file is open; don't use it.
- The preview server reached its 2 h limit during run B. The page had already loaded everything it
  needed, and the run finished.

## v2: after the descendant ordering fix (and v3: after the GMRES reuse fix)

Same laptop, Edge, script and settings (out of core, 0.75 GiB in memory, 2 GiB budget). One run each.
"Factor reads" is what each factorization on that mesh read back from disk.

| 244k unknowns | Commit | Total | Pass 0 | Factorizations | Factor reads | Lowest free RAM |
|---|---|---|---|---|---|---|
| old (`ooc-244k`) | 2f1ae5f | 2,151.9 s | 113.9 s | 6 | 1.30 GiB | 441 MB |
| superseded (`ooc-244k-e1900fd`, includes 3c02350) | e1900fd | 2,237.1 s | 113.8 s | 6 | 1.75 GiB | 114 MB |
| v2 (`ooc-244k-v2`) | a063435 | 2,232.6 s | 110.8 s | 6 | 0.82 GiB | 120 MB |
| v3 (`ooc-244k-v3`) | 3b6ebc8, includes d2233d9 | 1,753.0 s | 114.1 s | 5 | 0.82 GiB | 185 MB |

| 407k unknowns | Commit | Total | Pass 0 | Pass 1 | 407k factor written / read back | Last factor and its solves, read | Lowest free RAM |
|---|---|---|---|---|---|---|---|
| old (`ooc-407k`) | 2f1ae5f | 6,241.6 s (104 min) | 147.3 s | 300.2 s | 2.62 / 33.04 GiB | 52.29 GiB | 194 MB |
| v2 (`ooc-407k-v2`) | a063435 | 5,851.2 s (97.5 min) | 110.3 s | 262.8 s | 2.62 / 5.06 GiB | 22.91 GiB | 209 MB |

- The meshes are the same as before, and pass 1 still has a largest change in S of 0.0591 (not converged).
- S11 is no longer byte-identical to the old runs. The largest difference is 1e-10 (the last printed
  digit) for v2 and v3 at 244k and for v2 at 407k, and the dips are unchanged: 5.225 GHz, -6.676 dB and
  5.250 GHz, -7.798 dB. SHA-256 of `s11.s1p`:
  - `ooc-244k-v2` `dd51379c721955db76a82acd258c19082771a2369669a6e3646492e0a6c636dc`
  - `ooc-244k-v3` `239f2c3889e30a3e13a695487dcf87447884c85ff32b359bd2b74270da0dba71`
  - `ooc-407k-v2` `db3741c3bcd60168c8e28b3e81be6e1a45566014f27fa145dbef8351c92defaa`
- During the two 407k factorizations that had no reuse try before them, the disk read averaged 18 and
  32 MB/s with the GPU at 15-24 %: the disk is no longer the bottleneck there. During the GMRES solves
  it still read about 350 MB/s with the GPU near 7 %. 5 s samples every 30 s; `io-summary.txt` has them per step.
- v2 at 244k was not faster than the old run, although each factor read less: the sweep spent its time in
  GMRES solves that read the factor on every iteration, including reuse tries that were given up.
  d2233d9 changes that rule, and v3 took 21 % less time than v2, with one factorization fewer.
  3b6ebc8 also contains a supernode change, so the two effects are not separated here.
- No v3 run at 407k yet.
- `io.log` starts about 5 minutes into `ooc-244k-e1900fd` and `ooc-244k-v2` (the sampler failed to start
  with the run), so the first steps have no samples there. It covers the whole of the other two.

## Run D: third adaptive pass, 595k unknowns (commit 9e7afb4)

Same laptop, Edge, script and settings (out of core, 0.75 GiB in memory, 2 GiB budget), with the limit
at 650,000 unknowns. No errors. Folder `ooc-595k`, per-step disk and GPU averages in `io-summary-595k.txt`.

| Pass | Unknowns | Tets | Largest change in S | Seconds | Factor written / read back |
|---|---|---|---|---|---|
| 0 | 243,730 | 39,730 | - | 127.4 | 1.34 / 0.82 GiB |
| 1 | 407,324 | 65,824 | 0.0591 | 246.1 | 2.62 / 5.41 GiB |
| 2 | 595,492 | 95,896 | 0.0898 | 497.1 | 4.57 / 12.02 GiB |

- Total 9,807.9 s (2 h 43 min). Pass 3 would need 847,432 unknowns, over the limit, so the result is not converged.
  The largest change in S went up from pass 1 to pass 2.
- 12 sweep solves (4.5 to 7.5 GHz; 7.35 GHz this time instead of 7.325). 4 factorizations in the sweep,
  each 4.57 GiB written and 12.02 GiB read back. The last factor and its solve read 44.68 GiB.
- S11 dip: 5.225 GHz, -9.241 dB (407k: 5.250 GHz, -7.798 dB). The largest difference from the 407k S11 is 0.14.
  SHA-256 of `s11.s1p`: `7ece4df5ba4172e13408100267ed25a343b790cd5d4287d11ae66d16963ffc7c`.
- Lowest free RAM sampled: 114 MB. Free RAM was mostly 0.4-1.0 GB; the test's Edge processes peaked at about 4.3 GB.

Where the time went (from the log and the 30 s samples):

- The three adaptive passes took 871 s (9 %).
- In the sweep, the 8 solves that reused a factor took 5,577 s and the 4 that factorized took 3,332 s (each of
  those includes a reuse try that was given up). A factorization on its own took about 400 s, reading 22-62 MB/s
  with the GPU at 20-27 %.
- The rest, about three quarters of the run, was GMRES solves reading the out-of-core factor at about 350 MB/s
  with the GPU at 6-14 %. Some reuse solves took longer than a fresh factorization: 6.0 GHz took 1,193 s and
  6.15 GHz 1,069 s, against about 500 s for the 4.5 GHz solve that factorized.

### CLI reference for run D

`npm run -s noburf -- fem examples/patch-5g8.json --gpu --out-of-core 0.75 --max-unknowns 650000` on the same laptop
at 9e7afb4 (folder `cli-595k`, made by `run_cli_595k.sh`):

- Same unknowns and tets in all three passes (243,730 / 39,730, 407,324 / 65,824, 595,492 / 95,896) and the same 12 solved frequencies.
- `s11.s1p` is byte-identical to run D's (SHA-256 `7ece4df5ba4172e13408100267ed25a343b790cd5d4287d11ae66d16963ffc7c`).
- Passes 112.0 s, 228.8 s and 426.6 s; total 9,941.8 s (9,946 s wall), against 9,807.9 s in Edge. One run each.
- Same factor traffic per pass as run D. Lowest free RAM sampled: 69 MB.

## Run E: run D again after the sweep fixes (commit b6701e7)

Same laptop, Edge, script and settings as run D. Run D was at commit 9e7afb4; run E is at b6701e7, which has the
sweep fixes. No errors. Folder `ooc-595k-v2`, per-step disk and GPU averages in `io-summary-595k-v2.txt`.

- Total 8,041.8 s (2 h 14 min) against 9,807.9 s for run D, 1,766 s (18 %) less. Same mesh in all three
  passes (passes 116.1 s, 254.6 s, 510.5 s), so again not converged.
- Same 12 sweep frequencies. 6.0 GHz now comes from the last adaptive pass (0 s; run D spent 1,193 s on it).
  4 solves factorized (2,461 s, run D 3,332 s), 7 reused a factor (4,670 s).
- Factorized solves: 4.5 GHz 506 s, 6.75 GHz 702 s, 4.875 GHz 619 s, 7.35 GHz 634 s
  (run D: 506, 901, 1,152, 773 s). Fewer failed reuse tries before each factorization.
- Reused solves: 5.25 GHz 656 s, 7.5 GHz 564 s, 6.15 GHz 1,077 s, 4.825 GHz 177 s, 5.975 GHz 861 s,
  5.075 GHz 296 s, 6.175 GHz 1,039 s. Together that is 7 % slower than the same 7 points in run D (4,384 s).
- Open issue: three reused solves (6.15, 5.975 and 6.175 GHz) still took longer than factorizing and solving
  (506-702 s). The rule meant to switch to a fresh factorization in that case never fired.
- Factor traffic: 1.34 / 0.82, 2.62 / 5.41 and 4.57 / 12.02 GiB written / read back for passes 0-2, and 4.57 / 12.02 GiB
  for each factorization in the sweep. The last factor and its solves read 44.68 GiB.
- S11 dip: 5.225 GHz, -9.241 dB, as in run D. The largest difference from run D's `s11.s1p` is 1.0e-10
  (at 5.4 GHz). The files are not byte-identical (SHA-256
  `644626ff36c2eb41fc28f827460f50a9298cc570a6c9ed64691d65ff5be5c9f5`).
- Lowest free RAM sampled: 104 MB (run D 114 MB). 3 of 269 samples were under 200 MB.
- The GMRES solves still read the factor at about 280-440 MB/s with the GPU at 14-19 %.

## Run F: fourth adaptive pass, 847k unknowns (commit b83f00a)

Same laptop, Edge, script and settings as run E, with the limit at 900,000 unknowns and a 9 h timeout. The
FEM code is the same as at b6701e7 (b83f00a only adds evidence). `ram.log` now has a fifth column, the working
set of this run's Edge processes. No errors. Folder `ooc-847k`, per-step disk and GPU averages in `io-summary-847k.txt`.

| Pass | Unknowns | Tets | Largest change in S | Seconds | Factor written / read back |
|---|---|---|---|---|---|
| 0 | 243,730 | 39,730 | - | 115.7 | 1.34 / 0.82 GiB |
| 1 | 407,324 | 65,824 | 0.0591 | 334.8 | 2.62 / 5.41 GiB |
| 2 | 595,492 | 95,896 | 0.0898 | 599.1 | 4.57 / 12.02 GiB |
| 3 | 847,432 | 136,090 | 0.0674 | 1,142.9 | 7.81 / 36.41 GiB |

- Total 15,568.5 s (4 h 19 min). Pass 4 would need 1,064,450 unknowns, over the limit, so the result is not
  converged. The largest change in S came down from 0.0898 to 0.0674.
- Passes 1 and 2 took 80 s and 89 s longer than in run E, with the same mesh and factor traffic. One run each.
- The 847k factor took about 955 s, reading 65-124 MB/s with the GPU at 23-26 %. Against the 595k factor, it has
  1.42 times the unknowns, 1.71 times the size on disk and 3.0 times the data read back. The 10 GiB OPFS quota was not reached.
- Same 12 sweep frequencies as runs D and E, with 6.0 GHz taken from pass 3.
  4 solves factorized (4,811 s): 4.5 GHz 1,012 s, 6.75 GHz 1,226 s, 4.875 GHz 1,362 s, 7.35 GHz 1,212 s.
  7 reused a factor (8,492 s): 5.25 GHz 1,169 s, 7.5 GHz 987 s, 6.15 GHz 1,925 s, 4.825 GHz 323 s,
  5.975 GHz 1,573 s, 5.075 GHz 511 s, 6.175 GHz 2,005 s.
- As in run E, three reuse solves (6.15, 5.975 and 6.175 GHz) took longer than factorizing and solving (1,012-1,362 s).
- The last factor and its solves read 93.93 GiB. The GMRES solves read 320-380 MB/s with the GPU at 18 %.
- S11 dip: 5.200 GHz, -10.586 dB (595k: 5.225 GHz, -9.241 dB). The largest difference from the 595k S11 is 0.13.
  SHA-256 of `s11.s1p`: `68a236b4aaf1da2aeaf6a53cec6ab4ae6084b98c95651d995f62bba633c5048d`.
- Memory: free RAM was mostly 0.2-1.0 GB. 8 of 519 samples were under 100 MB, each followed by a normal one; the lowest was
  8 MB. The test's Edge processes peaked at a 2.43 GB working set and 5.05 GB private.

## Run G: run E again after the blocked factor and the rate rule (commit 7ae1313)

Same laptop, Edge, script and settings as run E (595k, limit 650,000). 7ae1313 factors large supernodes by
256-column blocks and judges a reuse try by its recent GMRES rate. No errors. Folder `ooc-595k-v3`,
per-step disk and GPU averages in `io-summary-595k-v3.txt`.

| Pass | Seconds (run E) | Factor step (run E) | Factor written / read back |
|---|---|---|---|
| 0 | 110.9 (116.1) | 88 s (95 s) | 1.34 / 0.82 GiB |
| 1 | 249.8 (254.6) | 202 s (202 s) | 2.62 / 5.41 GiB |
| 2 | 440.1 (510.5) | 336 s (392 s) | 4.57 / 12.02 GiB |

- Total 6,940.1 s (1 h 56 min) against 8,041.8 s for run E, 1,102 s (14 %) less. Same mesh and factor traffic.
- The first factorization of the sweep took 370 s (run E 413 s). The GPU was at 22-28 % during factorizations,
  as in run E, so the GPU time saved is small next to the disk-bound steps.
- Same 12 sweep frequencies, with 6.0 GHz from the last pass.
  7 solves factorized (3,954 s): 4.5 GHz 467 s, 6.75 GHz 587 s, 4.875 GHz 538 s, 6.15 GHz 600 s,
  4.825 GHz 565 s, 5.975 GHz 593 s, 7.35 GHz 604 s.
  4 reused a factor (2,155 s): 5.25 GHz 645 s, 7.5 GHz 545 s, 5.075 GHz 716 s, 6.175 GHz 249 s.
- The rate rule cut the two slowest reuse solves of run E (6.15 GHz 1,077 s and 5.975 GHz 861 s, now 600 s and 593 s
  with a fresh factor). It also made two wrong calls: it gave up on 4.825 GHz (565 s factorized; run E reused it in
  177 s), and it let 5.075 GHz reuse for 716 s, longer than any factorized solve (run E 296 s).
- S11 dip: 5.225 GHz, -9.241 dB, as in runs D and E. The largest difference from run E's `s11.s1p` is 7.0e-10
  (at 7.125 GHz). SHA-256 of `s11.s1p`: `c1644700b3b6da35b1e5aca3a51a8a9522858f99709f44d0500fd9230062d96a`.
- Lowest free RAM sampled: 88 MB (2 of 232 samples under 100 MB, each followed by a normal sample). Edge peaked at a 2.65 GB
  working set and 4.38 GB private.

## Run H: run F again on c1bca74 (failed in the sweep)

Same laptop, Edge, script and settings as run F (847k, limit 900,000). The FEM code is the same as at 7ae1313.
Folder `ooc-847k-v2` (no results files), per-step disk and GPU averages in `io-summary-847k-v2.txt`.

| Pass | Seconds (run F) | Factor written / read back |
|---|---|---|
| 0 | 109.0 (115.7) | 1.34 / 0.82 GiB |
| 1 | 238.4 (334.8) | 2.62 / 5.41 GiB |
| 2 | 463.7 (599.1) | 4.57 / 12.02 GiB |
| 3 | 897.4 (1,142.9) | 7.81 / 36.41 GiB |

- Same mesh and largest changes in S as run F (0.0591, 0.0898, 0.0674). The 847k factor took 716 s (run F 955 s)
  with the GPU at 24-26 %.
- Sweep to 9,594 s (run F 10,269 s at the same point): 4.5 GHz 921 s factorized, 5.25 GHz 1,152 s reused,
  6.0 GHz from pass 3, 6.75 GHz 1,152 s, 7.5 GHz 1,057 s reused, then 4.875, 6.15 and 4.825 GHz factorized
  (1,152, 1,198 and 1,199 s).
- The run failed at 11,252 s, during the ninth solve (the next point; run F reused a factor for 5.975 GHz) after a fresh factorization:
  `linear solve residual 2.8e-10 after 9 GMRES steps on the float32 factor`. In `gmres` (`src/fem/krylov.ts`) the loop
  stops when the recurrence's residual estimate drops under 1e-10, then the true residual of x is 2.8e-10, so
  `solveRefined` (`src/fem/supernodal.ts`) reports it as unconverged and the whole solve fails. No restart from x.
- Lowest free RAM sampled: 42 MB (6 of 376 samples under 100 MB, each followed by a normal one). Edge peaked at a 2.76 GB working set.

## Run H2: run H again with the GMRES restart (commit 37ff86d)

Same laptop, Edge, script and settings as runs F and H. 37ff86d restarts GMRES on the true residual. No errors.
Folder `ooc-847k-v3`, per-step disk and GPU averages in `io-summary-847k-v3.txt`.

| Pass | Seconds (run F) | Factor written / read back |
|---|---|---|
| 0 | 109.6 (115.7) | 1.34 / 0.82 GiB |
| 1 | 278.4 (334.8) | 2.62 / 5.41 GiB |
| 2 | 427.4 (599.1) | 4.57 / 12.02 GiB |
| 3 | 1,009.8 (1,142.9) | 7.81 / 36.41 GiB |

- Total 14,377.7 s (4 h 0 min) against 15,568.5 s for run F, 1,191 s (8 %) less. Same mesh and largest changes in S.
  The 847k factor took 829 s (run F 955 s, run H 716 s) with the GPU at 24 %.
- Same 12 sweep frequencies, with 6.0 GHz from pass 3.
  7 solves factorized (8,577 s): 4.5 GHz 1,197 s, 6.75 GHz 1,084 s, 4.875 GHz 1,000 s, 6.15 GHz 1,121 s,
  4.825 GHz 1,168 s, 5.975 GHz 1,537 s, 7.35 GHz 1,469 s.
  4 reused a factor (3,908 s): 5.25 GHz 1,060 s, 7.5 GHz 958 s, 5.075 GHz 1,329 s, 6.175 GHz 561 s.
- 5.975 GHz is the solve that failed in run H. Here it passed: about 540 s from its factor to the result, against
  about 180 s for the other fresh solves, so the restart cost about 360 s.
- 5.075 GHz reused for 1,329 s, longer than any fresh factorization and solve here, as in run G.
- The last factor and its solves read 93.93 GiB.
- S11 dip: 5.200 GHz, -10.586 dB, as in run F. The largest difference from run F's `s11.s1p` is 8.0e-10
  (at 7.05 GHz). SHA-256 of `s11.s1p`: `4d98c0db042087a8b8d4a62165cb5b79305a5175a1420ef922b0a1293aa437fa`.
- Lowest free RAM sampled: 89 MB (1 of 480 samples under 100 MB). Edge peaked at a 2.99 GB working set and 5.05 GB private.

## Files

- `browser/`: page log, status, summary, passes, screenshot, results, driver log and RAM samples.
- `cli/`, `cli-log.txt`, `cli-ram.log`: the CLI run. RAM columns are free physical and free virtual KB.
- `compare.cjs` reads `browser/` and `cli/` and writes `comparison.json`.
- `run_browser.cjs` and `run_cli.sh` ran from a folder next to a worktree named
  `nobuRF-femlarge`; copy them to such a folder to run them again. Absolute paths in `run_cli.sh`
  and `cli-log.txt` were made relative for this copy.
- `ooc-244k/`, `ooc-407k/`: runs A and B, made by `run_browser_ooc.cjs` (with `sample.ps1` for the RAM samples).
- `cli-407k/`: the CLI reference for run B, made by `run_cli_407k.sh`.
- `dips.cjs` prints the S11 dip of one or two Touchstone files and the largest difference between them.
- `ooc-244k-e1900fd/`, `ooc-244k-v2/`, `ooc-407k-v2/`, `ooc-244k-v3/`: the later runs. `start_run.ps1` starts a run with
  `sample_io.ps1` (disk and GPU samples in `io.log`); `io_summary.cjs` prints the averages per step (`io-summary.txt`).
- `ooc-595k/`, `io-summary-595k.txt`: run D.
- `cli-595k/`: the CLI reference for run D, made by `run_cli_595k.sh` (samples of free RAM, disk and GPU in `samples.log`).
- `ooc-595k-v2/`, `io-summary-595k-v2.txt`: run E.
- `ooc-847k/`, `io-summary-847k.txt`: run F. From this run on, `sample.ps1` also writes the Edge working set.
- `ooc-595k-v3/`, `io-summary-595k-v3.txt`: run G.
- `ooc-847k-v2/`, `io-summary-847k-v2.txt`: run H.
- `ooc-847k-v3/`, `io-summary-847k-v3.txt`: run H2.
