/**
 * Slicing a person's own case shape in the air layer above the board, to find its wall cells and the openings
 * through its side walls. The mesh registry and the bench's layout heights live here so device.ts can read case
 * geometry without circular imports from meshes.ts.
 *
 * A case file is read the way CAD exports it: corners that meet are welded into one, a triangle exported twice counts
 * once, each triangle is turned to face the way its neighbors do, and the shells (a case's outside, the inward-facing
 * skin of a sealed cavity, or bodies that overlap or meet edge to edge) are filled together by one winding sum, so a
 * cavity reads as air and an overlap as wall.
 *
 * An opening is found from the slice itself: the air that joins the air round the board to the room outside. Its
 * width is read where that air is narrowest (the throat of a slot, not the mouth of a recess in front of it), on a
 * fine mask a few times finer than the air grid, and the air grid opens a cell wherever the throat covers at least
 * half of it.
 */
import * as THREE from 'three';
import { base64Of, bytesOf } from './base64';

/** Loaded geometry by part or case id, kept outside the (cloneable) device. Centered, y up, in mm. */
export const meshRegistry = new Map<string, THREE.BufferGeometry>();

/**
 * The bench's floor sits this far below the board's middle plane, mm (scene3d.tsx draws every case so). In your own
 * case the board sits on its standoffs when the shape has them, and this far over the case's bottom when it has none.
 */
export const BENCH_FLOOR_BELOW_BOARD_MM = 8.5;
/**
 * Depth of the air layer the 2D flow stands for, mm: the case walls rise about 9 mm over the board's top face
 * (scene3d.tsx draws them so). The heat the air picks up spreads through this depth.
 */
export const AIR_LAYER_MM = 9;
/** A printed case's wall, about this thick: the air inside a case is its outside size less a wall each side. */
export const CASE_WALL_GUESS_MM = 2;

/** Which side wall of the case an opening sits on, in board coordinates. */
export type CaseWall = 'xMin' | 'xMax' | 'yMin' | 'yMax';

/** A side-wall opening found in the 2D air slice, in board mm (centerMm runs along the wall). */
export interface CaseOpening {
  wall: CaseWall;
  centerMm: number;
  widthMm: number;
}

/** An opening together with the air grid cells that carry it through the wall, the inward normal, and its middle. */
export interface SlicedOpening extends CaseOpening {
  /** One air cell per cell width along the wall, in the wall's gap (where a fan's air is set and the flow is read). */
  cells: number[];
  inwardX: number;
  inwardY: number;
  /** The throat's middle, board mm. */
  xMm: number;
  yMm: number;
}

/**
 * Whether the case has air inside it round the board. 'solid': no height between its floor and its top has air over
 * the board's footprint (a closed block, not a hollow shell); 'no_walls': the slice cuts no wall at all;
 * 'crosses_board': the case's walls part the air over the board's footprint, and a part other than the main one meets
 * the room by its own way out, so the board doesn't sit inside one space of the case there. A boss or a rib standing
 * in the air over the board is an obstacle, not this.
 */
export type InsideAir = 'yes' | 'solid' | 'no_walls' | 'crosses_board';

export interface EnclosureSlice {
  nx: number;
  ny: number;
  dMm: number;
  /** Lower-left corner of the air grid in board mm. */
  originMm: [number, number];
  /** Solid case wall cells (1 = wall, 0 = air), row-major. */
  wall: Uint8Array;
  /** Side-wall openings at least 2 air cells wide, sorted by wall, then along it. */
  openings: SlicedOpening[];
  /** Openings that join the inside to the room but are narrower than 2 air cells: sealed in the air grid. */
  tooSmall: CaseOpening[];
  /** Openings through a side wall thicker than THICKEST_WALL_MM, which the air grid doesn't cut through: sealed. */
  tooThickCount: number;
  insideAir: InsideAir;
  /**
   * True when the lid or the floor has holes right through it into the case's inside air, which a side-wall slice
   * can't see. A recess that stops inside the lid (a label's) or the floor (feet round its rim), or a screw hole in a
   * mounting ear outside the walls, is not one.
   */
  lidOrFloorHoles: boolean;
  /**
   * Side-wall openings at other heights than the slice, between the board's underside and the lid's underside (a USB
   * cutout at board height, a vent high on a wall): the 2D air slice doesn't cross them, so no air moves through them.
   */
  offSliceOpenings: OffSliceOpening[];
  /**
   * Every side-wall opening seen between the board's underside and the lid's underside, at the slice's height or not,
   * with its heights: a port's cutout is told from a vent by how high it reaches as well as by its place and width.
   */
  sideOpenings: OffSliceOpening[];
  /**
   * True when the air the board sits in runs out of the case's top and faces over the board (level, sloped or curved)
   * cover less than half of its outline seen from above: no lid over the board (a base exported without its lid, or a
   * tray).
   */
  openAbove: boolean;
  /** True when the air the board sits in runs out of the case's bottom: no floor under the board. */
  openBelow: boolean;
  /**
   * True when the walls that part the board's air at the slice (insideAir 'crosses_board') hang from the lid and stop
   * over the board, so the air just over its top face is one space: a lid rib right across the case, which air passes
   * under in the real case but not in the 2D slice.
   */
  partedOnlyByLidRib: boolean;
  /** Height of the slice above the board's top face, mm. */
  sliceAboveBoardMm: number;
  /** Height of the slice above the case's inside floor under the board, mm. */
  sliceAboveFloorMm: number;
  /**
   * Height of the lid's underside above the board's top face, mm, read from the shape: the top of the air the board
   * sits in over its footprint. Below the board's tallest part, the board doesn't fit.
   */
  lidUndersideAboveBoardMm: number;
  /**
   * True when the slice is not at the middle of the air layer, because the lid's underside is lower than that: it is
   * then midway between the board's top face and the lid's underside.
   */
  sliceMoved: boolean;
  /**
   * Where the board's underside sits: on 'standoffs' read from the shape (the top of the floor's features under its
   * outline), or 'assumed', with none found, BENCH_FLOOR_BELOW_BOARD_MM over the case's bottom for its middle, raised
   * to clear a high floor or lowered toward the floor to fit under the lid.
   */
  boardSeat: 'standoffs' | 'assumed';
  /**
   * True when the seat was assumed because features under the board (screw posts) run from the floor up to the lid with
   * no shoulder to rest the board on: there are posts, but no height read from them.
   */
  postsToLid: boolean;
  /**
   * True when no standoffs stand under the board but posts or bosses hang from the lid over its outline: standoffs on a
   * case upside down in its file read so, as do a lid's own bosses. Which way up the case stands is taken from its file.
   */
  postsFromLid: boolean;
  /** Height of the board's underside over the case's inside floor, mm. */
  boardAboveFloorMm: number;
  /** Height of the board's middle plane over the case's bottom face, mm (where the scene draws the board in it). */
  boardMiddleAboveCaseBottomMm: number;
  /** True when some triangles faced into their solid and were turned round to face out. */
  facingTurned: boolean;
  /** True when some surfaces don't close round a solid at the slice, so each of them was read as a thin wall. */
  openSurfaces: boolean;
}

/** A side-wall opening seen off the slice: its wall, place and widest width, and its heights over the case's floor, mm. */
export interface OffSliceOpening extends CaseOpening {
  lowMm: number;
  highMm: number;
}

interface BoardSize {
  lengthMm: number;
  widthMm: number;
  thicknessMm: number;
}

/**
 * The board as the case reads it: its size, and its tallest part's height, mm, which says how low the board must sit
 * to fit under the lid when the case has no standoffs. Left out, the board is read as having no parts (a look at the
 * case's openings alone, as on a finer grid for the same device).
 */
interface BoardInCase extends BoardSize {
  tallestPartMm?: number;
}

/** Outside ring of room air around the case on the air grid, in air cells. */
const OUTSIDE_RING_CELLS = 3;
/** Minimum opening width in air cells to be resolved by the flow solve. */
export const MIN_OPENING_CELLS = 2;
/** The slice keeps this far from the lid's underside and from the floor, mm. */
const SLICE_CLEAR_OF_LID_MM = 0.5;
/** The lid and floor are checked for holes this far inside their outer and inner faces, mm (thinner than a printed lid). */
const LID_CHECK_DEPTH_MM = 0.3;
/** Side-wall openings off the slice and holes in the lid or floor are looked for on cells this size, mm. */
const FEATURE_CELL_MM = 0.5;
/** A side-wall opening off the slice is at least this many FEATURE_CELL_MM cells wide (1 mm); narrower is the grid's rounding. */
const SIDE_OPENING_LEAST_CELLS = 2;
/** The side walls are read for openings off the slice every this many mm of height. */
const BAND_STEP_MM = 1;
/** A hole in the lid or floor counts from this many FEATURE_CELL_MM cells (1 mm²), so a sliver of numerical noise never does. */
const LID_HOLE_LEAST_CELLS = 4;
/** A finer air cell for narrow openings is tried at most this many times per width, each this much finer than the last. */
const REFINE_TRIES = 4;
const REFINE_SHRINK = 0.9;
/** A side wall is taken to be at most this thick when an opening is cut through it on the air grid, mm. */
export const THICKEST_WALL_MM = 12;
/** A board footprint at least this share open at a height has air over it there; less, and it is wall there. */
const INSIDE_AIR_LEAST_SHARE = 0.5;
/** Seen from above, a lid's faces over the board's top face cover at least this share of the board's outline. */
const LID_COVER_LEAST_SHARE = 0.5;
/** The air this far over the board's top face is read to tell a lid rib that parts the slice from a wall to the floor, mm. */
const RIB_CHECK_OVER_BOARD_MM = 0.5;
/**
 * A face this close to upright is a wall seen edge on from above, which covers nothing, when finding what covers the
 * board from above. Every other face over the board counts, whatever its slope: a sloped or domed lid covers it too.
 */
const EDGE_ON_FACE_WITHIN_RAD = (1 * Math.PI) / 180;
/** The case's floor and lid are searched for in steps of this, mm, then found to a few hundredths by halving it. */
const LID_SEARCH_STEP_MM = 0.25;
const LID_SEARCH_HALVINGS = 5;
/** How close to the lid's real underside the search finds it, mm: half the last halved step. */
const LID_FOUND_WITHIN_MM = LID_SEARCH_STEP_MM / 2 ** (LID_SEARCH_HALVINGS + 1);
/** The footprint is read on cells this size while the floor and lid are searched for, mm: fine enough for a lid's holes. */
const LID_SEARCH_CELL_MM = 1;
/** Standoffs are looked for on cells this size, mm, so a 2 mm post still covers several. */
const STANDOFF_CELL_MM = 0.5;
/** A floor feature counts as a standoff from this height over the floor, mm: lower, it is a bump or a fillet. */
const STANDOFF_LEAST_MM = 1;
/** A locating pin is at most about this wide, mm: it goes through the board's mounting hole, and the board rests on the wider step under it. */
const PIN_WIDEST_MM = 3;
/** A post's wall under the board dropping to less than this share of the step below it in one search step is a shoulder. */
const SHOULDER_SHARE = 0.6;
/**
 * A post or boss hanging from a lid fits in a square this wide, mm, seen from above: a rib, a divider or the lid's own
 * curve runs on further, and says nothing of which way up the case is.
 */
const POST_WIDEST_MM = 12;
/** At most this many cells of wall under the board count as none, so a sliver of numerical noise is no standoff. */
const STANDOFF_NOISE_CELLS = 2;
/** Wall closer than this to the board's edge, inside its outline, is the case's side (a fillet), not a standoff, mm. */
const BOARD_EDGE_CLEARANCE_MM = 0.5;
/** With no standoffs, the board is lowered to fit under the lid, but its underside stays at least this over the floor, mm. */
const LOWEST_SEAT_OVER_FLOOR_MM = 3;
/** A part of the board's air cut off from the rest counts from this many fine cells, so a noise sliver never does. */
const SPLIT_LEAST_FINE_CELLS = 4;
/** Corners closer than this are one corner, mm: an exporter's rounding, far below any real feature. */
const WELD_MM = 1e-4;
/** Where the slice cuts the triangles is kept to this grid, mm, so two cuts that meet at one point meet exactly. */
const SLICE_POINT_GRID_MM = 1e-6;
/** An inward-facing shell is taken to be a cavity inside another solid when most of this many points just inside it are. */
const SHELL_SAMPLES = 12;
/** Those points sit this far inside the shell from a triangle's middle, mm. */
const SHELL_SAMPLE_INSET_MM = 0.01;

