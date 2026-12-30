/**
 * IPC-2581 (DPMX), the open XML fab package Altium, Cadence Allegro/OrCAD,
 * Mentor, Zuken and KiCad 8+ all export: one file holding the stackup, the
 * board profile, every package's outline, every component's place and turn,
 * the copper of each layer and the drill holes. Revisions A to C read the
 * same here; units come from the CadHeader (and a dictionary's own units).
 */
import { classify, emptyBox, emptyDesign, growBox, okBox, placeBox, type BoardDesign, type Box, type SizeFrom } from './board_design';
import { arcTo, InkBuilder, ROUND, withHoles, roundedOutline, ShapeBudget } from './board_ink';
import { xmlTags, type Tag } from './xml_tags';

const UNIT: Record<string, number> = { MILLIMETER: 1, MM: 1, INCH: 25.4, MICRON: 0.001, MIL: 0.0254, MILS: 0.0254 };
/** Most degrees per chord when an arc becomes straight pieces. */

interface Pkg { outline: Box; courtyard: Box; pins: Box }
interface Comp { ref: string; pkg: string; part: string; layer: string; x: number; y: number; rot: number; mirror: boolean }

export const looksLikeIpc2581 = (text: string) => /<(\w+:)?IPC-2581[\s>]/.test(text.slice(0, 4000));

