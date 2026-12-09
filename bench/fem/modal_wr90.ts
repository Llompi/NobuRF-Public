import { boxMesh, facesWhere, lines } from '../../src/fem/box_mesh';
import { C0_MM_PER_S, DrivenSystem, ETA0_OHM } from '../../src/fem/driven';
import { isotropic, triangleProfileLoad, TRIANGLE_EDGE_NODES } from '../../src/fem/nedelec_tet';
const a = 22.86, b = 10.16, L = 60, tol = 1e-9;
const mesh = boxMesh(lines(0, a, 8), lines(0, b, 4), lines(0, L, 24));
const walls = Int32Array.from([...facesWhere(mesh, (x) => Math.abs(x) < tol), ...facesWhere(mesh, (x) => Math.abs(x - a) < tol), ...facesWhere(mesh, (_x, y) => Math.abs(y) < tol), ...facesWhere(mesh, (_x, y) => Math.abs(y - b) < tol)]);
const T = mesh.tets.length / 4; const eps = new Float64Array(6 * T), nu = new Float64Array(6 * T);
for (let t = 0; t < T; t++) { eps.set(isotropic(1), 6 * t); nu.set(isotropic(1), 6 * t); }
const profile = (x: number): [number, number, number] => [0, Math.sin(Math.PI * x / a), 0];
const modal = (z: number, id: string) => {
  const faces = facesWhere(mesh, (_x, _y, zz) => Math.abs(zz - z) < tol);
  const map = new Map<string, number>(); const load = new Float64Array(3); let N = 0;
  for (let f = 0; f < faces.length / 3; f++) {
    const tri = [faces[3 * f], faces[3 * f + 1], faces[3 * f + 2]];
    N += triangleProfileLoad(mesh.nodes, tri[0], tri[1], tri[2], profile, load);
    TRIANGLE_EDGE_NODES.forEach(([i, j], k) => { const lo = Math.min(tri[i], tri[j]), hi = Math.max(tri[i], tri[j]); const key = lo + ',' + hi; map.set(key, (map.get(key) ?? 0) + (tri[i] < tri[j] ? load[k] : -load[k])); });
  }
  const keys = [...map.keys()];
  const edgeNodes = Int32Array.from(keys.flatMap((k) => k.split(',').map(Number)));
  const g = keys.map((k) => map.get(k)!);
  return { id, edgeNodes, mode: (f: number) => { const k0 = 2 * Math.PI * f / C0_MM_PER_S; const beta = Math.sqrt(k0 * k0 - (Math.PI / a) ** 2); const Z = k0 * ETA0_OHM / beta; const c = 1 / Math.sqrt(Z * N); return { u: { re: Float64Array.from(g, (v) => v * c), im: new Float64Array(g.length) } }; } };
};
const sys = new DrivenSystem({ mesh, pec: { faces: walls }, materials: () => ({ eps, nu }), surfaces: [], ports: [], modalPorts: [modal(0, 'p1'), modal(L, 'p2')] });
for (const f of [8e9, 10e9, 12e9]) {
  const r = sys.solve(f); const s11 = r.s[0][0]!, s21 = r.s[1][0]!;
  const k0 = 2 * Math.PI * f / C0_MM_PER_S; const beta = Math.sqrt(k0 * k0 - (Math.PI / a) ** 2);
  const ph = Math.atan2(s21[1], s21[0]); const ex = -beta * L;
  console.log(f / 1e9, 'S11 dB', (20 * Math.log10(Math.hypot(...s11))).toFixed(1), '|S21|', Math.hypot(...s21).toFixed(5), 'ph err', (Math.atan2(Math.sin(ph - ex), Math.cos(ph - ex)) * 180 / Math.PI).toFixed(3));
}
