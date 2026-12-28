/**
 * Bring your own solid: an STL, OBJ, PLY, 3MF or glTF from Fusion, Blender or
 * any CAD tool, loaded in the browser, sized in millimeters and placed on the
 * board as a part. Its footprint blocks the air and carries heat like any
 * other part; the scene draws it in NobuRF's own style. The file never leaves
 * the tab.
 */
import * as THREE from 'three';
import { unzipSync } from 'fflate';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AIR_LAYER_MM, airCellMm, boardSeatWords, CASE_AIR_ROOM_MM, CASE_MESH_PREFIX, CASE_WALL_GUESS_MM, caseAirRoomMm, ownCaseRefusal, tallestPartMm, usualAirCellMm, withoutCase, type Device, type Part } from './device';
import { caseReadingNotes, meshRegistry, SIDE_WORD, sliceEnclosure, THICKEST_WALL_MM, turnOpenSideUp, type CaseOpening, type CaseWall, type EnclosureSlice, type OffSliceOpening } from './enclosure';
import { placePart } from './moves';

export { meshRegistry };

export const MESH_EXTENSIONS = ['stl', 'obj', 'ply', '3mf', 'glb', 'gltf'];

/**
 * The most triangles an imported solid may have. The scene file saves and reopens any solid up to this many (a finely
 * tessellated 2.2 million triangle case round-trips), so a larger one is refused when it is dropped, never accepted
 * and then refused when its board is reopened.
 */
export const MAX_SOLID_TRIANGLES = 2_500_000;

/** Millimeters in each unit a 3MF file may name in its model's unit attribute (the 3MF core spec's list). */
const THREE_MF_MM_PER_UNIT: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
/** Each unit in the words a note uses. */
const UNIT_WORDS: Record<string, string> = { micron: 'micrometers', millimeter: 'millimeters', centimeter: 'centimeters', inch: 'inches', foot: 'feet', meter: 'meters' };
/** A 3MF file's model parts (the XML of its 3D models), unzipped once for its unit and its triangle count. */
const threeMfModels = (bytes: Uint8Array): Uint8Array[] => Object.values(unzipSync(bytes, { filter: (f) => /^3D\/.*\.model$/i.test(f.name) }));
/** A 3MF model's start tag sits in its first few kilobytes, after the XML declaration and any comment. */
const MODEL_HEAD_BYTES = 64 * 1024;

/**
 * A unit a solid is read in, how many millimeters one of it is, and where it came from: its file, its format's default
 * where the file names none (a 3MF with no unit attribute is in mm), a guess, or the person's pick.
 */
interface FileUnit {
  name: string;
  mmPerUnit: number;
  from: 'file' | 'format_default' | 'guess' | 'picked';
}

/** The units a person can pick for a solid whose file names none, by a button on its note or through their AI. */
export const PICKABLE_UNITS = ['millimeter', 'centimeter', 'inch', 'micron'] as const;
export type PickableUnit = (typeof PICKABLE_UNITS)[number];

/**
 * How a solid whose file names no unit was read: in a unit guessed (not millimeters) or picked, and the units it can be
 * read in again (micrometers only for a file far too large in millimeters). These hold the unit it was read in too when
 * the guess stood it another way than its format's own up axis: read in that unit again, it is read as a file naming
 * that unit is, and may stand otherwise.
 */
export interface UnitReading { readIn: string; picked: boolean; canReadIn: PickableUnit[] }

/** A unit in the words a note or a button uses: micrometers, millimeters, centimeters, inches, feet, meters. */
export const unitWords = (name: string): string => UNIT_WORDS[name] ?? fail(`no words for the unit ${name}`);
const fail = (message: string): never => { throw new Error(message); };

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

/**
 * The unit a 3MF file's models say they are in. three's ThreeMFLoader reads the attribute but leaves the shape in the
 * file's own units, so it is read here from the model parts themselves. The spec makes millimeters the default.
 */
function threeMfUnit(models: Uint8Array[]): FileUnit {
  const stated = models.map((data) => {
    const head = new TextDecoder().decode(data.subarray(0, MODEL_HEAD_BYTES));
    const tag = /<(?:[\w-]+:)?model\b[^>]*>/.exec(head);
    if (!tag) throw new Error('The 3MF file has a model part with no model in it');
    return /\sunit\s*=\s*["']([^"']*)["']/.exec(tag[0])?.[1] ?? null;
  });
  const names = stated.map((name) => name ?? 'millimeter');
  if (new Set(names).size > 1) throw new Error(`The 3MF file's model parts give different units (${[...new Set(names)].join(', ').slice(0, 80)})`);
  const mmPerUnit = THREE_MF_MM_PER_UNIT[names[0]];
  if (mmPerUnit === undefined) throw new Error(`The 3MF file gives its unit as "${names[0].slice(0, 20)}", which is not one 3MF defines`);
  return { name: names[0], mmPerUnit, from: stated.every((name) => name !== null) ? 'file' : 'format_default' };
}

/**
 * Throws, naming the file it needs, when a .gltf keeps its triangles in another file (the usual two-file glTF export,
 * case.gltf beside case.bin): a dropped file comes alone, so that other file can't be read with it. A buffer written
 * into the .gltf itself (a data: address) is read as usual.
 */
function refuseGltfWithOutsideBuffers(fileName: string, text: string): void {
  let parsed: { buffers?: Array<{ uri?: unknown }> };
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${fileName} is not a glTF file this can read (its text is not JSON: ${(error as Error).message})`);
  }
  const outside = (parsed.buffers ?? []).map((b) => b.uri).filter((uri): uri is string => typeof uri === 'string' && !uri.startsWith('data:'));
  if (outside.length) {
    throw new Error(`${fileName} keeps its triangles in a separate file (${outside[0].slice(0, 60)}), which can't come along with a dropped .gltf. Export it as a .glb (binary glTF, one file) and drop that.`);
  }
}

/** A PLY file's text header, which gives its face count even when its body is binary, fits in this many bytes. */
const PLY_HEADER_MOST_BYTES = 64 * 1024;
/** A binary STL's 80-byte header, then its triangle count, then 50 bytes a triangle. */
const STL_HEADER_BYTES = 84;
const STL_BYTES_PER_TRIANGLE = 50;
/**
 * A binary STL whose header gives triangles needing more than this many times the file's bytes, and whose body holds
 * whole triangles, is not a file cut short (a cut loses a part of it, not nearly all, and stops mid-triangle as often
 * as not) but one whose triangle count is damaged. One whose body stops mid-triangle is cut short, however much.
 */
const STL_DAMAGED_COUNT_TIMES_FILE = 10;

/** How many times a word turns up in a text. */
function countOf(text: string, word: string): number {
  let count = 0;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) count++;
  return count;
}

/**
 * An STL's triangle count, and the bytes to hand three's loader, decided the way that loader decides between binary and
 * text, but with bytes after a binary STL's last triangle allowed, as some exporters leave them. A file exactly as long
 * as its header's count needs is binary; one that starts with "solid" (after a byte order mark of up to five bytes, as
 * three allows) and has facets is text; any other file at least as long as its header's count needs is binary, cut to
 * that length, so that three reads it as binary even where its header starts with "solid", as many binary exporters
 * write it. Throws on a binary STL shorter than its count needs, which three would read past its end, saying it is cut
 * short, or, where its body holds whole triangles and its count needs far more bytes than the file has, that its count
 * is damaged.
 */
function stlToRead(fileName: string, buf: ArrayBuffer): { triangles: number; bytes: ArrayBuffer } {
  const stated = buf.byteLength >= STL_HEADER_BYTES ? new DataView(buf).getUint32(80, true) : -1;
  const binaryLength = stated >= 0 ? STL_HEADER_BYTES + STL_BYTES_PER_TRIANGLE * stated : Infinity;
  if (binaryLength === buf.byteLength) return { triangles: stated, bytes: buf };
  const bytes = new Uint8Array(buf);
  const startsAsText = /^[^]{0,5}solid/.test(new TextDecoder().decode(bytes.subarray(0, 10)));
  if (startsAsText) {
    const facets = countOf(new TextDecoder().decode(bytes), 'endfacet');
    // With no facets, a file shorter than a binary STL's header, or whose header gives no triangles, is an empty STL
    // (refused as having no triangles). One whose header gives triangles it can't hold is a binary STL cut short, its
    // header starting with "solid" as many binary exporters write it.
    if (facets > 0 || stated <= 0) return { triangles: facets, bytes: buf };
  }
  if (binaryLength < buf.byteLength) return { triangles: stated, bytes: buf.slice(0, binaryLength) };
  const asText = startsAsText ? 'it starts as a text STL does but has no facets' : 'it does not start as a text STL does';
  const fileBytes = buf.byteLength.toLocaleString('en-US');
  const bodyHoldsWholeTriangles = stated >= 0 && (buf.byteLength - STL_HEADER_BYTES) % STL_BYTES_PER_TRIANGLE === 0;
  if (bodyHoldsWholeTriangles && binaryLength > STL_DAMAGED_COUNT_TIMES_FILE * buf.byteLength) {
    throw new Error(`${fileName} is not an STL file this can read: ${asText}, and as a binary STL its header's triangle count is damaged, giving ${stated.toLocaleString('en-US')} triangles, which would need ${binaryLength.toLocaleString('en-US')} bytes, in a file of ${fileBytes} bytes.`);
  }
  const short = stated >= 0
    ? `${fileBytes} bytes where the ${stated.toLocaleString('en-US')} triangles its header gives need ${binaryLength.toLocaleString('en-US')}`
    : `${fileBytes} bytes where a binary STL's header alone takes ${STL_HEADER_BYTES}`;
  throw new Error(`${fileName} is not an STL file this can read: ${asText}, and as a binary STL it is cut short, with ${short}.`);
}

/** A PLY element (vertex, face, tristrips or another the file names), how many rows it has, and its properties in order. */
interface PlyElement {
  name: string;
  rows: number;
  properties: Array<{ name: string; type: string; listCountType: string | null }>;
}

