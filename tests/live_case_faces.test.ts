/**
 * Live 0.3.1 first view, option B: the case drawing (case_faces.ts) on cases other than the sample's sharp, correctly
 * wound box. Each case is built here, closed and in mm, y up, its triangles tagged by what they are (the outside skin,
 * the inside skin): the outside skin must never land in the inside or cut groups (drawn in plastic, they would paint
 * over the board from the near side), the inside skin must, and each wall's thickness must be read where the shape has
 * one. The standoffs under the board stand on the floor the air solve seats the board over, never below zero.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { caseFaces } from '../src/live/device/case_faces';
import { demoDevice, standoffHeightMm } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';

type P = [number, number, number];
type Tri = [P, P, P];
type Role = 'outside' | 'inside' | 'either';
type Tagged = { tri: Tri; role: Role };

const flip = ([a, b, c]: Tri): Tri => [a, c, b];
const tagged = (tris: Tri[], role: Role | ((t: Tri) => Role)): Tagged[] => tris.map((tri) => ({ tri, role: typeof role === 'string' ? role : role(tri) }));
/** A triangle's middle, from its corners as the file keeps them (32-bit), so it matches the drawn copy's. */
const middleOf = (t: Tri): P => [0, 1, 2].map((a) => (Math.fround(t[0][a]) + Math.fround(t[1][a]) + Math.fround(t[2][a])) / 3) as P;
const areaOf = ([a, b, c]: Tri) => new THREE.Vector3(...b).sub(new THREE.Vector3(...a)).cross(new THREE.Vector3(...c).sub(new THREE.Vector3(...a))).length() / 2;
const keyOf = (p: number[]) => p.map((x) => x.toFixed(3)).join(',');

/** Each triangle cut into four, times over; corners shared before stay shared, so a closed shape stays closed. */
function subdivided(tris: Tri[], times: number): Tri[] {
  for (let n = 0; n < times; n++) {
    tris = tris.flatMap(([a, b, c]) => {
      const mid = (p: P, q: P): P => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]] as Tri[];
    });
  }
  return tris;
}

/** A box's six faces wound outward, `open` naming any left off (by axis and side: '+y' the top). */
function box(lo: P, hi: P, open: string[] = []): Tri[] {
  const tris: Tri[] = [];
  for (let a = 0; a < 3; a++) {
    for (const side of [-1, 1]) {
      if (open.includes(`${side > 0 ? '+' : '-'}${'xyz'[a]}`)) continue;
      const u = (a + 1) % 3, v = (a + 2) % 3;
      const at = (su: number, sv: number): P => { const p: P = [0, 0, 0]; p[a] = side > 0 ? hi[a] : lo[a]; p[u] = su ? hi[u] : lo[u]; p[v] = sv ? hi[v] : lo[v]; return p; };
      const quad: Tri[] = [[at(0, 0), at(1, 0), at(1, 1)], [at(0, 0), at(1, 1), at(0, 1)]];
      tris.push(...(side > 0 ? quad : quad.map(flip)));
    }
  }
  return tris;
}

/** A box with every edge and corner rounded to radius r: a grid on each face, pushed onto the rounded surface. */
function roundedBox(half: P, r: number, steps = 6): Tri[] {
  const along = (h: number) => {
    const xs = new Set<number>();
    for (let k = 0; k <= steps; k++) { xs.add(-h + (r * k) / steps); xs.add(h - r * (1 - k / steps)); xs.add(-(h - r) + (2 * (h - r) * k) / steps); }
    return [...xs].sort((p, q) => p - q);
  };
  const onSurface = (v: P): P => {
    const q = v.map((x, a) => Math.max(-(half[a] - r), Math.min(half[a] - r, x))) as P;
    const d = v.map((x, a) => x - q[a]), length = Math.hypot(...d);
    return q.map((x, a) => x + (r * d[a]) / length) as P;
  };
  const tris: Tri[] = [];
  for (let a = 0; a < 3; a++) {
    const u = (a + 1) % 3, v = (a + 2) % 3, us = along(half[u]), vs = along(half[v]);
    for (const side of [-1, 1]) {
      const at = (i: number, j: number): P => { const p: P = [0, 0, 0]; p[a] = side * half[a]; p[u] = us[i]; p[v] = vs[j]; return onSurface(p); };
      for (let i = 0; i + 1 < us.length; i++) for (let j = 0; j + 1 < vs.length; j++) {
        const quad: Tri[] = [[at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]];
        tris.push(...(side > 0 ? quad : quad.map(flip)));
      }
    }
  }
  return tris;
}