/** Each side of the board in words, for notes. */
export const SIDE_WORD: Record<CaseWall, string> = { xMin: 'left', xMax: 'right', yMin: 'front', yMax: 'back' };
const WALL_ORDER: Record<CaseWall, number> = { xMin: 0, xMax: 1, yMin: 2, yMax: 3 };
const INWARD: Record<CaseWall, [number, number]> = {
  xMin: [1, 0],
  xMax: [-1, 0],
  yMin: [0, 1],
  yMax: [0, -1],
};

/**
 * What has been read from each shape (slices, the board's seat, the side walls off the slice, the air cell for its
 * openings), by what it was read for, so a shape is read once for each board and grid however often it is asked.
 */
const readingCache = new WeakMap<THREE.BufferGeometry, Map<string, unknown>>();

function cachedReading<T>(geometry: THREE.BufferGeometry, key: string, read: () => T): T {
  let readings = readingCache.get(geometry);
  if (!readings) { readings = new Map(); readingCache.set(geometry, readings); }
  if (!readings.has(key)) readings.set(key, read());
  return readings.get(key) as T;
}

/**
 * A shape's readings written out as JSON can hold them: each typed array (an air grid's walls) as its kind and its bytes
 * in base64. The demo's sample case carries its readings so the first visit doesn't read the case before the first
 * frame (scripts/live/demo_board_scene.ts writes them; tests/live_demo_board.test.ts checks they equal a fresh read).
 */
export type SavedCaseReadings = Record<string, unknown>;

const TYPED_ARRAYS = { Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array } as const;
type TypedArrayName = keyof typeof TYPED_ARRAYS;
const TYPED_MARK = '$typed';

/** What has been read from a shape so far, written out (see SavedCaseReadings). */
export function caseReadingsOf(geometry: THREE.BufferGeometry): SavedCaseReadings {
  const write = (v: unknown): unknown => {
    if (ArrayBuffer.isView(v)) {
      const name = v.constructor.name;
      if (!(name in TYPED_ARRAYS)) throw new Error(`A case reading holds a ${name}, which can't be written out`);
      return { [TYPED_MARK]: name, bytes: base64Of(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    }
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('A case reading holds a number JSON can\'t keep');
    if (Array.isArray(v)) return v.map(write);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, write(x)]));
    return v;
  };
  return Object.fromEntries([...(readingCache.get(geometry) ?? new Map())].map(([key, value]) => [key, write(value)]));
}

/** Give a shape readings written out by caseReadingsOf, read from the same shape, so they aren't worked out again. */
export function seedCaseReadings(geometry: THREE.BufferGeometry, saved: SavedCaseReadings): void {
  const read = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(read);
    if (v && typeof v === 'object') {
      const typed = (v as Record<string, unknown>)[TYPED_MARK] as TypedArrayName | undefined;
      if (typed !== undefined) {
        const bytes = bytesOf((v as { bytes: string }).bytes);
        return new TYPED_ARRAYS[typed](bytes.buffer as ArrayBuffer, 0, bytes.byteLength / TYPED_ARRAYS[typed].BYTES_PER_ELEMENT);
      }
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, read(x)]));
    }
    return v;
  };
  readingCache.set(geometry, new Map(Object.entries(saved).map(([key, value]) => [key, read(value)])));
}

/**
 * A crossing of the slice plane by one triangle: a 2D segment, +1 when going toward +x enters the solid, and the
 * shell the triangle belongs to.
 */
interface Segment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  entersTowardPlusX: number;
  shell: number;
}

/**
 * The case shape made ready to slice, once per shape. Corners within WELD_MM are one corner, and a triangle that
 * repeats another is left out. Every triangle faces out of the solid it bounds: triangles joined by an edge that only
 * they share are turned to agree, and each such patch keeps the facing most of its area has. A shell is a patch that
 * closes, or patches that don't close on their own but meet at corners (a face split with T-junctions, or a face that
 * edges shared by more than two triangles cut off from the rest of its body); a shell facing inward that no other
 * solid holds is a body exported inside out and is turned round, while one inside another solid is a cavity and keeps
 * facing inward.
 */
interface PreparedShape {
  /** Welded corners, x y z each, in the shape's own (scene) mm. */
  corner: Float64Array;
  /** Each triangle's three welded corners. */
  triangleCorners: Int32Array;
  /** +1 for a triangle that faces out as given, -1 for one turned round, 0 for one with no area. */
  facing: Int8Array;
  /** Each triangle's shell, numbered from 0. */
  shell: Int32Array;
  facingTurned: boolean;
  minY: number;
  maxY: number;
  /** Triangles by height: band b (LID_SEARCH_STEP_MM tall from minY) holds bandTriangles[bandStart[b] .. bandStart[b + 1]). */
  bandStart: Int32Array;
  bandTriangles: Int32Array;
}

const preparedCache = new WeakMap<THREE.BufferGeometry, PreparedShape>();

export function prepareShape(geometry: THREE.BufferGeometry): PreparedShape {
  const cached = preparedCache.get(geometry);
  if (cached) return cached;
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const triangles = Math.floor((index ? index.count : pos.count) / 3);
  const at = (vi: number) => (index ? index.getX(vi) : vi);

  // Weld corners on a WELD_MM grid, with an open-addressed table keyed by the grid cell.
  const cornerCount = 3 * triangles;
  let capacity = 1;
  while (capacity < 2 * cornerCount + 2) capacity *= 2;
  const keyX = new Int32Array(capacity), keyY = new Int32Array(capacity), keyZ = new Int32Array(capacity), slot = new Int32Array(capacity).fill(-1);
  const corner = new Float64Array(3 * cornerCount);
  const triangleCorners = new Int32Array(cornerCount);
  let welded = 0;
  for (let vi = 0; vi < cornerCount; vi++) {
    const v = at(vi);
    const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
    const kx = Math.round(x / WELD_MM), ky = Math.round(y / WELD_MM), kz = Math.round(z / WELD_MM);
    let h = (Math.imul(kx, 73856093) ^ Math.imul(ky, 19349663) ^ Math.imul(kz, 83492791)) & (capacity - 1);
    while (slot[h] >= 0 && (keyX[h] !== kx || keyY[h] !== ky || keyZ[h] !== kz)) h = (h + 1) & (capacity - 1);
    if (slot[h] < 0) {
      slot[h] = welded;
      keyX[h] = kx; keyY[h] = ky; keyZ[h] = kz;
      corner[3 * welded] = x; corner[3 * welded + 1] = y; corner[3 * welded + 2] = z;
      welded++;
    }
    triangleCorners[vi] = slot[h];
  }

  const area = new Float64Array(triangles);
  const facing = new Int8Array(triangles);
  for (let t = 0; t < triangles; t++) {
    const [, , , ux, uy, uz, wx, wy, wz] = edgeVectors(corner, triangleCorners, t);
    area[t] = Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
    facing[t] = Number.isFinite(area[t]) && area[t] > 0 ? 1 : 0;
  }
  dropDuplicateTriangles(triangleCorners, facing);

  // Each edge's uses: the first and second triangle on it (with which way it runs there), and how many share it, in an
  // open-addressed table keyed by the edge's two corners. edgeSlot keeps each triangle edge's place in the table.
  let edgeCapacity = 1;
  while (edgeCapacity < 2 * cornerCount + 2) edgeCapacity *= 2;
  const edgeLow = new Int32Array(edgeCapacity).fill(-1), edgeHigh = new Int32Array(edgeCapacity), edgeUses = new Int32Array(edgeCapacity);
  const firstUse = new Int32Array(edgeCapacity), secondUse = new Int32Array(edgeCapacity);
  const edgeSlot = new Int32Array(cornerCount).fill(-1);
  for (let t = 0; t < triangles; t++) {
    if (!facing[t]) continue;
    for (let e = 0; e < 3; e++) {
      const p = triangleCorners[3 * t + e], q = triangleCorners[3 * t + ((e + 1) % 3)];
      const lo = Math.min(p, q), hi = Math.max(p, q);
      let h = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) & (edgeCapacity - 1);
      while (edgeLow[h] >= 0 && (edgeLow[h] !== lo || edgeHigh[h] !== hi)) h = (h + 1) & (edgeCapacity - 1);
      const use = 2 * t + (p < q ? 1 : 0);
      if (edgeLow[h] < 0) { edgeLow[h] = lo; edgeHigh[h] = hi; firstUse[h] = use; }
      else if (edgeUses[h] === 1) secondUse[h] = use;
      edgeUses[h]++;
      edgeSlot[3 * t + e] = h;
    }
  }

  // Triangles joined by an edge only they share must run it opposite ways: a union-find that keeps, for each
  // triangle, whether it is turned relative to its patch's root.
  const parent = new Int32Array(triangles), turnedFromParent = new Uint8Array(triangles);
  for (let t = 0; t < triangles; t++) parent[t] = t;
  let turnedFromRoot = 0;
  const rootOf = (t: number): number => {
    let r = t, turned = 0;
    while (parent[r] !== r) { turned ^= turnedFromParent[r]; r = parent[r]; }
    // Point the path straight at the root, keeping each triangle's turn relative to it.
    let s = t, sTurned = turned;
    while (parent[s] !== s) {
      const next = parent[s], nextTurned = sTurned ^ turnedFromParent[s];
      parent[s] = r; turnedFromParent[s] = sTurned;
      s = next; sTurned = nextTurned;
    }
    turnedFromRoot = turned;
    return r;
  };
  const patchOpen = new Uint8Array(triangles);
  for (let h = 0; h < edgeCapacity; h++) {
    if (edgeLow[h] < 0) continue;
    if (edgeUses[h] === 1) { patchOpen[firstUse[h] >> 1] = 1; continue; }
    if (edgeUses[h] !== 2) continue;
    const u1 = firstUse[h], u2 = secondUse[h];
    const t1 = u1 >> 1, t2 = u2 >> 1;
    // Both running the edge the same way means one of the two must be turned.
    const mustTurn = (u1 & 1) === (u2 & 1) ? 1 : 0;
    const r1 = rootOf(t1), turned1 = turnedFromRoot, r2 = rootOf(t2), turned2 = turnedFromRoot;
    if (r1 === r2) continue;
    parent[r2] = r1;
    turnedFromParent[r2] = turned1 ^ turned2 ^ mustTurn;
  }
  // Each patch keeps the facing most of its area has.
  const turnedArea = new Map<number, number>(), keptArea = new Map<number, number>();
  const turnedOf = new Uint8Array(triangles), patch = new Int32Array(triangles);
  for (let t = 0; t < triangles; t++) {
    patch[t] = rootOf(t);
    turnedOf[t] = turnedFromRoot;
    const sums = turnedOf[t] ? turnedArea : keptArea;
    sums.set(patch[t], (sums.get(patch[t]) ?? 0) + area[t]);
  }
  let facingTurned = false;
  for (let t = 0; t < triangles; t++) {
    if (!facing[t]) continue;
    const rootTurnsOver = (turnedArea.get(patch[t]) ?? 0) > (keptArea.get(patch[t]) ?? 0) ? 1 : 0;
    if (turnedOf[t] !== rootTurnsOver) { facing[t] = -1; facingTurned = true; }
  }

  // Shells: each patch that closes; patches that don't close are joined where they share a corner. An edge more than
  // two triangles share (bodies exported unjoined, whose edges meet another body's) joins no patches, so a patch closes
  // there only if it runs along that edge an even number of times itself: a plate that is a whole box of its own still
  // closes, but a face cut off from the rest of its body by such edges doesn't, and is joined to the rest of the body
  // (and to any other body meeting it there) at their shared corners, so the shell is the whole closed surface.
  for (let t = 0; t < triangles; t++) if (patchOpen[t]) patchOpen[patch[t]] = 1;
  const usesOfPatchOnEdge = new Map<number, number>();
  for (let t = 0; t < triangles; t++) {
    if (!facing[t]) continue;
    for (let e = 0; e < 3; e++) {
      const h = edgeSlot[3 * t + e];
      if (edgeUses[h] <= 2) continue;
      const key = h * triangles + patch[t];
      usesOfPatchOnEdge.set(key, (usesOfPatchOnEdge.get(key) ?? 0) + 1);
    }
  }
  for (const [key, uses] of usesOfPatchOnEdge) if (uses % 2 === 1) patchOpen[key % triangles] = 1;
  const shellParent = new Int32Array(triangles);
  for (let t = 0; t < triangles; t++) shellParent[t] = t;
  const shellRoot = (t: number): number => { while (shellParent[t] !== t) { shellParent[t] = shellParent[shellParent[t]]; t = shellParent[t]; } return t; };
  const openPatchAtCorner = new Int32Array(welded).fill(-1);
  for (let t = 0; t < triangles; t++) {
    if (!facing[t] || !patchOpen[patch[t]]) continue;
    for (let e = 0; e < 3; e++) {
      const v = triangleCorners[3 * t + e];
      if (openPatchAtCorner[v] < 0) openPatchAtCorner[v] = patch[t];
      else shellParent[shellRoot(patch[t])] = shellRoot(openPatchAtCorner[v]);
    }
  }
  const shellNumber = new Map<number, number>();
  const shell = new Int32Array(triangles);
  for (let t = 0; t < triangles; t++) {
    const root = shellRoot(patch[t]);
    let n = shellNumber.get(root);
    if (n === undefined) { n = shellNumber.size; shellNumber.set(root, n); }
    shell[t] = n;
  }
  if (turnInsideOutShells(corner, triangleCorners, facing, shell, shellNumber.size)) facingTurned = true;

  let minY = Infinity, maxY = -Infinity;
  for (let v = 0; v < welded; v++) { minY = Math.min(minY, corner[3 * v + 1]); maxY = Math.max(maxY, corner[3 * v + 1]); }
  const bands = Math.max(1, Math.ceil((maxY - minY) / LID_SEARCH_STEP_MM));
  const bandOf = (y: number) => Math.min(bands - 1, Math.max(0, Math.floor((y - minY) / LID_SEARCH_STEP_MM)));
  const bandStart = new Int32Array(bands + 1);
  const span = (t: number): [number, number] => {
    const y0 = corner[3 * triangleCorners[3 * t] + 1], y1 = corner[3 * triangleCorners[3 * t + 1] + 1], y2 = corner[3 * triangleCorners[3 * t + 2] + 1];
    return [bandOf(Math.min(y0, y1, y2)), bandOf(Math.max(y0, y1, y2))];
  };
  for (let t = 0; t < triangles; t++) {
    if (!facing[t]) continue;
    const [b0, b1] = span(t);
    for (let b = b0; b <= b1; b++) bandStart[b + 1]++;
  }
  for (let b = 0; b < bands; b++) bandStart[b + 1] += bandStart[b];
  const fill = bandStart.slice(0, bands);
  const bandTriangles = new Int32Array(bandStart[bands]);
  for (let t = 0; t < triangles; t++) {
    if (!facing[t]) continue;
    const [b0, b1] = span(t);
    for (let b = b0; b <= b1; b++) bandTriangles[fill[b]++] = t;
  }

  const prepared: PreparedShape = { corner, triangleCorners, facing, shell, facingTurned, minY, maxY, bandStart, bandTriangles };
  preparedCache.set(geometry, prepared);
  return prepared;
}

