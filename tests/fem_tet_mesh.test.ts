import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildFemModel, DEFAULT_SIZING, meshOptionsFor } from '../src/fem/project_driven';
import { rasterise } from '../src/project/rasterise';
import { CONDUCTOR_DOMAIN_BOUNDARY, extrudeTriangulation, LEVEL_COARSE, LEVEL_FINE, LEVEL_MID, MATERIAL_AIR, MATERIAL_PEC, meshBoard, type TetMesh, type TetMeshOptions } from '../src/fem/tet_mesh';
import { resolveProject, type ResolvedProject } from '../src/project/resolve';
import { parseProject, ProjectError } from '../src/project/schema';

const PATCH_FILE = new URL('../examples/patch-5g8-graded.json', import.meta.url);
const SMA_FILE = new URL('../examples/benchmarks/graded/sheen1990-branch-line-coupler-sma.json', import.meta.url);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = (file: URL): any => JSON.parse(readFileSync(file, 'utf8'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const resolveJson = (json: any): ResolvedProject => resolveProject(parseProject(json));

/** Coarse but complete settings so the structural checks stay fast. */
const COARSE: TetMeshOptions = { boardSizeMm: 2, edgeSizeMm: 1, airSizeMm: 4, pmlThicknessMm: { x_min: 3, x_max: 3, y_min: 3, y_max: 3, z_min: 3, z_max: 3 }, pmlLayers: 2 };

function tetVolume(nodes: Float64Array, tets: Int32Array, t: number): number {
  const [a, b, c, d] = [tets[4 * t], tets[4 * t + 1], tets[4 * t + 2], tets[4 * t + 3]];
  const u = [0, 1, 2].map((k) => nodes[3 * b + k] - nodes[3 * a + k]);
  const v = [0, 1, 2].map((k) => nodes[3 * c + k] - nodes[3 * a + k]);
  const w = [0, 1, 2].map((k) => nodes[3 * d + k] - nodes[3 * a + k]);
  return (u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])) / 6;
}

function triangleArea3(nodes: Float64Array, faces: Int32Array, f: number): number {
  const [a, b, c] = [faces[3 * f], faces[3 * f + 1], faces[3 * f + 2]];
  const u = [0, 1, 2].map((k) => nodes[3 * b + k] - nodes[3 * a + k]);
  const v = [0, 1, 2].map((k) => nodes[3 * c + k] - nodes[3 * a + k]);
  return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
}

/** Faces of the tetrahedra (sorted node triples) with how many tetrahedra share each, by sorting. */
function faceCounts(nodeCount: number, tets: Int32Array): Array<{ face: [number, number, number]; count: number }> {
  const tetCount = tets.length / 4;
  const high = new Float64Array(4 * tetCount);
  const low = new Int32Array(4 * tetCount);
  const local = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]];
  for (let t = 0; t < tetCount; t++) {
    for (let f = 0; f < 4; f++) {
      const triple = local[f].map((i) => tets[4 * t + i]).sort((p, q) => p - q);
      high[4 * t + f] = triple[0] * nodeCount + triple[1];
      low[4 * t + f] = triple[2];
    }
  }
  const order = Uint32Array.from({ length: 4 * tetCount }, (_, n) => n).sort((p, q) => high[p] - high[q] || low[p] - low[q]);
  const result: Array<{ face: [number, number, number]; count: number }> = [];
  for (let k = 0; k < order.length;) {
    let m = k + 1;
    while (m < order.length && high[order[m]] === high[order[k]] && low[order[m]] === low[order[k]]) m++;
    const h = high[order[k]];
    const first = Math.floor(h / nodeCount);
    result.push({ face: [first, h - first * nodeCount, low[order[k]]], count: m - k });
    k = m;
  }
  return result;
}

