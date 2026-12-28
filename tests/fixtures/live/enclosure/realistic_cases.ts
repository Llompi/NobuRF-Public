/**
 * Case meshes built the way CAD exports them, for the Live 0.3.1 fix tests (from round 3 on): each case is one
 * watertight solid (or one solid with a sealed cavity), not a stack of separate boxes. A solid is a set of cells on a
 * structured grid (straight, or round about the vertical axis), and its mesh is the boundary between solid and empty
 * cells, every face facing out of the solid. Faces meet corner to corner, so the mesh has no T-junctions unless a case adds them on
 * purpose. Files are z-up ASCII STL in mm, centered on the demo board (90 × 56 mm): file x = board x − 45,
 * file y = board y − 28. Not frozen: the tests read what each case should give from its `expected`. From fix round 6,
 * caseAround builds the same kind of case round a board of any size, and threeMfFile writes cases as 3MF (with
 * TinyDomParser standing in for the browser's DOMParser in node). From fix round 7, withLidRaised gives a case a
 * sloped, vaulted or domed lid.
 */

import { strToU8, zipSync } from 'fflate';

export type Point = [number, number, number];
export type Triangle = [Point, Point, Point];
export type Quad = [Point, Point, Point, Point];
export type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';

/** What a case should read as on the demo board. */
export interface ExpectedReading {
  surroundings: 'own_case' | 'open_air' | 'starter_box';
  /** The walls of its side-wall openings, in the order caseOpenings gives them (by wall, then along it). */
  openingWalls: Wall[];
  /** Each opening's width, mm, in the same order, read within an air cell (2 mm on the demo board). */
  openingWidthsMm: number[];
  boardSeat: 'standoffs' | 'assumed';
}

export interface RealisticCase {
  name: string;
  triangles: Triangle[];
  expected: ExpectedReading;
}

/**
 * The boundary of a solid made of cells on a structured grid, as outward-facing quads. node(i, j, k) is the grid's
 * corner (i, j, k); cell (i, j, k) spans corners i..i+1, j..j+1, k..k+1. With wrapJ the grid closes round on j (a
 * round case's sectors), and a degenerate first ring (every corner (0, j, k) the same point) has no inner face.
 */
function boundaryQuads(counts: [number, number, number], node: (i: number, j: number, k: number) => Point, solid: (i: number, j: number, k: number) => boolean, wrapJ = false): Quad[] {
  const [ni, nj, nk] = counts;
  const centre = (i: number, j: number, k: number): Point => {
    let x = 0, y = 0, z = 0;
    for (const di of [0, 1]) for (const dj of [0, 1]) for (const dk of [0, 1]) {
      const [px, py, pz] = node(i + di, (j + dj) % (wrapJ ? nj : Infinity), k + dk);
      x += px / 8; y += py / 8; z += pz / 8;
    }
    return [x, y, z];
  };
  const inGrid = (i: number, j: number, k: number) => i >= 0 && i < ni && k >= 0 && k < nk && (wrapJ || (j >= 0 && j < nj));
  const isSolid = (i: number, j: number, k: number) => inGrid(i, j, k) && solid(i, ((j % nj) + nj) % nj, k);
  const quads: Quad[] = [];
  for (let i = 0; i < ni; i++) for (let j = 0; j < nj; j++) for (let k = 0; k < nk; k++) {
    if (!solid(i, j, k)) continue;
    const jn = (v: number) => (wrapJ ? v % nj : v);
    const faces: Array<{ toward: [number, number, number]; corners: Point[] }> = [
      { toward: [i + 1, j, k], corners: [node(i + 1, j, k), node(i + 1, jn(j + 1), k), node(i + 1, jn(j + 1), k + 1), node(i + 1, j, k + 1)] },
      { toward: [i - 1, j, k], corners: [node(i, j, k), node(i, j, k + 1), node(i, jn(j + 1), k + 1), node(i, jn(j + 1), k)] },
      { toward: [i, j + 1, k], corners: [node(i, jn(j + 1), k), node(i, jn(j + 1), k + 1), node(i + 1, jn(j + 1), k + 1), node(i + 1, jn(j + 1), k)] },
      { toward: [i, j - 1, k], corners: [node(i, j, k), node(i + 1, j, k), node(i + 1, j, k + 1), node(i, j, k + 1)] },
      { toward: [i, j, k + 1], corners: [node(i, j, k + 1), node(i + 1, j, k + 1), node(i + 1, jn(j + 1), k + 1), node(i, jn(j + 1), k + 1)] },
      { toward: [i, j, k - 1], corners: [node(i, j, k), node(i, jn(j + 1), k), node(i + 1, jn(j + 1), k), node(i + 1, j, k)] },
    ];
    const here = centre(i, j, k);
    for (const { toward: [ti, tj, tk], corners } of faces) {
      if (isSolid(ti, tj, tk)) continue;
      // A round grid's first ring meets at the axis: its inner face is a line, not a face.
      if (ti < 0 && wrapJ) continue;
      const [a, b, c, d] = corners as Quad;
      // Face it away from this cell: compare its normal with the way out of the cell through it.
      const mid: Point = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2];
      const n = cross(sub(b, a), sub(c, a));
      const nAlt = cross(sub(c, a), sub(d, a));
      const normal: Point = [n[0] + nAlt[0], n[1] + nAlt[1], n[2] + nAlt[2]];
      const out = sub(mid, here);
      quads.push(normal[0] * out[0] + normal[1] * out[1] + normal[2] * out[2] >= 0 ? [a, b, c, d] : [a, d, c, b]);
    }
  }
  return quads;
}