/**
 * Leave out (facing 0) every triangle that repeats an earlier one: the same three welded corners in the same turn.
 * Files with faces exported twice, or a body exported twice over, would otherwise cut every edge there four ways and
 * count the doubled solid twice. A triangle on the same corners turned the other way is kept: it is the face of a
 * second body touching the first there.
 */
function dropDuplicateTriangles(triangleCorners: Int32Array, facing: Int8Array): void {
  const triangles = facing.length;
  let capacity = 1;
  while (capacity < 2 * triangles + 2) capacity *= 2;
  const slot = new Int32Array(capacity).fill(-1);
  // Each triangle's corners turned to start at the lowest, which keeps their turn: the same triangle reads the same.
  const turnedToLowest = (t: number): [number, number, number] => {
    const a = triangleCorners[3 * t], b = triangleCorners[3 * t + 1], c = triangleCorners[3 * t + 2];
    return a <= b && a <= c ? [a, b, c] : b <= c ? [b, c, a] : [c, a, b];
  };
  for (let t = 0; t < triangles; t++) {
    if (!facing[t]) continue;
    const [a, b, c] = turnedToLowest(t);
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) & (capacity - 1);
    let duplicate = false;
    while (slot[h] >= 0) {
      const [sa, sb, sc] = turnedToLowest(slot[h]);
      if (sa === a && sb === b && sc === c) { duplicate = true; break; }
      h = (h + 1) & (capacity - 1);
    }
    if (duplicate) facing[t] = 0;
    else slot[h] = t;
  }
}

/** Triangle t's first corner and its two edges from it, as nine numbers. */
function edgeVectors(corner: Float64Array, triangleCorners: Int32Array, t: number): number[] {
  const a = 3 * triangleCorners[3 * t], b = 3 * triangleCorners[3 * t + 1], c = 3 * triangleCorners[3 * t + 2];
  return [corner[a], corner[a + 1], corner[a + 2], corner[b] - corner[a], corner[b + 1] - corner[a + 1], corner[b + 2] - corner[a + 2], corner[c] - corner[a], corner[c + 1] - corner[a + 1], corner[c + 2] - corner[a + 2]];
}

/**
 * Turn round each shell that faces inward (its signed volume below zero) unless other solids hold it: a cavity inside
 * a case keeps facing inward, so the winding sum reads it as air; a lone body exported inside out faces out again.
 * A shell is held when most of SHELL_SAMPLES points just inside it lie inside the shells that face out. A shape whose
 * shells together enclose less than nothing was exported inside out as a whole (its cavities then face out), so every
 * triangle is turned round first. Returns true when any triangle was turned.
 */
function turnInsideOutShells(corner: Float64Array, triangleCorners: Int32Array, facing: Int8Array, shell: Int32Array, shells: number): boolean {
  const triangles = facing.length;
  // Signed volumes about the shape's middle, so far-off coordinates lose no precision.
  let cx = 0, cy = 0, cz = 0;
  const corners = corner.length / 3;
  for (let v = 0; v < corners; v++) { cx += corner[3 * v]; cy += corner[3 * v + 1]; cz += corner[3 * v + 2]; }
  cx /= Math.max(1, corners); cy /= Math.max(1, corners); cz /= Math.max(1, corners);
  const volume = new Float64Array(shells);
  for (let t = 0; t < triangles; t++) {
    if (!facing[t]) continue;
    const [ax, ay, az, ux, uy, uz, wx, wy, wz] = edgeVectors(corner, triangleCorners, t);
    const px = ax - cx, py = ay - cy, pz = az - cz;
    volume[shell[t]] += (facing[t] * (px * (uy * wz - uz * wy) + py * (uz * wx - ux * wz) + pz * (ux * wy - uy * wx))) / 6;
  }
  let turnedAny = false;
  if (volume.reduce((sum, v) => sum + v, 0) < 0) {
    for (let t = 0; t < triangles; t++) facing[t] = -facing[t] as -1 | 0 | 1;
    for (let s = 0; s < shells; s++) volume[s] = -volume[s];
    turnedAny = true;
  }
  const inward: number[] = [];
  for (let s = 0; s < shells; s++) if (volume[s] < 0) inward.push(s);
  if (!inward.length) return turnedAny;

  /** Times a ray from (x, y, z) toward +x leaves a solid that faces out, less the times it enters one. */
  const windingOfOutwardShells = (x: number, y: number, z: number): number => {
    let winding = 0;
    for (let t = 0; t < triangles; t++) {
      if (!facing[t] || volume[shell[t]] <= 0) continue;
      const [ax, ay, az, ux, uy, uz, wx, wy, wz] = edgeVectors(corner, triangleCorners, t);
      // Where the ray's line crosses the triangle's plane, in the triangle's own (y, z) shadow.
      const det = uy * wz - uz * wy;
      if (det === 0) continue;
      const s = ((y - ay) * wz - (z - az) * wy) / det, r = (uy * (z - az) - uz * (y - ay)) / det;
      if (s < 0 || r < 0 || s + r > 1) continue;
      if (ax + s * ux + r * wx <= x) continue;
      winding += Math.sign(det) * facing[t];
    }
    return winding;
  };
  const membersOf = new Map<number, number[]>(inward.map((s) => [s, []]));
  for (let t = 0; t < triangles; t++) if (facing[t]) membersOf.get(shell[t])?.push(t);
  for (const s of inward) {
    const members = membersOf.get(s)!;
    const samples = Math.min(SHELL_SAMPLES, members.length);
    let held = 0;
    for (let n = 0; n < samples; n++) {
      const t = members[Math.floor((n * members.length) / samples)];
      const [ax, ay, az, ux, uy, uz, wx, wy, wz] = edgeVectors(corner, triangleCorners, t);
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      // The facing normal of an inward shell points into what it encloses.
      const k = (facing[t] * SHELL_SAMPLE_INSET_MM) / Math.hypot(nx, ny, nz);
      if (windingOfOutwardShells(ax + (ux + wx) / 3 + k * nx, ay + (uy + wy) / 3 + k * ny, az + (uz + wz) / 3 + k * nz) >= 1) held++;
    }
    if (2 * held > samples) continue;
    for (const t of members) facing[t] = -facing[t] as -1 | 1;
    turnedAny = true;
  }
  return turnedAny;
}

