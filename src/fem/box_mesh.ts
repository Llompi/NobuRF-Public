/**
 * Structured tet meshes of a box from its grid lines, for the analytic
 * checks of the FEM solvers: every hex cell is split into six tets around
 * its main diagonal (Kuhn's split), which conforms between neighbouring cells.
 */
import type { DrivenMesh } from './driven';

/** The six tets of a hex with corners numbered by bits (x = 1, y = 2, z = 4): paths from corner 0 to corner 7. */
const KUHN_PATHS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 3, 7], [0, 1, 5, 7], [0, 2, 3, 7], [0, 2, 6, 7], [0, 4, 5, 7], [0, 4, 6, 7],
];

export function boxMesh(xs: ArrayLike<number>, ys: ArrayLike<number>, zs: ArrayLike<number>): DrivenMesh {
  const [nx, ny, nz] = [xs.length, ys.length, zs.length];
  const nodes = new Float64Array(nx * ny * nz * 3);
  const id = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const n = id(i, j, k);
    nodes[3 * n] = xs[i];
    nodes[3 * n + 1] = ys[j];
    nodes[3 * n + 2] = zs[k];
  }
  const tets = new Int32Array((nx - 1) * (ny - 1) * (nz - 1) * 24);
  let t = 0;
  for (let k = 0; k + 1 < nz; k++) for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const corner = (bits: number) => id(i + (bits & 1), j + ((bits >> 1) & 1), k + ((bits >> 2) & 1));
    for (const path of KUHN_PATHS) for (const c of path) tets[t++] = corner(c);
  }
  return { nodes, tets };
}

/** n + 1 evenly spaced values from a to b. */
export const lines = (a: number, b: number, n: number): Float64Array => Float64Array.from({ length: n + 1 }, (_, k) => a + ((b - a) * k) / n);

const FACE_OF_TET: ReadonlyArray<readonly [number, number, number]> = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]];

/** Every distinct tet face whose three nodes all pass `inside` (x, y, z in mm). */
export function facesWhere(mesh: DrivenMesh, inside: (x: number, y: number, z: number) => boolean): Int32Array {
  const { nodes, tets } = mesh;
  const nodeIn = new Uint8Array(nodes.length / 3);
  for (let n = 0; n < nodeIn.length; n++) nodeIn[n] = inside(nodes[3 * n], nodes[3 * n + 1], nodes[3 * n + 2]) ? 1 : 0;
  const seen = new Set<string>();
  const out: number[] = [];
  for (let t = 0; t < tets.length / 4; t++) {
    for (const face of FACE_OF_TET) {
      const tri = face.map((k) => tets[4 * t + k]);
      if (!tri.every((n) => nodeIn[n])) continue;
      const key = [...tri].sort((a, b) => a - b).join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(...tri);
    }
  }
  return Int32Array.from(out);
}
