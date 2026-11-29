/**
 * The Yee grid at the edge of a zero-thickness sheet, from the discrete
 * half-plane problem.
 *
 * Near a strip edge the quasi-static field is that of a half-plane. The
 * vector potential along the edge, A (on the Ey/Ex nodes), obeys the 5-point
 * Laplacian the Yee curl-curl reduces to, with A = 0 on the sheet. The
 * continuum solution is A = Re sqrt(z). Cells are 1 along the sheet and
 * `below` / `above` across it, as the z cells either side of a copper layer.
 * There is no permittivity: when `below` and `above` differ, the electric
 * problem with a substrate on one side gives an offset up to about 0.03 cell
 * smaller (0.293 against 0.317 at cells 0.5 / 1 with eps_r 4.4 below).
 *
 * Solid copper (stackup `solid`) is one cell tall: the same problem with the
 * conductor on two node rows, `thickness` apart, against the continuum field
 * of a semi-infinite slab of that thickness (thickSlabField).
 */

/** Re sqrt((x - shift) + i y): zero on the cut x < shift, y = 0. */
export function halfPlaneField(x: number, y: number, shift = 0): number {
  const u = x - shift;
  return Math.sqrt((Math.hypot(u, y) + u) / 2);
}

type Complex = [re: number, im: number];
const cmul = ([a, b]: Complex, [c, d]: Complex): Complex => [a * c - b * d, a * d + b * c];
const cdiv = ([a, b]: Complex, [c, d]: Complex): Complex => {
  const m = c * c + d * d;
  return [(a * c + b * d) / m, (b * c - a * d) / m];
};
/** Principal square root (branch cut on the negative real axis, im = +0 taken from above). */
const csqrt = ([a, b]: Complex): Complex => {
  const r = Math.hypot(a, b);
  const re = Math.sqrt((r + a) / 2);
  const im = Math.sqrt(Math.max(0, (r - a) / 2));
  return [re, b < 0 ? -im : im];
};
const clog = ([a, b]: Complex): Complex => [Math.log(Math.hypot(a, b)), Math.atan2(b, a)];

/**
 * The continuum field of a perfectly conducting semi-infinite slab, x <= shift
 * and 0 <= y <= thickness, scaled so that far away it is Re sqrt(z - shift) to
 * leading order; zero thickness is halfPlaneField. With a = thickness / 2 and
 * the slab's midplane on y = 0, the Schwarz-Christoffel map of the upper half
 * t-plane onto the region above the midplane outside the mirrored slab
 * (x >= 0, |y| <= a) is
 *   w = (2a / pi) [sqrt(t) sqrt(t - 1) - log(sqrt(t) + sqrt(t - 1))] + i a,
 * with t in (0, inf) on the copper (corners at t = 0 and 1) and t < 0 on the
 * midplane, and the field is Re sqrt(-t), zero on the copper and with no
 * normal derivative on the midplane. t is found by Newton's method, from the
 * far-field, wall-midpoint or corner expansion of w, whichever converges.
 */
export function thickSlabField(x: number, y: number, thickness: number, shift = 0): number {
  if (thickness === 0) return halfPlaneField(x, y, shift);
  if (x <= shift && y >= 0 && y <= thickness) return 0;
  const a = thickness / 2;
  const K = (2 * a) / Math.PI;
  // Mirrored so the slab is at Re w >= 0, and above the midplane by symmetry (t keeps Im t > 0, for the branch of sqrt).
  const w: Complex = [shift - x, Math.abs(y - a)];
  const map = (t: Complex): Complex => {
    const [st, st1] = [csqrt(t), csqrt([t[0] - 1, t[1]])];
    const [p, q] = [cmul(st, st1), clog([st[0] + st1[0], st[1] + st1[1]])];
    return [K * (p[0] - q[0]), K * (p[1] - q[1]) + a];
  };
  const newton = (start: Complex): Complex | null => {
    let t = start;
    for (let n = 0; n < 60; n++) {
      const f = map(t);
      const residual: Complex = [f[0] - w[0], f[1] - w[1]];
      if (Math.hypot(...residual) <= 1e-12 * Math.max(a, Math.hypot(...w))) return t;
      const slope = cmul([K, 0], cdiv(csqrt([t[0] - 1, t[1]]), csqrt(t)));
      const step = cdiv(residual, slope);
      t = [t[0] - step[0], Math.max(1e-300, t[1] - step[1])];
    }
    return null;
  };
  // Starts: far from the slab w ~ K (t - 1/2 - ln 2 - ln(t) / 2) + i a (refined by fixed-point steps); near the
  // wall's midpoint (w = 0, t = 0) w ~ 2 i K sqrt(t); near the corner (w = i a, t = 1) w - i a ~ (2K / 3) (t - 1)^(3/2).
  const u: Complex = [w[0] / K, (w[1] - a) / K];
  let far: Complex = [u[0] + 0.5 + Math.LN2, u[1]];
  for (let n = 0; n < 4; n++) {
    const l = clog(far);
    far = [u[0] + 0.5 + Math.LN2 + l[0] / 2, Math.max(1e-12, u[1] + l[1] / 2)];
  }
  const half: Complex = cdiv(w, [0, 2 * K]);
  const mid = cmul(half, half);
  const c = [(3 * w[0]) / (2 * K), (3 * (w[1] - a)) / (2 * K)];
  const [rc, ac] = [Math.cbrt(Math.hypot(c[0], c[1]) ** 2), (2 / 3) * Math.atan2(c[1], c[0])];
  const corner: Complex = [1 + rc * Math.cos(ac), Math.max(1e-12, rc * Math.sin(ac))];
  let t: Complex | null = null;
  for (const start of [far, [mid[0], Math.max(1e-300, mid[1])] as Complex, corner]) if ((t = newton(start))) break;
  if (!t) throw new Error(`thickSlabField: no root at (${x}, ${y}) for thickness ${thickness}`);
  return Math.sqrt(K) * csqrt([-t[0], -t[1]])[0];
}