/** A closed cylinder round the y axis, wound outward. */
function cylinder(radius: number, y0: number, y1: number, segments = 48): Tri[] {
  const tris: Tri[] = [];
  const rim = (k: number, y: number): P => [radius * Math.cos((2 * Math.PI * k) / segments), y, radius * Math.sin((2 * Math.PI * k) / segments)];
  for (let k = 0; k < segments; k++) {
    tris.push([rim(k, y0), rim(k + 1, y1), rim(k + 1, y0)], [rim(k, y0), rim(k, y1), rim(k + 1, y1)]);
    tris.push([[0, y1, 0], rim(k + 1, y1), rim(k, y1)], [[0, y0, 0], rim(k, y0), rim(k + 1, y0)]);
  }
  return tris;
}

const sealedBox = (): Tagged[] => [...tagged(subdivided(box([-30, -10, -20], [30, 10, 20]), 3), 'outside'), ...tagged(subdivided(box([-28, -8, -18], [28, 8, 18]), 3).map(flip), 'inside')];

/** The shape as a file reads it: one triangle soup, three corners a triangle. */
function geometryOf(parts: Tagged[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(parts.flatMap(({ tri }) => tri.flat()), 3));
  return g;
}

/** Each tagged triangle's group, matched by its middle. */
function groupsOf(parts: Tagged[]) {
  const sorted = caseFaces(geometryOf(parts));
  const groupAt = new Map<string, string>();
  for (const [name, corners] of [['outside', sorted.outside], ['inside', sorted.inside], ['cut', sorted.cut]] as const) {
    for (let k = 0; k < corners.length; k += 9) groupAt.set(keyOf([0, 1, 2].map((a) => (corners[k + a] + corners[k + 3 + a] + corners[k + 6 + a]) / 3)), name);
  }
  const groupOf = (t: Tri) => groupAt.get(keyOf(middleOf(t))) ?? 'not drawn';
  return { ...sorted, groupOf, misplaced: parts.filter(({ tri, role }) => role !== 'either' && areaOf(tri) > 1e-9 && groupOf(tri) !== role).map(({ tri, role }) => `${role} face at ${keyOf(middleOf(tri))} drawn as ${groupOf(tri)}`) };
}

/** Each drawn triangle's normal from its winding, by group. */
function normalsOf(corners: Float32Array): THREE.Vector3[] {
  const v = (k: number) => new THREE.Vector3(corners[k], corners[k + 1], corners[k + 2]);
  return Array.from({ length: corners.length / 9 }, (_, t) => new THREE.Vector3().subVectors(v(9 * t + 3), v(9 * t)).cross(new THREE.Vector3().subVectors(v(9 * t + 6), v(9 * t))).normalize());
}