/** The case's outside, in board mm. */
interface CaseBox {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

interface FineGrid {
  fnx: number;
  fny: number;
  dFine: number;
  originX: number;
  originY: number;
}

/** An opening found on the fine mask: its wall, place and width, and the fine cells across its throat. */
interface Throat extends CaseOpening {
  xMm: number;
  yMm: number;
  /** Fine cells on the inside edge of the throat. */
  cut: number[];
}

/**
 * Slice a case mesh horizontally in the air layer above the board, rasterize its walls onto the air grid (plus a
 * 3-cell outside ring), and find the openings that join the air round the board to the room. keepOnly, when given, names
 * the openings to keep (found on a coarser grid for the same device): every other passage is sealed, so a finer grid
 * after a flow breakdown keeps the same openings in the same order.
 */
export function sliceEnclosure(geometry: THREE.BufferGeometry, board: BoardInCase, dMm: number, keepOnly?: CaseOpening[]): EnclosureSlice {
  return cachedReading(geometry, `slice ${boardKey(board)} ${dMm} ${keepOnly ? JSON.stringify(keepOnly) : ''}`, () => readSlice(geometry, board, dMm, keepOnly));
}

/** The board as a cache key: what the case's reading depends on. */
const boardKey = (board: BoardInCase) => `${board.lengthMm},${board.widthMm},${board.thicknessMm},${board.tallestPartMm ?? 0}`;

function readSlice(geometry: THREE.BufferGeometry, board: BoardInCase, dMm: number, keepOnly?: CaseOpening[]): EnclosureSlice {
  const tallestPartMm = board.tallestPartMm ?? 0;
  const shape = prepareShape(geometry);
  const { minY } = shape;
  const halfL = board.lengthMm / 2;
  const halfW = board.widthMm / 2;
  // The slice is at the middle of the air layer over the board, or, where the lid's underside is lower than that,
  // midway between the board's top face and the lid's underside.
  const seat = cachedReading(geometry, `seat ${boardKey(board)}`, () => seatTheBoard(shape, board, tallestPartMm, halfL, halfW));
  const boardTopY = seat.boardTopY;
  const usualY = boardTopY + AIR_LAYER_MM / 2;
  const fitsUnderLid = usualY <= seat.lidUndersideY - SLICE_CLEAR_OF_LID_MM + LID_FOUND_WITHIN_MM;
  const ySlice = Math.max(minY + SLICE_CLEAR_OF_LID_MM, fitsUnderLid ? usualY : (boardTopY + seat.lidUndersideY) / 2);

  const caseBox = caseBoxOf(geometry, board);
  const { nx, ny, originX, originY } = gridRoundCase(caseBox, dMm);

  // Rasterize onto a fine sub-grid so slots are measured to a fraction of an air cell and thin walls stay whole.
  const sub = Math.min(8, Math.max(4, Math.ceil(dMm / 0.25)));
  const fine: FineGrid = { fnx: nx * sub, fny: ny * sub, dFine: dMm / sub, originX, originY };
  const section = fillSection(sliceSegments(shape, ySlice, halfL, halfW), fine);
  const { insideAir, throats } = seat.solid ? { insideAir: 'solid' as const, throats: [] } : findThroats(section.mask, fine, board, caseBox);

  const kept: Throat[] = [];
  const tooSmall: CaseOpening[] = [];
  let tooThickCount = 0;
  if (keepOnly) {
    // Each throat is taken once, so two wanted openings never become one throat read twice.
    const unclaimed = [...throats];
    for (const want of keepOnly) {
      const at = unclaimed.findIndex((t) => t.wall === want.wall && Math.abs(t.centerMm - want.centerMm) <= Math.max(t.widthMm, want.widthMm) / 2);
      if (at < 0) throw new Error(`The case's ${want.widthMm.toFixed(0)} mm opening on its ${SIDE_WORD[want.wall]} wall was not found again on the finer air grid.`);
      kept.push(unclaimed.splice(at, 1)[0]);
    }
  } else {
    for (const t of throats) {
      if (t.widthMm >= MIN_OPENING_CELLS * dMm) kept.push(t);
      else tooSmall.push({ wall: t.wall, centerMm: t.centerMm, widthMm: t.widthMm });
    }
  }

  const wall = watertightAirGrid(section.mask, nx, ny, sub);
  const openings: SlicedOpening[] = [];
  for (const t of kept) {
    const { cells, tooThickCells } = openThroatOnAirGrid(t, wall, section.mask, fine, nx, sub, dMm);
    if (cells.length < MIN_OPENING_CELLS) {
      if (keepOnly) throw new Error(`The case's ${t.widthMm.toFixed(0)} mm opening on its ${t.wall} wall could not be cut through on the finer air grid.`);
      // Cut short by a wall too thick to cut through, the opening is sealed for that, not for being small.
      if (tooThickCells > 0) tooThickCount++;
      else tooSmall.push({ wall: t.wall, centerMm: t.centerMm, widthMm: t.widthMm });
      continue;
    }
    const [inwardX, inwardY] = INWARD[t.wall];
    openings.push({ wall: t.wall, centerMm: t.centerMm, widthMm: t.widthMm, cells, inwardX, inwardY, xMm: t.xMm, yMm: t.yMm });
  }
  if (!keepOnly) openings.sort((a, b) => WALL_ORDER[a.wall] - WALL_ORDER[b.wall] || a.centerMm - b.centerMm);
  sealUnlistedPassages(wall, nx, ny, originX, originY, dMm, board, openings);

  return {
    nx,
    ny,
    dMm,
    originMm: [originX, originY],
    wall,
    openings,
    tooSmall,
    tooThickCount,
    insideAir,
    ...(seat.solid ? { lidOrFloorHoles: false, offSliceOpenings: [], sideOpenings: [] } : caseFeaturesOf(geometry, shape, board, seat, ySlice)),
    openAbove: seat.openAbove,
    openBelow: seat.openBelow,
    partedOnlyByLidRib: insideAir === 'crosses_board'
      && findThroats(fillSection(sliceSegments(shape, boardTopY + RIB_CHECK_OVER_BOARD_MM, halfL, halfW), fine).mask, fine, board, caseBox).insideAir === 'yes',
    sliceAboveBoardMm: ySlice - boardTopY,
    sliceAboveFloorMm: ySlice - seat.floorY,
    lidUndersideAboveBoardMm: seat.lidUndersideY - boardTopY,
    sliceMoved: ySlice !== usualY,
    boardSeat: seat.onStandoffs ? 'standoffs' : 'assumed',
    postsToLid: seat.postsToLid,
    postsFromLid: seat.postsFromLid,
    boardAboveFloorMm: seat.boardAboveFloorMm,
    boardMiddleAboveCaseBottomMm: boardTopY - board.thicknessMm / 2 - minY,
    facingTurned: shape.facingTurned,
    openSurfaces: section.openSurfaces,
  };
}

/** The case's outside in board mm, from the shape's bounding box (scene X along the board, scene Z against its y). */
function caseBoxOf(geometry: THREE.BufferGeometry, board: BoardSize): CaseBox {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  return { xMin: box.min.x + board.lengthMm / 2, xMax: box.max.x + board.lengthMm / 2, yMin: -box.max.z + board.widthMm / 2, yMax: -box.min.z + board.widthMm / 2 };
}

/** A grid of cellMm cells over the case plus a ring of OUTSIDE_RING_CELLS of room air, centered on the case. */
function gridRoundCase(caseBox: CaseBox, cellMm: number): { nx: number; ny: number; originX: number; originY: number } {
  const nx = Math.ceil((caseBox.xMax - caseBox.xMin) / cellMm - 1e-6) + 2 * OUTSIDE_RING_CELLS;
  const ny = Math.ceil((caseBox.yMax - caseBox.yMin) / cellMm - 1e-6) + 2 * OUTSIDE_RING_CELLS;
  return { nx, ny, originX: (caseBox.xMin + caseBox.xMax - nx * cellMm) / 2, originY: (caseBox.yMin + caseBox.yMax - ny * cellMm) / 2 };
}

/**
 * What the slice can't see but the notes must name, read once per shape and board on a grid of FEATURE_CELL_MM cells
 * (independent of the air grid): side-wall openings at other heights than the slice, and holes right through the lid
 * or the floor. The side walls are read every BAND_STEP_MM from the board's underside up to the lid's underside, and an
 * opening seen at neighboring heights along the same stretch of the same wall is one opening; one seen at the slice's
 * own height is in the air grid already. A hole in the lid or floor counts only where it runs right through: air just
 * inside the outer face (LID_CHECK_DEPTH_MM in), air just inside the inner face, and the case's inside air (joined to
 * the air over the board) just past that. A case open at its top or bottom over the board has such a hole.
 */
function caseFeaturesOf(geometry: THREE.BufferGeometry, shape: PreparedShape, board: BoardInCase, seat: BoardSeat, ySlice: number): { lidOrFloorHoles: boolean; offSliceOpenings: OffSliceOpening[]; sideOpenings: OffSliceOpening[] } {
  return cachedReading(geometry, `features ${boardKey(board)} ${ySlice}`, () => {
    const halfL = board.lengthMm / 2, halfW = board.widthMm / 2;
    const caseBox = caseBoxOf(geometry, board);
    const { nx, ny, originX, originY } = gridRoundCase(caseBox, FEATURE_CELL_MM);
    const g: FineGrid = { fnx: nx, fny: ny, dFine: FEATURE_CELL_MM, originX, originY };
    const maskAt = (y: number) => fillSection(sliceSegments(shape, y, halfL, halfW), g).mask;

    // Side walls, from the board's underside to the lid's underside, the slice's own height among them.
    const bottomY = seat.boardTopY - board.thicknessMm, topY = seat.lidUndersideY - SLICE_CLEAR_OF_LID_MM;
    const heights = [ySlice];
    for (let y = bottomY + BAND_STEP_MM / 2; y < topY; y += BAND_STEP_MM) if (Math.abs(y - ySlice) > BAND_STEP_MM / 4) heights.push(y);
    heights.sort((a, b) => a - b);
    // Each opening seen: its widest throat, its stretch along the wall, the heights it was seen from and to, the last
    // height's place in the list, and whether one of them is the slice's.
    const runs: Array<CaseOpening & { alongLo: number; alongHi: number; fromY: number; toY: number; lastAt: number; atSlice: boolean }> = [];
    heights.forEach((y, n) => {
      const { insideAir, throats } = findThroats(maskAt(y), g, board, caseBox);
      if (insideAir !== 'yes') return;
      for (const t of throats) {
        // A gap one cell wide is where a curved or sloped lid meets a wall between two cells, not a hole cut in it.
        if (t.widthMm < SIDE_OPENING_LEAST_CELLS * FEATURE_CELL_MM) continue;
        const alongLo = t.centerMm - t.widthMm / 2, alongHi = t.centerMm + t.widthMm / 2;
        const run = runs.find((r) => r.lastAt >= n - 1 && r.wall === t.wall && alongLo < r.alongHi && alongHi > r.alongLo);
        if (!run) { runs.push({ wall: t.wall, centerMm: t.centerMm, widthMm: t.widthMm, alongLo, alongHi, fromY: y, toY: y, lastAt: n, atSlice: y === ySlice }); continue; }
        run.alongLo = Math.min(run.alongLo, alongLo); run.alongHi = Math.max(run.alongHi, alongHi);
        run.toY = y; run.lastAt = n;
        if (y === ySlice) run.atSlice = true;
        if (t.widthMm > run.widthMm) { run.widthMm = t.widthMm; run.centerMm = t.centerMm; }
      }
    });
    runs.sort((a, b) => WALL_ORDER[a.wall] - WALL_ORDER[b.wall] || a.centerMm - b.centerMm);
    const withHeights = ({ wall, centerMm, widthMm, fromY, toY }: (typeof runs)[number]): OffSliceOpening => ({
      wall, centerMm, widthMm,
      lowMm: Math.max(bottomY, fromY - BAND_STEP_MM / 2) - seat.floorY,
      highMm: Math.min(seat.lidUndersideY, toY + BAND_STEP_MM / 2) - seat.floorY,
    });
    const sideOpenings = runs.map(withHeights);
    const offSliceOpenings = runs.filter((r) => !r.atSlice).map(withHeights);

    // Holes right through the lid or the floor: air the lid or floor closes round at its outer face (the room's air
    // beside the case is no hole), still air just inside its inner face, and joined to the inside air over the board
    // past that (a pocket in a mounting ear is not).
    const overBoard: number[] = [];
    for (let k = 0; k < nx * ny; k++) {
      const x = originX + ((k % nx) + 0.5) * FEATURE_CELL_MM, y = originY + (Math.floor(k / nx) + 0.5) * FEATURE_CELL_MM;
      if (x >= 0 && x <= board.lengthMm && y >= 0 && y <= board.widthMm) overBoard.push(k);
    }
    const throughHoles = (outerY: number, innerY: number, insideY: number) => {
      const outer = maskAt(outerY), inner = maskAt(innerY), inside = maskAt(insideY);
      const fromRoom = floodFromBorder(outer, nx, ny, false);
      const insideAir = floodFrom(inside, nx, ny, overBoard, false);
      let holeCells = 0;
      for (let k = 0; k < nx * ny; k++) if (!outer[k] && !fromRoom[k] && !inner[k] && insideAir[k]) holeCells++;
      return holeCells >= LID_HOLE_LEAST_CELLS;
    };
    const depth = LID_CHECK_DEPTH_MM;
    // A lid or floor thinner than two check depths is checked at its middle.
    const lidOuter = shape.maxY - depth, floorOuter = shape.minY + depth;
    const lidInner = seat.lidUndersideY + depth <= lidOuter ? seat.lidUndersideY + depth : (seat.lidUndersideY + shape.maxY) / 2;
    const floorInner = seat.floorY - depth >= floorOuter ? seat.floorY - depth : (seat.floorY + shape.minY) / 2;
    // A case with no lid or no floor over the board (an open-top base) is open there, whatever its rim is cut with.
    const lidOrFloorHoles = seat.openAbove || seat.openBelow || throughHoles(lidOuter, lidInner, seat.lidUndersideY - depth) || throughHoles(floorOuter, floorInner, seat.floorY + depth);
    return { lidOrFloorHoles, offSliceOpenings, sideOpenings };
  });
}

/**
 * Turn a case that lies open side down in its file (no floor under the board, a closed top: a cover printed on its
 * rim) over, about the board's length, so its open side faces up and its top is read as the floor it is. Returns true
 * when it was turned. The shape is turned in place, so everything read from it before is read again.
 */
export function turnOpenSideUp(geometry: THREE.BufferGeometry, board: BoardSize): boolean {
  const seat = seatTheBoard(prepareShape(geometry), board, 0, board.lengthMm / 2, board.widthMm / 2);
  if (seat.solid || !seat.openBelow || seat.openAbove) return false;
  geometry.rotateX(Math.PI);
  preparedCache.delete(geometry);
  readingCache.delete(geometry);
  return true;
}

/**
 * The air cell for a case whose real openings (a grille's slots) are narrower than MIN_OPENING_CELLS air cells of
 * usualCellMm: finer, until the narrowest such opening spans that many cells, as the flow breakdown refines the grid,
 * but never finer than finestCellMm nor with more than mostCells cells on the grid (the cost the solve may take). When
 * that limit stops it short of the narrowest, the finest cell that opens the most of them; when it opens none of them,
 * usualCellMm, and those openings stay too small (EnclosureSlice.tooSmall names them).
 */
export function airCellForOpenings(geometry: THREE.BufferGeometry, board: BoardInCase, usualCellMm: number, finestCellMm: number, mostCells: number): number {
  return cachedReading(geometry, `cell ${boardKey(board)} ${usualCellMm} ${finestCellMm} ${mostCells}`, () => {
    const usual = sliceEnclosure(geometry, board, usualCellMm);
    if (usual.insideAir !== 'yes' || !usual.tooSmall.length) return usualCellMm;
    const caseBox = caseBoxOf(geometry, board);
    const affordable = (cellMm: number) => {
      const grid = gridRoundCase(caseBox, cellMm);
      return cellMm >= finestCellMm && grid.nx * grid.ny <= mostCells;
    };
    // Each too-small opening at least this wide is opened on the grid of cellMm: one of the finer slice's openings, not
    // just gone from its too-small list (a slot through a wall too thick to cut through leaves that list and stays shut).
    const opensAll = (cellMm: number, leastWidthMm: number) => {
      const finer = sliceEnclosure(geometry, board, cellMm);
      return usual.tooSmall.filter((o) => o.widthMm >= leastWidthMm).every((o) => finer.openings.some((f) => sameOpening(o, f)));
    };
    const widths = [...new Set(usual.tooSmall.map((o) => o.widthMm))].sort((a, b) => a - b);
    for (const widthMm of widths) {
      // A throat measured on the finer grid can read a little narrower than on the usual one, so the cell shrinks a few
      // times more if the first try leaves it shut.
      let cellMm = Math.min(widthMm / MIN_OPENING_CELLS, usualCellMm * REFINE_SHRINK);
      for (let tries = 0; tries < REFINE_TRIES && affordable(cellMm); tries++, cellMm *= REFINE_SHRINK) {
        if (opensAll(cellMm, widthMm)) return cellMm;
      }
    }
    return usualCellMm;
  });
}

/** True when b is opening a read again on another grid: on the same wall, its middle within half a's width of a's. */
const sameOpening = (a: CaseOpening, b: CaseOpening) => a.wall === b.wall && Math.abs(b.centerMm - a.centerMm) <= a.widthMm / 2;

/** Openings named by wall and width for a note, those alike counted together. */
function openingsNamed(openings: CaseOpening[]): string {
  const groups = new Map<string, number>();
  for (const o of openings) {
    const words = `${SIDE_WORD[o.wall]} wall's ${o.widthMm.toFixed(1)} mm`;
    groups.set(words, (groups.get(words) ?? 0) + 1);
  }
  return [...groups].map(([words, count]) => (count === 1 ? `the ${words} opening` : `the ${words} openings (${count})`)).join(', ');
}

/**
 * The import notes on what the slice of a case left out or read on a finer grid: the openings that finer air cells
 * opened (those the slice on the board's usual cells, usual, has as too small), the openings still too narrow for the
 * slice's air cells (each named by wall and width), and side-wall openings seen off the slice (named by wall, width and
 * height).
 */
export function caseReadingNotes(slice: EnclosureSlice, usual: EnclosureSlice): string[] {
  const notes: string[] = [];
  const openedByFinerCells = slice.dMm < usual.dMm ? usual.tooSmall.filter((o) => slice.openings.some((f) => sameOpening(o, f))) : [];
  if (openedByFinerCells.length) {
    const one = openedByFinerCells.length === 1;
    notes.push(`${one ? 'An opening narrower than' : `${openedByFinerCells.length} openings narrower than`} ${MIN_OPENING_CELLS} of the usual air cells (${(MIN_OPENING_CELLS * usual.dMm).toFixed(1)} mm) ${one ? 'is' : 'are'} read on finer air cells than usual (${slice.dMm.toFixed(2)} mm, not ${usual.dMm.toFixed(2)} mm), so ${one ? 'it spans' : 'each spans'} at least ${MIN_OPENING_CELLS} cells and moves air: ${openingsNamed(openedByFinerCells)}.`);
  }
  if (slice.tooSmall.length) {
    const count = slice.tooSmall.length;
    notes.push(`${count === 1 ? 'An opening is' : `${count} openings are`} narrower than ${MIN_OPENING_CELLS} air cells (${(MIN_OPENING_CELLS * slice.dMm).toFixed(1)} mm) and too small to move air in this view, since no finer air cells it can run open ${count === 1 ? 'it' : 'them'}: ${openingsNamed(slice.tooSmall)}.`);
  }
  if (slice.offSliceOpenings.length) {
    const named = slice.offSliceOpenings.map((o) => `a ${o.widthMm.toFixed(0)} mm opening on its ${SIDE_WORD[o.wall]} wall, about ${o.lowMm.toFixed(1)} to ${o.highMm.toFixed(1)} mm over the case's floor`).join('; ');
    notes.push(`Side-wall openings outside the air layer this view reads (${slice.sliceAboveFloorMm.toFixed(1)} mm over the case's floor) were seen, but no air moves through them here: ${named}.`);
  }
  return notes;
}

/** Where the board sits in the case, in the shape's own heights (mm), as seatTheBoard reads it. */
interface BoardSeat {
  solid: boolean;
  boardTopY: number;
  lidUndersideY: number;
  /** The case's inside floor under the board. */
  floorY: number;
  /** True when the air the board sits in runs out of the case's bottom (no floor) or out of its top (no lid). */
  openBelow: boolean;
  openAbove: boolean;
  onStandoffs: boolean;
  /** True when features under the board run up to the lid with no shoulder to rest it on. */
  postsToLid: boolean;
  /** True when, with no standoffs under the board, features hang from the lid over its outline (posts or bosses). */
  postsFromLid: boolean;
  boardAboveFloorMm: number;
}

/** A grid of cells this size over the board's footprint, in board mm. */
function footprintGrid(board: BoardSize, cellMm: number): FineGrid {
  const fnx = Math.max(1, Math.floor(board.lengthMm / cellMm)), fny = Math.max(1, Math.floor(board.widthMm / cellMm));
  return { fnx, fny, dFine: cellMm, originX: (board.lengthMm - fnx * cellMm) / 2, originY: (board.widthMm - fny * cellMm) / 2 };
}

/**
 * Where the board sits in the case, read from the share of its footprint that is air at heights from the bottom to
 * the top. Solid: no height has air over the footprint. Otherwise the board sits in one run of heights with air over
 * it: the run its usual height (BENCH_FLOOR_BELOW_BOARD_MM over the bottom) falls in, else the first above that (a high
 * floor), else the last below (a case too low for it). The run's bottom is the case's floor and its top the lid's
 * underside. The board sits on the features rising from that floor under its outline (its standoffs, or the shoulders
 * of posts that run to the lid) when there are any; with none, at its usual height, kept at least
 * LOWEST_SEAT_OVER_FLOOR_MM over the floor, and lowered toward that to fit its tallest part under the lid. Under a lid
 * that is not flat, its underside is where half the footprint is still under it.
 */
function seatTheBoard(shape: PreparedShape, board: BoardSize, tallestPartMm: number, halfL: number, halfW: number): BoardSeat {
  const seat = seatUnder(shape, board, tallestPartMm, halfL, halfW, null);
  if (!seat.openAbove) return seat;
  // Over a lid that is not flat (sloped, vaulted or domed) the footprint is room air above the lid's low side, so the
  // air over it runs out of the top. When faces over the board cover most of it, that is a closed lid, and the board's
  // air is read again as the air under those faces only, so the lid's underside is found where it is. The lid closes
  // the case even where that air still reads as running to the top: lids drawn over each other leave their overlap
  // only an outline in a cross-section, so it reads as air there.
  const ceiling = ceilingOverBoard(shape, board, seat.boardTopY);
  let covered = 0;
  for (const top of ceiling) if (top > -Infinity) covered++;
  return covered >= LID_COVER_LEAST_SHARE * ceiling.length ? { ...seatUnder(shape, board, tallestPartMm, halfL, halfW, ceiling), openAbove: false } : seat;
}

/**
 * The seat as seatTheBoard reads it. With ceiling (the highest face over each footprint cell, as ceilingOverBoard
 * gives it), a cell counts as air at a height only under its ceiling, so the room air over a sloped or domed lid is
 * not taken for the case's inside.
 */
function seatUnder(shape: PreparedShape, board: BoardSize, tallestPartMm: number, halfL: number, halfW: number, ceiling: Float64Array | null): BoardSeat {
  const { minY, maxY } = shape;
  const usualTopY = minY + BENCH_FLOOR_BELOW_BOARD_MM + board.thicknessMm / 2;
  const footprint = footprintGrid(board, LID_SEARCH_CELL_MM);
  const airOverFootprint = (y: number) => {
    const { mask } = fillSection(sliceSegments(shape, y, halfL, halfW), footprint);
    let air = 0;
    for (let k = 0; k < mask.length; k++) if (!mask[k] && (!ceiling || ceiling[k] > y)) air++;
    return air >= INSIDE_AIR_LEAST_SHARE * mask.length;
  };
  /** The height between one where test holds and one where it doesn't, found by halving the step. */
  const edgeBetween = (holds: number, fails: number, test: (y: number) => boolean) => {
    for (let n = 0; n < LID_SEARCH_HALVINGS; n++) {
      const mid = (holds + fails) / 2;
      if (test(mid)) holds = mid;
      else fails = mid;
    }
    return (holds + fails) / 2;
  };
  const heights: number[] = [];
  for (let y = minY + LID_SEARCH_STEP_MM / 2; y < maxY; y += LID_SEARCH_STEP_MM) heights.push(y);
  const air = heights.map(airOverFootprint);
  const runs: Array<[number, number]> = [];
  for (let k = 0; k < heights.length; k++) {
    if (!air[k]) continue;
    if (k > 0 && air[k - 1]) runs[runs.length - 1][1] = k;
    else runs.push([k, k]);
  }
  if (!runs.length) return { solid: true, boardTopY: usualTopY, lidUndersideY: usualTopY, floorY: minY, openBelow: false, openAbove: false, onStandoffs: false, postsToLid: false, postsFromLid: false, boardAboveFloorMm: 0 };
  const [first, last] = runs.find(([a, b]) => heights[a] <= usualTopY && usualTopY <= heights[b]) ?? runs.find(([a]) => heights[a] > usualTopY) ?? runs[runs.length - 1];
  const floorY = first === 0 ? minY : edgeBetween(heights[first], heights[first - 1], airOverFootprint);
  const lidUndersideY = last === heights.length - 1 ? maxY : edgeBetween(heights[last], heights[last + 1], airOverFootprint);

  // Standoffs: wall under the board's outline, clear of its edge, from the floor up. The board rests on the top of the
  // widest step there: a locating pin (no more than PIN_WIDEST_MM across) goes through the board's hole, so once wider
  // features are found under the board, pins are left out and the seat is where the wider features end. Features
  // that run on up to the lid are posts: the board rests on their shoulder, the highest height where their wall under
  // the board drops sharply (to less than SHOULDER_SHARE of the step below), and a post with no shoulder gives no seat.
  const standoffGrid = footprintGrid(board, STANDOFF_CELL_MM);
  const wideSquaredCells = (PIN_WIDEST_MM / 2 / STANDOFF_CELL_MM + 0.5) ** 2;
  const underBoardAt = new Map<number, { any: number; wide: number }>();
  const underBoard = (y: number) => {
    const cached = underBoardAt.get(y);
    if (cached) return cached;
    const { mask } = fillSection(sliceSegments(shape, y, halfL, halfW), standoffGrid);
    const toAir = squaredDistanceToWall(Uint8Array.from(mask, (v) => 1 - v), standoffGrid.fnx, standoffGrid.fny);
    const found = { any: 0, wide: 0 };
    for (let fj = 0; fj < standoffGrid.fny; fj++) {
      const by = standoffGrid.originY + (fj + 0.5) * STANDOFF_CELL_MM;
      for (let fi = 0; fi < standoffGrid.fnx; fi++) {
        const bx = standoffGrid.originX + (fi + 0.5) * STANDOFF_CELL_MM, k = fj * standoffGrid.fnx + fi;
        if (!mask[k] || Math.min(bx, board.lengthMm - bx, by, board.widthMm - by) <= BOARD_EDGE_CLEARANCE_MM) continue;
        found.any++;
        if (toAir[k] > wideSquaredCells) found.wide++;
      }
    }
    underBoardAt.set(y, found);
    return found;
  };
  // Wider features count when they stand at least STANDOFF_LEAST_MM over the floor, so a fillet round a pin's foot
  // doesn't hide the pin.
  let probe = first;
  while (probe < last && heights[probe] - floorY < STANDOFF_LEAST_MM) probe++;
  const wideFeatures = underBoard(heights[probe]).wide > STANDOFF_NOISE_CELLS;
  const wallCells = (y: number) => (wideFeatures ? underBoard(y).wide : underBoard(y).any);
  let standoffTopY = floorY, postsToLid = false;
  const start = wideFeatures ? probe : first;
  if (wallCells(heights[start]) > STANDOFF_NOISE_CELLS) {
    let k = start + 1;
    while (k <= last && wallCells(heights[k]) > STANDOFF_NOISE_CELLS) k++;
    if (k <= last) standoffTopY = edgeBetween(heights[k], heights[k - 1], (y) => wallCells(y) <= STANDOFF_NOISE_CELLS);
    else {
      let shoulder = -1;
      for (let j = last; j > first && shoulder < 0; j--) {
        if (heights[j - 1] - floorY >= STANDOFF_LEAST_MM && wallCells(heights[j]) < SHOULDER_SHARE * wallCells(heights[j - 1])) shoulder = j;
      }
      if (shoulder < 0) postsToLid = true;
      else {
        const below = wallCells(heights[shoulder - 1]);
        standoffTopY = edgeBetween(heights[shoulder], heights[shoulder - 1], (y) => wallCells(y) < SHOULDER_SHARE * below);
      }
    }
  }
  const onStandoffs = standoffTopY - floorY >= STANDOFF_LEAST_MM;
  let boardBottomY = standoffTopY;
  if (!onStandoffs) {
    const lowestY = floorY + LOWEST_SEAT_OVER_FLOOR_MM;
    boardBottomY = Math.max(usualTopY - board.thicknessMm, lowestY);
    if (lidUndersideY - (boardBottomY + board.thicknessMm) < tallestPartMm) boardBottomY = Math.max(lowestY, lidUndersideY - tallestPartMm - board.thicknessMm);
  }
  // Posts that hang from the lid with none standing on the floor may be standoffs on a case upside down in its file.
  const postsFromLid = !onStandoffs && !postsToLid && postCellsUnderBoard(fillSection(sliceSegments(shape, heights[last], halfL, halfW), standoffGrid).mask, standoffGrid, board) > STANDOFF_NOISE_CELLS;
  return { solid: false, boardTopY: boardBottomY + board.thicknessMm, lidUndersideY, floorY, openBelow: first === 0, openAbove: last === heights.length - 1, onStandoffs, postsToLid, postsFromLid, boardAboveFloorMm: boardBottomY - floorY };
}

/**
 * The cells of wall under the board's outline, clear of its edge, that belong to post-sized pieces (each fitting in a
 * square POST_WIDEST_MM wide): posts and bosses, not a rib or a lid's curve crossing the outline.
 */
function postCellsUnderBoard(mask: Uint8Array, g: FineGrid, board: BoardSize): number {
  const under = new Uint8Array(mask.length);
  for (let j = 0; j < g.fny; j++) {
    const by = g.originY + (j + 0.5) * g.dFine;
    for (let i = 0; i < g.fnx; i++) {
      const bx = g.originX + (i + 0.5) * g.dFine, k = j * g.fnx + i;
      if (mask[k] && Math.min(bx, board.lengthMm - bx, by, board.widthMm - by) > BOARD_EDGE_CLEARANCE_MM) under[k] = 1;
    }
  }
  const seen = new Uint8Array(mask.length);
  const widestCells = POST_WIDEST_MM / g.dFine;
  let posts = 0;
  for (let k0 = 0; k0 < mask.length; k0++) {
    if (!under[k0] || seen[k0]) continue;
    let cells = 0, iMin = g.fnx, iMax = -1, jMin = g.fny, jMax = -1;
    const stack = [k0];
    seen[k0] = 1;
    while (stack.length) {
      const k = stack.pop()!;
      const i = k % g.fnx, j = (k - i) / g.fnx;
      cells++;
      iMin = Math.min(iMin, i); iMax = Math.max(iMax, i); jMin = Math.min(jMin, j); jMax = Math.max(jMax, j);
      for (const m of neighborsOf(k, g.fnx, g.fny)) if (under[m] && !seen[m]) { seen[m] = 1; stack.push(m); }
    }
    if (iMax - iMin + 1 <= widestCells && jMax - jMin + 1 <= widestCells) posts += cells;
  }
  return posts;
}

/**
 * The highest face over each cell of the board's footprint (on cells of LID_SEARCH_CELL_MM, as seatTheBoard reads the
 * footprint), of the faces wholly over the board's top face, or -Infinity where none is: a lid's faces cover all of it,
 * level, sloped or domed, and a tray's rim none of it. Read from the faces themselves, not from the solid they bound,
 * so a lid still counts where bodies that overlap there leave its cross-section only an outline (as two lids drawn over
 * each other do). Faces of either facing count, so a lid drawn as a single surface counts as well.
 */
function ceilingOverBoard(shape: PreparedShape, board: BoardSize, boardTopY: number): Float64Array {
  const { corner, triangleCorners } = shape;
  const g = footprintGrid(board, LID_SEARCH_CELL_MM);
  const ceiling = new Float64Array(g.fnx * g.fny).fill(-Infinity);
  const sinEdgeOn = Math.sin(EDGE_ON_FACE_WITHIN_RAD);
  const halfL = board.lengthMm / 2, halfW = board.widthMm / 2;
  for (let t = 0; t < triangleCorners.length / 3; t++) {
    const [a, b, c] = [triangleCorners[3 * t], triangleCorners[3 * t + 1], triangleCorners[3 * t + 2]];
    const [ah, bh, ch] = [corner[3 * a + 1], corner[3 * b + 1], corner[3 * c + 1]];
    if (Math.min(ah, bh, ch) <= boardTopY) continue;
    // Board x is scene X plus half the board's length, board y is half its width less scene Z.
    const [ax, ay, bx, by, cx, cy] = [corner[3 * a] + halfL, halfW - corner[3 * a + 2], corner[3 * b] + halfL, halfW - corner[3 * b + 2], corner[3 * c] + halfL, halfW - corner[3 * c + 2]];
    const flatArea = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const [ux, uy, uz, vx, vy, vz] = [corner[3 * b] - corner[3 * a], bh - ah, corner[3 * b + 2] - corner[3 * a + 2], corner[3 * c] - corner[3 * a], ch - ah, corner[3 * c + 2] - corner[3 * a + 2]];
    const fullArea = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    // The face's area seen from above is its own area times the cosine of its tilt, so a face within the edge-on angle
    // has less than its sine of it.
    if (fullArea === 0 || Math.abs(flatArea) <= sinEdgeOn * fullArea) continue;
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - g.originX) / g.dFine - 0.5)), i1 = Math.min(g.fnx - 1, Math.floor((Math.max(ax, bx, cx) - g.originX) / g.dFine - 0.5));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - g.originY) / g.dFine - 0.5)), j1 = Math.min(g.fny - 1, Math.floor((Math.max(ay, by, cy) - g.originY) / g.dFine - 0.5));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = g.originX + (i + 0.5) * g.dFine, py = g.originY + (j + 0.5) * g.dFine;
      // Each corner's weight is the share of the face's area seen from above that lies across from it; all three are
      // at least 0 when the cell's middle is inside the face.
      const across = (x0: number, y0: number, x1: number, y1: number) => ((x1 - x0) * (py - y0) - (y1 - y0) * (px - x0)) / flatArea;
      const wa = across(bx, by, cx, cy), wb = across(cx, cy, ax, ay), wc = across(ax, ay, bx, by);
      if (wa < 0 || wb < 0 || wc < 0) continue;
      const k = j * g.fnx + i;
      ceiling[k] = Math.max(ceiling[k], wa * ah + wb * bh + wc * ch);
    }
  }
  return ceiling;
}

