# Held-out cases for the smarter-FEM experiments

`HELDOUT.json` lists 14 published, measured cases (11 Chang 1986 patches,
the Sheen 1990 patch, low-pass filter and branch-line coupler) with the
sha256 of each project file. They were frozen before any experiment ran and
before any driven FEM result existed for them.

Rules:

- Experiments are developed only on the development set named in the file.
- A held-out case is run once per finished method, after the method and all
  its options are fixed. Nothing is changed afterwards to improve a held-out
  number; a change means a new method, run again on every case.
- The project files, the reference values and this list do not change. A
  better reference becomes a new case beside the old one.
- Pass and fail rules per experiment are in
  `docs/research/fem-smart/PREREGISTRATION.md`, committed before any run.