/** Every tetrahedron positive, volumes adding to the outer box, faces shared by 2 tets inside and 1 on the box only, matching outerFaces. */
function checkConformingBox(mesh: TetMesh): void {
  const { nodes, tets } = mesh;
  const nodeCount = nodes.length / 3;
  let volume = 0;
  for (let t = 0; t < tets.length / 4; t++) {
    const v = tetVolume(nodes, tets, t);
    expect(v).toBeGreaterThan(0);
    volume += v;
  }
  const { min, max } = mesh.outerBox;
  const boxVolume = (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
  expect(Math.abs(volume - boxVolume) / boxVolume).toBeLessThan(1e-12);
  const onBox = (n: number) => [0, 1, 2].some((k) => nodes[3 * n + k] === min[k] || nodes[3 * n + k] === max[k]);
  const sameBoxSide = (face: number[]) => [0, 1, 2].some((k) => face.every((n) => nodes[3 * n + k] === min[k]) || face.every((n) => nodes[3 * n + k] === max[k]));
  const boundary = new Set<string>();
  for (const { face, count } of faceCounts(nodeCount, tets)) {
    expect(count === 1 || count === 2).toBe(true);
    if (count === 1) {
      expect(face.every(onBox) && sameBoxSide(face)).toBe(true);
      boundary.add(face.join(','));
    }
  }
  expect(mesh.outerFaces.length / 3).toBe(boundary.size);
  for (let f = 0; f < mesh.outerFaces.length / 3; f++) {
    expect(boundary.has([0, 1, 2].map((i) => mesh.outerFaces[3 * f + i]).sort((p, q) => p - q).join(','))).toBe(true);
  }
}

describe('extrudeTriangulation', () => {
  it('cuts prisms into three positive, conforming tetrahedra filling the volume', () => {
    // Two triangles of either orientation and an irregular vertex numbering.
    const points = Float64Array.from([0, 0, 2, 0, 2, 1, 0, 1, 1, 0.4]);
    const triangles = Int32Array.from([0, 1, 4, 1, 2, 4, 4, 2, 3, 3, 0, 4]);
    const zPlanes = [-1, 0, 0.25, 3];
    const mesh = extrudeTriangulation(points, triangles, zPlanes);
    expect(mesh.tets.length / 4).toBe(3 * 4 * 3);
    let volume = 0;
    for (let t = 0; t < mesh.tets.length / 4; t++) {
      expect(tetVolume(mesh.nodes, mesh.tets, t)).toBeGreaterThan(0);
      volume += tetVolume(mesh.nodes, mesh.tets, t);
    }
    expect(volume).toBeCloseTo(2 * 1 * 4, 12);
    for (const { count } of faceCounts(mesh.nodes.length / 3, mesh.tets)) expect(count === 1 || count === 2).toBe(true);
    expect(mesh.nodes[3 * (2 * 5 + 4) + 2]).toBe(0.25);
    expect(mesh.tetSlab[mesh.tetSlab.length - 1]).toBe(2);
  });

  it('rejects planes that do not increase', () => {
    expect(() => extrudeTriangulation(Float64Array.from([0, 0, 1, 0, 0, 1]), Int32Array.from([0, 1, 2]), [0, 0])).toThrow(/increase/);
  });
});

describe('meshBoard on the 5.8 GHz patch', () => {
  const project = resolveJson(readJson(PATCH_FILE));

  it('is a conforming tetrahedral mesh of the whole box', () => {
    const mesh = meshBoard(project, COARSE);
    checkConformingBox(mesh);
    const outerArea = Array.from({ length: mesh.outerFaces.length / 3 }, (_, f) => triangleArea3(mesh.nodes, mesh.outerFaces, f)).reduce((a, b) => a + b, 0);
    const { min, max } = mesh.outerBox;
    const [dx, dy, dz] = [0, 1, 2].map((k) => max[k] - min[k]);
    expect(outerArea).toBeCloseTo(2 * (dx * dy + dy * dz + dz * dx), 8);
    // Boxes: 1 mm margin and 3 mm PML around the 24 x 24 mm board; 2 mm air below, 12 mm above the 1.5 mm stack.
    expect(mesh.innerBox).toEqual({ min: [-13, -13, -2], max: [13, 13, 13.5] });
    expect(mesh.outerBox).toEqual({ min: [-16, -16, -5], max: [16, 16, 16.5] });
  });

  it('paints exactly the patch and feed on the top layer and the ground plane below', () => {
    const mesh = meshBoard(project, COARSE);
    const areaOn = (layer: number) => {
      let area = 0;
      for (let f = 0; f < mesh.conductorFaceLayer.length; f++) if (mesh.conductorFaceLayer[f] === layer) area += triangleArea3(mesh.nodes, mesh.conductorFaces, f);
      return area;
    };
    // Patch 16 x 12.4 mm plus the 2.5 mm feed from y = -10 to the patch edge at -6.2.
    expect(areaOn(2)).toBeCloseTo(16 * 12.4 + 2.5 * 3.8, 9);
    expect(areaOn(0)).toBeCloseTo(24 * 24, 9);
    for (let f = 0; f < mesh.conductorFaceLayer.length; f++) {
      const z = mesh.zPlanes[mesh.layerPlane[mesh.conductorFaceLayer[f]]];
      for (let i = 0; i < 3; i++) expect(mesh.nodes[3 * mesh.conductorFaces[3 * f + i] + 2]).toBe(z);
    }
    // All boundaries are PML: no PEC domain faces.
    expect(mesh.conductorFaceLayer.includes(CONDUCTOR_DOMAIN_BOUNDARY)).toBe(false);
  });

  it('puts the dielectric inside the board outline between its interfaces, in sub-layers no thicker than the board size', () => {
    const mesh = meshBoard(project, { ...COARSE, boardSizeMm: 0.4 });
    let dielectric = 0;
    for (let t = 0; t < mesh.tetMaterial.length; t++) {
      if (mesh.tetMaterial[t] === 1) dielectric += tetVolume(mesh.nodes, mesh.tets, t);
      else expect(mesh.tetMaterial[t]).toBe(MATERIAL_AIR);
    }
    expect(dielectric).toBeCloseTo(24 * 24 * 1.5, 9);
    const board = [...mesh.zPlanes].filter((z) => z >= 0 && z <= 1.5);
    expect(board[0]).toBe(0);
    expect(board[board.length - 1]).toBe(1.5);
    // A caller sizing for FEM (boardSizeMm given) gets sub-layers by size alone; the project's dielectric_cells (6) only on request.
    expect(board.length - 1).toBe(Math.ceil(1.5 / 0.4));
    const withProjectLayers = meshBoard(project, { ...COARSE, boardSizeMm: 0.4, dielectricMinLayers: 6 });
    expect([...withProjectLayers.zPlanes].filter((z) => z >= 0 && z <= 1.5).length - 1).toBe(6);
    const projectDefaults = meshBoard(project, { ...COARSE, boardSizeMm: undefined });
    expect([...projectDefaults.zPlanes].filter((z) => z >= 0 && z <= 1.5).length - 1).toBe(6);
    // Air slabs grow by at most the project's max_growth (1.3) and never exceed the air size. The first
    // air slab starts at the copper edge size, not at the dielectric sub-layer (tet_mesh.ts), so the
    // board-to-air step is exempt; it is at most edge size / sub-layer.
    const z = mesh.zPlanes;
    const inner = mesh.innerBox;
    const boardFaces = new Set([0, 1.5]);
    for (let k = 1; k + 1 < z.length; k++) {
      const [below, above] = [z[k] - z[k - 1], z[k + 1] - z[k]];
      if (boardFaces.has(z[k])) { expect(Math.max(above, below)).toBeLessThanOrEqual(Math.max(COARSE.edgeSizeMm ?? 0.4, 1.5 / Math.ceil(1.5 / 0.4)) + 1e-9); continue; }
      if (z[k - 1] >= inner.min[2] && z[k + 1] <= inner.max[2]) expect(Math.max(above / below, below / above)).toBeLessThanOrEqual(1.3 + 1e-9);
      expect(above).toBeLessThanOrEqual(4 + 1e-12);
    }
  });

  it('runs the port as a vertical node path from gnd to top at (0, -10)', () => {
    const mesh = meshBoard(project, COARSE);
    expect(mesh.ports.map((p) => p.id)).toEqual(['feed']);
    const path = mesh.ports[0].nodePath;
    const planesInBoard = [...mesh.zPlanes].filter((z) => z >= 0 && z <= 1.5).length;
    expect(path.length).toBe(planesInBoard);
    const pointCount = mesh.plane.points.length / 2;
    for (let k = 0; k < path.length; k++) {
      expect(mesh.nodes[3 * path[k]]).toBeCloseTo(0, 12);
      expect(mesh.nodes[3 * path[k] + 1]).toBeCloseTo(-10, 12);
      if (k > 0) expect(path[k] - path[k - 1]).toBe(pointCount);
    }
    expect(mesh.nodes[3 * path[0] + 2]).toBe(0);
    expect(mesh.nodes[3 * path[path.length - 1] + 2]).toBe(1.5);
  });

  it('reports sizes and timings at the requested settings', () => {
    for (const [boardSizeMm, edgeSizeMm, airSizeMm] of [[1, 0.25, 3], [0.5, 0.25, 3]]) {
      const started = performance.now();
      const mesh = meshBoard(project, { boardSizeMm, edgeSizeMm, airSizeMm });
      const elapsed = performance.now() - started;
      const q = mesh.quality;
      console.log(`patch board ${boardSizeMm} edge ${edgeSizeMm} air ${airSizeMm} mm: ${mesh.plane.triangles.length / 3} plane triangles, ${mesh.zPlanes.length} z planes, ` +
        `${q.nodes} nodes, ${q.tets} tets, ${q.edges} edges, dihedral ${q.minDihedralDeg.toFixed(1)}..${q.maxDihedralDeg.toFixed(1)} deg, aspect <= ${q.maxAspect.toFixed(1)}, ${elapsed.toFixed(0)} ms`);
      expect(q.tets).toBe(mesh.tets.length / 4);
      expect(q.minDihedralDeg).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(15000);
    }
  });

  it('nests its plane levels: every coarser triangle is exactly the union of its children', () => {
    const mesh = meshBoard(project, { ...COARSE, edgeSizeMm: 0.5 });
    const area = (points: Float64Array, triangles: Int32Array, t: number) => {
      const [a, b, c] = [triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]];
      return ((points[2 * b] - points[2 * a]) * (points[2 * c + 1] - points[2 * a + 1]) - (points[2 * b + 1] - points[2 * a + 1]) * (points[2 * c] - points[2 * a])) / 2;
    };
    expect(mesh.levels.length).toBe(3);
    expect(mesh.levels[LEVEL_FINE].points).toBe(mesh.plane.points);
    expect(mesh.levels[LEVEL_COARSE].parentTriangle).toBeNull();
    for (const level of [LEVEL_FINE, LEVEL_MID]) {
      const finer = mesh.levels[level];
      const coarser = mesh.levels[level + 1];
      const sum = new Float64Array(coarser.triangles.length / 3);
      for (let t = 0; t < finer.triangles.length / 3; t++) sum[finer.parentTriangle![t]] += area(finer.points, finer.triangles, t);
      for (let t = 0; t < sum.length; t++) {
        const expected = area(coarser.points, coarser.triangles, t);
        expect(Math.abs(sum[t] - expected)).toBeLessThan(1e-9 * Math.max(1, expected));
      }
      // Every coarser vertex is a finer vertex.
      const finerKeys = new Set<string>();
      for (let p = 0; p < finer.points.length / 2; p++) finerKeys.add(`${finer.points[2 * p]},${finer.points[2 * p + 1]}`);
      for (let p = 0; p < coarser.points.length / 2; p++) expect(finerKeys.has(`${coarser.points[2 * p]},${coarser.points[2 * p + 1]}`)).toBe(true);
    }
    // Coarser levels really are coarser here.
    expect(mesh.levels[LEVEL_COARSE].triangles.length).toBeLessThan(mesh.levels[LEVEL_FINE].triangles.length);
  });

  it('steps through the levels with transition slabs and stays conforming (FEM sizing)', () => {
    const json = readJson(PATCH_FILE);
    const options = meshOptionsFor(parseProject(json), project, DEFAULT_SIZING);
    for (const edgeSizeMm of [options.edgeSizeMm!, 0.95]) {
      const started = performance.now();
      const mesh = meshBoard(project, { ...options, edgeSizeMm });
      const elapsed = performance.now() - started;
      const q = mesh.quality;
      console.log(`patch FEM sizing, edge ${edgeSizeMm} mm: levels ${mesh.levels.map((l) => l.triangles.length / 3).join('/')} triangles, z levels ${Array.from(mesh.zPlaneLevel).join('')}, ` +
        `${q.nodes} nodes, ${q.tets} tets, ${q.edges} edges, dihedral ${q.minDihedralDeg.toFixed(2)}..${q.maxDihedralDeg.toFixed(1)} deg, aspect <= ${q.maxAspect.toFixed(1)}, ${elapsed.toFixed(0)} ms`);
      checkConformingBox(mesh);
      const levels = Array.from(mesh.zPlaneLevel);
      expect(levels).toContain(LEVEL_MID);
      expect(levels).toContain(LEVEL_COARSE);
      // Never more than one level between neighboring planes; the board's planes and one air plane each side are fine.
      for (let k = 1; k < levels.length; k++) expect(Math.abs(levels[k] - levels[k - 1])).toBeLessThanOrEqual(1);
      const boardPlanes = [...mesh.zPlanes].flatMap((z, k) => (z >= 0 && z <= 1.5 ? [k] : []));
      for (const k of [boardPlanes[0] - 1, ...boardPlanes, boardPlanes[boardPlanes.length - 1] + 1]) expect(levels[k]).toBe(LEVEL_FINE);
      // Outside the fine slabs everything is air, and each tet's column is the fine triangle under its centroid.
      const fine = mesh.plane;
      for (let t = 0; t < mesh.tets.length / 4; t++) {
        if (mesh.tetLevel[t] !== LEVEL_FINE) expect(mesh.tetMaterial[t]).toBe(MATERIAL_AIR);
        if (t % 7 !== 0) continue;
        const centroid = [0, 1].map((c) => [0, 1, 2, 3].reduce((sum, i) => sum + mesh.nodes[3 * mesh.tets[4 * t + i] + c], 0) / 4);
        const column = mesh.tetColumn[t];
        const [a, b, c] = [0, 1, 2].map((i) => fine.triangles[3 * column + i]);
        const cross = (u: number, v: number) => (fine.points[2 * v] - fine.points[2 * u]) * (centroid[1] - fine.points[2 * u + 1]) - (fine.points[2 * v + 1] - fine.points[2 * u + 1]) * (centroid[0] - fine.points[2 * u]);
        for (const [u, v] of [[a, b], [b, c], [c, a]]) expect(cross(u, v)).toBeGreaterThanOrEqual(-1e-9);
      }
      expect(q.edges).toBeLessThan(edgeSizeMm > 0.5 ? 200_000 : 500_000);
      expect(q.minDihedralDeg).toBeGreaterThan(1);
    }
  });

  it('counts edges exactly', () => {
    const mesh = meshBoard(project, COARSE);
    const nodeCount = mesh.nodes.length / 3;
    const edges = new Set<number>();
    const pairs = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
    for (let t = 0; t < mesh.tets.length / 4; t++) {
      for (const [i, j] of pairs) {
        const [a, b] = [mesh.tets[4 * t + i], mesh.tets[4 * t + j]];
        edges.add(Math.min(a, b) * nodeCount + Math.max(a, b));
      }
    }
    expect(mesh.quality.edges).toBe(edges.size);
    expect(mesh.quality.nodes).toBe(nodeCount);
  });
});

