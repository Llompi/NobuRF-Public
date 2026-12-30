import * as THREE from 'three';
import { clipSolids, type Clip, type ClipBlocked } from './part_solids';
import type { Device } from './device';

/** No clip reaches further than this past the board's edge, or over or under its faces, mm. */
const CLIP_REACH_MM = 2;

/**
 * Whether a clip would run into the case: any of its solids, with the room it keeps, meets a triangle of the case's
 * shape. Each answer is kept, since a drag asks again at every step. The board lies bottomMm over the shape's lowest point, centered in it, as the bench draws it.
 */
export function clipMeetsCase(shape: THREE.BufferGeometry, d: Device, bottomMm: number, roomMm: number): ClipBlocked {
  const near = trianglesByTheEdge(shape, d.board, bottomMm), { lengthMm: L, widthMm: W } = d.board;
  const box = new THREE.Box3(), triangle = new THREE.Triangle();
  const meets = (clip: Clip) => clipSolids(clip, d.board).some((s) => {
    box.min.set(s.x0 - L / 2, s.z0, W / 2 - s.y1);
    box.max.set(s.x1 - L / 2, s.z1, W / 2 - s.y0);
    box.expandByScalar(roomMm);
    for (let i = 0; i < near.length; i += 9) {
      triangle.a.fromArray(near, i); triangle.b.fromArray(near, i + 3); triangle.c.fromArray(near, i + 6);
      if (box.intersectsTriangle(triangle)) return true;
    }
    return false;
  });
  const known = new Map<string, boolean>();
  return (clip) => {
    const key = JSON.stringify(clip);
    if (!known.has(key)) known.set(key, meets(clip));
    return known.get(key)!;
  };
}

/** The corners of the case's triangles that come near the board's edge, in the bench's place for the board: a clip is tried in
 *  many places, and an imported case can hold millions of triangles. */
function trianglesByTheEdge(shape: THREE.BufferGeometry, board: Device['board'], bottomMm: number): number[] {
  if (!shape.boundingBox) shape.computeBoundingBox();
  const p = shape.getAttribute('position'), index = shape.index, lift = -bottomMm - shape.boundingBox!.min.y;
  const x = board.lengthMm / 2 + CLIP_REACH_MM, y = board.thicknessMm / 2 + CLIP_REACH_MM, z = board.widthMm / 2 + CLIP_REACH_MM, near: number[] = [];
  for (let i = 0, n = index ? index.count : p.count; i + 2 < n; i += 3) {
    const a = index ? index.getX(i) : i, b = index ? index.getX(i + 1) : i + 1, c = index ? index.getX(i + 2) : i + 2;
    const ay = p.getY(a) + lift, by = p.getY(b) + lift, cy = p.getY(c) + lift;
    if ((ay > y && by > y && cy > y) || (ay < -y && by < -y && cy < -y)) continue;
    const ax = p.getX(a), bx = p.getX(b), cx = p.getX(c);
    if ((ax > x && bx > x && cx > x) || (ax < -x && bx < -x && cx < -x)) continue;
    const az = p.getZ(a), bz = p.getZ(b), cz = p.getZ(c);
    if ((az > z && bz > z && cz > z) || (az < -z && bz < -z && cz < -z)) continue;
    near.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  }
  return near;
}
