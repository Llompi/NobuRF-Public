/**
 * The lines that draw a case of the person's own (or the demo's sample case) as one clear case rather than a wireframe
 * over the board: its outer outline where it turns away from the camera (the silhouette), and the rims of the openings
 * in its outer faces. Its inside (the inner wall faces, the lid's underside, a seat or posts) draws no lines, so the
 * walls' inner and outer edges don't double up and no edge of the near wall slices across the board.
 *
 * An edge is a fold of the shape sharper than foldDeg. One that lies on two of the shape's outer box planes (x, y or z
 * at its least or most) is an outline edge, drawn only while one face beside it faces the camera and the other faces
 * away (silhouetteShown; the scene's shader asks the same per edge); one on a single outer plane is a rim, always drawn;
 * one on none is inside, never drawn.
 */
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

/** Within this of a box plane, mm, a corner lies on it (a printed case's walls are about 1.5 to 3 mm thick). */
const ON_PLANE_MM = 0.25;
/** Corners this close, mm, are one corner. */
const WELD_MM = 1e-4;

/** A rim on a face turned away from the camera is drawn at this share of the outline's opacity. */
export const FAR_RIM_SHARE = 0.22;

export interface CaseOutline {
  /** Each edge's two ends, x y z, scene mm (six numbers an edge). */
  positions: Float32Array;
  /** The normals of the two faces beside each edge (three numbers an edge); zero for a rim, which always shows. */
  faceA: Float32Array;
  faceB: Float32Array;
  /** Each rim's outward normal, the box plane it lies on (three numbers an edge); zero for an outline edge. */
  rimFacing: Float32Array;
  /** Each edge's middle (three numbers an edge), where the camera is asked about it, so both ends make one choice. */
  middle: Float32Array;
  outlineEdges: number;
  rimEdges: number;
}

type V3 = [number, number, number];

const towardCamera = (n: V3, m: V3, c: V3) => n[0] * (c[0] - m[0]) + n[1] * (c[1] - m[1]) + n[2] * (c[2] - m[2]);

/** Whether an edge between faces with normals a and b, its middle at m, shows from a camera at c: one face toward the
 *  camera and one away (a rim, zero normals, always shows). The scene's shader asks the same. */
export function silhouetteShown(a: V3, b: V3, m: V3, c: V3): boolean {
  return towardCamera(a, m, c) * towardCamera(b, m, c) <= 0;
}

/** How strongly a rim with outward normal n, its middle at m, is drawn from a camera at c: in full on a face toward the
 *  camera, FAR_RIM_SHARE on one away (seen through the case). The scene's shader works out the same. */
export const rimShare = (n: V3, m: V3, c: V3): number => (towardCamera(n, m, c) >= 0 ? 1 : FAR_RIM_SHARE);

/** text with its one `find` swapped for `replacement`; throws when three.js's shader no longer holds `find`, since a
 *  silent miss would draw every edge of the case, the far side's included. */
export function replaceInShader(text: string, find: string, replacement: string): string {
  if (!text.includes(find)) throw new Error(`Case outline shader: three.js's line shader no longer has "${find}", so the outline can't be drawn as the case's silhouette. Update caseOutlineMaterial for this three.js.`);
  return text.replace(find, () => replacement);
}

/** The material for a case's outline, linewidthPx wide: an outline edge drawn only while one face beside it faces the
 *  camera and the other faces away (silhouetteShown, asked per edge at its middle), and a rim of an opening in full on
 *  a face toward the camera, FAR_RIM_SHARE on one away (rimShare). */
