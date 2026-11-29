# Ladder rungs k=3, 4 and 6 (cloud, openEMS v0.37.0-87, Nov 22 04:02-04:42, 06:10-06:58 and 07:00-08:04 UTC)

Same script as results_v2 (circuit_openems.py, line-calibrated de-embedding), RES entries added per rung:
k3 = edge 0.2/3 mm, 12 substrate cells, lambda/30; k4 = edge 0.05 mm, 16 substrate cells, lambda/30.
Run with run_ladder.sh (first five) and run_ladder2.sh (coupler, filter and resonator k=4; transformers k=3) and run_ladder3.sh (transformers k=6 = edge 0.2/6 mm, 24 substrate cells, lambda/30). analyze_all_levels.txt is analyze.py over coarse (k=1), fine (k=2) and these.

| circuit | metric | k=1 | k=2 | k=3 | k=4 | k=6 |
|---|---|---|---|---|---|---|
| Chebyshev 5.7 | band midpoint GHz | 2.9061 | 2.9814 | 2.9821 | 2.9813 | 2.9780 |
| Binomial 5.6 | band midpoint GHz | 2.8069 | 2.9568 | 2.9864 | 2.9864 | 2.9851 |
| Branch-line 7.5 | S11 null GHz | 3.2501 | 3.2451 | 3.2439 | 3.2434 | |
| Branch-line 7.5 | S41 null GHz | 3.2395 | 3.2398 | 3.2385 | 3.2366 | |
| Stepped LPF 8.6 | -3 dB |S21| GHz | 2.1447 | 2.1172 | 2.1068 | 2.1028 | |
| Resonator 6.3 | S21 peak GHz | 4.4974 | 4.5242 | 4.5304 | 4.5335 | |

These are analyze.py's readings, not the graded values: openems_grades.py grades the exam's own
read-off (../exam_readoff.py). It agrees with analyze.py to 0.35 MHz except the Chebyshev at k=1
(2.8296 GHz), where |Gamma| rises above 0.1 inside the band.