describe('Live 0.3.1 first view, option B: the case drawing on cases other than a sharp, correctly wound box', () => {
  it('a sharp box: outside skin outside, inside skin inside, 2 mm read on every wall, each group wound to face out of the solid', () => {
    const r = groupsOf(sealedBox());
    expect(r.misplaced).toEqual([]);
    expect(r.wallMm).toEqual([2, 2, 2, 2, 2, 2]);
    expect(r.cut.length).toBe(0);
    // Out of the solid: the outside skin away from the middle, the inside skin toward it (into the case's air).
    const middles = (corners: Float32Array) => Array.from({ length: corners.length / 9 }, (_, t) => new THREE.Vector3(...[0, 1, 2].map((a) => (corners[9 * t + a] + corners[9 * t + 3 + a] + corners[9 * t + 6 + a]) / 3)));
    normalsOf(r.outside).forEach((n, t) => expect(n.dot(middles(r.outside)[t])).toBeGreaterThan(0));
    normalsOf(r.inside).forEach((n, t) => expect(n.dot(middles(r.inside)[t])).toBeLessThan(0));
  });

  it('a box with 4 mm rounded edges and corners: the rounded outside skin stays outside, the inside skin inside, 2 mm walls', () => {
    const r = groupsOf([...tagged(roundedBox([30, 10, 20], 4), 'outside'), ...tagged(roundedBox([28, 8, 18], 2).map(flip), 'inside')]);
    expect(r.misplaced).toEqual([]);
    expect(r.wallMm).toEqual([2, 2, 2, 2, 2, 2]);
  });

  it('a round case: its curved outside skin stays outside, its inside skin inside, its floor and lid 2 mm', () => {
    const r = groupsOf([...tagged(cylinder(25, -10, 10), 'outside'), ...tagged(cylinder(23, -8, 8).map(flip), 'inside')]);
    expect(r.misplaced).toEqual([]);
    expect(r.wallMm.slice(2, 4)).toEqual([2, 2]);
  });

  it('a lid wider than its base: the lid\'s underside where it reaches past the base is outside skin', () => {
    const base = sealedBox().map((p) => (p.role === 'outside' && middleOf(p.tri)[1] > 9.99 ? { ...p, role: 'either' as Role } : p));
    // The lid's underside over the base touches the base's top: neither skin.
    const overBase = (t: Tri) => { const [x, y, z] = middleOf(t); return y < 10.01 && Math.abs(x) < 30 && Math.abs(z) < 20; };
    const lid = tagged(subdivided(box([-35, 10, -25], [35, 12, 25]), 3), (t) => (overBase(t) ? 'either' : 'outside'));
    const r = groupsOf([...base, ...lid]);
    expect(r.misplaced).toEqual([]);
    expect(lid.filter(({ tri }) => middleOf(tri)[1] < 10.01 && !overBase(tri)).length).toBeGreaterThan(30);
  });

  it('drafted walls, wider at the top: outside skin outside, inside skin inside, floor and lid 2 mm', () => {
    const drafted = (t: Tri): Tri => t.map(([x, y, z]) => { const k = 1 + (0.1 * (y + 10)) / 20; return [x * k, y, z * k]; }) as Tri;
    const r = groupsOf(sealedBox().map((p) => ({ ...p, tri: drafted(p.tri) })));
    expect(r.misplaced).toEqual([]);
    expect(r.wallMm.slice(2, 4)).toEqual([2, 2]);
  });

  it('an inside-out file and a file of mixed winding are drawn as the sharp box is: the same groups, walls and facing', () => {
    const right = groupsOf(sealedBox());
    for (const turned of [sealedBox().map((p) => ({ ...p, tri: flip(p.tri) })), sealedBox().map((p, k) => (k % 2 ? { ...p, tri: flip(p.tri) } : p))]) {
      const r = groupsOf(turned);
      expect(r.misplaced).toEqual([]);
      expect(r.wallMm).toEqual([2, 2, 2, 2, 2, 2]);
      expect(normalsOf(r.outside).map((n) => n.toArray().map((x) => Math.round(x)).join()).sort()).toEqual(normalsOf(right.outside).map((n) => n.toArray().map((x) => Math.round(x)).join()).sort());
    }
  });

  it('a triangle exported twice is drawn once', () => {
    const parts = sealedBox();
    const r = caseFaces(geometryOf([...parts, ...parts.slice(0, 40)]));
    expect((r.outside.length + r.inside.length + r.cut.length) / 9).toBe(parts.length);
  });

  it('an open-top tray: the floor\'s top and the walls\' insides are inside skin, the outside and the walls\' top edge outside', () => {
    const outer = box([-30, -10, -20], [30, 10, 20], ['+y']), inner = box([-28, -8, -18], [28, 10, 18], ['+y']).map(flip);
    const o = (x: number, z: number): P => [x, 10, z], i = (x: number, z: number): P => [x * (28 / 30), 10, z * (18 / 20)];
    const corners: Array<[number, number]> = [[-30, -20], [30, -20], [30, 20], [-30, 20]];
    const rim: Tri[] = corners.flatMap(([x, z], k) => { const [x2, z2] = corners[(k + 1) % 4]; return [[o(x, z), i(x, z), i(x2, z2)], [o(x, z), i(x2, z2), o(x2, z2)]] as Tri[]; });
    const r = groupsOf([...tagged(subdivided(outer, 3), 'outside'), ...tagged(subdivided(inner, 3), 'inside'), ...tagged(subdivided(rim, 3), 'outside')]);
    expect(r.misplaced).toEqual([]);
    expect(r.wallMm[2]).toBe(2);
  });

  it('a wall with an opening: the faces through the wall are cut faces, a post\'s foot on the floor is not', () => {
    // A sealed 2 mm box with a 10 x 6 mm opening through its front wall (z most), one closed shape, and a post on a
    // 0.2 mm foot standing on the floor.
    const rect = (a: number, at: number, side: number, [u0, u1]: number[], [v0, v1]: number[]): Tri[] => {
      const u = (a + 1) % 3, v = (a + 2) % 3;
      const p = (su: number, sv: number): P => { const q: P = [0, 0, 0]; q[a] = at; q[u] = su; q[v] = sv; return q; };
      const quad: Tri[] = [[p(u0, v0), p(u1, v0), p(u1, v1)], [p(u0, v0), p(u1, v1), p(u0, v1)]];
      return side > 0 ? quad : quad.map(flip);
    };
    // The front faces round the opening, as rectangles in (x, y): z's u is x, its v is y.
    const round = (z: number, side: number) => [
      rect(2, z, side, [-30, -5], [-10, 10]), rect(2, z, side, [5, 30], [-10, 10]), rect(2, z, side, [-5, 5], [-10, -3]), rect(2, z, side, [-5, 5], [3, 10]),
    ].flat();
    const innerRound = (z: number, side: number) => [
      rect(2, z, side, [-28, -5], [-8, 8]), rect(2, z, side, [5, 28], [-8, 8]), rect(2, z, side, [-5, 5], [-8, -3]), rect(2, z, side, [-5, 5], [3, 8]),
    ].flat();
    // x's u is y and v is z; y's u is z and v is x.
    const lining = [rect(0, -5, 1, [-3, 3], [18, 20]), rect(0, 5, -1, [-3, 3], [18, 20]), rect(1, -3, 1, [18, 20], [-5, 5]), rect(1, 3, -1, [18, 20], [-5, 5])].flat();
    const post = [...subdivided(box([9, -8, -1], [14, -7.8, 4]), 2), ...subdivided(box([10, -7.8, 0], [13, 0, 3]), 2)];
    const r = groupsOf([
      ...tagged(subdivided([...box([-30, -10, -20], [30, 10, 20], ['+z']), ...round(20, 1)], 2), 'outside'),
      ...tagged(subdivided([...box([-28, -8, -18], [28, 8, 18], ['+z']).map(flip), ...innerRound(18, -1)], 2), 'inside'),
      ...tagged(subdivided(lining, 1), 'either'),
      ...tagged(post, 'either'),
    ]);
    expect(r.misplaced).toEqual([]);
    expect(r.wallMm).toEqual([2, 2, 2, 2, 2, 2]);
    const cutMiddles = normalsOf(r.cut).map((_, t) => middleOf([0, 1, 2].map((j) => [0, 1, 2].map((a) => r.cut[9 * t + 3 * j + a])) as Tri));
    // Every cut face lies in the front wall, at the opening, and the opening's four sides are all there.
    for (const [x, y, z] of cutMiddles) expect(z >= 18 - 1e-3 && Math.abs(x) <= 5 + 1e-3 && Math.abs(y) <= 3 + 1e-3, `cut face at ${keyOf([x, y, z])}`).toBe(true);
    expect(cutMiddles.length).toBe(32);
    expect(new Set(normalsOf(r.cut).map((n) => n.toArray().map((x) => Math.round(x) + 0).join()))).toEqual(new Set(['1,0,0', '-1,0,0', '0,1,0', '0,-1,0']));
    // The post and its foot are inside skin, but for the faces where they touch the floor and each other.
    const touching = (t: Tri) => { const [x, y, z] = middleOf(t); return y < -8 + 1e-3 || (Math.abs(y + 7.8) < 1e-3 && x > 10 && x < 13 && z > 0 && z < 3); };
    for (const tri of post.filter((t) => !touching(t))) expect(r.groupOf(tri), `post face at ${keyOf(middleOf(tri))}`).toBe('inside');
  });

  it('the standoffs never stand below zero: on a stepped floor, and on a sloped floor with ledges along its sides higher than the board', async () => {
    type Box = [number, number, number, number, number, number];
    const stl = (name: string, tris: Tri[]) => {
      const facet = ([a, b, c]: Tri) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`;
      return new File([`solid ${name}\n${tris.map(facet).join('\n')}\nendsolid ${name}\n`], `${name}.stl`);
    };
    const boxes = (list: Box[]) => list.flatMap(([x0, y0, z0, x1, y1, z1]) => box([x0, y0, z0], [x1, y1, z1]));
    /** A block whose top slopes from zLeft at x0 up to zRight at x1 (z up, as the file has it). */
    const wedge = (x0: number, x1: number, y0: number, y1: number, zRight: number, zLeft: number): Tri[] => {
      const A: P = [x0, y0, 0], B: P = [x1, y0, 0], C: P = [x1, y1, 0], D: P = [x0, y1, 0], E: P = [x0, y0, zLeft], F: P = [x1, y0, zRight], G: P = [x1, y1, zRight], H: P = [x0, y1, zLeft];
      return [[A, C, B], [A, D, C], [E, F, G], [E, G, H], [A, B, F], [A, F, E], [D, H, G], [D, G, C], [A, E, H], [A, H, D], [B, C, G], [B, G, F]];
    };
    // Hollow cases round the demo board (z up in the file): 2 mm walls, 18.5 mm tall, 20 mm openings in both ends.
    const ix = 51, iy = 34, h = 18.5, t = 2, ox = ix + t, oy = iy + t;
    const walls = (from: number): Box[] => [[-ox, -oy, from, -ix, -10, h - t], [-ox, 10, from, -ix, oy, h - t], [ix, -oy, from, ox, -10, h - t], [ix, 10, from, ox, oy, h - t], [-ix, -oy, from, ix, -iy, h - t], [-ix, iy, from, ix, oy, h - t]];
    const lid: Box = [-ox, -oy, h - t, ox, oy, h];
    const cases: Array<[string, Tri[]]> = [
      ['stepped', boxes([[-ox, -oy, 0, ox, oy, t], [-ix, -iy, t, 0, iy, t + 3], lid, ...walls(t)])],
      // The floor slopes from 2 mm to 7 mm thick under the board; 10 mm ledges run along its sides, past the board's edges.
      ['sloped', [...wedge(-ox, ox, -oy, oy, 7, 2), ...boxes([[-ix, -oy, 0, ix, -iy + 6, t + 10], [-ix, iy - 6, 0, ix, oy, t + 10], lid, ...walls(0)])]],
    ];
    for (const [name, tris] of cases) {
      const read = await importMesh(stl(name, tris), demoDevice());
      expect(read.device.surroundings, name).toBe('own_case');
      expect(standoffHeightMm(read.device), name).toBeGreaterThan(0);
    }
  });
});