const sub = (p: Point, q: Point): Point => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const cross = (p: Point, q: Point): Point => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const samePoint = (p: Point, q: Point) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];

/** A quad as two triangles, dropping one that has no area (a round grid's quads at the axis). */
export function trianglesOf(quads: Quad[]): Triangle[] {
  const out: Triangle[] = [];
  for (const [a, b, c, d] of quads) {
    for (const t of [[a, b, c], [a, c, d]] as Triangle[]) if (!samePoint(t[0], t[1]) && !samePoint(t[1], t[2]) && !samePoint(t[2], t[0])) out.push(t);
  }
  return out;
}

/** A solid of axis-aligned cells: the grid's lines in x, y and z, and whether the cell round a point is solid. */
export function boxyQuads(xs: number[], ys: number[], zs: number[], solidAt: (x: number, y: number, z: number) => boolean): Quad[] {
  const sorted = (v: number[]) => [...new Set(v)].sort((a, b) => a - b);
  const [gx, gy, gz] = [sorted(xs), sorted(ys), sorted(zs)];
  return boundaryQuads([gx.length - 1, gy.length - 1, gz.length - 1], (i, j, k) => [gx[i], gy[j], gz[k]],
    (i, j, k) => solidAt((gx[i] + gx[i + 1]) / 2, (gy[j] + gy[j + 1]) / 2, (gz[k] + gz[k + 1]) / 2));
}

const within = (v: number, lo: number, hi: number) => v > lo && v < hi;

/** A shelled box case: outside ±ox × ±oy × 0..h, walls, floor and lid t thick, as the solid the grid lines describe. */
interface Shelled { ox: number; oy: number; h: number; t: number }
const DEMO_SHELL: Shelled = { ox: 53, oy: 36, h: 18.5, t: 2 };
/** The middle of the board's height in the demo box (8.5 mm over the bottom), where vents are cut. */
const VENT_Z: [number, number] = [5, 15];

/** True inside the shell's material (not in its cavity, and inside its outside). */
const inShell = ({ ox, oy, h, t }: Shelled, x: number, y: number, z: number) =>
  within(x, -ox, ox) && within(y, -oy, oy) && within(z, 0, h) && !(within(x, -ox + t, ox - t) && within(y, -oy + t, oy - t) && within(z, t, h - t));
const shellLines = ({ ox, oy, h, t }: Shelled) => ({ xs: [-ox, -ox + t, ox - t, ox], ys: [-oy, -oy + t, oy - t, oy], zs: [0, t, h - t, h] });

/** The shelled demo box with a 20 mm vent through each end wall at board height (or sealed). */
function demoBoxQuads(vented: boolean, extraSolid?: (x: number, y: number, z: number) => boolean, extraLines: { xs?: number[]; ys?: number[]; zs?: number[] } = {}): Quad[] {
  const lines = shellLines(DEMO_SHELL);
  const vent = (x: number, y: number, z: number) => vented && Math.abs(x) > DEMO_SHELL.ox - DEMO_SHELL.t && within(y, -10, 10) && within(z, ...VENT_Z);
  return boxyQuads([...lines.xs, ...(extraLines.xs ?? [])], [...lines.ys, -10, 10, ...(extraLines.ys ?? [])], [...lines.zs, ...VENT_Z, ...(extraLines.zs ?? [])],
    (x, y, z) => (inShell(DEMO_SHELL, x, y, z) && !vent(x, y, z)) || (!!extraSolid && extraSolid(x, y, z)));
}

