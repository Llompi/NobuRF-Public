# ESP32 Thing fields for the emissions graphics

Dec 25 2026. `export_fields.ts` saves what the graphics lab's `final-field-needs.md` (release-031/real-board/work-thing/
radio-study) asks for from Live's solve of the ESP32 Thing, using only what Live's engine already has:

| Asked for | What the script writes |
| --- | --- |
| Complex Ex, Ey, Ez at 2.44 GHz, board plus 60 mm of air, 1 mm | `field_2g44.npz`: `Ex`, `Ey`, `Ez` complex64 on x -60..85, y -55..125, z -55..55 board mm at 1 mm (146 x 181 x 111, about 70 MB), axes `x_mm`, `y_mm`, `z_mm` |
| Also at the best-match frequency | `--best`: a second solve at the deepest S11 of the first (bare, against the port's 50 ohm), `field_<f>.npz` |
| Copper mask | `copper_top`, `copper_bottom` (x, y) from the project's copper shapes, `z_top_mm`, `z_bottom_mm`, and `copper` (3D) with each layer on its nearest output plane; vias left out |
| Far field, both polarisations, 2 degree steps, normalised, phase centre | `farfield_<f>.npz`: `theta_deg` 0..180, `phi_deg` 0..360, `power`, `power_theta`, `power_phi` (peak 1), `centre_mm` |
| Context | `context.json`: project hash and commit, grid and cell, CPML, steps and whether the run rang down, port, normalisation, the case (not in the solve), the field's checks |

The names and axes follow the study's stand-in (`field_2g44.npz`, `farfield_2g44.npz`) so the drafts can swap files.

## How the field is made

- **The solve** is Live's project as the app builds it, rasterised and run by the same engine (Fdtd3D on the GPU through
  Dawn; `--cpu` for the CPU reference), with two monitors the app has but keeps small turned up: the whole-grid DFT
  (`src/engine/volume_dft.ts`) and the Huygens box DFT (`src/engine/huygens_box.ts`), at the frequencies asked for.
- **Inside the Huygens box** (the solve's own air, about 12 mm round the board) E is the solver's field, each Yee
  component interpolated to the point.
- **Outside the box**, where the solve has no air, E is radiated by the box's equivalent currents with the full
  free-space Green's function (`radiatedField` in `src/engine/near_field.ts`, what Live's near-field scans and 3 m / 10 m
  fields use). Points far from the box use the currents summed over blocks of patches no wider than a quarter of the
  distance (`--merge-ratio 4`), which is what makes 2.8 million points affordable.
- **Two checks go in `context.json`** for each frequency: the box currents against the solver's own field one cell
  outside the box (where both hold), and the merged blocks against the unmerged currents on sample points of each level.
- **Units:** V/m peak for a 1 V peak sinusoid behind the port's 50 ohm, `exp(+j w t)`: instantaneous E is
  `Re(E exp(j 2 pi f t))`. `accepted_power_W` is in the context, so E / sqrt(accepted_power_W) is per square-root watt.
  The largest values sit at the port and on copper edges; normalise on air away from copper, as the stand-in did.
- **The case is not in the solve**: Live's own-antenna project is the board alone.

## The laptop run

From a checkout of `claude/live-0.3.1-esp32thing-candidate` with `npm ci` done, on Live's 0.267 mm project:

    node --import tsx --import ./src/node/register_raw_imports.mjs validation/live/esp32thing-candidate/fields/export_fields.ts \
      validation/live/esp32thing-candidate/624efcf3/project.json --out validation/live/esp32thing-candidate/fields/out/624efcf3 --ghz 2.44 --best

(PowerShell: the same on one line, or with a backtick instead of the backslash.) It needs `plan.json` beside the
project for the board frame, which is there. The output folder is git-ignored; copy it to the graphics lab as
`radio-study/live-031-624efcf3/`, not into `radio-study/` itself, where the stand-in's `field_2g44.npz` would be
overwritten.

What it costs, per frequency:

- **The solve:** the 85 s GPU run plus one whole-grid DFT pass per step; it needs about 0.8 GB of GPU memory more than a
  plain solve (the DFT and its read-back, 380 MB each, at one frequency).
- **The field outside the box, on the CPU:** about 1.2e10 point-source pairs at 1 mm. The cloud's cores ran about
  0.63 million pairs a second each, so on a 16-thread laptop that is roughly 20 minutes per frequency (two frequencies
  with `--best`). The script prints how many pairs it has and an estimate after each level. `--spacing 2` (which the
  needs allow) is about 1.5e9 pairs, a few minutes, for a first look.
- Memory on the Node side: about 2 GB.

Other frequencies: `--ghz 2.44,2.6` records both in one solve (twice the DFT memory), for example the matched best
frequency from `match_network.ts` once the mesh check settles it.

## The cloud test

On the same board at 2 cells through the core (0.8 mm, 488,000 cells; `../mesh-check/write_projects.ts --core-cells 2
--out /tmp/thing-coarse`), CPU, 2 mm output, 4 threads, `--ghz 2.44 --best`, 21 minutes in all:

- Both solves rang down to the 40 dB stop (4500 steps, about 6 minutes each); `--best` took the deepest S11 (the band's
  edge, 3.416 GHz, on this mesh) and solved again.
- The box currents against the solver's own field one cell outside the box, 486 points: median 2.2 % (2.44 GHz) and
  2.5 % (3.416 GHz), largest 5.3 % and 6.7 %. The two routes to the field meet.
- Merged blocks against the unmerged currents: largest 0.3 % to 3.1 % over the levels (2 x 2 to 16 x 16 blocks).
- Far field: the integral over the sphere is 1.008 and 0.995 of the box's flux.
- The 3.416 GHz field from its own solve matches the same frequency recorded beside 2.44 GHz in one solve to 2e-5.
- Radiating took 0.63 million point-source pairs a second per thread, the rate the laptop estimate above uses.
- With 2 mm spacing on the default region the output planes fall on odd millimetres, so the copper shows on z = 1 and
  z = -1; at 1 mm they are z = 0 and z = -2.

That mesh is far too coarse to say anything about the antenna (it reads about 1 - j61 ohm at 2.44 GHz, its best match
is the band's edge and its radiation efficiency comes out at 0.2 %); it shows the files come out complete and the two
ways of getting the field agree.
