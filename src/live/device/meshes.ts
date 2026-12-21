/**
 * Bring your own solid: an STL, OBJ, PLY, 3MF or glTF from Fusion, Blender or
 * any CAD tool, loaded in the browser, sized in millimeters and placed on the
 * board as a part. Its footprint blocks the air and carries heat like any
 * other part; the scene draws it in NobuRF's own style. The file never leaves
 * the tab.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CASE_MESH_PREFIX, CASE_WALL_GUESS_MM, caseAirRoomMm, withVenting, type Device, type Part } from './device';
import { placePart } from './moves';

/** Loaded geometry by part id, kept outside the (cloneable) device. Centered, y up, in mm. */
export const meshRegistry = new Map<string, THREE.BufferGeometry>();

export const MESH_EXTENSIONS = ['stl', 'obj', 'ply', '3mf', 'glb', 'gltf'];

/** All triangles of a loaded scene as one geometry (positions only), world transforms applied. */
function flatten(root: THREE.Object3D): THREE.BufferGeometry {
  root.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', m.geometry.getAttribute('position').clone());
    if (m.geometry.index) g.setIndex(m.geometry.index.clone());
    g.applyMatrix4(m.matrixWorld);
    parts.push(g.index ? g.toNonIndexed() : g);
  });
  if (!parts.length) throw new Error('The file has no triangles');
  return parts.length === 1 ? parts[0] : mergeGeometries(parts)!;
}

