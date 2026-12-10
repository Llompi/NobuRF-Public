/**
 * Can a float32 factor (what WebGPU can store) precondition the patch to full
 * accuracy? `[FEM_ORDER=2] npx tsx bench/fem/mixed_precision.ts <layers> <edge scale> <f0 GHz> [f1,f2,... GHz]`
 * factors at f0 in f64 and with L stored in f32 (SupernodalOptions.float32Factor),
 * then solves f0 and each fi with GMRES preconditioned by the f32 factor and
 * prints S11 against the f64 answer, GMRES iterations and seconds.
 * FEM_GPU=1 runs the float32 factor's dense updates on WebGPU (gpu_update_pool.ts) instead of CPU threads.
 * The Nov 29 numbers below were measured with the earlier emulation (float64 storage rounded per supernode).
 * Nov 29, GTX 1660 Ti laptop, 244k unknowns: 84 s on the GPU vs 203 s on 4 CPU threads, same S11.
 */
import { readFileSync } from 'node:fs';
import { parseProject } from '../../src/project/schema';
import { resolveProject } from '../../src/project/resolve';
import { SupernodalLdl } from '../../src/fem/supernodal';
import { gmres } from '../../src/fem/krylov';
import { meshOptionsFor, buildFemModel, defaultSizing } from '../../src/fem/project_driven';
import { NodeUpdatePool } from '../../src/node/update_pool';
import { GpuUpdatePool } from '../../src/node/gpu_update_pool';
import type { Csc, CVec } from '../../src/fem/sparse';

const [layers, edgeScale, f0] = [Number(process.argv[2]), Number(process.argv[3]), Number(process.argv[4])];
const others = process.argv[5] ? process.argv[5].split(',').map(Number) : [];
const order = Number(process.env.FEM_ORDER ?? 2) as 1 | 2;
const project = parseProject(JSON.parse(readFileSync(new URL('../../examples/patch-5g8-graded.json', import.meta.url), 'utf8')));
const opts = meshOptionsFor(project, resolveProject(project), defaultSizing(order));
const model: any = buildFemModel(project, { ...opts, edgeSizeMm: opts.edgeSizeMm! * edgeScale, dielectricMinLayers: layers }, order);
console.log(`order ${order}, layers ${layers}, edge x${edgeScale}: ${model.system.unknowns} unknowns`);
const pool = await NodeUpdatePool.start();
const gpu = process.env.FEM_GPU ? await GpuUpdatePool.start() : null;
if (gpu) console.log(`float32 factor on ${gpu.adapterName}`);
const memoryLimitBytes = 10 * 1024 ** 3;
const s11 = (r: any) => r.s[0][0] as [number, number];
const db = ([a, b]: [number, number]) => 10 * Math.log10(a * a + b * b);
const seconds = (t: number) => ((performance.now() - t) / 1000).toFixed(1);

// f64 reference at f0, and the f32 factor kept from f0.
let single: SupernodalLdl | null = null;
let iterations = 0;
const reference = new Map<number, [number, number]>();
for (const f of [f0, ...others]) {
  let t = performance.now();
  const exact = s11(model.system.solve(f * 1e9, [0], (a: Csc, p: Int32Array) => new SupernodalLdl(a, p, { memoryLimitBytes, parallel: pool })));
  reference.set(f, exact);
  const tExact = seconds(t);
  t = performance.now();
  const mixed = s11(model.system.solve(f * 1e9, [0], (a: Csc, p: Int32Array) => {
    if (!single) single = new SupernodalLdl(a, p, gpu ? { memoryLimitBytes, parallel: gpu, float32Factor: true } : { memoryLimitBytes, parallel: pool, float32Factor: true });
    const base = single;
    return { fill: base.fill, solveRefined(b: CVec) { const r = gmres(a, b, (v) => base.solve(v), 1e-10, 80); iterations = r.iterations; if (!r.converged) console.log(`  GMRES missed: ${r.relativeResidual.toExponential(2)}`); return r.x; } };
  }));
  const diff = Math.hypot(mixed[0] - exact[0], mixed[1] - exact[1]);
  console.log(`${f.toFixed(3)} GHz  f64 S11 ${db(exact).toFixed(3)} dB (${tExact} s)  f32+GMRES ${db(mixed).toFixed(3)} dB, |dS11| ${diff.toExponential(2)}, ${iterations} iterations (${seconds(t)} s)`);
}
await pool.close();
await gpu?.close();
