/**
 * A KiCad board (.kicad_pcb, KiCad 6 to 9) read into the bench's Device: the
 * board outline from Edge.Cuts, thickness and copper layer count, every
 * footprint as a part sized from its pads (or courtyard), mounting holes as
 * screws, and the patch kept on the board. Parts' power is a guess from the
 * reference and value; the screen says so and lets the person change it.
 */
import { poursAroundPatch } from './pour_import';
import type { Device, Part, PartKind } from './device';

type SExpr = string | SExpr[];

/** Parse KiCad's s-expression text. Strings keep their quotes off. */
export function parseSExpr(text: string): SExpr {
  let i = 0;
  const stack: SExpr[][] = [[]];
  while (i < text.length) {
    const c = text[i];
    if (c === '(') { const l: SExpr[] = []; stack[stack.length - 1].push(l); stack.push(l); i++; }
    else if (c === ')') { stack.pop(); if (!stack.length) throw new Error('kicad: unbalanced parentheses'); i++; }
    else if (c === '"') {
      let j = i + 1, s = '';
      while (j < text.length && text[j] !== '"') { if (text[j] === '\\') j++; s += text[j]; j++; }
      stack[stack.length - 1].push(s);
      i = j + 1;
    } else if (/\s/.test(c)) i++;
    else {
      let j = i;
      while (j < text.length && !/[\s()]/.test(text[j])) j++;
      stack[stack.length - 1].push(text.slice(i, j));
      i = j;
    }
  }
  if (stack.length !== 1) throw new Error('kicad: unbalanced parentheses');
  const top = stack[0][0];
  if (!Array.isArray(top)) throw new Error('kicad: not an s-expression');
  return top;
}

const isList = (x: SExpr): x is SExpr[] => Array.isArray(x);
const head = (x: SExpr) => (isList(x) && typeof x[0] === 'string' ? x[0] : '');
const kids = (x: SExpr, name: string) => (isList(x) ? x.filter((k) => head(k) === name) as SExpr[][] : []);
const kid = (x: SExpr, name: string) => kids(x, name)[0];
const num = (x: SExpr | undefined) => (typeof x === 'string' ? Number(x) : NaN);

interface Box { x0: number; y0: number; x1: number; y1: number }
const grow = (b: Box, x: number, y: number) => { b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); };
const emptyBox = (): Box => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const okBox = (b: Box) => Number.isFinite(b.x0) && b.x1 > b.x0 && b.y1 > b.y0;

/** The reference (R1, U3) and value of a footprint, from KiCad 8+ properties or KiCad 6/7 fp_text. */
function refValue(fp: SExpr[]): { ref: string; value: string } {
  let ref = '', value = '';
  for (const p of kids(fp, 'property')) { if (p[1] === 'Reference') ref = String(p[2]); if (p[1] === 'Value') value = String(p[2]); }
  for (const t of kids(fp, 'fp_text')) { if (t[1] === 'reference') ref ||= String(t[2]); if (t[1] === 'value') value ||= String(t[2]); }
  return { ref, value };
}

/** What a footprint is, its height and a power guess, from its reference, value and library name. */
export function classify(ref: string, value: string, lib: string): { kind: PartKind | 'hole' | 'antenna' | 'skip'; heightMm: number; watts: number } {
  const all = `${ref} ${value} ${lib}`;
  if (/^(AE|ANT)\d/i.test(ref) || /RF_Antenna|Antenna/i.test(lib)) return { kind: 'antenna', heightMm: 0, watts: 0 };
  if (/MountingHole/i.test(lib) || /^H\d/.test(ref)) return { kind: 'hole', heightMm: 0, watts: 0 };
  if (/^BT\d|battery|CR20|CR16|18650/i.test(all)) return { kind: 'battery', heightMm: 5, watts: 0 };
  if (/^(J|P|CN|USB)\d/i.test(ref) || /USB|Connector|Header|Jack/i.test(lib)) return { kind: 'connector', heightMm: 3.2, watts: 0 };
  if (/LDO|regulat|AMS1117|LM1117|TPS[0-9]|AP2112|MCP1700|LM78|buck|boost/i.test(all)) return { kind: 'regulator', heightMm: 1.6, watts: 0.4 };
  if (/^(U|IC)\d/i.test(ref)) return { kind: 'chip', heightMm: 1.2, watts: /ESP32|nRF|STM32|RP2040|CC2[56]/i.test(all) ? 0.35 : 0.1 };
  if (/^(Q|D|L)\d/i.test(ref)) return { kind: 'chip', heightMm: 1, watts: 0.05 };
  return { kind: 'skip', heightMm: 0, watts: 0 };
}