/** The segments where the plane at height ySliceAsked cuts the shape's triangles, in board mm, each with its facing. */
function sliceSegments(shape: PreparedShape, ySliceAsked: number, halfL: number, halfW: number): Segment[] {
  const { corner, triangleCorners, facing, shell, minY, bandStart, bandTriangles } = shape;
  const bands = bandStart.length - 1;
  const bandOf = (y: number) => Math.min(bands - 1, Math.max(0, Math.floor((y - minY) / LID_SEARCH_STEP_MM)));
  // A plane through a corner makes a crossing count twice or not at all: nudge it off every corner it would touch.
  let ySlice = ySliceAsked;
  for (let tries = 0; tries < 8; tries++) {
    const b = bandOf(ySlice);
    let onCorner = false;
    for (let n = bandStart[b]; n < bandStart[b + 1] && !onCorner; n++) {
      const t = bandTriangles[n];
      for (let e = 0; e < 3; e++) if (Math.abs(corner[3 * triangleCorners[3 * t + e] + 1] - ySlice) < 1e-6) onCorner = true;
    }
    if (!onCorner) break;
    ySlice += 1.37e-4;
  }
  const onGrid = (v: number) => Math.round(v / SLICE_POINT_GRID_MM) * SLICE_POINT_GRID_MM;
  const segments: Segment[] = [];
  const b = bandOf(ySlice);
  const hits: number[] = [];
  for (let n = bandStart[b]; n < bandStart[b + 1]; n++) {
    const t = bandTriangles[n];
    hits.length = 0;
    for (let e = 0; e < 3; e++) {
      let p = triangleCorners[3 * t + e], q = triangleCorners[3 * t + ((e + 1) % 3)];
      // Each edge is cut from its lower-numbered corner, so the two triangles on an edge cut it at the same point.
      if (q < p) [p, q] = [q, p];
      const dp = corner[3 * p + 1] - ySlice, dq = corner[3 * q + 1] - ySlice;
      if (!((dp > 0 && dq < 0) || (dp < 0 && dq > 0))) continue;
      const u = dp / (dp - dq);
      // Scene (X, Z) to board mm: bx = X + L/2, by = -Z + W/2.
      hits.push(onGrid(corner[3 * p] + u * (corner[3 * q] - corner[3 * p]) + halfL), onGrid(-(corner[3 * p + 2] + u * (corner[3 * q + 2] - corner[3 * p + 2])) + halfW));
    }
    if (hits.length !== 4) continue;
    if (hits[0] === hits[2] && hits[1] === hits[3]) continue;
    // The triangle's normal, taken to board coordinates (scene X stays, scene Z turns into -y): its x part says
    // whether walking toward +x crosses into the solid (the normal faces -x) or out of it.
    const [, , , , uy, uz, , wy, wz] = edgeVectors(corner, triangleCorners, t);
    const normalBoardX = uy * wz - uz * wy;
    segments.push({ x0: hits[0], y0: hits[1], x1: hits[2], y1: hits[3], entersTowardPlusX: (normalBoardX < 0 ? 1 : -1) * facing[t], shell: shell[t] });
  }
  return segments;
}

