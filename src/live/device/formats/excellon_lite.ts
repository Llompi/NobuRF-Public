/**
 * A forgiving Excellon drill reader for the bench (the solver's is
 * src/import/excellon.ts, which takes only decimal coordinates). Reads tool
 * sizes, hits and slot starts in decimal or in implied-decimal formats with
 * leading or trailing zeros, and whether each tool is plated, from the X2
 * attributes, Altium's ;TYPE= comments or the file's own function. Says what
 * it had to assume about the number format.
 */
import { arcTo } from './board_ink';

export interface DrillRead {
  /** x y diameterMm plated(0|1) per hit, mm. */
  holes: number[];
  /** x0 y0 x1 y1 diameterMm per slot, and per straight piece of a routed path; its first point is a hit in holes too. */
  slots: number[];
  /** What it assumed, e.g. the number format when the header does not give one. */
  assumed: string[];
}

export const looksLikeDrill = (text: string) => /^\s*(%\s*)?M48\b/m.test(text.slice(0, 2000)) || /^\s*(INCH|METRIC)\s*,\s*[LT]Z/m.test(text.slice(0, 2000));

/** Holes read from one file at most (a dense 8-layer board has some tens of thousands). */
const MAX_HOLES = 200_000;

/** Points along a routed arc, its start left out: about the middle I and J give from its start, or with the radius A gives and at most a half turn. */
function arcCut(x0: number, y0: number, x1: number, y1: number, clockwise: boolean, [i, j, radius]: Array<number | null>): number[] {
  if (i !== null || j !== null) return arcTo(x0, y0, x1, y1, x0 + (i ?? 0), y0 + (j ?? 0), clockwise);
  const chord = Math.hypot(x1 - x0, y1 - y0);
  if (!radius || !chord) return [x1, y1];
  // Turning clockwise, the middle is to the right of the way from start to end.
  const out = (Math.sqrt(Math.max(0, radius ** 2 - (chord / 2) ** 2)) / chord) * (clockwise ? 1 : -1);
  return arcTo(x0, y0, x1, y1, (x0 + x1) / 2 + out * (y1 - y0), (y0 + y1) / 2 - out * (x1 - x0), clockwise);
}

