/**
 * A case's shape (the person's own, or the demo's sample case) sorted by face, so it can be drawn as a real enclosure
 * rather than sheets of glass: the outside skin drawn almost clear, so the board keeps its color through the near walls
 * and the lid; the inside skin (each wall's inner face, the floor's top, the posts and ribs) drawn in tinted plastic,
 * seen only from inside the case, so the far walls and floor stand behind the board; and the cut faces (where an
 * opening runs through a wall) drawn solid, so a wall's real thickness shows at every opening.
 *
 * Every triangle is first turned to face out of the solid it bounds, as the air solve reads the shape (enclosure.ts
 * prepareShape), so an inside-out or mixed-winding file is drawn as the case the air solve sees, and a triangle exported
 * twice is drawn once. Each group keeps that facing: from outside the case only the outside skin's near faces and the
 * inside skin's far faces turn toward the camera, so the walls never double up over the board.
 *
 * Outside or inside skin is read from the air a face looks onto, not from the shape's bounding box, so rounded corners,
 * round cases, drafted walls and a lid wider than its base sort right: from just off the face, along its facing, the
 * shape is looked for along the three axes both ways (six looks). Air the shape closes in on from ENCLOSED_LOOKS or more
 * of them is the case's own, and air it doesn't is the room. A face is inside skin when the air just off it, and a few
 * millimeters further out, are both the case's own, so a shallow recess in the outside skin still reads as outside.
 *
 * Each wall's thickness is read from the inside skin: the distance from an outer box plane to the most face area parallel
 * to it that faces back into the case. A face of the inside skin that runs square to that plane and reaches into that
 * thickness, from the wall's inner face toward its outer plane, is a cut face; a rib's or post's foot on the floor, which
 * only meets the floor's inner face, is not.
 */
import type * as THREE from 'three';
import { prepareShape, THICKEST_WALL_MM } from './enclosure';

/** Within this of a box plane, mm, a corner lies on it. */
const ON_PLANE_MM = 0.25;
/** A face whose normal is this close to an axis (its dot with the axis) lies along that axis' planes. */
const ALONG_AXIS = 0.99;
/** A face whose normal is within this of square to an axis (its dot with it) runs square to that axis' planes. */
const SQUARE_TO_AXIS = 0.05;
/** Distances from an outer plane are grouped this finely, mm, when looking for the wall's inner face. */
const DEPTH_STEP_MM = 0.05;
/** The shape is looked for along lines this far apart, mm, or further apart on a big case, so that no side has more than
 *  LOOK_LINES_MOST of them across. */
const LOOK_LINE_LEAST_MM = 1;
const LOOK_LINES_MOST = 256;
/** The air just off a face is looked from this many line spacings off it (clear of the face's own line), and again from
 *  FAR_LOOK_MM off it. */
const NEAR_LOOK_LINES = 1.5;
const FAR_LOOK_MM = 3;
/** Air the shape closes in on from this many of the six looks is the case's own. */
const ENCLOSED_LOOKS = 4;

export interface CaseFaces {
  /** Triangles as x y z corners, nine numbers a triangle, scene mm, each wound to face out of the solid. */
  outside: Float32Array;
  inside: Float32Array;
  cut: Float32Array;
  /** Each outer box plane's wall thickness read from the shape, mm (0 where no inner face was found): x least, x most,
   *  y least, y most, z least, z most. */
  wallMm: number[];
}

const faces = new WeakMap<THREE.BufferGeometry, CaseFaces>();

/** A case's faces sorted as above, worked out once per shape. */
export function caseFaces(shape: THREE.BufferGeometry): CaseFaces {
  let sorted = faces.get(shape);
  if (!sorted) faces.set(shape, (sorted = sortFaces(shape)));
  return sorted;
}

const NOT_DRAWN = 0, OUTSIDE = 1, INSIDE = 2, CUT = 3;

