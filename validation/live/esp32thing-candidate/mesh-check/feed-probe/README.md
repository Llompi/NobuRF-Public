# The ESP32 Thing's feed alone, at seven meshes

Dec 25 2026, in the cloud on NobuRF's CPU solver (the same rasteriser and update as Live's GPU path). Live's own
project for the board, cut to a 10 x 9 mm window round the feed, C8 to pad ANT: the board's front and back copper and
vias there, the window's corner on a line of the whole board's mesh so every edge lands where it does on the whole
board, 3 mm of air, port 1 at C8's pad 2 (Live's node at every level) and port 2 at Live's node at pad ANT on the
a619b4bd run. Past 11 cells through the core the whole board is over the solver's 50 million cells, so core12 and
core16 take the copper and vias of the 11-cell project and only the cell changes. Nothing here is Live's app path.

`summary.json` has, per level, the feed's capacitance at 2.0, 2.44 and 3.0 GHz seen at C8 with pad ANT open and at
pad ANT with C8 open, and its image impedance and electrical length from C8; `core<N>/s.json` the two-port S.

It answers one question: does the feed converge, and at what cell? Its capacitance at C8 at 2.44 GHz is 1.066, 0.989,
0.981, 0.901, 0.913, 0.901 and 0.880 pF at 0.267, 0.229, 0.2, 0.16, 0.1455, 0.133 and 0.1 mm: steps of up to 8 % down
to 0.16 mm, then 2.5 % at most. It can't say how far each step moves the antenna's
reading: `summarise.py`'s cut check puts the a619b4bd whole-board run (fed at pad ANT, `a619b4bd-sweep.csv` from
`origin/claude/live-0.3.1-esp32thing-gpu`; its project is Live's core6 project with only the port moved, checked by
building it at a619b4bd) back behind the cut feed, and reads 2.39 GHz where the whole board fed at C8 reads 2.80 GHz.
The antenna's ground currents run through the feed's ground, so the two don't meet at one node.

    npx tsx validation/live/esp32thing-candidate/mesh-check/feed-probe/write_feed_probe.ts 6,7,8,10,11,12,16
    cd validation/live/esp32thing-candidate/mesh-check/feed-probe
    for n in 6 7 8 10 11 12 16; do npx tsx solve_cpu.ts core$n; done     # 2 minutes (core6) to about an hour (core16) each
    python3 summarise.py
