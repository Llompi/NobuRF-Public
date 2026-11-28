/**
 * Section a board around the traces the user picks, instead of along a
 * rectangle the user draws. A rectangle cuts every net it crosses, so a trace
 * that wanders out and back comes out in pieces, and the neighbors it crosses
 * are left as floating stubs that resonate in the solve. Here:
 *
 * - The picked nets (nets.ts: connected copper, through vias) are kept whole,
 *   from pad to pad on every layer they reach.
 * - Reference copper (a net, not picked, lying under at least a fifth of the
 *   picked copper's outline on another layer: the planes the return current
 *   flows in) is kept, cut `margin` beyond the picked copper's box, with the
 *   stitching vias that fit.
 * - Any other net is kept if it lies wholly inside that box and removed if the
 *   box's edge would cut it, with its vias and the ports and parts on it.
 *
 * The margin defaults to five times the height from the picked copper to its
 * nearest reference layer (at least 1 mm): far enough that the plane's edge
 * barely touches the trace's fringing field.
 */
import type { Vec2 } from '../project/resolve';
import type { Project } from '../project/schema';
import { ImportError, roundToNanometre } from './geometry';
import { boxOf, findNets, type CopperNets } from './nets';
import { lengthReader, overlapsRect, sectionProject, type SectionRect, type SectionSummary } from './section';

export interface TracePick {
  layer: string;
  at: Vec2;
}

export interface TraceSectionSummary extends SectionSummary {
  rect: SectionRect;
  marginMm: number;
  /** Nets picked, reference nets cut at the edge, other nets kept inside, other nets removed at the edge. */
  nets: { picked: number; reference: number; keptInside: number; removed: number };
}

/** A net counts as reference copper when it lies under at least this share of the picked copper's outline. */
const REFERENCE_SHARE = 0.2;
/** Outline sample spacing, mm, and the most samples taken (a long net gets a wider spacing). */
const SAMPLE_STEP_MM = 0.2;
const MAX_SAMPLES = 4000;
const MARGIN_HEIGHTS = 5;
const MIN_MARGIN_MM = 1;

/** The nets under the picks, each once, in pick order. Throws when a pick is on bare laminate. */
export function pickedNets(nets: CopperNets, picks: TracePick[]): number[] {
  const found: number[] = [];
  for (const { layer, at } of picks) {
    const net = nets.netAt(layer, at);
    if (net === null) throw new ImportError(`there is no copper on layer "${layer}" at (${at[0].toFixed(2)}, ${at[1].toFixed(2)}) mm`);
    if (!found.includes(net)) found.push(net);
  }
  return found;
}

/** Points along the polygons' outlines, evenly spaced. */
function outlineSamples(polygons: Vec2[][]): Vec2[] {
  const perimeter = polygons.reduce((sum, p) => sum + p.reduce((s, a, n) => s + Math.hypot(p[(n + 1) % p.length][0] - a[0], p[(n + 1) % p.length][1] - a[1]), 0), 0);
  const step = Math.max(SAMPLE_STEP_MM, perimeter / MAX_SAMPLES);
  const samples: Vec2[] = [];
  for (const p of polygons) {
    let carry = 0;
    p.forEach((a, n) => {
      const b = p[(n + 1) % p.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let s = carry; s < length; s += step) samples.push([a[0] + ((b[0] - a[0]) * s) / length, a[1] + ((b[1] - a[1]) * s) / length]);
      carry = (carry - length) % step;
      if (carry < 0) carry += step;
    });
  }
  return samples;
}

/** Height of each copper layer above the bottom of the stackup, and the stack's thickness, mm (copper sheets have none). */
function copperHeights(doc: Project): { heights: Map<string, number>; total: number } {
  const mm = lengthReader(doc);
  const heights = new Map<string, number>();
  let z = 0;
  doc.stackup.forEach((layer, n) => {
    if (layer.type === 'dielectric') z += mm(layer.thickness, `$.stackup[${n}].thickness`);
    else heights.set(layer.name, z);
  });
  return { heights, total: z };
}

/**
 * The project cut down to the picked traces and the copper around them; see
 * the file comment. `marginMm` overrides the automatic margin. Throws an
 * ImportError when a pick misses copper or the section would keep the whole
 * board.
 */
