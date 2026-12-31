/**
 * A forgiving Gerber (RS-274X) reader for the bench. The solver's reader
 * (src/import/gerber.ts) refuses anything it can't place to the micron,
 * because a solve built on a guess is wrong in a way nobody sees. The bench
 * only draws a board and sorts its parts, so this one reads what real CAM
 * output holds (old Eagle and Altium files with %OF, G74 quarter arcs, arcs
 * whose ends sit a hair off the circle, step-and-repeat) and counts what it
 * passes over, so the import card can say so.
 *
 * Out, in mm with y up: drawn strokes (center line and pen width), flashed
 * pads (as their aperture's bounding box), filled regions as polygons, the
 * file's FileFunction attribute when it has one, and the same shapes again as
 * the picture they draw: in turn, cut-outs and each aperture's own shape kept.
 */
import { emptyBox, growBox, type Box } from './board_design';
import { InkBuilder, ROUND, type InkRun } from './board_ink';

export interface GerberLayer {
  /** What the file left unstated and the reader assumed (units, number format), in words for the report. */
  assumed: string[];
  /** x0 y0 x1 y1 widthMm per drawn stroke (arcs come as short chords). */
  strokes: number[];
  /** x y wMm hMm round(0|1) per flash. */
  flashes: number[];
  /** Dark regions (G36/G37), each a flat x y list. */
  regions: number[][];
  /** The layer as drawn, for the board's face. */
  ink: InkBuilder;
  /** Shapes drawn in clear polarity (cut-outs), which strokes, flashes and regions leave out. */
  clear: number;
  /** %TF.FileFunction, e.g. "Copper,L1,Top" or "Profile,NP". */
  fileFunction: string | null;
  bounds: Box;
  /** Things read past, with how many times: "%IP NEG image polarity" -> 1. */
  passedOver: Map<string, number>;
}

type Aperture = { w: number; h: number; round: boolean; pen: number; shapes: InkRun<number[]>[] };

/** Most degrees per chord when an arc is drawn as straight pieces. */
const ARC_STEP_DEG = 10;
/** Caps against hostile files: a macro outline's vertices, and step-and-repeat cells (a panel of 400 boards is plenty). */
const MAX_OUTLINE_VERTICES = 10000;
const MAX_REPEAT_CELLS = 400;
/** Shapes a step-and-repeat block may add in all (a few million is already a dense panel). */
const MAX_REPEAT_SHAPES = 2_000_000;

/** Evaluate an aperture-macro expression: numbers, $n, + - x / and parentheses. */
function evalExpr(src: string, vars: number[]): number {
  let i = 0;
  const s = src.replace(/\s+/g, '');
  const atom = (): number => {
    if (s[i] === '(') { i++; const v = sum(); i++; return v; }
    if (s[i] === '-') { i++; return -atom(); }
    if (s[i] === '+') { i++; return atom(); }
    if (s[i] === '$') { i++; const m = /^\d+/.exec(s.slice(i)); if (!m) return NaN; i += m[0].length; return vars[Number(m[0])] ?? 0; }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (!m) return NaN;
    i += m[0].length;
    return Number(m[0]);
  };
  const prod = (): number => { let v = atom(); while (s[i] === 'x' || s[i] === 'X' || s[i] === '/') { const op = s[i++]; const r = atom(); v = op === '/' ? v / r : v * r; } return v; };
  const sum = (): number => { let v = prod(); while (s[i] === '+' || s[i] === '-') { const op = s[i++]; const r = prod(); v = op === '+' ? v + r : v - r; } return v; };
  return sum();
}

/** A macro's primitives with these parameters, each as its evaluated numbers (the first is its code). */
function macroPrimitives(body: string[], params: number[]): number[][] {
  const vars = [0, ...params], out: number[][] = [];
  for (const raw of body) {
    const line = raw.trim();
    if (!line || line.startsWith('0')) continue; // comment primitive
    const asg = /^\$(\d+)=(.+)$/.exec(line);
    if (asg) vars[Number(asg[1])] = evalExpr(asg[2], vars);
    else out.push(line.split(',').map((t) => evalExpr(t, vars)));
  }
  return out;
}

const radians = (deg: number) => ((deg || 0) * Math.PI) / 180;

