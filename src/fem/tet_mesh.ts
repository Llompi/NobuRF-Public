/**
 * Layered tetrahedral mesh of a board for the driven FEM solver.
 *
 * Every 2D feature of the project (domain and PML rectangles, board outline,
 * the copper polygons of every layer, via barrels as regular polygons, port
 * and component points, components on a layer) goes into one plane as
 * constraints of a quality constrained Delaunay triangulation (cdt2d.ts),
 * refined near copper. That plane is extruded through z planes at the domain
 * bottom and top, every layer interface, sub-layers of each dielectric,
 * geometrically graded air and uniform PML slabs. Each triangle x slab is a
 * prism split into three tetrahedra by the rule of Dompierre et al. (J.
 * Dompierre, P. Labbe, M.-G. Vallet, R. Camarero, "How to subdivide pyramids,
 * prisms and hexahedra into tetrahedra", 8th International Meshing Roundtable,
 * 1999): each quadrilateral face is cut along the diagonal through its lowest
 * global node index, so neighboring prisms always agree and every prism gives
 * three tetrahedra.
 *
 * Coordinates are mm: x, y board coordinates, z = 0 at the bottom of the
 * stackup (as in rasterise.ts). Copper is a zero-thickness sheet on its
 * layer's z plane, whatever its conductivity (the assembly decides loss).
 * A via is a solid PEC prism: a regular polygon inscribed in the drill circle
 * (its corners on the circle, so it is slightly thinner than the drill),
 * between its two copper layers.
 */

import { locateInPolygon, paint } from '../project/rasterise';
import type { ResolvedProject, Vec2 } from '../project/resolve';
import { fail, FACES, type Face } from '../project/schema';
import { MERGE_TOLERANCE_ABSOLUTE, MERGE_TOLERANCE_RELATIVE, triangulate } from './cdt2d';

/* ------------------------------------------------------------------------ */
/* Generic extrusion                                                         */
/* ------------------------------------------------------------------------ */

export interface ExtrudedMesh {
  /** x, y, z per node; node id = plane * pointCount + point. */
  nodes: Float64Array;
  /** Four node ids per tetrahedron, positive volume. */
  tets: Int32Array;
  /** The triangle each tetrahedron's prism came from. */
  tetColumn: Int32Array;
  /** The slab (between planes k and k + 1) each tetrahedron is in. */
  tetSlab: Int32Array;
}

/** Six times the signed volume of tetrahedron a, b, c, d: positive when (b - a, c - a, d - a) is a right-handed frame. */
function orientedVolume6(nodes: Float64Array, a: number, b: number, c: number, d: number): number {
  const ax = nodes[3 * a], ay = nodes[3 * a + 1], az = nodes[3 * a + 2];
  const bx = nodes[3 * b] - ax, by = nodes[3 * b + 1] - ay, bz = nodes[3 * b + 2] - az;
  const cx = nodes[3 * c] - ax, cy = nodes[3 * c + 1] - ay, cz = nodes[3 * c + 2] - az;
  const dx = nodes[3 * d] - ax, dy = nodes[3 * d + 1] - ay, dz = nodes[3 * d + 2] - az;
  return bx * (cy * dz - cz * dy) - by * (cx * dz - cz * dx) + bz * (cx * dy - cy * dx);
}

/**
 * Extrude a 2D triangulation through increasing z planes into tetrahedra:
 * each triangle x slab is a prism cut into three tetrahedra by the
 * lowest-global-index diagonal rule (module comment), so the mesh is
 * conforming. Triangles may be either orientation; every tetrahedron comes
 * out with positive volume.
 */
export function extrudeTriangulation(points2d: Float64Array, triangles: Int32Array, zPlanes: ArrayLike<number>): ExtrudedMesh {
  const pointCount = points2d.length / 2;
  const triangleCount = triangles.length / 3;
  const planeCount = zPlanes.length;
  if (planeCount < 2) throw new Error(`extrudeTriangulation: needs at least 2 z planes, got ${planeCount}`);
  for (let k = 1; k < planeCount; k++) {
    if (!(zPlanes[k] > zPlanes[k - 1])) throw new Error(`extrudeTriangulation: z planes must increase strictly; plane ${k} is ${zPlanes[k]} after ${zPlanes[k - 1]}`);
  }
  const nodes = new Float64Array(3 * pointCount * planeCount);
  for (let k = 0; k < planeCount; k++) {
    for (let p = 0; p < pointCount; p++) {
      const n = 3 * (k * pointCount + p);
      nodes[n] = points2d[2 * p];
      nodes[n + 1] = points2d[2 * p + 1];
      nodes[n + 2] = zPlanes[k];
    }
  }
  const slabCount = planeCount - 1;
  const tetCount = 3 * triangleCount * slabCount;
  const tets = new Int32Array(4 * tetCount);
  const tetColumn = new Int32Array(tetCount);
  const tetSlab = new Int32Array(tetCount);
  let m = 0;
  const emit = (a: number, b: number, c: number, d: number, column: number, slab: number) => {
    let volume = orientedVolume6(nodes, a, b, c, d);
    if (volume < 0) {
      [c, d] = [d, c];
      volume = -volume;
    }
    if (!(volume > 0)) throw new Error(`extrudeTriangulation: triangle ${column} is degenerate (zero area)`);
    tets[4 * m] = a;
    tets[4 * m + 1] = b;
    tets[4 * m + 2] = c;
    tets[4 * m + 3] = d;
    tetColumn[m] = column;
    tetSlab[m] = slab;
    m++;
  };
  for (let k = 0; k < slabCount; k++) {
    const bottom = k * pointCount;
    const top = (k + 1) * pointCount;
    for (let t = 0; t < triangleCount; t++) {
      let a = triangles[3 * t];
      let b = triangles[3 * t + 1];
      let c = triangles[3 * t + 2];
      // Rotate so a holds the lowest index: it is the lowest node of the prism and of both quad faces through it.
      while (a > b || a > c) [a, b, c] = [b, c, a];
      const [A, B, C] = [a + bottom, b + bottom, c + bottom];
      const [A2, B2, C2] = [a + top, b + top, c + top];
      if (b < c) {
        // Face b-c cut along B-C2.
        emit(A, B, C, C2, t, k);
        emit(A, B, C2, B2, t, k);
      } else {
        // Face b-c cut along C-B2.
        emit(A, B, C, B2, t, k);
        emit(A, B2, C, C2, t, k);
      }
      emit(A, B2, C2, A2, t, k);
    }
  }
  return { nodes, tets, tetColumn, tetSlab };
}

/* ------------------------------------------------------------------------ */
/* Quality                                                                   */
/* ------------------------------------------------------------------------ */

export interface TetQuality {
  /** Smallest dihedral angle of any tetrahedron, degrees (regular: 70.5). */
  minDihedralDeg: number;
  /** Largest dihedral angle of any tetrahedron, degrees; near 180 means a sliver or cap, worst for edge elements. */
  maxDihedralDeg: number;
  /** Largest longest-edge / (2 sqrt(6) inradius); 1 for a regular tetrahedron. */
  maxAspect: number;
  tets: number;
  nodes: number;
  edges: number;
}

/** Smallest dihedral angle and largest aspect ratio over the tetrahedra. */
export function tetShapeQuality(nodes: Float64Array, tets: Int32Array): { minDihedralDeg: number; maxDihedralDeg: number; maxAspect: number } {
  let maxCosine = -1;
  let minCosine = 1;
  let maxAspect = 0;
  const p = new Float64Array(12);
  const normals = new Float64Array(12);
  const faces = [[1, 2, 3], [0, 3, 2], [0, 1, 3], [0, 2, 1]];
  for (let t = 0; t < tets.length / 4; t++) {
    for (let i = 0; i < 4; i++) for (let d = 0; d < 3; d++) p[3 * i + d] = nodes[3 * tets[4 * t + i] + d];
    let areaSum = 0;
    for (let f = 0; f < 4; f++) {
      const [i, j, k] = faces[f];
      const ux = p[3 * j] - p[3 * i], uy = p[3 * j + 1] - p[3 * i + 1], uz = p[3 * j + 2] - p[3 * i + 2];
      const vx = p[3 * k] - p[3 * i], vy = p[3 * k + 1] - p[3 * i + 1], vz = p[3 * k + 2] - p[3 * i + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz);
      areaSum += length / 2;
      normals[3 * f] = nx / length;
      normals[3 * f + 1] = ny / length;
      normals[3 * f + 2] = nz / length;
    }
    // Outward normals (faces listed so that, for positive volume, they point away from the opposite corner).
    for (let f = 0; f < 4; f++) {
      for (let g = f + 1; g < 4; g++) {
        const cosine = -(normals[3 * f] * normals[3 * g] + normals[3 * f + 1] * normals[3 * g + 1] + normals[3 * f + 2] * normals[3 * g + 2]);
        if (cosine > maxCosine) maxCosine = cosine;
        if (cosine < minCosine) minCosine = cosine;
      }
    }
    let longest2 = 0;
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        longest2 = Math.max(longest2, (p[3 * i] - p[3 * j]) ** 2 + (p[3 * i + 1] - p[3 * j + 1]) ** 2 + (p[3 * i + 2] - p[3 * j + 2]) ** 2);
      }
    }
    const volume = Math.abs(orientedVolume6(p, 0, 1, 2, 3)) / 6;
    const inradius = (3 * volume) / areaSum;
    maxAspect = Math.max(maxAspect, Math.sqrt(longest2) / (2 * Math.sqrt(6) * inradius));
  }
  const degrees = (cosine: number) => (Math.acos(Math.max(-1, Math.min(1, cosine))) * 180) / Math.PI;
  return { minDihedralDeg: degrees(maxCosine), maxDihedralDeg: degrees(minCosine), maxAspect };
}

