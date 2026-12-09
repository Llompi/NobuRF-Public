import { describe, expect, it } from 'vitest';
import { type Csc, type CVec, cvec, LdlFactor, multiply, nestedDissection, norm, SingularMatrixError, toCsc, Triplets } from '../src/fem/sparse';
import { analyzeSupernodal, MemoryLimitError, SupernodalLdl } from '../src/fem/supernodal';
import { approximateMinimumDegree, separatorNestedDissection } from '../src/fem/ordering';
import { edgeBoxMatrix, edgeBoxRightHandSide } from './fem_edge_box';

function relativeResidual(a: Csc, x: CVec, b: CVec): number {
  const r = multiply(a, x);
  for (let k = 0; k < a.n; k++) {
    r.re[k] -= b.re[k];
    r.im[k] -= b.im[k];
  }
  return norm(r) / norm(b);
}

function maxRelativeDifference(x: CVec, y: CVec): number {
  let difference = 0;
  let scale = 0;
  for (let k = 0; k < x.re.length; k++) {
    difference = Math.max(difference, Math.hypot(x.re[k] - y.re[k], x.im[k] - y.im[k]));
    scale = Math.max(scale, Math.hypot(x.re[k], x.im[k]));
  }
  return difference / scale;
}

function isPermutation(p: Int32Array, n: number): boolean {
  if (p.length !== n) return false;
  const seen = new Uint8Array(n);
  for (const v of p) {
    if (v < 0 || v >= n || seen[v]) return false;
    seen[v] = 1;
  }
  return true;
}

/** 5-point Laplacian on an n x n grid plus a complex shift (indefinite for a negative real shift). */
function laplacian(n: number, shiftRe: number, shiftIm: number) {
  const t = new Triplets(n * n);
  const x: number[] = [];
  const y: number[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    x.push(i);
    y.push(j);
    t.add(k, k, 4 + shiftRe, shiftIm);
    if (i > 0) t.add(k, k - 1, -1);
    if (i < n - 1) t.add(k, k + 1, -1);
    if (j > 0) t.add(k, k - n, -1);
    if (j < n - 1) t.add(k, k + n, -1);
  }
  return { a: toCsc(t), x, y };
}

describe('edge-element test matrix', () => {
  it('is symmetric, and its curl-curl part annihilates discrete gradients', () => {
    const box = edgeBoxMatrix(4, 4, 4, { k0: 0 });
    const a = box.a;
    for (let j = 0; j < a.n; j++) {
      for (let p = a.colStart[j]; p < a.colStart[j + 1]; p++) {
        const i = a.row[p];
        let q = a.colStart[i];
        while (q < a.colStart[i + 1] && a.row[q] !== j) q++;
        expect(q).toBeLessThan(a.colStart[i + 1]);
        expect(a.re[q]).toBe(a.re[p]);
        expect(a.im[q]).toBe(a.im[p]);
      }
    }
    // Gradient of the hat function of the interior vertex (2, 2, 2): +1 on edges ending there, -1 on edges starting there.
    const vertex = 2 + 5 * (2 + 5 * 2);
    const g = cvec(a.n);
    let touched = 0;
    for (let k = 0; k < a.n; k++) {
      if (box.edgeHighVertex[k] === vertex) g.re[k] = 1;
      else if (box.edgeLowVertex[k] === vertex) g.re[k] = -1;
      else continue;
      touched++;
    }
    expect(touched).toBe(14); // 6 axis + 6 face-diagonal + 2 body-diagonal edges at a Kuhn vertex
    const sg = multiply(a, g);
    expect(norm(sg)).toBeLessThan(1e-12 * Math.sqrt(touched));
  });
});

describe('orderings', () => {
  const box = edgeBoxMatrix(7, 7, 7);
  it('AMD and separator nested dissection are permutations with less fill than geometric nested dissection', () => {
    const a = box.a;
    const amd = approximateMinimumDegree(a);
    const separator = separatorNestedDissection(a, box.x, box.y, box.z);
    const geometric = nestedDissection(a, box.x, box.y, box.z);
    expect(isPermutation(amd, a.n)).toBe(true);
    expect(isPermutation(separator, a.n)).toBe(true);
    const natural = Int32Array.from({ length: a.n }, (_, k) => k);
    const fill = (p: Int32Array) => analyzeSupernodal(a, p).fill;
    expect(fill(amd)).toBeLessThan(fill(natural));
    expect(fill(separator)).toBeLessThan(fill(geometric));
    expect(fill(amd)).toBeLessThan(fill(geometric));
  });
});