/** A regular polygon's corners about (cx, cy), the first at angleRad. */
const regularPolygon = (cx: number, cy: number, diameter: number, corners: number, angleRad: number) =>
  Array.from({ length: Math.min(corners, 72) }, (_, k) => [cx + (diameter / 2) * Math.cos(angleRad + (2 * Math.PI * k) / corners), cy + (diameter / 2) * Math.sin(angleRad + (2 * Math.PI * k) / corners)]).flat();

/** Draws an outline of four square corners (the middle of KiCad's rounded rectangles) as a pad; false for any other. */
function boxAsPad(ink: InkBuilder, points: number[]): boolean {
  if (points.length !== 10 || points[0] !== points[8] || points[1] !== points[9]) return false;
  const [ax, ay, bx, by, cx, cy, dx, dy] = points, w = Math.hypot(bx - ax, by - ay), h = Math.hypot(cx - bx, cy - by), slackMm = 1e-3;
  if (Math.abs(ax + cx - bx - dx) > slackMm || Math.abs(ay + cy - by - dy) > slackMm || Math.abs((bx - ax) * (cx - bx) + (by - ay) * (cy - by)) > slackMm * Math.max(w, h)) return false;
  ink.pad((ax + cx) / 2, (ay + cy) / 2, w, h, Math.atan2(by - ay, bx - ax), 0);
  return true;
}

/** A macro's own shape about its flash point, mm. */
function macroInk(primitives: number[][], toMm: number): InkBuilder {
  const ink = new InkBuilder();
  for (const f of primitives) {
    // Each primitive is drawn about the origin and turned with it by its own angle; code 6 and 7 have no exposure of their own.
    const shape = new InkBuilder(), mm = (k: number) => f[k] * toMm;
    let deg = 0, clear = f[1] === 0;
    switch (f[0]) {
      case 1: shape.pad(mm(3), mm(4), mm(2), mm(2), 0, ROUND); deg = f[5]; break;
      case 20: case 2: { const dx = mm(5) - mm(3), dy = mm(6) - mm(4); shape.pad((mm(3) + mm(5)) / 2, (mm(4) + mm(6)) / 2, Math.hypot(dx, dy), mm(2), Math.atan2(dy, dx), 0); deg = f[7]; break; }
      case 21: shape.pad(mm(4), mm(5), mm(2), mm(3), 0, 0); deg = f[6]; break;
      case 22: shape.pad(mm(4) + mm(2) / 2, mm(5) + mm(3) / 2, mm(2), mm(3), 0, 0); deg = f[6]; break;
      case 4: { const n = Math.min(f[2], MAX_OUTLINE_VERTICES); const outline = f.slice(3, 5 + 2 * n).map((v) => v * toMm); if (!boxAsPad(shape, outline)) shape.polygon(outline); deg = f[5 + 2 * f[2]]; break; }
      case 5: if (f[2] >= 3) shape.polygon(regularPolygon(mm(3), mm(4), mm(5), f[2], 0)); deg = f[6]; break;
      case 6: {
        clear = false; deg = f[9];
        const ring = (d: number) => { const p = regularPolygon(mm(1), mm(2), d, 72, 0); shape.path([...p, p[0], p[1]], mm(4)); };
        for (let k = 0, d = mm(3) - mm(4); k < Math.min(f[6], 20) && d > 0; k++, d -= 2 * (mm(4) + mm(5))) ring(d);
        shape.pad(mm(1), mm(2), mm(8), mm(7), 0, 0); shape.pad(mm(1), mm(2), mm(7), mm(8), 0, 0);
        break;
      }
      case 7: {
        clear = false; deg = f[6];
        // A thermal: a ring cut into four by a gap along each axis.
        const outer = mm(3) / 2, inner = mm(4) / 2, half = mm(5) / 2;
        const arcOf = (r: number, quarter: number) => { const trim = Math.asin(Math.min(1, half / r)); return Array.from({ length: 10 }, (_, k) => { const a = quarter * (Math.PI / 2) + trim + ((Math.PI / 2 - 2 * trim) * k) / 9; return [mm(1) + r * Math.cos(a), mm(2) + r * Math.sin(a)]; }); };
        if (inner > half) for (let q = 0; q < 4; q++) shape.polygon([...arcOf(outer, q), ...arcOf(inner, q).reverse()].flat());
        break;
      }
    }
    ink.place(shape.runs, 0, 0, radians(deg), false, clear);
  }
  return ink;
}