/** One sealed hollow box as one solid with a cavity: its outside shell faces out, its cavity's shell faces in. */
export const sealedShelledBox = (): Triangle[] => trianglesOf(demoBoxQuads(false));

/** The same solid with a 20 mm vent through each end wall: one shell, outside and cavity joined through the vents. */
export const ventedShelledBox = (): Triangle[] => trianglesOf(demoBoxQuads(true));

/**
 * A round case: a 48-sided cylinder 120 mm across, walls 2 mm, floor and lid 2 mm, as one solid, with vents through
 * its wall at board height centered at these angles (degrees from +x), each two sectors (about 15 mm) wide.
 */
export function roundCase(ventAnglesDeg: number[]): Triangle[] {
  const sectors = 48, step = 360 / sectors, radii = [0, 58, 60], zs = [0, 2, ...VENT_Z, 16.5, 18.5];
  const angleOf = (j: number) => ((j * step - step) * Math.PI) / 180;
  // Sector j spans (j - 1)·step to j·step, so a vent at angle a takes the two sectors whose middles lie within a step of a.
  const apartDeg = (p: number, q: number) => Math.abs(((((p - q) % 360) + 540) % 360) - 180);
  const inVent = (j: number) => ventAnglesDeg.some((a) => apartDeg(j * step - step / 2, a) < step);
  const solid = (i: number, j: number, k: number) => k === 0 || k === zs.length - 2 || (i === 1 && !(k === 2 && inVent(j)));
  return trianglesOf(boundaryQuads([radii.length - 1, sectors, zs.length - 1],
    (i, j, k) => [radii[i] * Math.cos(angleOf(j)), radii[i] * Math.sin(angleOf(j)), zs[k]], solid, true));
}

/**
 * A recessed grille: the left wall 4 mm thick, with a 30 mm wide, 2 mm deep recess in its outside face and three
 * 4 mm slots through the rest of it at the back of the recess (7 mm slats between), as one solid. The right wall has
 * a plain 20 mm vent.
 */
export function recessedGrille(): Triangle[] {
  const ox0 = -55, ox1 = 53, oy = 36, h = 18.5, t = 2;
  const slots: Array<[number, number]> = [[-13, -9], [-2, 2], [9, 13]];
  const solidAt = (x: number, y: number, z: number) => {
    if (!(within(x, ox0, ox1) && within(y, -oy, oy) && within(z, 0, h))) return false;
    const cavity = within(x, -51, ox1 - t) && within(y, -oy + t, oy - t) && within(z, t, h - t);
    const recess = within(x, ox0, -53) && within(y, -15, 15) && within(z, 3, 15.5);
    const slot = within(x, -53, -51) && slots.some(([a, b]) => within(y, a, b)) && within(z, 4, 15);
    const vent = x > ox1 - t && within(y, -10, 10) && within(z, ...VENT_Z);
    return !(cavity || recess || slot || vent);
  };
  return trianglesOf(boxyQuads([ox0, -53, -51, ox1 - t, ox1], [-oy, -oy + t, -15, -10, 10, 15, oy - t, oy, ...slots.flat()], [0, t, 3, 4, ...VENT_Z, 15.5, h - t, h], solidAt));
}

/** The demo board's four mounting holes, in file mm. */
const MOUNTING_HOLES: Array<[number, number]> = [[-41, -24], [41, -24], [-41, 24], [41, 24]];

/**
 * The vented demo box with four lid screw bosses coming down to the board's mounting holes (6 mm square, a 2.5 mm
 * screw hole up each, ending 1.2 mm over the board's top face), and a lid rib over the board's middle (2 mm thick,
 * 40 mm long, clear of the side walls, ending 2 mm over the board's top face), all part of the one solid.
 */