export interface KicadImport { device: Device; notes: string[] }

/**
 * A board's copper as drawn, in bench mm (y up): kept out of the Device, which is cloned and compared often, and
 * looked up by the id in device.art.
 *  traces: x0 y0 x1 y1 widthMm back(0|1) per track; vias: x y diameterMm drillMm; pads: x y wMm hMm angleRad round(0|1);
 *  pours: filled zone outlines as flat x y lists, with back(0|1).
 */
export interface BoardArt { traces: Float32Array; vias: Float32Array; pads: Float32Array; pours: Array<{ pts: Float32Array; back: boolean }> }
const ARTS = new Map<string, BoardArt>();
let artCount = 0;
export const boardArt = (id: string | undefined): BoardArt | undefined => (id ? ARTS.get(id) : undefined);
/** Keep a board's copper under an id (a scene file brings it back); the oldest is dropped past four boards. */
export function registerBoardArt(id: string, art: BoardArt): void {
  ARTS.set(id, art);
  if (ARTS.size > 4) ARTS.delete(ARTS.keys().next().value as string);
}

/**
 * Read a .kicad_pcb into a Device built on `base` (whose patch antenna, vents,
 * case and air settings are kept). Small passives (R, C) are skipped; they
 * neither heat nor block the air at this scale.
 */
/** Largest board the bench takes: a side in mm, and the area in mm² (the cost of a live solve goes with the area). */
export const MAX_BOARD_MM = 320;
export const MAX_BOARD_AREA_MM2 = 40_000;

