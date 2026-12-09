import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseProject } from '../src/project/schema';
import { DEFAULT_SIZING } from '../src/fem/project_driven';
import { femRefusals, femSkippedOutputs, solveWorkbenchFem } from '../src/workbench/fem_solve';
import { femFacts } from '../src/workbench/results';
import { touchstoneFile } from '../src/workbench/export';
import type { SolveProgress, SolveStart } from '../src/workbench/solve';

/** The gap-coupled half-wave resonator of fem_project_checks, shrunk to solve in seconds: a two-port with a resonance in the band. */
function smallResonatorJson() {
  const json = JSON.parse(readFileSync('examples/textbook/pozar-6.3-halfwave-resonator.json', 'utf8'));
  for (const side of Object.keys(json.boundaries)) json.boundaries[side] = { type: 'pec' };
  json.mesh.air_margin_cells = { xy: 2, below: 1, above: 4 };
  json.mesh.graded.edge_cell = '0.6000 mm';
  json.analysis.f_min_ghz = 4.2;
  json.analysis.f_max_ghz = 6.2;
  json.analysis.n_freq = 41;
  return json;
}

describe('the workbench FEM solve', () => {
  it('gives the views S, Z and checks from the same solve and Touchstone file as noburf fem', async () => {
    const json = smallResonatorJson();
    const starts: SolveStart[] = [];
    const progress: SolveProgress[] = [];
    const r = await solveWorkbenchFem(JSON.stringify(json), 'cpu', { onStart: (s) => starts.push(s), onProgress: (p) => progress.push(p) }, {
      order: 1, sizing: { ...DEFAULT_SIZING, edgesPerWavelength: 6 }, adaptive: { deltaS: 0.2, maxUnknowns: 60_000, maxPasses: 3 },
    });
    expect(starts).toHaveLength(1);
    expect(starts[0].fem).toEqual({ order: 1, maxUnknowns: 60_000, memoryGib: 2, onDisk: false });
    expect(starts[0].solver).toMatch(/^FEM on CPU, one thread/);
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.every((p) => p.stage === 'fem' && typeof p.femText === 'string')).toBe(true);

    const fem = r.fem!;
    expect(fem.order).toBe(1);
    expect(fem.passes.length).toBeGreaterThanOrEqual(1);
    expect(fem.unknowns).toBe(fem.passes[fem.passes.length - 1].unknowns);
    expect(fem.checks.length).toBeGreaterThan(0);
    // Every port excited: the full S matrix on the project's grid.
    expect(r.excited).toEqual([0, 1]);
    expect(r.s.fGHz).toHaveLength(41);
    expect(r.s.fGHz[0]).toBeCloseTo(4.2, 9);
    expect(r.s.re.flat().every((column) => column !== null && column.length === 41)).toBe(true);
    // Z of each port's run is S_jj's: Z = z0 (1 + S) / (1 - S), read back to S.
    for (const [n, run] of r.runs.entries()) {
      for (const m of [0, 20, 40]) {
        const [zr, zi] = [run.spectrum.zRe[m] / r.z0[n], run.spectrum.zIm[m] / r.z0[n]];
        const den = (zr + 1) ** 2 + zi ** 2;
        expect(((zr * zr + zi * zi - 1) / den)).toBeCloseTo(r.s.re[n][n]![m], 9);
        expect((2 * zi) / den).toBeCloseTo(r.s.im[n][n]![m], 9);
      }
    }
    expect(fem.physics.map((c) => c.name)).toEqual(['passivity', 'reciprocity']);
    // Not converged is said in the warnings and in the exported file's header.
    const notConverged = r.warnings.filter((w) => w.startsWith('Mesh not converged'));
    expect(notConverged.length).toBe(fem.converged ? 0 : 1);
    // Its ports have no width, so when S keeps moving the warnings say that a port width is the cure.
    expect(r.warnings.some((w) => w.startsWith('Ports p1, p2 have no width.'))).toBe(!fem.converged);
    const file = touchstoneFile(r)!;
    expect(file.fileName).toBe(`${json.name.replace(/[^A-Za-z0-9._-]+/g, '_')}.s2p`);
    expect(file.text).toContain('driven FEM (first-order tetrahedral edge elements)');
    expect(file.text).toContain('! ports 1 "p1", 2 "p2"');
    expect(file.text.includes('! WARNING: mesh not converged')).toBe(!fem.converged);
    expect(file.text.split('\n').filter((line) => /^\s*[0-9]/.test(line))).toHaveLength(41);

    const rows = Object.fromEntries(femFacts(fem, r.solveMs));
    expect(rows['Mesh convergence']).toMatch(fem.converged ? /^Settled/ : fem.passes.length === 1 ? /^Not checked/ : /^Still moving/);
    expect(rows['Adaptive passes']).toMatch(new RegExp(`^${fem.passes.length}: `));
    expect(rows['Physics checks']).toBeDefined();
  }, 300_000);

  it('refuses de-embedded ports before meshing, and says which FDTD outputs it skips', () => {
    // The project as published, with its PML faces (a far field needs them).
    const json = JSON.parse(readFileSync('examples/textbook/pozar-6.3-halfwave-resonator.json', 'utf8'));
    json.ports[0].deembed = { length: '2 mm' };
    json.outputs = { ...json.outputs, far_field_ghz: [5], near_field_mm: [3] };
    json.mesh.air_margin_cells = { ...json.mesh.air_margin_cells, below: 4 }; // room for the far field's box
    const project = parseProject(json);
    expect(femRefusals(project)).toEqual([`Port ${json.ports[0].id} asks for de-embedding, which runs with FDTD only. Remove ports[].deembed or solve with FDTD.`]);
    const skipped = femSkippedOutputs(project);
    expect(skipped).toHaveLength(2);
    expect(skipped[0]).toMatch(/far field/);
    expect(skipped[1]).toMatch(/Near-field scans/);
    return expect(solveWorkbenchFem(JSON.stringify(json), 'cpu', { onStart: () => undefined, onProgress: () => undefined })).rejects.toThrow(/de-embedding, which runs with FDTD only/);
  });

  it('refuses ports with different reference impedances before meshing, since its one Touchstone file holds one', () => {
    const json = JSON.parse(readFileSync('examples/textbook/pozar-6.3-halfwave-resonator.json', 'utf8'));
    json.ports[1].reference_impedance_ohm = 75;
    expect(femRefusals(parseProject(json))).toEqual(['The ports have different reference impedances (50, 75 Ω), and the Touchstone file states one; give every port the same reference_impedance_ohm.']);
  });

  it('after one mesh, says S was never compared with a finer one, and gives no port-width advice', async () => {
    const r = await solveWorkbenchFem(JSON.stringify(smallResonatorJson()), 'cpu', { onStart: () => undefined, onProgress: () => undefined }, {
      order: 1, sizing: { ...DEFAULT_SIZING, edgesPerWavelength: 6 }, adaptive: { maxPasses: 1 },
    });
    expect(r.fem!.passes).toHaveLength(1);
    expect(r.fem!.converged).toBe(false);
    expect(Object.fromEntries(femFacts(r.fem!, r.solveMs))['Mesh convergence']).toMatch(/^Not checked: refinement stopped after the first mesh/);
    expect(r.warnings.filter((w) => w.startsWith('Mesh not converged'))).toEqual(['Mesh not converged: refinement stopped after the first mesh, so S was never compared with a finer mesh.']);
    expect(r.warnings.some((w) => w.includes('have no width'))).toBe(false);
    expect(touchstoneFile(r)!.text).toContain('! WARNING: mesh not converged: refinement stopped after the first mesh');
  }, 300_000);
});