/**
 * Fill the section on the fine grid by one winding sum over every shell: a point is wall where the shells it lies
 * inside, counted +1 for each that faces out and -1 for each that faces in, sum above zero. Bodies that overlap stay
 * wall (2 > 0), and a sealed cavity's inward-facing skin makes air (1 - 1 = 0). A shell whose crossings along some row
 * don't sum to zero doesn't close round a solid at this height (a single surface, or a shape with a hole in its skin):
 * it is left out of the sum and each of its segments is laid in as a wall one fine cell thick, and the result says so.
 */
function fillSection(segments: Segment[], g: FineGrid): { mask: Uint8Array; openSurfaces: boolean } {
  const mask = new Uint8Array(g.fnx * g.fny);
  // Each row's segments: the rows whose middles lie in a segment's half-open run of heights.
  const rowSpan = (s: Segment): [number, number] => [
    Math.max(0, Math.ceil((Math.min(s.y0, s.y1) - g.originY) / g.dFine - 0.5)),
    Math.min(g.fny - 1, Math.ceil((Math.max(s.y0, s.y1) - g.originY) / g.dFine - 0.5) - 1),
  ];
  const rowStart = new Int32Array(g.fny + 1);
  for (const s of segments) { const [r0, r1] = rowSpan(s); for (let r = r0; r <= r1; r++) rowStart[r + 1]++; }
  for (let r = 0; r < g.fny; r++) rowStart[r + 1] += rowStart[r];
  const rowSegments = new Int32Array(rowStart[g.fny]);
  const fillAt = rowStart.slice(0, g.fny);
  segments.forEach((s, n) => { const [r0, r1] = rowSpan(s); for (let r = r0; r <= r1; r++) rowSegments[fillAt[r]++] = n; });
  const crossingX = (s: Segment, fy: number) => s.x0 + ((fy - s.y0) / (s.y1 - s.y0)) * (s.x1 - s.x0);
  const crosses = (s: Segment, fy: number) => (s.y0 <= fy && s.y1 > fy) || (s.y1 <= fy && s.y0 > fy);

  const shellSum = new Map<number, number>();
  const openShell = new Set<number>();
  for (let fj = 0; fj < g.fny; fj++) {
    const fy = g.originY + (fj + 0.5) * g.dFine;
    shellSum.clear();
    for (let n = rowStart[fj]; n < rowStart[fj + 1]; n++) {
      const s = segments[rowSegments[n]];
      if (crosses(s, fy)) shellSum.set(s.shell, (shellSum.get(s.shell) ?? 0) + s.entersTowardPlusX);
    }
    for (const [sh, sum] of shellSum) if (sum !== 0) openShell.add(sh);
  }
  const crossings: Array<[number, number]> = [];
  for (let fj = 0; fj < g.fny; fj++) {
    const fy = g.originY + (fj + 0.5) * g.dFine;
    crossings.length = 0;
    for (let n = rowStart[fj]; n < rowStart[fj + 1]; n++) {
      const s = segments[rowSegments[n]];
      if (!openShell.has(s.shell) && crosses(s, fy)) crossings.push([crossingX(s, fy), s.entersTowardPlusX]);
    }
    crossings.sort((p, q) => p[0] - q[0]);
    let winding = 0;
    for (let m = 0; m + 1 < crossings.length; m++) {
      winding += crossings[m][1];
      if (winding <= 0) continue;
      const i0 = Math.max(0, Math.ceil((crossings[m][0] - g.originX) / g.dFine - 0.5));
      const i1 = Math.min(g.fnx - 1, Math.floor((crossings[m + 1][0] - g.originX) / g.dFine - 0.5));
      for (let fi = i0; fi <= i1; fi++) mask[fj * g.fnx + fi] = 1;
    }
  }
  let openSurfaces = false;
  for (const s of segments) {
    if (!openShell.has(s.shell)) continue;
    openSurfaces = true;
    const steps = Math.max(1, Math.ceil(Math.hypot(s.x1 - s.x0, s.y1 - s.y0) / (g.dFine * 0.5)));
    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      const fi = Math.floor((s.x0 + u * (s.x1 - s.x0) - g.originX) / g.dFine);
      const fj = Math.floor((s.y0 + u * (s.y1 - s.y0) - g.originY) / g.dFine);
      if (fi >= 0 && fi < g.fnx && fj >= 0 && fj < g.fny) mask[fj * g.fnx + fi] = 1;
    }
  }
  return { mask, openSurfaces };
}

