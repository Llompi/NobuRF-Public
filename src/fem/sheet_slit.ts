/**
 * A zero-thickness lossy copper sheet as two surfaces: every node inside the
 * sheet (not on its rim) gets a copy, and the tets below the sheet's plane use
 * the copies. The field above and below the sheet then has its own
 * tangential E, and a surface impedance on each side (driven.ts surfaces)
 * gives the loss Rs (|J_top|^2 + |J_bottom|^2) of a real foil, whose two
 * faces carry their own currents. Without the split, the one shared surface
 * carries J_top + J_bottom and loses Rs |J_top + J_bottom|^2: right when the
 * current runs on one face (microstrip, a ground plane under a line), but
 * twice the loss of a stripline's strip, which carries half on each face
 * (2D counterpart: line_section.ts conductorLossNpPerMm; audit F4, Dec 4 2026).
 *
 * The rim nodes stay shared: there the two faces meet around the edge. An
 * edge inside the sheet between two rim nodes (a corner's diagonal, the
 * width of a strip one triangle wide) would stay shared with them, so it is
 * first bisected, in every tet that holds it: its midpoint lies inside the
 * sheet and is split like any other inner node. Every sheet triangle then has
 * an inner node, so no sheet face is left shared.
 */

export interface SlitMesh {
  nodes: Float64Array;
  tets: Int32Array;
  /** For each node, its copy below the sheet it lies in (itself when it was not split). */
  below: Int32Array;
  /** Each tet's tet in the mesh given (bisection cuts some in two). */
  parent: Int32Array;
  /** The sheets' triangles on the new mesh, upper side (the lower side is the same through `below`). */
  sheets: Int32Array[];
  /** Nodes added at edge midpoints: [a, b, midpoint], for callers holding node sets (a port's sheet). */
  midpoints: Array<[number, number, number]>;
}

const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

