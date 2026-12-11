/**
 * Bring your own solid: an STL, OBJ, PLY, 3MF or glTF from Fusion, Blender or
 * any CAD tool, loaded in the browser, sized in millimeters and placed on the
 * board as a part. Its footprint blocks the air and carries heat like any
 * other part; the scene draws it in NobuRF's own style. The file never leaves
 * the tab.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Device, Part } from './device';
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

export interface MeshImport { device: Device; partId: string; notes: string[] }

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
  // Keep it a part, not a second board: at most 60 % of the board's length or width.
  g.computeBoundingBox();
  size = g.boundingBox!.getSize(new THREE.Vector3());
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