/** Cells reached through air from the seeds (4 neighbors, or 8 when diagonal is set). */
function floodFrom(wall: Uint8Array, nx: number, ny: number, seeds: Iterable<number>, diagonal: boolean): Uint8Array {
  const reached = new Uint8Array(nx * ny);
  const stack: number[] = [];
  const seed = (k: number) => { if (!wall[k] && !reached[k]) { reached[k] = 1; stack.push(k); } };
  for (const k of seeds) seed(k);
  while (stack.length) for (const m of neighborsOf(stack.pop()!, nx, ny, diagonal)) seed(m);
  return reached;
}

/** The cells on the grid's border. */
function borderCells(nx: number, ny: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < nx * ny; k++) {
    const i = k % nx, j = (k - i) / nx;
    if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) out.push(k);
  }
  return out;
}

/** Air cells reached from the grid's border through air (4 neighbors, or 8 when diagonal is set). */
const floodFromBorder = (wall: Uint8Array, nx: number, ny: number, diagonal: boolean) => floodFrom(wall, nx, ny, borderCells(nx, ny), diagonal);

/** The neighbors of cell k that are on an nx by ny grid: the four beside it, and the four across its corners when diagonal is set. */
function neighborsOf(k: number, nx: number, ny: number, diagonal = false): number[] {
  const i = k % nx, j = (k - i) / nx, out: number[] = [];
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    if ((di === 0 && dj === 0) || (!diagonal && di !== 0 && dj !== 0)) continue;
    const ii = i + di, jj = j + dj;
    if (ii >= 0 && jj >= 0 && ii < nx && jj < ny) out.push(jj * nx + ii);
  }
  return out;
}

const INSIDE = 1, OUTSIDE = 2;

/**
 * The air round the board (from insideSeeds) and the room's air (from the grid's border) grown toward each other
 * through the air, widest first (by distance to the nearest wall), the way water fills two basins: they meet where the
 * air between them is narrowest. Each air cell ends labeled INSIDE or OUTSIDE (0 for wall or air neither reaches).
 * room is each cell's squared distance to the nearest wall, in cells squared.
 */
function growTwoBasins(wall: Uint8Array, nx: number, ny: number, insideSeeds: number[], diagonal: boolean): { label: Uint8Array; room: Float64Array } {
  const room = squaredDistanceToWall(wall, nx, ny);
  const label = new Uint8Array(nx * ny);
  const queue = new WidestFirst(nx * ny, room);
  for (const k of insideSeeds) { label[k] = INSIDE; queue.push(k); }
  for (const k of borderCells(nx, ny)) if (!wall[k] && !label[k]) { label[k] = OUTSIDE; queue.push(k); }
  while (queue.size) {
    const k = queue.pop();
    for (const m of neighborsOf(k, nx, ny, diagonal)) {
      if (wall[m] || label[m]) continue;
      label[m] = label[k];
      queue.push(m);
    }
  }
  return { label, room };
}

/**
 * The openings on the fine mask. The air round the board and the room's air (the grid's border) grow toward each
 * other through the air, widest first (by distance to the nearest wall), the way water fills two basins: they meet
 * where the air between them is narrowest, which is each opening's throat. Each place they meet is one opening. A wall
 * inside the board's outline (a lid boss, a rib) is an obstacle the air goes round; but when the case's walls part the
 * air over the board and a part other than the main one meets the room by its own way out, the board doesn't sit
 * inside one space of the case, and no openings are read.
 */
function findThroats(fineWall: Uint8Array, g: FineGrid, board: BoardSize, caseBox: CaseBox): { insideAir: InsideAir; throats: Throat[] } {
  const { fnx, fny, dFine, originX, originY } = g;
  const n = fnx * fny;
  // The air round the board: the fine cells of air over the board's footprint.
  const seeds: number[] = [];
  for (let fj = 0; fj < fny; fj++) {
    const y = originY + (fj + 0.5) * dFine;
    if (y < 0 || y > board.widthMm) continue;
    for (let fi = 0; fi < fnx; fi++) {
      const x = originX + (fi + 0.5) * dFine;
      if (x >= 0 && x <= board.lengthMm && !fineWall[fj * fnx + fi]) seeds.push(fj * fnx + fi);
    }
  }
  const throats: Throat[] = [];
  if (!fineWall.some((v) => v === 1)) return { insideAir: 'no_walls', throats };
  const fromRoom = floodFromBorder(fineWall, fnx, fny, false);
  if (!seeds.some((k) => fromRoom[k])) return { insideAir: 'yes', throats };

  const { label, room } = growTwoBasins(fineWall, fnx, fny, seeds, false);

  // The inside edge of every place the two meet, and which way the room lies from each of its cells.
  const outX = new Int8Array(n), outY = new Int8Array(n), isCut = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    if (label[k] !== INSIDE) continue;
    const i = k % fnx, j = (k - i) / fnx;
    if (i > 0 && label[k - 1] === OUTSIDE) { outX[k] -= 1; isCut[k] = 1; }
    if (i < fnx - 1 && label[k + 1] === OUTSIDE) { outX[k] += 1; isCut[k] = 1; }
    if (j > 0 && label[k - fnx] === OUTSIDE) { outY[k] -= 1; isCut[k] = 1; }
    if (j < fny - 1 && label[k + fnx] === OUTSIDE) { outY[k] += 1; isCut[k] = 1; }
  }

  // The parts of the board's air, joined through the inside air: one main part (the most of it), and any other that
  // meets the room by its own way out means the walls part the board's air there (an L-shaped case's wing, a wall
  // across the case). A part with no way out is a sealed pocket (a screw hole in a boss), dead air that moves nothing.
  const part = new Int32Array(n);
  const parts: Array<{ seeds: number; meetsRoom: boolean }> = [];
  const isSeed = new Uint8Array(n);
  for (const k of seeds) isSeed[k] = 1;
  for (const k0 of seeds) {
    if (part[k0]) continue;
    const id = parts.length + 1;
    const found = { seeds: 0, meetsRoom: false };
    parts.push(found);
    part[k0] = id;
    const stack = [k0];
    while (stack.length) {
      const k = stack.pop()!;
      if (isSeed[k]) found.seeds++;
      if (isCut[k]) found.meetsRoom = true;
      for (const m of neighborsOf(k, fnx, fny)) if (label[m] === INSIDE && !part[m]) { part[m] = id; stack.push(m); }
    }
  }
  const main = parts.reduce((best, p) => (p.seeds > best.seeds ? p : best), parts[0]);
  if (parts.some((p) => p !== main && p.meetsRoom && p.seeds >= SPLIT_LEAST_FINE_CELLS)) return { insideAir: 'crosses_board', throats };

  const seen = new Uint8Array(n);
  for (let k0 = 0; k0 < n; k0++) {
    if (!isCut[k0] || seen[k0]) continue;
    const cut: number[] = [];
    const stack = [k0];
    seen[k0] = 1;
    while (stack.length) {
      const k = stack.pop()!;
      cut.push(k);
      for (const m of neighborsOf(k, fnx, fny, true)) if (isCut[m] && !seen[m]) { seen[m] = 1; stack.push(m); }
    }
    throats.push(throatOf(cut, outX, outY, room, g));
  }
  return { insideAir: 'yes', throats: mergeThroatsOfOneGap(throats, fineWall, label, g, caseBox) };
}

/** The wall line some throats share: the fine line along their wall, and the case's run along it, as fine indices. */
interface WallLine {
  alongX: boolean;
  across: number;
  alongLo: number;
  alongHi: number;
}

/**
 * The line through the wall itself that these throats on one wall share: among the fine lines along the wall that
 * every one of them spans (its cut cells and the room's cells beside them), the one with the most wall along the case's
 * run. Null when the throats span no line in common.
 */
function sharedWallLine(parts: Throat[], fineWall: Uint8Array, label: Uint8Array, g: FineGrid, caseBox: CaseBox): WallLine | null {
  const { fnx, fny, dFine, originX, originY } = g;
  const alongX = parts[0].wall === 'yMin' || parts[0].wall === 'yMax';
  const acrossOf = (k: number) => (alongX ? Math.floor(k / fnx) : k % fnx);
  let lo = -Infinity, hi = Infinity;
  for (const t of parts) {
    let tLo = Infinity, tHi = -Infinity;
    for (const k of t.cut) {
      for (const m of [k, ...neighborsOf(k, fnx, fny).filter((m) => label[m] === OUTSIDE)]) {
        tLo = Math.min(tLo, acrossOf(m));
        tHi = Math.max(tHi, acrossOf(m));
      }
    }
    lo = Math.max(lo, tLo);
    hi = Math.min(hi, tHi);
  }
  if (lo > hi) return null;
  const alongLo = Math.max(0, Math.ceil(((alongX ? caseBox.xMin : caseBox.yMin) - (alongX ? originX : originY)) / dFine - 0.5));
  const alongHi = Math.min((alongX ? fnx : fny) - 1, Math.floor(((alongX ? caseBox.xMax : caseBox.yMax) - (alongX ? originX : originY)) / dFine - 0.5));
  let across = lo, mostWall = -1;
  for (let line = lo; line <= hi; line++) {
    let wallCells = 0;
    for (let along = alongLo; along <= alongHi; along++) if (fineWall[alongX ? line * fnx + along : along * fnx + line]) wallCells++;
    if (wallCells > mostWall) { mostWall = wallCells; across = line; }
  }
  return { alongX, across, alongLo, alongHi };
}

/** A throat's run along the wall, as fine indices. */
function alongRun(t: Throat, alongX: boolean, fnx: number): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const k of t.cut) {
    const along = alongX ? k % fnx : Math.floor(k / fnx);
    lo = Math.min(lo, along);
    hi = Math.max(hi, along);
  }
  return [lo, hi];
}

/**
 * Throats that are one gap in the case's wall, merged into one opening measured across that gap. A screw boss or a
 * rib just inside a vent splits the air into narrow throats beside it, but the fan or the room meets the vent itself:
 * two throats on one wall are one gap when, on the line through the wall they share, every cell between them is the
 * room's air (no wall at all). Separate vents, and each slot of a grille, have wall between them on that line (the
 * wall round a round case, the slats of a grille), so they stay their own openings.
 */
function mergeThroatsOfOneGap(throats: Throat[], fineWall: Uint8Array, label: Uint8Array, g: FineGrid, caseBox: CaseBox): Throat[] {
  if (throats.length < 2) return throats;
  const { fnx } = g;
  const at = (line: WallLine, along: number) => (line.alongX ? line.across * fnx + along : along * fnx + line.across);
  /** True when the line holds only the room's air between the two throats' runs along it. */
  const onlyGapBetween = (line: WallLine, a: Throat, b: Throat) => {
    const [aLo, aHi] = alongRun(a, line.alongX, fnx), [bLo, bHi] = alongRun(b, line.alongX, fnx);
    const [from, to] = aHi < bLo ? [aHi + 1, bLo - 1] : [bHi + 1, aLo - 1];
    for (let along = from; along <= to; along++) if (fineWall[at(line, along)] || label[at(line, along)] !== OUTSIDE) return false;
    return true;
  };
  const group = throats.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  for (let a = 0; a < throats.length; a++) for (let b = a + 1; b < throats.length; b++) {
    if (throats[a].wall !== throats[b].wall) continue;
    const line = sharedWallLine([throats[a], throats[b]], fineWall, label, g, caseBox);
    if (line && onlyGapBetween(line, throats[a], throats[b])) group[root(a)] = root(b);
  }
  const members = new Map<number, Throat[]>();
  throats.forEach((t, i) => members.set(root(i), [...(members.get(root(i)) ?? []), t]));
  const out: Throat[] = [];
  for (const parts of members.values()) {
    const line = parts.length > 1 ? sharedWallLine(parts, fineWall, label, g, caseBox) : null;
    if (!line) { out.push(...parts); continue; }
    out.push(gapAcross(parts, line, fineWall, g));
  }
  return out;
}

