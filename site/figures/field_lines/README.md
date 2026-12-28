# Field lines for the homepage background

`site/assets/field-lines.<hash>.js` draws the electric field lines of a half-wave dipole behind the homepage's headline.

1. `npx tsx site/figures/field_lines/solve_dipole_field_lines.ts <dir>` solves `dipole.json` on the CPU (about 8 minutes on one core) and writes the field on the plane that holds the dipole.
2. `node site/figures/field_lines/build_table.mjs <dir>` reduces it to the table inside that file, renames it to match its content and prints how closely the lines follow the solved field. Last run: 95 % of 9,816 points within 0.3 degrees.

Computed: the shape and motion of the lines. Styled: their speed, size on the page, color and fade.

The file name carries the content's hash because `/assets/` files can be four hours stale (docs/hosting.md). After any edit, rename the file and its import in `site/index.html`; `tests/site_layout.test.ts` gives the new name.
