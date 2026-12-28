# ESP32 Thing: the finer meshes, listening as long as the antenna rings

Dec 25 2026. The laptop's first three levels read 2.801, 2.713 and 2.557 GHz at 0.267, 0.229 and 0.2 mm, so Live's
reading on this board moves about 9 % with the mesh and hasn't settled; "Why this board moves with the mesh" in
`../README.md` says why. This folder holds the one laptop session that should settle it: the two finest uniform meshes
the solver takes for this board, and the 0.2 mm level again, all three run as long as the antenna rings.

| Level | Cell | Grid | Cells | Step limit (25 ns) | GPU memory | Laptop time, est. | sha256 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| core8 | 0.2000 mm | 267 x 435 x 148 | 17,189,460 | 75,000 | 1.3 GB | 9 to 13 min | `a7462453...cbe3` |
| core10 | 0.1600 mm | 329 x 539 x 180 | 31,919,580 | 93,700 | 2.3 GB | 21 to 29 min | `32335be4...7abe` |
| core11 | 0.1455 mm | 361 x 592 x 197 | 42,101,264 | 103,100 | 3.0 GB | 31 to 43 min | `0e94a8e2...aa49` |

About 60 to 85 minutes for all three, plus about a minute and a half of meshing each.

**Why these.** Each is Live's own project for the board (`ownAntennaProject` with `coreCells`, the same code path as
`../core6` to `../core8`; Live's app still builds `aea65a55...` at 6 cells), with one change: the step limit. The
solver refuses more than 50 million cells, so 11 cells through the 1.6 mm core is the finest uniform mesh this board
takes; 12 cells is 54 million. A graded mesh, which would put fine cells only on the antenna and its feed, isn't an
option for a real board: the solver puts a mesh line on every straight copper edge, which for this board's pours is
1696 x 3295 lines across the board, 386 million cells. So the pair is 0.16 and 0.1455 mm, and core8 is run again so all
three listen equally long. The feed alone has nearly settled by then (`../feed-probe/`: its capacitance is 0.901 and 0.913
pF at the two and 0.880 pF at 0.1 mm, against 0.981 at 0.2 mm and 1.066 at 0.267 mm), so what still moves between
core10 and core11 is mostly the antenna's own strips.

**Step limit.** The 0.267 mm run reached 40 dB of decay at 50,000 steps, 22.2 ns. The time step follows the cell (0.33,
0.27 and 0.24 ps here), so 30,000 steps listened only 10 ns at 0.2 mm, and that run stopped 24 dB down. Each level here
may run 25 ns (`write_projects.ts --listen-ns 25`); the 40 dB energy stop ends it sooner where the ringing dies first,
and `summary.json` says which (`stoppedOnEnergy`).

**Memory.** E, H and their two coefficient arrays take 48 bytes a cell, the field-frame buffers 3,840 bytes per x-y
column, the CPML a little more (`src/engine/fdtd3d.ts`). The largest single buffer is 505 MB at core11, a field array.
`solve_gpu.ts` asks the adapter for its own binding and buffer limits, and stops with an error if the solve doesn't run
on the GPU. If core11 doesn't fit the card, core10 alone still gives a fourth point.

**Time.** From the earlier runs, 1.7 to 2.1 billion cell-steps a second on this laptop (core8: 17.2 million cells,
30,000 steps, 4 to 5 minutes). The lower figure in the table is the run stopping at 40 dB (about 22 ns), the higher one
running to its limit.

`rasterise-check.json` is the solver's own validation of each project, run in the cloud (parse, resolve, rasterise,
no solve): the grids above, and no warnings beyond the usual ones.

## Laptop commands

From a checkout of `claude/live-0.3.1-esp32thing-candidate` with `npm ci` done. Git Bash (or any bash):

    for n in 8 10 11; do
      node --import tsx --import ./src/node/register_raw_imports.mjs validation/live/esp32thing-candidate/solve_gpu.ts \
        validation/live/esp32thing-candidate/mesh-check/fine/core$n/project.json validation/live/esp32thing-candidate/mesh-check/fine/results/core$n
      npx tsx validation/live/board-search/match_network.ts --plan validation/live/esp32thing-candidate/mesh-check/fine/core$n/plan.json \
        validation/live/esp32thing-candidate/mesh-check/fine/results/core$n/sweep.csv > validation/live/esp32thing-candidate/mesh-check/fine/results/core$n/matching.json
    done

PowerShell (`Out-File -Encoding utf8`, because `>` there writes UTF-16):

    foreach ($n in 8,10,11) {
      node --import tsx --import ./src/node/register_raw_imports.mjs validation/live/esp32thing-candidate/solve_gpu.ts `
        validation/live/esp32thing-candidate/mesh-check/fine/core$n/project.json validation/live/esp32thing-candidate/mesh-check/fine/results/core$n
      npx tsx validation/live/board-search/match_network.ts --plan validation/live/esp32thing-candidate/mesh-check/fine/core$n/plan.json `
        validation/live/esp32thing-candidate/mesh-check/fine/results/core$n/sweep.csv | Out-File -Encoding utf8 validation/live/esp32thing-candidate/mesh-check/fine/results/core$n/matching.json
    }

Rebuild these projects and their cloud check (both deterministic):

    npx tsx validation/live/esp32thing-candidate/mesh-check/write_projects.ts --core-cells 8,10,11 --max-cells 50000000 --listen-ns 25 --out validation/live/esp32thing-candidate/mesh-check/fine
    NODE_OPTIONS=--max-old-space-size=12000 npx tsx validation/live/esp32thing-candidate/mesh-check/check_projects.ts validation/live/esp32thing-candidate/mesh-check/fine

Then commit `fine/results/` and, if they aren't pushed yet, the first runs' `../results/core6`, `core7`, `core8` and
`long-run` folders: their sweeps hold the impedance, which the reading of the trend needs.

## Reading the results

Read each level by its reactance zero crossings and the resistance there, not only by its best match. This antenna's
impedance sweeps from about 8 to 120 ohm between 2.7 and 3.1 GHz, so the best match is the point where that loop passes
nearest 50 ohm, and a small change to the loop slides that point a long way (the first three levels' best matches were
-8.9, -17.0 and -10.1 dB deep). The crossings move smoothly with the mesh.

- **Settled:** core10 and core11 within about 1 % of each other (0.03 GHz), with core8 at 25 ns on the same side. Live's
  0.267 mm reading is then high by the gap between core6 and core11, and that is the number for the release notes.
- **Still moving by more than 2 % from core10 to core11:** the uniform mesh can't settle this board under the solver's
  cell limit; quote Live's reading with the spread of all five levels as its uncertainty.
- **core8 at 25 ns far from 2.557 GHz:** the 30,000-step cut moved that reading, and the first three levels' trend is
  partly the cut, not the mesh.
