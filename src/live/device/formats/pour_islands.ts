/**
 * The parts of a poured copper fill that no copper of its own signal reaches. A layout tool leaves such islands out
 * unless the pour asks for them. A pour is drawn with a pen, so it runs only where the pen fits: the reach is followed
 * on a grid of the places the pen's middle can be.
 */
import { INK_PAD_NUMBERS, STROKE_NUMBERS, type InkRun } from './board_ink';

const MAX_CELLS = 8e6, MAX_CELLS_A_BOARD = 24e6, CELLS_ACROSS_THE_PEN = 1.5;
/** Cells tested against shapes on one board at most, a cell once for every shape whose box it is in. */
const MAX_TESTS_A_BOARD = 1.5e8;
const EMPTY = 0, COPPER = 1, REACHED = 2;

/** x0 y0 x1 y1 widthMm strokes that cover every island of fill, own being the signal's own pads, vias and wires; null for a pour too large to look through. looked: the cells looked through on this board so far, and the tests made of them. */
export function islandsOf(fill: InkRun<number[]>[], own: InkRun<number[]>[], [x0, y0, x1, y1]: readonly [number, number, number, number], penMm: number, looked: { cells: number; tests?: number } = { cells: 0 }): number[] | null {
  const cellMm = Math.min(0.12, Math.max(0.04, penMm / CELLS_ACROSS_THE_PEN));
  const nx = Math.ceil((x1 - x0) / cellMm), ny = Math.ceil((y1 - y0) / cellMm);
  if (!(nx > 0 && ny > 0) || nx * ny > MAX_CELLS || looked.cells + nx * ny > MAX_CELLS_A_BOARD) return null;
  looked.cells += nx * ny;
  const mayTest = (count: number) => (looked.tests = (looked.tests ?? 0) + Math.max(0, count)) <= MAX_TESTS_A_BOARD;
  const column = (x: number) => (x - x0) / cellMm - 0.5, row = (y: number) => (y - y0) / cellMm - 0.5;
  /** Calls at for each cell whose middle is in the box and passes inside. */
  const each = (ax: number, ay: number, bx: number, by: number, inside: (x: number, y: number) => boolean, at: (cell: number) => void) => {
    const i0 = Math.max(0, Math.ceil(column(ax))), i1 = Math.min(nx - 1, Math.floor(column(bx))), j0 = Math.max(0, Math.ceil(row(ay))), j1 = Math.min(ny - 1, Math.floor(row(by)));
    if (i1 < i0 || j1 < j0 || !mayTest((i1 - i0 + 1) * (j1 - j0 + 1))) return;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (inside(x0 + (i + 0.5) * cellMm, y0 + (j + 0.5) * cellMm)) at(j * nx + i);
  };
  /** Calls at for each cell of each shape in turn, the drawn lines and pads narrower by lessMm all round and the cut ones wider. */
  const cover = (runs: InkRun<number[]>[], lessMm: number, at: (cell: number, clear: boolean) => void) => {
    for (const { clear, strokes: s, pads: p, polygons } of runs) {
      const put = (cell: number) => at(cell, clear), growMm = clear ? lessMm : -lessMm;
      for (const points of polygons) eachInPolygon(points, put);
      for (let i = 0; i < s.length; i += STROKE_NUMBERS) {
        // A line thinner than a cell still joins what it runs between, and a cut parts it.
        const [ax, ay, bx, by] = [s[i], s[i + 1], s[i + 2], s[i + 3]], reach = Math.max(s[i + 4] / 2 + growMm, 0.71 * cellMm), dx = bx - ax, dy = by - ay, long2 = dx * dx + dy * dy;
        each(Math.min(ax, bx) - reach, Math.min(ay, by) - reach, Math.max(ax, bx) + reach, Math.max(ay, by) + reach, (x, y) => {
          const t = long2 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / long2)) : 0, ox = x - ax - t * dx, oy = y - ay - t * dy;
          return ox * ox + oy * oy <= reach * reach;
        }, put);
      }
      for (let i = 0; i < p.length; i += INK_PAD_NUMBERS) {
        const px = p[i], py = p[i + 1], w = p[i + 2] + 2 * growMm, h = p[i + 3] + 2 * growMm, angle = p[i + 4], corner = Math.max(0, p[i + 5] + growMm), cos = Math.cos(angle), sin = Math.sin(angle), reach = Math.hypot(w, h) / 2;
        each(px - reach, py - reach, px + reach, py + reach, (x, y) => {
          const u = Math.abs((x - px) * cos + (y - py) * sin) - w / 2 + corner, v = Math.abs((y - py) * cos - (x - px) * sin) - h / 2 + corner;
          return u <= corner && v <= corner && (u <= 0 || v <= 0 || u * u + v * v <= corner * corner);
        }, put);
      }
    }
  };
  function eachInPolygon(points: number[], put: (cell: number) => void) {
    let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
    for (let i = 0; i < points.length; i += 2) { left = Math.min(left, points[i]); right = Math.max(right, points[i]); low = Math.min(low, points[i + 1]); high = Math.max(high, points[i + 1]); }
    // A row past either end crosses nothing; one more is looked at on each side, whatever the rounding.
    const j0 = Math.max(0, Math.floor(row(low))), j1 = Math.min(ny - 1, Math.ceil(row(high))), across = Math.min(nx, Math.ceil(column(right)) + 1) - Math.max(0, Math.floor(column(left)));
    if (j1 < j0 || !mayTest((j1 - j0 + 1) * (Math.max(0, across) + points.length / 2))) return;
    for (let j = j0; j <= j1; j++) {
      const y = y0 + (j + 0.5) * cellMm, crossings: number[] = [];
      for (let i = 0, k = points.length - 2; i < points.length; k = i, i += 2) if (points[i + 1] > y !== points[k + 1] > y) crossings.push(points[i] + ((y - points[i + 1]) * (points[k] - points[i])) / (points[k + 1] - points[i + 1]));
      crossings.sort((a, b) => a - b);
      for (let c = 0; c + 1 < crossings.length; c += 2) for (let i = Math.max(0, Math.ceil(column(crossings[c]))), last = Math.min(nx - 1, Math.floor(column(crossings[c + 1]))); i <= last; i++) put(j * nx + i);
    }
  }

  const penAt = new Uint8Array(nx * ny), copper = new Uint8Array(nx * ny);
  cover(fill, penMm / 2, (cell, clear) => { penAt[cell] = clear ? EMPTY : COPPER; });
  cover(fill, 0, (cell, clear) => { copper[cell] = clear ? EMPTY : COPPER; });
  const next: number[] = [], reach = (cell: number) => { if (penAt[cell] === COPPER) { penAt[cell] = REACHED; next.push(cell); } };
  cover(own, -penMm / 2, reach);
  if (!mayTest(0)) return null;
  for (let cell = next.pop(); cell !== undefined; cell = next.pop()) {
    const i = cell % nx;
    if (i > 0) reach(cell - 1);
    if (i < nx - 1) reach(cell + 1);
    if (cell >= nx) reach(cell - nx);
    if (cell < penAt.length - nx) reach(cell + nx);
  }

  const penCells = Math.ceil(penMm / 2 / cellMm);
  // Copper the pen has drawn lies within half a pen of where its middle has been: along each row first, then each column.
  const besideReach = new Uint8Array(nx * ny), drawn = new Uint8Array(nx * ny);
  const spread = (from: Uint8Array, marked: number, into: Uint8Array, start: number, step: number, count: number) => {
    for (const [first, way] of [[0, 1], [count - 1, -1]]) for (let k = first, since = Infinity; k >= 0 && k < count; k += way) {
      const cell = start + k * step;
      since = from[cell] === marked ? 0 : since + 1;
      if (since <= penCells) into[cell] = 1;
    }
  };
  for (let j = 0; j < ny; j++) spread(penAt, REACHED, besideReach, j * nx, 1, nx);
  for (let i = 0; i < nx; i++) spread(besideReach, 1, drawn, i, nx, ny);
  const isIsland = (i: number, j: number) => copper[j * nx + i] === COPPER && !drawn[j * nx + i];
  const strokes: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!isIsland(i, j)) continue;
    const from = i;
    while (i + 1 < nx && isIsland(i + 1, j)) i++;
    const y = y0 + (j + 0.5) * cellMm;
    strokes.push(x0 + (from + 0.5) * cellMm, y, x0 + (i + 0.5) * cellMm, y, 2 * cellMm);
  }
  return strokes;
}