/** A PLY scalar type's size in a binary body and how to read it, by its sized name. */
const PLY_SCALARS: Record<string, { bytes: number; read: (view: DataView, at: number, littleEndian: boolean) => number }> = {
  int8: { bytes: 1, read: (v, at) => v.getInt8(at) },
  uint8: { bytes: 1, read: (v, at) => v.getUint8(at) },
  int16: { bytes: 2, read: (v, at, le) => v.getInt16(at, le) },
  uint16: { bytes: 2, read: (v, at, le) => v.getUint16(at, le) },
  int32: { bytes: 4, read: (v, at, le) => v.getInt32(at, le) },
  uint32: { bytes: 4, read: (v, at, le) => v.getUint32(at, le) },
  float32: { bytes: 4, read: (v, at, le) => v.getFloat32(at, le) },
  float64: { bytes: 8, read: (v, at, le) => v.getFloat64(at, le) },
};
/** The PLY spec's older names for the same types, which most writers still use. */
const PLY_OLD_TYPE_NAMES: Record<string, string> = { char: 'int8', uchar: 'uint8', short: 'int16', ushort: 'uint16', int: 'int32', uint: 'uint32', float: 'float32', double: 'float64' };
const plyScalar = (name: string) => PLY_SCALARS[PLY_OLD_TYPE_NAMES[name] ?? name];

/** A PLY file's header: its body's format, its elements, and the byte its body starts at. */
function plyHeader(fileName: string, bytes: Uint8Array): { format: string; elements: PlyElement[]; bodyStart: number } {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, PLY_HEADER_MOST_BYTES));
  const end = /end_header\r?\n/.exec(head);
  if (!head.startsWith('ply') || !end) throw new Error(`${fileName} is not a PLY file this can read: it does not start with a PLY header.`);
  let format = '';
  const elements: PlyElement[] = [];
  for (const line of head.slice(0, end.index).split(/\r?\n/)) {
    const words = line.trim().split(/\s+/);
    if (words[0] === 'format') format = words[1];
    else if (words[0] === 'element') elements.push({ name: words[1], rows: Number(words[2]), properties: [] });
    else if (words[0] === 'property') {
      const element = elements[elements.length - 1];
      const property = words[1] === 'list' ? { name: words[4], type: words[3], listCountType: words[2] } : { name: words[2], type: words[1], listCountType: null };
      if (!element || !plyScalar(property.type) || (property.listCountType !== null && !plyScalar(property.listCountType))) {
        throw new Error(`${fileName} is not a PLY file this can read: its header has a property it can't place (${line.trim().slice(0, 60)}).`);
      }
      element.properties.push(property);
    }
  }
  if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(format)) throw new Error(`${fileName} is not a PLY file this can read: its format "${format.slice(0, 30)}" is not ascii or binary.`);
  if (elements.some((e) => !Number.isInteger(e.rows) || e.rows < 0)) throw new Error(`${fileName} is not a PLY file this can read: its header gives an element no row count.`);
  const bodyStart = end.index + end[0].length;
  // Each row takes at least this many bytes: in binary, its values' sizes (a list at least its count); in text, a
  // character and a space for each value (the file's last value may have no space after it).
  const leastRowBytes = (e: PlyElement) => (format === 'ascii' ? 2 * e.properties.length : e.properties.reduce((sum, p) => sum + plyScalar(p.listCountType ?? p.type).bytes, 0));
  const leastBodyBytes = elements.reduce((sum, e) => sum + e.rows * leastRowBytes(e), 0) - (format === 'ascii' ? 1 : 0);
  const bodyBytes = bytes.length - bodyStart;
  if (leastBodyBytes > bodyBytes) {
    const rows = elements.map((e) => `${e.rows.toLocaleString('en-US')} ${e.name}`).join(', ');
    throw new Error(`${fileName} is not a PLY file this can read: its header gives more rows (${rows.slice(0, 120)}) than its ${bodyBytes.toLocaleString('en-US')}-byte body can hold (the file may be cut short or its header damaged).`);
  }
  return { format, elements, bodyStart };
}

/**
 * A PLY file's corners and triangles. Read here, not by three's loader, which takes faces of three or four corners only
 * and reads no triangle strips, so a face of more corners or a file of strips (as scanners write them) would lose its
 * triangles without a word. A face of any number of corners is cut into triangles fanned from its first corner, and
 * each strip of a tristrips element (strips are split by -1) into its triangles, every other one turned so that all
 * face the same way. Triangles a strip repeats a corner in, which only join strips, are left out.
 */
function readPly(fileName: string, buf: ArrayBuffer): THREE.BufferGeometry {
  const bytes = new Uint8Array(buf);
  const { format, elements, bodyStart } = plyHeader(fileName, bytes);
  const view = new DataView(buf);
  const littleEndian = format === 'binary_little_endian';
  let at = bodyStart;
  const text = format === 'ascii' ? new TextDecoder().decode(bytes.subarray(bodyStart)) : '';
  const word = /\S+/g;
  const cutShort = () => new Error(`${fileName} is not a PLY file this can read: its body ends before its header's rows do (the file may be cut short).`);
  const read = (type: string): number => {
    if (format === 'ascii') {
      const found = word.exec(text);
      if (!found) throw cutShort();
      return Number(found[0]);
    }
    const scalar = plyScalar(type);
    if (at + scalar.bytes > buf.byteLength) throw cutShort();
    const value = scalar.read(view, at, littleEndian);
    at += scalar.bytes;
    return value;
  };
  const vertex = elements.find((e) => e.name === 'vertex');
  const axes = vertex ? ['x', 'y', 'z'].map((axis) => vertex.properties.findIndex((p) => p.name === axis && p.listCountType === null)) : [];
  if (!vertex || axes.some((k) => k < 0)) throw new Error(`${fileName} is not a PLY file this can read: it gives no x, y and z for its corners.`);
  const positions = new Float32Array(vertex.rows * 3);
  const triangles: number[] = [];
  const triangle = (a: number, b: number, c: number) => {
    if (![a, b, c].every((k) => Number.isInteger(k) && k >= 0 && k < vertex.rows)) throw new Error(`${fileName} is not a PLY file this can read: a face names a corner it doesn't have.`);
    triangles.push(a, b, c);
  };
  for (const element of elements) {
    const corners = element.name === 'face' || element.name === 'tristrips' ? element.properties.findIndex((p) => (p.name === 'vertex_indices' || p.name === 'vertex_index') && p.listCountType !== null) : -1;
    for (let row = 0; row < element.rows; row++) {
      element.properties.forEach((property, n) => {
        if (property.listCountType === null) {
          const value = read(property.type);
          if (element === vertex) { const axis = axes.indexOf(n); if (axis >= 0) positions[3 * row + axis] = value; }
          return;
        }
        // A list can't be longer than the file, so a count past that is a damaged body, not an allocation to try.
        const length = read(property.listCountType);
        if (!(length >= 0 && length <= buf.byteLength)) throw cutShort();
        const list = Array.from({ length }, () => read(property.type));
        if (n !== corners) return;
        if (element.name === 'face') { for (let k = 2; k < list.length; k++) triangle(list[0], list[k - 1], list[k]); return; }
        let start = 0;
        for (let k = 0; k <= list.length; k++) {
          if (k < list.length && list[k] >= 0) continue;
          for (let s = start; s + 2 < k; s++) {
            const [a, b, c] = list.slice(s, s + 3);
            if (a !== b && b !== c && a !== c) { if ((s - start) % 2 === 0) triangle(a, b, c); else triangle(b, a, c); }
          }
          start = k + 1;
        }
      });
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(triangles), 1));
  return geometry;
}

/**
 * The fewest triangles the file can hold, read from its header or counted in its text before a loader builds them, so
 * a file far over the limit is refused before it fills the tab's memory, and an empty one with a plain message. For a
 * face with more corners, a row of strips, or a shape placed more than once, a loader makes more triangles, so the
 * count once loaded is checked again. (An STL's count is read with the bytes to load, by stlToRead.)
 */
function leastTrianglesInFile(fileName: string, ext: string, buf: ArrayBuffer, models: Uint8Array[] | null): number {
  const bytes = new Uint8Array(buf);
  const text = () => new TextDecoder().decode(bytes);
  switch (ext) {
    case 'ply': {
      // Each face is at least one triangle, and so is each row of a tristrips element (a row holds one or more strips).
      const { elements } = plyHeader(fileName, bytes);
      return elements.filter((e) => e.name === 'face' || e.name === 'tristrips').reduce((sum, e) => sum + e.rows, 0);
    }
    case 'obj': return (text().match(/^\s*f\s/gm) ?? []).length;
    case '3mf': return models!.reduce((sum, data) => sum + (new TextDecoder().decode(data).match(/<(?:[\w-]+:)?triangle\b/g) ?? []).length, 0);
    case 'glb': case 'gltf': {
      // A .glb is a 12-byte header, then its JSON chunk's length and type, then the JSON itself.
      if (ext === 'glb' && buf.byteLength < 20) throw new Error(`${fileName} is not a GLB file this can read: it is shorter than a GLB's own header.`);
      const json = ext === 'gltf' ? text() : new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(buf).getUint32(12, true)));
      let parsed: { meshes?: Array<{ primitives?: Array<{ mode?: number; indices?: number; attributes?: { POSITION?: number } }> }>; accessors?: Array<{ count?: number }> };
      try {
        parsed = JSON.parse(json);
      } catch (error) {
        throw new Error(`${fileName} is not a glTF file this can read (its JSON is damaged: ${(error as Error).message})`);
      }
      const countAt = (accessor: number | undefined) => (accessor === undefined ? 0 : parsed.accessors?.[accessor]?.count ?? 0);
      // Mode 4 (the default) is plain triangles, three corners each; a strip (5) or a fan (6) makes a triangle of each
      // corner after its first two; points and lines (0 to 3) make none.
      const trianglesOf = (mode: number, corners: number) => (mode === 4 ? Math.floor(corners / 3) : mode === 5 || mode === 6 ? Math.max(0, corners - 2) : 0);
      return (parsed.meshes ?? []).flatMap((m) => m.primitives ?? [])
        .reduce((sum, q) => sum + trianglesOf(q.mode ?? 4, q.indices !== undefined ? countAt(q.indices) : countAt(q.attributes?.POSITION)), 0);
    }
    default: throw new Error(`Unsupported file type .${ext}`);
  }
}

/** Refuses a file over the triangle limit, read before or after loading it. */
function refuseOverTheLimit(fileName: string, triangles: number): void {
  if (triangles > MAX_SOLID_TRIANGLES) {
    throw new Error(`${fileName} has ${triangles.toLocaleString('en-US')} triangles, more than the ${MAX_SOLID_TRIANGLES.toLocaleString('en-US')} a saved board can hold. Simplify (decimate) it in your CAD tool or slicer and drop it again.`);
  }
}

/**
 * The file's triangles, which way its format puts up, and its unit where the file names one. 3MF is z-up by its spec
 * (every slicer and CAD tool writes it so), STL and PLY are z-up as CAD tools export them, and OBJ and glTF are y-up
 * as Blender and the glTF spec have them. A case whose file breaks its format's habit is found by its shape
 * (readingAsCase).
 */
