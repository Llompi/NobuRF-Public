/**
 * Perfectly matched layer for the eigenmode solver: complex coordinate
 * stretching (Chew and Weedon 1994), which on a rectilinear mesh is a
 * diagonal anisotropic material (Sacks et al. 1995):
 *   eps -> eps Lambda,  nu -> nu Lambda^{-1},
 *   Lambda = diag(s_y s_z / s_x, s_x s_z / s_y, s_x s_y / s_z).
 * With e^{jwt}, s = 1 - j alpha (alpha >= 0) makes an outgoing e^{-jkx}
 * decay as e^{-k alpha x} inside the layer. The stretch here does not depend
 * on frequency (no 1/w), so the eigenproblem stays linear in k0^2; the
 * attenuation over the layer then scales with k0, which is what an eigenmode
 * search over a band wants. The layer ends on PEC.
 *
 * alpha grows as alpha_max (d / L)^2 from the inner face (d = 0) to the PEC
 * (d = L), the usual polynomial grading that keeps the discrete reflection
 * at the inner face small. A wave at normal incidence that crosses the layer
 * and back off the PEC is attenuated by exp(-2 k0 alpha_max L / 3), so
 * alpha_max is set per face from its thickness for a round trip of
 * `reflectionDb` at the lowest frequency of interest: a frequency-independent
 * stretch is weakest at low frequency.
 */
import { BOX_FACES, forEachCell, layoutOf, pecWalls, type BoxFace, type BrickModel } from './brick3d';
import { cdiv, cmul } from './complex';

export interface PmlOptions {
  /** Layer thickness in cells on each face that has one. */
  cells: Partial<Record<BoxFace, number>>;
  /** Lowest frequency (GHz) the layer must absorb at `reflectionDb`. */
  lowestGHz: number;
  /** Round-trip attenuation at normal incidence and lowestGHz (default 60 dB). */
  reflectionDb?: number;
}

export const DEFAULT_PML_REFLECTION_DB = 60;

/**
 * Stretch the materials of `model` in place on the PML cells, and put PEC on
 * the outer faces of every layer. Returns the PML cell mask (1 in a layer),
 * which the loss and energy sums leave out (also set as model.pml).
 */
export function applyPml(model: BrickModel, options: PmlOptions): Uint8Array {
  const { mesh } = model;
  const layout = layoutOf(mesh);
  if (!(options.lowestGHz > 0)) throw new Error(`PML needs a lowest frequency above 0 GHz, got ${options.lowestGHz}`);
  // A second call would stretch the already stretched materials again.
  if (model.pml) throw new Error('PML is already applied to this model');
  const reflectionDb = options.reflectionDb ?? DEFAULT_PML_REFLECTION_DB;
  // An attenuation of 0 dB or less would make alpha <= 0: a layer that passes or amplifies the wave.
  if (!(Number.isFinite(reflectionDb) && reflectionDb > 0)) throw new Error(`PML reflectionDb is a round-trip attenuation and must be a finite number of dB above 0, got ${reflectionDb}`);
  const k0 = (2 * Math.PI * options.lowestGHz * 1e9) / 299_792_458e3; // 1/mm
  const nepers = reflectionDb / (20 / Math.LN10);
  const alphaFor = (thicknessMm: number) => (3 * nepers) / (2 * k0 * thicknessMm);
  const lines = [mesh.x, mesh.y, mesh.z];
  const cellsPerAxis = [layout.nx - 1, layout.ny - 1, layout.nz - 1];
  // Stretch per axis per cell index: s = 1 - j alpha at the cell centre.
  const stretch = [0, 1, 2].map((axis) => {
    const count = cellsPerAxis[axis];
    const low = options.cells[BOX_FACES[2 * axis]] ?? 0;
    const high = options.cells[BOX_FACES[2 * axis + 1]] ?? 0;
    if (!Number.isInteger(low) || !Number.isInteger(high)) throw new Error(`PML thickness must be a whole number of cells, got ${low} and ${high} along ${'xyz'[axis]}`);
    if (low < 0 || high < 0 || low + high >= count) throw new Error(`PML of ${low} + ${high} cells does not fit ${count} cells along ${'xyz'[axis]}`);
    const u = lines[axis];
    const alpha = new Float64Array(count);
    const inner = [u[low], u[count - high]];
    const thickness = [u[low] - u[0], u[count] - u[count - high]];
    for (let c = 0; c < count; c++) {
      const centre = (u[c] + u[c + 1]) / 2;
      if (c < low) alpha[c] = alphaFor(thickness[0]) * ((inner[0] - centre) / thickness[0]) ** 2;
      else if (c >= count - high) alpha[c] = alphaFor(thickness[1]) * ((centre - inner[1]) / thickness[1]) ** 2;
    }
    return alpha;
  });
  const mask = new Uint8Array(layout.cells);
  forEachCell(layout, (i, j, k, cell) => {
    const a = [stretch[0][i], stretch[1][j], stretch[2][k]];
    if (a[0] === 0 && a[1] === 0 && a[2] === 0) return;
    mask[cell] = 1;
    for (let axis = 0; axis < 3; axis++) {
      const [p, q] = [0, 1, 2].filter((ax) => ax !== axis);
      // Lambda_axis = s_p s_q / s_axis, s = 1 - j alpha.
      const [nr, ni] = cmul(1, -a[p], 1, -a[q]);
      const [lr, li] = cdiv(nr, ni, 1, -a[axis]);
      const [er, ei] = cmul(model.eps.re[axis][cell], model.eps.im[axis][cell], lr, li);
      model.eps.re[axis][cell] = er;
      model.eps.im[axis][cell] = ei;
      const [ur, ui] = cdiv(model.nu.re[axis][cell], model.nu.im[axis][cell], lr, li);
      model.nu.re[axis][cell] = ur;
      model.nu.im[axis][cell] = ui;
    }
  });
  pecWalls(layout, model.pec, BOX_FACES.filter((f) => (options.cells[f] ?? 0) > 0));
  model.pml = mask;
  return mask;
}