/**
 * The discrete problem on a (2L+1)^2 node grid, zero on the sheet (nodes
 * i <= 0, k = 0, and k = 1 too for a slab) and `boundary` on the outer
 * ring, solved by conjugate gradients. Node (i, k) sits at x = i, y = k *
 * below (k < 0), k * above (k > 0); with a slab, row 1 sits at `thickness`
 * and rows above it `above` apart. Each free node's equation is weighted by
 * its dual cell, so the matrix is symmetric.
 */
export function solveHalfPlane(L: number, boundary: (x: number, y: number) => number, below = 1, above = 1, thickness = 0) {
  const n = 2 * L + 1;
  const at = (i: number, k: number) => i + L + n * (k + L);
  const yOf = (k: number) => (k <= 0 ? k * below : thickness > 0 ? thickness + (k - 1) * above : k * above);
  const fixed = new Uint8Array(n * n);
  const a = new Float64Array(n * n);
  // Per row: the spacing to the row above and below, and the dual cell height.
  const up = new Float64Array(n);
  const down = new Float64Array(n);
  for (let k = -L; k <= L; k++) {
    up[k + L] = yOf(k + 1) - yOf(k);
    down[k + L] = yOf(k) - yOf(k - 1);
    for (let i = -L; i <= L; i++) {
      const onSheet = (k === 0 || (thickness > 0 && k === 1)) && i <= 0;
      if (onSheet || Math.abs(i) === L || Math.abs(k) === L) {
        fixed[at(i, k)] = 1;
        a[at(i, k)] = onSheet ? 0 : boundary(i, yOf(k));
      }
    }
  }
  const apply = (v: Float64Array, out: Float64Array) => {
    for (let c = 0; c < n * n; c++) {
      if (fixed[c]) { out[c] = 0; continue; }
      const row = Math.floor(c / n);
      const [hu, hd] = [up[row], down[row]];
      out[c] = ((hu + hd) / 2) * (2 * v[c] - v[c - 1] - v[c + 1]) + (v[c] - v[c + n]) / hu + (v[c] - v[c - n]) / hd;
    }
  };
  const r = new Float64Array(n * n);
  apply(a, r);
  for (let c = 0; c < n * n; c++) r[c] = fixed[c] ? 0 : -r[c];
  const p = Float64Array.from(r);
  const q = new Float64Array(n * n);
  const masked = new Float64Array(n * n);
  let rr = r.reduce((s, v) => s + v * v, 0);
  for (let iter = 0; iter < 40 * n && rr > 1e-26; iter++) {
    for (let c = 0; c < n * n; c++) masked[c] = fixed[c] ? 0 : p[c];
    apply(masked, q);
    let pq = 0;
    for (let c = 0; c < n * n; c++) pq += masked[c] * q[c];
    const alpha = rr / pq;
    let next = 0;
    for (let c = 0; c < n * n; c++) {
      if (fixed[c]) continue;
      a[c] += alpha * p[c];
      r[c] -= alpha * q[c];
      next += r[c] * r[c];
    }
    for (let c = 0; c < n * n; c++) p[c] = r[c] + (next / rr) * p[c];
    rr = next;
  }
  return { a, at, fixed, yOf };
}