describe('meshBoard features', () => {
  const base = readJson(PATCH_FILE);

  it('meshes a via as a solid PEC prism of the inscribed polygon', () => {
    const json = structuredClone(base);
    json.vias = [{ id: 'short', x: '3 mm', y: '2 mm', drill: '0.8 mm', between: ['top', 'gnd'] }];
    for (const viaSides of [8, 12]) {
      const mesh = meshBoard(resolveJson(json), { ...COARSE, viaSides });
      checkConformingBox(mesh);
      let pec = 0;
      for (let t = 0; t < mesh.tetMaterial.length; t++) if (mesh.tetMaterial[t] === MATERIAL_PEC) pec += tetVolume(mesh.nodes, mesh.tets, t);
      const r = 0.4;
      expect(pec).toBeCloseTo(0.5 * viaSides * r * r * Math.sin((2 * Math.PI) / viaSides) * 1.5, 10);
    }
  });

  it('marks PEC domain faces as conductors', () => {
    const json = structuredClone(base);
    for (const face of ['x_min', 'x_max', 'y_min', 'y_max', 'z_min', 'z_max']) json.boundaries[face] = { type: 'pec' };
    const mesh = meshBoard(resolveJson(json), { ...COARSE, pmlThicknessMm: undefined });
    expect(mesh.innerBox).toEqual(mesh.outerBox);
    let area = 0;
    for (let f = 0; f < mesh.conductorFaceLayer.length; f++) if (mesh.conductorFaceLayer[f] === CONDUCTOR_DOMAIN_BOUNDARY) area += triangleArea3(mesh.nodes, mesh.conductorFaces, f);
    const { min, max } = mesh.outerBox;
    const [dx, dy, dz] = [0, 1, 2].map((k) => max[k] - min[k]);
    expect(area).toBeCloseTo(2 * (dx * dy + dy * dz + dz * dx), 8);
  });

  it('places lumped components between layers and on a layer', () => {
    const json = structuredClone(base);
    // A gap in the feed bridged by a series part, and a shunt part to ground beside it.
    json.geometry.top.push({ id: 'gap', op: 'cut', polygon: [['-2 mm', '-8.2 mm'], ['2 mm', '-8.2 mm'], ['2 mm', '-7.8 mm'], ['-2 mm', '-7.8 mm']] });
    json.components = [
      { id: 'series', layer: 'top', from: ['0 mm', '-8.2 mm'], to: ['0 mm', '-7.8 mm'], r_ohm: 10 },
      { id: 'shunt', x: '1 mm', y: '-9 mm', between: ['top', 'gnd'], c_pf: 1 },
    ];
    const mesh = meshBoard(resolveJson(json), COARSE);
    checkConformingBox(mesh);
    const [series, shunt] = mesh.components;
    expect(series.id).toBe('series');
    const ys = Array.from(series.nodePath, (n) => mesh.nodes[3 * n + 1]);
    expect(ys[0]).toBeCloseTo(-8.2, 12);
    expect(ys[ys.length - 1]).toBeCloseTo(-7.8, 12);
    for (let k = 1; k < ys.length; k++) expect(ys[k]).toBeGreaterThan(ys[k - 1]);
    for (const n of series.nodePath) {
      expect(mesh.nodes[3 * n]).toBeCloseTo(0, 12);
      expect(mesh.nodes[3 * n + 2]).toBe(1.5);
    }
    expect(mesh.nodes[3 * shunt.nodePath[0] + 2]).toBe(1.5);
    expect(mesh.nodes[3 * shunt.nodePath[shunt.nodePath.length - 1] + 2]).toBe(0);
    // The gap is not copper.
    let top = 0;
    for (let f = 0; f < mesh.conductorFaceLayer.length; f++) if (mesh.conductorFaceLayer[f] === 2) top += triangleArea3(mesh.nodes, mesh.conductorFaces, f);
    expect(top).toBeCloseTo(16 * 12.4 + 2.5 * 3.8 - 2.5 * 0.4, 9);
  });

  it('meshes a rotated, non-axis-aligned copper polygon with exact area', () => {
    const json = structuredClone(base);
    const corners = [[-5, -3], [5, -3], [5, 3], [-5, 3]].map(([x, y]) => {
      const a = 0.3;
      return [`${x * Math.cos(a) - y * Math.sin(a)} mm`, `${x * Math.sin(a) + y * Math.cos(a)} mm`];
    });
    json.geometry.top = [{ id: 'tilted', op: 'add', polygon: corners }];
    const mesh = meshBoard(resolveJson(json), COARSE);
    let top = 0;
    for (let f = 0; f < mesh.conductorFaceLayer.length; f++) if (mesh.conductorFaceLayer[f] === 2) top += triangleArea3(mesh.nodes, mesh.conductorFaces, f);
    expect(top).toBeCloseTo(60, 9);
  });

  const widePort = (port: Record<string, unknown>) => {
    const json = structuredClone(base);
    Object.assign(json.ports[0], port);
    return json;
  };

  it('meshes a wide port as a sheet of faces standing on its segment, from gnd to top', () => {
    for (const [port, plane] of [[{ width: '2.5 mm', across: 'x' }, { axis: 1, at: -10, span: [-1.25, 1.25] }], [{ x: '-8 mm', y: '0 mm', width: '4 mm', across: 'y' }, { axis: 0, at: -8, span: [-2, 2] }]] as const) {
      const mesh = meshBoard(resolveJson(widePort(port)), COARSE);
      const sheet = mesh.ports[0].sheetNodes!;
      const along = 1 - plane.axis;
      for (const n of sheet) {
        expect(Math.abs(mesh.nodes[3 * n + plane.axis] - plane.at)).toBeLessThan(1e-9);
        expect(mesh.nodes[3 * n + along]).toBeGreaterThanOrEqual(plane.span[0] - 1e-9);
        expect(mesh.nodes[3 * n + along]).toBeLessThanOrEqual(plane.span[1] + 1e-9);
      }
      const zs = new Set(Array.from(sheet, (n) => mesh.nodes[3 * n + 2]));
      expect(Math.min(...zs)).toBe(0);
      expect(Math.max(...zs)).toBe(1.5);
      // Both ends of the segment and the center are nodes on every plane.
      for (const u of [plane.span[0], (plane.span[0] + plane.span[1]) / 2, plane.span[1]]) {
        expect(Array.from(sheet).filter((n) => Math.abs(mesh.nodes[3 * n + along] - u) < 1e-9).length).toBe(zs.size);
      }
    }
    // buildFemModel turns it into a sheet port and checks the faces cover width x height exactly.
    const model = buildFemModel(parseProject(widePort({ width: '2.5 mm', across: 'x' })), COARSE);
    const port = model.system.setup.ports[0];
    expect(port.kind).toBe('sheet');
    if (port.kind === 'sheet') expect(port.widthMm).toBe(2.5);
  });

  it('refuses a wide port off its copper, a sliver from a copper edge, too narrow, with de-embedding, or in FDTD', () => {
    expect(() => meshBoard(resolveJson(widePort({ width: '4 mm', across: 'x' })), COARSE)).toThrow(/sheet runs off the copper of layer "top"/);
    expect(() => meshBoard(resolveJson(widePort({ width: '2.5 mm', across: 'y' })), COARSE)).toThrow(/sheet runs off the copper of layer "top"/);
    expect(() => meshBoard(resolveJson(widePort({ y: 'port_y + 0.001 mm', width: '2.5 mm', across: 'x' })), COARSE)).toThrow(/sheet lies 0.001 mm from a copper edge at y = -10 mm/);
    expect(() => meshBoard(resolveJson(widePort({ width: '0.00000001 mm', across: 'x' })), COARSE)).toThrow(/too narrow to mesh/);
    expect(() => resolveJson(widePort({ width: '-1 mm', across: 'x' }))).toThrow(/\$\.ports\[0\]\.width: must be positive/);
    expect(() => resolveJson(widePort({ width: '2.5 mm', across: 'x', deembed: { length: '2 mm' } }))).toThrow(/de-embedding takes line ports only/);
    expect(() => rasterise(parseProject(widePort({ width: '2.5 mm', across: 'x' })))).toThrow(/\$\.ports\[0\]\.width: port "feed" has a width; the FDTD solver takes line ports only today/);
  });

  it('rejects what it does not model yet', () => {
    expect(() => meshBoard(resolveJson(readJson(SMA_FILE)), COARSE)).toThrow(ProjectError);
    expect(() => meshBoard(resolveJson(readJson(SMA_FILE)), COARSE)).toThrow(/sma_edge port; the FEM mesher takes lumped ports only/);
    const solid = structuredClone(base);
    solid.stackup[2].solid = true;
    expect(() => meshBoard(resolveJson(solid), COARSE)).toThrow(/solid copper/);
    const wide = structuredClone(base);
    wide.components = [{ id: 'r1', layer: 'top', from: ['0 mm', '-8 mm'], to: ['0 mm', '-7 mm'], width: '1 mm', r_ohm: 1 }];
    expect(() => meshBoard(resolveJson(wide), COARSE)).toThrow(/width/);
    expect(() => meshBoard(resolveJson(base), { boardSizeMm: -1 })).toThrow(/boardSizeMm/);
  });
});
