# ESP32 Thing mesh convergence: the same project at finer cells

Dec 25 2026. Another thread's own check solver read the SparkFun ESP32 Thing at 2.68 GHz on a coarse mesh and 2.81 GHz
on a finer one. This folder holds Live's own project for the board at three uniform cell sizes, for one laptop GPU run
that says how far Live's 0.267 mm reading is from converged.

Each level is built by Live's `ownAntennaProject` with its new `coreCells` argument (cells through the 1.6 mm core;
Live's app never passes it and still builds `aea65a55...` at 6 cells). Everything else is the same code path: board
file, port rule (C8's pad 2 on TRACE_ANT, nearest node the solver takes), whole-board window, air a tenth of a
wavelength deep, 8-cell CPML, 1.464 to 3.416 GHz, 40 dB energy stop, 30000 steps at most.

| Level | Cell | Grid | Cells | Port node (mm) | From the app's node | sha256 |
| --- | --- | --- | --- | --- | --- | --- |
| core6 (the app's) | 0.2667 mm | 206 x 331 x 116 | 7,909,576 | (12.8016, 47.2059) | 0 | `aea65a55...f082` |
| core7 | 0.2286 mm | 236 x 382 x 131 | 11,809,912 | (12.8016, 47.0916) | 0.114 mm | `4635aa91...44d4` |
| core8 | 0.2000 mm | 267 x 435 x 148 | 17,189,460 | (13.0000, 47.2000) | 0.199 mm | `9ce9a4a0...73c4` |

`levels.json` has the full hashes; `core<N>/plan.json` has the notes, the window and the `matching` plan
`match_network.ts --plan` reads. `rasterise-check.json` is the solver's own validation of each project, run in the cloud
(parse, resolve, rasterise, no solve): each grid is the cell count above; the only warnings are the usual ones (each via
is one grid column, a uniform mesh puts copper edges up to a cell out), 136 to 167 of them.

Read the levels with three things in mind:

- **The port node moves with the mesh.** The port goes on the nearest node to C8's pad that copper spans on both
  layers, so it lands 0.10, 0.15 and 0.10 mm from the pad's center at the three levels, and core8's is 0.2 mm from the
  app's. That is a tenth or two of a millimetre of feed line in or out of the solved antenna. By length alone that
  is well under 1 %, much less than a shift like 2.68 to 2.81 GHz (5 %), but it is not zero.
- **Vias and copper edges snap per mesh too:** each via is the grid column nearest its center (212 at every level), and
  copper edges act up to a cell outside where they are drawn, so finer cells also mean slightly narrower copper.
- **The step limit is 30000 steps at every level**, which is 13.3 ns at 0.267 mm, 11.4 ns at 0.229 mm and 10.0 ns at
  0.2 mm (the time step follows the cell). `summary.json` says whether each run rang down to the 40 dB stop; if a finer
  level hits the limit instead, its reading is cut short and the comparison is weaker.

## What the laptop runs

From a checkout of `claude/live-0.3.1-esp32thing-candidate` with `npm ci` done (the `webgpu` package, an optional
dependency, brings Dawn). `solve_gpu.ts` runs the function Live's solve worker runs (`solveWorkbenchProject`, mesh check
off) on the GPU through Dawn instead of Chrome: same WGSL, same project text, and it stops with an error if the solve
didn't run on the GPU. About 85 s at core6; by cells and steps, an estimated 2 to 3 minutes at core7 and 4 to 5 at core8.
core8 should need 1 to 2 GB of GPU memory.

Git Bash (or any bash):

    for n in 6 7 8; do
      node --import tsx --import ./src/node/register_raw_imports.mjs validation/live/esp32thing-candidate/solve_gpu.ts \
        validation/live/esp32thing-candidate/mesh-check/core$n/project.json validation/live/esp32thing-candidate/mesh-check/results/core$n
      npx tsx validation/live/board-search/match_network.ts --plan validation/live/esp32thing-candidate/mesh-check/core$n/plan.json \
        validation/live/esp32thing-candidate/mesh-check/results/core$n/sweep.csv > validation/live/esp32thing-candidate/mesh-check/results/core$n/matching.json
    done

PowerShell (`Out-File -Encoding utf8`, because `>` there writes UTF-16):

    foreach ($n in 6,7,8) {
      node --import tsx --import ./src/node/register_raw_imports.mjs validation/live/esp32thing-candidate/solve_gpu.ts `
        validation/live/esp32thing-candidate/mesh-check/core$n/project.json validation/live/esp32thing-candidate/mesh-check/results/core$n
      npx tsx validation/live/board-search/match_network.ts --plan validation/live/esp32thing-candidate/mesh-check/core$n/plan.json `
        validation/live/esp32thing-candidate/mesh-check/results/core$n/sweep.csv | Out-File -Encoding utf8 validation/live/esp32thing-candidate/mesh-check/results/core$n/matching.json
    }

Each `results/core<N>/` gets `sweep.csv` (`f_GHz,Z_re_ohm,Z_im_ohm,S11_dB`), `summary.json` (project hash, adapter,
seconds, steps, whether it rang down, the deepest S11 against 50 ohm), `solve-log.txt` and `matching.json`. They are
small; commit them. core6 here should match the app's own 0.267 mm GPU run (`../624efcf3/README.md`) to within GPU
rounding: if it doesn't, the Dawn route differs from Chrome's and the finer levels need the app route instead.

If Dawn can't open the GPU on the laptop, the app route does the same solve: the workbench (`npm run dev:web`, then
`/workbench.html` in Chrome on the NVIDIA GPU) opens a project file, solves it in the same worker with the same
`solveWorkbenchProject` (`src/workbench/solve_worker.ts`), and its Export menu writes Touchstone and CSV. Keep Mesh
check off, as Live does.