/** The bounding box (file units) of a macro's primitives, centered on the flash point. */
function macroBox(primitives: number[][]): Box {
  const box = emptyBox();
  const turn = (x: number, y: number, deg: number) => {
    const r = (deg * Math.PI) / 180;
    growBox(box, x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r));
  };
  // Round primitives turn about the macro origin, so only their middle moves.
  const disc = (cx: number, cy: number, radius: number, deg: number) => {
    const r = (deg * Math.PI) / 180, x = cx * Math.cos(r) - cy * Math.sin(r), y = cx * Math.sin(r) + cy * Math.cos(r);
    growBox(box, x - radius, y - radius);
    growBox(box, x + radius, y + radius);
  };
  for (const f of primitives) {
    switch (f[0]) {
      case 1: disc(f[3], f[4], f[2] / 2, f[5] || 0); break;
      case 20: case 2: { const hw = f[2] / 2; for (const [x, y] of [[f[3], f[4]], [f[5], f[6]]]) { turn(x - hw, y - hw, f[7] || 0); turn(x + hw, y + hw, f[7] || 0); } break; }
      case 21: { const hw = f[2] / 2, hh = f[3] / 2; for (const sx of [-1, 1]) for (const sy of [-1, 1]) turn(f[4] + sx * hw, f[5] + sy * hh, f[6] || 0); break; }
      case 22: { for (const dx of [0, f[2]]) for (const dy of [0, f[3]]) turn(f[4] + dx, f[5] + dy, f[6] || 0); break; }
      case 4: { const n = Math.min(f[2], MAX_OUTLINE_VERTICES); for (let k = 0; k <= n; k++) turn(f[3 + 2 * k], f[4 + 2 * k], f[5 + 2 * n] || 0); break; }
      case 5: disc(f[3], f[4], f[5] / 2, f[6] || 0); break; // regular polygon inside this circle
      case 6: case 7: disc(f[1], f[2], f[3] / 2, f[0] === 7 ? f[6] || 0 : f[9] || 0); break;
    }
  }
  return box;
}