export function caseOutlineMaterial(color: THREE.Color, opacity: number, linewidthPx: number): LineMaterial {
  const material = new LineMaterial({ color, transparent: true, opacity, linewidth: linewidthPx, depthWrite: false });
  material.onBeforeCompile = (shader) => {
    let vertex = replaceInShader(shader.vertexShader, '#include <common>', '#include <common>\nattribute vec3 faceA;\nattribute vec3 faceB;\nattribute vec3 rimFacing;\nattribute vec3 edgeMiddle;\nvarying float vEdgeShare;');
    vertex = replaceInShader(vertex, '#include <logdepthbuf_vertex>', `#include <logdepthbuf_vertex>
      vec3 toCamera = cameraPosition - (modelMatrix * vec4(edgeMiddle, 1.0)).xyz;
      // The shell is only moved, never turned or scaled, so its normals are the scene's.
      if (dot(faceA, toCamera) * dot(faceB, toCamera) > 0.0) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      vEdgeShare = dot(rimFacing, toCamera) < 0.0 ? ${FAR_RIM_SHARE.toFixed(3)} : 1.0;`);
    let fragment = replaceInShader(shader.fragmentShader, '#include <common>', '#include <common>\nvarying float vEdgeShare;');
    fragment = replaceInShader(fragment, 'gl_FragColor = vec4( diffuseColor.rgb, alpha );', 'gl_FragColor = vec4( diffuseColor.rgb, alpha * vEdgeShare );');
    shader.vertexShader = vertex;
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => 'case-outline';
  return material;
}

/** Outlines worked out, by shape and fold angle: a case's shape is read once however often its scene is built. */
const outlines = new WeakMap<THREE.BufferGeometry, Map<number, CaseOutline>>();

/** A case's outline and rims (see above), worked out once per shape and fold angle. */
export function caseOutline(shape: THREE.BufferGeometry, foldDeg = 25): CaseOutline {
  let byFold = outlines.get(shape);
  if (!byFold) outlines.set(shape, (byFold = new Map()));
  let outline = byFold.get(foldDeg);
  if (!outline) byFold.set(foldDeg, (outline = outlineOf(shape, foldDeg)));
  return outline;
}

function outlineOf(shape: THREE.BufferGeometry, foldDeg: number): CaseOutline {
  const flat = shape.index ? shape.toNonIndexed() : shape;
  const p = flat.getAttribute('position');
  shape.computeBoundingBox();
  const lo = shape.boundingBox!.min, hi = shape.boundingBox!.max;
  // Weld corners, so faces that share an edge find each other.
  const ids = new Map<string, number>(), corner: V3[] = [];
  const idOf = (k: number): number => {
    const v: V3 = [p.getX(k), p.getY(k), p.getZ(k)];
    const key = v.map((x) => Math.round(x / WELD_MM)).join(',');
    let id = ids.get(key);
    if (id === undefined) { id = corner.length; ids.set(key, id); corner.push(v); }
    return id;
  };
  const normals: V3[] = [], edgeFaces = new Map<string, number[]>();
  for (let t = 0; t + 2 < p.count; t += 3) {
    const [i, j, k] = [idOf(t), idOf(t + 1), idOf(t + 2)];
    const [a, b, c] = [corner[i], corner[j], corner[k]];
    const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: V3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(...n);
    if (len < 1e-9) continue;
    const face = normals.push([n[0] / len, n[1] / len, n[2] / len]) - 1;
    for (const [x, y] of [[i, j], [j, k], [k, i]]) {
      const key = x < y ? `${x},${y}` : `${y},${x}`;
      const faces = edgeFaces.get(key);
      if (faces) faces.push(face); else edgeFaces.set(key, [face]);
    }
  }
  if (flat !== shape) flat.dispose();
  const planesOf = (v: V3) => {
    let bits = 0;
    for (let axis = 0; axis < 3; axis++) {
      const at = v[axis], least = [lo.x, lo.y, lo.z][axis], most = [hi.x, hi.y, hi.z][axis];
      if (Math.abs(at - least) <= ON_PLANE_MM) bits |= 1 << (2 * axis);
      if (Math.abs(at - most) <= ON_PLANE_MM) bits |= 1 << (2 * axis + 1);
    }
    return bits;
  };
  const bitCount = (x: number) => { let n = 0; for (; x; x &= x - 1) n++; return n; };
  const cosFold = Math.cos((foldDeg * Math.PI) / 180);
  const positions: number[] = [], faceA: number[] = [], faceB: number[] = [], rimFacing: number[] = [], middle: number[] = [];
  let outlineEdges = 0, rimEdges = 0;
  for (const [key, faces] of edgeFaces) {
    // A fold sharper than foldDeg between two faces; an open edge or one shared by more than two faces is always a fold.
    const fold = faces.length !== 2 || normals[faces[0]][0] * normals[faces[1]][0] + normals[faces[0]][1] * normals[faces[1]][1] + normals[faces[0]][2] * normals[faces[1]][2] < cosFold;
    if (!fold) continue;
    const [x, y] = key.split(',').map(Number), a = corner[x], b = corner[y];
    const shared = planesOf(a) & planesOf(b), planes = bitCount(shared);
    if (planes === 0) continue;
    const outline = planes >= 2 && faces.length === 2;
    const nA = outline ? normals[faces[0]] : [0, 0, 0], nB = outline ? normals[faces[1]] : [0, 0, 0];
    // A rim's plane: bit 2 * axis is the axis at its least (outward is minus), 2 * axis + 1 at its most.
    const bit = Math.log2(shared & -shared), facing = [0, 0, 0];
    if (!outline) facing[bit >> 1] = bit & 1 ? 1 : -1;
    positions.push(...a, ...b); faceA.push(...nA); faceB.push(...nB); rimFacing.push(...facing);
    middle.push((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    if (outline) outlineEdges++; else rimEdges++;
  }
  const f32 = (list: number[]) => new Float32Array(list);
  return { positions: f32(positions), faceA: f32(faceA), faceB: f32(faceB), rimFacing: f32(rimFacing), middle: f32(middle), outlineEdges, rimEdges };
}
