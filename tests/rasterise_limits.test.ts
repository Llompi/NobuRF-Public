import { describe, expect, it } from 'vitest';
import { planGrid, rasterise } from '../src/project/rasterise';
import { parseProject } from '../src/project/schema';
import { smaEdgeLineJson, smallProjectJson } from './project_fixtures';

describe('mesh size limit', () => {
  it('refuses a uniform mesh over the cell limit before building it', () => {
    const json = smallProjectJson();
    json.mesh.cell = '1 um';
    expect(() => rasterise(parseProject(json))).toThrow(/\$\.mesh\.cell: the mesh would have .* cells, more than the 50M limit/);
  });

  it('refuses a graded mesh over the cell limit', () => {
    const json = smallProjectJson();
    json.mesh.cell = '0.001 mm';
    json.mesh.graded = { edge_cell: '0.0005 mm', dielectric_cells: 3, max_growth: 1.3 };
    expect(() => rasterise(parseProject(json))).toThrow(/\$\.mesh\.graded: the mesh would have .* more than the 50M limit/);
  });
});

describe('tiny cell warning', () => {
  it('warns when the smallest cell is a tiny fraction of the wavelength, and not for the fixture', () => {
    const json = smallProjectJson();
    json.mesh.graded = { edge_cell: '0.0001 mm', dielectric_cells: 3, max_growth: 1.3 };
    // The smallest cell is edge_cell, or a few % under it beside a corrected copper edge's line.
    // planGrid stops before the per-cell arrays, which take most of rasterise's time on a mesh this fine.
    expect(planGrid(parseProject(json)).warnings.join('\n')).toMatch(/smallest cell (0\.0001\d*|0\.00009[5-9]\d*) mm is under 1\/2000 of the wavelength/);
    expect(planGrid(parseProject(smallProjectJson())).warnings.join('\n')).not.toMatch(/of the wavelength/);
  });
});

describe('planGrid', () => {
  it.each([
    ['a uniform mesh', smallProjectJson],
    ['a graded mesh with a coax feed', smaEdgeLineJson],
    ['conformal copper off the mesh lines', conformalOffGridJson],
  ])('gives the grid rasterise builds for %s, with its warnings up to then', (_, fixture) => {
    const project = parseProject(fixture());
    const plan = planGrid(project);
    const { model, warnings } = rasterise(project);
    expect(plan.grid).toEqual(model.grid);
    expect(plan.mesh).toEqual(model.mesh);
    expect(warnings.slice(0, plan.warnings.length)).toEqual(plan.warnings);
  });

  it('runs the conformal case at its own time step, so the comparison above covers it', () => {
    expect(planGrid(parseProject(conformalOffGridJson())).grid.courant).toBeLessThan(planGrid(parseProject(smallProjectJson())).grid.courant);
  });
});

/** The small patch project with mesh.conformal and the patch off the mesh lines, so cells are partly covered (their own time step). */
function conformalOffGridJson() {
  const json = smallProjectJson();
  json.mesh.conformal = true;
  json.geometry.top[0].polygon = [['-3.3 mm', '-3.3 mm'], ['3.3 mm', '-3.3 mm'], ['3.3 mm', '3.3 mm'], ['-3.3 mm', '3.3 mm']];
  return json;
}
