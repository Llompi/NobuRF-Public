import { describe, expect, it } from 'vitest';
import { solveWorkbenchProject } from '../src/workbench/solve';
import { LOCAL_REFINE_COST_CAP, LOCAL_REFINE_LEVELS, rasterise } from '../src/project/rasterise';
import { parseProject } from '../src/project/schema';
import { correctedLine } from './edge_fixtures';
import { rect, smallProjectJson } from './project_fixtures';

const EDGE_CELL = 0.25;
const FINE = EDGE_CELL / 2;
/** The fixture with 0.25 mm edge cells and 0.25 mm substrate cells; the top copper is at z = 1 mm. */
const graded = () => {
  const json = smallProjectJson();
  json.mesh.graded = { edge_cell: `${EDGE_CELL} mm`, dielectric_cells: 4, max_growth: 1.3 };
  return json;
};
const hasLine = (lines: Float64Array, v: number) => lines.some((l) => Math.abs(l - v) < 1e-9);
/** The z cells either side of the top copper. */
const zCellsAtTop = (z: Float64Array) => {
  const k = z.findIndex((v) => Math.abs(v - 1) < 1e-9);
  return [z[k] - z[k - 1], z[k + 1] - z[k]];
};
/** The cost cap off, to test the refinement itself on this small board. */
const uncapped = { localRefineCostCap: Infinity };
const kept = /copper edge\(s\) along [xy] keep their drawn line/;

