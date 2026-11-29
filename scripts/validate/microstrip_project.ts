/**
 * The microstrip test boards of the validation scripts: top copper over a
 * full ground on one substrate, a lumped port with a de-embedded feed at
 * each end of the traces.
 */
import type { ScatteringResult } from '../../src/engine/port_dft';
import { deembedProject, type KitSolver } from '../../src/project/deembed_kit';
import { parseProject, type CopperLayer, type Project } from '../../src/project/schema';
import { solveProjectText } from '../noburf';

export type Rect = [x0: number, y0: number, x1: number, y1: number];
const mm = (v: number) => `${v.toFixed(4)} mm`;
const polygon = ([x0, y0, x1, y1]: Rect) => [[mm(x0), mm(y0)], [mm(x1), mm(y0)], [mm(x1), mm(y1)], [mm(x0), mm(y1)]];

/** The layout of build.py's microstrip_project; `top` and `ground` override the copper layers' fields. */
export function microstrip(
  name: string, sub: { epsR: number; hMm: number }, traces: Rect[], feedMm: number, band: [number, number, number],
  mesh: { cell: number; edge: number; dielectricCells: number }, top: Partial<CopperLayer> = {}, ground: Partial<CopperLayer> = {},
): Project {
  const xs = traces.flatMap((r) => [r[0], r[2]]);
  const ys = traces.flatMap((r) => [r[1], r[3]]);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const outline: Rect = [x0 - 2, Math.min(...ys) - 6, x1 + 2, Math.max(...ys) + 6];
  return parseProject({
    noburf_project: 1,
    name,
    variables: {},
    materials: { substrate: { eps_r: sub.epsR, tan_delta: 0 } },
    stackup: [
      { type: 'copper', name: 'gnd', material: 'pec', ...ground },
      { type: 'dielectric', name: 'core', material: 'substrate', thickness: mm(sub.hMm) },
      { type: 'copper', name: 'top', material: 'pec', ...top },
    ],
    board: { outline: polygon(outline) },
    geometry: { gnd: [{ id: 'ground', op: 'add', polygon: polygon(outline) }], top: traces.map((r, n) => ({ id: `trace${n + 1}`, op: 'add', polygon: polygon(r) })) },
    ports: [
      { id: 'p1', x: mm(x0), y: mm(0), between: ['gnd', 'top'], reference_impedance_ohm: 50, deembed: { length: mm(feedMm) } },
      { id: 'p2', x: mm(x1), y: mm(0), between: ['gnd', 'top'], reference_impedance_ohm: 50, deembed: { length: mm(feedMm) } },
    ],
    boundaries: Object.fromEntries(['x_min', 'x_max', 'y_min', 'y_max', 'z_min', 'z_max'].map((f) => [f, { type: 'pml', cells: 8 }])),
    mesh: { cell: mm(mesh.cell), air_margin_cells: { xy: 4, below: 3, above: 12 }, graded: { edge_cell: mm(mesh.edge), dielectric_cells: mesh.dielectricCells, max_growth: 1.3 } },
    analysis: { f_min_ghz: band[0], f_max_ghz: band[1], n_freq: band[2], loss_reference_ghz: (band[0] + band[1]) / 2, stop: { energy_decay_db: 50, max_steps: 60000 } },
    outputs: { zin_at_ghz: [] },
  });
}

/**
 * Solves a project the way `noburf solve` does and de-embeds its ports with
 * the kit NobuRF builds; kits of the same structure are solved once.
 */
export function deembeddedSolver(useGpu: boolean) {
  const kitCache = new Map<string, Promise<ScatteringResult>>();
  const solveKit: KitSolver = (kit) => {
    const key = JSON.stringify({ ...kit, name: '' });
    if (!kitCache.has(key)) kitCache.set(key, solveProjectText(JSON.stringify(kit), kit.name, useGpu, true).then((r) => r.scattering!));
    return kitCache.get(key)!;
  };
  return async (project: Project) => {
    const solved = await solveProjectText(JSON.stringify(project), project.name, useGpu, true);
    const raw = solved.scattering!;
    const done = await deembedProject(project, raw, solveKit, (line) => console.log(line));
    done.warnings.forEach((w) => console.warn(`warning: ${w}`));
    return { raw, s: done.s, ports: done.ports, warnings: [...solved.warnings, ...done.warnings], steps: solved.steps };
  };
}
