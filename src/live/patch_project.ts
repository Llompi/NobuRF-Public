/**
 * The NobuRF project file for a Live patch, so the real solver can check the
 * estimate. Same template as the graded Chang 1986 benchmarks
 * (examples/benchmarks/graded/chang1986-*.json): PEC patch and ground, one
 * lumped probe port, PML on every side, a graded mesh. The resonant length L
 * runs along the board's y, the probe near y = -L/2.
 */
import type { PatchGeometry } from './patch_estimate';

const C_MM_GHZ = 299.792458;
const mm = (x: number) => `${Number(x.toFixed(4))} mm`;

export function patchProject(g: PatchGeometry, estimateGHz: number, name = 'noburf-live-patch'): object {
  const fMin = Number((estimateGHz * 0.75).toFixed(3));
  const fMax = Number((estimateGHz * 1.25).toFixed(3));
  const lambda0 = C_MM_GHZ / fMax;
  // A quarter wavelength of copper ground around the patch at the band's top, at least 6 h.
  const margin = Math.max(6 * g.hMm, lambda0 / 4);
  const boardW = g.wMm + 2 * margin;
  const boardL = g.lMm + 2 * margin;
  // Coarse cell: a twentieth of the shortest wavelength in the substrate, at most 2 mm; edges graded down.
  const cell = Math.min(2, lambda0 / Math.sqrt(g.epsR) / 20);
  const edgeCell = Math.min(0.4, g.hMm / 4, cell / 2);
  const box = (w: string, l: string) => [
    [`0 mm - ${w} / 2`, `0 mm - ${l} / 2`], [`0 mm + ${w} / 2`, `0 mm - ${l} / 2`],
    [`0 mm + ${w} / 2`, `0 mm + ${l} / 2`], [`0 mm - ${w} / 2`, `0 mm + ${l} / 2`],
  ];
  const pml = { type: 'pml', cells: 8 };
  return {
    noburf_project: 1,
    name,
    variables: {
      patch_w: { value: mm(g.wMm) },
      patch_l: { value: mm(g.lMm) },
      board_w: { value: mm(boardW), locked: true },
      board_l: { value: mm(boardL), locked: true },
    },
    materials: { substrate: { eps_r: g.epsR, tan_delta: g.tanDelta } },
    stackup: [
      { type: 'copper', name: 'gnd', material: 'pec' },
      { type: 'dielectric', name: 'core', material: 'substrate', thickness: mm(g.hMm) },
      { type: 'copper', name: 'top', material: 'pec' },
    ],
    board: { outline: box('board_w', 'board_l') },
    geometry: {
      gnd: [{ id: 'ground', op: 'add', polygon: box('board_w', 'board_l') }],
      top: [{ id: 'patch', op: 'add', polygon: box('patch_w', 'patch_l') }],
    },
    ports: [{
      id: 'feed', x: mm(g.feedYMm), y: `-patch_l / 2 + ${mm(g.feedXMm)}`,
      between: ['gnd', 'top'], reference_impedance_ohm: 50,
    }],
    boundaries: { x_min: pml, x_max: pml, y_min: pml, y_max: pml, z_min: pml, z_max: pml },
    mesh: {
      cell: mm(cell),
      air_margin_cells: { xy: 4, below: 3, above: 15 },
      graded: { edge_cell: mm(edgeCell), dielectric_cells: 6, max_growth: 1.3 },
    },
    analysis: { f_min_ghz: fMin, f_max_ghz: fMax, n_freq: 201, loss_reference_ghz: Number(estimateGHz.toFixed(3)), stop: { energy_decay_db: 50, max_steps: 40000 } },
    outputs: { zin_at_ghz: [Number(estimateGHz.toFixed(3))] },
  };
}
