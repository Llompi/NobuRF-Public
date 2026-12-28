# ESP32 Thing at Live's mesh, run past the step limit

The app's run at a28858f4 (and the a619b4bd run before it) stopped at Live's 30,000-step limit before the ringing died
down to 40 dB. This project is the app's project (`../../624efcf3/project.json`, sha256 `aea65a55...f082`) with one
change: `analysis.stop.max_steps` 30000 -> 90000. Everything else, mesh, port, copper and frequencies, is the same, so
the two sweeps differ only by how long the solve listened. It checks whether the cut changes where the match lands; it
changes nothing in Live.

sha256: `c3819b0641848caea4816af1b210a55f1cd49281c716c88558e4e86da7c6009c`

    node --import tsx --import ./src/node/register_raw_imports.mjs validation/live/esp32thing-candidate/solve_gpu.ts validation/live/esp32thing-candidate/mesh-check/long-run/project.json validation/live/esp32thing-candidate/mesh-check/results/long-run
    npx tsx validation/live/board-search/match_network.ts --plan validation/live/esp32thing-candidate/mesh-check/core6/plan.json validation/live/esp32thing-candidate/mesh-check/results/long-run/sweep.csv > validation/live/esp32thing-candidate/mesh-check/results/long-run/matching.json

About 3x the 30,000-step run's time at most; it stops early once the ringing is down 40 dB (`stoppedOnEnergy` in
summary.json says which).