Rebuild the projects and the cloud check (both deterministic):

    npx tsx validation/live/esp32thing-candidate/mesh-check/write_projects.ts
    NODE_OPTIONS=--max-old-space-size=12000 npx tsx validation/live/esp32thing-candidate/mesh-check/check_projects.ts
    npx tsx validation/live/esp32thing-candidate/mesh-check/feature_check.ts --compare     # feature-check.json, about 3 minutes

## Why this board moves with the mesh

The laptop read 2.801, 2.713 and 2.557 GHz at 0.267, 0.229 and 0.2 mm (best match against 50 ohm, port at C8, 30,000
steps; 0.267 mm run to 90,000 steps: 2.800 GHz). Dec 25 2026, from the cloud, with the solver's own rasteriser and its
CPU solver; nothing here changes Live.

**The cause: the antenna and its feed are drawn finer than the mesh, and each mesh lands on them differently.**

- **The feed is a grounded coplanar line with 0.2 mm gaps.** From C8's pad (where the port is) to pad ANT, 4.7 mm of
  0.76 mm track, L2's empty pad and C8's pad run 0.20 to 0.25 mm from the front ground pour on both sides (median
  0.22 mm, wider only at bends). That is 0.76, 0.88 and 1.01 cells at the three meshes. At 0.267 mm, 8 of the 32 gap
  cross-sections (along L2's 1.1 mm pad) hold no mesh line at all; at 0.229 and 0.2 mm each holds one.
  (`feature-check.json`, `feature_check.ts`.)
- **That feed, solved alone, comes close to settled only at about 0.16 mm.** `feed-probe/` cuts Live's own project
  to the feed (10 x 9 mm of the board's copper and vias round it, on the whole board's mesh lines) and solves it on
  the CPU as a two-port, C8 to pad ANT. Its capacitance seen at C8 at 2.44 GHz, with pad ANT open:

  | Cell | 0.267 | 0.229 | 0.2 | 0.16 | 0.1455 | 0.133 | 0.1 mm |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | C at C8, pF | 1.066 | 0.989 | 0.981 | 0.901 | 0.913 | 0.901 | 0.880 |

  It falls in steps (-7.2 %, -0.8 %, -8.2 %) as the gaps go from under a cell to over one; from 0.16 mm on it moves
  2.5 % at most. At 0.267 mm Live reads the feed's capacitance about 20 % high. The port sees the antenna through this
  line, and putting the line in series moved the reading 0.29 GHz (3.09 GHz fed at pad ANT, 2.80 GHz fed at C8, both
  at 0.267 mm), so an error of this size in it can move the reading by tens of MHz or more; how much, the cut can't
  say (below).
- **The antenna's own strips move in uneven steps too.** Mesh lines inside each feature (`feature-check.json`):

  | Feature (drawn) | 0.267 mm | 0.229 mm | 0.2 mm |
  | --- | --- | --- | --- |
  | Feed stub, 0.463 mm wide | 1 line | 2 | 3 (the last 0.007 mm inside its edge) |
  | Long arm, 1.213 mm | 4 | 6 | 6 |
  | Ground bar, 1.293 mm | 5 | 5 | 7 |
  | Gap stub to ground tab, 0.447 mm | 2 | 2 | 2 |
  | Gap ground bar to feed band, 0.657 mm | 2 | 3 | 3 |

  Every strip is 2 to 6 cells wide, so which lines fall inside it changes its width as the solver sees it by up to
  a cell, and not in order of cell size: the arm has as many lines at 0.229 as at 0.2 mm, the stub gains one at
  0.2 mm. The uniform mesh's copper edges also act about 0.35 cell outside where they're drawn (the solver's own
  warning) where an edge falls on a mesh line: 0.09 mm at 0.267 mm, beside gaps of 0.2 mm.
- **The reading is a sensitive number on this antenna.** Fed at pad ANT, the impedance sweeps from about 8 to 120 ohm
  between 2.6 and 3.2 GHz (`feed-probe/a619b4bd-sweep.csv`), and the best match is where that loop passes nearest
  50 ohm; the three levels' best matches were -8.9, -17.0 and -10.1 dB deep, so the loop passed 50 ohm at quite
  different distances, and a small change to it slides the best-match frequency a long way.
- **The 0.2 mm run was also cut shorter**: 30,000 steps is 13.3 ns at 0.267 mm but 10 ns at 0.2 mm (the time step
  follows the cell), and it stopped 24 dB down instead of 29. At 0.267 mm the cut didn't matter (2.801 against 2.800 GHz
  at 40 dB); at 0.2 mm it isn't known. `fine/` runs it again to 25 ns.

