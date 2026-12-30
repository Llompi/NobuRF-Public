/**
 * An Autodesk Eagle board (.brd, Eagle 6 and later, XML; Fusion 360
 * Electronics exports the same). Eagle is the format of most open hardware
 * from SparkFun, Adafruit and Arduino. Read: the Dimension layer (20) as the
 * outline, the design rules' layer setup and thicknesses, each element placed
 * with its package's pads, sized by its tDocu (51) body drawing and its pads
 * together, signal wires, vias and polygon outlines on the outer layers, and
 * holes. Eagle keeps a polygon's outline, not its computed fill, so pours are
 * taken as outlines filled solid; the report says so. The board's face
 * (silkscreen, mask, pours with their clearances) is eagle_face.ts's.
 */
import { emptyBox, emptyDesign, growBox, okBox, placeBox, type BoardDesign, type Box, type SizeFrom } from './board_design';
import { arcThrough, EagleFace, eagleRot } from './eagle_face';
import { isPinOne } from './board_ink';
import { xmlTags } from './xml_tags';

export const looksLikeEagle = (text: string) => /<eagle[\s>]/.test(text.slice(0, 2000)) && /<board[\s>]/.test(text);

/** A package's own copper on the top (1) or bottom (16) layer: wires as traces, polygons as filled outlines (a printed antenna). */
interface PkgCopper { wires: Array<{ x1: number; y1: number; x2: number; y2: number; w: number; layer: number }>; polygons: Array<{ layer: number; pts: number[] }> }

interface Pkg { body: Box; pads: Box; copper: PkgCopper; smd: Array<{ x: number; y: number; w: number; h: number; rot: number; top: boolean }>; th: Array<{ x: number; y: number; d: number; drill: number }>; pinOne: { x: number; y: number } | null; holes: Array<{ x: number; y: number; d: number }> }

/** Eagle's mm list ("0.035mm 1.5mm"), or mils/inches when it says so, as mm numbers. */
const mmList = (v: string) => v.trim().split(/\s+/).map((s) => { const n = parseFloat(s); return /mil$/.test(s) ? n * 0.0254 : /in(ch)?$/.test(s) ? n * 25.4 : /mic$/.test(s) ? n / 1000 : n; });