export function readDrill(text: string, fileName: string): DrillRead {
  const lines = text.split(/\r?\n/);
  let toMm = 25.4, unitsSaid = false;
  let zeros: 'LZ' | 'TZ' | null = null;
  let intDigits = 0, decDigits = 0;
  let filePlated = !/npth|non.?plated|unplated/i.test(fileName);
  let pendingPlated: boolean | null = null;
  const tools = new Map<number, { d: number; plated: boolean }>();
  let tool: { d: number; plated: boolean } | null = null;
  let x = 0, y = 0;
  /** How the next coordinates are meant: 'drill' for a hole, or the routing code that stays on until another: 0 move, 1 cut, 2 and 3 cut round, clockwise and counter. */
  let motion: 'drill' | 0 | 1 | 2 | 3 = 'drill';
  const holes: number[] = [], slots: number[] = [];
  let sawImplied = false, overflow = false;

  /** A coordinate with no decimal point, in the header's format (or the usual 2.4 inch / 3.3 mm, reported). */
  const implied = (v: string) => {
    sawImplied = true;
    const neg = v.startsWith('-'), digits = v.replace(/^[-+]/, '');
    const iD = intDigits || (toMm === 1 ? 3 : 2), dD = decDigits || (toMm === 1 ? 3 : 4);
    const n = (zeros === 'LZ' ? Number(digits.padEnd(iD + dD, '0')) : Number(digits)) / 10 ** dD;
    return (neg ? -n : n) * toMm;
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith(';')) {
      const fmt = /FILE_FORMAT=(\d):(\d)/.exec(line) ?? /FORMAT=\{(\d):(\d)/.exec(line);
      if (fmt) { intDigits = Number(fmt[1]); decDigits = Number(fmt[2]); }
      if (/TF\.FileFunction,NonPlated/i.test(line)) filePlated = false;
      if (/TF\.FileFunction,Plated/i.test(line)) filePlated = true;
      if (/TA\.AperFunction,NonPlated|TYPE=NON_PLATED/i.test(line)) pendingPlated = false;
      else if (/TA\.AperFunction,Plated|TYPE=PLATED/i.test(line)) pendingPlated = true;
      continue;
    }
    const units = /^(INCH|METRIC)\s*(?:,\s*(LZ|TZ))?(?:,\s*(0+)\.(0+))?/.exec(line);
    if (units) {
      toMm = units[1] === 'INCH' ? 25.4 : 1; unitsSaid = true;
      if (units[2]) zeros = units[2] as 'LZ' | 'TZ';
      if (units[3]) { intDigits = units[3].length; decDigits = units[4].length; }
      continue;
    }
    if (line === 'M71') { toMm = 1; unitsSaid = true; continue; }
    if (line === 'M72') { toMm = 25.4; unitsSaid = true; continue; }
    const def = /^T0*(\d+)(?:F[\d.]+|S[\d.]+|B[\d.]+|H[\d.]+|Z[-+\d.]+)*C([\d.]+)/.exec(line);
    if (def) { tools.set(Number(def[1]), { d: Number(def[2]) * toMm, plated: pendingPlated ?? filePlated }); pendingPlated = null; continue; }
    const pick = /^T0*(\d+)$/.exec(line);
    if (pick) { tool = tools.get(Number(pick[1])) ?? null; motion = 'drill'; continue; }
    if (/^M1[67]$/.test(line)) { motion = 'drill'; continue; } // the tool is lifted out of its cut
    const code = /^G0*([0-35])(?=[A-Z]|$)/.exec(line);
    if (code) motion = code[1] === '5' ? 'drill' : (Number(code[1]) as 0 | 1 | 2 | 3);
    const again = /^R(\d+)(?:X([-+]?[\d.]+))?(?:Y([-+]?[\d.]+))?$/.exec(line);
    if (again && tool) {
      // Repeat the last hole n times, stepping by X and Y (in the file's own number format).
      const step = (v: string | undefined) => (v === undefined ? 0 : v.includes('.') ? Number(v) * toMm : implied(v));
      const sx = step(again[2]), sy = step(again[3]);
      for (let k = 0; k < Number(again[1]) && holes.length < MAX_HOLES * 4; k++) { x += sx; y += sy; holes.push(x, y, tool.d, tool.plated ? 1 : 0); }
      continue;
    }
    if (/^(G0*[0-35])?[XY]/.test(line) && tool) {
      const num = (v: string) => (v.includes('.') ? Number(v) * toMm : implied(v));
      // A slot (G85) starts where its first coordinates are; the bench marks it there.
      const [first, slotEnd] = line.split('G85'), fromX = x, fromY = y;
      const fx = /X([-+]?[\d.]+)/.exec(first), fy = /Y([-+]?[\d.]+)/.exec(first);
      if (fx) x = num(fx[1]);
      if (fy) y = num(fy[1]);
      // A routed path marks where the tool goes in (G00) and cuts from there (G01).
      if (motion === 1 || motion === 2 || motion === 3) {
        const cut = motion === 1 ? [x, y] : arcCut(fromX, fromY, x, y, motion === 2, ['I', 'J', 'A'].map((letter) => { const v = new RegExp(`${letter}([-+]?[\\d.]+)`).exec(first); return v ? num(v[1]) : null; }));
        for (let k = 0, px = fromX, py = fromY; k < cut.length && slots.length < MAX_HOLES * 5; k += 2) { slots.push(px, py, cut[k], cut[k + 1], tool.d); [px, py] = [cut[k], cut[k + 1]]; }
        continue;
      }
      if (slotEnd !== undefined && slots.length < MAX_HOLES * 5) {
        const ex = /X([-+]?[\d.]+)/.exec(slotEnd), ey = /Y([-+]?[\d.]+)/.exec(slotEnd);
        slots.push(x, y, ex ? num(ex[1]) : x, ey ? num(ey[1]) : y, tool.d);
      }
      if (holes.length < MAX_HOLES * 4) holes.push(x, y, tool.d, tool.plated ? 1 : 0); else overflow = true;
    }
  }
  const assumed: string[] = [];
  if (!unitsSaid) assumed.push(`${fileName}: no unit in the header, read as inches.`);
  if (sawImplied && (!intDigits || !zeros)) assumed.push(`${fileName}: coordinates without a decimal point and ${!intDigits ? 'no stated format' : 'no LZ/TZ'}, read as ${toMm === 1 ? '3.3 mm' : '2.4 inch'} with ${zeros === 'LZ' ? 'leading zeros kept' : 'leading zeros left off'}.`);
  if (overflow || holes.length >= MAX_HOLES * 4) assumed.push(`${fileName}: more than ${MAX_HOLES} holes; the rest left out.`);
  return { holes, slots, assumed };
}
