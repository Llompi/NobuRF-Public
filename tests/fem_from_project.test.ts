import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseProject } from '../src/project/schema';
import { defaultEigenMesh, eigenModelOfProject, EIGEN_CELLS_PER_WAVELENGTH } from '../src/fem/from_project';
import { BOX_FACES, edgeAt, layoutOf, pecWalls, uniformTensor } from '../src/fem/brick3d';
import { solveEigenmodes } from '../src/fem/eigenmode';

describe('project to eigenmode model', () => {
  it('makes copper only of edges the FDTD model holds at zero (no metal at the board corners)', () => {
    const project = parseProject(JSON.parse(readFileSync('examples/patch-5g8.json', 'utf8')));
    const { model, fdtd: voxels } = eigenModelOfProject(project, { mesh: defaultEigenMesh(project) });
    const l = layoutOf(model.mesh);
    const nodes = l.nx * l.ny * l.nz;
    let interiorPec = 0;
    for (let id = 0; id < l.edges; id++) {
      if (!model.pec[id]) continue;
      const { axis, i, j, k } = edgeAt(l, id);
      const onWall = (axis !== 0 && (i === 0 || i === l.nx - 1)) || (axis !== 1 && (j === 0 || j === l.ny - 1)) || (axis !== 2 && (k === 0 || k === l.nz - 1));
      if (onWall) continue;
      interiorPec++;
      expect(voxels.eCurl[axis * nodes + i + l.nx * (j + l.ny * k)]).toBe(0);
    }
    expect(interiorPec).toBeGreaterThan(0);
  });
});

describe('eigenmode mesh refinement', () => {
  it('solves the same box at every refinement (air margins fixed in mm, PML scaled with the cells)', () => {
    const project = parseProject(JSON.parse(readFileSync('examples/patch-5g8.json', 'utf8')));
    const boxes = [1, 1.5, 2].map((refine) => {
      const { model, fdtd } = eigenModelOfProject(project, { mesh: defaultEigenMesh(project, refine) });
      const { x, y, z } = model.mesh;
      const f = fdtd.cpml.faces;
      return {
        inner: [x[f.xLow], x[x.length - 1 - f.xHigh], y[f.yLow], y[y.length - 1 - f.yHigh], z[f.zLow], z[z.length - 1 - f.zHigh]],
        pmlX: x[f.xLow] - x[0],
      };
    });
    for (const b of boxes.slice(1)) {
      b.inner.forEach((v, n) => expect(Math.abs(v - boxes[0].inner[n])).toBeLessThan(1e-9));
      // The PML keeps its cell count per default cell; its graded first cells make the thickness differ a little.
      expect(Math.abs(b.pmlX / boxes[0].pmlX - 1)).toBeLessThan(0.15);
    }
  });

  it('refuses a refinement that does not give whole cells of air and PML', () => {
    const project = parseProject(JSON.parse(readFileSync('examples/patch-5g8.json', 'utf8')));
    expect(() => eigenModelOfProject(project, { mesh: defaultEigenMesh(project, 1.3) })).toThrow(/whole cells/);
  });
});

describe('default eigenmode mesh sizing (audit F2)', () => {
  it('meets 15 cells per wavelength at f_max in the board material, and in air outside it', () => {
    const project = parseProject(JSON.parse(readFileSync('examples/patch-5g8.json', 'utf8')));
    const { model, fdtd } = eigenModelOfProject(project, { mesh: defaultEigenMesh(project) });
    const lambda0 = 299_792_458e3 / (project.analysis.f_max_ghz * 1e9);
    const lambdaBoard = lambda0 / Math.sqrt(4.4);
    const f = fdtd.cpml.faces;
    // Inner box only: the PML has its own cells.
    const check = (lines: Float64Array, low: number, high: number, boardLo: number, boardHi: number) => {
      for (let n = low; n < lines.length - 1 - high; n++) {
        const cell = lines[n + 1] - lines[n];
        const onBoard = lines[n] >= boardLo - 1e-9 && lines[n + 1] <= boardHi + 1e-9;
        expect(cell).toBeLessThanOrEqual((onBoard ? lambdaBoard : lambda0) / 15 + 1e-9);
      }
    };
    check(model.mesh.x, f.xLow, f.xHigh, -12, 12);
    check(model.mesh.y, f.yLow, f.yHigh, -12, 12);
    // The board's dielectric in z (gnd at 0, top at 1.5 mm).
    check(model.mesh.z, f.zLow, f.zHigh, 0, 1.5);
  });

  it('has the dispersion error the default rule states: 0.73 % for a wave along a mesh axis, 0.37 % along a diagonal', () => {
    // Lowest-order bricks with consistent mass on a uniform mesh: a box mode's discrete k^2 is the sum over
    // axes of the 1D linear-element eigenvalue (6 / h^2) (1 - cos theta) / (2 + cos theta), theta = k_axis h.
    const oneD = (theta: number, h: number) => (6 / h ** 2) * (1 - Math.cos(theta)) / (2 + Math.cos(theta));
    const epsR = 4.4;
    const c = 299_792_458e3 / Math.sqrt(epsR);
    // First check that formula on a solved box: TE101 of an a x b x d PEC box filled with eps_r, h = 1 mm.
    const [a, b, d, h] = [9, 4, 7, 1];
    const lines = (len: number) => Float64Array.from({ length: len / h + 1 }, (_, k) => k * h);
    const mesh = { x: lines(a), y: lines(b), z: lines(d) };
    const l = layoutOf(mesh);
    const model = { mesh, eps: uniformTensor(l.cells, epsR), nu: uniformTensor(l.cells, 1), pec: pecWalls(l, new Uint8Array(l.edges), BOX_FACES) };
    const exactGHz = (c / 2) * Math.hypot(1 / a, 1 / d) / 1e9;
    const solved = solveEigenmodes(model, { count: 1, nearGHz: exactGHz }).modes[0].fGHz;
    const predicted = (c * Math.sqrt(oneD((Math.PI * h) / a, h) + oneD((Math.PI * h) / d, h))) / (2 * Math.PI) / 1e9;
    expect(Math.abs(solved / predicted - 1)).toBeLessThan(1e-9);
    // Then the rule: 15 cells per wavelength, wave along an axis and along a face diagonal.
    const theta = (2 * Math.PI) / EIGEN_CELLS_PER_WAVELENGTH;
    const axis = Math.sqrt(oneD(theta, 1)) / theta - 1;
    const diagonal = Math.sqrt(2 * oneD(theta / Math.SQRT2, 1)) / theta - 1;
    expect(axis).toBeCloseTo(0.0073, 4);
    expect(diagonal).toBeCloseTo(0.0037, 4);
  });
});

describe('eigenmode copper loss coverage (audit F4)', () => {
  const withCopper = (file: string) => {
    const json = JSON.parse(readFileSync(file, 'utf8'));
    for (const layer of json.stackup) if (layer.type === 'copper') layer.material = 'copper';
    return parseProject(json);
  };

  it('says so when via walls are left lossless, so Q_conductor reads high', () => {
    const project = withCopper('examples/textbook/pozar-3.3-wr90-wall-short.json');
    const { warnings } = eigenModelOfProject(project, { mesh: defaultEigenMesh(project) });
    expect(warnings.some((w) => /normal to the board .* lossless/.test(w))).toBe(true);
  });

  it('gives no such warning when all copper is in sheets', () => {
    const project = withCopper('examples/patch-5g8.json');
    const { warnings } = eigenModelOfProject(project, { mesh: defaultEigenMesh(project) });
    expect(warnings.some((w) => /normal to the board/.test(w))).toBe(false);
  });
});
