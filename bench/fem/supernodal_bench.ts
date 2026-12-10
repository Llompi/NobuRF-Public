/**
 * Sparse direct solver benchmark on driven 3D edge-element matrices
 * (tests/fem_edge_box.ts): fill, flops, factor and solve time and peak
 * memory of SupernodalLdl for each ordering, and of the scalar LdlFactor.
 *
 *   npx tsx bench/fem/supernodal_bench.ts                       # 10k, 50k, 150k, 300k unknowns
 *   npx tsx bench/fem/supernodal_bench.ts --sizes 10000,50000 --orderings separator,amd
 *   npx tsx bench/fem/supernodal_bench.ts --real                # imaginary parts dropped: real arithmetic
 *
 * Every run is a separate Node process, so "peak RSS" is that run alone
 * (matrix, ordering and factor included). --ldl-max sets the largest size
 * the scalar LdlFactor is run at (default 50000), --max-gflop skips factors
 * predicted to cost more (default 20000), --memory-mb sets the factor's
 * memory limit (default 2048).
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LdlFactor, multiply, nestedDissection, norm, type Csc, type CVec } from '../../src/fem/sparse';
import { analyzeSupernodal, MemoryLimitError, SupernodalLdl } from '../../src/fem/supernodal';
import { approximateMinimumDegree, separatorNestedDissection } from '../../src/fem/ordering';
import { edgeBoxRightHandSide, edgeBoxWithUnknowns } from '../../tests/fem_edge_box';

type OrderingName = 'geometric' | 'amd' | 'separator';
type SolverName = 'supernodal' | 'ldl';

interface RunResult {
  unknowns: number;
  nonzeros: number;
  ordering: OrderingName;
  solver: SolverName;
  real: boolean;
  orderingSeconds: number;
  analyzeSeconds?: number;
  fill: number;
  gflop?: number;
  predictedMegabytes?: number;
  factorSeconds?: number;
  solveSeconds?: number;
  solveManySecondsPerRightHandSide?: number;
  residual?: number;
  peakRssMegabytes: number;
  skipped?: string;
}

function argument(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

function relativeResidual(a: Csc, x: CVec, b: CVec): number {
  const r = multiply(a, x);
  for (let k = 0; k < a.n; k++) {
    r.re[k] -= b.re[k];
    r.im[k] -= b.im[k];
  }
  return norm(r) / norm(b);
}

function seconds(start: number): number {
  return (performance.now() - start) / 1000;
}

function runOne(unknowns: number, ordering: OrderingName, solver: SolverName, real: boolean, memoryMegabytes: number, maxGflop: number): RunResult {
  const box = edgeBoxWithUnknowns(unknowns);
  const a: Csc = real ? { ...box.a, im: new Float64Array(box.a.im.length) } : box.a;
  const b = edgeBoxRightHandSide(box);
  let start = performance.now();
  const order =
    ordering === 'geometric' ? nestedDissection(a, box.x, box.y, box.z) :
    ordering === 'amd' ? approximateMinimumDegree(a) :
    separatorNestedDissection(a, box.x, box.y, box.z);
  const orderingSeconds = seconds(start);
  const options = { memoryLimitBytes: memoryMegabytes * 1024 ** 2 };
  const base = { unknowns: a.n, nonzeros: a.colStart[a.n], ordering, solver, real, orderingSeconds };
  const peak = () => process.resourceUsage().maxRSS / 1024;
  start = performance.now();
  let symbolic;
  try {
    symbolic = analyzeSupernodal(a, order, options);
  } catch (error) {
    if (!(error instanceof MemoryLimitError)) throw error;
    return { ...base, fill: NaN, predictedMegabytes: error.bytesNeeded / 1024 ** 2, peakRssMegabytes: peak(), skipped: 'over memory limit' };
  }
  const analyzeSeconds = seconds(start);
  const gflop = symbolic.factorFlops / (real ? 4 : 1) / 1e9;
  const predictedMegabytes = (real ? symbolic.realFactorBytes : symbolic.complexFactorBytes) / 1024 ** 2;
  if (gflop > maxGflop) return { ...base, analyzeSeconds, fill: symbolic.fill, gflop, predictedMegabytes, peakRssMegabytes: peak(), skipped: `over ${maxGflop} GFlop` };
  if (solver === 'ldl') {
    start = performance.now();
    const f = new LdlFactor(a, order);
    const factorSeconds = seconds(start);
    start = performance.now();
    const x = f.solve(b);
    const solveSeconds = seconds(start);
    return { ...base, fill: f.fill, gflop, factorSeconds, solveSeconds, residual: relativeResidual(a, x, b), peakRssMegabytes: peak() };
  }
  start = performance.now();
  const f = new SupernodalLdl(a, symbolic, options);
  const factorSeconds = seconds(start);
  start = performance.now();
  const x = f.solve(b);
  const solveSeconds = seconds(start);
  const bs = [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => edgeBoxRightHandSide(box, seed));
  start = performance.now();
  f.solveMany(bs);
  const solveManySecondsPerRightHandSide = seconds(start) / bs.length;
  return {
    ...base, analyzeSeconds, fill: f.fill, gflop, predictedMegabytes, factorSeconds, solveSeconds, solveManySecondsPerRightHandSide,
    residual: relativeResidual(a, x, b), peakRssMegabytes: peak(),
  };
}

function format(value: number | undefined, digits = 2): string {
  return value === undefined || Number.isNaN(value) ? '-' : value.toFixed(digits);
}

if (process.argv.includes('--single')) {
  const [unknowns, ordering, solver, real, memory, maxGflop] = process.argv.slice(process.argv.indexOf('--single') + 1);
  const result = runOne(Number(unknowns), ordering as OrderingName, solver as SolverName, real === 'real', Number(memory), Number(maxGflop));
  process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
} else {
  const sizes = argument('sizes', '10000,50000,150000,300000').split(',').map(Number);
  const orderings = argument('orderings', 'geometric,amd,separator').split(',') as OrderingName[];
  const ldlMax = Number(argument('ldl-max', '50000'));
  const maxGflop = argument('max-gflop', '20000');
  const memory = argument('memory-mb', '2048');
  const real = process.argv.includes('--real');
  const script = fileURLToPath(import.meta.url);
  console.log(`| unknowns | nnz(A) | solver | ordering | order s | fill nnz(L) | GFlop | predicted MB | factor s | GFlop/s | solve s | solve s/rhs (8) | residual | peak RSS MB |`);
  console.log(`|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`);
  for (const size of sizes) {
    const runs: Array<[OrderingName, SolverName]> = orderings.map((o) => [o, 'supernodal']);
    if (size <= ldlMax) runs.push(['separator', 'ldl']);
    for (const [ordering, solver] of runs) {
      const output = execFileSync(process.execPath, [...process.execArgv, script, '--single', String(size), ordering, solver, real ? 'real' : 'complex', memory, maxGflop], {
        encoding: 'utf8', maxBuffer: 1 << 24, stdio: ['ignore', 'pipe', 'inherit'],
      });
      const line = output.split('\n').find((l) => l.startsWith('RESULT '));
      if (!line) throw new Error(`no result from run ${size} ${ordering} ${solver}`);
      const r = JSON.parse(line.slice(7)) as RunResult;
      const rate = r.gflop !== undefined && r.factorSeconds !== undefined ? r.gflop / r.factorSeconds : undefined;
      console.log(
        `| ${r.unknowns} | ${r.nonzeros} | ${r.solver}${r.real ? ' (real)' : ''} | ${r.ordering} | ${format(r.orderingSeconds)} | ${Number.isNaN(r.fill) ? '-' : (r.fill / 1e6).toFixed(2) + 'M'} | ${format(r.gflop, 1)} | ${format(r.predictedMegabytes, 0)} | ` +
        `${r.skipped ?? format(r.factorSeconds)} | ${format(rate)} | ${format(r.solveSeconds, 3)} | ${format(r.solveManySecondsPerRightHandSide, 3)} | ${r.residual === undefined ? '-' : r.residual.toExponential(1)} | ${format(r.peakRssMegabytes, 0)} |`,
      );
    }
  }
}
