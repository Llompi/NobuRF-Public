# ESP32 Thing, finer meshes run as long as the antenna rings (laptop GPU, Dec 25 2026)

Copied from `validation/live/esp32thing-gpu/624efcf3/mesh-check/fine/` on branch `claude/live-0.3.1-esp32thing-gpu`: each
level's `summary.json`, `matching.json` and `sweep.csv`. The solve logs stay on that branch.

Projects from `claude/live-0.3.1-esp32thing-candidate` at 5e4ad5e3 (`mesh-check/fine/`), solved by `solve_gpu.ts` on the
GTX 1660 Ti (WebGPU, Dawn). All three stopped on the 40 dB energy stop, well inside the 25 ns step limit.

| Level | Cell | Cells | Steps (limit) | Decay | Time | Best match, bare vs 50 ohm | Reactance zero near it (R there) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| core8 | 0.2000 mm | 17.2 M | 64,200 (75,000) | 40.13 dB | 1,093 s | 2.538 GHz, -10.18 dB | 2.681 GHz (23 ohm) |
| core10 | 0.1600 mm | 31.9 M | 87,400 (93,700) | 40.05 dB | 2,639 s | 2.577 GHz, -12.44 dB | 2.667 GHz (24 ohm) |
| core11 | 0.1455 mm | 42.1 M | 97,000 (103,100) | 40.06 dB | 3,853 s | 2.557 GHz, -15.18 dB | 2.690 GHz (27 ohm) |

Reactance crossings are read from each `sweep.csv` by linear interpolation between the two points around Im Z = 0 in 2.2 to
3.2 GHz; the second one in each sweep is near 3.13 GHz (R 250 to 280 ohm), far from the match. core10 to core11 moves the
zero by 0.023 GHz (0.9 %), within the "about 1 %" the candidate README calls settled; core8 at 25 ns sits on the same
side (2.538 against 2.557 GHz for core11). The earlier 30,000-step levels are in `../core6`, `core7` and `core8`.