export function readGerber(text: string): GerberLayer {
  const out: GerberLayer = { assumed: [], strokes: [], flashes: [], regions: [], ink: new InkBuilder(), clear: 0, fileFunction: null, bounds: emptyBox(), passedOver: new Map() };
  const pass = (what: string) => out.passedOver.set(what, (out.passedOver.get(what) ?? 0) + 1);
  let toMm = 25.4; // inches until told otherwise
  let sawUnits = false, sawFormat = false;
  let intDigits = 2, decDigits = 4, trailing = false;
  const macros = new Map<string, string[]>();
  const apertures = new Map<number, Aperture>();
  let ap: Aperture | null = null;
  let x = 0, y = 0, mode: 1 | 2 | 3 = 1, quadrant: 'single' | 'multi' = 'single';
  let dark = true, region: number[] | null = null, regionOpen = false, lastD = 2;
  let repeat: { nx: number; ny: number; dx: number; dy: number; s: number; f: number; r: number; inkBefore: InkBuilder } | null = null;

  const coord = (v: string): number => {
    if (v.includes('.')) return Number(v) * toMm;
    let digits = v.replace(/^[+-]/, '');
    const neg = v.startsWith('-');
    if (trailing) digits = digits.padEnd(intDigits + decDigits, '0');
    const n = Number(digits) / 10 ** decDigits;
    return (neg ? -n : n) * toMm;
  };
  const addStroke = (x0: number, y0: number, x1: number, y1: number) => {
    out.ink.stroke(x0, y0, x1, y1, ap ? ap.pen : 0, !dark);
    if (!dark) { out.clear++; return; }
    out.strokes.push(x0, y0, x1, y1, ap ? ap.pen : 0);
    growBox(out.bounds, x0, y0); growBox(out.bounds, x1, y1);
  };
  const arcPoints = (x0: number, y0: number, x1: number, y1: number, i: number, j: number, cw: boolean): number[] => {
    let cx = x0 + i, cy = y0 + j;
    if (quadrant === 'single') {
      // G74: I and J carry no sign; the center is the one of four that keeps the sweep within a quarter turn.
      let best = Infinity;
      for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const ccx = x0 + sx * Math.abs(i), ccy = y0 + sy * Math.abs(j);
        let sweep = Math.atan2(y1 - ccy, x1 - ccx) - Math.atan2(y0 - ccy, x0 - ccx);
        if (cw) sweep = -sweep;
        sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const miss = Math.abs(Math.hypot(x1 - ccx, y1 - ccy) - Math.hypot(x0 - ccx, y0 - ccy)) + (sweep > Math.PI / 2 + 1e-6 ? 1e3 : 0);
        if (miss < best) { best = miss; cx = ccx; cy = ccy; }
      }
    }
    const r = Math.hypot(x0 - cx, y0 - cy);
    const a0 = Math.atan2(y0 - cy, x0 - cx);
    let sweep = Math.atan2(y1 - cy, x1 - cx) - a0;
    if (cw) { if (sweep >= 0) sweep -= 2 * Math.PI; } else if (sweep <= 0) sweep += 2 * Math.PI;
    if (quadrant === 'single' && Math.abs(sweep) > Math.PI) sweep = cw ? sweep + 2 * Math.PI : sweep - 2 * Math.PI;
    if (Math.hypot(x1 - x0, y1 - y0) < 1e-9 && quadrant === 'multi') sweep = cw ? -2 * Math.PI : 2 * Math.PI; // full circle
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / ((ARC_STEP_DEG * Math.PI) / 180)));
    const pts: number[] = [];
    for (let k = 1; k <= n; k++) {
      if (k === n) { pts.push(x1, y1); break; }
      const a = a0 + (sweep * k) / n;
      pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
    return pts;
  };

  const extended = (cmd: string) => {
    const c2 = cmd.slice(0, 2);
    if (c2 === 'FS') {
      const m = /^FS([LTD]?)([AI]?).*?X(\d)(\d)/.exec(cmd);
      if (m) { sawFormat = true; trailing = m[1] === 'T'; intDigits = Number(m[3]); decDigits = Number(m[4]); if (m[2] === 'I') pass('incremental coordinates (read as absolute)'); }
    } else if (c2 === 'MO') { sawUnits = true; toMm = cmd.startsWith('MOMM') ? 1 : 25.4; }
    else if (c2 === 'AD') {
      const m = /^ADD(\d+)([^,]+),?(.*)$/.exec(cmd);
      if (!m) return;
      const p = m[3] ? m[3].split('X').map(Number) : [];
      const name = m[2];
      let a: Omit<Aperture, 'shapes'>;
      const shapes = new InkBuilder(), wMm = p[0] * toMm, hMm = p[1] * toMm;
      if (name === 'C') { a = { w: p[0], h: p[0], round: true, pen: p[0] }; shapes.pad(0, 0, wMm, wMm, 0, ROUND); }
      else if (name === 'R') { a = { w: p[0], h: p[1], round: false, pen: Math.min(p[0], p[1]) }; shapes.pad(0, 0, wMm, hMm, 0, 0); }
      else if (name === 'O') { a = { w: p[0], h: p[1], round: true, pen: Math.min(p[0], p[1]) }; shapes.pad(0, 0, wMm, hMm, 0, ROUND); }
      else if (name === 'P') { a = { w: p[0], h: p[0], round: true, pen: p[0] }; if (p[1] >= 3) shapes.polygon(regularPolygon(0, 0, wMm, p[1], radians(p[2]))); }
      else {
        const body = macros.get(name);
        const primitives = body ? macroPrimitives(body, p) : [];
        const b = macroBox(primitives);
        shapes.place(macroInk(primitives, toMm).runs, 0, 0);
        if (shapes.runs.some((run) => run.clear)) pass(`aperture macro ${name} with a cut-out of its own (cuts whatever is under it as well)`);
        const w = Number.isFinite(b.x0) ? b.x1 - b.x0 : 0, h = Number.isFinite(b.y0) ? b.y1 - b.y0 : 0;
        if (!body) pass(`aperture macro ${name} used but never defined`);
        a = { w, h, round: false, pen: Math.min(w, h) };
      }
      apertures.set(Number(m[1]), { w: a.w * toMm, h: a.h * toMm, round: a.round, pen: a.pen * toMm, shapes: shapes.runs });
    } else if (c2 === 'LP') dark = cmd[2] !== 'C';
    else if (c2 === 'SR') {
      flushRepeat();
      const m = /^SR(?:X(\d+))?(?:Y(\d+))?(?:I([\d.]+))?(?:J([\d.]+))?/.exec(cmd)!;
      const nx = Number(m[1] ?? 1), ny = Number(m[2] ?? 1);
      if (nx * ny > MAX_REPEAT_CELLS) pass(`step-and-repeat of ${nx} x ${ny} copies (over ${MAX_REPEAT_CELLS}; drawn once)`);
      else if (nx > 1 || ny > 1) repeat = { nx, ny, dx: Number(m[3] ?? 0) * toMm, dy: Number(m[4] ?? 0) * toMm, s: out.strokes.length, f: out.flashes.length, r: out.regions.length, inkBefore: out.ink };
      if (repeat) out.ink = new InkBuilder(out.ink.budget);
    } else if (c2 === 'TF') { const m = /^TF\.FileFunction,(.*)$/.exec(cmd); if (m) out.fileFunction = m[1]; }
    else if (c2 === 'IP') { if (/NEG/.test(cmd)) pass('%IP NEG negative image (drawn as positive)'); }
    else if (['TA', 'TO', 'TD', 'IN', 'LN', 'OF', 'IR', 'AS', 'MI', 'SF', 'IO'].includes(c2)) {
      if ((c2 === 'OF' && !/^OF(A0(\.0*)?)?(B0(\.0*)?)?$/.test(cmd)) || (c2 === 'IR' && !/^IR0/.test(cmd)) || (c2 === 'SF' && !/^SFA1(\.0*)?B1(\.0*)?$/.test(cmd)) || (c2 === 'MI' && !/^MI(A0)?(B0)?$/.test(cmd))) pass(`%${c2} image transform (not applied)`);
    } else if (/^(LM|LR|LS)/.test(cmd)) pass(`%${c2} object transform (not applied)`);
    else if (c2 === 'AB') pass('%AB block aperture (not drawn)');
  };
  /** Close a step-and-repeat block: copy what it drew to each further cell. */
  const flushRepeat = () => {
    if (!repeat) return;
    const { nx, ny, dx, dy, s, f, r, inkBefore } = repeat, cell = out.ink.runs;
    repeat = null;
    out.ink = inkBefore;
    out.ink.place(cell, 0, 0);
    const strokes = out.strokes.slice(s), flashes = out.flashes.slice(f), regions = out.regions.slice(r);
    const shapes = (strokes.length / 5 + flashes.length / 5 + regions.length) * (nx * ny - 1);
    if (shapes > MAX_REPEAT_SHAPES) { pass(`step-and-repeat adding ${shapes} shapes (over ${MAX_REPEAT_SHAPES}; drawn once)`); return; }
    for (let ix = 0; ix < nx; ix++) for (let iy = 0; iy < ny; iy++) {
      if (!ix && !iy) continue;
      const ox = ix * dx, oy = iy * dy;
      out.ink.place(cell, ox, oy);
      for (let k = 0; k < strokes.length; k += 5) { out.strokes.push(strokes[k] + ox, strokes[k + 1] + oy, strokes[k + 2] + ox, strokes[k + 3] + oy, strokes[k + 4]); growBox(out.bounds, strokes[k] + ox, strokes[k + 1] + oy); growBox(out.bounds, strokes[k + 2] + ox, strokes[k + 3] + oy); }
      for (let k = 0; k < flashes.length; k += 5) { out.flashes.push(flashes[k] + ox, flashes[k + 1] + oy, flashes[k + 2], flashes[k + 3], flashes[k + 4]); growBox(out.bounds, flashes[k] + ox - flashes[k + 2] / 2, flashes[k + 1] + oy - flashes[k + 3] / 2); growBox(out.bounds, flashes[k] + ox + flashes[k + 2] / 2, flashes[k + 1] + oy + flashes[k + 3] / 2); }
      for (const g of regions) { const moved = g.map((v, q) => v + (q % 2 ? oy : ox)); out.regions.push(moved); for (let q = 0; q < moved.length; q += 2) growBox(out.bounds, moved[q], moved[q + 1]); }
    }
  };
  const closeContour = () => {
    if (region && region.length >= 6) { out.ink.polygon(region, !dark); if (dark) out.regions.push(region); else out.clear++; for (let k = 0; k < region.length; k += 2) growBox(out.bounds, region[k], region[k + 1]); }
    region = null;
  };

  const word = (cmd: string) => {
    if (cmd.startsWith('G04') || cmd.startsWith('G4 ')) return; // comment
    if (cmd === 'M02' || cmd === 'M00' || cmd === 'M01') return;
    let rest = cmd;
    // Any number of G codes ahead of the coordinates.
    for (let g = /^G0*(\d+)/.exec(rest); g; g = /^G0*(\d+)/.exec(rest)) {
      const code = Number(g[1]);
      rest = rest.slice(g[0].length);
      if (code === 1 || code === 2 || code === 3) mode = code as 1 | 2 | 3;
      else if (code === 74) quadrant = 'single';
      else if (code === 75) quadrant = 'multi';
      else if (code === 36) { regionOpen = true; region = null; }
      else if (code === 37) { closeContour(); regionOpen = false; }
      else if (code === 70) toMm = 25.4;
      else if (code === 71) toMm = 1;
      else if (code === 54 || code === 55 || code === 90) { /* aperture prefix, absolute */ }
      else if (code === 91) pass('G91 incremental coordinates (read as absolute)');
    }
    const sel = /^D0*(\d+)$/.exec(rest);
    if (sel && Number(sel[1]) >= 10) { ap = apertures.get(Number(sel[1])) ?? null; if (!ap) pass(`aperture D${sel[1]} used but never defined (its flashes left out)`); return; }
    const m = /^(?:X([+-]?[\d.]+))?(?:Y([+-]?[\d.]+))?(?:I([+-]?[\d.]+))?(?:J([+-]?[\d.]+))?(?:D0*([123]))?$/.exec(rest);
    if (!m || rest === '') return;
    const nx = m[1] !== undefined ? coord(m[1]) : x, ny = m[2] !== undefined ? coord(m[2]) : y;
    const i = m[3] !== undefined ? coord(m[3]) : 0, j = m[4] !== undefined ? coord(m[4]) : 0;
    const d = m[5] ? Number(m[5]) : lastD; // old files leave the D code modal
    lastD = d;
    if (d === 2) { if (regionOpen) { closeContour(); } x = nx; y = ny; return; }
    if (d === 3) {
      if (!ap) { x = nx; y = ny; return; }
      out.ink.place(ap.shapes, nx, ny, 0, false, !dark, true);
      if (!dark) out.clear++;
      else { out.flashes.push(nx, ny, ap.w, ap.h, ap.round ? 1 : 0); growBox(out.bounds, nx - ap.w / 2, ny - ap.h / 2); growBox(out.bounds, nx + ap.w / 2, ny + ap.h / 2); }
      x = nx; y = ny; return;
    }
    if (d !== 1) return;
    const pts = mode === 1 ? [nx, ny] : arcPoints(x, y, nx, ny, i, j, mode === 2);
    if (regionOpen) {
      region ??= [x, y];
      region.push(...pts);
    } else {
      let px = x, py = y;
      for (let k = 0; k < pts.length; k += 2) { addStroke(px, py, pts[k], pts[k + 1]); px = pts[k]; py = pts[k + 1]; }
    }
    x = nx; y = ny;
  };

  // Split into %extended% blocks (each holding *-ended commands) and *-ended word commands.
  let k = 0, nextPct = text.indexOf('%'), nextStar = text.indexOf('*');
  while (k < text.length) {
    const c = text[k];
    if (c === '%') {
      const end = text.indexOf('%', k + 1);
      if (end < 0) break;
      const block = text.slice(k + 1, end).replace(/[\r\n]/g, '');
      if (block.startsWith('AM')) {
        const parts = block.split('*');
        macros.set(parts[0].slice(2), parts.slice(1).filter(Boolean));
      } else for (const cmd of block.split('*')) if (cmd) extended(cmd);
      k = end + 1;
    } else if (c === '\n' || c === '\r' || c === ' ' || c === '\t') k++;
    else {
      if (nextStar >= 0 && nextStar < k) nextStar = text.indexOf('*', k);
      let end = nextStar;
      if (nextPct >= 0 && nextPct < k) nextPct = text.indexOf('%', k);
      if (end < 0) end = text.length;
      if (nextPct >= 0 && nextPct < end) { k = nextPct; continue; }
      word(text.slice(k, end).replace(/\s+/g, ''));
      k = end + 1;
    }
  }
  flushRepeat();
  if (out.ink.budget.isSpent) pass('flashed or repeated shapes past a million (the rest not drawn on the board\'s face)');
  if (!sawUnits) out.assumed.push('units not stated, read as inches');
  if (!sawFormat) out.assumed.push('number format not stated, read as 2.4 with leading zeros left off');
  return out;
}

/** True when text looks like a Gerber file (format statement or aperture definitions near the top). */
export const looksLikeGerber = (text: string) => /%FS[LTD]?[AI]?.*X\d\dY\d\d/.test(text.slice(0, 4000)) || /%ADD\d+/.test(text.slice(0, 20000));
