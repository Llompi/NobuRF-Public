// The solver's own validation of each mesh-check project, on the CPU, without solving: parse, resolve and rasterise
// it as a solve would (src/project/rasterise.ts), and check the grid is the cell count write_projects.ts promised.
//
//   npx tsx validation/live/esp32thing-candidate/mesh-check/check_projects.ts [<folder>]
//
// Checks the levels in <folder> (its levels.json and core<N>/project.json; default: beside this script, e.g. fine/
// for the finer levels) and writes rasterise-check.json there.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectRunControl, timestepSec } from '../../../../src/engine/config';
import { rasterise } from '../../../../src/project/rasterise';
import { resolveProject } from '../../../../src/project/resolve';
import { parseProject } from '../../../../src/project/schema';

const HERE = process.argv[2] ? resolve(process.argv[2]) : dirname(fileURLToPath(import.meta.url));
const VIA_COLUMN = /^\$\.vias\[\d+\]: the drill holds at most one grid node/;
const { levels } = JSON.parse(readFileSync(join(HERE, 'levels.json'), 'utf8')) as { levels: Array<{ coreCells: number; cells: number; projectSha256: string }> };

const results = levels.map((level) => {
  const text = readFileSync(join(HERE, `core${level.coreCells}`, 'project.json'), 'utf8');
  const sha256 = createHash('sha256').update(text).digest('hex');
  if (sha256 !== level.projectSha256) throw new Error(`core${level.coreCells}/project.json hashes to ${sha256}, not ${level.projectSha256}`);
  const t0 = performance.now();
  const project = parseProject(JSON.parse(text));
  resolveProject(project);
  const { model, warnings, coaxPorts } = rasterise(project);
  const { nx, ny, nz } = model.grid;
  if (nx * ny * nz !== level.cells) throw new Error(`core${level.coreCells}: rasterise made ${nx} x ${ny} x ${nz} = ${nx * ny * nz} cells, the plan says ${level.cells}`);
  if (coaxPorts.length) throw new Error(`core${level.coreCells}: a coax port; Live's GPU path takes lumped ports only`);
  const control = projectRunControl(project.analysis.stop, model.grid);
  const dtPs = timestepSec(model.grid) * 1e12;
  const result = {
    coreCells: level.coreCells, projectSha256: sha256, grid: [nx, ny, nz], cells: nx * ny * nz, dxMm: model.grid.dxMm, courant: model.grid.courant,
    dtPs: Number(dtPs.toFixed(5)), maxSteps: control.maxSteps, maxTimeNs: Number((control.maxSteps * dtPs / 1e3).toFixed(3)),
    rasteriseSeconds: Number(((performance.now() - t0) / 1e3).toFixed(1)),
    // Each via's own note says the same thing: count those, keep the rest whole.
    viaColumnWarnings: warnings.filter((w) => VIA_COLUMN.test(w)).length, otherWarnings: warnings.filter((w) => !VIA_COLUMN.test(w)),
  };
  console.log(`core${level.coreCells}: ${nx} x ${ny} x ${nz} = ${result.cells.toLocaleString('en-US')} cells, dt ${result.dtPs} ps, ` +
    `up to ${control.maxSteps} steps (${result.maxTimeNs} ns), rasterised in ${result.rasteriseSeconds} s, ${warnings.length} warnings`);
  return result;
});
writeFileSync(join(HERE, 'rasterise-check.json'), JSON.stringify({ checked: new Date().toISOString(), results }, null, 1) + '\n');