/* ------------------------------------------------------------------------ */
/* Board mesh                                                                */
/* ------------------------------------------------------------------------ */

export type Box3 = { min: [number, number, number]; max: [number, number, number] };

/** Material code of a tetrahedron outside the board (air), see TetMesh.tetMaterial. */
export const MATERIAL_AIR = -1;
/** Material code of a tetrahedron inside a via barrel (PEC). */
export const MATERIAL_PEC = -2;
/** conductorFaceLayer of a PEC domain-boundary face. */
export const CONDUCTOR_DOMAIN_BOUNDARY = -1;

export interface TetMesh {
  /**
   * x, y, z in mm, 3 per node. Planes come first, bottom to top: plane k's
   * nodes are planeNodeOffset[k] + p for the points p of its level's
   * triangulation (levels[zPlaneLevel[k]]). After them come the apex nodes of
   * the transition slabs (one per coarser triangle per transition slab).
   */
  nodes: Float64Array;
  /** Four node ids per tetrahedron, positive orientation. */
  tets: Int32Array;
  /**
   * Stackup index of the dielectric layer a tetrahedron is in (inside the
   * board outline), MATERIAL_AIR outside the outline or above / below the
   * board (PML slabs included: compare with innerBox), MATERIAL_PEC in a via barrel.
   */
  tetMaterial: Int32Array;
  /** The fine-level (`plane`) triangle containing the tetrahedron's centroid in xy, whatever level its slab uses. */
  tetColumn: Int32Array;
  /** Index of the slab (between zPlanes[k] and zPlanes[k + 1]) the tetrahedron is in. */
  tetSlab: Int32Array;
  /** Level of the tetrahedron's slab: its triangulation's level, or for a transition slab the coarser of its two. */
  tetLevel: Int8Array;
  /**
   * Three node ids per conductor triangle: fine-level triangles on a copper
   * layer's plane whose centroid is painted copper on that layer (paint()),
   * then the outer-box faces of every face whose boundary is pec.
   */
  conductorFaces: Int32Array;
  /** Stackup index of each conductor face's copper layer, or CONDUCTOR_DOMAIN_BOUNDARY. */
  conductorFaceLayer: Int32Array;
  /**
   * Per resolved port, in project order: the nodes at its (x, y) from the
   * between[0] layer plane to the between[1] one, consecutive (each pair a
   * vertical mesh edge); for a wide port also every node of its sheet (the
   * points on its segment on each board plane between its layers).
   */
  ports: Array<{ id: string; nodePath: Int32Array; sheetNodes?: Int32Array }>;
  /**
   * Per resolved component, in project order: between layers, a vertical
   * node path as for ports; on a layer, the nodes along from -> to on that
   * layer's plane, consecutive (each pair a mesh edge).
   */
  components: Array<{ id: string; nodePath: Int32Array }>;
  /** Three node ids per triangle of the outermost box's surface (with PML, the PML's outer surface). */
  outerFaces: Int32Array;
  /** Side of each outer face: index into FACES (x_min, x_max, y_min, y_max, z_min, z_max). */
  outerFaceSide: Int32Array;
  /** The domain without PML. */
  innerBox: Box3;
  /** The domain with PML. */
  outerBox: Box3;
  /** The fine-level triangulation (levels[LEVEL_FINE]): the board's planes, where copper, ports and vias are. */
  plane: { points: Float64Array; triangles: Int32Array };
  /**
   * The nested plane triangulations, finest first (LEVEL_FINE, LEVEL_MID,
   * LEVEL_COARSE). Each coarser level's edges are constraints of the next
   * finer one, so every triangle of level L + 1 is exactly the union of the
   * level-L triangles whose parentTriangle is it (null on the coarsest level).
   */
  levels: Array<{ points: Float64Array; triangles: Int32Array; parentTriangle: Int32Array | null }>;
  /** Increasing z of the planes, mm. */
  zPlanes: Float64Array;
  /** Level of each z plane's triangulation. */
  zPlaneLevel: Int8Array;
  /** First node id of each z plane (see nodes). */
  planeNodeOffset: Int32Array;
  /** z plane index of each copper layer, by stackup index (-1 for dielectric layers). */
  layerPlane: Int32Array;
  quality: TetQuality;
}

export interface TetMeshOptions {
  /** Target edge length inside the board outline, mm. Default: the project's mesh.cell. */
  boardSizeMm?: number;
  /** Target edge length in the air (outside the outline, and the largest air dz), mm. Default: the project's mesh.cell. */
  airSizeMm?: number;
  /** Replaces the board / air split as the base size field, mm. */
  cellSizeMm?: (x: number, y: number) => number;
  /** Target edge length at copper and via edges, mm. Default: mesh.graded.edge_cell, else boardSizeMm. */
  edgeSizeMm?: number;
  /** Size growth per mm of distance from copper: size = edgeSizeMm + grading * distance. Default airGrowth - 1 (geometric growth by airGrowth per element). */
  grading?: number;
  /** Fewest sub-layers per dielectric layer. Default mesh.graded.dielectric_cells, else 1. */
  dielectricMinLayers?: number;
  /** Largest ratio between neighboring air slabs. Default mesh.graded.max_growth, else DEFAULT_AIR_GROWTH. */
  airGrowth?: number;
  /** Air between the board and the domain boundary (mm). Defaults: mesh.air_margin_cells times mesh.cell. */
  marginMm?: { xy?: number; below?: number; above?: number };
  /** PML thickness per face, mm, 0 for none. Default: a pml face's cells times mesh.cell, 0 for pec. */
  pmlThicknessMm?: Partial<Record<Face, number>>;
  /** Element layers through each PML. Default: the face's PML cell count, else ceil(thickness / airSizeMm). */
  pmlLayers?: number;
  /** Sides of a via's polygon. Default DEFAULT_VIA_SIDES. */
  viaSides?: number;
  /** Smallest angle of the plane triangulation, degrees (cdt2d). Default cdt2d's. */
  minAngleDeg?: number;
  /** Extra size limit (mm) min'd into the plane size field, e.g. from an error estimate. */
  sizeHint?: (x: number, y: number) => number;
  /** Extra dz limit (mm) at height z, min'd into the dielectric and air slab sizes. */
  zSizeHint?: (z: number) => number;
  /** Most plane vertices the size field may add (cdt2d maxSteinerPoints). Default cdt2d's. */
  maxPlaneSteinerPoints?: number;
}

export const DEFAULT_VIA_SIDES = 12;
/** The project file's conventional max_growth for graded meshes. */
export const DEFAULT_AIR_GROWTH = 1.3;

function positiveOption(name: string, value: number): number {
  if (!(value > 0 && Number.isFinite(value))) throw new Error(`meshBoard: ${name} must be positive and finite, got ${value}`);
  return value;
}

/** Fast distance to the nearest of a set of 2D segments, up to a cap, on a uniform grid. */
class SegmentDistance {
  private readonly cells: Int32Array[];
  private readonly stamps: Int32Array;
  private stamp = 0;
  private readonly nx: number;
  private readonly ny: number;
  private readonly minX: number;
  private readonly minY: number;