/** Edges of a triangle list with how many triangles use each. */
function edgeUses(faces: ArrayLike<number>): Map<string, number> {
  const uses = new Map<string, number>();
  for (let f = 0; f < faces.length / 3; f++) {
    const [a, b, c] = [faces[3 * f], faces[3 * f + 1], faces[3 * f + 2]];
    for (const key of [edgeKey(a, b), edgeKey(b, c), edgeKey(c, a)]) uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  return uses;
}

/**
 * Split the mesh at horizontal sheets: `sheets` holds, per sheet, its
 * triangles (three node ids each), all in one plane z = const. A tet lies
 * below a sheet when its centroid is below the sheet's plane.
 */
export function slitSheets(nodesIn: Float64Array, tetsIn: Int32Array, sheetsIn: Int32Array[]): SlitMesh {
  const coords: number[] = Array.from(nodesIn);
  const tets: number[] = Array.from(tetsIn);
  const parent: number[] = Array.from({ length: tetsIn.length / 4 }, (_, t) => t);
  const sheets = sheetsIn.map((faces) => Array.from(faces));
  const midpoints: Array<[number, number, number]> = [];
  const sheetNode = new Set<number>();
  for (const faces of sheets) for (const n of faces) sheetNode.add(n);
  // Tets at each sheet node (and at each midpoint added), kept up to date through the bisections.
  const tetsAt = new Map<number, Set<number>>();
  const touch = (n: number, t: number) => { if (!sheetNode.has(n)) return; let s = tetsAt.get(n); if (!s) tetsAt.set(n, (s = new Set())); s.add(t); };
  for (let t = 0; t < parent.length; t++) for (let v = 0; v < 4; v++) touch(tets[4 * t + v], t);

  for (const faces of sheets) {
    if (faces.length === 0) continue;
    const z = coords[3 * faces[0] + 2];
    const scale = Math.max(1, Math.abs(z));
    for (const n of faces) if (Math.abs(coords[3 * n + 2] - z) > 1e-9 * scale) throw new Error(`slitSheets: a sheet triangle is not in the plane z = ${z}`);
    const uses = edgeUses(faces);
    const rim = new Set<number>();
    for (const [key, count] of uses) {
      if (count > 2) throw new Error(`slitSheets: edge ${key} is shared by ${count} sheet triangles`);
      if (count === 1) for (const n of key.split(',')) rim.add(Number(n));
    }
    const inner = [...uses].filter(([key, count]) => count === 2 && key.split(',').every((n) => rim.has(Number(n))));
    for (const [key] of inner) {
      const [a, b] = key.split(',').map(Number);
      const m = coords.length / 3;
      coords.push((coords[3 * a] + coords[3 * b]) / 2, (coords[3 * a + 1] + coords[3 * b + 1]) / 2, (coords[3 * a + 2] + coords[3 * b + 2]) / 2);
      sheetNode.add(m);
      midpoints.push([a, b, m]);
      // Every tet holding edge a-b becomes two: one with b moved to m, one with a moved to m.
      const holding = [...(tetsAt.get(a) ?? [])].filter((t) => tetsAt.get(b)?.has(t));
      for (const t of holding) {
        const copy = parent.length;
        parent.push(parent[t]);
        for (let v = 0; v < 4; v++) tets.push(tets[4 * t + v] === a ? m : tets[4 * t + v]);
        for (let v = 0; v < 4; v++) if (tets[4 * t + v] === b) tets[4 * t + v] = m;
        tetsAt.get(b)!.delete(t);
        touch(m, t);
        for (let v = 0; v < 4; v++) touch(tets[4 * copy + v], copy);
      }
      // The two sheet triangles on the edge likewise.
      for (let f = 0; f < faces.length / 3; f++) {
        const tri = faces.slice(3 * f, 3 * f + 3);
        if (!tri.includes(a) || !tri.includes(b)) continue;
        faces.push(...tri.map((n) => (n === a ? m : n)));
        for (let v = 0; v < 3; v++) if (faces[3 * f + v] === b) faces[3 * f + v] = m;
      }
    }
    {
      const after = edgeUses(faces);
      for (let f = 0; f < faces.length / 3; f++) {
        const tri = faces.slice(3 * f, 3 * f + 3);
        if ([edgeKey(tri[0], tri[1]), edgeKey(tri[1], tri[2]), edgeKey(tri[2], tri[0])].every((k) => after.get(k) === 1)) {
          throw new Error(`slitSheets: sheet triangle ${tri.join(',')} is a copper island of one triangle; refine the mesh there`);
        }
      }
    }
  }

  const nodeCount = coords.length / 3;
  const below = Int32Array.from({ length: nodeCount }, (_, n) => n);
  const planeOf = new Float64Array(nodeCount).fill(NaN);
  const extra: number[] = [];
  for (const faces of sheets) {
    if (faces.length === 0) continue;
    const z = coords[3 * faces[0] + 2];
    const rim = new Set<number>();
    for (const [key, count] of edgeUses(faces)) if (count === 1) for (const n of key.split(',')) rim.add(Number(n));
    for (const n of faces) {
      if (rim.has(n) || below[n] !== n) continue;
      below[n] = nodeCount + extra.length / 3;
      extra.push(coords[3 * n], coords[3 * n + 1], coords[3 * n + 2]);
      planeOf[n] = z;
    }
  }
  const nodes = Float64Array.from([...coords, ...extra]);
  const slit = Int32Array.from(tets);
  for (let t = 0; t < parent.length; t++) {
    let cz = 0;
    for (let v = 0; v < 4; v++) cz += coords[3 * tets[4 * t + v] + 2] / 4;
    for (let v = 0; v < 4; v++) {
      const n = tets[4 * t + v];
      if (below[n] !== n && cz < planeOf[n]) slit[4 * t + v] = below[n];
    }
  }
  return { nodes, tets: slit, below, parent: Int32Array.from(parent), sheets: sheets.map((f) => Int32Array.from(f)), midpoints };
}

/**
 * A node list (a face) on the slit mesh: a split node takes its copy below
 * the sheet when the list's other nodes lie below the sheet's plane, and
 * stays as it is otherwise.
 */
export function onSlitSide(slit: SlitMesh, list: ArrayLike<number>): Int32Array {
  const { nodes } = slit;
  const out = Int32Array.from(list);
  let minZ = Infinity;
  for (let k = 0; k < list.length; k++) minZ = Math.min(minZ, nodes[3 * list[k] + 2]);
  for (let k = 0; k < list.length; k++) {
    const n = list[k];
    if (slit.below[n] !== n && minZ < nodes[3 * n + 2]) out[k] = slit.below[n];
  }
  return out;
}

/** A path (consecutive nodes joined by edges) on the slit mesh, each split node on the side of its path neighbours. */
export function pathOnSlitSide(slit: SlitMesh, path: ArrayLike<number>): Int32Array {
  const { nodes } = slit;
  const out = Int32Array.from(path);
  for (let k = 0; k < path.length; k++) {
    const n = path[k];
    if (slit.below[n] === n) continue;
    const z = nodes[3 * n + 2];
    const neighbours = [path[k - 1], path[k + 1]].filter((m): m is number => m !== undefined);
    if (neighbours.some((m) => nodes[3 * m + 2] < z)) out[k] = slit.below[n];
  }
  return out;
}
