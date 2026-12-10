/**
 * Where an adaptive pass's growth goes on the order-2 patch:
 * `npx tsx bench/fem/refine_study.ts [edge scale] [bulk fractions, comma separated] [shrink]` solves pass 0 at the
 * adapt frequency, builds the pass-1 mesh from its error indicators, and prints
 * per level the planes and triangles, and per pass the unknowns, before and after.
 * Nov 29 (244k start): pass 1 was 718k unknowns with a fixed 25 % of tets marked, 317k with bulk marking 0.5.
 */
import { readFileSync } from 'node:fs';
import { parseProject } from '../../src/project/schema';
import { resolveProject } from '../../src/project/resolve';
import { SupernodalLdl } from '../../src/fem/supernodal';
import { meshOptionsFor, buildFemModel, defaultSizing, refinementHints, DEFAULT_ADAPTIVE, modelErrorIndicators } from '../../src/fem/project_driven';
import { NodeUpdatePool } from '../../src/node/update_pool';

const [scale, shrink] = [Number(process.argv[2] ?? 1), Number(process.argv[4] ?? DEFAULT_ADAPTIVE.shrink)];
const bulks = (process.argv[3] ?? String(DEFAULT_ADAPTIVE.bulkFraction)).split(',').map(Number);
const project = parseProject(JSON.parse(readFileSync(new URL('../../examples/patch-5g8-graded.json', import.meta.url), 'utf8')));
const resolved = resolveProject(project);
const base = { ...meshOptionsFor(project, resolved, defaultSizing(2)) };
base.edgeSizeMm = base.edgeSizeMm! * scale;
const describe = (label: string, model: any) => {
  const { mesh } = model;
  const perLevel = mesh.levels.map((l: any, k: number) => `level ${k}: ${l.triangles.length / 3} triangles x ${Array.from(mesh.zPlaneLevel as Int32Array).filter((v) => v === k).length} planes`);
  console.log(`${label}: ${model.system.unknowns} unknowns, ${mesh.tets.length / 4} tets, ${mesh.zPlanes.length} planes; ${perLevel.join('; ')}`);
};
const model: any = buildFemModel(project, base, 2);
describe('pass 0', model);
const pool = await NodeUpdatePool.start();
const f = ((project.analysis.f_min_ghz + project.analysis.f_max_ghz) / 2) * 1e9;
const result = model.system.solve(f, resolved.excite, (a: any, p: any) => new SupernodalLdl(a, p, { memoryLimitBytes: 10 * 1024 ** 3, parallel: pool }));
await pool.close();
const eta = new Float64Array(model.mesh.tets.length / 4);
eta.set(modelErrorIndicators(model, result, f));
// Where the error is: share of eta by level of the tet's slab and by z.
const { mesh } = model;
const byLevel = [0, 0, 0], bySlab = new Float64Array(mesh.zPlanes.length - 1);
let total = 0;
for (let t = 0; t < eta.length; t++) { const s = mesh.tetSlab[t]; byLevel[Math.max(mesh.zPlaneLevel[s], mesh.zPlaneLevel[s + 1])] += eta[t]; bySlab[s] += eta[t]; total += eta[t]; }
console.log('eta share by level (fine, mid, coarse):', byLevel.map((v) => (v / total).toFixed(3)).join(', '));
console.log('eta share by slab (z mm: share):', Array.from(bySlab, (v, s) => `${mesh.zPlanes[s].toFixed(2)}-${mesh.zPlanes[s + 1].toFixed(2)} L${mesh.zPlaneLevel[s]}${mesh.zPlaneLevel[s + 1]}: ${(v / total).toFixed(3)}`).join(' | '));
for (const bulk of bulks) {
  const hints = refinementHints(model, eta, bulk, shrink);
  describe(`pass 1 (bulk ${bulk}, shrink ${shrink})`, buildFemModel(project, { ...base, ...hints }, 2));
}
