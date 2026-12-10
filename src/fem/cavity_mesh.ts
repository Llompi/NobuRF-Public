/**
 * Tetrahedral meshes of closed cavities whose boundary nodes lie on the true
 * wall: box, circular cylinder (axis z) and sphere.
 *
 * Box: uniform bricks, each split into the six Kuhn tetrahedra (the paths
 * from corner 000 to corner 111 along the axes); every brick uses the same
 * main diagonal, so the mesh is conforming.
 *
 * Cylinder: a disk triangulated with hexagonal-lattice topology (ring i of n
 * holds 6 i nodes equally spaced on the circle of radius R i / n; 6 n^2
 * near-equilateral triangles in all), extruded
 * through uniform z planes by extrudeTriangulation (tet_mesh.ts). The outer
 * ring lies on the wall.
 *
 * Sphere: the cube [-1, 1]^3 in Kuhn-split bricks, every node mapped by the
 * radial projection p -> R p |p|_inf / |p|_2, which sends the cube shell
 * |p|_inf = r onto the sphere of radius R r: the cube surface lands on the
 * wall, and the map's Jacobian is nowhere singular. The Kuhn diagonal of
 * each brick runs outward from the cube's center, so every tetrahedron holds
 * the brick's inner corner, which lies on a smaller shell: no tetrahedron has
 * all four nodes on one sphere (with a single low-to-high diagonal, the
 * bricks of seven octants would have both diagonal ends on the outer shell
 * and give flat tetrahedra once mapped).
 *
 * Straight-sided tetrahedra with their wall nodes on the surface still miss
 * a curved wall between nodes by a sag of about h^2 / (8 R): an O(h^2)
 * geometry error, whatever the element order.
 */
import { extrudeTriangulation } from './tet_mesh';

export type Vec3 = [number, number, number];

export interface CavityMesh {
  /** x, y, z per node (mm). */
  nodes: Float64Array;
  /** Four node ids per tetrahedron. */
  tets: Int32Array;
  /** Mesh size h (mm) that scales by the refinement ratio between levels. */
  hMm: number;
}

/**
 * Kuhn tetrahedra of an (nx x ny x nz)-cell grid whose node id is
 * i + (nx + 1) (j + (ny + 1) k). Each brick is cut along its main diagonal,
 * run from low to high index on every axis, or, with `outward`, from the
 * corner nearer the grid's center to the farther one on each axis (a brick
 * on the middle plane of an odd grid takes the low-to-high direction). A
 * shared face's diagonal depends only on the directions of its own two axes,
 * which both bricks share, so either way the mesh is conforming.
 */
function kuhnTets(nx: number, ny: number, nz: number, outward = false): Int32Array {
  const id = (i: number, j: number, k: number) => i + (nx + 1) * (j + (ny + 1) * k);
  const paths = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const cells = [nx, ny, nz];
  const tets = new Int32Array(4 * 6 * nx * ny * nz);
  let t = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const low = [i, j, k];
    // +1: the diagonal starts at the brick's low corner on that axis; -1: at its high corner.
    const direction = low.map((c, a) => (outward && 2 * c + 1 < cells[a] ? -1 : 1));
    for (const path of paths) {
      const at = low.map((c, a) => (direction[a] > 0 ? c : c + 1));
      tets[t++] = id(at[0], at[1], at[2]);
      for (const axis of path) {
        at[axis] += direction[axis];
        tets[t++] = id(at[0], at[1], at[2]);
      }
    }
  }
  return tets;
}

/** Box [0, a] x [0, b] x [0, d] in cells (nx, ny, nz). */
export function boxMesh(size: Vec3, cells: Vec3): CavityMesh {
  const [nx, ny, nz] = cells;
  const nodes = new Float64Array(3 * (nx + 1) * (ny + 1) * (nz + 1));
  let n = 0;
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    nodes[n++] = (size[0] * i) / nx;
    nodes[n++] = (size[1] * j) / ny;
    nodes[n++] = (size[2] * k) / nz;
  }
  return { nodes, tets: kuhnTets(nx, ny, nz), hMm: Math.max(size[0] / nx, size[1] / ny, size[2] / nz) };
}

/** Disk of radius r in `rings` rings: points (x, y) and triangles (hexagonal-lattice topology). */
export function diskTriangulation(radius: number, rings: number): { points: Float64Array; triangles: Int32Array } {
  if (!(Number.isInteger(rings) && rings >= 1)) throw new Error(`disk needs a whole number of rings >= 1, got ${rings}`);
  const start = (i: number) => (i === 0 ? 0 : 1 + 3 * i * (i - 1));
  const count = 1 + 3 * rings * (rings + 1);
  const points = new Float64Array(2 * count);
  for (let i = 1; i <= rings; i++) {
    for (let q = 0; q < 6 * i; q++) {
      const angle = (2 * Math.PI * q) / (6 * i);
      const r = (radius * i) / rings;
      points[2 * (start(i) + q)] = r * Math.cos(angle);
      points[2 * (start(i) + q) + 1] = r * Math.sin(angle);
    }
  }
  const node = (i: number, q: number) => (i === 0 ? 0 : start(i) + (q % (6 * i)));
  const triangles: number[] = [];
  for (let i = 1; i <= rings; i++) {
    for (let s = 0; s < 6; s++) {
      // Sector s: outer nodes s i + k (k = 0..i), inner nodes s (i - 1) + k (k = 0..i-1).
      for (let k = 0; k < i; k++) triangles.push(node(i, s * i + k), node(i, s * i + k + 1), node(i - 1, s * (i - 1) + k));
      for (let k = 0; k < i - 1; k++) triangles.push(node(i - 1, s * (i - 1) + k), node(i, s * i + k + 1), node(i - 1, s * (i - 1) + k + 1));
    }
  }
  return { points, triangles: Int32Array.from(triangles) };
}

/** Cylinder of radius r about the z axis, z in [0, height]: `rings` rings across the radius, `layers` z slabs. */
export function cylinderMesh(radius: number, height: number, rings: number, layers: number): CavityMesh {
  const { points, triangles } = diskTriangulation(radius, rings);
  const planes = Array.from({ length: layers + 1 }, (_, k) => (height * k) / layers);
  const { nodes, tets } = extrudeTriangulation(points, triangles, planes);
  return { nodes, tets, hMm: Math.max(radius / rings, height / layers) };
}

/** Sphere of radius r centered on the origin: the cube [-1, 1]^3 in `cells`^3 bricks, mapped radially. */
export function sphereMesh(radius: number, cells: number): CavityMesh {
  if (!(Number.isInteger(cells) && cells >= 2)) throw new Error(`sphere needs a whole number of cells >= 2 per cube side, got ${cells}`);
  const m = cells;
  const nodes = new Float64Array(3 * (m + 1) ** 3);
  let n = 0;
  for (let k = 0; k <= m; k++) for (let j = 0; j <= m; j++) for (let i = 0; i <= m; i++) {
    const p = [-1 + (2 * i) / m, -1 + (2 * j) / m, -1 + (2 * k) / m];
    const length = Math.hypot(p[0], p[1], p[2]);
    const scale = length === 0 ? 0 : (radius * Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]))) / length;
    nodes[n++] = p[0] * scale;
    nodes[n++] = p[1] * scale;
    nodes[n++] = p[2] * scale;
  }
  return { nodes, tets: kuhnTets(m, m, m, true), hMm: (2 * radius) / m };
}