export function importKicad(text: string, base: Device): KicadImport {
  const pcb = parseSExpr(text);
  if (head(pcb) !== 'kicad_pcb') throw new Error('This is not a KiCad board file (.kicad_pcb)');
  const notes: string[] = [];
  const thickness = num(kid(kid(pcb, 'general') ?? [], 'thickness')?.[1]) || 1.6;
  const copper = (kid(pcb, 'layers') ?? []).filter((l) => isList(l) && /\.Cu$/.test(String(l[1]))).length || 2;

  // Outline: every Edge.Cuts line, rect, arc and polygon point.
  const edge = emptyBox();
  for (const g of (pcb as SExpr[]).filter(isList)) {
    if (!/^gr_(line|rect|arc|poly|circle)$/.test(head(g)) || kid(g, 'layer')?.[1] !== 'Edge.Cuts') continue;
    for (const k of ['start', 'end', 'mid']) { const p = kid(g, k); if (p) grow(edge, num(p[1]), num(p[2])); }
    for (const xy of kids(kid(g, 'pts') ?? [], 'xy')) grow(edge, num(xy[1]), num(xy[2]));
    if (head(g) === 'gr_circle') { const c = kid(g, 'center'), e = kid(g, 'end'); if (c && e) { const r = Math.hypot(num(e[1]) - num(c[1]), num(e[2]) - num(c[2])); grow(edge, num(c[1]) - r, num(c[2]) - r); grow(edge, num(c[1]) + r, num(c[2]) + r); } }
  }
  const footprints = kids(pcb, 'footprint').concat(kids(pcb, 'module'));
  if (!okBox(edge)) {
    for (const fp of footprints) { const at = kid(fp, 'at'); if (at) grow(edge, num(at[1]), num(at[2])); }
    if (!okBox(edge)) throw new Error('The board has no Edge.Cuts outline and no footprints');
    edge.x0 -= 5; edge.y0 -= 5; edge.x1 += 5; edge.y1 += 5;
    notes.push('No board outline on Edge.Cuts, so the board was drawn around the parts.');
  }
  const L = edge.x1 - edge.x0, W = edge.y1 - edge.y0;
  // The bench grids the board at 1 mm and solves it live; past this size the tab would stall.
  if (L > MAX_BOARD_MM || W > MAX_BOARD_MM || L * W > MAX_BOARD_AREA_MM2) throw new Error(`This board is ${L.toFixed(0)} × ${W.toFixed(0)} mm; the bench takes boards up to ${MAX_BOARD_MM} mm on a side and ${MAX_BOARD_AREA_MM2 / 100} cm² in all`);
  // KiCad's y runs down the page; the bench's runs up.
  const toBench = (x: number, y: number) => ({ x: x - edge.x0, y: edge.y1 - y });

  const parts: Part[] = [], screws: Device['screws'] = [];
  let antennaAt: { x: number; y: number } | null = null;
  const ids = new Set<string>();
  for (const fp of footprints) {
    const lib = String(fp[1] ?? '');
    const { ref, value } = refValue(fp);
    const c = classify(ref, value, lib);
    if (c.kind === 'skip') continue;
    const at = kid(fp, 'at');
    const ax = num(at?.[1]), ay = num(at?.[2]), rot = ((num(at?.[3]) || 0) * Math.PI) / 180;
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
    if (c.kind === 'hole') { const p = toBench(ax, ay); if (p.x >= 0 && p.y >= 0 && p.x <= L && p.y <= W) screws.push({ xMm: p.x, yMm: p.y }); continue; }
    if (c.kind === 'antenna') { const p = toBench(ax, ay); antennaAt ??= { x: p.x, y: p.y }; continue; }
    // Size from the courtyard if drawn, else from the pads (centers plus half their size).
    const local = emptyBox();
    for (const g of (fp as SExpr[]).filter(isList)) {
      if (!/^fp_(line|rect|poly)$/.test(head(g)) || !/CrtYd/.test(String(kid(g, 'layer')?.[1] ?? ''))) continue;
      for (const k of ['start', 'end']) { const p = kid(g, k); if (p) grow(local, num(p[1]), num(p[2])); }
      for (const xy of kids(kid(g, 'pts') ?? [], 'xy')) grow(local, num(xy[1]), num(xy[2]));
    }
    if (!okBox(local)) for (const pad of kids(fp, 'pad')) {
      const pa = kid(pad, 'at'), sz = kid(pad, 'size');
      if (!pa || !sz) continue;
      const hx = num(sz[1]) / 2, hy = num(sz[2]) / 2;
      grow(local, num(pa[1]) - hx, num(pa[2]) - hy); grow(local, num(pa[1]) + hx, num(pa[2]) + hy);
    }
    if (!okBox(local)) continue;
    // Rotate the local box's corners into board space and take their bounds.
    const world = emptyBox();
    for (const [lx, ly] of [[local.x0, local.y0], [local.x1, local.y0], [local.x0, local.y1], [local.x1, local.y1]]) {
      // KiCad rotates footprints counterclockwise on screen, with y down.
      const x = ax + lx * Math.cos(rot) + ly * Math.sin(rot), y = ay - lx * Math.sin(rot) + ly * Math.cos(rot);
      const p = toBench(x, y);
      grow(world, p.x, p.y);
    }
    let id = (ref || `${c.kind}${parts.length + 1}`).replace(/[^A-Za-z0-9_]/g, '');
    while (ids.has(id)) id += '_';
    ids.add(id);
    parts.push({
      id, kind: c.kind, label: value ? `${ref} ${value}` : ref,
      xMm: world.x0, yMm: world.y0, wMm: Math.max(1, world.x1 - world.x0), dMm: Math.max(1, world.y1 - world.y0),
      heightMm: c.heightMm, watts: c.watts,
    });
  }
  if (parts.some((p) => p.watts > 0)) notes.push('Power per part is a guess from its name. Set the actual figures where you know them.');
  else notes.push('No part here is known to draw power, so the heat view stays cool until you set some.');

  // A board with an antenna footprint gets the bench's 2.4 GHz patch centered there, on this board's thickness;
  // a board without one has no radio on the bench.
  const a = base.antenna;
  const at = antennaAt as { x: number; y: number } | null;
  const antenna = at
    ? { ...a, hMm: thickness, xMm: Math.min(Math.max(0, at.x - a.lMm / 2), Math.max(0, L - a.lMm)), yMm: Math.min(Math.max(0, at.y - a.wMm / 2), Math.max(0, W - a.wMm)) }
    : { ...a, hMm: thickness };
  if (at) notes.push('The antenna footprint is drawn as the bench\'s 2.4 GHz patch, on this board\'s thickness.');
  else notes.push('No antenna footprint, so the radio view is off for this board.');
  const art = copperArt(pcb, footprints, toBench);
  const artId = `kicad-${++artCount}`;
  registerBoardArt(artId, art);
  const title = String(kid(kid(pcb, 'title_block') ?? [], 'title')?.[1] ?? '').trim();
  const device: Device = {
    ...base,
    board: { lengthMm: L, widthMm: W, thicknessMm: thickness, copperLayers: copper },
    parts,
    antenna,
    hasAntenna: !!at,
    name: title || undefined,
    art: artId,
    inlet: base.inlet ? { yMm: W / 2, openMm: Math.min(base.inlet.openMm, W) } : null,
    outlet: base.outlet ? { yMm: W / 2, openMm: Math.min(base.outlet.openMm, W) } : null,
    screws: screws.length ? screws : [{ xMm: 3, yMm: 3 }, { xMm: L - 3, yMm: 3 }, { xMm: 3, yMm: W - 3 }, { xMm: L - 3, yMm: W - 3 }],
    press: null,
  };
  if (!screws.length) notes.push('No mounting holes inside the outline, so a screw was put in each corner.');
  const sides = at ? poursAroundPatch(antenna, art) : null;
  device.antennaPour = sides ? { gapMm: Math.min(...Object.values(sides).flatMap((s) => (s ? [s.gapMm] : []))), sides } : null;
  if (sides) notes.push('Ground pours on the front copper near the antenna are read from the board\'s zones; the radio estimate counts them.');
  return { device, notes };
}

