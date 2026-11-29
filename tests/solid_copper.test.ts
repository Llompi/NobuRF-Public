import { describe, expect, it } from 'vitest';
import { idx3 } from '../src/engine/voxelize';
import { halfPlaneField, sheetEdgeOffsetCells, thickSlabField, yeeEdgeOffset } from '../src/engine/yee_edge';
import { rasterise } from '../src/project/rasterise';
import { parseProject } from '../src/project/schema';
import { twoPortLineJson } from './project_fixtures';

/** twoPortLineJson on a graded mesh (0.25 mm at copper edges), its top copper drawn 0.1 mm thick. */
function solidJson(thickness = '0.1 mm') {
  const json = twoPortLineJson();
  json.mesh.graded = { edge_cell: '0.25 mm', dielectric_cells: 4, max_growth: 1.3 };
  json.stackup[2] = { type: 'copper', name: 'top', material: 'pec', thickness, solid: true };
  return json;
}

const lineAt = (lines: Float64Array, v: number) => lines.findIndex((x) => Math.abs(x - v) < 1e-9);
const nearest = (lines: Float64Array, v: number) => lines.reduce((best, x, n) => (Math.abs(x - v) < Math.abs(lines[best] - v) ? n : best), 0);

describe('solid copper', () => {
  it('draws the top copper from its face up to its thickness: metal between, air beside it', () => {
    const { model, warnings } = rasterise(parseProject(solidJson()));
    const { grid, mesh, eCurl } = model;
    const N = grid.nx * grid.ny * grid.nz;
    const [k, kTop] = [lineAt(mesh.z, 1), lineAt(mesh.z, 1.1)];
    expect(k).toBeGreaterThan(0);
    expect(kTop).toBe(k + 1);
    const [i, j] = [nearest(mesh.x, 0), nearest(mesh.y, 0)];
    // Mid-line: the Ez edge between the faces and the Ex edge on the outer face are metal.
    expect(eCurl[2 * N + idx3(grid, i, j, k)]).toBe(0);
    expect(eCurl[idx3(grid, i, j, kTop)]).toBe(0);
    // Above the outer face is air again.
    expect(eCurl[2 * N + idx3(grid, i, j, kTop)]).toBeGreaterThan(0);
    // Beside the line (x = 2 mm is off the 2 mm wide line and its stub at y = 0): air between the two planes.
    const iOff = nearest(mesh.x, -2);
    expect(eCurl[2 * N + idx3(grid, iOff, j, k)]).toBeGreaterThan(0);
    // The line's edge at x = 1 mm is corrected: its line sits inside the copper, closer to the edge than a sheet's would.
    const sheetShift = sheetEdgeOffsetCells(1, 1) * 0.25;
    expect(lineAt(mesh.x, 1)).toBe(-1);
    expect(mesh.x.some((x) => x < 1 && x > 1 - sheetShift)).toBe(true);
    expect(warnings.some((w) => w.includes('solid copper 0.1 mm thick sets the time step'))).toBe(true);
  });

  it('holds the cells outside both faces at edge_cell, as beside a sheet, so the edge keeps its correction', () => {
    const { model, warnings } = rasterise(parseProject(solidJson('0.035 mm')));
    const { mesh } = model;
    const [k, kTop] = [lineAt(mesh.z, 1), lineAt(mesh.z, 1.035)];
    for (const cell of [mesh.z[kTop + 1] - mesh.z[kTop], mesh.z[k] - mesh.z[k - 1]]) {
      expect(cell).toBeLessThanOrEqual(0.25 + 1e-9);
      expect(cell).toBeGreaterThan(0.035 * 1.3);
    }
    expect(warnings.some((w) => w.includes('keep their drawn line'))).toBe(false);
  });

  it('keeps copper thicker than edge_cell one cell tall, and refuses a mesh line inside it', () => {
    const { mesh } = rasterise(parseProject(solidJson('0.6 mm'))).model;
    expect(lineAt(mesh.z, 1.6)).toBe(lineAt(mesh.z, 1) + 1);
    expect(() => rasterise(parseProject(solidJson('0.6 mm')), { refinements: { z: [{ at: 1.3, cellMm: 0.25 }] } })).toThrow(/one cell thick/);
    expect(() => rasterise(parseProject(solidJson('1.6 mm')))).toThrow(/more than 6 edge cells/);
  });

  it('names the thickness as the reason when copper near the limit loses its offset', () => {
    const json = solidJson('1.45 mm');
    json.mesh.air_margin_cells = { xy: 18, below: 3, above: 8 };
    const edges = rasterise(parseProject(json)).warnings.filter((w) => w.includes('keep their drawn line'));
    expect(edges.length).toBeGreaterThan(0);
    for (const w of edges) expect(w).not.toMatch(/z cells/);
    expect(edges.join()).toMatch(/solid copper of layer "top" is more than 6 times the cell beside the edge thick/);
  });

  it('measures the air past a solid from its outer face', () => {
    const [sheet, solid] = [solidJson(), solidJson('1.2 mm')];
    sheet.stackup[2] = { type: 'copper', name: 'top', material: 'pec' };
    const top = (json: ReturnType<typeof solidJson>) => rasterise(parseProject(json)).model.mesh.z.at(-1)!;
    expect(top(solid) - top(sheet)).toBeGreaterThan(1.2 - 0.25);
  });

  it('draws a bottom layer downward', () => {
    const json = solidJson();
    json.stackup[2] = { type: 'copper', name: 'top', material: 'pec' };
    json.stackup[0] = { type: 'copper', name: 'gnd', material: 'pec', thickness: '0.05 mm', solid: true };
    json.boundaries.z_min = { type: 'pml', cells: 6 };
    const { mesh } = rasterise(parseProject(json)).model;
    expect(lineAt(mesh.z, -0.05)).toBe(lineAt(mesh.z, 0) - 1);
  });

  it('puts loss on both faces of lossy solid copper', () => {
    const solid = solidJson('0.035 mm');
    solid.stackup[2].material = 'copper';
    const { grid, mesh, sheets } = rasterise(parseProject(solid)).model;
    const plane = grid.nx * grid.ny;
    const onPlane = (kk: number) => Array.from(sheets!.eIndex).filter((e) => Math.floor((e % (grid.nx * grid.ny * grid.nz)) / plane) === kk).length;
    // Ground is PEC: the lossy edges are the line's, the same footprint on each face and none elsewhere.
    const [k, kTop] = [lineAt(mesh.z, 1), lineAt(mesh.z, 1.035)];
    expect(onPlane(k)).toBeGreaterThan(0);
    expect(onPlane(kTop)).toBe(onPlane(k));
    expect(onPlane(k) + onPlane(kTop)).toBe(sheets!.eIndex.length);
    expect(rasterise(parseProject(solid)).warnings.some((w) => w.includes('loss of solid copper is not validated'))).toBe(true);
  });

  it('refuses what it does not draw yet', () => {
    const inner = solidJson();
    inner.stackup = [
      inner.stackup[0], inner.stackup[1],
      { type: 'copper', name: 'mid', material: 'pec', solid: true },
      { type: 'dielectric', name: 'pre', material: 'FR-4', thickness: '0.5 mm' },
      { type: 'copper', name: 'top', material: 'pec' },
    ];
    inner.geometry.mid = [];
    expect(() => parseProject(inner) && rasterise(parseProject(inner))).toThrow(/not the first or last layer/);
    const uniform = solidJson();
    delete uniform.mesh.graded;
    expect(() => rasterise(parseProject(uniform))).toThrow(/graded mesh/);
    const conformal = solidJson();
    conformal.mesh.conformal = true;
    expect(() => rasterise(parseProject(conformal))).toThrow(/conformal/);
    const notBool = solidJson();
    notBool.stackup[2].solid = 'yes';
    expect(() => parseProject(notBool)).toThrow(/true or false/);
  });
});