export function lidBossesAndRib(): Triangle[] {
  const bossLines = MOUNTING_HOLES.flatMap(([x, y]) => [[x - 3, x - 1.25, x + 1.25, x + 3], [y - 3, y - 1.25, y + 1.25, y + 3]]);
  const extra = (x: number, y: number, z: number) => {
    const boss = MOUNTING_HOLES.some(([bx, by]) => within(x, bx - 3, bx + 3) && within(y, by - 3, by + 3) && within(z, 10.5, 16.5) && !(within(x, bx - 1.25, bx + 1.25) && within(y, by - 1.25, by + 1.25)));
    const rib = within(x, -1, 1) && within(y, -20, 20) && within(z, 11.3, 16.5);
    return boss || rib;
  };
  return trianglesOf(demoBoxQuads(true, extra, { xs: [...bossLines.filter((_, n) => n % 2 === 0).flat(), -1, 1], ys: [...bossLines.filter((_, n) => n % 2 === 1).flat(), -20, 20], zs: [10.5, 11.3] }));
}

/**
 * The vented demo box with T-junctions: every face on the outside of its right wall is split into four by its edges'
 * middles, while the faces beside them (the case's front, back, floor, lid and the vent's sides) keep their whole
 * edges, so the split faces' new corners sit on their neighbors' edges, as some exporters and mesh repair tools leave
 * them.
 */
export function ventedBoxWithTJunctions(): Triangle[] {
  const quads = demoBoxQuads(true);
  const out: Quad[] = [];
  const mid = (p: Point, q: Point): Point => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
  for (const q of quads) {
    if (!q.every((p) => p[0] === DEMO_SHELL.ox)) { out.push(q); continue; }
    const [a, b, c, d] = q, m = mid(a, c), ab = mid(a, b), bc = mid(b, c), cd = mid(c, d), da = mid(d, a);
    out.push([a, ab, m, da], [ab, b, bc, m], [m, bc, c, cd], [da, m, cd, d]);
  }
  return trianglesOf(out);
}

/**
 * A low case whose board sits on standoffs: outside 106 × 72 × heightMm, 2 mm floor, lid and walls, four 4 mm square
 * standoffs standoffMm tall under the board's mounting holes, and a 20 mm vent through each end wall at board height.
 * With standoffMm 0 it has none.
 */
export function lowCase(heightMm: number, standoffMm: number): Triangle[] {
  const shell: Shelled = { ...DEMO_SHELL, h: heightMm };
  const lines = shellLines(shell);
  const ventZ: [number, number] = [5.8, heightMm - 3];
  const standoffTop = 2 + standoffMm;
  const solidAt = (x: number, y: number, z: number) => {
    const vent = Math.abs(x) > shell.ox - shell.t && within(y, -10, 10) && within(z, ...ventZ);
    const standoff = standoffMm > 0 && MOUNTING_HOLES.some(([bx, by]) => within(x, bx - 2, bx + 2) && within(y, by - 2, by + 2) && within(z, 1, standoffTop));
    return (inShell(shell, x, y, z) && !vent) || standoff;
  };
  return trianglesOf(boxyQuads([...lines.xs, ...MOUNTING_HOLES.flatMap(([x]) => [x - 2, x + 2])], [...lines.ys, -10, 10, ...MOUNTING_HOLES.flatMap(([, y]) => [y - 2, y + 2])],
    [...lines.zs, ...ventZ, ...(standoffMm > 0 ? [standoffTop] : [])], solidAt));
}

/**
 * A case whose board's room has a 6 mm corridor running out of its back right corner, along the back and down the far
 * end of a solid block beside the room, as a case with a cable run round a battery block has it: outside 176 × 72 ×
 * 18.5 mm, 2 mm walls, floor and lid. The board's room (102 × 68 mm inside) is centered on the board; the outline of
 * the air inside (room and corridor) is not, and its middle is in the board's room but 36 mm off its middle. A 20 mm vent
 * through the left wall and one through the front wall, at board height.
 */
export function roomWithCorridor(): Triangle[] {
  const solidAt = (x: number, y: number, z: number) => {
    if (!(within(x, -52, 124) && within(y, -36, 36) && within(z, 0, 18.5))) return false;
    if (!within(z, 2, 16.5)) return true;
    const room = within(x, -50, 50) && within(y, -34, 34);
    const alongTheBack = within(x, 50, 122) && within(y, 28, 34);
    const downTheEnd = within(x, 116, 122) && within(y, -34, 34);
    const vents = (x < -50 && within(y, -10, 10) && within(z, ...VENT_Z)) || (y < -34 && within(x, -10, 10) && within(z, ...VENT_Z));
    return !(room || alongTheBack || downTheEnd || vents);
  };
  return trianglesOf(boxyQuads([-52, -50, -10, 10, 50, 52, 116, 122, 124], [-36, -34, -10, 10, 28, 34, 36], [0, 2, ...VENT_Z, 16.5, 18.5], solidAt));
}

