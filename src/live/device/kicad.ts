/**
 * A KiCad board (.kicad_pcb, KiCad 6 to 9) read into the bench's Device: the
 * board outline from Edge.Cuts, thickness and copper layer count, every
 * footprint as a part sized from its pads (or courtyard), mounting holes as
 * screws, and the patch kept on the board. Parts' power is a guess from the
 * reference and value; the screen says so and lets the person change it.
 */
import type { Device } from './device';
import {
  buildDevice, classify, emptyBox, emptyDesign, growBox, okBox, placeBox, reportLines,
  type ArtBuilder, type BoardDesign, type ImportReport, type SizeFrom,
} from './formats/board_design';

export { boardArt, classify, MAX_BOARD_AREA_MM2, MAX_BOARD_MM, registerBoardArt, type BoardArt } from './formats/board_design';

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

/** The reference (R1, U3) and value of a footprint, from KiCad 8+ properties or KiCad 6/7 fp_text. */
function refValue(fp: SExpr[]): { ref: string; value: string } {
  let ref = '', value = '';
  for (const p of kids(fp, 'property')) { if (p[1] === 'Reference') ref = String(p[2]); if (p[1] === 'Value') value = String(p[2]); }
  for (const t of kids(fp, 'fp_text')) { if (t[1] === 'reference') ref ||= String(t[2]); if (t[1] === 'value') value ||= String(t[2]); }
  return { ref, value };
}

export interface KicadImport { device: Device; notes: string[]; report: ImportReport }

/** KiCad's page has y running down; the design's runs up. */
const up = (x: number, y: number) => ({ x, y: -y });

/** A .kicad_pcb as a BoardDesign: outline, thickness, layers, footprints sized from courtyard or pads, copper. */
export function kicadDesign(text: string): BoardDesign {
  const pcb = parseSExpr(text);
  if (head(pcb) !== 'kicad_pcb') throw new Error('This is not a KiCad board file (.kicad_pcb)');
  const design = emptyDesign('KiCad board');
  const t = num(kid(kid(pcb, 'general') ?? [], 'thickness')?.[1]);
  design.thicknessMm = Number.isFinite(t) && t > 0 ? t : null;
  const copper = (kid(pcb, 'layers') ?? []).filter((l) => isList(l) && /\.Cu$/.test(String(l[1]))).length;
  design.copperLayers = copper || null;
  if (design.thicknessMm !== null && copper) design.read.push(`Stackup: ${design.thicknessMm} mm thick, ${copper} copper layers.`);

  // Outline: every Edge.Cuts line, rect, arc and polygon point.
  const edge = emptyBox();
  const grow = (x: number, y: number) => { const p = up(x, y); growBox(edge, p.x, p.y); };
  for (const g of (pcb as SExpr[]).filter(isList)) {
    if (!/^gr_(line|rect|arc|poly|circle)$/.test(head(g)) || kid(g, 'layer')?.[1] !== 'Edge.Cuts') continue;
    for (const k of ['start', 'end', 'mid']) { const p = kid(g, k); if (p) grow(num(p[1]), num(p[2])); }
    for (const xy of kids(kid(g, 'pts') ?? [], 'xy')) grow(num(xy[1]), num(xy[2]));
    if (head(g) === 'gr_circle') { const c = kid(g, 'center'), e = kid(g, 'end'); if (c && e) { const r = Math.hypot(num(e[1]) - num(c[1]), num(e[2]) - num(c[2])); grow(num(c[1]) - r, num(c[2]) - r); grow(num(c[1]) + r, num(c[2]) + r); } }
  }
  if (okBox(edge)) { design.outline = edge; design.read.push('Board outline: from Edge.Cuts.'); }

  const footprints = kids(pcb, 'footprint').concat(kids(pcb, 'module'));
  let unsized = 0;
  for (const fp of footprints) {
    const lib = String(fp[1] ?? '');
    const { ref, value } = refValue(fp);
    const at = kid(fp, 'at');
    const ax = num(at?.[1]), ay = num(at?.[2]), rot = num(at?.[3]) || 0;
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
    const c = classify(ref, value, lib);
    const center = up(ax, ay);
    if (c.kind === 'hole') { design.mounts.push(center); continue; }
    if (c.kind === 'antenna') { design.antennas.push(center); continue; }
    // Size from the courtyard if drawn, else from the pads (centers plus half their size), in the footprint's frame.
    const local = emptyBox();
    for (const g of (fp as SExpr[]).filter(isList)) {
      if (!/^fp_(line|rect|poly|arc|circle)$/.test(head(g)) || !/CrtYd/.test(String(kid(g, 'layer')?.[1] ?? ''))) continue;
      if (head(g) === 'fp_circle') {
        const c = kid(g, 'center'), e = kid(g, 'end');
        if (c && e) { const r = Math.hypot(num(e[1]) - num(c[1]), num(e[2]) - num(c[2])); growBox(local, num(c[1]) - r, -num(c[2]) - r); growBox(local, num(c[1]) + r, -num(c[2]) + r); }
        continue;
      }
      // An arc's start, middle and end: its corner arcs on a rounded courtyard stay within a hair of these.
      for (const k of ['start', 'mid', 'end']) { const p = kid(g, k); if (p) growBox(local, num(p[1]), -num(p[2])); }
      for (const xy of kids(kid(g, 'pts') ?? [], 'xy')) growBox(local, num(xy[1]), -num(xy[2]));
    }
    let sizeFrom: SizeFrom = 'courtyard';
    if (!okBox(local)) {
      sizeFrom = 'pads';
      for (const pad of kids(fp, 'pad')) {
        const pa = kid(pad, 'at'), sz = kid(pad, 'size');
        if (!pa || !sz) continue;
        const hx = num(sz[1]) / 2, hy = num(sz[2]) / 2;
        growBox(local, num(pa[1]) - hx, -num(pa[2]) - hy); growBox(local, num(pa[1]) + hx, -num(pa[2]) + hy);
      }
    }
    if (!okBox(local)) { if (c.kind !== 'skip') unsized++; continue; }
    // KiCad turns footprints counterclockwise on screen; with y up that is an ordinary counterclockwise turn.
    design.parts.push({ ref, value, pkg: lib, box: placeBox(local, center.x, center.y, rot), sizeFrom, bottom: /^B\./.test(String(kid(fp, 'layer')?.[1] ?? '')) });
  }
  if (unsized) design.skipped.push(`${unsized} footprint${unsized === 1 ? '' : 's'} with neither courtyard nor pads, so nothing to size ${unsized === 1 ? 'it' : 'them'} by.`);
  copperArt(pcb, footprints, design.art);
  if (!design.art.empty) design.read.push('Copper: tracks, vias, pads and filled zones, drawn on the board.');
  design.title = String(kid(kid(pcb, 'title_block') ?? [], 'title')?.[1] ?? '').trim() || undefined;
  return design;
}