describe('the edge of solid copper on the Yee grid', () => {
  it('has an exact continuum field: zero on the copper, harmonic, a half-plane at zero thickness', () => {
    const T = 0.7;
    for (const [x, y] of [[-1, 0], [-5, T], [0, T / 2], [-0.3, T]]) expect(thickSlabField(x, y, T)).toBe(0);
    for (const [x, y] of [[3, 2], [-4, 1], [10, -3]]) expect(thickSlabField(x, y, 1e-6)).toBeCloseTo(halfPlaneField(x, y), 5);
    const h = 1e-3;
    const laplacian = (x: number, y: number) => (thickSlabField(x + h, y, T) + thickSlabField(x - h, y, T) + thickSlabField(x, y + h, T) + thickSlabField(x, y - h, T) - 4 * thickSlabField(x, y, T)) / h ** 2;
    for (const [x, y] of [[2, 3], [-3, 2], [1, -1], [0.5, 0.35]]) expect(Math.abs(laplacian(x, y))).toBeLessThan(1e-6);
    // Beside the side wall at the midplane the field rises linearly, x / (2 sqrt(T / pi)), down to the wall.
    for (const x of [0.01, 1e-3, 1e-6]) expect(thickSlabField(x, T / 2, T) / (x / (2 * Math.sqrt(T / Math.PI)))).toBeCloseTo(1, 2);
  });

  it('acts less far past its last node the thicker it is, from the sheet value at zero thickness', () => {
    const offsets = [0, 0.1, 0.35, 1, 2].map((t) => yeeEdgeOffset(40, 1, 1, t));
    expect(offsets[0]).toBeCloseTo(0.3535, 3);
    for (let n = 1; n < offsets.length; n++) expect(offsets[n]).toBeLessThan(offsets[n - 1]);
    // Converged in the grid size: L 40 against L 80.
    expect(Math.abs(yeeEdgeOffset(40, 1, 1, 0.35) - yeeEdgeOffset(80, 1, 1, 0.35))).toBeLessThan(1e-3);
  });
});
