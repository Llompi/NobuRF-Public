import { boxMesh, facesWhere } from '../../src/fem/box_mesh';
import { DrivenSystem, C0_MM_PER_S } from '../../src/fem/driven';
import { stretchAt, stretchedMedium } from '../../src/fem/pml';
function graded(half: number, h0: number, g: number, hmax: number, pml: number, pmlCells: number, fixed: number[] = []) {
  const pos: number[] = [0]; let x = 0, h = h0;
  while (x < half - 1e-9) { h = Math.min(hmax, h); x = Math.min(half, x + h); pos.push(x); h *= g; }
  // snap fixed points
  for (const f of fixed) { let best = 1; for (let i = 1; i < pos.length; i++) if (Math.abs(pos[i] - f) < Math.abs(pos[best] - f)) best = i; pos[best] = f; }
  for (let i = 1; i <= pmlCells; i++) pos.push(half + pml * i / pmlCells);
  const all = [...pos.slice(1).map((p) => -p).reverse(), ...pos];
  return Float64Array.from(all);
}
const f = 3e9, lambda = C0_MM_PER_S / f;
const l = 10;
// FEM_ORDER=2 and FEM_DIPOLE_CASES='[[h0, hmax, inner, pml, pmlCells], ...]' override the defaults.
const order = Number(process.env.FEM_ORDER ?? 1) as 1 | 2;
const cases: Array<readonly [number, number, number, number, number]> = process.env.FEM_DIPOLE_CASES ? JSON.parse(process.env.FEM_DIPOLE_CASES) : [[2.5, 8, 25, 16, 4], [1.25, 6, 25, 16, 4], [2.5, 8, 35, 16, 4]];
for (const [h0, hmax, inner, pml, pmlCells] of cases) {
  const xs = graded(inner, h0, 1.4, hmax, pml, pmlCells);
  const zs = graded(inner, h0, 1.4, hmax, pml, pmlCells, [l / 2]);
  const mesh = boxMesh(xs, xs, zs);
  const outerMax = inner + pml;
  const innerBox = { min: [-inner, -inner, -inner] as [number, number, number], max: [inner, inner, inner] as [number, number, number] };
  const outerBox = { min: [-outerMax, -outerMax, -outerMax] as [number, number, number], max: [outerMax, outerMax, outerMax] as [number, number, number] };
  const tol = 1e-9;
  const outer = Int32Array.from([0, 1, 2].flatMap((ax) => [-outerMax, outerMax].flatMap((v) => [...facesWhere(mesh, (...p) => Math.abs(p[ax] - v) < tol)])));
  const tetCount = mesh.tets.length / 4;
  const materials = (fHz: number) => {
    const k = 2 * Math.PI * fHz / C0_MM_PER_S;
    const eps = new Float64Array(6 * tetCount), nu = new Float64Array(6 * tetCount);
    const s = new Float64Array(6), e = new Float64Array(6), n = new Float64Array(6);
    for (let t = 0; t < tetCount; t++) {
      const c: [number, number, number] = [0, 0, 0];
      for (let v = 0; v < 4; v++) for (let a = 0; a < 3; a++) c[a] += mesh.nodes[3 * mesh.tets[4 * t + v] + a] / 4;
      stretchAt(c, innerBox, outerBox, k, s); stretchedMedium([1, 0], [1, 0], s, e, n);
      eps.set(e, 6 * t); nu.set(n, 6 * t);
    }
    return { eps, nu };
  };
  // dipole: chain of nodes on the z axis from -l/2 to l/2
  const path: number[] = [];
  const nNodes = mesh.nodes.length / 3;
  for (let i = 0; i < nNodes; i++) { const [x, y, z] = [mesh.nodes[3 * i], mesh.nodes[3 * i + 1], mesh.nodes[3 * i + 2]]; if (Math.abs(x) < tol && Math.abs(y) < tol && z >= -l / 2 - tol && z <= l / 2 + tol) path.push(i); }
  path.sort((a, b) => mesh.nodes[3 * a + 2] - mesh.nodes[3 * b + 2]);
  const sys = new DrivenSystem({ mesh, order, pec: { faces: outer }, materials, surfaces: [], ports: [{ kind: 'line', id: 'd', referenceOhm: 50, nodePath: path }] });
  const r = sys.solve(f, [0]);
  const g = r.s[0][0]!; const den = (1 - g[0]) ** 2 + g[1] ** 2;
  const zr = 50 * ((1 - g[0] * g[0] - g[1] * g[1])) / den, zi = 50 * 2 * g[1] / den;
  console.log(`order ${order} h0=${h0} inner=${inner} pml cells ${pmlCells} unk=${r.stats.unknowns} R=${zr.toFixed(4)} X=${zi.toFixed(1)} exact R=${(80 * Math.PI ** 2 * (l / lambda) ** 2).toFixed(4)} factor ${r.stats.factorMs.toFixed(0)} ms fill ${r.stats.fill}`);
}