export function ipc2581Design(text: string): BoardDesign {
  const design = emptyDesign('IPC-2581');
  let unit = 1, dictUnit: number | null = null, unitNote: string | null = 'Units: no CadHeader, so read as mm.';
  const u = () => dictUnit ?? unit;
  const n = (t: Tag, k: string) => Number(t.attrs[k]) * u();
  const layers = new Map<string, { fn: string; side: string }>();
  const lineDescs = new Map<string, number>();
  const prims = new Map<string, { w: number; h: number; round: boolean; cornerMm: number }>();
  /** Shapes a layer puts down by name (EntryUser), each about its own origin. */
  const userShapes = new Map<string, InkBuilder>(), userShapeBudget = new ShapeBudget();
  const pkgs = new Map<string, Pkg>();
  const comps: Comp[] = [];
  const bom = new Map<string, string>();
  let stackThick = 0, overall: number | null = null;

  // Walk state.
  const stack: string[] = [];
  const under = (name: string) => stack.includes(name);
  let entryId: string | null = null, pkg: Pkg | null = null, comp: Comp | null = null, layerRef: string | null = null;
  let poly: number[] | null = null, polyFor: 'profile' | 'outline' | 'courtyard' | 'contour' | 'polyline' | null = null;
  let profile = emptyBox(), profileDone = false;
  let width = 0, pending: { kind: 'line' | 'arc' | 'polyline' | 'pad'; pts: number[]; cx?: number; cy?: number; cw?: boolean; prim?: string; rot?: number } | null = null;
  // A BOM line: its value (a Value characteristic, else KiCad's "<library>_<package>_<value>" design number past the
  // package name, else the description) goes to each reference it lists. Unpopulated references are not built.
  let bomItem: { oem: string; desc: string; value: string | null; refs: Array<{ name: string; pkg: string }> } | null = null;
  const notPopulated = new Set<string>();
  const conductor = () => (layerRef ? layers.get(layerRef) : undefined);
  /** Outer copper only: the bench draws the top and bottom layers. */
  const isCopper = () => { const l = conductor(); return !!l && /CONDUCTOR|SIGNAL|PLANE|MIXED|POWER_GROUND|CONDFILM|CONDFOIL/.test(l.fn) && (l.side === 'TOP' || l.side === 'BOTTOM'); };
  const back = () => conductor()?.side === 'BOTTOM';
  /** The layer of the board's face the tag draws into: the top's copper, silkscreen or mask openings, or a shape kept by name. */
  const faceInk = (): InkBuilder | null => {
    if (pkg) return null;
    if (under('EntryUser')) return entryId ? userShapes.get(entryId) ?? null : null;
    const l = conductor(), face = design.art.face;
    if (l?.side !== 'TOP') return null;
    if (isCopper()) return (face.copper ??= new InkBuilder());
    if (/SILKSCREEN|LEGEND/.test(l.fn)) return (face.silk ??= new InkBuilder());
    return l.fn === 'SOLDERMASK' ? (face.maskOpenings ??= new InkBuilder()) : null;
  };
  /** Whether the set under way cuts out of its layer (polarity NEGATIVE) on the board's face. */
  let isCut = false;
  const isDrawn = () => !pkg && (isCopper() || faceInk() !== null);
  /** A filled contour with its cut-outs, and whether it is an empty outline instead, drawn with its own line. */
  let contour: { outline: number[]; cutouts: number[][]; hollow: boolean } | null = null, cutout = false;
  /** A circle, rectangle or oval drawn by itself, not through the dictionary of pad shapes: filled unless its fill says otherwise. */
  let figure: { w: number; h: number; cornerMm: number; hollow: boolean } | null = null;
  /** Fills kept by name (EntryFillDesc) that leave the middle empty. */
  const hollowFills = new Set<string>();
  /** Where a Features block puts a shape kept by name. */
  let featureAt: { x: number; y: number; rot: number; mirror: boolean } | null = null;
  /** A slot cut through the board: where it is, and its size about there. */
  let slot: { x: number; y: number; rot: number; w: number; h: number } | null = null, slotsNotDrawn = 0, shapesNotDrawn = 0;
  let holesPlated = 0, holesOther = 0;

  for (const t of xmlTags(text)) {
    const a = t.attrs;
    if (t.open) {
      stack.push(t.name);
      switch (t.name) {
        case 'CadHeader': unit = UNIT[a.units?.toUpperCase()] ?? 1; unitNote = UNIT[a.units?.toUpperCase()] ? null : `Units: CadHeader says "${a.units ?? ''}", not a unit the bench knows, so read as mm.`; break;
        case 'DictionaryStandard': case 'DictionaryUser': case 'DictionaryLineDesc': case 'DictionaryFillDesc':
          dictUnit = a.units ? UNIT[a.units.toUpperCase()] ?? null : null; break;
        case 'EntryStandard': case 'EntryUser': case 'EntryLineDesc': case 'EntryFillDesc': entryId = a.id ?? null; if (t.name === 'EntryUser' && entryId) userShapes.set(entryId, new InkBuilder(userShapeBudget)); break;
        case 'Layer': if (a.name) layers.set(a.name, { fn: (a.layerFunction ?? '').toUpperCase(), side: (a.side ?? '').toUpperCase() }); break;
        case 'Stackup': if (a.overallThickness) overall = Number(a.overallThickness) * unit; break;
        case 'StackupLayer': if (a.thickness) stackThick += Number(a.thickness) * unit; break;
        case 'LineDesc': {
          const w = n(t, 'lineWidth');
          if (under('EntryLineDesc') && entryId) lineDescs.set(entryId, w); else width = w;
          break;
        }
        case 'LineDescRef': width = lineDescs.get(a.id) ?? width; break;
        case 'SlotCavity': slot = { x: NaN, y: NaN, rot: 0, w: 0, h: 0 }; break;
        case 'Circle': case 'RectCenter': case 'RectRound': case 'RectCham': case 'Oval': case 'Ellipse':
        {
          const w = n(t, t.name === 'Circle' ? 'diameter' : 'width'), h = n(t, t.name === 'Circle' ? 'diameter' : 'height');
          const round = t.name === 'Circle' || t.name === 'Oval' || t.name === 'Ellipse', cornerMm = round ? ROUND : t.name === 'RectRound' ? n(t, 'radius') || 0 : 0;
          if (slot) { slot.w = w; slot.h = h; }
          else if (under('EntryStandard')) { if (entryId) prims.set(entryId, { w, h, round, cornerMm }); }
          else if (faceInk()) { figure = { w, h, cornerMm, hollow: false }; width = 0; }
          break;
        }
        case 'Package': pkg = { outline: emptyBox(), courtyard: emptyBox(), pins: emptyBox() }; pkgs.set(a.name, pkg); break;
        case 'Component':
          comp = { ref: a.refDes ?? '', pkg: a.packageRef ?? '', part: a.value ?? a.part ?? '', layer: a.layerRef ?? '', x: NaN, y: NaN, rot: 0, mirror: false };
          comps.push(comp);
          break;
        case 'Xform':
          if (comp && stack[stack.length - 2] === 'Component') {
            comp.rot = Number(a.rotation ?? 0); comp.mirror = a.mirror === 'true';
            // Some writers put the place on the Xform (x/y or xOffset/yOffset) instead of a Location.
            const x = a.x ?? a.xOffset, y = a.y ?? a.yOffset;
            if (x !== undefined && y !== undefined && !Number.isFinite(comp.x)) { comp.x = Number(x) * u(); comp.y = Number(y) * u(); }
          }
          if (pending?.kind === 'pad') pending.rot = Number(a.rotation ?? 0);
          else if (slot) slot.rot = Number(a.rotation ?? 0);
          else if (featureAt) { featureAt.rot = Number(a.rotation ?? 0); featureAt.mirror = a.mirror === 'true'; }
          break;
        case 'Location': {
          const x = n(t, 'x'), y = n(t, 'y');
          if (comp && stack[stack.length - 2] === 'Component') { comp.x = x; comp.y = y; }
          else if (pkg && under('Pin')) growBox(pkg.pins, x, y);
          else if (pending?.kind === 'pad') pending.pts = [x, y];
          else if (slot) { slot.x = x; slot.y = y; }
          else if (featureAt) { featureAt.x = x; featureAt.y = y; }
          break;
        }
        case 'LayerFeature':
          layerRef = a.layerRef ?? null;
          // A layer that is there but empty is not one the file lacks: a board with parts on its bottom only has a bare top.
          faceInk();
          if (isCopper()) design.art.face.copper ??= new InkBuilder();
          break;
        case 'Set': isCut = /^NEGATIVE$/i.test(a.polarity ?? ''); break;
        case 'Profile': if (!profileDone) polyFor = 'profile'; break;
        case 'Outline': if (pkg) polyFor = 'outline'; break;
        case 'Courtyard': if (pkg) polyFor = 'courtyard'; break;
        case 'Contour': if (isDrawn()) { polyFor = 'contour'; contour = null; width = 0; } break;
        // A hole in a pour is kept for the board's face; elsewhere the outer edge is what the bench uses.
        case 'Cutout': polyFor = null; if (contour) { cutout = true; poly = []; } break;
        case 'FillDesc': case 'FillDescRef': {
          const isHollow = t.name === 'FillDescRef' ? hollowFills.has(a.id) : /^(HOLLOW|VOID)$/i.test(a.fillProperty ?? '');
          if (!isHollow) break;
          if (under('EntryFillDesc')) { if (entryId) hollowFills.add(entryId); } else if (contour) contour.hollow = true; else if (figure) figure.hollow = true;
          break;
        }
        case 'Features': featureAt = { x: 0, y: 0, rot: 0, mirror: false }; break;
        case 'UserPrimitiveRef': {
          const shape = userShapes.get(a.id), ink = faceInk();
          const at = pending?.kind === 'pad' && pending.pts.length === 2 ? { x: pending.pts[0], y: pending.pts[1], rot: pending.rot ?? 0, mirror: false } : featureAt;
          if (shape && ink && shape !== ink && at) ink.place(shape.runs, at.x, at.y, (at.rot * Math.PI) / 180, at.mirror, isCut);
          break;
        }
        case 'Polygon': if (polyFor) { poly = []; if (polyFor === 'contour') contour = { outline: poly, cutouts: [], hollow: false }; } break;
        case 'Polyline': if (isDrawn()) { pending = { kind: 'polyline', pts: [] }; width = 0; } break;
        case 'PolyBegin': case 'PolyStepSegment': case 'PolyStepCurve': {
          const x = n(t, 'x'), y = n(t, 'y');
          const target = poly ?? (pending?.kind === 'polyline' ? pending.pts : null);
          if (!target) break;
          if (t.name === 'PolyStepCurve' && target.length >= 2) target.push(...arcTo(target[target.length - 2], target[target.length - 1], x, y, n(t, 'centerX'), n(t, 'centerY'), a.clockwise === 'true'));
          else target.push(x, y);
          break;
        }
        case 'Line':
          if (isDrawn() && !under('Package')) { pending = { kind: 'line', pts: [n(t, 'startX'), n(t, 'startY'), n(t, 'endX'), n(t, 'endY')] }; width = 0; }
          break;
        case 'Arc':
          if (isDrawn()) { pending = { kind: 'arc', pts: [n(t, 'startX'), n(t, 'startY'), n(t, 'endX'), n(t, 'endY')], cx: n(t, 'centerX'), cy: n(t, 'centerY'), cw: a.clockwise === 'true' }; width = 0; }
          break;
        case 'Pad': if (isDrawn()) pending = { kind: 'pad', pts: [] }; break;
        case 'StandardPrimitiveRef': {
          if (pending?.kind === 'pad') { pending.prim = a.id; break; }
          // By itself in a Features block, it is drawn where the block says, as a shape kept by name is.
          const prim = prims.get(a.id), ink = faceInk(), at = featureAt ?? (under('EntryUser') ? { x: 0, y: 0, rot: 0, mirror: false } : null);
          if (!ink) break;
          if (!prim || !at) { shapesNotDrawn++; break; }
          const drawn = new InkBuilder();
          drawn.pad(0, 0, prim.w, prim.h, 0, prim.cornerMm);
          ink.place(drawn.runs, at.x, at.y, (at.rot * Math.PI) / 180, at.mirror, isCut);
          break;
        }
        case 'Hole': {
          const x = n(t, 'x'), y = n(t, 'y'), d = n(t, 'diameter'), status = (a.platingStatus ?? '').toUpperCase();
          if (![x, y, d].every(Number.isFinite)) break;
          const plated = status !== 'NONPLATED';
          design.holes.push({ x, y, dMm: d, plated });
          if (status === 'VIA') { design.art.via(x, y, Math.max(2 * d, d + 0.3), d); holesPlated++; } else holesOther++;
          break;
        }
        case 'BomItem': bomItem = { oem: a.OEMDesignNumberRef ?? '', desc: a.description ?? '', value: null, refs: [] }; break;
        case 'RefDes':
          if (bomItem && a.name) bomItem.refs.push({ name: a.name, pkg: a.packageRef ?? '' });
          if (a.name && a.populate === 'false') notPopulated.add(a.name);
          break;
        case 'Textual': if (bomItem && /^value$/i.test(a.textualCharacteristicName ?? '')) bomItem.value = a.textualCharacteristicValue || null; break;
      }
    }
    if (t.close) {
      const name = stack.pop();
      switch (name) {
        case 'DictionaryStandard': case 'DictionaryUser': case 'DictionaryLineDesc': case 'DictionaryFillDesc': dictUnit = null; break;
        case 'EntryStandard': case 'EntryUser': case 'EntryLineDesc': case 'EntryFillDesc': entryId = null; break;
        case 'Package': pkg = null; polyFor = null; break;
        case 'Component': comp = null; break;
        case 'LayerFeature': layerRef = null; break;
        case 'Set': isCut = false; break;
        case 'Features': featureAt = null; break;
        case 'SlotCavity': if (slot) {
          const { x, y, rot, w, h } = slot, turn = (rot * Math.PI) / 180 + (w >= h ? 0 : Math.PI / 2), reachMm = Math.abs(w - h) / 2;
          if (w > 0 && h > 0) design.art.face.slot(x - reachMm * Math.cos(turn), y - reachMm * Math.sin(turn), x + reachMm * Math.cos(turn), y + reachMm * Math.sin(turn), Math.min(w, h));
          else slotsNotDrawn++;
          slot = null;
        } break;
        case 'Cutout': if (cutout && poly && contour) contour.cutouts.push(poly); cutout = false; poly = null; break;
        case 'BomItem':
          for (const r of bomItem?.refs ?? []) {
            const oem = bomItem!.oem, mid = r.pkg ? oem.indexOf(`_${r.pkg}_`) : -1;
            const at = mid >= 0 ? mid + 1 : r.pkg && oem.startsWith(`${r.pkg}_`) ? 0 : -1;
            const v = bomItem!.value ?? (at >= 0 ? oem.slice(at + r.pkg.length + 1) : '');
            bom.set(r.name, v || bomItem!.desc || bomItem!.oem);
          }
          bomItem = null;
          break;
        case 'Polygon':
          if (poly && poly.length >= 6) {
            if (polyFor === 'profile') { for (let i = 0; i < poly.length; i += 2) growBox(profile, poly[i], poly[i + 1]); profileDone = true; }
            else if (polyFor === 'outline' && pkg) for (let i = 0; i < poly.length; i += 2) growBox(pkg.outline, poly[i], poly[i + 1]);
            else if (polyFor === 'courtyard' && pkg) for (let i = 0; i < poly.length; i += 2) growBox(pkg.courtyard, poly[i], poly[i + 1]);
            else if (polyFor === 'contour' && isCopper()) design.art.pour(poly, back());
          }
          if (!cutout) poly = null;
          break;
        case 'Contour': {
          const ink = contour && faceInk();
          if (ink && contour) {
            const { outline, cutouts, hollow } = contour;
            if (hollow) ink.path([...outline, outline[0], outline[1]], width, isCut);
            else ink.polygon(withHoles(outline, cutouts), isCut);
          }
          contour = null; polyFor = null;
          break;
        }
        case 'Circle': case 'RectCenter': case 'RectRound': case 'RectCham': case 'Oval': case 'Ellipse': {
          const ink = figure && faceInk();
          if (ink && figure) {
            const { w, h, cornerMm, hollow } = figure, drawn = new InkBuilder(), at = under('EntryUser') || !featureAt ? { x: 0, y: 0, rot: 0, mirror: false } : featureAt;
            const outline = roundedOutline(w, h, cornerMm);
            if (hollow) drawn.path([...outline, outline[0], outline[1]], width || 0.1); else drawn.pad(0, 0, w, h, 0, cornerMm);
            ink.place(drawn.runs, at.x, at.y, (at.rot * Math.PI) / 180, at.mirror, isCut);
          }
          figure = null;
          break;
        }
        case 'Profile': case 'Outline': case 'Courtyard': polyFor = null; break;
        case 'Line': case 'Arc': case 'Polyline': case 'Pad': {
          const p = pending;
          if (!p || p.kind !== name.toLowerCase()) break;
          pending = null;
          const w = width || 0.1, ink = faceInk();
          if (ink && p.kind === 'pad') {
            const prim = p.pts.length === 2 && p.prim ? prims.get(p.prim) : undefined;
            if (prim) ink.pad(p.pts[0], p.pts[1], prim.w, prim.h, ((p.rot ?? 0) * Math.PI) / 180, prim.cornerMm, isCut);
            else if (p.prim) shapesNotDrawn++;
          } else if (ink) ink.path(p.kind === 'arc' ? [p.pts[0], p.pts[1], ...arcTo(p.pts[0], p.pts[1], p.pts[2], p.pts[3], p.cx!, p.cy!, p.cw!)] : p.pts, w, isCut);
          if (!isCopper()) break;
          if (p.kind === 'line') design.art.trace(p.pts[0], p.pts[1], p.pts[2], p.pts[3], w, back());
          else if (p.kind === 'arc') { const pts = [p.pts[0], p.pts[1], ...arcTo(p.pts[0], p.pts[1], p.pts[2], p.pts[3], p.cx!, p.cy!, p.cw!)]; for (let i = 2; i < pts.length; i += 2) design.art.trace(pts[i - 2], pts[i - 1], pts[i], pts[i + 1], w, back()); }
          else if (p.kind === 'polyline') for (let i = 2; i < p.pts.length; i += 2) design.art.trace(p.pts[i - 2], p.pts[i - 1], p.pts[i], p.pts[i + 1], w, back());
          else if (p.kind === 'pad' && p.pts.length === 2) {
            const prim = p.prim ? prims.get(p.prim) : undefined;
            if (prim) design.art.pad(p.pts[0], p.pts[1], prim.w, prim.h, ((p.rot ?? 0) * Math.PI) / 180, prim.round);
          }
          break;
        }
      }
    }
  }

  if (okBox(profile)) { design.outline = profile; design.read.push('Board outline: from the Step\'s Profile.'); }
  const thick = overall ?? (stackThick > 0 ? stackThick : null);
  design.thicknessMm = thick && thick > 0.05 && thick < 20 ? thick : null;
  const copper = [...layers.values()].filter((l) => /^(CONDUCTOR|SIGNAL|PLANE|MIXED|POWER_GROUND)$/.test(l.fn)).length;
  design.copperLayers = copper || null;
  if (design.thicknessMm || copper) design.read.push(`Stackup: ${[design.thicknessMm && `${+design.thicknessMm.toFixed(3)} mm thick`, copper && `${copper} copper layers`].filter(Boolean).join(', ')}.`);

  let unplaced = 0;
  let unpopulated = 0;
  for (const c of comps) {
    // Not populated means no part fitted; a mounting hole marked so (KiCad does) is still a hole.
    if (notPopulated.has(c.ref) && classify(c.ref, '', c.pkg).kind !== 'hole') { unpopulated++; continue; }
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) { unplaced++; continue; }
    const p = pkgs.get(c.pkg);
    let local: Box | null = null, sizeFrom: SizeFrom = 'default';
    if (p && okBox(p.courtyard)) { local = p.courtyard; sizeFrom = 'courtyard'; }
    else if (p && okBox(p.outline)) { local = p.outline; sizeFrom = 'package outline'; }
    else if (p && okBox(p.pins)) { local = { x0: p.pins.x0 - 0.3, y0: p.pins.y0 - 0.3, x1: p.pins.x1 + 0.3, y1: p.pins.y1 + 0.3 }; sizeFrom = 'pads'; }
    // IPC-2581 mirrors after it turns: mirror(turn(p, r)) is turn(mirror(p), -r), which placeBox does.
    const bottom = c.mirror || layers.get(c.layer)?.side === 'BOTTOM';
    const box = placeBox(local ?? { x0: -1.5, y0: -1.5, x1: 1.5, y1: 1.5 }, c.x, c.y, c.mirror ? -c.rot : c.rot, c.mirror);
    design.parts.push({ ref: c.ref, value: bom.get(c.ref) ?? c.part, pkg: c.pkg, box, sizeFrom, bottom });
  }
  if (unpopulated) design.skipped.push(`Parts marked not populated in the BOM: ${unpopulated}, left off.`);
  if (unplaced) design.skipped.push(`${unplaced} component${unplaced === 1 ? '' : 's'} without a location.`);
  if (!design.art.empty) design.read.push('Copper: lines, arcs, pads and filled contours of the outer conductor layers, drawn on the board.');
  if (design.holes.length) design.read.push(`Holes: ${holesPlated} vias and ${holesOther} other holes.`);
  if (shapesNotDrawn) design.skipped.push(`Board face: ${shapesNotDrawn} shape${shapesNotDrawn === 1 ? '' : 's'} by a name with no circle, rectangle or place here, not drawn.`);
  if (slotsNotDrawn) design.skipped.push(`Slots cut as an outline of their own: ${slotsNotDrawn}, not drawn.`);
  if (userShapeBudget.isSpent || [design.art.face.silk, design.art.face.maskOpenings, design.art.face.copper].some((ink) => ink?.budget.isSpent)) design.skipped.push('Shapes kept by name: over a million copies, the rest not drawn.');
  if (unitNote) design.guessed.push(unitNote);
  return design;
}
