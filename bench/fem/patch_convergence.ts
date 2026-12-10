/**
 * Mesh study on examples/patch-5g8-graded.json: `[FEM_ORDER=2] [FEM_EDGES_PER_WAVELENGTH=n] [FEM_MEMORY_GB=6] [FEM_REUSE=1] [FEM_SIZE_ONLY=1] npx tsx bench/fem/patch_convergence.ts <dielectric layers> <edge scale> [f1,f2,...GHz]`
 * prints S11 and Zin per frequency on one fixed mesh (no adaptive passes).
 * Nov 29 results (first-order elements): dip 4.93 / 5.10 / 5.15 / 5.17 GHz with 1 / 2 / 3 / 4 substrate layers.
 */
import { readFileSync } from 'node:fs';
import { parseProject } from '../../src/project/schema';
import { resolveProject } from '../../src/project/resolve';
import { SupernodalLdl } from '../../src/fem/supernodal';
import { reusingFactorize } from '../../src/fem/krylov';
import { meshOptionsFor, buildFemModel, DEFAULT_SIZING } from '../../src/fem/project_driven';
const layers = Number(process.argv[2]); const edgeScale = Number(process.argv[3] ?? 1); const order = Number(process.env.FEM_ORDER ?? 1) as 1 | 2;
const perWavelength = Number(process.env.FEM_EDGES_PER_WAVELENGTH ?? DEFAULT_SIZING.edgesPerWavelength);
const project = parseProject(JSON.parse(readFileSync(new URL('../../examples/patch-5g8-graded.json', import.meta.url), 'utf8')));
const resolved = resolveProject(project);
const opts = meshOptionsFor(project, resolved, { ...DEFAULT_SIZING, edgesPerWavelength: perWavelength, pmlLayers: Number(process.env.FEM_PML_LAYERS ?? DEFAULT_SIZING.pmlLayers) });
if (opts.edgeSizeMm === undefined) throw new Error("meshOptionsFor gave no edge size");
const model: any = buildFemModel(project, { ...opts, edgeSizeMm: opts.edgeSizeMm! * edgeScale, dielectricMinLayers: layers }, order);
if (process.env.FEM_SIZE_ONLY) { console.log(`order ${order}, ${perWavelength}/lambda, layers ${layers}, edge ${(opts.edgeSizeMm * edgeScale).toFixed(3)}: ${model.system.unknowns} unknowns, ${model.mesh.tets.length / 4} tets`); process.exit(0); }
console.log(`order ${order}, ${perWavelength}/lambda, layers ${layers} edge ${(opts.edgeSizeMm! * edgeScale).toFixed(3)}: ${model.system.unknowns} unknowns, ${model.mesh.tets.length / 4} tets, minDihedral ${model.mesh.quality?.minDihedralDeg}`);
const fresh = (a: any, p: any) => new SupernodalLdl(a, p, { memoryLimitBytes: Number(process.env.FEM_MEMORY_GB ?? 6) * 1024 ** 3 });
const factorize = process.env.FEM_REUSE ? reusingFactorize(fresh) : fresh;
for (const fGHz of (process.argv[4] ? process.argv[4].split(",").map(Number) : [4.7, 4.8, 4.9, 5.0, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6])) {
  const t0 = performance.now();
  const r = model.system.solve(fGHz * 1e9, [0], factorize);
  const [a, b] = r.s[0][0]!;
  const den = (1 - a) ** 2 + b * b; const zr = 50 * (1 - a * a - b * b) / den; const zi = 50 * 2 * b / den;
  console.log(`${fGHz.toFixed(2)} GHz  S11 ${(10 * Math.log10(a * a + b * b)).toFixed(2)} dB  Zin ${zr.toFixed(1)} ${zi >= 0 ? '+' : '-'} j${Math.abs(zi).toFixed(1)}  ${((performance.now() - t0) / 1000).toFixed(0)} s${'stats' in factorize ? ` (${JSON.stringify(factorize.stats)})` : ''}`);
}