  constructor(private readonly segments: Float64Array, private readonly cap: number) {
    const count = segments.length / 4;
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let s = 0; s < count; s++) {
      minX = Math.min(minX, segments[4 * s], segments[4 * s + 2]);
      maxX = Math.max(maxX, segments[4 * s], segments[4 * s + 2]);
      minY = Math.min(minY, segments[4 * s + 1], segments[4 * s + 3]);
      maxY = Math.max(maxY, segments[4 * s + 1], segments[4 * s + 3]);
    }
    this.minX = minX - cap;
    this.minY = minY - cap;
    this.cellSize = cap / 4;
    this.nx = Math.max(1, Math.ceil((maxX - minX + 2 * cap) / this.cellSize));
    this.ny = Math.max(1, Math.ceil((maxY - minY + 2 * cap) / this.cellSize));
    if (this.nx * this.ny > 4_000_000) {
      // Very small cap against a large board: coarser cells keep the grid bounded.
      const scale = Math.sqrt((this.nx * this.ny) / 4_000_000);
      this.cellSize *= scale;
      this.nx = Math.max(1, Math.ceil((maxX - minX + 2 * cap) / this.cellSize));
      this.ny = Math.max(1, Math.ceil((maxY - minY + 2 * cap) / this.cellSize));
    }
    const lists: number[][] = Array.from({ length: this.nx * this.ny }, () => []);
    for (let s = 0; s < count; s++) {
      const [x0, y0, x1, y1] = [segments[4 * s], segments[4 * s + 1], segments[4 * s + 2], segments[4 * s + 3]];
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (this.cellSize / 2)));
      let last = -1;
      for (let k = 0; k <= steps; k++) {
        const cell = this.cellOf(x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps);
        if (cell !== last) lists[cell].push(s);
        last = cell;
      }
    }
    this.cells = lists.map((list) => Int32Array.from(new Set(list)));
    this.stamps = new Int32Array(count);
  }

  private cellSize: number;

  private cellOf(x: number, y: number): number {
    const i = Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.minX) / this.cellSize)));
    const j = Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.minY) / this.cellSize)));
    return j * this.nx + i;
  }

  /** Distance from (x, y) to the nearest segment, or the cap if none is closer. */
  distance(x: number, y: number): number {
    const fi = (x - this.minX) / this.cellSize;
    const fj = (y - this.minY) / this.cellSize;
    if (fi < 0 || fj < 0 || fi >= this.nx || fj >= this.ny) return this.cap;
    const ci = Math.floor(fi);
    const cj = Math.floor(fj);
    let best = this.cap;
    const stamp = ++this.stamp;
    const s = this.segments;
    const maxRing = Math.ceil(this.cap / this.cellSize) + 1;
    for (let ring = 0; ring <= maxRing; ring++) {
      if ((ring - 1) * this.cellSize >= best) break;
      for (let j = cj - ring; j <= cj + ring; j++) {
        if (j < 0 || j >= this.ny) continue;
        const edgeRow = j === cj - ring || j === cj + ring;
        for (let i = ci - ring; i <= ci + ring; i += edgeRow ? 1 : 2 * ring) {
          if (i >= 0 && i < this.nx) {
            for (const k of this.cells[j * this.nx + i]) {
              if (this.stamps[k] === stamp) continue;
              this.stamps[k] = stamp;
              const x0 = s[4 * k], y0 = s[4 * k + 1];
              const ux = s[4 * k + 2] - x0, uy = s[4 * k + 3] - y0;
              const length2 = ux * ux + uy * uy;
              const t = length2 > 0 ? Math.min(1, Math.max(0, ((x - x0) * ux + (y - y0) * uy) / length2)) : 0;
              const d = Math.hypot(x - x0 - t * ux, y - y0 - t * uy);
              if (d < best) best = d;
            }
          }
          if (ring === 0) break;
        }
      }
    }
    return best;
  }
}

/**
 * Steps from 0 to `length` that start at `firstStep` and grow by at most
 * `growth`, capped by maxStepAt(distance covered); scaled down together so
 * they add up to `length` exactly (the ratios between them are kept).
 */
function gradedSteps(length: number, firstStep: number, growth: number, maxStepAt: (covered: number) => number): number[] {
  if (length <= 0) return [];
  const steps: number[] = [];
  let covered = 0;
  let step = Math.min(firstStep, maxStepAt(0));
  while (covered < length) {
    steps.push(step);
    covered += step;
    step = Math.min(step * growth, maxStepAt(covered));
  }
  const scale = length / covered;
  return steps.map((s) => s * scale);
}

/** Copper and via outlines as plane constraints, and the size field around them. */
interface PlaneInput {
  points: number[];
  segments: number[];
  /** x0, y0, x1, y1 per copper or via edge. */
  copperEdges: number[];
}

function addPoint(input: PlaneInput, x: number, y: number): number {
  input.points.push(x, y);
  return input.points.length / 2 - 1;
}

function addClosedPolygon(input: PlaneInput, polygon: Vec2[], copper: boolean): void {
  const first = input.points.length / 2;
  for (const [x, y] of polygon) addPoint(input, x, y);
  for (let k = 0; k < polygon.length; k++) {
    const next = (k + 1) % polygon.length;
    input.segments.push(first + k, first + next);
    if (copper) input.copperEdges.push(polygon[k][0], polygon[k][1], polygon[next][0], polygon[next][1]);
  }
}

function rectangle(x0: number, y0: number, x1: number, y1: number): Vec2[] {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

/** A via's barrel: a regular polygon inscribed in its drill circle, oriented as resolve.ts orients antipads. */
function viaPolygon(xMm: number, yMm: number, radiusMm: number, sides: number): Vec2[] {
  return Array.from({ length: sides }, (_, q): Vec2 => {
    const angle = (2 * Math.PI * (q + 0.5)) / sides;
    return [xMm + radiusMm * Math.cos(angle), yMm + radiusMm * Math.sin(angle)];
  });
}

/**
 * A wide port's segment must not lie within a sliver of a parallel copper
 * edge without being on it: the plane mesher would resolve the sliver with
 * a flood of tiny triangles. It must also be wider than the merge tolerance.
 */
function checkSheetPlacement(r: ResolvedProject, n: number, mergeTolerance: number, edgeSize: number): void {
  const port = r.ports[n];
  const { widthMm, axis } = port.span!;
  const path = `$.ports[${n}]`;
  if (widthMm < 1e3 * mergeTolerance) fail(`${path}.width`, `port "${port.id}" width ${widthMm} mm is too narrow to mesh; leave out width for a line port`);
  const at = axis === 0 ? port.yMm : port.xMm;
  const center = axis === 0 ? port.xMm : port.yMm;
  const [lo, hi] = [center - widthMm / 2, center + widthMm / 2];
  const nearest = { distance: Infinity, at: 0 };
  for (const shapes of Object.values(r.copper)) for (const shape of shapes) {
    const q = shape.polygon;
    for (let k = 0; k < q.length; k++) {
      const [a, b] = [q[k], q[(k + 1) % q.length]];
      if (Math.abs(a[1 - axis] - b[1 - axis]) > mergeTolerance) continue; // not parallel to the sheet
      if (Math.max(a[axis], b[axis]) < lo || Math.min(a[axis], b[axis]) > hi) continue; // no overlap along it
      const distance = Math.abs(a[1 - axis] - at);
      if (distance > mergeTolerance && distance < nearest.distance) Object.assign(nearest, { distance, at: a[1 - axis] });
    }
  }
  if (nearest.distance < edgeSize / 4) {
    const name = axis === 0 ? 'y' : 'x';
    fail(`${path}.${name}`, `port "${port.id}" sheet lies ${+nearest.distance.toPrecision(3)} mm from a copper edge at ${name} = ${+nearest.at.toFixed(6)} mm; put it on that edge or at least ${+(edgeSize / 4).toPrecision(3)} mm from it`);
  }
}

/** Reject what the FEM mesher does not model yet. */
function assertSupported(r: ResolvedProject): void {
  r.ports.forEach((port, n) => {
    if (port.kind !== 'lumped') {
      fail(`$.ports[${n}]`, `port "${port.id}" is a ${port.kind} port; the FEM mesher takes lumped ports only today`);
    }
  });
  for (const layer of r.stackup) {
    if (layer.type === 'copper' && layer.solid !== null) {
      fail(`${layer.path}.solid`, `layer "${layer.name}" is solid copper; the FEM mesher draws copper as sheets only today`);
    }
  }
  r.components.forEach((c, n) => {
    if (c.place.kind === 'layer' && c.place.widthMm !== null) {
      fail(`$.components[${n}].width`, `component "${c.id}" has a width; the FEM mesher models a component on a layer as a line of zero width only today`);
    }
  });
}

/** Level indices of TetMesh.levels. */
export const LEVEL_FINE = 0;
export const LEVEL_MID = 1;
export const LEVEL_COARSE = 2;

/** Growable typed list. */
class Int32List {
  data = new Int32Array(1024);
  length = 0;
  push(v: number): void {
    if (this.length === this.data.length) {
      const grown = new Int32Array(2 * this.data.length);
      grown.set(this.data);
      this.data = grown;
    }
    this.data[this.length++] = v;
  }
  toArray(): Int32Array {
    return this.data.slice(0, this.length);
  }
}

class Float64List {
  data = new Float64Array(1024);
  length = 0;
  push(v: number): void {
    if (this.length === this.data.length) {
      const grown = new Float64Array(2 * this.data.length);
      grown.set(this.data);
      this.data = grown;
    }
    this.data[this.length++] = v;
  }
}

/** Locates points in a triangulation on a uniform grid: the candidate with the largest smallest barycentric coordinate. */
class TriangleLocator {
  private readonly cellStart: Int32Array;
  private readonly cellTriangles: Int32Array;
  private readonly nx: number;
  private readonly ny: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly cell: number;

  constructor(private readonly points: Float64Array, private readonly triangles: Int32Array) {
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let p = 0; p < points.length / 2; p++) {
      minX = Math.min(minX, points[2 * p]);
      maxX = Math.max(maxX, points[2 * p]);
      minY = Math.min(minY, points[2 * p + 1]);
      maxY = Math.max(maxY, points[2 * p + 1]);
    }
    const count = triangles.length / 3;
    this.cell = Math.max(Math.sqrt(((maxX - minX) * (maxY - minY)) / Math.max(1, count)), 1e-12);
    this.minX = minX;
    this.minY = minY;
    this.nx = Math.max(1, Math.ceil((maxX - minX) / this.cell));
    this.ny = Math.max(1, Math.ceil((maxY - minY) / this.cell));
    const ranges = new Int32Array(4 * count);
    const counts = new Int32Array(this.nx * this.ny + 1);
    for (let t = 0; t < count; t++) {
      const xs = [0, 1, 2].map((i) => points[2 * triangles[3 * t + i]]);
      const ys = [0, 1, 2].map((i) => points[2 * triangles[3 * t + i] + 1]);
      const [i0, i1] = [this.column(Math.min(...xs)), this.column(Math.max(...xs))];
      const [j0, j1] = [this.row(Math.min(...ys)), this.row(Math.max(...ys))];
      ranges.set([i0, i1, j0, j1], 4 * t);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) counts[j * this.nx + i + 1]++;
    }
    for (let c = 0; c < this.nx * this.ny; c++) counts[c + 1] += counts[c];
    this.cellStart = counts.slice();
    this.cellTriangles = new Int32Array(counts[this.nx * this.ny]);
    const fill = counts.slice(0, this.nx * this.ny);
    for (let t = 0; t < count; t++) {
      const [i0, i1, j0, j1] = ranges.subarray(4 * t, 4 * t + 4);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.cellTriangles[fill[j * this.nx + i]++] = t;
    }
  }

  private column(x: number): number {
    return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.minX) / this.cell)));
  }

  private row(y: number): number {
    return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.minY) / this.cell)));
  }

  locate(x: number, y: number): number {
    const c = this.row(y) * this.nx + this.column(x);
    let best = -1;
    let bestScore = -Infinity;
    for (let k = this.cellStart[c]; k < this.cellStart[c + 1]; k++) {
      const t = this.cellTriangles[k];
      const score = smallestBarycentric(this.points, this.triangles, t, x, y);
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }
}