/**
 * Where the grid's sheet edge sits in the continuum: the shift s, in cells
 * along the sheet past its last node, for which the discrete solution far
 * from the edge is Re sqrt(z - s). The solution is linear in the boundary
 * data, so two solves with s = 0 and s = 1 on the outer ring give it: s is
 * the root of the deviation from Re sqrt(z - s) on a ring halfway out,
 * projected on the shift mode d/ds Re sqrt(z - s) = -Re(1 / (2 sqrt(z))).
 * On square cells it is 0.3535 (L 40 to 400); it grows with the cells across
 * the sheet (0.336 at 0.9, 0.372 at 1.1).
 */
export function yeeEdgeOffset(L: number, below = 1, above = 1, thickness = 0): number {
  const ringRadius = (Math.min(1, below, above) * L) / 2;
  const ringWidth = Math.max(1, below, above, thickness);
  const field = (x: number, y: number, shift: number) => thickSlabField(x, y, thickness, shift);
  const deviation = (shift: number) => {
    const { a, at, fixed, yOf } = solveHalfPlane(L, (x, y) => field(x, y, shift), below, above, thickness);
    let sum = 0;
    for (let k = -L; k <= L; k++) for (let i = -L; i <= L; i++) {
      // The ring is centered on the slab's midplane.
      const [x, y] = [i, yOf(k)];
      const r = Math.hypot(x, y - thickness / 2);
      if (Math.abs(r - ringRadius) >= ringWidth || fixed[at(i, k)]) continue;
      // The shift mode d/ds of the field: -Re(1 / sqrt(z)) / 2 = -Re sqrt(z) / (2 |z|) for a sheet, by central difference for a slab.
      const mode = thickness === 0 ? -halfPlaneField(x, y) / (2 * r) : (field(x, y, 0.5e-3) - field(x, y, -0.5e-3)) / 1e-3;
      sum += (a[at(i, k)] - field(x, y, shift)) * mode;
    }
    return sum;
  };
  const [d0, d1] = [deviation(0), deviation(1)];
  return -d0 / (d1 - d0);
}

/** Grid size for the mesher's solves, about 0.1 s each (cached); its accuracy is SHEET_EDGE_OFFSET_ACCURACY_CELLS. */
const MESHER_HALF_PLANE_L = 40;
/** The radius, in cells, of the ring the mesher's offset is measured on: the uniform lattice it assumes (rasterise.ts holds that much around a corrected edge). */
export const SHEET_EDGE_OFFSET_RING_CELLS = MESHER_HALF_PLANE_L / 2;
/**
 * How far, in cells, the mesher's offset (L = 40) is from the L = 120 value,
 * at most, over the z cells the mesher uses it for (0.25 to 2 cells below and
 * above the sheet). scripts/lab/edge_offset_accuracy.ts measures it: 2.4e-3
 * at (0.25, 0.25), 1.7e-3 at (0.25, 1), under 8e-4 once both are 0.5 or more,
 * and about 1.5e-4 on square cells.
 */
export const SHEET_EDGE_OFFSET_ACCURACY_CELLS = 2.5e-3;
const offsetCache = new Map<string, number>();

/**
 * The thickest solid copper, in cells along it, the mesher's offset is solved
 * for. Up to 3 cells L = 40 is within SHEET_EDGE_OFFSET_ACCURACY_CELLS of
 * L = 80 (0.0009 at 3); thicker, the slab crowds the ring and L = 80 is used
 * (1 s), within 0.0025 of L = 160 at 4 and 6 cells (0.1714 / 0.1709, 0.1934 / 0.1912 on square cells).
 */
export const SOLID_COPPER_MAX_CELLS = 6;

/** yeeEdgeOffset for the mesher, cached by the cell sizes (to 1e-6 of a cell); `thickness` for solid copper. */
export function sheetEdgeOffsetCells(below: number, above: number, thickness = 0): number {
  if (thickness > SOLID_COPPER_MAX_CELLS) throw new Error(`sheetEdgeOffsetCells: solid copper ${thickness} cells thick is past ${SOLID_COPPER_MAX_CELLS}`);
  const key = `${below.toFixed(6)} ${above.toFixed(6)} ${thickness.toFixed(6)}`;
  let offset = offsetCache.get(key);
  if (offset === undefined) {
    offset = yeeEdgeOffset(thickness <= 3 ? MESHER_HALF_PLANE_L : 2 * MESHER_HALF_PLANE_L, below, above, thickness);
    offsetCache.set(key, offset);
  }
  return offset;
}