export function sectionAlongTraces(doc: Project, picks: TracePick[], marginMm?: number, nets: CopperNets = findNets(doc)): { doc: Project; summary: TraceSectionSummary } {
  if (picks.length === 0) throw new ImportError('pick at least one trace');
  if (marginMm !== undefined && !(marginMm >= 0)) throw new ImportError('the margin must be zero or more');
  const picked = new Set(pickedNets(nets, picks));
  const pickedShapes = [...picked].flatMap((net) => nets.shapes[net]);

  // Reference copper: nets under the picked copper's outline on the other layers.
  const samples = pickedShapes.flatMap((s) => outlineSamples([s.polygon]).map((at) => ({ layer: s.layer, at })));
  const under = new Map<number, number>();
  const layers = Object.keys(doc.geometry);
  for (const { layer, at } of samples) {
    const here = new Set<number>();
    for (const other of layers) {
      if (other === layer) continue;
      const net = nets.netAt(other, at);
      if (net !== null && !picked.has(net)) here.add(net);
    }
    for (const net of here) under.set(net, (under.get(net) ?? 0) + 1);
  }
  const reference = new Set([...under].filter(([, count]) => count >= REFERENCE_SHARE * samples.length).map(([net]) => net));

  if (marginMm === undefined) {
    const { heights, total } = copperHeights(doc);
    const signalLayers = new Set(pickedShapes.map((s) => s.layer));
    // A ground pour beside the trace, stitched to the plane, makes the trace's own layer a reference layer too:
    // the height that sets the fringing field is to the next layer.
    const referenceLayers = [...new Set([...reference].flatMap((net) => nets.shapes[net].map((s) => s.layer)))].filter((name) => !signalLayers.has(name));
    // Without reference copper, the nearest other copper layer; on a one-layer board, the stack's thickness.
    const candidates = referenceLayers.length ? referenceLayers : [...heights.keys()].filter((name) => !signalLayers.has(name));
    let height = candidates.length ? Infinity : total;
    for (const a of signalLayers) for (const b of candidates) height = Math.min(height, Math.abs(heights.get(a)! - heights.get(b)!));
    marginMm = Math.max(MARGIN_HEIGHTS * height, MIN_MARGIN_MM);
  }

  // The picked copper and the barrels of its vias: a via with no pad drawn around it still joins the net.
  const barrels = nets.vias.filter((v) => v.nets.some((net) => picked.has(net)))
    .flatMap((v) => v.points.flatMap(([x, y]): Vec2[] => [[x - v.radiusMm, y - v.radiusMm], [x + v.radiusMm, y + v.radiusMm]]));
  const box = boxOf([...pickedShapes.flatMap((s) => s.polygon), ...barrels]);
  const rect: SectionRect = {
    x0: roundToNanometre(box[0] - marginMm), y0: roundToNanometre(box[1] - marginMm),
    x1: roundToNanometre(box[2] + marginMm), y1: roundToNanometre(box[3] + marginMm),
  };

  // Other nets: kept when wholly inside the rectangle, removed when its edge would cut them.
  const within = ([x, y]: Vec2) => x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
  const dropped = new Set<number>();
  let keptInside = 0;
  let removed = 0;
  nets.shapes.forEach((shapes, net) => {
    if (picked.has(net) || reference.has(net)) return;
    if (shapes.every((s) => s.polygon.every(within))) return void keptInside++;
    dropped.add(net);
    if (shapes.some((s) => overlapsRect(s.polygon, rect))) removed++;
  });

  const mm = lengthReader(doc);
  const outlineBox = boxOf(doc.board.outline.map((p, n): Vec2 => [mm(p[0], `$.board.outline[${n}][0]`), mm(p[1], `$.board.outline[${n}][1]`)]));
  const onDropped = (layer: string, at: Vec2) => {
    const net = nets.netAt(layer, at);
    return net !== null && dropped.has(net);
  };
  const result = sectionProject(doc, rect, {
    shape: (layer, index) => dropped.has(nets.shapeNet[layer][index]),
    via: (index) => nets.vias[index].nets.length > 0 && nets.vias[index].nets.every((net) => dropped.has(net)),
    port: (index) => {
      const port = doc.ports[index];
      if (port.kind !== 'sma_edge') {
        const at: Vec2 = [mm(port.x, `$.ports[${index}].x`), mm(port.y, `$.ports[${index}].y`)];
        return port.between.some((layer) => onDropped(layer, at));
      }
      // The pin rests on the signal layer at the board edge; look a micron inside it.
      const along = port.edge.startsWith('y') ? port.x : port.y;
      if (along === undefined) return false;
      const position = mm(along, `$.ports[${index}].${port.edge.startsWith('y') ? 'x' : 'y'}`);
      const edgeAt = { x_min: outlineBox[0] + 1e-3, y_min: outlineBox[1] + 1e-3, x_max: outlineBox[2] - 1e-3, y_max: outlineBox[3] - 1e-3 }[port.edge];
      return onDropped(port.between[0], port.edge.startsWith('y') ? [position, edgeAt] : [edgeAt, position]);
    },
    component: (index) => {
      const c = doc.components![index];
      if ('layer' in c) return [c.from, c.to].some((p, k) => onDropped(c.layer, [mm(p[0], `$.components[${index}].${k ? 'to' : 'from'}[0]`), mm(p[1], `$.components[${index}].${k ? 'to' : 'from'}[1]`)]));
      const at: Vec2 = [mm(c.x, `$.components[${index}].x`), mm(c.y, `$.components[${index}].y`)];
      return c.between.some((layer) => onDropped(layer, at));
    },
  });
  const { summary } = result;
  if (summary.shapesClipped === 0 && summary.shapesRemoved === 0 && summary.removed.length === 0) {
    throw new ImportError('the picked copper and its margin cover the whole board, so there is nothing to cut away (was a ground pour picked?)');
  }
  return {
    doc: result.doc,
    summary: { ...summary, rect, marginMm, nets: { picked: picked.size, reference: reference.size, keptInside, removed } },
  };
}