describe('a board too big for FEM in the tab', () => {
  it('says how big its first mesh is and how thick the absorbing layers are, before solving anything', async () => {
    const json = JSON.parse(readFileSync('examples/textbook/pozar-6.3-halfwave-resonator.json', 'utf8'));
    const solve = solveWorkbenchFem(JSON.stringify(json), 'cpu', { onStart: () => undefined, onProgress: () => undefined }, { order: 1, adaptive: { maxUnknowns: 1000 } });
    await expect(solve).rejects.toThrow(/^This board's first FEM mesh has [\d,]+ unknowns, more than the 1,000 the app solves in a browser tab\. The absorbing layers around it are \d+ mm thick: their thickness is a fraction of the wavelength at the band's lowest frequency \([\d.]+ GHz\)/);
  });

  it('says how much memory its first factorization needs when that, not the unknown count, is over the limit', async () => {
    const solve = solveWorkbenchFem(JSON.stringify(smallResonatorJson()), 'cpu', { onStart: () => undefined, onProgress: () => undefined }, { order: 1, sizing: { ...DEFAULT_SIZING, edgesPerWavelength: 6 }, memoryGib: 0.001 });
    await expect(solve).rejects.toThrow(/^This board's first FEM mesh has a factorization that needs [\d,]+ MB stored in float32, more than the 1 MB the app gives it in a browser tab\. .* with --float32-factor and a --memory-gb above that/);
  }, 300_000);
});

describe('a board whose mesh is too large to number', () => {
  it('stops with the tetrahedron count instead of a Map overflow (a band from 50 MHz makes metre-thick absorbing layers)', async () => {
    const json = JSON.parse(readFileSync('examples/diff-pair-detour.json', 'utf8'));
    const solve = solveWorkbenchFem(JSON.stringify(json), 'cpu', { onStart: () => undefined, onProgress: () => undefined });
    await expect(solve).rejects.toThrow(/^This board's first FEM mesh has [\d,]+ tetrahedra, too many for the solver to number; the app solves up to 450,000 unknowns in a browser tab\. The absorbing layers around it are 999 mm thick: their thickness is a fraction of the wavelength at the band's lowest frequency \(0\.05 GHz\)/);
  }, 300_000);
});

describe('workbench FEM factor storage', () => {
  const GiB = 1024 ** 3;
  const stubStorage = (free: number, removed: string[]) => vi.stubGlobal('navigator', {
    storage: {
      estimate: async () => ({ quota: free + GiB, usage: GiB }),
      getDirectory: async () => ({ removeEntry: async (name: string) => { removed.push(name); } }),
    },
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock('../src/fem_browser/opfs_chunk_storage'); vi.resetModules(); });

  it('has no storage where the browser offers none (Node)', async () => {
    const { factorStorage } = await import('../src/workbench/fem_solve');
    expect(await factorStorage()).toBeNull();
  });

  it('removes a stopped solve\'s leftover factor, then keeps the factor in memory when the window offers under 4 GiB', async () => {
    const removed: string[] = [];
    stubStorage(3 * GiB, removed);
    const { factorStorage } = await import('../src/workbench/fem_solve');
    const got = await factorStorage();
    expect(removed).toEqual(['workbench-fem-factor.bin', 'fem-factor.bin']);
    expect(got).toEqual({ unavailable: expect.stringContaining(`store only ${Math.round(3 * GiB / 1e6).toLocaleString('en-US')} MB, so the FEM factor stays in memory`) });
  });

  it('blames another tab only when the file is held, and opens the file when there is room', async () => {
    const opens: Error[] = [];
    vi.doMock('../src/fem_browser/opfs_chunk_storage', () => ({ OpfsChunkStorage: { open: async () => { const e = opens.shift(); if (e) throw e; return { close: () => undefined, read: () => undefined, write: () => undefined }; } } }));
    stubStorage(8 * GiB, []);
    const { factorStorage } = await import('../src/workbench/fem_solve');
    const held = Object.assign(new Error('handle is taken'), { name: 'NoModificationAllowedError' });
    opens.push(held, new Error('this browser has no Origin Private File System sync access'));
    expect(await factorStorage()).toEqual({ unavailable: expect.stringContaining('still holds that storage.') });
    expect(await factorStorage()).toEqual({ unavailable: expect.not.stringContaining('still holds') });
    expect(await factorStorage()).toHaveProperty('storage');
  });

  it('says plainly when storage runs out, by error name or message', async () => {
    const { storageFullText } = await import('../src/workbench/fem_solve');
    const { StorageFullError } = await import('../src/fem_browser/opfs_chunk_storage');
    expect(storageFullText(Object.assign(new Error('x'), { name: 'QuotaExceededError' }))).toContain('ran out of storage');
    expect(storageFullText(new StorageFullError('wrote 0 of 4096 bytes'))).toContain('ran out of storage');
    expect(storageFullText(new Error('No space available on device'))).toContain('ran out of storage');
    expect(storageFullText(new Error('GPU update failed'))).toBeNull();
  });
});

describe('FEM examples', () => {
  it('every examples/fem project parses and FEM takes it without refusals', () => {
    const dir = new URL('../examples/fem/', import.meta.url);
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const project = parseProject(JSON.parse(readFileSync(new URL(name, dir), 'utf8')));
      expect(femRefusals(project), name).toEqual([]);
      expect(femSkippedOutputs(project), name).toEqual([]);
    }
  });
});

describe('browser storage running out on a refined pass', () => {
  it('ends refinement with the last mesh that fit, as the memory limit does', async () => {
    const { solveProjectFem } = await import('../src/fem/project_driven');
    const { defaultFactorize } = await import('../src/fem/driven');
    let firstN = 0;
    const factorize = ((a: { n: number }, perm: Int32Array) => {
      firstN ||= a.n;
      if (a.n > firstN) throw Object.assign(new Error('out-of-core factor: wrote 0 of 4096 bytes'), { name: 'StorageFullError' });
      return defaultFactorize(a as never, perm);
    }) as typeof defaultFactorize;
    const result = await solveProjectFem(parseProject(smallResonatorJson()), { order: 1, sizing: { ...DEFAULT_SIZING, edgesPerWavelength: 6 }, adaptive: { maxPasses: 3 }, factorize });
    expect(result.passes.length).toBe(1);
    expect(result.converged).toBe(false);
    expect(JSON.stringify(result)).toContain("the browser's file storage ran out while factoring the next mesh");
  }, 300_000);
});