function sortFaces(shape: THREE.BufferGeometry): CaseFaces {
  const { corner, triangleCorners, facing } = prepareShape(shape);
  const triangles = facing.length;
  const least = [Infinity, Infinity, Infinity], most = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < corner.length; k += 3) {
    for (let a = 0; a < 3; a++) { least[a] = Math.min(least[a], corner[k + a]); most[a] = Math.max(most[a], corner[k + a]); }
  }
  const look = lookLines(corner, triangleCorners, facing, least, most);
  const nearMm = NEAR_LOOK_LINES * look.spacingMm, farMm = Math.max(nearMm, FAR_LOOK_MM);
  /** How far the corner at place k is in from outer plane p (2 * axis at the axis' least, 2 * axis + 1 at its most). */
  const depth = (k: number, p: number) => (p & 1 ? most[p >> 1] - corner[k + (p >> 1)] : corner[k + (p >> 1)] - least[p >> 1]);
  // readTriangle(t) leaves triangle t's corners' places, its normal facing out of the solid (unit), its middle and its
  // area here.
  let ka = 0, kb = 0, kc = 0, area = 0;
  const normal = new Float64Array(3), middle = new Float64Array(3);
  const readTriangle = (t: number) => {
    ka = 3 * triangleCorners[3 * t]; kb = 3 * triangleCorners[3 * t + 1]; kc = 3 * triangleCorners[3 * t + 2];
    const ux = corner[kb] - corner[ka], uy = corner[kb + 1] - corner[ka + 1], uz = corner[kb + 2] - corner[ka + 2];
    const wx = corner[kc] - corner[ka], wy = corner[kc + 1] - corner[ka + 1], wz = corner[kc + 2] - corner[ka + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const length = Math.hypot(nx, ny, nz);
    area = length / 2;
    normal[0] = (facing[t] * nx) / length; normal[1] = (facing[t] * ny) / length; normal[2] = (facing[t] * nz) / length;
    for (let a = 0; a < 3; a++) middle[a] = (corner[ka + a] + corner[kb + a] + corner[kc + a]) / 3;
  };
  const enclosedOff = (offMm: number) => look.enclosed(middle[0] + offMm * normal[0], middle[1] + offMm * normal[1], middle[2] + offMm * normal[2]);

  // Outside or inside skin, and each wall's inner face area by its depth from the outer plane.
  const kind = new Uint8Array(triangles);
  const steps = Math.floor(THICKEST_WALL_MM / DEPTH_STEP_MM) + 1;
  const areaAtStep = new Float64Array(6 * steps);
  for (let t = 0; t < triangles; t++) {
    if (!facing[t]) continue;
    readTriangle(t);
    if (!(enclosedOff(nearMm) && enclosedOff(farMm))) { kind[t] = OUTSIDE; continue; }
    kind[t] = INSIDE;
    for (let a = 0; a < 3; a++) {
      if (Math.abs(normal[a]) < ALONG_AXIS) continue;
      // A face toward +a faces back into the case from the wall at the axis' least.
      const p = 2 * a + (normal[a] > 0 ? 0 : 1);
      const da = depth(ka, p), db = depth(kb, p), dc = depth(kc, p);
      if (Math.max(da, db, dc) - Math.min(da, db, dc) > ON_PLANE_MM || da <= ON_PLANE_MM || da > THICKEST_WALL_MM) continue;
      areaAtStep[p * steps + Math.round(da / DEPTH_STEP_MM)] += area;
    }
  }
  const wallMm = [0, 1, 2, 3, 4, 5].map((p) => {
    let best = 0;
    for (let s = 1; s < steps; s++) if (areaAtStep[p * steps + s] > areaAtStep[p * steps + best]) best = s;
    return best * DEPTH_STEP_MM;
  });

  // Cut faces: inside skin square to a wall's plane that reaches into the wall's thickness.
  const counts = [0, 0, 0, 0];
  for (let t = 0; t < triangles; t++) {
    if (kind[t] === INSIDE) {
      readTriangle(t);
      for (let p = 0; p < 6; p++) {
        if (!wallMm[p] || Math.abs(normal[p >> 1]) > SQUARE_TO_AXIS) continue;
        const da = depth(ka, p), db = depth(kb, p), dc = depth(kc, p);
        const shallowest = Math.min(da, db, dc), deepest = Math.max(da, db, dc);
        if (shallowest < -ON_PLANE_MM || deepest > wallMm[p] + ON_PLANE_MM || shallowest >= wallMm[p] - ON_PLANE_MM) continue;
        kind[t] = CUT;
        break;
      }
    }
    counts[kind[t]]++;
  }

  const groups = [new Float32Array(0), new Float32Array(9 * counts[OUTSIDE]), new Float32Array(9 * counts[INSIDE]), new Float32Array(9 * counts[CUT])];
  const filled = [0, 0, 0, 0];
  for (let t = 0; t < triangles; t++) {
    const group = kind[t];
    if (group === NOT_DRAWN) continue;
    const out = groups[group], at = filled[group];
    // A triangle the reading turned round is drawn with its last two corners swapped.
    const second = facing[t] > 0 ? 1 : 2;
    for (let j = 0; j < 3; j++) {
      const k = 3 * triangleCorners[3 * t + (j === 0 ? 0 : j === 1 ? second : 3 - second)];
      out[at + 3 * j] = corner[k]; out[at + 3 * j + 1] = corner[k + 1]; out[at + 3 * j + 2] = corner[k + 2];
    }
    filled[group] = at + 9;
  }
  return { outside: groups[OUTSIDE], inside: groups[INSIDE], cut: groups[CUT], wallMm };
}