/**
 * A case with a battery bay at its right end behind a divider that has a 30 mm gap at its middle (wider than the
 * vents, so the right vent stays the narrowest way out), so the bay's air and the board's room are one space: outside
 * 166 × 72 × 18.5 mm, 2 mm walls, floor and lid, the board's room (100 × 68 mm inside) centered on the board, the divider
 * 2 mm thick, the bay 60 mm long. A 20 mm vent through the left wall and one through the bay's right wall, at board
 * height.
 */
export function bayJoinedThroughGap(): Triangle[] {
  const solidAt = (x: number, y: number, z: number) => {
    if (!(within(x, -52, 114) && within(y, -36, 36) && within(z, 0, 18.5))) return false;
    if (!within(z, 2, 16.5)) return true;
    const air = within(y, -34, 34) && (within(x, -50, 50) || within(x, 52, 112) || (within(x, 49, 53) && within(y, -15, 15)));
    const vents = (x < -50 || x > 112) && within(y, -10, 10) && within(z, ...VENT_Z);
    return !(air || vents);
  };
  return trianglesOf(boxyQuads([-52, -50, 50, 52, 112, 114], [-36, -34, -15, -10, 10, 15, 34, 36], [0, 2, ...VENT_Z, 16.5, 18.5], solidAt));
}

/**
 * The case caseAround builds, with its lid raised by liftMm(x, y) mm (file mm, never below 0) where it stands over
 * (x, y): every corner at or over the lid's underside moves up by that much, so the lid keeps its thickness and the
 * walls run up to meet it, as a sloped, vaulted or domed lid is drawn. A curved lid needs gridStepMm for its facets.
 */
export function withLidRaised(c: CaseAround, liftMm: (x: number, y: number) => number): Triangle[] {
  const lidUndersideZ = (c.h ?? 22) - (c.t ?? 2);
  return caseAround(c).map((tri) => tri.map(([x, y, z]) => [x, y, z >= lidUndersideZ ? z + liftMm(x, y) : z]) as Triangle);
}

/** The demo board's case with a 20 mm vent through each end wall at board height, for a lid of any shape. */
const DEMO_AROUND: CaseAround = { L: 90, W: 56, cuts: [[-54, -50.5, -10, 10, 6, 16], [50.5, 54, -10, 10, 6, 16]], gridStepMm: 4 };
const slopeOf = (deg: number) => Math.tan((deg * Math.PI) / 180);
/** The vented demo case with its lid sloped deg degrees, rising toward +x (along the board) or +y (across it). */
export const slopedLidCase = (deg: number, along: 'x' | 'y'): Triangle[] =>
  withLidRaised(DEMO_AROUND, (x, y) => slopeOf(deg) * (along === 'x' ? x + 53 : y + 36));
/** The vented demo case with its lid domed 5 mm over its middle, falling to its edges. */
export const domedLidCase = (): Triangle[] => withLidRaised(DEMO_AROUND, (x, y) => 5 * (1 - (x / 53) ** 2) * (1 - (y / 36) ** 2));