describe('supernodal LDL^T', () => {
  it('matches LdlFactor on a 3D edge-element matrix, for every ordering', () => {
    const box = edgeBoxMatrix(6, 6, 6);
    const a = box.a;
    const b = edgeBoxRightHandSide(box);
    const orders = [
      nestedDissection(a, box.x, box.y, box.z),
      approximateMinimumDegree(a),
      separatorNestedDissection(a, box.x, box.y, box.z),
      Int32Array.from({ length: a.n }, (_, k) => a.n - 1 - k), // any caller permutation works
    ];
    for (const order of orders) {
      const reference = new LdlFactor(a, order);
      const supernodal = new SupernodalLdl(a, order);
      expect(supernodal.fill).toBe(reference.fill);
      const x = supernodal.solve(b);
      expect(maxRelativeDifference(x, reference.solve(b))).toBeLessThan(1e-10);
      expect(relativeResidual(a, x, b)).toBeLessThan(1e-12);
    }
  });

  it('gives the same factor on a thread pool (Node workers), twice on one pool', async () => {
    const { NodeUpdatePool } = await import('../src/node/update_pool');
    const box = edgeBoxMatrix(12, 12, 12);
    const a = box.a;
    const b = edgeBoxRightHandSide(box);
    const order = separatorNestedDissection(a, box.x, box.y, box.z);
    const pool = await NodeUpdatePool.start(3);
    try {
      const single = new SupernodalLdl(a, order).solve(b);
      const pooled = new SupernodalLdl(a, order, { parallel: pool });
      expect(maxRelativeDifference(pooled.solve(b), single)).toBeLessThan(1e-12);
      expect(pooled.symbolic.largestSupernodeColumns ** 3).toBeGreaterThan(2_000_000); // the pool really ran
      // A second factor on the same pool rebinds new arrays (this once hung the CLI sweep).
      const again = new SupernodalLdl(a, order, { parallel: pool });
      expect(maxRelativeDifference(again.solve(b), single)).toBeLessThan(1e-12);
    } finally {
      await pool.close();
    }
  });

  it('stores the factor in float32 on a thread pool and still solves to full accuracy', async () => {
    const { NodeUpdatePool } = await import('../src/node/update_pool');
    const box = edgeBoxMatrix(12, 12, 12);
    const b = edgeBoxRightHandSide(box);
    const order = separatorNestedDissection(box.a, box.x, box.y, box.z);
    const pool = await NodeUpdatePool.start(3);
    try {
      const exact = new SupernodalLdl(box.a, order).solve(b);
      const pooled = new SupernodalLdl(box.a, order, { float32Factor: true, parallel: pool });
      expect(pooled.symbolic.largestSupernodeColumns ** 3).toBeGreaterThan(2_000_000); // the pool really ran
      // The workers wrote the shared float32 arrays: a float32-accurate factor, not garbage and not float64.
      const difference = maxRelativeDifference(pooled.solve(b), exact);
      expect(difference).toBeGreaterThan(1e-9);
      expect(difference).toBeLessThan(1e-3);
      expect(relativeResidual(box.a, pooled.solveRefined(b, 1e-12), b)).toBeLessThan(1e-12);
    } finally {
      await pool.close();
    }
  });

  it('frees a factor\'s shared arrays once the pool unbinds them (idle workers collect)', async () => {
    const { NodeUpdatePool } = await import('../src/node/update_pool');
    const { collectGarbage } = await import('../src/node/collect_garbage');
    const pool = await NodeUpdatePool.start(3);
    try {
      collectGarbage();
      const before = process.memoryUsage().arrayBuffers;
      for (let step = 0; step < 3; step++) {
        pool.bind([pool.allocateFloat64(10_000_000)], [pool.allocateInt32(10)]); // 80 MB each
        pool.bind([], []);
      }
      collectGarbage();
      await new Promise((resolve) => setTimeout(resolve, 100));
      collectGarbage();
      expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(40e6);
    } finally {
      await pool.close();
    }
  });

  it('factors on a WebGPU device in float32 and solves to full accuracy (skipped without an adapter)', async () => {
    const { GpuUpdatePool } = await import('../src/node/gpu_update_pool');
    const pool = await GpuUpdatePool.start().catch(() => null);
    if (!pool) return;
    try {
      const box = edgeBoxMatrix(12, 12, 12);
      const b = edgeBoxRightHandSide(box);
      const order = separatorNestedDissection(box.a, box.x, box.y, box.z);
      const exact = new SupernodalLdl(box.a, order).solve(b);
      for (let pass = 0; pass < 2; pass++) { // twice: rebinding on one pool
        const gpu = new SupernodalLdl(box.a, order, { parallel: pool });
        expect(gpu.approximate).toBe(true);
        expect(maxRelativeDifference(gpu.solve(b), exact)).toBeGreaterThan(1e-9); // the device really ran, in float32
        expect(maxRelativeDifference(gpu.solveRefined(b, 1e-12), exact)).toBeLessThan(1e-10);
      }
    } finally {
      await pool.close();
    }
  });

  it('preconditions GMRES to full accuracy from a float32-stored factor', async () => {
    const { gmres } = await import('../src/fem/krylov');
    const box = edgeBoxMatrix(8, 8, 8);
    const b = edgeBoxRightHandSide(box);
    const order = separatorNestedDissection(box.a, box.x, box.y, box.z);
    const single = new SupernodalLdl(box.a, order, { float32Factor: true });
    expect(relativeResidual(box.a, single.solve(b), b)).toBeGreaterThan(1e-9); // really float32
    const r = gmres(box.a, b, (v) => single.solve(v), 1e-12, 20);
    expect(r.converged).toBe(true);
    expect(r.iterations).toBeLessThan(6);
    expect(single.approximate).toBe(true);
    expect(relativeResidual(box.a, single.solveRefined(b, 1e-12), b)).toBeLessThan(1e-12); // GMRES inside
  });

  it('stops GMRES when told to, and refactors only when finishing would cost more than starting over', async () => {
    const { gmres, shouldRefactor } = await import('../src/fem/krylov');
    const box = edgeBoxMatrix(8, 8, 8);
    const b = edgeBoxRightHandSide(box);
    const identity = (v: CVec) => ({ re: Float64Array.from(v.re), im: Float64Array.from(v.im) });
    const slow = gmres(box.a, b, identity, 1e-10, 30);
    expect(slow.converged).toBe(false);
    expect(slow.iterations).toBe(30);
    const stopped = gmres(box.a, b, identity, 1e-10, 30, (iterations) => iterations === 4);
    expect(stopped.converged).toBe(false);
    expect(stopped.iterations).toBe(4);
    // residuals[i] after i + 1 iterations, falling by `decades[i]` powers of ten per iteration.
    const history = (decades: number[]) => { let log10 = 0; return decades.map((d) => 10 ** (log10 -= d)); };
    const progress = { tolerance: 1e-10, maxIterations: 50, freshSeconds: 20 };
    expect(shouldRefactor({ ...progress, residuals: history([0.1, 0.1, 0.1, 0.1]), seconds: 4 })).toBe(false); // too early to judge
    expect(shouldRefactor({ ...progress, residuals: history(Array(10).fill(0.15)), seconds: 1 })).toBe(true); // needs 67 iterations
    // Fast start, then slow: the recent rate (25 more at 1 s) is judged, not the average (10 more).
    const slowing = history([...Array(5).fill(0.8), ...Array(5).fill(0.2)]);
    expect(shouldRefactor({ ...progress, residuals: slowing, seconds: 10 })).toBe(true);
    expect(shouldRefactor({ ...progress, residuals: slowing, seconds: 5 })).toBe(false); // 25 more at 0.5 s
    // Two iterations left: time already spent does not count.
    expect(shouldRefactor({ ...progress, residuals: history(Array(40).fill(0.24)), seconds: 400 })).toBe(false);
  });

  it('restarts GMRES when the true residual misses what the recurrence promised', async () => {
    const { gmres } = await import('../src/fem/krylov');
    const box = edgeBoxMatrix(8, 8, 8);
    const b = edgeBoxRightHandSide(box);
    const single = new SupernodalLdl(box.a, separatorNestedDissection(box.a, box.x, box.y, box.z), { float32Factor: true });
    // A preconditioner with 1e-4 relative noise: one cycle reaches 1e-12 by its recurrence but not in fact.
    let seed = 1;
    const noise = () => { seed = (seed * 16807) % 2147483647; return 1 + 1e-4 * (seed / 2147483647 - 0.5); };
    let calls = 0;
    const result = gmres(box.a, b, (v) => { calls++; const x = single.solve(v); return { re: x.re.map((t) => t * noise()), im: x.im.map((t) => t * noise()) }; }, 1e-12, 60);
    expect(result.converged).toBe(true);
    expect(relativeResidual(box.a, result.x, b)).toBeLessThan(1e-12);
    expect(calls).toBeGreaterThan(result.iterations + 1); // more than one cycle
  });

  it('refactors in reusingFactorize when GMRES on the kept factor gives up', async () => {
    const { reusingFactorize } = await import('../src/fem/krylov');
    const box = edgeBoxMatrix(8, 8, 8);
    const b = edgeBoxRightHandSide(box);
    const order = separatorNestedDissection(box.a, box.x, box.y, box.z);
    const reuse = reusingFactorize((a, perm) => new SupernodalLdl(a, perm, { float32Factor: true }), { maxIterations: 8 });
    reuse(box.a, order).solveRefined(b);
    // A diagonal shift, like a change of frequency: small is reused, large refactors.
    const shifted = (by: number): Csc => {
      const re = Float64Array.from(box.a.re);
      for (let j = 0; j < box.a.n; j++) for (let p = box.a.colStart[j]; p < box.a.colStart[j + 1]; p++) if (box.a.row[p] === j) re[p] += by * Math.abs(re[p]);
      return { ...box.a, re };
    };
    const near = shifted(1e-5);
    expect(relativeResidual(near, reuse(near, order).solveRefined(b), b)).toBeLessThan(1e-9);
    expect(reuse.stats).toMatchObject({ factorizations: 1, reusedSolves: 1 });
    const far = shifted(0.5);
    expect(relativeResidual(far, reuse(far, order).solveRefined(b), b)).toBeLessThan(1e-9);
    expect(reuse.stats.factorizations).toBe(2);
  });

  it('solves an indefinite complex 2D system without amalgamation as well', () => {
    const { a, x, y } = laplacian(40, -3.1, 0.2);
    const order = nestedDissection(a, x, y);
    const b = cvec(a.n);
    for (let k = 0; k < a.n; k++) {
      b.re[k] = Math.sin(k);
      b.im[k] = Math.cos(3 * k);
    }
    for (const relaxedAmalgamation of [true, false]) {
      const f = new SupernodalLdl(a, order, { relaxedAmalgamation });
      expect(relativeResidual(a, f.solveRefined(b, 1e-13), b)).toBeLessThan(1e-13);
    }
  });

  it('solves several right-hand sides at once, and refactors a new matrix with the same pattern', () => {
    const box = edgeBoxMatrix(5, 5, 5);
    const a = box.a;
    const order = separatorNestedDissection(a, box.x, box.y, box.z);
    const f = new SupernodalLdl(a, order);
    const bs = [1, 2, 3].map((seed) => edgeBoxRightHandSide(box, seed));
    const many = f.solveMany(bs);
    for (let q = 0; q < bs.length; q++) expect(maxRelativeDifference(many[q], f.solve(bs[q]))).toBeLessThan(1e-13);

    const shifted = edgeBoxMatrix(5, 5, 5, { k0: 7.5 }).a;
    f.refactor(shifted);
    expect(relativeResidual(shifted, f.solveRefined(bs[0], 1e-12), bs[0])).toBeLessThan(1e-12);
    const fresh = new SupernodalLdl(shifted, f.symbolic);
    expect(maxRelativeDifference(fresh.solve(bs[0]), f.solve(bs[0]))).toBeLessThan(1e-13);
  });

  it('throws on a zero pivot, or perturbs it and lets refinement recover', () => {
    // [[0, 1], [1, 0]] in natural order has a zero first pivot; the matrix itself is not singular.
    const t = new Triplets(3);
    t.add(0, 1, 1);
    t.add(1, 0, 1);
    t.add(2, 2, 2);
    t.add(1, 1, 1e-30);
    const a = toCsc(t);
    const natural = Int32Array.from([0, 1, 2]);
    expect(() => new SupernodalLdl(a, natural)).toThrow(SingularMatrixError);
    const perturbed = new SupernodalLdl(a, natural, { staticPivotThreshold: 1e-8 });
    expect(perturbed.stats.perturbedPivots).toBe(1);
    // The factor is of a nearby matrix; refinement against the true matrix recovers the solution x = (1, 1, 0.5).
    const b = cvec(3);
    b.re[0] = 1;
    b.re[1] = 1;
    b.re[2] = 1;
    const x = perturbed.solveRefined(b, 1e-12, 4);
    expect(relativeResidual(a, x, b)).toBeLessThan(1e-12);
    expect(x.re[2]).toBeCloseTo(0.5, 12);
  });

  it('refuses before allocating when the factor exceeds the memory limit', () => {
    const box = edgeBoxMatrix(6, 6, 6);
    const order = separatorNestedDissection(box.a, box.x, box.y, box.z);
    const needed = analyzeSupernodal(box.a, order).complexFactorBytes;
    expect(needed).toBeGreaterThan(0);
    expect(() => new SupernodalLdl(box.a, order, { memoryLimitBytes: needed - 1 })).toThrow(MemoryLimitError);
    expect(() => new SupernodalLdl(box.a, order, { memoryLimitBytes: needed })).not.toThrow();
  });

  it('budgets a float32 factor at about half the bytes, and checks the limit against that', () => {
    const box = edgeBoxMatrix(6, 6, 6);
    const order = separatorNestedDissection(box.a, box.x, box.y, box.z);
    const { complexFactorBytes, float32FactorBytes } = analyzeSupernodal(box.a, order);
    expect(float32FactorBytes).toBeLessThan(0.6 * complexFactorBytes);
    expect(() => analyzeSupernodal(box.a, order, { float32Factor: true, memoryLimitBytes: float32FactorBytes - 1 })).toThrow(MemoryLimitError);
    const f = new SupernodalLdl(box.a, order, { float32Factor: true, memoryLimitBytes: float32FactorBytes });
    expect(f.stats.factorBytes).toBe(float32FactorBytes);
    expect(f.approximate).toBe(true);
    const b = edgeBoxRightHandSide(box);
    f.refactor(box.a); // reuses the float32 storage
    expect(relativeResidual(box.a, f.solveRefined(b, 1e-12), b)).toBeLessThan(1e-12);
    // A real matrix is factored in float64 real arithmetic whatever the option says.
    const real: Csc = { ...box.a, im: new Float64Array(box.a.im.length) };
    const r = new SupernodalLdl(real, order, { float32Factor: true });
    expect(r.approximate).toBe(false);
    expect(r.stats.factorBytes).toBe(r.symbolic.realFactorBytes);
  });

  it('factors a real matrix in real arithmetic, with the same answers and half the memory', () => {
    const box = edgeBoxMatrix(6, 6, 6);
    const real: Csc = { ...box.a, im: new Float64Array(box.a.im.length) };
    const order = separatorNestedDissection(real, box.x, box.y, box.z);
    const f = new SupernodalLdl(real, order);
    expect(f.stats.realArithmetic).toBe(true);
    expect(f.stats.factorBytes).toBeLessThan(0.55 * f.symbolic.complexFactorBytes);
    const reference = new LdlFactor(real, order);
    const b = edgeBoxRightHandSide(box); // complex right-hand side on a real matrix
    const x = f.solve(b);
    expect(maxRelativeDifference(x, reference.solve(b))).toBeLessThan(1e-10);
    expect(relativeResidual(real, x, b)).toBeLessThan(1e-10); // lossless cavity: worse conditioned than the lossy matrix
    const realB = { re: b.re, im: new Float64Array(real.n) };
    const many = f.solveMany([realB, b]);
    expect(norm({ re: many[0].im, im: many[0].im })).toBe(0);
    expect(maxRelativeDifference(many[1], x)).toBeLessThan(1e-13);
    // Refactoring with a complex matrix of the same pattern switches back to complex arithmetic.
    f.refactor(box.a);
    expect(f.stats.realArithmetic).toBe(false);
    expect(relativeResidual(box.a, f.solve(b), b)).toBeLessThan(1e-12);
  });

  it('splits L into value chunks (the 2^31 index limit) with bit-identical answers, on a pool, real, float32 and many right-hand sides', async () => {
    const { NodeUpdatePool } = await import('../src/node/update_pool');
    const box = edgeBoxMatrix(12, 12, 12);
    const a = box.a;
    const b = edgeBoxRightHandSide(box);
    const order = separatorNestedDissection(a, box.x, box.y, box.z);
    const whole = new SupernodalLdl(a, order);
    expect(whole.symbolic.chunkEntries).toEqual([whole.symbolic.storedEntries]);
    // The largest supernode fixes the smallest chunk that still holds it.
    const { supernodeCount, supernodeStart, rowStart } = whole.symbolic;
    let largest = 0;
    for (let s = 0; s < supernodeCount; s++) {
      const columns = supernodeStart[s + 1] - supernodeStart[s];
      const rows = rowStart[s + 1] - rowStart[s];
      largest = Math.max(largest, columns * rows - (columns * (columns - 1)) / 2);
    }
    const chunkEntries = Math.max(largest, Math.ceil(whole.symbolic.storedEntries / 6));
    const same = (x: CVec, y: CVec) => { expect(Array.from(x.re)).toEqual(Array.from(y.re)); expect(Array.from(x.im)).toEqual(Array.from(y.im)); };

    const chunked = new SupernodalLdl(a, order, { chunkEntries });
    expect(chunked.symbolic.chunkEntries.length).toBeGreaterThan(3);
    expect(chunked.symbolic.chunkEntries.reduce((sum, e) => sum + e, 0)).toBe(whole.symbolic.storedEntries);
    expect(Math.max(...chunked.symbolic.chunkEntries)).toBeLessThanOrEqual(chunkEntries);
    same(chunked.solve(b), whole.solve(b));
    const [first, second] = chunked.solveMany([b, { re: b.im, im: b.re }]);
    const [firstWhole, secondWhole] = whole.solveMany([b, { re: b.im, im: b.re }]);
    same(first, firstWhole);
    same(second, secondWhole);

    const real: Csc = { ...a, im: new Float64Array(a.im.length) };
    same(new SupernodalLdl(real, order, { chunkEntries }).solve(b), new SupernodalLdl(real, order).solve(b));

    const pool = await NodeUpdatePool.start(3);
    try {
      const pooled = new SupernodalLdl(a, order, { chunkEntries, parallel: pool });
      expect(pooled.symbolic.largestSupernodeColumns ** 3).toBeGreaterThan(2_000_000); // the pool really ran
      expect(maxRelativeDifference(pooled.solve(b), whole.solve(b))).toBeLessThan(1e-12);
      const float32 = new SupernodalLdl(a, order, { chunkEntries, parallel: pool, float32Factor: true });
      const float32Whole = new SupernodalLdl(a, order, { parallel: pool, float32Factor: true });
      expect(maxRelativeDifference(float32.solve(b), float32Whole.solve(b))).toBeLessThan(1e-6);
      expect(relativeResidual(a, float32.solveRefined(b, 1e-12), b)).toBeLessThan(1e-12);
    } finally {
      await pool.close();
    }
    // A supernode larger than a chunk is split into column panels that each fit one.
    const panelEntries = Math.ceil(largest / 3);
    const panels = new SupernodalLdl(a, order, { chunkEntries: panelEntries });
    expect(panels.symbolic.supernodeCount).toBeGreaterThan(whole.symbolic.supernodeCount);
    expect(Math.max(...panels.symbolic.chunkEntries)).toBeLessThanOrEqual(panelEntries);
    expect(panels.symbolic.factorFlops).toBeLessThan(1.01 * whole.symbolic.factorFlops);
    expect(maxRelativeDifference(panels.solve(b), whole.solve(b))).toBeLessThan(1e-10);
    expect(() => analyzeSupernodal(a, order, { chunkEntries: 2 })).toThrow(MemoryLimitError);
  });

  it('rejects an ordering that is not a permutation', () => {
    const box = edgeBoxMatrix(3, 3, 3);
    const bad = new Int32Array(box.a.n);
    expect(() => new SupernodalLdl(box.a, bad)).toThrow(/permutation/);
  });
});
