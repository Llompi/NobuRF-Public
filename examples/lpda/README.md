# Printed log-periodic antenna for EMC testing (Abdulhameed and Kubík 2022)

`abdulhameed2022-lpda.json` rebuilds the printed log-periodic biconical dipole array of

> A. A. Abdulhameed and Z. Kubík, "Design a Compact Printed Log-Periodic Biconical Dipole Array
> Antenna for EMC Measurements", *Electronics* 11(18):2877, 2022.
> https://doi.org/10.3390/electronics11182877 (open access, CC BY)

It is a 170 × 160 mm FR-4 board with 12 bow-tie dipoles on a balanced boom, built and measured
by the authors from 0.5 to 6.5 GHz: return loss, realized gain, E- and H-plane patterns and
antenna factor.

```bash
python3 examples/lpda/build_abdulhameed2022.py        # writes the project file
npm run noburf -- solve examples/lpda/abdulhameed2022-lpda.json
```

In the workbench it is under Examples as `lpda/abdulhameed2022-lpda.json`.

## What comes from the paper

- Substrate: FR-4, εr 4.3, tan δ 0.025, 1.58 mm core, 35 µm copper on both sides (text and Figure 10b).
- Board: 170 × 160 mm (text).
- Boom: 3.5 mm wide on the top copper, 5 mm on the bottom (text, Section 4).
- Dipoles: Table 1. Arm length L from the boom's edge, width W, taper length d from the neck to W,
  and spacing R from each dipole to the next. Dipole 12, the "extra dipole" beside the feed, is a
  plain 10 × 5 mm rectangle.
- Balanced feed at the narrow end (text: "the 50 Ω impedance point is usually located near the
  narrow tip").

## What the paper leaves out, and what this model assumes

Read off Figure 10a, not given as numbers. None was changed to move a result toward the measurement.

- The neck, where each arm meets the boom, is 3 mm wide.
- Dipole 1's center sits 6.5 mm from the bottom edge. Table 1's spacings add up to 160.7 mm, so the
  twelve dipoles fill 169.7 of the board's 170 mm and leave almost no choice: dipole 12 ends 0.3 mm
  from the top edge. The drawing shows a few millimeters below dipole 1, so it may not be to scale.
- Taper length d is taken from the neck to the full width W. The drawing seems to show the tapers
  longer than Table 1 gives, by several millimeters on six dipoles. A solve with the drawn lengths
  (validation/lpda/drawn-tapers) closes most of the S11 gaps but leaves the high-band beam as it is, so the
  example keeps Table 1.
- The port sits on the boom 1 mm from the top edge, between the bottom and top copper. The paper's
  prototype is fed by a coax cable soldered to the boom; this model uses a lumped 50 Ω port in its place.
- Each dipole, the extra one too, has one arm on each copper layer, on opposite sides of the boom.

## Reference data

- `measured-s11-abdulhameed2022.csv`: measured and CST-simulated |S11| traced from Figure 12b (±1 dB).
- `measured-gain-abdulhameed2022.csv`: measured realized gain read off Figure 18 (±0.1 dBi).
- From the text: measured S11 below −10 dB over 0.55 to 6 GHz; realized gain 4.6 to 7 dBi; main beam
  toward the narrow end; antenna factor 24 to 41 dB/m.