/** The corpus: every case and what it should read as on the demo board. */
export function realisticCases(): RealisticCase[] {
  const twoVents = { openingWalls: ['xMin', 'xMax'] as Wall[], openingWidthsMm: [20, 20] };
  return [
    { name: 'sealed shelled box', triangles: sealedShelledBox(), expected: { surroundings: 'own_case', openingWalls: [], openingWidthsMm: [], boardSeat: 'assumed' } },
    { name: 'vented shelled box', triangles: ventedShelledBox(), expected: { surroundings: 'own_case', ...twoVents, boardSeat: 'assumed' } },
    { name: 'round case, vents on opposite sides', triangles: roundCase([0, 180]), expected: { surroundings: 'own_case', openingWalls: ['xMin', 'xMax'], openingWidthsMm: [15.4, 15.4], boardSeat: 'assumed' } },
    { name: 'recessed grille', triangles: recessedGrille(), expected: { surroundings: 'own_case', openingWalls: ['xMin', 'xMin', 'xMin', 'xMax'], openingWidthsMm: [4, 4, 4, 20], boardSeat: 'assumed' } },
    { name: 'lid bosses and rib', triangles: lidBossesAndRib(), expected: { surroundings: 'own_case', ...twoVents, boardSeat: 'assumed' } },
    { name: 'T-junctions', triangles: ventedBoxWithTJunctions(), expected: { surroundings: 'own_case', ...twoVents, boardSeat: 'assumed' } },
    { name: '16 mm case on 3 mm standoffs', triangles: lowCase(16, 3), expected: { surroundings: 'own_case', ...twoVents, boardSeat: 'standoffs' } },
    { name: 'room with a corridor round a block', triangles: roomWithCorridor(), expected: { surroundings: 'own_case', openingWalls: ['xMin', 'yMin'], openingWidthsMm: [20, 20], boardSeat: 'assumed' } },
    { name: 'battery bay joined through a gap', triangles: bayJoinedThroughGap(), expected: { surroundings: 'own_case', ...twoVents, boardSeat: 'assumed' } },
    { name: 'lid sloped 6 degrees along the board', triangles: slopedLidCase(6, 'x'), expected: { surroundings: 'own_case', ...twoVents, boardSeat: 'assumed' } },
    { name: 'lid sloped 8 degrees across the board', triangles: slopedLidCase(8, 'y'), expected: { surroundings: 'own_case', ...twoVents, boardSeat: 'assumed' } },
    { name: 'domed lid', triangles: domedLidCase(), expected: { surroundings: 'own_case', ...twoVents, boardSeat: 'assumed' } },
  ];
}