/** The copper a person would see on the board: tracks, vias, pads and filled pours, in bench mm. */
function copperArt(pcb: SExpr, footprints: SExpr[][], toBench: (x: number, y: number) => { x: number; y: number }): BoardArt {
  const back = (g: SExpr) => /^B\./.test(String(kid(g, 'layer')?.[1] ?? '')) ? 1 : 0;
  const traces: number[] = [], vias: number[] = [], pads: number[] = [];
  const track = (a: SExpr[] | undefined, b: SExpr[] | undefined, w: number, k: number) => {
    if (!a || !b) return;
    const p = toBench(num(a[1]), num(a[2])), q = toBench(num(b[1]), num(b[2]));
    if ([p.x, p.y, q.x, q.y, w].every(Number.isFinite)) traces.push(p.x, p.y, q.x, q.y, w, k);
  };
  for (const g of (pcb as SExpr[]).filter(isList)) {
    const h = head(g), w = num(kid(g, 'width')?.[1]) || 0.25;
    if (h === 'segment') track(kid(g, 'start'), kid(g, 'end'), w, back(g));
    else if (h === 'arc') { track(kid(g, 'start'), kid(g, 'mid'), w, back(g)); track(kid(g, 'mid'), kid(g, 'end'), w, back(g)); }
    else if (h === 'via') {
      const at = kid(g, 'at'), p = at ? toBench(num(at[1]), num(at[2])) : null;
      const dia = num(kid(g, 'size')?.[1]) || 0.8, drill = num(kid(g, 'drill')?.[1]) || dia / 2;
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) vias.push(p.x, p.y, dia, drill);
    }
  }
  for (const fp of footprints) {
    const at = kid(fp, 'at');
    const ax = num(at?.[1]), ay = num(at?.[2]), rot = ((num(at?.[3]) || 0) * Math.PI) / 180;
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
    for (const pad of kids(fp, 'pad')) {
      const pa = kid(pad, 'at'), sz = kid(pad, 'size');
      if (!pa || !sz) continue;
      const lx = num(pa[1]), ly = num(pa[2]);
      const x = ax + lx * Math.cos(rot) + ly * Math.sin(rot), y = ay - lx * Math.sin(rot) + ly * Math.cos(rot);
      const p = toBench(x, y), w = num(sz[1]), hh = num(sz[2]);
      // KiCad writes a pad's angle on the page, footprint turn included, counterclockwise; the bench's y is flipped.
      const ang = ((num(pa[3]) || 0) * Math.PI) / 180;
      const shape = String(pad[3] ?? '');
      if ([p.x, p.y, w, hh].every(Number.isFinite)) pads.push(p.x, p.y, w, hh, ang, shape === 'circle' || shape === 'oval' ? 1 : 0);
    }
  }
  const pours: BoardArt['pours'] = [];
  for (const z of kids(pcb, 'zone')) {
    const k = back(z) === 1;
    for (const fill of kids(z, 'filled_polygon')) {
      const pts: number[] = [];
      for (const xy of kids(kid(fill, 'pts') ?? [], 'xy')) { const p = toBench(num(xy[1]), num(xy[2])); pts.push(p.x, p.y); }
      const fk = kid(fill, 'layer') ? back(fill) === 1 : k;
      if (pts.length >= 6 && pts.every(Number.isFinite)) pours.push({ pts: new Float32Array(pts), back: fk });
    }
  }
  return { traces: new Float32Array(traces), vias: new Float32Array(vias), pads: new Float32Array(pads), pours };
}