async function load(file: File): Promise<{ geometry: THREE.BufferGeometry; zUp: boolean }> {
  const ext = file.name.split('.').pop()!.toLowerCase();
  const buf = await file.arrayBuffer();
  switch (ext) {
    case 'stl': { const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js'); return { geometry: new STLLoader().parse(buf), zUp: true }; }
    case 'ply': { const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js'); return { geometry: new PLYLoader().parse(buf), zUp: true }; }
    case 'obj': { const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js'); return { geometry: flatten(new OBJLoader().parse(new TextDecoder().decode(buf))), zUp: false }; }
    case '3mf': { const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js'); return { geometry: flatten(new ThreeMFLoader().parse(buf)), zUp: false }; }
    case 'glb': case 'gltf': {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const gltf = await new GLTFLoader().parseAsync(ext === 'gltf' ? new TextDecoder().decode(buf) : buf, '');
      return { geometry: flatten(gltf.scene), zUp: false };
    }
    default: throw new Error(`Unsupported file type .${ext}`);
  }
}

/**
 * Size a loaded solid in mm. CAD exports (STL from Fusion) are usually mm;
 * Blender's glTF/OBJ are meters, so a solid under 1 unit across is read as
 * meters. Returns the factor used and why.
 */
export function unitScale(sizeMax: number): { factor: number; note: string | null } {
  if (sizeMax < 1) return { factor: 1000, note: 'Read as meters (it was under 1 unit across).' };
  return { factor: 1, note: null };
}

/** A part, or the case when the solid reaches round the whole board. */
export interface MeshImport { device: Device; partId: string | null; notes: string[] }

/** The solid as the board's case: turned to lie along the board, centered on it, and its inside taken as the air's room. */
function asEnclosure(g: THREE.BufferGeometry, d: Device, label: string, room: { airRoomMm: number; snug: boolean }, notes: string[]): MeshImport {
  const marginMm = room.airRoomMm;
  g.computeBoundingBox();
  let size = g.boundingBox!.getSize(new THREE.Vector3());
  // Lie along the board: the case's longer side along the board's longer side.
  if ((size.x >= size.z) !== (d.board.lengthMm >= d.board.widthMm)) { g.rotateY(Math.PI / 2); g.computeBoundingBox(); size = g.boundingBox!.getSize(new THREE.Vector3()); }
  const c = g.boundingBox!.getCenter(new THREE.Vector3());
  g.translate(-c.x, -c.y, -c.z);
  g.computeVertexNormals();
  // Each case shape keeps its own id, so undo back to an earlier case draws and saves that case's shape.
  const meshId = newCaseMeshId();
  meshRegistry.set(meshId, g);
  notes.push(
    `Read as the case round the board (${size.x.toFixed(0)} × ${size.z.toFixed(0)} × ${size.y.toFixed(0)} mm), drawn in place of the bench's box. The Case button hides it.`,
    room.snug
      ? `It fits the board snugly, so the air inside is taken as ${marginMm.toFixed(0)} mm round the board, the least the air view works with.`
      : `The air flows inside it, about ${marginMm.toFixed(0)} mm round the board, taking its walls as ${CASE_WALL_GUESS_MM} mm thick.`,
  );
  notes.push('Its holes aren\'t read from the shape, so it starts sealed. Pick its vents, or a fan, in the heat or air view.');
  // Sealed: no vent or fan is drawn on a case whose holes aren't known.
  const sealed = withVenting(d, 'sealed');
  return { device: { ...sealed, caseMarginMm: marginMm, enclosure: { meshId, label, lengthMm: size.x, widthMm: size.z, heightMm: size.y } }, partId: null, notes };
}

/** A fresh meshRegistry id for a case's shape. */
export const newCaseMeshId = () => `${CASE_MESH_PREFIX}${Math.random().toString(36).slice(2, 10)}`;

export async function importMesh(file: File, d: Device): Promise<MeshImport> {
  const { geometry, zUp } = await load(file);
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (zUp) g.rotateX(-Math.PI / 2); // CAD z-up to the scene's y-up.
  g.computeBoundingBox();
  const notes: string[] = [];
  let size = g.boundingBox!.getSize(new THREE.Vector3());
  const unit = unitScale(Math.max(size.x, size.y, size.z));
  if (unit.note) notes.push(unit.note);
  g.scale(unit.factor, unit.factor, unit.factor);
  g.computeBoundingBox();
  size = g.boundingBox!.getSize(new THREE.Vector3());
  // Either way round: a case is turned to lie along the board.
  const along = Math.max(size.x, size.z), across = Math.min(size.x, size.z);
  const [caseLengthMm, caseWidthMm] = d.board.lengthMm >= d.board.widthMm ? [along, across] : [across, along];
  const caseRoom = caseAirRoomMm(d.board, caseLengthMm, caseWidthMm, size.y);
  if (caseRoom !== null) return asEnclosure(g, d, file.name.replace(/\.[^.]+$/, '').slice(0, 80), caseRoom, notes);
  // Keep it a part, not a second board: at most 60 % of the board's length or width.
  const fit = Math.min(1, (0.6 * d.board.lengthMm) / size.x, (0.6 * d.board.widthMm) / size.z);
  if (fit < 1) { g.scale(fit, fit, fit); notes.push(`Scaled to ${(fit * 100).toFixed(0)} % to fit on the board.`); }
  g.computeBoundingBox();
  const box = g.boundingBox!;
  const c = box.getCenter(new THREE.Vector3());
  g.translate(-c.x, -c.y, -c.z);
  g.computeVertexNormals();
  size = box.getSize(new THREE.Vector3());

  const base = file.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'part';
  let id = base;
  for (let n = 2; d.parts.some((p) => p.id === id); n++) id = `${base}${n}`;
  const part: Part = { id, kind: 'mesh', label: file.name.replace(/\.[^.]+$/, ''), xMm: 0, yMm: 0, wMm: size.x, dMm: size.z, heightMm: size.y, watts: 0 };
  // First free spot, scanning from the right end (away from the antenna).
  let at: { xMm: number; yMm: number } | null = null;
  for (let x = d.board.lengthMm - part.wMm - 1; x >= 1 && !at; x -= 2) for (let y = 1; y <= d.board.widthMm - part.dMm - 1 && !at; y += 2) at = placePart(d, part, x, y);
  if (!at) { at = { xMm: Math.max(1, d.board.lengthMm - part.wMm - 1), yMm: 1 }; notes.push('No free spot was big enough, so it overlaps other parts; drag it where it goes.'); }
  meshRegistry.set(id, g);
  notes.push(part.heightMm >= 2 ? 'No power is set for it, so it makes no heat; it does block the air.' : 'No power is set for it, so it makes no heat.');
  return { device: { ...d, parts: [...d.parts, { ...part, ...at }] }, partId: id, notes };
}