describe('local refinement at copper edges too close to correct at edge_cell', () => {
  it('corrects both sides of a gap of 1.2 edge cells on edge_cell / 2, in the plane and in z at the layer', () => {
    // A trace 0.3 mm above the patch: 1.2 edge cells, under the 1.5 a corrected edge needs, but 2.4 of the finer cell.
    const json = graded();
    json.geometry.top.push({ id: 'trace', op: 'add', polygon: rect('-2 mm', '3.3 mm', '2 mm', '4.3 mm') });
    const { model, warnings } = rasterise(parseProject(json), uncapped);
    const { y, z } = model.mesh!;
    for (const v of [3, 3.3]) expect(hasLine(y, v)).toBe(false);
    expect(correctedLine(y, z, 1, 3, -1, FINE)).toBeDefined();
    expect(correctedLine(y, z, 1, 3.3, 1, FINE)).toBeDefined();
    for (const cell of zCellsAtTop(z)) expect(cell).toBeLessThanOrEqual(FINE + 1e-9);
    expect(warnings.some((w) => kept.test(w))).toBe(false);
    expect(warnings.some((w) => w.includes('along y could not be corrected at edge_cell') && w.includes('y = 3 mm (edge_cell / 2)') && w.includes('y = 3.3 mm (edge_cell / 2)'))).toBe(true);
    // The edges along x are not crowded and keep edge_cell.
    expect(correctedLine(model.mesh!.x, z, 1, 3, -1, EDGE_CELL)).toBeDefined();
  });

  it('corrects a strip 1.6 edge cells wide, which the finer cell makes 3.2 wide', () => {
    const json = graded();
    json.geometry.top[1].polygon = rect('-0.2 mm', '-patch / 2 - 1 mm', '0.2 mm', '-patch / 2');
    const { model } = rasterise(parseProject(json), uncapped);
    const { x, z } = model.mesh!;
    expect(correctedLine(x, z, 1, 0.2, -1, FINE)).toBeDefined();
    expect(correctedLine(x, z, 1, -0.2, 1, FINE)).toBeDefined();
  });

  it('halves again where one halving does not clear the edge', () => {
    // A 0.1 mm gap: 0.8 of edge_cell / 2, still under 1.5, but 1.6 of edge_cell / 4.
    const json = graded();
    json.geometry.top.push({ id: 'trace', op: 'add', polygon: rect('-2 mm', '3.1 mm', '2 mm', '4.1 mm') });
    const { model, warnings } = rasterise(parseProject(json), uncapped);
    const { y, z } = model.mesh!;
    expect(correctedLine(y, z, 1, 3, -1, EDGE_CELL / 4)).toBeDefined();
    expect(correctedLine(y, z, 1, 3.1, 1, EDGE_CELL / 4)).toBeDefined();
    expect(warnings.some((w) => w.includes('y = 3 mm (edge_cell / 4)'))).toBe(true);
  });

  it('refines edges whose layer has z cells under a quarter of edge_cell, which brings them back into range', () => {
    const json = graded();
    json.mesh.graded.dielectric_cells = 25; // 0.04 mm substrate cells: 0.16 of edge_cell, 0.32 of edge_cell / 2
    const { model, warnings } = rasterise(parseProject(json), uncapped);
    const { x, z } = model.mesh!;
    for (const [v, inward] of [[3, -1], [-3, 1], [1, -1], [-1, 1]] as const) expect(correctedLine(x, z, 1, v, inward, FINE)).toBeDefined();
    expect(warnings.some((w) => kept.test(w))).toBe(false);
  });

  it('keeps edge_cell, and says so, where the finest local cell does not clear the edge', () => {
    // A 0.05 mm gap: 0.8 of edge_cell / 4.
    const json = graded();
    json.geometry.top.push({ id: 'trace', op: 'add', polygon: rect('-2 mm', '3.05 mm', '2 mm', '4.05 mm') });
    const auto = rasterise(parseProject(json), uncapped);
    const off = rasterise(parseProject(json), { refineCrowdedEdges: false });
    expect(Array.from(auto.model.mesh!.y)).toEqual(Array.from(off.model.mesh!.y));
    expect(Array.from(auto.model.mesh!.z)).toEqual(Array.from(off.model.mesh!.z));
    // Closer than edge_cell / 4, the two edges share a merged line and are named as such.
    expect(auto.warnings.some((w) => w.includes('sit on a line merged') && w.includes('y = 3.05 mm'))).toBe(true);
    expect(auto.warnings.some((w) => w.includes('uncorrected even with a finer edge cell') && w.includes(`y = 3.05 mm (edge_cell / ${2 ** LOCAL_REFINE_LEVELS})`))).toBe(true);
    expect(off.warnings.some((w) => w.includes('uncorrected even with a finer edge cell'))).toBe(false);
  });

  it('keeps edge_cell, and says why, where refining would cost more than the cap', () => {
    const json = graded();
    json.geometry.top.push({ id: 'trace', op: 'add', polygon: rect('-2 mm', '3.3 mm', '2 mm', '4.3 mm') });
    const capped = rasterise(parseProject(json), { localRefineCostCap: 1.01 });
    const off = rasterise(parseProject(json), { refineCrowdedEdges: false });
    for (const axis of ['x', 'y', 'z'] as const) expect(Array.from(capped.model.mesh![axis])).toEqual(Array.from(off.model.mesh![axis]));
    expect(capped.warnings.some((w) => w.includes('times longer') && w.includes('the mesh keeps edge_cell there'))).toBe(true);
    expect(capped.warnings.some((w) => w.includes('uncorrected even with a finer edge cell'))).toBe(false);
    expect(LOCAL_REFINE_COST_CAP).toBeGreaterThan(1);
  });

  it('takes its budget from mesh.graded.local_refine_cost, where 1 turns it off', () => {
    const json = graded();
    json.geometry.top.push({ id: 'trace', op: 'add', polygon: rect('-2 mm', '3.3 mm', '2 mm', '4.3 mm') });
    const off = rasterise(parseProject(json), { refineCrowdedEdges: false }).model.mesh!.y;
    json.mesh.graded.local_refine_cost = 1;
    expect(Array.from(rasterise(parseProject(json)).model.mesh!.y)).toEqual(Array.from(off));
    json.mesh.graded.local_refine_cost = 100;
    expect(correctedLine(rasterise(parseProject(json)).model.mesh!.y, rasterise(parseProject(json)).model.mesh!.z, 1, 3, -1, FINE)).toBeDefined();
    json.mesh.graded.local_refine_cost = 0.5;
    expect(() => parseProject(json)).toThrow(/local_refine_cost/);
  });

  it('grows max_steps with the shorter time step, so a refined run covers the same time', () => {
    const json = graded();
    json.geometry.top.push({ id: 'trace', op: 'add', polygon: rect('-2 mm', '3.3 mm', '2 mm', '4.3 mm') });
    const refined = rasterise(parseProject(json), uncapped).model.grid;
    const off = rasterise(parseProject(json), { refineCrowdedEdges: false }).model.grid;
    expect(refined.dxMm).toBeLessThan(off.dxMm);
    expect(refined.stepsPerRun).toBe(Math.ceil(off.stepsPerRun * (off.dxMm / refined.dxMm)));
  });

  it('runs the grown step limit in the workbench solve, not the raw max_steps', async () => {
    const json = graded();
    json.geometry.top.push({ id: 'trace', op: 'add', polygon: rect('-2 mm', '3.3 mm', '2 mm', '4.3 mm') });
    json.mesh.graded.local_refine_cost = 100;
    const expected = rasterise(parseProject(json)).model.grid.stepsPerRun;
    expect(expected).toBeGreaterThan(json.analysis.stop.max_steps);
    let started: number | undefined;
    // Stop at the start: only the step limit the run was given is under test.
    await expect(solveWorkbenchProject(JSON.stringify(json), 'cpu', { onStart: (s) => { started = s.maxSteps; throw new Error('started'); }, onProgress: () => {} }, 'off')).rejects.toThrow('started');
    expect(started).toBe(expected);
  });

  it('drops refinement of an edge the unrefined mesh already corrects', () => {
    // Two stepped sections under the feed: their crowded edges give up, and the feed's edges at x = ±1,
    // corrected without refinement, must not keep the edge_cell / 2 they were given meanwhile.
    const json = graded();
    json.geometry.top.push(
      { id: 'first', op: 'add', polygon: rect('-0.624 mm', '-patch / 2 - 2 mm', '0.624 mm', '-patch / 2 - 1 mm') },
      { id: 'second', op: 'add', polygon: rect('-0.665 mm', '-patch / 2 - 3 mm', '0.665 mm', '-patch / 2 - 2 mm') },
    );
    const auto = rasterise(parseProject(json));
    const off = rasterise(parseProject(json), { refineCrowdedEdges: false });
    for (const axis of ['x', 'y', 'z'] as const) expect(Array.from(auto.model.mesh![axis])).toEqual(Array.from(off.model.mesh![axis]));
    expect(auto.warnings.some((w) => w.includes('refined locally'))).toBe(false);
  });

  it('leaves a board with nothing crowded exactly as it was', () => {
    const json = graded();
    const auto = rasterise(parseProject(json));
    const off = rasterise(parseProject(json), { refineCrowdedEdges: false });
    for (const axis of ['x', 'y', 'z'] as const) expect(Array.from(auto.model.mesh![axis])).toEqual(Array.from(off.model.mesh![axis]));
    expect(auto.warnings).toEqual(off.warnings);
  });

  it('meshes a mirror-symmetric crowded board symmetrically', () => {
    const json = graded();
    json.geometry.top.push(
      { id: 'up', op: 'add', polygon: rect('-2 mm', '3.3 mm', '2 mm', '4.3 mm') },
      { id: 'down', op: 'add', polygon: rect('-2 mm', '-4.3 mm', '2 mm', '-3.3 mm') },
    );
    json.geometry.top.splice(1, 1); // the feed breaks the y mirror
    json.ports[0].y = '0 mm';
    const y = rasterise(parseProject(json), uncapped).model.mesh!.y;
    y.forEach((v, i) => expect(v).toBeCloseTo(-y[y.length - 1 - i], 9));
  });
});