/** Smallest barycentric coordinate of (x, y) in triangle t (negative outside). */
function smallestBarycentric(points: Float64Array, triangles: Int32Array, t: number, x: number, y: number): number {
  const [a, b, c] = [triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]];
  const [ax, ay, bx, by, cx, cy] = [points[2 * a], points[2 * a + 1], points[2 * b], points[2 * b + 1], points[2 * c], points[2 * c + 1]];
  const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const la = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area2;
  const lb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area2;
  return Math.min(la, lb, 1 - la - lb);
}

/** Unique edges (low, high point pairs) of a triangulation, and which lie on its boundary. */
function triangulationEdges(triangles: Int32Array, pointCount: number): { pairs: Int32Array; boundary: Uint8Array; index: Map<number, number> } {
  const index = new Map<number, number>();
  const pairs: number[] = [];
  const uses: number[] = [];
  for (let t = 0; t < triangles.length / 3; t++) {
    for (let i = 0; i < 3; i++) {
      const a = triangles[3 * t + i];
      const b = triangles[3 * t + ((i + 1) % 3)];
      const key = Math.min(a, b) * pointCount + Math.max(a, b);
      const e = index.get(key);
      if (e === undefined) {
        index.set(key, pairs.length / 2);
        pairs.push(Math.min(a, b), Math.max(a, b));
        uses.push(1);
      } else {
        uses[e]++;
      }
    }
  }
  return { pairs: Int32Array.from(pairs), boundary: Uint8Array.from(uses, (u) => (u === 1 ? 1 : 0)), index };
}

/** One nested plane triangulation and how it sits in the next coarser one. */
interface PlaneLevel {
  points: Float64Array;
  triangles: Int32Array;
  edges: ReturnType<typeof triangulationEdges>;
  /** Triangle of the next coarser level containing each triangle; null on the coarsest. */
  parentTriangle: Int32Array | null;
  /** Children (triangles of the next finer level) of each triangle, CSR; null on the finest. */
  childStart: Int32Array | null;
  children: Int32Array | null;
  /** For each edge, the next finer level's points along it from its low point to its high point; null on the finest. */
  edgeChains: Int32Array[] | null;
}

/**
 * Triangulate with the coarser level's points and edges as the first input
 * points and segments, then `extra` features, so the result nests in it.
 */
function nestedTriangulation(coarser: PlaneLevel | null, extra: PlaneInput, sizeAt: (x: number, y: number) => number, options: TetMeshOptions, name: string) {
  const points = coarser ? [...coarser.points] : [];
  const segments = coarser ? [...coarser.edges.pairs] : [];
  const offset = points.length / 2;
  points.push(...extra.points);
  for (const s of extra.segments) segments.push(s + offset);
  // The coarser level's edges are soft: kept, but not split for encroachment (cdt2d softSegments).
  const softSegments = new Uint8Array(segments.length / 2);
  softSegments.fill(1, 0, coarser ? coarser.edges.pairs.length / 2 : 0);
  const result = triangulate({
    points: Float64Array.from(points),
    segments: Int32Array.from(segments),
    softSegments,
    sizeAt,
    ...(options.minAngleDeg === undefined ? {} : { minAngleDeg: options.minAngleDeg }),
    ...(options.maxPlaneSteinerPoints === undefined ? {} : { maxSteinerPoints: options.maxPlaneSteinerPoints }),
  });
  if (result.steinerLimitReached) {
    throw new Error(`meshBoard: the ${name} plane triangulation reached its vertex limit before meeting the size field; use larger sizes or raise maxPlaneSteinerPoints`);
  }
  const level: PlaneLevel = {
    points: result.points, triangles: result.triangles, edges: triangulationEdges(result.triangles, result.points.length / 2),
    parentTriangle: null, childStart: null, children: null, edgeChains: null,
  };
  if (coarser) linkLevels(coarser, level, result.segmentEdges, result.segmentOfSubsegment, result.inputPointToNode);
  return { level, inputPointToNode: result.inputPointToNode, extraOffset: offset };
}

/** Parent triangles, children lists and edge chains between a coarser level and the finer one built on it. */
function linkLevels(coarser: PlaneLevel, finer: PlaneLevel, segmentEdges: Int32Array, segmentOfSubsegment: Int32Array, inputPointToNode: Int32Array): void {
  const locator = new TriangleLocator(coarser.points, coarser.triangles);
  const fineCount = finer.triangles.length / 3;
  const parent = new Int32Array(fineCount);
  const fp = finer.points;
  const ft = finer.triangles;
  for (let t = 0; t < fineCount; t++) {
    const x = (fp[2 * ft[3 * t]] + fp[2 * ft[3 * t + 1]] + fp[2 * ft[3 * t + 2]]) / 3;
    const y = (fp[2 * ft[3 * t] + 1] + fp[2 * ft[3 * t + 1] + 1] + fp[2 * ft[3 * t + 2] + 1]) / 3;
    parent[t] = locator.locate(x, y);
    if (parent[t] < 0 || smallestBarycentric(coarser.points, coarser.triangles, parent[t], x, y) < 0) {
      throw new Error('meshBoard: internal error, a finer triangle lies in no coarser triangle');
    }
  }
  finer.parentTriangle = parent;
  const coarseCount = coarser.triangles.length / 3;
  const start = new Int32Array(coarseCount + 1);
  for (let t = 0; t < fineCount; t++) start[parent[t] + 1]++;
  for (let c = 0; c < coarseCount; c++) start[c + 1] += start[c];
  const fill = start.slice(0, coarseCount);
  const children = new Int32Array(fineCount);
  for (let t = 0; t < fineCount; t++) children[fill[parent[t]]++] = t;
  coarser.childStart = start;
  coarser.children = children;
  // Each coarser edge was input segment e of the finer triangulation; chain its subsegments.
  const edgeCount = coarser.edges.pairs.length / 2;
  const byEdge: number[][] = Array.from({ length: edgeCount }, () => []);
  for (let s = 0; s < segmentOfSubsegment.length; s++) {
    const e = segmentOfSubsegment[s];
    if (e < edgeCount) byEdge[e].push(segmentEdges[2 * s], segmentEdges[2 * s + 1]);
  }
  coarser.edgeChains = byEdge.map((pieces, e) => {
    const from = inputPointToNode[coarser.edges.pairs[2 * e]];
    const to = inputPointToNode[coarser.edges.pairs[2 * e + 1]];
    const next = new Map<number, number[]>();
    for (let k = 0; k < pieces.length; k += 2) {
      const [u, v] = [pieces[k], pieces[k + 1]];
      next.set(u, [...(next.get(u) ?? []), v]);
      next.set(v, [...(next.get(v) ?? []), u]);
    }
    const chain = [from];
    let previous = -1;
    while (chain[chain.length - 1] !== to) {
      const here = chain[chain.length - 1];
      const step = (next.get(here) ?? []).find((v) => v !== previous);
      if (step === undefined || chain.length > pieces.length) throw new Error('meshBoard: internal error, a coarser edge is not a chain of finer edges');
      previous = here;
      chain.push(step);
    }
    return Int32Array.from(chain);
  });
}

/**
 * Triangles of a transition column's side face: the finer level's chain
 * f[0..m] on the finer plane under the coarser edge, whose corners on the
 * coarser plane are low (over f[0]) and high (over f[m]), low < high.
 *
 * An undivided face (m = 1) is a quad cut, as every prism face is, along the
 * diagonal through its lowest global node (on the lower plane, nodes have
 * lower ids). A divided face fans each finer piece to the nearer coarser
 * corner (by its midpoint's position along the edge, a tie going to `low`)
 * and joins the two fans by one triangle. Either way the rule reads only the
 * face's own nodes in a fixed order, so the two columns sharing a face, and a
 * prism beside a cone column, cut it the same way.
 */