**Not a reading bug.** At every level the port lands on C8's pad 2 (0.10, 0.15 and 0.10 mm from its centre), with all
four copper edges round its node PEC on both layers; its move between levels (up to 0.2 mm) is the nearest-node rule.
No gap closes: every edge inside every gap above is bare at every level (a partly covered edge is never made PEC). All
52 vias round the antenna and feed (y above 43 mm) land on PEC copper on both layers and move at most 0.18 mm,
including the two that tie pads GND and GND2 to the back. Nothing here needs a fix in Live's solver or project.

**Why other boards looked settled.** The mesh checks so far were on plain boards
(an earlier plain-board check, its two finest meshes 0.4 % apart), with no copper this close. Of the real
boards, the ESP8266 Thing Dev's feed (port at C7, 5.6 mm) has 0.26 to 0.31 mm clearances, every one with a mesh line
in it at 0.267 mm; the nRF52832 breakout's port is at L1 with 0.25 to 0.31 mm clearances (the scan read only two
cross-sections of its feed). Neither was run at a second mesh, so "0.267 mm is enough" holds for plain geometry, not
yet for 0.2 mm coplanar feeds.

**What isn't settled.** How much of each step is the feed and how much the antenna's strips: the feed can't be cut from
the antenna to predict the whole board's reading. The check (the a619b4bd run fed at pad ANT, less the cut feed, put
back behind the cut feed's two-port) gives 2.39 GHz against the 2.80 GHz the whole board reads fed at C8: the
antenna's ground currents run through the feed's ground, so the two don't meet at one node. And whether the 0.2 mm
reading moved because of its 10 ns cut. `fine/` settles both as far as a uniform mesh can: see its README.