/**
 * Read a .kicad_pcb into a Device built on `base` (whose patch antenna, vents,
 * case and air settings are kept). Small passives (R, C) are skipped; they
 * neither heat nor block the air at this scale.
 */
export function importKicad(text: string, base: Device): KicadImport {
  const { device, report } = buildDevice(kicadDesign(text), base);
  return { device, notes: reportLines(report), report };
}

/** The copper a person would see on the board: tracks, vias, pads and filled pours, in bench mm. */
function copperArt(pcb: SExpr, footprints: SExpr[][], out: ArtBuilder): void {
  const back = (g: SExpr) => /^B\./.test(String(kid(g, 'layer')?.[1] ?? ''));
  const track = (a: SExpr[] | undefined, b: SExpr[] | undefined, w: number, k: boolean) => {
    if (!a || !b) return;
    const p = up(num(a[1]), num(a[2])), q = up(num(b[1]), num(b[2]));
    out.trace(p.x, p.y, q.x, q.y, w, k);
  };
  for (const g of (pcb as SExpr[]).filter(isList)) {
    const h = head(g), w = num(kid(g, 'width')?.[1]) || 0.25;
    if (h === 'segment') track(kid(g, 'start'), kid(g, 'end'), w, back(g));
    else if (h === 'arc') { track(kid(g, 'start'), kid(g, 'mid'), w, back(g)); track(kid(g, 'mid'), kid(g, 'end'), w, back(g)); }
    else if (h === 'via') {
      const at = kid(g, 'at');
      if (!at) continue;
      const p = up(num(at[1]), num(at[2]));
      const dia = num(kid(g, 'size')?.[1]) || 0.8, drill = num(kid(g, 'drill')?.[1]) || dia / 2;
      out.via(p.x, p.y, dia, drill);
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
      const p = up(ax + lx * Math.cos(rot) + ly * Math.sin(rot), ay - lx * Math.sin(rot) + ly * Math.cos(rot));
      // KiCad writes a pad's angle on the page, footprint turn included, counterclockwise; with y up it stays counterclockwise.
      const shape = String(pad[3] ?? '');
      out.pad(p.x, p.y, num(sz[1]), num(sz[2]), ((num(pa[3]) || 0) * Math.PI) / 180, shape === 'circle' || shape === 'oval');
    }
  }
  for (const z of kids(pcb, 'zone')) {
    for (const fill of kids(z, 'filled_polygon')) {
      const pts: number[] = [];
      for (const xy of kids(kid(fill, 'pts') ?? [], 'xy')) { const p = up(num(xy[1]), num(xy[2])); pts.push(p.x, p.y); }
      out.pour(pts, kid(fill, 'layer') ? back(fill) : back(z));
    }
  }
}