function sideFaceTriangles(nodes: Float64List, chain: ArrayLike<number>, low: number, high: number, finerBelow: boolean, out: number[]): void {
  if (chain.length === 2) {
    const [f0, f1] = [chain[0], chain[1]];
    if (!finerBelow) out.push(low, high, f1, low, f1, f0);
    else if (f0 < f1) out.push(f0, f1, high, f0, high, low);
    else out.push(f0, f1, low, f1, high, low);
    return;
  }
  const n = nodes.data;
  const first = chain[0];
  const last = chain[chain.length - 1];
  const length = Math.hypot(n[3 * last] - n[3 * first], n[3 * last + 1] - n[3 * first + 1]);
  const along = (v: number) => Math.hypot(n[3 * v] - n[3 * first], n[3 * v + 1] - n[3 * first + 1]) / length;
  let split = chain.length - 1;
  for (let k = 0; k + 1 < chain.length; k++) {
    if ((along(chain[k]) + along(chain[k + 1])) / 2 > 0.5) {
      split = k;
      break;
    }
  }
  for (let k = 0; k + 1 < chain.length; k++) out.push(chain[k], chain[k + 1], k < split ? low : high);
  out.push(chain[split], high, low);
}

/**
 * The three tetrahedra of the prism over lower-plane nodes (a, b, c) and the
 * upper-plane nodes (a2, b2, c2) above them: each quad face is cut along the
 * diagonal through its lowest global node (Dompierre et al.); upper-plane
 * nodes have higher ids, so that is the face's lower node of lower id.
 */
function prismTets(lower: [number, number, number], upper: [number, number, number], emit: (a: number, b: number, c: number, d: number) => void): void {
  let [a, b, c] = lower;
  let [a2, b2, c2] = upper;
  while (a > b || a > c) {
    [a, b, c] = [b, c, a];
    [a2, b2, c2] = [b2, c2, a2];
  }
  if (b < c) {
    emit(a, b, c, c2);
    emit(a, b, c2, b2);
  } else {
    emit(a, b, c, b2);
    emit(a, b2, c, c2);
  }
  emit(a, b2, c2, a2);
}