/**
 * Throats of one gap as one opening: the gap is the run of air on the wall line from the first throat to the last,
 * out to the wall at each end (the vent's sides). Its middle (where a fan on it stands) is the middle of that run, on the
 * wall line: the throats beside a boss sit off to its sides and inside the wall, so their own middles are not the gap's.
 */
function gapAcross(parts: Throat[], line: WallLine, fineWall: Uint8Array, g: FineGrid): Throat {
  const { fnx, dFine, originX, originY } = g;
  const at = (along: number) => (line.alongX ? line.across * fnx + along : along * fnx + line.across);
  let lo = Infinity, hi = -Infinity;
  for (const t of parts) {
    const [tLo, tHi] = alongRun(t, line.alongX, fnx);
    lo = Math.min(lo, tLo);
    hi = Math.max(hi, tHi);
  }
  while (lo > line.alongLo && !fineWall[at(lo - 1)]) lo--;
  while (hi < line.alongHi && !fineWall[at(hi + 1)]) hi++;
  const centerMm = (line.alongX ? originX : originY) + ((lo + hi) / 2 + 0.5) * dFine;
  const acrossMm = (line.alongX ? originY : originX) + (line.across + 0.5) * dFine;
  return {
    wall: parts[0].wall,
    centerMm,
    widthMm: (hi - lo + 1) * dFine,
    xMm: line.alongX ? centerMm : acrossMm,
    yMm: line.alongX ? acrossMm : centerMm,
    cut: parts.flatMap((t) => t.cut),
  };
}

/** An opening's wall (the way the room lies from it), its place along that wall, its middle and its width. */
function throatOf(cut: number[], outX: Int8Array, outY: Int8Array, room: Float64Array, g: FineGrid): Throat {
  const { fnx, dFine, originX, originY } = g;
  let sumOutX = 0, sumOutY = 0;
  for (const k of cut) { sumOutX += outX[k]; sumOutY += outY[k]; }
  const wall: CaseWall = Math.abs(sumOutX) >= Math.abs(sumOutY) ? (sumOutX < 0 ? 'xMin' : 'xMax') : (sumOutY < 0 ? 'yMin' : 'yMax');
  const alongX = wall === 'yMin' || wall === 'yMax';
  let alongLo = Infinity, alongHi = -Infinity, sumX = 0, sumY = 0, widestSquared = 0;
  for (const k of cut) {
    const i = k % fnx, j = (k - i) / fnx;
    const x = originX + (i + 0.5) * dFine, y = originY + (j + 0.5) * dFine;
    sumX += x; sumY += y;
    const along = alongX ? x : y;
    alongLo = Math.min(alongLo, along - dFine / 2);
    alongHi = Math.max(alongHi, along + dFine / 2);
    widestSquared = Math.max(widestSquared, room[k]);
  }
  // Across a straight slot the cut's run along the wall is its width; across a corner the run along either wall is
  // shorter than the throat, whose width is twice the room at its middle (less the cell the distance is measured from).
  const widthMm = Math.max(alongHi - alongLo, (2 * Math.sqrt(widestSquared) - 1) * dFine);
  return { wall, centerMm: (alongLo + alongHi) / 2, widthMm, xMm: sumX / cut.length, yMm: sumY / cut.length, cut };
}

/**
 * The fine mask on the air grid, watertight: a cell is wall if at least half of it is wall, or if a thin wall runs
 * right across it (wall in every fine row, or in every fine column), so a wall thinner than a cell never leaks.
 */
function watertightAirGrid(fineWall: Uint8Array, nx: number, ny: number, sub: number): Uint8Array {
  const fnx = nx * sub;
  const wall = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let solidCount = 0, allRowsHaveSolid = true, allColsHaveSolid = true;
      for (let sj = 0; sj < sub; sj++) {
        let rowHit = false;
        for (let si = 0; si < sub; si++) if (fineWall[(j * sub + sj) * fnx + i * sub + si]) { solidCount++; rowHit = true; }
        if (!rowHit) allRowsHaveSolid = false;
      }
      for (let si = 0; si < sub && allColsHaveSolid; si++) {
        let colHit = false;
        for (let sj = 0; sj < sub && !colHit; sj++) if (fineWall[(j * sub + sj) * fnx + i * sub + si]) colHit = true;
        if (!colHit) allColsHaveSolid = false;
      }
      if (solidCount * 2 >= sub * sub || allRowsHaveSolid || allColsHaveSolid) wall[j * nx + i] = 1;
    }
  }
  return wall;
}

/**
 * Open an opening's throat on the air grid: along the wall, each air cell that the throat covers at least half way
 * is opened, with the cells through the wall's thickness on either side of it, out to the air beyond. A cell the fine
 * mask holds as mostly wall is never opened: it is the case's wall itself (a grille's slat), not the gap, so that
 * cell along the wall stays shut. Returns the cells in the throat's line, one per cell along the wall, and how many
 * cells were left shut because the wall there is thicker than THICKEST_WALL_MM (the cut stops there rather than run on
 * through the case).
 */
function openThroatOnAirGrid(t: Throat, wall: Uint8Array, fineWall: Uint8Array, g: FineGrid, nx: number, sub: number, dMm: number): { cells: number[]; tooThickCells: number } {
  const alongX = t.wall === 'yMin' || t.wall === 'yMax';
  const [inwardX, inwardY] = INWARD[t.wall];
  const inwardStep = inwardX + inwardY * nx;
  const originAlong = alongX ? g.originX : g.originY;
  // The line of the throat across the wall, per air cell along the wall: where most of its fine cells fall.
  const across = new Map<number, Map<number, number>>();
  for (const k of t.cut) {
    const fi = k % g.fnx, fj = (k - fi) / g.fnx;
    const ca = Math.floor((alongX ? fi : fj) / sub), cn = Math.floor((alongX ? fj : fi) / sub);
    const votes = across.get(ca) ?? new Map<number, number>();
    votes.set(cn, (votes.get(cn) ?? 0) + 1);
    across.set(ca, votes);
  }
  const lo = t.centerMm - t.widthMm / 2, hi = t.centerMm + t.widthMm / 2;
  const mostSteps = Math.ceil(THICKEST_WALL_MM / dMm);
  const cells: number[] = [];
  let tooThickCells = 0;
  for (const [ca, votes] of [...across].sort((p, q) => p[0] - q[0])) {
    const c0 = originAlong + ca * dMm;
    if (Math.min(hi, c0 + dMm) - Math.max(lo, c0) < dMm / 2) continue;
    const cn = [...votes].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0][0];
    const k = alongX ? cn * nx + ca : ca * nx + cn;
    const opened: number[] = [k];
    let reachedBothSides = true;
    for (const step of [inwardStep, -inwardStep]) {
      let m = k + step, n = 0;
      while (n < mostSteps && wall[m]) { opened.push(m); m += step; n++; }
      if (wall[m]) reachedBothSides = false;
    }
    if (!reachedBothSides) { tooThickCells++; continue; }
    if (opened.some((m) => mostlyWallOnFineMask(m, fineWall, g, nx, sub))) continue;
    for (const m of opened) wall[m] = 0;
    cells.push(k);
  }
  return { cells, tooThickCells };
}

/** True when more than half of air cell k's fine cells are wall. */
function mostlyWallOnFineMask(k: number, fineWall: Uint8Array, g: FineGrid, nx: number, sub: number): boolean {
  const i = k % nx, j = (k - i) / nx;
  let wallCells = 0;
  for (let sj = 0; sj < sub; sj++) for (let si = 0; si < sub; si++) wallCells += fineWall[(j * sub + sj) * g.fnx + i * sub + si];
  return 2 * wallCells > sub * sub;
}

/**
 * Seal every passage between the air round the board and the room on the air grid but the listed openings: the
 * grid's corners and thin, slanted walls can leave a gap the fine mask doesn't have, and an opening too small to keep
 * must not leak. The air solve streams diagonally too, so passages are traced with 8 neighbors. With the listed
 * openings shut for the trace, any air still joining inside to outside is a leak: the inside edge of the place the two
 * meet (grown widest first, as on the fine mask) becomes wall, which parts them.
 */
function sealUnlistedPassages(wall: Uint8Array, nx: number, ny: number, originX: number, originY: number, dMm: number, board: BoardSize, openings: SlicedOpening[]): void {
  const shut = wall.slice();
  for (const o of openings) for (const k of o.cells) shut[k] = 1;
  const inside: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = originX + (i + 0.5) * dMm, y = originY + (j + 0.5) * dMm, k = j * nx + i;
    if (x >= 0 && x <= board.lengthMm && y >= 0 && y <= board.widthMm && !shut[k]) inside.push(k);
  }
  const fromRoom = floodFromBorder(shut, nx, ny, true);
  if (!inside.some((k) => fromRoom[k])) return;
  const { label } = growTwoBasins(shut, nx, ny, inside, true);
  for (let k = 0; k < nx * ny; k++) if (label[k] === INSIDE && neighborsOf(k, nx, ny, true).some((m) => label[m] === OUTSIDE)) wall[k] = 1;
}

/**
 * Squared distance from each cell to the nearest wall cell, in cells squared (Felzenszwalb and Huttenlocher's exact
 * transform, a column pass then a row pass). Wall cells are 0.
 */
function squaredDistanceToWall(wall: Uint8Array, nx: number, ny: number): Float64Array {
  const FAR = 1e20;
  const d = new Float64Array(nx * ny);
  for (let k = 0; k < d.length; k++) d[k] = wall[k] ? 0 : FAR;
  const longest = Math.max(nx, ny);
  const f = new Float64Array(longest), out = new Float64Array(longest), z = new Float64Array(longest + 1);
  const v = new Int32Array(longest);
  const pass = (count: number) => {
    let kk = 0;
    v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < count; q++) {
      let s = ((f[q] + q * q) - (f[v[kk]] + v[kk] * v[kk])) / (2 * q - 2 * v[kk]);
      while (s <= z[kk]) { kk--; s = ((f[q] + q * q) - (f[v[kk]] + v[kk] * v[kk])) / (2 * q - 2 * v[kk]); }
      kk++; v[kk] = q; z[kk] = s; z[kk + 1] = Infinity;
    }
    kk = 0;
    for (let q = 0; q < count; q++) {
      while (z[kk + 1] < q) kk++;
      out[q] = (q - v[kk]) * (q - v[kk]) + f[v[kk]];
    }
  };
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) f[j] = d[j * nx + i];
    pass(ny);
    for (let j = 0; j < ny; j++) d[j * nx + i] = out[j];
  }
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) f[i] = d[j * nx + i];
    pass(nx);
    for (let i = 0; i < nx; i++) d[j * nx + i] = out[i];
  }
  return d;
}

/** A queue of cells that hands back the one with the most room first, and the earliest pushed among equals. */
class WidestFirst {
  private cells: Int32Array;
  private order: Int32Array;
  private pushed = 0;
  size = 0;
  constructor(capacity: number, private room: Float64Array) {
    this.cells = new Int32Array(capacity);
    this.order = new Int32Array(capacity);
  }
  private before(a: number, b: number): boolean {
    const ra = this.room[this.cells[a]], rb = this.room[this.cells[b]];
    return ra > rb || (ra === rb && this.order[a] < this.order[b]);
  }
  private swap(a: number, b: number): void {
    const c = this.cells[a]; this.cells[a] = this.cells[b]; this.cells[b] = c;
    const o = this.order[a]; this.order[a] = this.order[b]; this.order[b] = o;
  }
  push(k: number): void {
    let at = this.size++;
    this.cells[at] = k;
    this.order[at] = this.pushed++;
    while (at > 0) {
      const up = (at - 1) >> 1;
      if (!this.before(at, up)) break;
      this.swap(at, up);
      at = up;
    }
  }
  pop(): number {
    const top = this.cells[0];
    this.size--;
    if (this.size > 0) {
      this.cells[0] = this.cells[this.size];
      this.order[0] = this.order[this.size];
      let at = 0;
      for (;;) {
        const l = 2 * at + 1, r = l + 1;
        let best = at;
        if (l < this.size && this.before(l, best)) best = l;
        if (r < this.size && this.before(r, best)) best = r;
        if (best === at) break;
        this.swap(at, best);
        at = best;
      }
    }
    return top;
  }
}