export function eagleDesign(text: string): BoardDesign {
  const design = emptyDesign('Eagle board');
  const pkgs = new Map<string, Pkg>();
  const outline = emptyBox();
  const params = new Map<string, string>();
  let lib = '', pkg: Pkg | null = null, signal = false, poly: { layer: number; pts: number[] } | null = null;
  let inPlain = false, inElements = false;
  const elements: Array<{ name: string; lib: string; pkg: string; value: string; x: number; y: number; rot: string }> = [];
  let pourCount = 0;
  const face = new EagleFace();

  for (const t of xmlTags(text)) {
    face.tag(t);
    const a = t.attrs, num = (k: string) => Number(a[k]);
    if (t.open) switch (t.name) {
      case 'plain': inPlain = true; break;
      case 'library': lib = a.name ?? ''; break;
      case 'package': pkg = { body: emptyBox(), pads: emptyBox(), copper: { wires: [], polygons: [] }, smd: [], th: [], pinOne: null, holes: [] }; pkgs.set(`${lib}\u0000${a.name}`, pkg); break;
      case 'param': if (a.name) params.set(a.name, a.value ?? ''); break;
      case 'elements': inElements = true; break;
      case 'element': if (inElements) elements.push({ name: a.name ?? '', lib: a.library ?? '', pkg: a.package ?? '', value: a.value ?? '', x: num('x'), y: num('y'), rot: a.rot ?? 'R0' }); break;
      case 'signal': signal = true; break;
      case 'smd': if (pkg) {
        if (isPinOne(a.name ?? '')) pkg.pinOne = { x: num('x'), y: num('y') };
        const r = eagleRot(a.rot).deg, w = num('dx'), h = num('dy');
        pkg.smd.push({ x: num('x'), y: num('y'), w, h, rot: r, top: (a.layer ?? '1') === '1' });
        const b = placeBox({ x0: -w / 2, y0: -h / 2, x1: w / 2, y1: h / 2 }, num('x'), num('y'), r);
        growBox(pkg.pads, b.x0, b.y0); growBox(pkg.pads, b.x1, b.y1);
      } break;
      case 'pad': if (pkg) {
        if (isPinOne(a.name ?? '')) pkg.pinOne = { x: num('x'), y: num('y') };
        const drill = num('drill'), d = Number(a.diameter) || drill * 1.6 + 0.2;
        pkg.th.push({ x: num('x'), y: num('y'), d, drill });
        growBox(pkg.pads, num('x') - d / 2, num('y') - d / 2); growBox(pkg.pads, num('x') + d / 2, num('y') + d / 2);
      } break;
      case 'hole':
        if (pkg) pkg.holes.push({ x: num('x'), y: num('y'), d: num('drill') });
        else if (inPlain) design.holes.push({ x: num('x'), y: num('y'), dMm: num('drill'), plated: false });
        break;
      case 'wire': {
        const layer = Number(a.layer), x1 = num('x1'), y1 = num('y1'), x2 = num('x2'), y2 = num('y2');
        if (pkg && layer === 51) { growBox(pkg.body, x1, y1); growBox(pkg.body, x2, y2); }
        else if (inPlain && layer === 20) {
          growBox(outline, x1, y1); growBox(outline, x2, y2);
          // A curved wire (curve= degrees, counterclockwise from x1,y1) bulges past its ends: add points along the arc.
          const curve = num('curve');
          if (curve) for (const [x, y] of arcThrough(x1, y1, x2, y2, curve)) growBox(outline, x, y);
        }
        else if (pkg && (layer === 1 || layer === 16)) pkg.copper.wires.push({ x1, y1, x2, y2, w: num('width') || 0.15, layer });
        else if (signal && (layer === 1 || layer === 16)) design.art.trace(x1, y1, x2, y2, num('width') || 0.15, layer === 16);
        break;
      }
      case 'rectangle': if (pkg && Number(a.layer) === 51) { growBox(pkg.body, num('x1'), num('y1')); growBox(pkg.body, num('x2'), num('y2')); } break;
      case 'circle': {
        const layer = Number(a.layer), r = num('radius');
        if (pkg && layer === 51) { growBox(pkg.body, num('x') - r, num('y') - r); growBox(pkg.body, num('x') + r, num('y') + r); }
        else if (inPlain && layer === 20) { growBox(outline, num('x') - r, num('y') - r); growBox(outline, num('x') + r, num('y') + r); }
        break;
      }
      case 'via': if (signal) { const drill = num('drill'), d = Number(a.diameter) || Math.max(2 * drill, drill + 0.3); design.art.via(num('x'), num('y'), d, drill); design.holes.push({ x: num('x'), y: num('y'), dMm: drill, plated: true }); } break;
      case 'polygon': if ((pkg || signal) && (a.layer === '1' || a.layer === '16')) poly = { layer: Number(a.layer), pts: [] }; break;
      case 'vertex': if (poly) poly.pts.push(num('x'), num('y')); break;
    }
    if (t.close) switch (t.name) {
      case 'plain': inPlain = false; break;
      case 'package': pkg = null; break;
      case 'elements': inElements = false; break;
      case 'signal': signal = false; break;
      case 'polygon': if (poly) {
        if (pkg) pkg.copper.polygons.push(poly);
        else { design.art.pour(poly.pts, poly.layer === 16); pourCount++; }
        poly = null;
      } break;
    }
  }

  if (okBox(outline)) { design.outline = outline; design.read.push('Board outline: the Dimension layer.'); }
  const setup = params.get('layerSetup');
  if (setup) {
    const layers = (setup.match(/\d+/g) ?? []).length;
    design.copperLayers = layers || null;
    const cu = mmList(params.get('mtCopper') ?? ''), iso = mmList(params.get('mtIsolate') ?? '');
    if (layers && cu.length >= layers && iso.length >= layers - 1) {
      design.thicknessMm = cu.slice(0, layers).reduce((s, v) => s + v, 0) + iso.slice(0, layers - 1).reduce((s, v) => s + v, 0);
      // Two layers: copper, core, copper. More: the isolation list's order follows Eagle's layer setup string, which
      // this does not unpick, so the sum of the first entries is an estimate.
      if (layers === 2) design.read.push(`Stackup: 2 copper layers, ${+design.thicknessMm.toFixed(3)} mm thick, from the design rules.`);
      else {
        design.read.push(`Copper layers: ${layers}, from the design rules' layer setup.`);
        design.guessed.push(`Board thickness: ${+design.thicknessMm.toFixed(3)} mm, estimated from the design rules' copper and isolation lists.`);
      }
    }
  }

  for (const e of elements) {
    const p = pkgs.get(`${e.lib}\u0000${e.pkg}`);
    if (!p || !Number.isFinite(e.x) || !Number.isFinite(e.y)) continue;
    const { deg, mirror } = eagleRot(e.rot);
    const place = (x: number, y: number) => { const b = placeBox({ x0: x, y0: y, x1: x, y1: y }, e.x, e.y, deg, mirror); return { x: b.x0, y: b.y0 }; };
    // The body drawing and the pads together, as a courtyard would take them: tDocu sometimes draws only part of a
    // body (SparkFun's power jacks mark just the end that hangs off the board).
    let local: Box | null = null, sizeFrom: SizeFrom = 'default';
    if (okBox(p.body) || okBox(p.pads)) {
      local = emptyBox();
      for (const b of [p.body, p.pads].filter(okBox)) { growBox(local, b.x0, b.y0); growBox(local, b.x1, b.y1); }
      sizeFrom = okBox(p.body) ? 'package outline' : 'pads';
    }
    design.parts.push({ ref: e.name, value: e.value, pkg: e.pkg, box: placeBox(local ?? { x0: -1.5, y0: -1.5, x1: 1.5, y1: 1.5 }, e.x, e.y, deg, mirror), sizeFrom, bottom: mirror });
    if (p.pinOne && !mirror) { const q = place(p.pinOne.x, p.pinOne.y); if (Number.isFinite(q.x) && Number.isFinite(q.y)) design.art.face.pinOnes.push(q.x, q.y); }
    // Pads: an SMD on the top of a mirrored part is on the bottom of the board; pads carry no side (buildDevice says so).
    for (const s of p.smd) { const q = place(s.x, s.y); design.art.pad(q.x, q.y, s.w, s.h, (((mirror ? -s.rot : s.rot) + deg) * Math.PI) / 180, false); }
    for (const h of p.th) { const q = place(h.x, h.y); design.art.pad(q.x, q.y, h.d, h.d, 0, true); design.holes.push({ x: q.x, y: q.y, dMm: h.drill, plated: true }); }
    for (const h of p.holes) { const q = place(h.x, h.y); design.holes.push({ x: q.x, y: q.y, dMm: h.d, plated: false }); }
    // The package's own copper: a mirrored part's top layer lands on the board's bottom.
    const bottom = (layer: number) => (layer === 16) !== mirror;
    for (const w of p.copper.wires) { const a0 = place(w.x1, w.y1), b0 = place(w.x2, w.y2); design.art.trace(a0.x, a0.y, b0.x, b0.y, w.w, bottom(w.layer)); }
    for (const poly of p.copper.polygons) design.art.pour(Array.from({ length: poly.pts.length / 2 }, (_, k) => place(poly.pts[2 * k], poly.pts[2 * k + 1])).flatMap((q) => [q.x, q.y]), bottom(poly.layer));
  }
  if (!design.art.empty) design.read.push('Copper: top and bottom wires, vias and pads, drawn on the board.');
  if (pourCount) design.pourFills = 'outlines';
  if (pourCount) design.guessed.push(`Pours: Eagle saves a polygon's outline, not its fill, so ${pourCount} pour${pourCount === 1 ? ' is' : 's are'} worked out here from the design rules. The board is drawn with thermal reliefs and without islands; where the copper round the antenna is estimated, both are filled in.`);
  const { noLetterFor, leftOut, unsearched } = face.draw(design.art.face, (name) => { const mm = mmList(params.get(name) ?? '')[0]; return Number.isFinite(mm) ? mm : null; }, (name) => (params.has(name) ? Number(params.get(name)) : null));
  if (noLetterFor.length) design.skipped.push(`Silkscreen characters with no letter here: ${noLetterFor.join(' ')}, left as gaps.`);
  if (unsearched) design.skipped.push(`Islands: ${unsearched} pour${unsearched === 1 ? ' is' : 's are'} too large to look through for copper nothing connects to, so any there is drawn.`);
  if (leftOut.length) design.skipped.push(`Board face: ${leftOut.join(' and ')} not drawn.`);
  return design;
}