/**
 * The shape looked for along each axis on lines `spacingMm` apart: where each line first and last crosses it.
 * `enclosed` says whether the shape closes in on a point from ENCLOSED_LOOKS of the six looks, each along its axis on
 * the line through the point's cell.
 */
function lookLines(corner: Float64Array, triangleCorners: Int32Array, facing: Int8Array, least: number[], most: number[]) {
  const spacingMm = Math.max(LOOK_LINE_LEAST_MM, Math.max(most[0] - least[0], most[1] - least[1], most[2] - least[2]) / LOOK_LINES_MOST);
  const across = [0, 1, 2].map((a) => Math.max(1, Math.ceil((most[a] - least[a]) / spacingMm)));
  const firstCrossing: Float32Array[] = [], lastCrossing: Float32Array[] = [];
  for (let a = 0; a < 3; a++) {
    const u = (a + 1) % 3, v = (a + 2) % 3, nu = across[u], nv = across[v];
    const first = new Float32Array(nu * nv).fill(Infinity), last = new Float32Array(nu * nv).fill(-Infinity);
    for (let t = 0; t < facing.length; t++) {
      if (!facing[t]) continue;
      const k0 = 3 * triangleCorners[3 * t], k1 = 3 * triangleCorners[3 * t + 1], k2 = 3 * triangleCorners[3 * t + 2];
      const u0 = corner[k0 + u], v0 = corner[k0 + v], u1 = corner[k1 + u] - u0, v1 = corner[k1 + v] - v0, u2 = corner[k2 + u] - u0, v2 = corner[k2 + v] - v0;
      const det = u1 * v2 - u2 * v1;
      // Edge on to this axis: no line crosses it.
      if (Math.abs(det) < 1e-12) continue;
      const a0 = corner[k0 + a], a1 = corner[k1 + a] - a0, a2 = corner[k2 + a] - a0;
      const iFrom = Math.max(0, Math.ceil((Math.min(u0, u0 + u1, u0 + u2) - least[u]) / spacingMm - 0.5));
      const iTo = Math.min(nu - 1, Math.floor((Math.max(u0, u0 + u1, u0 + u2) - least[u]) / spacingMm - 0.5));
      const jFrom = Math.max(0, Math.ceil((Math.min(v0, v0 + v1, v0 + v2) - least[v]) / spacingMm - 0.5));
      const jTo = Math.min(nv - 1, Math.floor((Math.max(v0, v0 + v1, v0 + v2) - least[v]) / spacingMm - 0.5));
      for (let j = jFrom; j <= jTo; j++) {
        const pv = least[v] + (j + 0.5) * spacingMm - v0;
        for (let i = iFrom; i <= iTo; i++) {
          const pu = least[u] + (i + 0.5) * spacingMm - u0;
          // Where the line meets the triangle, as shares of its two edges from its first corner; a line through an edge
          // counts for both its triangles, which mark the same crossing.
          const s = (pu * v2 - pv * u2) / det, r = (u1 * pv - v1 * pu) / det;
          if (s < -1e-9 || r < -1e-9 || s + r > 1 + 1e-9) continue;
          const at = a0 + s * a1 + r * a2, line = j * nu + i;
          if (at < first[line]) first[line] = at;
          if (at > last[line]) last[line] = at;
        }
      }
    }
    firstCrossing.push(first); lastCrossing.push(last);
  }
  const point = new Float64Array(3);
  const enclosed = (x: number, y: number, z: number): boolean => {
    point[0] = x; point[1] = y; point[2] = z;
    let looks = 0;
    for (let a = 0; a < 3; a++) {
      const u = (a + 1) % 3, v = (a + 2) % 3;
      const i = Math.floor((point[u] - least[u]) / spacingMm), j = Math.floor((point[v] - least[v]) / spacingMm);
      if (i < 0 || j < 0 || i >= across[u] || j >= across[v]) continue;
      const line = j * across[u] + i;
      if (firstCrossing[a][line] < point[a]) looks++;
      if (lastCrossing[a][line] > point[a]) looks++;
    }
    return looks >= ENCLOSED_LOOKS;
  };
  return { spacingMm, enclosed };
}