/** Triangles as one ASCII STL file. */
export function stlFile(name: string, triangles: Triangle[]): File {
  const facets = triangles.map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`);
  return new File([`solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`], `${name.replace(/[^A-Za-z0-9]+/g, '-')}.stl`);
}

/** Every triangle turned round: the whole file exported inside out. */
export const turnedInsideOut = (triangles: Triangle[]): Triangle[] => triangles.map(([a, b, c]) => [a, c, b]);

/** A block a case is built from or cut with, file mm: x0, x1, y0, y1, z0, z1. */
export type Block = [number, number, number, number, number, number];

/** A case's shape round a board of length L by width W mm (file x along L, y along W, both centered on the origin). */
export interface CaseAround {
  L: number;
  W: number;
  /** Air round the board inside the walls, mm (6 unless given). */
  margin?: number;
  /** Wall, floor and lid thickness, mm (2 unless given). */
  t?: number;
  /** Outside height, mm (22 unless given). */
  h?: number;
  /** A base with no lid: its walls stop at h with the inside open above them. */
  openTop?: boolean;
  /** Blocks taken out of it: vents and port cutouts. */
  cuts?: Block[];
  /** Blocks added to it: standoffs, posts, ribs. */
  adds?: Block[];
  /** Grid lines this far apart, mm, so every face is made of many small ones, as a fine STL export has it. */
  gridStepMm?: number;
}

/** The case's inside and outside half sizes, mm. */
export function caseAroundSizes({ L, W, margin = 6, t = 2 }: CaseAround) {
  const ix = L / 2 + margin, iy = W / 2 + margin;
  return { ix, iy, ox: ix + t, oy: iy + t };
}

/**
 * A case round any board as one watertight solid, the way a CAD tool exports a box case: walls, floor and lid (unless
 * open at the top), cut through where its cuts are and solid where its adds are. Every block's edges are grid lines,
 * so its faces meet corner to corner.
 */
export function caseAround(c: CaseAround): Triangle[] {
  const { t = 2, h = 22, openTop = false, cuts = [], adds = [], gridStepMm = 0 } = c;
  const { ix, iy, ox, oy } = caseAroundSizes(c);
  const inBlock = (b: Block, x: number, y: number, z: number) => within(x, b[0], b[1]) && within(y, b[2], b[3]) && within(z, b[4], b[5]);
  const lidZ = openTop ? h + 1 : h - t;
  const blocks = [...cuts, ...adds];
  const solid = (x: number, y: number, z: number) => adds.some((b) => inBlock(b, x, y, z))
    || (Math.abs(x) < ox && Math.abs(y) < oy && z > 0 && z < h && !(Math.abs(x) < ix && Math.abs(y) < iy && z > t && z < lidZ) && !cuts.some((b) => inBlock(b, x, y, z)));
  const lines = (axis: 0 | 1 | 2, own: number[]) => {
    const at = [...own, ...blocks.flatMap((b) => [b[2 * axis], b[2 * axis + 1]])];
    if (gridStepMm > 0) for (let v = own[0]; v < own[own.length - 1]; v += gridStepMm) at.push(v);
    return at;
  };
  return trianglesOf(boxyQuads(lines(0, [-ox, -ix, ix, ox]), lines(1, [-oy, -iy, iy, oy]), lines(2, [0, t, h - t, h]), solid));
}

/**
 * A cut right through one side wall of the case: centered at along (file mm along that wall, from its middle), width
 * mm wide, from z0 to z1 over the case's bottom.
 */
export function wallCut(c: CaseAround, wall: Wall, along: number, width: number, z0: number, z1: number): Block {
  const { ix, iy, ox, oy } = caseAroundSizes(c);
  const [a0, a1] = [along - width / 2, along + width / 2];
  if (wall === 'xMin') return [-ox - 1, -ix + 0.5, a0, a1, z0, z1];
  if (wall === 'xMax') return [ix - 0.5, ox + 1, a0, a1, z0, z1];
  if (wall === 'yMin') return [a0, a1, -oy - 1, -iy + 0.5, z0, z1];
  return [a0, a1, iy - 0.5, oy + 1, z0, z1];
}

/** Triangles turned about the file's z axis by deg (a case turned in its file), corners rounded to a micrometer. */
export function turnedAboutZ(triangles: Triangle[], deg: number): Triangle[] {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  return triangles.map((tri) => tri.map(([x, y, z]) => [r(c * x - s * y), r(s * x + c * y), z]) as Triangle);
}

/** Triangles turned upside down (half a turn about the file's x axis), sitting on the same floor height. */
export function upsideDown(triangles: Triangle[]): Triangle[] {
  const top = Math.max(...triangles.flatMap((tri) => tri.map((p) => p[2])));
  return triangles.map((tri) => tri.map(([x, y, z]) => [x, -y, top - z]) as Triangle);
}

/** Triangles scaled about the origin: a case written in another unit. */
export const scaledBy = (triangles: Triangle[], factor: number): Triangle[] => triangles.map((tri) => tri.map((p) => p.map((v) => v * factor)) as Triangle);

/** A 3MF package as slicers write it: z-up, the model's unit named on its root element (none: the spec's millimeters). */
export function threeMfFile(name: string, tris: Triangle[], unit?: string): File {
  const index = new Map<string, number>(), vertices: string[] = [], triangles: string[] = [];
  const corner = ([x, y, z]: Point) => {
    const key = `${x} ${y} ${z}`;
    let n = index.get(key);
    if (n === undefined) { n = index.size; index.set(key, n); vertices.push(`<vertex x="${x}" y="${y}" z="${z}"/>`); }
    return n;
  };
  for (const [a, b, c] of tris) triangles.push(`<triangle v1="${corner(a)}" v2="${corner(b)}" v3="${corner(c)}"/>`);
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model${unit ? ` unit="${unit}"` : ''} xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">`
    + `<resources><object id="1" type="model"><mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const zip = zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(model),
  });
  return new File([zip], `${name}.3mf`);
}

/**
 * Just enough of the browser's DOMParser for three's ThreeMFLoader in node (which has none): elements, attributes,
 * text, and tag or "parent child" selectors. A test helper only: the browser has its own.
 */
class TinyElement {
  attributes: Array<{ name: string; value: string }> = [];
  children: TinyElement[] = [];
  text = '';
  constructor(readonly nodeName: string, readonly parent: TinyElement | null) {}
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(''); }
  get documentElement() { return this.children[0]; }
  getAttribute(name: string) { return this.attributes.find((a) => a.name === name)?.value ?? null; }
  hasAttribute(name: string) { return this.getAttribute(name) !== null; }
  private below(): TinyElement[] { return this.children.flatMap((c) => [c, ...c.below()]); }
  querySelectorAll(selector: string): TinyElement[] {
    let found: TinyElement[] = [this];
    for (const tag of selector.trim().split(/\s+/)) found = [...new Set(found.flatMap((e) => e.below().filter((d) => d.nodeName === tag)))];
    return found;
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  getElementsByTagName(tag: string) { return this.below().filter((e) => e.nodeName === tag); }
  getElementsByTagNameNS(_ns: string, tag: string) { return this.below().filter((e) => e.nodeName === tag || e.nodeName.endsWith(`:${tag}`)); }
}
export class TinyDomParser {
  parseFromString(xml: string) {
    const doc = new TinyElement('#document', null);
    let at = doc;
    const token = /<\?[^>]*\?>|<!--[\s\S]*?-->|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/g;
    for (let m = token.exec(xml); m; m = token.exec(xml)) {
      if (m[1]) { at = at.parent ?? doc; continue; }
      if (m[2]) {
        const e = new TinyElement(m[2], at);
        at.children.push(e);
        for (const a of m[3].matchAll(/([^\s=]+)\s*=\s*"([^"]*)"/g)) e.attributes.push({ name: a[1], value: a[2] });
        if (!m[4]) at = e;
        continue;
      }
      if (m[5] && at !== doc) at.text += m[5];
    }
    return doc;
  }
}

/**
 * A case round the Olimex ESP32-DevKit-LiPo (27.94 × 48.26 mm): 8 mm of air round the board, 25 mm tall, and a 24 mm
 * opening through each side wall (file x) at board height, one for a fan and one for the air to leave by. File mm,
 * centered on the board as the rest of this corpus is.
 */
const DEVKIT_LIPO_AROUND: CaseAround = { L: 27.94, W: 48.26, margin: 8, h: 25 };
export const devKitLipoCase = (): Triangle[] => caseAround({
  ...DEVKIT_LIPO_AROUND,
  cuts: [wallCut(DEVKIT_LIPO_AROUND, 'xMin', 0, 24, 5, 19), wallCut(DEVKIT_LIPO_AROUND, 'xMax', 0, 24, 5, 19)],
});

/** The middle of the ESP32 Thing's micro-USB port (JP15), mm along its front edge from the board's middle. */
const THING_USB_ALONG_MM = 7.62 - 25.4 / 2;
/**
 * The case for Live's demo board, the SparkFun ESP32 Thing (25.4 × 58.93 mm), as the 0.3.1 video drops it: the same
 * walls as devKitLipoCase, a 24 mm square opening in each side wall with room round it for a 30 mm fan, and a
 * 13 × 9 mm opening through the front wall that lets a USB plug's molded body in to reach the port.
 */
const ESP32_THING_AROUND: CaseAround = { L: 25.4, W: 58.928, margin: 8, h: 34 };
export const esp32ThingCase = (): Triangle[] => caseAround({
  ...ESP32_THING_AROUND,
  cuts: [
    wallCut(ESP32_THING_AROUND, 'xMin', 0, 24, 5, 29), wallCut(ESP32_THING_AROUND, 'xMax', 0, 24, 5, 29),
    wallCut(ESP32_THING_AROUND, 'yMin', THING_USB_ALONG_MM, 13, 6.5, 15.5),
  ],
});

/** The grilles a fan can sit over in grilleCase: hex-pattern holes, upright slots, or one window the fan's size. */
export type FanGrille = 'holes' | 'slots' | 'window';

/**
 * A case round a board of length L by width W mm (marginMm of air round it, 6 unless given; 22 mm tall) with a grille through its left wall
 * (file x low), where a fan goes, and three 4 mm upright slots through its right wall for the air to leave or come in
 * by. 'holes': rows of 2.4 mm holes on a 3.4 mm pitch, nine and eight across in turn, each row offset half a pitch from
 * the next as a hex grille's are (square holes, since the corpus is built from blocks), 3 mm tall with 0.6 mm webs
 * between rows. 'slots': five 3 mm slots with 2 mm webs. 'window': one 24 mm opening, the grilles' reference. With
 * farSlots false the grille is the case's only way in or out.
 */
export function grilleCase(L: number, W: number, grille: FanGrille, marginMm = 6, farSlots = true): Triangle[] {
  const around: CaseAround = { L, W, margin: marginMm, h: 22 };
  const cuts: Block[] = [];
  if (grille === 'holes') {
    for (let row = 0, z = 3; z + 3 <= 19; row++, z += 3.6) {
      const across = row % 2 ? 8 : 9;
      for (let k = 0; k < across; k++) cuts.push(wallCut(around, 'xMin', (k - (across - 1) / 2) * 3.4, 2.4, z, z + 3));
    }
  } else if (grille === 'slots') {
    for (let k = -2; k <= 2; k++) cuts.push(wallCut(around, 'xMin', k * 5, 3, 3, 18));
  } else cuts.push(wallCut(around, 'xMin', 0, 24, 3, 18));
  if (farSlots) for (const along of [-8, 0, 8]) cuts.push(wallCut(around, 'xMax', along, 4, 3, 18));
  return caseAround({ ...around, cuts });
}