/** Build the layered tetrahedral mesh of a resolved project (module comment). */
export function meshBoard(r: ResolvedProject, options: TetMeshOptions = {}): TetMesh {
  assertSupported(r);
  const cell = r.cellMm;
  const boardSize = positiveOption('boardSizeMm', options.boardSizeMm ?? cell);
  const airSize = positiveOption('airSizeMm', options.airSizeMm ?? cell);
  const edgeSize = positiveOption('edgeSizeMm', options.edgeSizeMm ?? r.graded?.edgeCellMm ?? boardSize);
  const airGrowth = options.airGrowth ?? r.graded?.maxGrowth ?? DEFAULT_AIR_GROWTH;
  if (!(airGrowth >= 1 && Number.isFinite(airGrowth))) throw new Error(`meshBoard: airGrowth must be at least 1, got ${airGrowth}`);
  const grading = options.grading ?? airGrowth - 1;
  if (!(grading >= 0 && Number.isFinite(grading))) throw new Error(`meshBoard: grading must be non-negative, got ${grading}`);
  // A caller sizing for FEM (boardSizeMm given) sets sub-layers by size; the project's dielectric_cells is an FDTD setting.
  const dielectricMinLayers = options.dielectricMinLayers ?? (options.boardSizeMm !== undefined ? 1 : r.graded?.dielectricCells ?? 1);
  if (!(Number.isInteger(dielectricMinLayers) && dielectricMinLayers >= 1)) throw new Error(`meshBoard: dielectricMinLayers must be a positive integer, got ${dielectricMinLayers}`);
  const viaSides = options.viaSides ?? DEFAULT_VIA_SIDES;
  if (!(Number.isInteger(viaSides) && viaSides >= 3)) throw new Error(`meshBoard: viaSides must be an integer of at least 3, got ${viaSides}`);
  const margin = {
    xy: options.marginMm?.xy ?? r.airMarginCells.xy * cell,
    below: options.marginMm?.below ?? r.airMarginCells.below * cell,
    above: options.marginMm?.above ?? r.airMarginCells.above * cell,
  };
  for (const [side, value] of Object.entries(margin)) {
    if (!(value >= 0 && Number.isFinite(value))) throw new Error(`meshBoard: marginMm.${side} must be non-negative, got ${value}`);
  }
  const pml = {} as Record<Face, { thickness: number; layers: number }>;
  for (const face of FACES) {
    const boundary = r.boundaries[face];
    const thickness = options.pmlThicknessMm?.[face] ?? (boundary.type === 'pml' ? boundary.cells * cell : 0);
    if (!(thickness >= 0 && Number.isFinite(thickness))) throw new Error(`meshBoard: pmlThicknessMm.${face} must be non-negative, got ${thickness}`);
    const layers = options.pmlLayers ?? (boundary.type === 'pml' ? boundary.cells : Math.ceil(thickness / airSize));
    if (thickness > 0 && !(Number.isInteger(layers) && layers >= 1)) throw new Error(`meshBoard: pmlLayers must be a positive integer, got ${layers}`);
    pml[face] = { thickness, layers };
  }
  const zSizeHint = options.zSizeHint;

  // --- z of the stackup: interfaces bottom up, copper layers on them.
  const interfaces: number[] = [0];
  const layerZ: number[] = [];
  for (const layer of r.stackup) {
    const z = interfaces[interfaces.length - 1];
    layerZ.push(z);
    if (layer.type === 'dielectric') interfaces.push(z + layer.thicknessMm);
  }
  const stackTop = interfaces[interfaces.length - 1];
  const copperIndex = new Map<string, number>();
  r.stackup.forEach((layer, n) => {
    if (layer.type === 'copper') copperIndex.set(layer.name, n);
  });

  // --- xy extent: everything drawn, plus the margin and the PML.
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  const include = (x: number, y: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  };
  for (const [x, y] of r.boardOutline) include(x, y);
  for (const shapes of Object.values(r.copper)) for (const s of shapes) for (const [x, y] of s.polygon) include(x, y);
  for (const via of r.vias) {
    include(via.xMm - via.radiusMm, via.yMm - via.radiusMm);
    include(via.xMm + via.radiusMm, via.yMm + via.radiusMm);
  }
  for (const port of r.ports) {
    const half = port.span ? port.span.widthMm / 2 : 0;
    const [hx, hy] = port.span?.axis === 0 ? [half, 0] : [0, half];
    include(port.xMm - hx, port.yMm - hy);
    include(port.xMm + hx, port.yMm + hy);
  }
  for (const { place } of r.components) {
    if (place.kind === 'between') include(place.xMm, place.yMm);
    else if (place.axis === 0) { include(place.fromMm, place.acrossMm); include(place.toMm, place.acrossMm); }
    else { include(place.acrossMm, place.fromMm); include(place.acrossMm, place.toMm); }
  }
  const inner = { x0: minX - margin.xy, y0: minY - margin.xy, x1: maxX + margin.xy, y1: maxY + margin.xy };
  const outer = { x0: inner.x0 - pml.x_min.thickness, y0: inner.y0 - pml.y_min.thickness, x1: inner.x1 + pml.x_max.thickness, y1: inner.y1 + pml.y_max.thickness };

  // --- Size fields of the three levels.
  const baseSize = options.cellSizeMm ?? ((x: number, y: number) => (locateInPolygon(r.boardOutline, x, y) === 'outside' ? airSize : boardSize));
  const coarseSizeAt = () => airSize;
  const midSizeAt = baseSize;

  // --- The boxes and the board outline, in every level; copper and the rest, from FEATURE_LEVEL down.
  const boxes: PlaneInput = { points: [], segments: [], copperEdges: [] };
  addClosedPolygon(boxes, rectangle(outer.x0, outer.y0, outer.x1, outer.y1), false);
  if (outer.x0 < inner.x0 || outer.y0 < inner.y0 || outer.x1 > inner.x1 || outer.y1 > inner.y1) {
    // The inner box and each PML layer interface (per face, its own thickness / layers): the layers resolve the
    // PML across it, so along it the elements may be as long as the air size.
    const sides = (['x_min', 'y_min', 'x_max', 'y_max'] as const).map((face) => pml[face]);
    const deepest = Math.max(...sides.map((f) => (f.thickness > 0 ? f.layers : 0)));
    for (let k = 0; k < deepest; k++) {
      const depth = sides.map((f) => (f.thickness > 0 ? (f.thickness * Math.min(k, f.layers)) / f.layers : 0));
      addClosedPolygon(boxes, rectangle(inner.x0 - depth[0], inner.y0 - depth[1], inner.x1 + depth[2], inner.y1 + depth[3]), false);
    }
  }
  addClosedPolygon(boxes, r.boardOutline, false);
  const input: PlaneInput = { points: [], segments: [], copperEdges: [] };
  for (const shapes of Object.values(r.copper)) for (const s of shapes) addClosedPolygon(input, s.polygon, true);
  const viaPolygons = r.vias.map((via) => viaPolygon(via.xMm, via.yMm, via.radiusMm, viaSides));
  for (const polygon of viaPolygons) addClosedPolygon(input, polygon, true);
  const mergeTolerance = 2 * Math.max(MERGE_TOLERANCE_RELATIVE * Math.hypot(outer.x1 - outer.x0, outer.y1 - outer.y0), MERGE_TOLERANCE_ABSOLUTE);
  const portPoint = r.ports.map((port, n) => {
    const center = addPoint(input, port.xMm, port.yMm);
    if (port.span) {
      // A wide port's sheet stands on this segment through its center.
      checkSheetPlacement(r, n, mergeTolerance, edgeSize);
      const half = port.span.widthMm / 2;
      const end = (sign: number) => (port.span!.axis === 0 ? addPoint(input, port.xMm + sign * half, port.yMm) : addPoint(input, port.xMm, port.yMm + sign * half));
      input.segments.push(end(-1), center, center, end(1));
    }
    return center;
  });
  const componentPoints = r.components.map(({ place }): [number, number] => {
    if (place.kind === 'between') {
      const p = addPoint(input, place.xMm, place.yMm);
      return [p, p];
    }
    const [from, to]: Vec2[] = place.axis === 0
      ? [[place.fromMm, place.acrossMm], [place.toMm, place.acrossMm]]
      : [[place.acrossMm, place.fromMm], [place.acrossMm, place.toMm]];
    const a = addPoint(input, from[0], from[1]);
    const b = addPoint(input, to[0], to[1]);
    input.segments.push(a, b);
    return [a, b];
  });
  const largestBase = Math.max(boardSize, airSize);
  const distanceCap = grading > 0 ? (largestBase - edgeSize) / grading : 0;
  const copperDistance = input.copperEdges.length > 0 && distanceCap > 0 ? new SegmentDistance(Float64Array.from(input.copperEdges), distanceCap) : null;
  const hasCopperEdges = input.copperEdges.length > 0;
  const fineSizeAt = (x: number, y: number) => {
    let size = midSizeAt(x, y);
    // grading 0: edge size everywhere; no distance grid when no base size exceeds the edge size.
    if (hasCopperEdges) size = Math.min(size, grading === 0 ? edgeSize : copperDistance ? edgeSize + grading * copperDistance.distance(x, y) : size);
    if (options.sizeHint) size = Math.min(size, options.sizeHint(x, y));
    return size;
  };
  // Coarse (air size), mid (board / air sizes) and fine (refined at copper) levels, each on the previous one's edges.
  const empty: PlaneInput = { points: [], segments: [], copperEdges: [] };
  // Every level conforms to every feature: had the coarse level only the boxes, its edges would pass close to copper
  // by accident and force tiny finer triangles there (measured: worse angles, no fewer elements).
  const boxesOffset = boxes.points.length / 2;
  const allFeatures: PlaneInput = {
    points: [...boxes.points, ...input.points], segments: [...boxes.segments, ...input.segments.map((q) => q + boxesOffset)], copperEdges: [],
  };
  const coarseBuilt = nestedTriangulation(null, allFeatures, coarseSizeAt, options, 'coarse');
  const midBuilt = nestedTriangulation(coarseBuilt.level, empty, midSizeAt, options, 'mid');
  const fineBuilt = nestedTriangulation(midBuilt.level, empty, fineSizeAt, options, 'fine');
  const [coarse, mid, fine] = [coarseBuilt.level, midBuilt.level, fineBuilt.level];
  const fineNode = (inputPoint: number) => fineBuilt.inputPointToNode[midBuilt.inputPointToNode[coarseBuilt.inputPointToNode[boxesOffset + inputPoint]]];
  const levels = [fine, mid, coarse];
  const points = fine.points;
  const triangles = fine.triangles;
  const pointCount = points.length / 2;
  const triangleCount = triangles.length / 3;

  // --- z planes: the board's at the fine level; air and PML step up a level at a time as their slabs thicken.
  const boardPlanes: number[] = [0];
  const boardSlabs: number[] = [];
  let finestBoardDz = Infinity;
  for (const layer of r.stackup) {
    if (layer.type !== 'dielectric') continue;
    const z0 = boardPlanes[boardPlanes.length - 1];
    const z1 = z0 + layer.thicknessMm;
    let target = boardSize;
    if (zSizeHint) target = Math.min(target, zSizeHint(z0), zSizeHint((z0 + z1) / 2), zSizeHint(z1));
    positiveOption(`zSizeHint near z = ${z0} mm`, target);
    const count = Math.max(dielectricMinLayers, Math.ceil(layer.thicknessMm / target - 1e-9));
    for (let k = 1; k < count; k++) boardPlanes.push(z0 + (layer.thicknessMm * k) / count);
    boardPlanes.push(z1);
    boardSlabs.push(count);
    finestBoardDz = Math.min(finestBoardDz, layer.thicknessMm / count);
  }
  const airMaxStep = (z: number) => (zSizeHint ? Math.min(airSize, zSizeHint(z)) : airSize);
  /**
   * Planes beyond the board, outward, with their levels. The first is fine
   * (at least one fine air slab against the board); then a plane moves up one
   * level once the slab before it, grown once more by airGrowth, would reach
   * the next level's size (boardSizeMm for mid, airSizeMm for coarse), and
   * PML planes move up to coarse. A plane never skips a level, so every
   * transition slab joins neighboring levels.
   */
  const outward = (start: number, sign: 1 | -1, airLength: number, pmlFace: { thickness: number; layers: number }) => {
    // The first air slab is as thick as the copper edge size (or the thinnest board slab, if thicker):
    // tets at a copper edge then have about equal sides, and sub-layering a dielectric does not
    // also shrink every air slab above and below it.
    const steps = gradedSteps(airLength, Math.max(finestBoardDz, edgeSize), airGrowth, (covered) => airMaxStep(start + sign * covered));
    const z: number[] = [];
    let at = start;
    for (const step of steps) z.push((at += sign * step));
    if (z.length > 0) z[z.length - 1] = start + sign * airLength;
    const airCount = z.length;
    const boundary = start + sign * airLength;
    const pmlCount = pmlFace.thickness > 0 ? pmlFace.layers : 0;
    for (let k = 1; k <= pmlCount; k++) z.push(boundary + (sign * pmlFace.thickness * k) / pmlFace.layers);
    const level: number[] = [];
    let previous = LEVEL_FINE;
    let lastZ = start;
    z.forEach((zk, k) => {
      const dz = Math.abs(zk - lastZ);
      lastZ = zk;
      const wanted = k >= airCount ? LEVEL_COARSE : dz * airGrowth >= airSize ? LEVEL_COARSE : dz * airGrowth >= boardSize ? LEVEL_MID : LEVEL_FINE;
      previous = k === 0 ? LEVEL_FINE : Math.min(previous + 1, Math.max(previous, wanted));
      level.push(previous);
    });
    return { z, level };
  };
  const top = outward(stackTop, 1, margin.above, pml.z_max);
  const bottom = outward(0, -1, margin.below, pml.z_min);
  const innerTop = stackTop + margin.above;
  const innerBottom = -margin.below;
  const zPlanes = Float64Array.from([...[...bottom.z].reverse(), ...boardPlanes, ...top.z]);
  const zPlaneLevel = Int8Array.from([...[...bottom.level].reverse(), ...boardPlanes.map(() => LEVEL_FINE), ...top.level]);
  const planeOffset = bottom.z.length;
  const planeCount = zPlanes.length;
  const layerPlane = new Int32Array(r.stackup.length).fill(-1);
  r.stackup.forEach((layer, n) => {
    if (layer.type !== 'copper') return;
    const plane = boardPlanes.indexOf(layerZ[n]);
    if (plane < 0) throw new Error(`meshBoard: internal error, no z plane at copper layer "${layer.name}"`);
    layerPlane[n] = plane + planeOffset;
  });

  // --- Nodes: plane by plane, then the transition apexes.
  const planeNodeOffset = new Int32Array(planeCount + 1);
  for (let k = 0; k < planeCount; k++) planeNodeOffset[k + 1] = planeNodeOffset[k] + levels[zPlaneLevel[k]].points.length / 2;
  const nodes = new Float64List();
  for (let k = 0; k < planeCount; k++) {
    const p = levels[zPlaneLevel[k]].points;
    for (let q = 0; q < p.length / 2; q++) {
      nodes.push(p[2 * q]);
      nodes.push(p[2 * q + 1]);
      nodes.push(zPlanes[k]);
    }
  }

  // --- Tetrahedra.
  const fineCentroidX = new Float64Array(triangleCount);
  const fineCentroidY = new Float64Array(triangleCount);
  for (let t = 0; t < triangleCount; t++) {
    const [a, b, c] = [triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]];
    fineCentroidX[t] = (points[2 * a] + points[2 * b] + points[2 * c]) / 3;
    fineCentroidY[t] = (points[2 * a + 1] + points[2 * b + 1] + points[2 * c + 1]) / 3;
  }
  // Fine descendants of each triangle per level, to name a coarser tet's fine column.
  const descendants: Array<(t: number) => number[]> = [
    (t) => [t],
    (t) => Array.from(mid.children!.subarray(mid.childStart![t], mid.childStart![t + 1])),
    (t) => Array.from(coarse.children!.subarray(coarse.childStart![t], coarse.childStart![t + 1])).flatMap((m) => Array.from(mid.children!.subarray(mid.childStart![m], mid.childStart![m + 1]))),
  ];
  const fineColumnAt = (level: number, t: number, x: number, y: number) => {
    let best = -1;
    let bestScore = -Infinity;
    for (const f of descendants[level](t)) {
      const score = smallestBarycentric(points, triangles, f, x, y);
      if (score > bestScore) {
        bestScore = score;
        best = f;
      }
    }
    return best;
  };
  const tetList = new Int32List();
  const slabList = new Int32List();
  const levelList = new Int32List();
  const levelTriangleList = new Int32List();
  const emit = (a: number, b: number, c: number, d: number, slab: number, level: number, levelTriangle: number) => {
    let volume = orientedVolume6(nodes.data, a, b, c, d);
    if (volume < 0) {
      [c, d] = [d, c];
      volume = -volume;
    }
    if (!(volume > 0)) throw new Error(`meshBoard: internal error, a degenerate tetrahedron in slab ${slab} (level ${level})`);
    tetList.push(a);
    tetList.push(b);
    tetList.push(c);
    tetList.push(d);
    slabList.push(slab);
    levelList.push(level);
    levelTriangleList.push(levelTriangle);
  };
  const outerFaceList: number[] = [];
  const outerSideList: number[] = [];
  const sideOf = (level: PlaneLevel, e: number) => {
    const [lo, hi] = [level.edges.pairs[2 * e], level.edges.pairs[2 * e + 1]];
    const p = level.points;
    const [xa, ya, xb, yb] = [p[2 * lo], p[2 * lo + 1], p[2 * hi], p[2 * hi + 1]];
    const side = xa === outer.x0 && xb === outer.x0 ? 'x_min' : xa === outer.x1 && xb === outer.x1 ? 'x_max'
      : ya === outer.y0 && yb === outer.y0 ? 'y_min' : ya === outer.y1 && yb === outer.y1 ? 'y_max' : null;
    if (side === null) throw new Error(`meshBoard: internal error, plane boundary edge (${xa}, ${ya})-(${xb}, ${yb}) is not on the outer rectangle`);
    return FACES.indexOf(side);
  };
  for (const k of [0, planeCount - 1]) {
    const level = levels[zPlaneLevel[k]];
    const offset = planeNodeOffset[k];
    for (let t = 0; t < level.triangles.length / 3; t++) {
      outerFaceList.push(level.triangles[3 * t] + offset, level.triangles[3 * t + 1] + offset, level.triangles[3 * t + 2] + offset);
      outerSideList.push(FACES.indexOf(k === 0 ? 'z_min' : 'z_max'));
    }
  }
  const sideTriangles: number[] = [];
  const boundaryTriangles: number[] = [];
  for (let k = 0; k + 1 < planeCount; k++) {
    const [lowLevel, highLevel] = [zPlaneLevel[k], zPlaneLevel[k + 1]];
    if (lowLevel === highLevel) {
      // Prisms, cut by the lowest-index rule (as extrudeTriangulation).
      const level = levels[lowLevel];
      const [b0, b1] = [planeNodeOffset[k], planeNodeOffset[k + 1]];
      const tri = level.triangles;
      for (let t = 0; t < tri.length / 3; t++) {
        const [a, b, c] = [tri[3 * t], tri[3 * t + 1], tri[3 * t + 2]];
        prismTets([a + b0, b + b0, c + b0], [a + b1, b + b1, c + b1], (p, q, u, v) => emit(p, q, u, v, k, lowLevel, t));
      }
      for (let e = 0; e < level.edges.pairs.length / 2; e++) {
        if (!level.edges.boundary[e]) continue;
        const [lo, hi] = [level.edges.pairs[2 * e], level.edges.pairs[2 * e + 1]];
        // The face's diagonal runs from its lower node of lower id to the upper node over the other end (prismTets).
        outerFaceList.push(lo + b0, hi + b0, hi + b1, lo + b0, hi + b1, lo + b1);
        const side = sideOf(level, e);
        outerSideList.push(side, side);
      }
      continue;
    }
    // Transition slab: each coarser triangle's column is a convex prism whose finer face is cut into its children;
    // its boundary triangles are coned to an apex at the column's center.
    const finerLevel = Math.min(lowLevel, highLevel);
    const coarserLevel = Math.max(lowLevel, highLevel);
    if (coarserLevel !== finerLevel + 1) throw new Error('meshBoard: internal error, a transition slab skips a level');
    const finerPlane = lowLevel === finerLevel ? k : k + 1;
    const coarserPlane = lowLevel === finerLevel ? k + 1 : k;
    const coarser = levels[coarserLevel];
    const finer = levels[finerLevel];
    const [fOffset, cOffset] = [planeNodeOffset[finerPlane], planeNodeOffset[coarserPlane]];
    const zMid = (zPlanes[k] + zPlanes[k + 1]) / 2;
    const ct = coarser.triangles;
    const cp = coarser.points;
    const coarserPointCount = cp.length / 2;
    const finerBelow = finerPlane === k;
    for (let t = 0; t < ct.length / 3; t++) {
      const corners = [ct[3 * t], ct[3 * t + 1], ct[3 * t + 2]];
      const sideEdges = [0, 1, 2].map((i) => {
        const [u, v] = [corners[i], corners[(i + 1) % 3]];
        return coarser.edges.index.get(Math.min(u, v) * coarserPointCount + Math.max(u, v))!;
      });
      const undivided = coarser.childStart![t + 1] - coarser.childStart![t] === 1 && sideEdges.every((e) => coarser.edgeChains![e].length === 2);
      if (undivided) {
        // The finer face is the coarser triangle itself: a plain prism.
        const finerCorner = corners.map((u) => {
          const e = sideEdges[corners.indexOf(u)];
          const chain = coarser.edgeChains![e];
          return (u === Math.min(coarser.edges.pairs[2 * e], coarser.edges.pairs[2 * e + 1]) ? chain[0] : chain[1]) + fOffset;
        }) as [number, number, number];
        const coarserCorner = corners.map((u) => u + cOffset) as [number, number, number];
        const [lower, upper] = finerBelow ? [finerCorner, coarserCorner] : [coarserCorner, finerCorner];
        prismTets(lower, upper, (p, q, u, v) => emit(p, q, u, v, k, coarserLevel, t));
        for (let i = 0; i < 3; i++) {
          const e = sideEdges[i];
          if (!coarser.edges.boundary[e]) continue;
          const [u, v] = [corners[i], corners[(i + 1) % 3]];
          sideTriangles.length = 0;
          sideFaceTriangles(nodes, Array.from(coarser.edgeChains![e], (q) => q + fOffset), Math.min(u, v) + cOffset, Math.max(u, v) + cOffset, finerBelow, sideTriangles);
          const side = sideOf(coarser, e);
          outerFaceList.push(...sideTriangles);
          for (let f = 0; f < sideTriangles.length / 3; f++) outerSideList.push(side);
        }
        continue;
      }
      boundaryTriangles.length = 0;
      for (let m = coarser.childStart![t]; m < coarser.childStart![t + 1]; m++) {
        const child = coarser.children![m];
        boundaryTriangles.push(finer.triangles[3 * child] + fOffset, finer.triangles[3 * child + 1] + fOffset, finer.triangles[3 * child + 2] + fOffset);
      }
      boundaryTriangles.push(corners[0] + cOffset, corners[1] + cOffset, corners[2] + cOffset);
      for (let i = 0; i < 3; i++) {
        const [u, v] = [corners[i], corners[(i + 1) % 3]];
        const e = sideEdges[i];
        const chain = Array.from(coarser.edgeChains![e], (q) => q + fOffset);
        sideTriangles.length = 0;
        sideFaceTriangles(nodes, chain, Math.min(u, v) + cOffset, Math.max(u, v) + cOffset, finerBelow, sideTriangles);
        boundaryTriangles.push(...sideTriangles);
        if (coarser.edges.boundary[e]) {
          const side = sideOf(coarser, e);
          outerFaceList.push(...sideTriangles);
          for (let s = 0; s < sideTriangles.length / 3; s++) outerSideList.push(side);
        }
      }
      const apex = nodes.length / 3;
      nodes.push((cp[2 * corners[0]] + cp[2 * corners[1]] + cp[2 * corners[2]]) / 3);
      nodes.push((cp[2 * corners[0] + 1] + cp[2 * corners[1] + 1] + cp[2 * corners[2] + 1]) / 3);
      nodes.push(zMid);
      for (let s = 0; s < boundaryTriangles.length; s += 3) emit(boundaryTriangles[s], boundaryTriangles[s + 1], boundaryTriangles[s + 2], apex, k, coarserLevel, t);
    }
  }
  const tets = tetList.toArray();
  const tetSlab = slabList.toArray();
  const tetLevel = Int8Array.from(levelList.toArray());
  const tetLevelTriangle = levelTriangleList.toArray();
  const tetCount = tets.length / 4;
  const nodeArray = nodes.data.slice(0, nodes.length);

  // --- Fine columns and materials.
  const tetColumn = new Int32Array(tetCount);
  for (let m = 0; m < tetCount; m++) {
    if (tetLevel[m] === LEVEL_FINE && zPlaneLevel[tetSlab[m]] === zPlaneLevel[tetSlab[m] + 1]) {
      tetColumn[m] = tetLevelTriangle[m];
      continue;
    }
    let x = 0;
    let y = 0;
    for (let i = 0; i < 4; i++) {
      x += nodeArray[3 * tets[4 * m + i]] / 4;
      y += nodeArray[3 * tets[4 * m + i] + 1] / 4;
    }
    tetColumn[m] = fineColumnAt(tetLevel[m], tetLevelTriangle[m], x, y);
  }
  const insideBoard = new Uint8Array(triangleCount);
  for (let t = 0; t < triangleCount; t++) insideBoard[t] = locateInPolygon(r.boardOutline, fineCentroidX[t], fineCentroidY[t]) === 'inside' ? 1 : 0;
  const slabDielectric = new Int32Array(planeCount - 1).fill(MATERIAL_AIR);
  {
    let slab = planeOffset;
    let dielectric = 0;
    r.stackup.forEach((layer, n) => {
      if (layer.type !== 'dielectric') return;
      for (let k = 0; k < boardSlabs[dielectric]; k++) slabDielectric[slab++] = n;
      dielectric++;
    });
  }
  const viaSlabs: Array<{ from: number; to: number } | null> = new Array(triangleCount).fill(null);
  viaPolygons.forEach((polygon, v) => {
    const via = r.vias[v];
    const [from, to] = [layerPlane[copperIndex.get(via.between[0])!], layerPlane[copperIndex.get(via.between[1])!]];
    for (let t = 0; t < triangleCount; t++) {
      if (Math.abs(fineCentroidX[t] - via.xMm) > via.radiusMm || Math.abs(fineCentroidY[t] - via.yMm) > via.radiusMm) continue;
      if (locateInPolygon(polygon, fineCentroidX[t], fineCentroidY[t]) !== 'inside') continue;
      const existing = viaSlabs[t];
      viaSlabs[t] = existing ? { from: Math.min(existing.from, from), to: Math.max(existing.to, to) } : { from, to };
    }
  });
  const tetMaterial = new Int32Array(tetCount).fill(MATERIAL_AIR);
  for (let m = 0; m < tetCount; m++) {
    const slab = tetSlab[m];
    // Vias run between copper planes, so air slabs hold air only.
    if (slabDielectric[slab] === MATERIAL_AIR) continue;
    if (tetLevel[m] !== LEVEL_FINE) throw new Error('meshBoard: internal error, a board slab is not at the fine level');
    const t = tetColumn[m];
    const via = viaSlabs[t];
    if (via && slab >= via.from && slab < via.to) tetMaterial[m] = MATERIAL_PEC;
    else if (insideBoard[t]) tetMaterial[m] = slabDielectric[slab];
  }

  const outerFaces = Int32Array.from(outerFaceList);
  const outerFaceSide = Int32Array.from(outerSideList);

  // --- Conductors: painted copper on each copper plane, then PEC domain faces.
  const conductorList: number[] = [];
  const conductorLayerList: number[] = [];
  r.stackup.forEach((layer, n) => {
    if (layer.type !== 'copper') return;
    if (zPlaneLevel[layerPlane[n]] !== LEVEL_FINE) throw new Error('meshBoard: internal error, a copper plane is not at the fine level');
    const shapes = r.copper[layer.name];
    const offset = planeNodeOffset[layerPlane[n]];
    for (let t = 0; t < triangleCount; t++) {
      if (!paint(shapes, fineCentroidX[t], fineCentroidY[t])) continue;
      conductorList.push(triangles[3 * t] + offset, triangles[3 * t + 1] + offset, triangles[3 * t + 2] + offset);
      conductorLayerList.push(n);
    }
  });
  for (let f = 0; f < outerFaceSide.length; f++) {
    if (r.boundaries[FACES[outerFaceSide[f]]].type !== 'pec') continue;
    conductorList.push(outerFaces[3 * f], outerFaces[3 * f + 1], outerFaces[3 * f + 2]);
    conductorLayerList.push(CONDUCTOR_DOMAIN_BOUNDARY);
  }

  // --- Ports and components (on the board's planes, all fine).
  const verticalPath = (point: number, layers: [string, string]) => {
    const [from, to] = layers.map((name) => layerPlane[copperIndex.get(name)!]);
    const step = to > from ? 1 : -1;
    const path: number[] = [];
    for (let k = from; ; k += step) {
      path.push(planeNodeOffset[k] + point);
      if (k === to) break;
    }
    return Int32Array.from(path);
  };
  const tolerance = mergeTolerance;
  /** The fine plane points on the line `across` = at, from..to along `along`, sorted along it; each consecutive pair must be a mesh edge. */
  const pointsOnLine = (along: number, at: number, from: number, to: number, what: string) => {
    const across = 1 - along;
    const onLine: number[] = [];
    for (let p = 0; p < pointCount; p++) {
      const u = points[2 * p + along];
      if (Math.abs(points[2 * p + across] - at) <= tolerance && u >= from - tolerance && u <= to + tolerance) onLine.push(p);
    }
    onLine.sort((p, q) => points[2 * p + along] - points[2 * q + along]);
    for (let k = 0; k + 1 < onLine.length; k++) {
      const [a, b] = [onLine[k], onLine[k + 1]];
      if (!fine.edges.index.has(Math.min(a, b) * pointCount + Math.max(a, b))) throw new Error(`meshBoard: internal error, ${what} line is not a chain of mesh edges`);
    }
    return onLine;
  };
  const ports = r.ports.map((port, n) => {
    const nodePath = verticalPath(fineNode(portPoint[n]), port.between);
    if (!port.span) return { id: port.id, nodePath };
    const { widthMm, axis } = port.span;
    const center = axis === 0 ? port.xMm : port.yMm;
    const line = pointsOnLine(axis, axis === 0 ? port.yMm : port.xMm, center - widthMm / 2, center + widthMm / 2, `port "${port.id}" sheet`);
    // The sheet must end on copper of both its layers along its whole width, or its current would have nowhere to go.
    for (const layerName of port.between) {
      const shapes = r.copper[layerName];
      for (let k = 0; k + 1 < line.length; k++) {
        const [a, b] = [line[k], line[k + 1]];
        const [mx, my] = [(points[2 * a] + points[2 * b]) / 2, (points[2 * a + 1] + points[2 * b + 1]) / 2];
        const side = 1e-3 * Math.hypot(points[2 * b] - points[2 * a], points[2 * b + 1] - points[2 * a + 1]);
        const [dx, dy] = axis === 0 ? [0, side] : [side, 0];
        if (!paint(shapes, mx + dx, my + dy) && !paint(shapes, mx - dx, my - dy)) {
          fail(`$.ports[${n}].width`, `port "${port.id}" sheet runs off the copper of layer "${layerName}" near (${+mx.toFixed(4)}, ${+my.toFixed(4)}) mm; a wide port must end on copper of both its layers across its whole width`);
        }
      }
    }
    const [from, to] = port.between.map((name) => layerPlane[copperIndex.get(name)!]).sort((p, q) => p - q);
    const sheetNodes: number[] = [];
    for (let k = from; k <= to; k++) for (const p of line) sheetNodes.push(planeNodeOffset[k] + p);
    return { id: port.id, nodePath, sheetNodes: Int32Array.from(sheetNodes) };
  });
  const components = r.components.map((component, n) => {
    const { place } = component;
    if (place.kind === 'between') return { id: component.id, nodePath: verticalPath(fineNode(componentPoints[n][0]), place.between) };
    const onLine = pointsOnLine(place.axis, place.acrossMm, place.fromMm, place.toMm, `component "${component.id}"`);
    const offset = planeNodeOffset[layerPlane[copperIndex.get(place.layer)!]];
    return { id: component.id, nodePath: Int32Array.from(onLine, (p) => p + offset) };
  });

  const shape = tetShapeQuality(nodeArray, tets);
  return {
    nodes: nodeArray,
    tets,
    tetMaterial,
    tetColumn,
    tetSlab,
    tetLevel,
    conductorFaces: Int32Array.from(conductorList),
    conductorFaceLayer: Int32Array.from(conductorLayerList),
    ports,
    components,
    outerFaces,
    outerFaceSide,
    innerBox: { min: [inner.x0, inner.y0, innerBottom], max: [inner.x1, inner.y1, innerTop] },
    outerBox: { min: [outer.x0, outer.y0, zPlanes[0]], max: [outer.x1, outer.y1, zPlanes[planeCount - 1]] },
    plane: { points, triangles },
    levels: levels.map((level) => ({ points: level.points, triangles: level.triangles, parentTriangle: level.parentTriangle })),
    zPlanes,
    zPlaneLevel,
    planeNodeOffset: planeNodeOffset.slice(0, planeCount),
    layerPlane,
    quality: { ...shape, tets: tetCount, nodes: nodeArray.length / 3, edges: countEdges(nodeArray.length / 3, tets) },
  };
}

/** Unique edges of a tetrahedral mesh, by sorting their node-pair keys. */
export function countEdges(nodeCount: number, tets: Int32Array): number {
  const keys = new Float64Array((6 * tets.length) / 4);
  const pairs = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  let n = 0;
  for (let t = 0; t < tets.length; t += 4) {
    for (const [i, j] of pairs) {
      const [a, b] = [tets[t + i], tets[t + j]];
      keys[n++] = Math.min(a, b) * nodeCount + Math.max(a, b);
    }
  }
  keys.sort();
  let unique = 0;
  for (let k = 0; k < keys.length; k++) if (k === 0 || keys[k] !== keys[k - 1]) unique++;
  return unique;
}
