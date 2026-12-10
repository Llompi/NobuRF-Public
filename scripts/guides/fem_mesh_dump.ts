// The FEM guide's mesh pictures, step 1: the tet meshes of the wide-section line's three adaptive passes, built the way
// solveProjectFem builds them with the app's settings (order 2, refined at 3 GHz), written as JSON. Pass 2 is not solved.
// usage (from the repo root): npx tsx scripts/guides/fem_mesh_dump.ts <out dir>   (about 6 minutes on one CPU thread)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseProject } from '../../src/project/schema';
import { resolveProject } from '../../src/project/resolve';
import { buildFemModel, defaultSizing, meshOptionsFor, modelErrorIndicators, refinementHints, DEFAULT_ADAPTIVE, type FemModel } from '../../src/fem/project_driven';
import { SupernodalLdl } from '../../src/fem/supernodal';
import type { FactorizeFn } from '../../src/fem/driven';
import type { TetMeshOptions } from '../../src/fem/tet_mesh';

const out = process.argv[2];
mkdirSync(out, { recursive: true });
const project = parseProject(JSON.parse(readFileSync('examples/fem/wide-section-line.json', 'utf8')));
const resolved = resolveProject(project);
const base = meshOptionsFor(project, resolved, defaultSizing(2));
const factorize: FactorizeFn = (a, perm) => new SupernodalLdl(a, perm, { float32Factor: true });
type Hints = Pick<TetMeshOptions, 'sizeHint' | 'zSizeHint'>;
// The smaller size wherever both passes give one, as project_driven.ts's combineHints does.
const both = <A extends unknown[]>(f?: (...a: A) => number, g?: (...a: A) => number) => (f && g ? (...a: A) => Math.min(f(...a), g(...a)) : f ?? g);
let hints: Hints = {};
const dump = (pass: number, m: FemModel) => {
  const mesh = m.mesh;
  console.log(`pass ${pass}: ${m.system.unknowns} unknowns, ${mesh.tets.length / 4} tets`);
  writeFileSync(`${out}/pass${pass}.json`, JSON.stringify({
    unknowns: m.system.unknowns, nodes: Array.from(mesh.nodes), tets: Array.from(mesh.tets), tetMaterial: Array.from(mesh.tetMaterial),
    conductorFaces: Array.from(mesh.conductorFaces), conductorFaceLayer: Array.from(mesh.conductorFaceLayer), innerBox: mesh.innerBox, zPlanes: Array.from(mesh.zPlanes),
  }));
};
for (let pass = 0; pass < 3; pass++) {
  const model = buildFemModel(project, { ...base, ...hints }, 2);
  dump(pass, model);
  if (pass === 2) break;
  const t0 = Date.now();
  const result = model.system.solve(3e9, resolved.excite, factorize);
  console.log(`  solved in ${(Date.now() - t0) / 1000} s`);
  const h = refinementHints(model, modelErrorIndicators(model, result, 3e9), DEFAULT_ADAPTIVE.bulkFraction, DEFAULT_ADAPTIVE.shrink);
  hints = { sizeHint: both(hints.sizeHint, h.sizeHint), zSizeHint: both(hints.zSizeHint, h.zSizeHint) };
}