async function load(file: File): Promise<{ geometry: THREE.BufferGeometry; zUp: boolean; unit: FileUnit | null }> {
  const ext = file.name.split('.').pop()!.toLowerCase();
  const buf = await file.arrayBuffer();
  const models = ext === '3mf' ? threeMfModels(new Uint8Array(buf)) : null;
  const stl = ext === 'stl' ? stlToRead(file.name, buf) : null;
  const least = stl ? stl.triangles : leastTrianglesInFile(file.name, ext, buf, models);
  if (least === 0) throw new Error(`${file.name} has no triangles in it, so there is no shape to read. Export it again from your CAD tool.`);
  refuseOverTheLimit(file.name, least);
  switch (ext) {
    case 'stl': { const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js'); return { geometry: new STLLoader().parse(stl!.bytes), zUp: true, unit: null }; }
    case 'ply': return { geometry: readPly(file.name, buf), zUp: true, unit: null };
    case 'obj': { const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js'); return { geometry: flatten(new OBJLoader().parse(new TextDecoder().decode(buf))), zUp: false, unit: null }; }
    case '3mf': {
      const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js');
      return { geometry: flatten(new ThreeMFLoader().parse(buf)), zUp: true, unit: threeMfUnit(models!) };
    }
    case 'glb': case 'gltf': {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const text = ext === 'gltf' ? new TextDecoder().decode(buf) : null;
      if (text !== null) refuseGltfWithOutsideBuffers(file.name, text);
      const gltf = await new GLTFLoader().parseAsync(text ?? buf, '');
      return { geometry: flatten(gltf.scene), zUp: false, unit: null };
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

/** The note on the unit a solid is read in, or null for millimeters its file or format gives. */
function unitNote(unit: FileUnit): string | null {
  if (unit.from === 'picked') return `Read in ${UNIT_WORDS[unit.name]}, as you picked.`;
  return unit.name === 'millimeter' ? null : `Read in ${UNIT_WORDS[unit.name]}, as its file says.`;
}

/**
 * A part, or the case when the solid reaches round the whole board, and, for a file that names no unit read in a unit
 * guessed or picked, that unit and the others it can be read in again.
 */
export interface MeshImport { device: Device; partId: string | null; notes: string[]; unitReading: UnitReading | null }

/** A case is at most this long, wide or tall, as the air solve takes cases (device.ts keeps the same limit). */
const FAR_TOO_LARGE_MM = 1000;
/** Units a file with no unit of its own may really be in, tried when in millimeters it is far too small for a case. */
const UNITS_OF_A_SMALL_FILE: FileUnit[] = [{ name: 'inch', mmPerUnit: 25.4, from: 'guess' }, { name: 'centimeter', mmPerUnit: 10, from: 'guess' }];
/** The unit a file with no unit of its own may really be in, tried when in millimeters it is far too large for one. */
const UNITS_OF_A_LARGE_FILE: FileUnit[] = [{ name: 'micron', mmPerUnit: 0.001, from: 'guess' }];
/** A face this close to square to an axis counts as a flat face across it. */
const FLAT_FACE_WITHIN_RAD = (5 * Math.PI) / 180;
/** A face this close to upright counts as part of a wall, when finding which way a case's walls run. */
const UPRIGHT_FACE_WITHIN_RAD = (10 * Math.PI) / 180;
/** Wall directions are binned this finely, folded to a quarter turn. */
const WALL_DIRECTION_BIN_RAD = (0.5 * Math.PI) / 180;
/** Walls within this of the most common direction run that way. */
const WALL_DIRECTION_SPREAD_RAD = (1 * Math.PI) / 180;
/**
 * Straight walls must hold at least this share of all the upright faces to set which way the case runs. A round or
 * oval case's faces spread over every direction, so it holds far less, and it is left as its file has it.
 */
const STRAIGHT_WALL_LEAST_SHARE = 0.3;
/** A case further than this off square in its file is turned square: closer, and it is a rounding in its export. */
const SQUARE_WITHIN_RAD = (0.5 * Math.PI) / 180;
/** A connector this close to a board edge faces the wall of the case on that side. */
const CONNECTOR_AT_EDGE_MM = 2;

/** One way the solid could stand: the turn that puts it so, the scene axis that turn puts up, and the file's name for it. */
interface Standing { turn: THREE.Matrix4; sceneAxisUp: 0 | 1 | 2; fileAxisUp: string; ownUp: boolean }

/** The ways a solid could stand: its format's own up first, then the other two axes up. */
function standings(zUp: boolean): Standing[] {
  // The scene is y-up. A z-up file was turned by −90° about x to get there, so its own y now runs along the scene's −z;
  // turning by +90° about x puts that back up. A y-up file's z is put up by the turn a z-up file gets.
  return [
    { turn: new THREE.Matrix4(), sceneAxisUp: 1, fileAxisUp: zUp ? 'z' : 'y', ownUp: true },
    { turn: new THREE.Matrix4().makeRotationX(zUp ? Math.PI / 2 : -Math.PI / 2), sceneAxisUp: 2, fileAxisUp: zUp ? 'y' : 'z', ownUp: false },
    { turn: new THREE.Matrix4().makeRotationZ(Math.PI / 2), sceneAxisUp: 0, fileAxisUp: 'x', ownUp: false },
  ];
}

/** A triangle's normal, as long as twice its area, from its corners at t in a flat x y z list. */
function triangleNormal(p: Float32Array, t: number): [number, number, number] {
  const ux = p[t + 3] - p[t], uy = p[t + 4] - p[t + 1], uz = p[t + 5] - p[t + 2];
  const vx = p[t + 6] - p[t], vy = p[t + 7] - p[t + 1], vz = p[t + 8] - p[t + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/** Twice the area of the triangles that lie flat across each scene axis (on either face), summed per axis. */
function flatFaceArea(positions: Float32Array): [number, number, number] {
  const area: [number, number, number] = [0, 0, 0];
  const cosWithin = Math.cos(FLAT_FACE_WITHIN_RAD);
  for (let t = 0; t < positions.length; t += 9) {
    const n = triangleNormal(positions, t);
    const len = Math.hypot(n[0], n[1], n[2]);
    for (let a = 0; a < 3; a++) if (len > 0 && Math.abs(n[a]) >= cosWithin * len) area[a] += len;
  }
  return area;
}

/**
 * The direction the solid's straight walls run in once turned by turn, folded to a quarter turn: the angle about the
 * scene's up axis, between −45° and 45°, that squares them to the axes when the solid is turned by it about y. Zero
 * when no direction holds STRAIGHT_WALL_LEAST_SHARE of its upright faces (a round case).
 */
function wallDirectionRad(positions: Float32Array, turn: THREE.Matrix4): number {
  // Matrix3 elements are column-major.
  const r = new THREE.Matrix3().setFromMatrix4(turn).elements;
  const quarter = Math.PI / 2;
  const bins = Math.round(quarter / WALL_DIRECTION_BIN_RAD);
  const weight = new Float64Array(bins), angleTimesWeight = new Float64Array(bins);
  const sinWithin = Math.sin(UPRIGHT_FACE_WITHIN_RAD);
  let upright = 0;
  for (let t = 0; t < positions.length; t += 9) {
    const [a, b, c] = triangleNormal(positions, t);
    const nx = r[0] * a + r[3] * b + r[6] * c, ny = r[1] * a + r[4] * b + r[7] * c, nz = r[2] * a + r[5] * b + r[8] * c;
    const len = Math.hypot(nx, ny, nz);
    if (len === 0 || Math.abs(ny) > sinWithin * len) continue;
    let folded = Math.atan2(nz, nx) % quarter;
    if (folded < 0) folded += quarter;
    const bin = Math.min(bins - 1, Math.floor(folded / WALL_DIRECTION_BIN_RAD));
    weight[bin] += len;
    angleTimesWeight[bin] += len * folded;
    upright += len;
  }
  if (upright === 0) return 0;
  const spread = Math.round(WALL_DIRECTION_SPREAD_RAD / WALL_DIRECTION_BIN_RAD);
  const around = (k: number) => {
    let w = 0, aw = 0;
    for (let s = -spread; s <= spread; s++) {
      const raw = k + s, bin = (raw + bins) % bins;
      // A bin past the fold at 0 or 90° holds the same directions a quarter turn on, kept continuous here.
      const shift = raw < 0 ? -quarter : raw >= bins ? quarter : 0;
      w += weight[bin];
      aw += angleTimesWeight[bin] + weight[bin] * shift;
    }
    return { w, aw };
  };
  let best = around(0);
  for (let k = 1; k < bins; k++) { const here = around(k); if (here.w > best.w) best = here; }
  if (best.w < STRAIGHT_WALL_LEAST_SHARE * upright) return 0;
  const angle = (((best.aw / best.w) % quarter) + quarter) % quarter;
  return angle > quarter / 2 ? angle - quarter : angle;
}

/** The solid's outside size once turned by turn, in its file's units. */
function sizeOnceTurned(positions: Float32Array, turn: THREE.Matrix4): THREE.Vector3 {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let k = 0; k < positions.length; k += 3) box.expandByPoint(v.set(positions[k], positions[k + 1], positions[k + 2]).applyMatrix4(turn));
  return box.getSize(new THREE.Vector3());
}

/** How a solid is read as a case: its turn and unit, the air room it leaves round the board, and the notes on why. */
interface CaseReading {
  turn: THREE.Matrix4;
  mmPerUnit: number;
  room: { airRoomMm: number; snug: boolean };
  /** True when its file had it lying across the board, so it got a quarter turn that nothing in the file says the way of. */
  turnedCrosswise: boolean;
  notes: string[];
  /**
   * True when, in a unit only guessed, it was stood another way than its format's own up axis, as the closest fit: a
   * file naming that unit is read by its format's rules, which may stand it otherwise or not take it as a case.
   */
  standingGuessed: boolean;
}

/** The length, width and height of a case of this outside size once it lies along the board, mm. */
function alongTheBoard(size: THREE.Vector3, d: Device): [number, number, number] {
  const along = Math.max(size.x, size.z), across = Math.min(size.x, size.z);
  return d.board.lengthMm >= d.board.widthMm ? [along, across, size.y] : [across, along, size.y];
}

const sizeWords = (s: [number, number, number]) => s.map((v) => v.toFixed(v < 10 ? 1 : 0)).join(' × ');

/**
 * A solid that, standing on its format's own up axis in its file's unit, reaches round the board and holds it but
 * leaves more air round it than the air solve takes: the room it would leave, and how it stands, to check it is hollow.
 */
interface RoomyReading { tooRoomyMm: number; turn: THREE.Matrix4; mmPerUnit: number }

/**
 * A solid whose file names no unit, far too small (or large) for a case in millimeters, whose best fit round the board
 * in a guessed unit is not closed round it: it stays a part in millimeters, a guess the person can correct.
 */
interface DeclinedReading { fitDeclined: true }

/**
 * Whether, and how, the solid reads as the case round the board. It is tried in its file's unit (or, with none named,
 * meters when it is under a unit across, else millimeters), standing on its format's own up axis, and squared by its
 * longest straight walls when its file has it at an angle. A case its file stands on its side (read so, it can't reach
 * round the board) stands instead on the axis whose flat faces are largest, so its floor goes down. Standing on its own
 * up axis it may reach round the board and only be too roomy for the air solve: that is said as it is (a RoomyReading),
 * and no other axis is tried, since one would read a roomy box as a snug slot on its side. With no unit named and
 * nothing that is a case in millimeters, a solid far too small (or too large) for one is tried in the units a case may
 * be drawn in, every way of standing, and its best fit round the board there is taken only when it is closed round the
 * board, with a floor, a lid and side openings small against its walls, so a small part stays a small part (a
 * DeclinedReading: its millimeters are then a guess the person can correct).
 */
function readingAsCase(positions: Float32Array, zUp: boolean, unit: FileUnit | null, d: Device): CaseReading | RoomyReading | DeclinedReading | null {
  const ways = standings(zUp);
  const tried = new Map<number, { way: Standing; squareRad: number; size: THREE.Vector3; crosswise: boolean; turn: THREE.Matrix4 }>();
  // Each way of standing is worked out only when it is needed: a big file that reads right as it stands is read once.
  const tryWay = (w: number) => {
    const known = tried.get(w);
    if (known) return known;
    const way = ways[w];
    const found = wallDirectionRad(positions, way.turn);
    const squareRad = Math.abs(found) > SQUARE_WITHIN_RAD ? found : 0;
    const squared = squareRad ? new THREE.Matrix4().makeRotationY(squareRad).multiply(way.turn) : way.turn;
    const size = sizeOnceTurned(positions, squared);
    // A case lies along the board: its longer side along the board's longer side.
    const crosswise = (size.x >= size.z) !== (d.board.lengthMm >= d.board.widthMm);
    const turn = crosswise ? new THREE.Matrix4().makeRotationY(Math.PI / 2).multiply(squared) : squared;
    const t = { way, squareRad, size, crosswise, turn };
    tried.set(w, t);
    return t;
  };
  let order: number[] | null = null;
  const waysInOrder = () => (order ??= (() => {
    const flat = flatFaceArea(positions);
    return [0, ...[1, 2].sort((a, b) => flat[ways[b].sceneAxisUp] - flat[ways[a].sceneAxisUp])];
  })());
  const caseStandingSo = (w: number, mmPerUnit: number) => {
    const t = tryWay(w);
    const mm = alongTheBoard(t.size.clone().multiplyScalar(mmPerUnit), d);
    const room = caseAirRoomMm(d.board, ...mm);
    return room ? { ...t, mm, room } : null;
  };
  type CaseStanding = NonNullable<ReturnType<typeof caseStandingSo>>;
  /**
   * The first way of standing that is a case round the board in this unit. Its own way is tried alone first: the other
   * ways are sorted (and their faces read) only when it isn't a case.
   */
  const firstCaseIn = (mmPerUnit: number) => {
    const asItStands = caseStandingSo(0, mmPerUnit);
    if (asItStands) return asItStands;
    for (const w of waysInOrder().slice(1)) {
      const turned = caseStandingSo(w, mmPerUnit);
      if (turned) return turned;
    }
    return null;
  };
  /** How far a case of this size reaches past the board on its roomier side, mm. */
  const roomierSideMm = (mm: [number, number, number]) => Math.max(mm[0] - d.board.lengthMm, mm[1] - d.board.widthMm) / 2;
  /**
   * Why the case stands as it does. Stood on another axis than its own up, it is because its own up doesn't reach round
   * the board in this unit, or (in a unit only guessed) because its own up would hug the board closer than any print's
   * walls, or reach far past it one way, where the other way fits closer.
   */
  const standingNotes = (t: CaseStanding, mmPerUnit: number) => {
    const notes: string[] = [];
    if (!t.way.ownUp) {
      const ownUpThere = caseStandingSo(0, mmPerUnit);
      const asItsFormatHasIt = `Read with its file's ${ways[0].fileAxisUp} axis up, as its format has it`;
      const insteadOn = `so it was stood on its file's ${t.way.fileAxisUp} axis instead`;
      notes.push(!ownUpThere
        ? `${asItsFormatHasIt}, it lies on its side and can't reach round the board, ${insteadOn}, its largest flat face down.`
        : ownUpThere.room.snug
          ? `${asItsFormatHasIt}, it fits round the board only snugly, with walls thinner than any print, ${insteadOn}, which ${t.room.snug ? 'hugs the board closer on its roomier side' : 'leaves room round the board'}.`
          : `${asItsFormatHasIt}, it would reach ${roomierSideMm(ownUpThere.mm).toFixed(0)} mm past the board at each end, further than a case does, ${insteadOn}, which fits the board closer.`);
    }
    if (t.squareRad !== 0) notes.push(`It sits turned ${Math.abs((t.squareRad * 180) / Math.PI).toFixed(0)}° in its file, so it was turned square by its longest straight wall before its walls were read.`);
    return notes;
  };

  const own = tryWay(0);
  const sizeMax = Math.max(own.size.x, own.size.y, own.size.z);
  const metersGuess = unitScale(sizeMax);
  const baseMmPerUnit = unit ? unit.mmPerUnit : metersGuess.factor;
  const baseUnitNote = unit ? unitNote(unit) : metersGuess.note;
  const baseUnitNotes = baseUnitNote ? [baseUnitNote] : [];
  // The room caseAirRoomMm measures (half the spare length or width, less a wall), and whether the solid would be a
  // case if it were drawn in to half the most room: then too much room is all that keeps it from being one.
  const ownMm = alongTheBoard(own.size.clone().multiplyScalar(baseMmPerUnit), d);
  const ownRoomMm = Math.min(ownMm[0] - d.board.lengthMm, ownMm[1] - d.board.widthMm) / 2 - CASE_WALL_GUESS_MM;
  const spareMm = 2 * (ownRoomMm - CASE_AIR_ROOM_MM.most / 2);
  if (ownRoomMm > CASE_AIR_ROOM_MM.most && caseAirRoomMm(d.board, ownMm[0] - spareMm, ownMm[1] - spareMm, ownMm[2])) return { tooRoomyMm: ownRoomMm, turn: own.turn, mmPerUnit: baseMmPerUnit };
  const inBaseUnit = firstCaseIn(baseMmPerUnit);
  if (inBaseUnit) return { turn: inBaseUnit.turn, mmPerUnit: baseMmPerUnit, room: inBaseUnit.room, turnedCrosswise: inBaseUnit.crosswise, notes: [...baseUnitNotes, ...standingNotes(inBaseUnit, baseMmPerUnit)], standingGuessed: false };
  if (unit) return null;

  const baseMm = sizeMax * baseMmPerUnit;
  const tooLarge = baseMm > FAR_TOO_LARGE_MM;
  const others = baseMm < Math.max(d.board.lengthMm, d.board.widthMm) ? UNITS_OF_A_SMALL_FILE : tooLarge ? UNITS_OF_A_LARGE_FILE : [];
  // In a unit only guessed, every unit and way of standing that reaches round the board, the most plausible fit first.
  // The unit is the one whose closest fit hugs the board closest on its roomier side, snug or not: a case leaves about
  // as much room along the board as across it, where a wrong unit leaves far more one way (a tight printed case read in
  // inches is 40 to 75 mm too long). Within that unit the case stands on its format's own up axis whenever that leaves
  // room round the board, and no more than GUESSED_CASE_MOST_ROOMIER_SIDE_MM past it at either end, since a case is
  // most often drawn upright; only when its own up can't reach round the board, hugs it closer than any print's walls,
  // or reaches far past it one way (a battery holder drawn on its side, 800 mm long round a 160 mm board), does it
  // stand another way, the closest fit first. So a centimeter case drawn upright stays upright, one drawn on its end or
  // side is stood on its floor, and a tight one stays in centimeters.
  const unsorted = others.flatMap((other) => waysInOrder().map((w) => {
    const t = caseStandingSo(w, other.mmPerUnit);
    return t ? { other, t } : null;
  })).filter((f): f is NonNullable<typeof f> => f !== null);
  const closestFitInUnitMm = new Map<FileUnit, number>();
  for (const f of unsorted) closestFitInUnitMm.set(f.other, Math.min(closestFitInUnitMm.get(f.other) ?? Infinity, roomierSideMm(f.t.mm)));
  const ownUpLeavingRoom = (f: (typeof unsorted)[number]) => f.t.way.ownUp && !f.t.room.snug && roomierSideMm(f.t.mm) <= GUESSED_CASE_MOST_ROOMIER_SIDE_MM;
  const fits = unsorted.sort((a, b) => closestFitInUnitMm.get(a.other)! - closestFitInUnitMm.get(b.other)!
    || Number(ownUpLeavingRoom(b)) - Number(ownUpLeavingRoom(a))
    || Number(a.t.room.snug) - Number(b.t.room.snug)
    || roomierSideMm(a.t.mm) - roomierSideMm(b.t.mm));
  // The best fit is taken only when it is closed round the board there, with a floor, a lid and side openings small
  // against its walls. Anything else stays a part in millimeters: a worse fit in another unit or way of standing that
  // passes would be a case read too large or on its side, its vents and port cutouts lost.
  const [best, ...worseFits] = fits;
  if (!best) return null;
  if (!isClosedRoundTheBoard(positions, best.t.turn, best.other.mmPerUnit, d, best.t.room.airRoomMm)) return { fitDeclined: true };
  const otherUnitsThatFit = others.filter((o) => o !== best.other).map((o) => worseFits.find((f) => f.other === o)).filter((f): f is (typeof fits)[number] => f !== undefined);
  return {
    turn: best.t.turn,
    mmPerUnit: best.other.mmPerUnit,
    room: best.t.room,
    turnedCrosswise: best.t.crosswise,
    notes: [
      `Its file names no unit, and in millimeters it would be ${sizeWords(alongTheBoard(best.t.size.clone().multiplyScalar(baseMmPerUnit), d))} mm, far too ${tooLarge ? 'large' : 'small'} to be a case round this board, so it was read in ${UNIT_WORDS[best.other.name]} (${sizeWords(best.t.mm)} mm), which makes it one${otherUnitsThatFit.length ? `, the closest fit round the board (in ${otherUnitsThatFit.map((f) => `${UNIT_WORDS[f.other.name]} it would be ${sizeWords(f.t.mm)} mm`).join(', and in ')})` : ''}.`,
      ...standingNotes(best.t, best.other.mmPerUnit),
    ],
    standingGuessed: !best.t.way.ownUp,
  };
}

/** A geometry of the solid turned and scaled so, the middle of its outside on the origin. */
function placedGeometry(positions: Float32Array, turn: THREE.Matrix4, mmPerUnit: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
  g.applyMatrix4(new THREE.Matrix4().makeScale(mmPerUnit, mmPerUnit, mmPerUnit).multiply(turn));
  g.computeBoundingBox();
  const c = g.boundingBox!.getCenter(new THREE.Vector3());
  g.translate(-c.x, -c.y, -c.z);
  g.computeBoundingBox();
  return g;
}

/**
 * The solid's slice as a case round the board, read so: on the usual air cells for that room, never on cells sized for
 * a case the device already has.
 */
function sliceRoundTheBoard(positions: Float32Array, turn: THREE.Matrix4, mmPerUnit: number, d: Device, airRoomMm: number): EnclosureSlice {
  const g = placedGeometry(positions, turn, mmPerUnit);
  return sliceEnclosure(g, { ...d.board, tallestPartMm: tallestPartMm(d) }, usualAirCellMm({ ...d, caseMarginMm: airRoomMm, surroundings: 'own_case' }));
}

/** True when the solid, read so, has air inside it round the board: a hollow case, not a solid block or a part. */
function isHollowRoundTheBoard(positions: Float32Array, turn: THREE.Matrix4, mmPerUnit: number, d: Device, airRoomMm: number): boolean {
  return sliceRoundTheBoard(positions, turn, mmPerUnit, d, airRoomMm).insideAir === 'yes';
}

/**
 * In a unit only guessed, a case standing on its format's own up axis is taken before a closer fit only when it reaches
 * at most this far past the board on its roomier side, mm: twice the most air room the view takes on its closer side.
 */
const GUESSED_CASE_MOST_ROOMIER_SIDE_MM = 2 * CASE_AIR_ROOM_MM.most;

/** In a unit only guessed, no side opening of a case is wider than this share of its side. */
const GUESSED_CASE_MOST_OPENING_SHARE_OF_SIDE = 0.5;

/**
 * The length of each side of the room of air the board sits in, read on the slice's air grid with its openings shut:
 * the air reached from the board, mm. Null when there is no air over the board, or the room reaches the grid's border
 * past its openings shut: no slice closed round the board does either.
 */
function roomSidesOnTheSlice(slice: EnclosureSlice, board: { lengthMm: number; widthMm: number }): Record<CaseWall, number> | null {
  const { nx, ny, dMm, originMm, wall } = slice;
  const xOf = (i: number) => originMm[0] + (i + 0.5) * dMm, yOf = (j: number) => originMm[1] + (j + 0.5) * dMm;
  const shut = Uint8Array.from(wall);
  for (const o of slice.openings) for (const k of o.cells) shut[k] = 1;
  const inRoom = new Uint8Array(nx * ny);
  const stack: number[] = [];
  for (let k = 0; k < nx * ny; k++) {
    const x = xOf(k % nx), y = yOf(Math.floor(k / nx));
    if (!shut[k] && x >= 0 && x <= board.lengthMm && y >= 0 && y <= board.widthMm) { inRoom[k] = 1; stack.push(k); }
  }
  if (!stack.length) return null;
  let iMin = nx, iMax = -1, jMin = ny, jMax = -1;
  while (stack.length) {
    const k = stack.pop()!;
    const i = k % nx, j = (k - i) / nx;
    if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) return null;
    iMin = Math.min(iMin, i); iMax = Math.max(iMax, i); jMin = Math.min(jMin, j); jMax = Math.max(jMax, j);
    for (const n of [k - 1, k + 1, k - nx, k + nx]) if (!shut[n] && !inRoom[n]) { inRoom[n] = 1; stack.push(n); }
  }
  const lengthMm = (iMax - iMin + 1) * dMm, widthMm = (jMax - jMin + 1) * dMm;
  return { xMin: widthMm, xMax: widthMm, yMin: lengthMm, yMax: lengthMm };
}

/**
 * True when the solid, read so, is closed round the board: air inside it round the board, a floor under the board, a
 * lid over it, and no side opening wider than half its side, its sides read along the room of air the board sits in.
 * The openings are those seen on the side walls from the board's underside to the lid's underside, at the slice's
 * height or not, measured on the shape (a fine grid), not in air cells. A small part read in a guessed larger unit can
 * have air round the board at the slice, but that air runs out of its top or its bottom (a finned heatsink, a wedge, a
 * pyramid), or out of a side it has no wall on once stood on another axis (an extruded heatsink, a shield can, a
 * connector shell, a tube, a channel, a fan frame), or out of a side open above an inside lip (a sheet-metal jack
 * shield, a battery holder on its side), where a case's vents, grilles and port cutouts are each small against its
 * walls.
 */
function isClosedRoundTheBoard(positions: Float32Array, turn: THREE.Matrix4, mmPerUnit: number, d: Device, airRoomMm: number): boolean {
  const slice = sliceRoundTheBoard(positions, turn, mmPerUnit, d, airRoomMm);
  if (slice.insideAir !== 'yes' || slice.openAbove || slice.openBelow) return false;
  const sideMm = roomSidesOnTheSlice(slice, d.board);
  return sideMm !== null && slice.sideOpenings.every((o) => o.widthMm <= GUESSED_CASE_MOST_OPENING_SHARE_OF_SIDE * sideMm[o.wall]);
}

/**
 * Where the board's middle goes in the case, board mm, read from the slice's air grid with its openings shut. It goes
 * in the largest room of air inside the case: the space the board sits in, not a battery bay behind a divider, and not
 * a mounting ear or a bulge on the outside. Walls that stand alone in that room (a lid's bosses and ribs over the board)
 * count as room here, since the board sits under them, not beside them. The board's middle is the middle of the room's
 * outline when the board's outline fits in the room there. A room that is not a plain box (an L, or a bay joined to it
 * through a gap) can have that middle in a wall or put the board across one, so the board then goes in the middle of
 * the places where its outline fits in the room (or the nearest of them to that middle, when those places are apart).
 * Where it fits nowhere, the middle of the room's outline stays, and the case's refusals say why the board can't sit
 * there. Null when the slice has no air inside walls.
 */
function boardMiddleInCaseMm(slice: EnclosureSlice, board: { lengthMm: number; widthMm: number }): [number, number] | null {
  const { nx, ny, dMm, originMm } = slice;
  const shut = Uint8Array.from(slice.wall);
  for (const o of slice.openings) for (const k of o.cells) shut[k] = 1;
  // 0: not reached yet; 1: the room outside the case; 2 and up: each room of air inside it.
  const room = new Int32Array(nx * ny);
  const flood = (start: number, label: number) => {
    const stack = [start];
    room[start] = label;
    let cells = 0, iMin = nx, iMax = -1, jMin = ny, jMax = -1;
    while (stack.length) {
      const k = stack.pop()!;
      cells++;
      const i = k % nx, j = (k - i) / nx;
      iMin = Math.min(iMin, i); iMax = Math.max(iMax, i); jMin = Math.min(jMin, j); jMax = Math.max(jMax, j);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
        const n = nj * nx + ni;
        if (shut[n] || room[n]) continue;
        room[n] = label;
        stack.push(n);
      }
    }
    return { label, cells, iMin, iMax, jMin, jMax };
  };
  for (let k = 0; k < nx * ny; k++) {
    const i = k % nx, j = (k - i) / nx;
    if ((i === 0 || j === 0 || i === nx - 1 || j === ny - 1) && !shut[k] && !room[k]) flood(k, 1);
  }
  let largest: ReturnType<typeof flood> | null = null;
  let label = 2;
  for (let k = 0; k < nx * ny; k++) {
    if (shut[k] || room[k]) continue;
    const found = flood(k, label++);
    if (!largest || found.cells > largest.cells) largest = found;
  }
  if (!largest) return null;
  const outlineMiddle: [number, number] = [originMm[0] + ((largest.iMin + largest.iMax + 1) / 2) * dMm, originMm[1] + ((largest.jMin + largest.jMax + 1) / 2) * dMm];

  // Cells that are not the board's room: the case's walls, its other rooms and the room outside, all reached from the
  // grid's border without crossing the board's room. What the room closes round (a boss standing in it) is room.
  const notRoom = new Uint8Array(nx * ny);
  const stack: number[] = [];
  for (let k = 0; k < nx * ny; k++) {
    const i = k % nx, j = (k - i) / nx;
    if ((i === 0 || j === 0 || i === nx - 1 || j === ny - 1) && room[k] !== largest.label) { notRoom[k] = 1; stack.push(k); }
  }
  while (stack.length) {
    const k = stack.pop()!;
    const i = k % nx, j = (k - i) / nx;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
      const n = nj * nx + ni;
      if (notRoom[n] || room[n] === largest.label) continue;
      notRoom[n] = 1;
      stack.push(n);
    }
  }
  // Summed counts of those cells, so the cells under any outline are counted at once.
  const sum = new Int32Array((nx + 1) * (ny + 1));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    sum[(j + 1) * (nx + 1) + i + 1] = notRoom[j * nx + i] + sum[j * (nx + 1) + i + 1] + sum[(j + 1) * (nx + 1) + i] - sum[j * (nx + 1) + i];
  }
  /** True when the board's outline, its middle at (x, y), covers only cells of its room (by their middles). */
  const fitsAt = (x: number, y: number) => {
    const i0 = Math.ceil((x - board.lengthMm / 2 - originMm[0]) / dMm - 0.5), i1 = Math.floor((x + board.lengthMm / 2 - originMm[0]) / dMm - 0.5);
    const j0 = Math.ceil((y - board.widthMm / 2 - originMm[1]) / dMm - 0.5), j1 = Math.floor((y + board.widthMm / 2 - originMm[1]) / dMm - 0.5);
    if (i0 < 0 || j0 < 0 || i1 >= nx || j1 >= ny) return false;
    return sum[(j1 + 1) * (nx + 1) + i1 + 1] - sum[j0 * (nx + 1) + i1 + 1] - sum[(j1 + 1) * (nx + 1) + i0] + sum[j0 * (nx + 1) + i0] === 0;
  };
  if (fitsAt(...outlineMiddle)) return outlineMiddle;
  // The places it fits, in steps of one air cell from the outline's middle.
  const fits: Array<[number, number]> = [];
  for (let b = -ny; b <= ny; b++) for (let a = -nx; a <= nx; a++) {
    const x = outlineMiddle[0] + a * dMm, y = outlineMiddle[1] + b * dMm;
    if (fitsAt(x, y)) fits.push([x, y]);
  }
  if (!fits.length) return outlineMiddle;
  const middleOfFits: [number, number] = [fits.reduce((s, p) => s + p[0], 0) / fits.length, fits.reduce((s, p) => s + p[1], 0) / fits.length];
  if (fitsAt(...middleOfFits)) return middleOfFits;
  const apart = (p: [number, number]) => Math.hypot(p[0] - middleOfFits[0], p[1] - middleOfFits[1]);
  return fits.reduce((best, p) => (apart(p) < apart(best) ? p : best));
}

/** The same opening read on the case turned half round on the board. */
function turnedHalfRound<T extends CaseOpening>(o: T, d: Device): T {
  const opposite: Record<CaseWall, CaseWall> = { xMin: 'xMax', xMax: 'xMin', yMin: 'yMax', yMax: 'yMin' };
  const runs = o.wall === 'xMin' || o.wall === 'xMax' ? d.board.widthMm : d.board.lengthMm;
  return { ...o, wall: opposite[o.wall], centerMm: runs - o.centerMm };
}

/** A port's cutout ends at most this far from the connector's own ends along the wall, mm (its clearance round it). */
const CUTOUT_FIT_MM = 2.5;
/** A port's cutout reaches at most this far over the connector's top, mm: a vent reaches on up the wall. */
const CUTOUT_HEADROOM_MM = 3;
/**
 * A roomy cutout (read only when no opening fits a connector closely either way round) clears the connector's ends by
 * at most this much each, mm: a USB-A or DB9 cutout cut with a generous clearance, not a vent along the wall.
 */
const ROOMY_CUTOUT_CLEARANCE_MM = 5;
/**
 * A notch reaches the lid when its top is this close to the lid's underside, mm: the side walls are read every
 * millimeter up to half a millimeter under the lid, so a notch cut down from the wall's rim reads that far short of it.
 */
const NOTCH_REACHES_LID_WITHIN_MM = 1.5;

/**
 * The names of the board's edge connectors that an opening of the case fits as its cutout: on the wall the connector
 * faces, about its width at its place along that edge (each end within CUTOUT_FIT_MM of the connector's), and at board
 * height, reaching the connector and no more than CUTOUT_HEADROOM_MM over its top. A plain vent that only overlaps a
 * connector, or a slot running on up the wall past it, is no cutout, so it never says which way round the case goes.
 * With roomy, an opening that is the only one on that wall at the connector's place is also taken as its cutout in
 * two more shapes: as low as a close fit but with up to ROOMY_CUTOUT_CLEARANCE_MM to spare at each end, or about the
 * connector's width and running up to the lid (a notch cut down from the wall's rim, which the lid closes over). One of
 * about its width that runs up the wall past the connector and stops short of the lid stays a vent: its shape is a
 * vent's, so it never settles the way round.
 */
function connectorsWithCutouts(openings: OffSliceOpening[], slice: EnclosureSlice, d: Device, roomy: boolean): string[] {
  const fitted: string[] = [];
  const L = d.board.lengthMm, W = d.board.widthMm;
  const boardTopOverFloorMm = slice.boardAboveFloorMm + d.board.thicknessMm;
  const lidOverFloorMm = boardTopOverFloorMm + slice.lidUndersideAboveBoardMm;
  for (const p of d.parts) {
    if (p.kind !== 'connector') continue;
    const faces: Array<[CaseWall, number, number]> = [];
    if (p.xMm <= CONNECTOR_AT_EDGE_MM) faces.push(['xMin', p.yMm, p.yMm + p.dMm]);
    if (p.xMm + p.wMm >= L - CONNECTOR_AT_EDGE_MM) faces.push(['xMax', p.yMm, p.yMm + p.dMm]);
    if (p.yMm <= CONNECTOR_AT_EDGE_MM) faces.push(['yMin', p.xMm, p.xMm + p.wMm]);
    if (p.yMm + p.dMm >= W - CONNECTOR_AT_EDGE_MM) faces.push(['yMax', p.xMm, p.xMm + p.wMm]);
    // A part on the board's underside hangs below it, from the board's bottom face down.
    const baseOverFloorMm = p.underside ? boardTopOverFloorMm - d.board.thicknessMm - p.heightMm : boardTopOverFloorMm;
    const topOverFloorMm = baseOverFloorMm + p.heightMm;
    const middleOverFloorMm = baseOverFloorMm + p.heightMm / 2;
    const reaches = (o: OffSliceOpening) => o.lowMm <= middleOverFloorMm && o.highMm >= middleOverFloorMm;
    const closeWidth = (o: OffSliceOpening, from: number, to: number) => Math.abs(o.centerMm - o.widthMm / 2 - from) <= CUTOUT_FIT_MM && Math.abs(o.centerMm + o.widthMm / 2 - to) <= CUTOUT_FIT_MM;
    const roomyWidth = (o: OffSliceOpening, from: number, to: number) => {
      const lo = o.centerMm - o.widthMm / 2, hi = o.centerMm + o.widthMm / 2;
      return lo <= from + CUTOUT_FIT_MM && hi >= to - CUTOUT_FIT_MM && from - lo <= ROOMY_CUTOUT_CLEARANCE_MM && hi - to <= ROOMY_CUTOUT_CLEARANCE_MM;
    };
    const low = (o: OffSliceOpening) => o.highMm <= topOverFloorMm + CUTOUT_HEADROOM_MM;
    const toTheLid = (o: OffSliceOpening) => o.highMm >= lidOverFloorMm - NOTCH_REACHES_LID_WITHIN_MM;
    const aloneThere = (o: OffSliceOpening, from: number, to: number) => openings.filter((q) => q.wall === o.wall && q.centerMm - q.widthMm / 2 < to && q.centerMm + q.widthMm / 2 > from).length === 1;
    const fits = (o: OffSliceOpening, wall: CaseWall, from: number, to: number) => o.wall === wall && reaches(o)
      && ((closeWidth(o, from, to) && low(o)) || (roomy && aloneThere(o, from, to) && ((roomyWidth(o, from, to) && low(o)) || (closeWidth(o, from, to) && toTheLid(o)))));
    if (faces.some(([wall, from, to]) => openings.some((o) => fits(o, wall, from, to)))) fitted.push(p.label);
  }
  return fitted;
}

/** True when turning the case half round puts an opening of the same width where each of its openings is now. */
function sameTurnedHalfRound(openings: CaseOpening[], d: Device, withinMm: number): boolean {
  const left = [...openings];
  for (const o of openings.map((q) => turnedHalfRound(q, d))) {
    const at = left.findIndex((q) => q.wall === o.wall && Math.abs(q.centerMm - o.centerMm) <= withinMm && Math.abs(q.widthMm - o.widthMm) <= withinMm);
    if (at < 0) return false;
    left.splice(at, 1);
  }
  return true;
}

/**
 * The solid as the board's case: lying along the board, the board in the middle of the air inside it, its inside
 * taken as the air's room, and its walls and openings read from a slice through the air layer over the board. Turned
 * half round when only that way an opening fits one of the board's edge connectors as its cutout. A solid block (no
 * air inside it at any height round the board) can't be solved as a case of its own: it stands as the starter box
 * sized to it, sealed, and its vents are picked by hand as 0.3.0 had them. A case the board doesn't sit inside (its lid
 * lower than the board's tallest part, or walls that part the board's air from the case's) opens the board in open air
 * and says why, with the case kept loaded to be picked again once the board fits. Parts laid out side by side, and a
 * base with no lid over the board, open the board in open air and are not kept. The notes say where the board sits in
 * it: on standoffs read from the shape, or at a height assumed.
 */
function asEnclosure(placed: THREE.BufferGeometry, d: Device, label: string, reading: CaseReading, notes: string[]): Omit<MeshImport, 'unitReading'> {
  const marginMm = reading.room.airRoomMm;
  const size = placed.boundingBox!.getSize(new THREE.Vector3());
  const board = { ...d.board, tallestPartMm: tallestPartMm(d) };
  let g = placed;
  if (turnOpenSideUp(g, d.board)) {
    g.computeBoundingBox();
    notes.push('It lay open side down in its file (a closed top over the board, no floor under it), so it was turned over to stand open side up.');
  }
  // Each case shape keeps its own id, so undo back to an earlier case draws and saves that case's shape. The id holds
  // the shape as it is placed at each step, so the air cell (finer where a grille's slots need it) is read from this
  // case's own shape, never from a case the device had before.
  const meshId = newCaseMeshId();
  const cased: Device = { ...d, inlet: null, outlet: null, fan: null, caseMarginMm: marginMm, surroundings: 'own_case', enclosure: { meshId, label, lengthMm: size.x, widthMm: size.z, heightMm: size.y } };
  const sliceAsPlaced = (geometry: THREE.BufferGeometry) => {
    meshRegistry.set(meshId, geometry);
    return sliceEnclosure(geometry, board, airCellMm(cased));
  };
  let slice = sliceAsPlaced(g);
  const placing: string[] = [];

  // The board goes in the middle of the air it sits in, which is not the middle of the outside on a case with a bay,
  // an ear or a bulge on one side. Closer than half an air cell is the grid's own rounding.
  const middle = slice.insideAir === 'solid' || slice.insideAir === 'no_walls' ? null : boardMiddleInCaseMm(slice, d.board);
  const offMm = middle ? Math.hypot(middle[0] - d.board.lengthMm / 2, middle[1] - d.board.widthMm / 2) : 0;
  // A board far off the middle of the outside may be in one of a case's parts laid out beside the others, which is no
  // case round it. The check runs only then, and when the board is refused below, since it reads every corner.
  let laidOut = middle !== null && offMm > slice.dMm && piecesLaidSideBySide(g);
  if (middle && offMm > slice.dMm / 2 && !laidOut) {
    // A fresh geometry, since slices are kept by geometry. Board x is the shape's x plus half the board's length, and
    // board y is half the board's width less the shape's z.
    g = g.clone();
    g.translate(d.board.lengthMm / 2 - middle[0], 0, middle[1] - d.board.widthMm / 2);
    g.computeBoundingBox();
    slice = sliceAsPlaced(g);
    if (offMm > slice.dMm) placing.push(`The board was put in the middle of the air inside it, ${offMm.toFixed(0)} mm from the middle of its outside, since the case is not the same all round (a bay, an ear or a bulge on one side, or an inside that is not a plain box).`);
  }

  // Which way round a case goes on the board can't be told from its outside. A cutout for one of the board's edge
  // connectors settles it, when it fits one only as the file has it or only turned half round (a port's cutout often
  // sits below the air layer the slice reads, so every side-wall opening at board height counts). Plain vents never
  // settle it: nothing says which end of the board they were cut for.
  // A roomy cutout settles it only where no opening fits a connector closely either way round.
  const fittedEitherWay = (roomy: boolean) => (laidOut ? [[], []] : [connectorsWithCutouts(slice.sideOpenings, slice, d, roomy), connectorsWithCutouts(slice.sideOpenings.map((o) => turnedHalfRound(o, d)), slice, d, roomy)]);
  const close = fittedEitherWay(false);
  const roomyCutouts = close[0].length === 0 && close[1].length === 0;
  const [fittedNow, fittedTurned] = roomyCutouts ? fittedEitherWay(true) : close;
  const sameEitherWay = sameTurnedHalfRound(slice.sideOpenings, d, slice.dMm);
  if (fittedNow.length === 0 && fittedTurned.length > 0) {
    g = g.clone();
    g.rotateY(Math.PI);
    g.computeBoundingBox();
    slice = sliceAsPlaced(g);
    const facing = slice.sideOpenings.find((o) => connectorsWithCutouts([o], slice, d, roomyCutouts).length > 0);
    placing.push(`It was turned half round, so that ${facing ? `the opening on its ${SIDE_WORD[facing.wall]} side lines` : 'its openings line'} up with the board's ${fittedTurned.join(', ')}, as its cutout.`);
  } else if (fittedNow.length > 0 && fittedTurned.length === 0) {
    if (reading.turnedCrosswise) placing.push(`Its file has it lying across the board, so it was given a quarter turn to lie along it, the way round that lines its cutout up with the board's ${fittedNow.join(', ')}.`);
  } else if (!sameEitherWay && !laidOut) {
    const why = fittedNow.length > 0
      ? `its openings fit the board's edge connectors as cutouts either way round (${fittedNow.join(', ')} as it is, ${fittedTurned.join(', ')} turned half round)`
      : 'none of its openings fits one of the board\'s edge connectors as its cutout';
    placing.push(reading.turnedCrosswise
      ? `Its file has it lying across the board, so it was given a quarter turn to lie along it. Nothing settles which way round it goes (${why}): if its openings face the wrong ends, turn it half round in its file.`
      : `It is placed the way round its file has it, since nothing settles which way round it goes (${why}): if its openings face the wrong ends, turn it half round in its file.`);
  }

  g.computeVertexNormals();
  const caseRefusal = ownCaseRefusal(cased);
  laidOut ||= caseRefusal?.goesTo === 'open_air' && piecesLaidSideBySide(g);
  // Pieces laid out side by side are no case at all, and a base with no lid lets its air rise out of its top, which a
  // side-wall slice can't show (read as a closed box, it would hold its heat in like a sealed case). Neither is kept to
  // be picked again, since picking it would read it as a case.
  const notACase = laidOut
    ? `${label} looks like a case's parts laid out side by side (as on a print plate), not put together round the board: put them together in your CAD tool and export that to read it as the case`
    : slice.openAbove
      ? `${label} has no lid over the board (a base exported without its lid, or a tray), and this view can't show air rising out of an open top: export the base and its lid together to read it as your case`
      : null;
  if (notACase) {
    meshRegistry.delete(meshId);
    const { device, notes: aired } = withoutCase(cased, notACase);
    return { device, partId: null, notes: [...notes, ...aired, ...(d.fan ? [`The ${d.fan.sizeMm} mm fan came off with the case it was on.`] : [])] };
  }
  notes.push(
    `Read as the case round the board (${size.x.toFixed(0)} × ${size.z.toFixed(0)} × ${size.y.toFixed(0)} mm).`,
    reading.room.snug
      ? `It fits the board snugly, so the air inside is taken as ${marginMm.toFixed(0)} mm round the board, the least the air view works with.`
      : `The air flows inside it, about ${marginMm.toFixed(0)} mm round the board, taking its walls as ${CASE_WALL_GUESS_MM} mm thick.`,
  );
  if (d.fan) notes.push(`The ${d.fan.sizeMm} mm fan came off with the new case: put it on one of the case's openings in the heat or air view.`);
  if (caseRefusal?.goesTo === 'starter_box') {
    notes.push(slice.insideAir === 'solid'
      ? 'Its shape is solid at board height (a closed block, not a hollow shell), so there is no air inside it to read openings from. It stands as the starter box sized to it, not as your case: it starts sealed, and its vents can be picked in the heat or air view.'
      : 'Its shape has no walls at board height, so there are no openings to read. It stands as the starter box sized to it, not as your case: it starts sealed, and its vents can be picked in the heat or air view.');
    return { device: { ...cased, surroundings: 'starter_box' }, partId: null, notes };
  }
  if (caseRefusal) {
    // The case stays loaded, as a recheck after a change to the board keeps it, so it can be picked again once the
    // board fits.
    notes.push(`${caseRefusal.why}, so it opens in open air. The case stays loaded, so it can be picked again once the board fits.`);
    return { device: { ...cased, surroundings: 'open_air' }, partId: null, notes };
  }
  // Where the board went in the case, and which way round, matters only once the case stands round it.
  notes.push('It is drawn in place of the bench\'s box; the Case button hides it.', ...placing);
  if (slice.sliceMoved) notes.push(`Its lid's underside is ${slice.lidUndersideAboveBoardMm.toFixed(1)} mm over the board's top face, lower than the air layer the bench reads at the middle of (${AIR_LAYER_MM} mm over the board), so its walls are read ${slice.sliceAboveBoardMm.toFixed(1)} mm over the board's top face, midway up to the underside of its lid.`);
  const seat = boardSeatWords(slice);
  notes.push(`${seat[0].toUpperCase()}${seat.slice(1)}.`);
  if (slice.postsFromLid) notes.push('Posts or bosses hang from its lid over the board, and none stand on its floor. It is read the way up its file has it: if those are its standoffs and it lies upside down in its file, turn it over there, or its openings read mirrored.');
  if (slice.facingTurned) notes.push('Some of its triangles faced into the solid instead of out of it, so they were turned round.');
  if (slice.openSurfaces) notes.push("Some of its surfaces don't close round a solid at board height, so each of them is read as a thin wall.");
  const found = slice.openings.length;
  if (found === 0) notes.push('No side-wall openings were found at board height, so it starts sealed.');
  else if (found === 1) notes.push('Found 1 side-wall opening at board height; at least two are needed for air to move through, so it starts sealed.');
  else notes.push(`Found ${found} side-wall openings at board height.`);
  notes.push(...caseReadingNotes(slice, sliceEnclosure(g, board, usualAirCellMm(cased))));
  if (slice.tooThickCount > 0) {
    notes.push(`${slice.tooThickCount} ${slice.tooThickCount === 1 ? 'opening runs' : 'openings run'} through a wall thicker than ${THICKEST_WALL_MM} mm, deeper than this view cuts through, so ${slice.tooThickCount === 1 ? 'it is' : 'they are'} left sealed.`);
  }
  if (slice.lidOrFloorHoles) notes.push('Its lid or floor has openings, which do not cross the 2D air slice, so air only moves through its side-wall openings here.');
  return { device: cased, partId: null, notes };
}

/** A piece this big a share of the whole outline, seen from above, counts as one of a case's parts laid out. */
const LAID_OUT_PIECE_LEAST_SHARE = 0.1;

/**
 * True when the solid is two or more pieces (triangles joined by shared corners) of a fair size, none over another
 * seen from above: a case's base and lid laid out side by side, as a slicer's print plate has them.
 */
function piecesLaidSideBySide(g: THREE.BufferGeometry): boolean {
  const { corners, triangleCorners } = weldCorners(g.getAttribute('position').array as Float32Array);
  const count = corners.length / 3;
  const parent = Int32Array.from({ length: count }, (_, k) => k);
  const root = (k: number): number => { while (parent[k] !== k) { parent[k] = parent[parent[k]]; k = parent[k]; } return k; };
  for (let t = 0; t < triangleCorners.length; t += 3) {
    const a = root(triangleCorners[t]);
    for (const c of [triangleCorners[t + 1], triangleCorners[t + 2]]) { const b = root(c); if (a !== b) parent[b] = a; }
  }
  // Each piece's outline from above: x and z, least and most.
  const outlines = new Map<number, [number, number, number, number]>();
  for (let k = 0; k < count; k++) {
    const r = root(k), x = corners[3 * k], z = corners[3 * k + 2];
    const o = outlines.get(r);
    if (!o) outlines.set(r, [x, x, z, z]);
    else { o[0] = Math.min(o[0], x); o[1] = Math.max(o[1], x); o[2] = Math.min(o[2], z); o[3] = Math.max(o[3], z); }
  }
  const whole = g.boundingBox!.getSize(new THREE.Vector3());
  const big = [...outlines.values()].filter(([x0, x1, z0, z1]) => (x1 - x0) * (z1 - z0) >= LAID_OUT_PIECE_LEAST_SHARE * whole.x * whole.z);
  if (big.length < 2) return false;
  for (let a = 0; a < big.length; a++) for (let b = a + 1; b < big.length; b++) {
    const [ax0, ax1, az0, az1] = big[a], [bx0, bx1, bz0, bz1] = big[b];
    if (ax0 < bx1 && bx0 < ax1 && az0 < bz1 && bz0 < az1) return false;
  }
  return true;
}

/**
 * A 32-bit word with its bits spread over the whole word (murmur3's finalizer). The corners of a case drawn in CAD on a
 * round grid (whole or half millimeters) are floats that share their low bits, so a hash that only multiplies the raw
 * words puts them in a few runs of the table and the weld slows to the square of the corner count.
 */
function mixedBits(word: number): number {
  let h = word >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * A solid's triangle corners welded where they are the very same point: each distinct corner once (x y z), and each
 * triangle as three numbers into that list. Used to save shapes compactly and to find a solid's separate pieces. Minus
 * zero welds with zero. Throws on a corner that is not a number, since no shape can be read from one.
 */
export function weldCorners(positions: Float32Array): { corners: Float32Array; triangleCorners: Uint32Array } {
  const n = positions.length / 3;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  let size = 1;
  while (size < 2 * n) size <<= 1;
  const mask = size - 1;
  const table = new Int32Array(size).fill(-1);
  const kept = new Uint32Array(positions.length);
  const triangleCorners = new Uint32Array(n);
  let count = 0;
  for (let k = 0; k < n; k++) {
    if (!Number.isFinite(positions[3 * k]) || !Number.isFinite(positions[3 * k + 1]) || !Number.isFinite(positions[3 * k + 2])) throw new Error('The shape has a corner that is not a number');
    // Minus zero is the bit pattern 0x80000000 alone.
    const a = bits[3 * k] === 0x80000000 ? 0 : bits[3 * k], b = bits[3 * k + 1] === 0x80000000 ? 0 : bits[3 * k + 1], c = bits[3 * k + 2] === 0x80000000 ? 0 : bits[3 * k + 2];
    let h = mixedBits(mixedBits(mixedBits(a) ^ b) ^ c) & mask;
    for (;;) {
      const at = table[h];
      if (at < 0) {
        table[h] = count;
        kept[3 * count] = a; kept[3 * count + 1] = b; kept[3 * count + 2] = c;
        triangleCorners[k] = count++;
        break;
      }
      if (kept[3 * at] === a && kept[3 * at + 1] === b && kept[3 * at + 2] === c) { triangleCorners[k] = at; break; }
      h = (h + 1) & mask;
    }
  }
  return { corners: new Float32Array(kept.buffer.slice(0, 12 * count)), triangleCorners };
}

/** A fresh meshRegistry id for a case's shape. */
export const newCaseMeshId = () => `${CASE_MESH_PREFIX}${Math.random().toString(36).slice(2, 10)}`;

/** A solid thinner than this share of its largest size along any axis is flat: its file's own rounding, not a size. */
const FLAT_WITHIN_SHARE = 1e-6;

/**
 * Refuses a file that loaded but holds no solid: no triangles, a corner that is not a number (a damaged export), or no
 * size along one of its axes (a flat sheet, a line or a point). None of these can be placed, solved or saved.
 */
function refuseShapeless(fileName: string, positions: Float32Array): void {
  if (positions.length === 0) throw new Error(`${fileName} has no triangles in it, so there is no shape to read. Export it again from your CAD tool.`);
  const least = [Infinity, Infinity, Infinity], most = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < positions.length; k++) {
    const v = positions[k];
    if (!Number.isFinite(v)) throw new Error(`${fileName} has a corner that is not a number (a damaged export), so its shape can't be read. Export it again from your CAD tool.`);
    if (v < least[k % 3]) least[k % 3] = v;
    if (v > most[k % 3]) most[k % 3] = v;
  }
  const largest = Math.max(most[0] - least[0], most[1] - least[1], most[2] - least[2]);
  if ([0, 1, 2].some((a) => !(most[a] - least[a] > FLAT_WITHIN_SHARE * largest))) throw new Error(`${fileName} is flat: it has no size along one of its axes, so it is no solid to place. Export the solid itself from your CAD tool.`);
}

/**
 * Reads a dropped solid onto the device as a part or as its case. With picked, a file that names no unit is read in
 * that unit, by the same rules as a file that names it (a file that names its own unit can't be read in another).
 */
export async function importMesh(file: File, d: Device, picked: PickableUnit | null = null): Promise<MeshImport> {
  const { geometry, zUp, unit: fileUnit } = await load(file);
  if (picked && fileUnit) throw new Error(`${file.name} names its unit (${UNIT_WORDS[fileUnit.name]}), so it is read in that and no other.`);
  const unit: FileUnit | null = picked ? { name: picked, mmPerUnit: THREE_MF_MM_PER_UNIT[picked], from: 'picked' } : fileUnit;
  refuseOverTheLimit(file.name, (geometry.index ? geometry.index.count : geometry.getAttribute('position').count) / 3);
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  refuseShapeless(file.name, g.getAttribute('position').array as Float32Array);
  if (zUp) g.rotateX(-Math.PI / 2); // CAD z-up to the scene's y-up.
  g.computeBoundingBox();
  const sizeInFile = g.boundingBox!.getSize(new THREE.Vector3());
  const positions = g.getAttribute('position').array as Float32Array;
  const caseReading = readingAsCase(positions, zUp, unit, d);
  const label = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
  const millimetersGuessed = caseReading !== null && 'fitDeclined' in caseReading;
  // A file that names no unit, read in a unit picked, in one guessed, or in millimeters where another unit would reach
  // round the board, can be read again in the others, and in the unit guessed where the guess chose how it stands.
  const withUnitReading = (read: Omit<MeshImport, 'unitReading'>, mmPerUnit: number, standingGuessed = false): MeshImport => {
    if (fileUnit || (!picked && mmPerUnit === 1 && !millimetersGuessed)) return { ...read, unitReading: null };
    const readIn = picked ?? Object.keys(THREE_MF_MM_PER_UNIT).find((name) => THREE_MF_MM_PER_UNIT[name] === mmPerUnit) ?? fail(`no unit is ${mmPerUnit} mm`);
    const farTooLargeInMm = Math.max(sizeInFile.x, sizeInFile.y, sizeInFile.z) > FAR_TOO_LARGE_MM;
    const canReadIn = PICKABLE_UNITS.filter((name) => (name !== readIn || standingGuessed) && (name !== 'micron' || farTooLargeInMm));
    return { ...read, unitReading: { readIn, picked: picked !== null, canReadIn } };
  };
  if (caseReading && 'tooRoomyMm' in caseReading) {
    // A hollow case roomier than the air solve takes is said to be one, and why it can't be read as one; a solid block
    // that size is no case, and stays a part below.
    if (isHollowRoundTheBoard(positions, caseReading.turn, caseReading.mmPerUnit, d, caseReading.tooRoomyMm)) {
      const why = `${label} reaches round the board as a hollow case, but it would leave about ${caseReading.tooRoomyMm.toFixed(0)} mm of air round the board, more than the ${CASE_AIR_ROOM_MM.most} mm a side the air view takes for a case`;
      const aired = withoutCase(d, why);
      // A unit the person picked is said, as the case and part readings say it; one its file names is said by the file.
      return withUnitReading({ ...aired, notes: unit?.from === 'picked' ? [unitNote(unit)!, ...aired.notes] : aired.notes, partId: null }, caseReading.mmPerUnit);
    }
  } else if (caseReading && !millimetersGuessed) {
    const placed = placedGeometry(positions, caseReading.turn, caseReading.mmPerUnit);
    return withUnitReading(asEnclosure(placed, d, label, caseReading, [...caseReading.notes]), caseReading.mmPerUnit, caseReading.standingGuessed);
  }
  const notes: string[] = [];
  let size = sizeInFile;
  const scale = unit ? { factor: unit.mmPerUnit, note: unitNote(unit) } : unitScale(Math.max(size.x, size.y, size.z));
  if (scale.note) notes.push(scale.note);
  if (unit?.from === 'format_default') {
    // The 3MF spec makes a file with no unit millimeters, so no other unit is taken; but where another unit would make
    // it a hollow case round the board, its export most likely left the unit out.
    const asIfNoUnit = readingAsCase(positions, zUp, null, d);
    if (asIfNoUnit && 'notes' in asIfNoUnit && asIfNoUnit.mmPerUnit !== unit.mmPerUnit) {
      const other = UNITS_OF_A_SMALL_FILE.concat(UNITS_OF_A_LARGE_FILE).find((u) => u.mmPerUnit === asIfNoUnit.mmPerUnit)!;
      notes.push(`Its 3MF file gives no unit, so it is read in millimeters, as the 3MF spec has it. Read in ${UNIT_WORDS[other.name]} it would be a hollow case round the board: if it is your case, export it again with its unit set.`);
    }
  }
  g.scale(scale.factor, scale.factor, scale.factor);
  g.computeBoundingBox();
  size = g.boundingBox!.getSize(new THREE.Vector3());
  // Keep it a part, not a second board: at most 60 % of the board's length or width.
  const fit = Math.min(1, (0.6 * d.board.lengthMm) / size.x, (0.6 * d.board.widthMm) / size.z);
  if (fit < 1) {
    g.scale(fit, fit, fit);
    // Under half a percent, a whole percent would read 0 %: how many times smaller it was made says it instead.
    notes.push(fit >= 0.005 ? `Scaled to ${(fit * 100).toFixed(0)} % to fit on the board.` : `Scaled down ${Math.round(1 / fit)} times to fit on the board.`);
  }
  g.computeBoundingBox();
  const box = g.boundingBox!;
  const c = box.getCenter(new THREE.Vector3());
  g.translate(-c.x, -c.y, -c.z);
  g.computeVertexNormals();
  size = box.getSize(new THREE.Vector3());

  const base = file.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'part';
  // An id is free only when no part has it and no shape is kept under it: undo can bring back a part deleted since, and
  // it must draw and save its own shape, not this one.
  let id = base;
  for (let n = 2; d.parts.some((p) => p.id === id) || meshRegistry.has(id); n++) id = `${base}${n}`;
  const part: Part = { id, kind: 'mesh', label: file.name.replace(/\.[^.]+$/, ''), xMm: 0, yMm: 0, wMm: size.x, dMm: size.z, heightMm: size.y, watts: 0 };
  // First free spot, scanning from the right end (away from the antenna).
  let at: { xMm: number; yMm: number } | null = null;
  for (let x = d.board.lengthMm - part.wMm - 1; x >= 1 && !at; x -= 2) for (let y = 1; y <= d.board.widthMm - part.dMm - 1 && !at; y += 2) at = placePart(d, part, x, y);
  if (!at) { at = { xMm: Math.max(1, d.board.lengthMm - part.wMm - 1), yMm: 1 }; notes.push('No free spot was big enough, so it overlaps other parts; drag it where it goes.'); }
  meshRegistry.set(id, g);
  notes.push(part.heightMm >= 2 ? 'No power is set for it, so it makes no heat; it does block the air.' : 'No power is set for it, so it makes no heat.');
  return withUnitReading({ device: { ...d, parts: [...d.parts, { ...part, ...at }] }, partId: id, notes }, scale.factor);
}
