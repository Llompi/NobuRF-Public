# SparkFun ESP32 Thing on the 0.3.1 candidate: inputs for the laptop GPU run

Dec 25 2026. Branch `claude/live-0.3.1-esp32thing-candidate`. The project here is built by commit `624efcf3`, which
puts together the ESP32 Thing file with its ground off the antenna (431b105a), the whole board's ground and the port on
a node the solver takes (a619b4bd, with 83c53bd2 and 285aa402 on top), and the feed walk to the first fitted series
part (7d1ab944). Later commits on the branch only add files in this folder, so any build of the branch writes the same
project.

| | |
| --- | --- |
| Board file | `tests/fixtures/live/boards/real/sparkfun-esp32-thing.kicad_pcb.gz` (the 431b105a file, same blob as the a619b4bd run) |
| Project | `project.json`, exactly the text Live posts to its solve worker; sha256 `aea65a559f0a6717c59100fff086a0da120152a9ac2fce2d27b8407213f2f082` |
| Cells | 7,909,576 (206 x 331 x 116, 0.267 mm), the same grid as the a619b4bd run; the whole board, 25 x 59 mm |
| Port | C8's pad 2 on TRACE_ANT, the antenna side of C8 (5.6 pF in series): mesh node (12.8016, 47.2059) mm, 0.10 mm from the pad's center (12.9032, 47.2050) |
| Old port (a619b4bd, 285aa402) | pad ANT, node (11.2014, 51.4731) mm: the new port is 4.56 mm from it, and the line between them is now solved in series |
| After the solve | C8 in series, read against the ESP32's 25 + j0 ohm (Espressif ESP32 Hardware Design Guidelines v1.9, 1.3.6); L1, L2 not fitted |

`plan.json` holds the port's place, the notes Live shows, the cell count and the `matching` plan that
`match_network.ts --plan` reads. `../write_inputs.ts` writes both files.

## What the laptop runs

Output folder: validation/live/esp32thing-gpu/624efcf3/ on `claude/live-0.3.1-esp32thing-gpu` (made by the run), as before
(`sweep.csv`, `summary.json`, `solve-log.txt`, `radio-view.png`, and `matching.json` from step 2).

**1. The bare number: Live's own GPU solve against 50 ohm.** Exactly as the a619b4bd run: check out this branch, build
Live unchanged (`npm run build`), open it in Chrome on the NVIDIA GPU, drop the board file above, Radio lens, "Is the
antenna in band?", "Solve E1, your antenna", with the same `Worker` wrapper reading the worker's messages for the
complex impedance. Two checks before trusting the run:

- the `projectText` the page posts to the solve worker hashes (sha256) to `aea65a55...f082` above;
- the panel's notes say "Fed at C8's pad on TRACE_ANT, the antenna side of C8 (5.6pF) ...".

Write `sweep.csv` with the header `f_GHz,Z_re_ohm,Z_im_ohm,S11_dB`, as before. The panel's verdict is the bare reading
against 50 ohm.

**2. The matching step**, from this branch's checkout (the GPU branch has no CSV reading in `match_network.ts`):

    npx tsx validation/live/board-search/match_network.ts --plan validation/live/esp32thing-candidate/624efcf3/plan.json <gpu checkout>/validation/live/esp32thing-gpu/624efcf3/sweep.csv > <gpu checkout>/validation/live/esp32thing-gpu/624efcf3/matching.json

It gives three readings over the sweep: bare against 50 ohm (should equal step 1), bare against the chip's 25 ohm, and
with C8 put on, against 25 ohm.

## The Olimex rerun

This branch also asked for a rerun of the Olimex ESP32-DevKit-LiPo U5 stand-in (a textbook antenna in a module's end,
marked by hand). The run was made (commit f41b6632; best match 2.93 GHz, out of band), and the stand-in, its script,
its record and its test were removed from Live on Dec 25.
