/**
 * A small DC fan as the bench draws it, so it reads as a fan at a glance: a square frame with rounded corners, a round
 * opening and four corner mounting holes, the motor's struts across its back, and a rotor of seven curved, pitched
 * blades round a hub, all dark gray plastic. Proportions follow a common 30 x 30 mm fan (holes 24 mm apart, a 28 mm
 * opening, a 12 mm hub) and scale with the frame's size. Each part is one merged geometry, so a fan costs two draws.
 *
 * Fan-local axes: x across, y up, z along the fan's axis; the struts sit on its back face (z < 0), the side the air
 * leaves a fan blowing in.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FAN_FRAME_DEPTH_MM } from './view_framing';

/** Shares of the frame's side: corner rounding, opening and hub radius, mounting holes' radius and their offset from the middle. */
const CORNER_SHARE = 0.1, OPENING_SHARE = 0.465, HUB_SHARE = 0.2, HOLE_SHARE = 0.055, HOLE_OFFSET_SHARE = 0.4;
const FAN_BLADES = 7;
/** How far each blade sweeps forward from root to tip, its angular width at the root and the tip, and its pitch, radians. */
const BLADE_SWEEP_RAD = 0.5, BLADE_ROOT_WIDTH_RAD = 0.42, BLADE_TIP_WIDTH_RAD = 0.7, BLADE_PITCH_RAD = 0.5;
const STRUTS = 4;

/** Merge geometries into one (mergeGeometries wants them all without an index), freeing the pieces. */
function mergedOf(pieces: THREE.BufferGeometry[], what: string): THREE.BufferGeometry {
  const flat = pieces.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(flat);
  if (!merged) throw new Error(`The ${what}'s pieces could not be merged`);
  for (const g of new Set([...pieces, ...flat])) g.dispose();
  return merged;
}

/** The frame: the plate with its opening and holes, extruded to the fan's depth, and the motor's struts on its back. */
export function fanFrameGeometry(sizeMm: number): THREE.BufferGeometry {
  const half = sizeMm / 2, corner = CORNER_SHARE * sizeMm, depth = FAN_FRAME_DEPTH_MM;
  const plate = new THREE.Shape();
  plate.moveTo(-half + corner, -half);
  plate.lineTo(half - corner, -half);
  plate.absarc(half - corner, -half + corner, corner, -Math.PI / 2, 0, false);
  plate.lineTo(half, half - corner);
  plate.absarc(half - corner, half - corner, corner, 0, Math.PI / 2, false);
  plate.lineTo(-half + corner, half);
  plate.absarc(-half + corner, half - corner, corner, Math.PI / 2, Math.PI, false);
  plate.lineTo(-half, -half + corner);
  plate.absarc(-half + corner, -half + corner, corner, Math.PI, Math.PI * 1.5, false);
  const opening = new THREE.Path();
  opening.absarc(0, 0, OPENING_SHARE * sizeMm, 0, Math.PI * 2, true);
  plate.holes.push(opening);
  for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    const hole = new THREE.Path();
    hole.absarc(sx * HOLE_OFFSET_SHARE * sizeMm, sy * HOLE_OFFSET_SHARE * sizeMm, HOLE_SHARE * sizeMm, 0, Math.PI * 2, true);
    plate.holes.push(hole);
  }
  const frame = new THREE.ExtrudeGeometry(plate, { depth, bevelEnabled: false, curveSegments: 20 });
  frame.translate(0, 0, -depth / 2);
  // The struts run from the hub out to the frame, diagonally, on the back face.
  const strutLength = OPENING_SHARE * sizeMm - HUB_SHARE * sizeMm * 0.8, strutMiddle = HUB_SHARE * sizeMm * 0.8 + strutLength / 2;
  const pieces: THREE.BufferGeometry[] = [frame];
  for (let k = 0; k < STRUTS; k++) {
    const angle = Math.PI / 4 + (k / STRUTS) * Math.PI * 2;
    const strut = new THREE.BoxGeometry(strutLength, 0.06 * sizeMm, 1.2);
    strut.translate(strutMiddle, 0, -depth / 2 + 0.6);
    strut.rotateZ(angle);
    pieces.push(strut);
  }
  return mergedOf(pieces, 'fan frame');
}

/** The rotor: the hub and its seven curved blades, each swept forward and pitched about its own middle. */
export function fanRotorGeometry(sizeMm: number): THREE.BufferGeometry {
  const depth = FAN_FRAME_DEPTH_MM, hubR = HUB_SHARE * sizeMm, tipR = OPENING_SHARE * sizeMm - 0.6;
  const hub = new THREE.CylinderGeometry(hubR, hubR, depth * 0.8, 28);
  hub.rotateX(Math.PI / 2);
  const pieces: THREE.BufferGeometry[] = [hub];
  // One blade's outline in the fan's plane: its leading edge out from the root, its trailing edge back, turned so
  // the blade's middle lies along +x for the pitch.
  const steps = 8, rootR = hubR * 0.92;
  const lead = (t: number) => BLADE_SWEEP_RAD * t, width = (t: number) => BLADE_ROOT_WIDTH_RAD + (BLADE_TIP_WIDTH_RAD - BLADE_ROOT_WIDTH_RAD) * t;
  const middle = lead(0.5) - width(0.5) / 2;
  const at = (r: number, angle: number) => new THREE.Vector2(r * Math.cos(angle - middle), r * Math.sin(angle - middle));
  const outline: THREE.Vector2[] = [];
  for (let k = 0; k <= steps; k++) { const t = k / steps; outline.push(at(rootR + (tipR - rootR) * t, lead(t))); }
  for (let k = steps; k >= 0; k--) { const t = k / steps; outline.push(at(rootR + (tipR - rootR) * t, lead(t) - width(t))); }
  const thickness = Math.max(0.6, 0.02 * sizeMm);
  for (let b = 0; b < FAN_BLADES; b++) {
    const blade = new THREE.ExtrudeGeometry(new THREE.Shape(outline), { depth: thickness, bevelEnabled: false });
    blade.translate(0, 0, -thickness / 2);
    blade.rotateX(BLADE_PITCH_RAD);
    blade.rotateZ(middle + (b / FAN_BLADES) * Math.PI * 2);
    pieces.push(blade);
  }
  return mergedOf(pieces, 'fan rotor');
}
