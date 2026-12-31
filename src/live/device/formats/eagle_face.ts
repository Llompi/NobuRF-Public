/**
 * The top of an Eagle board as it is made, for the bench's drawing of it (board_face.ts): the silkscreen (tPlace and
 * tNames, with each part's name where it was moved to), the solder mask's openings (each pad, held back by the design
 * rules, and what tStop draws), and the copper with its pours. Eagle keeps a pour as its outline and works the fill
 * out when it is asked to, so the clearances are worked out here, from the same design rules.
 */
import { placeBox } from './board_design';
import { allFinite, grownOutline, INK_PAD_NUMBERS, InkBuilder, ROUND, ShapeBudget, shapesIn, STROKE_NUMBERS, type FaceBuilder, type InkRun } from './board_ink';
import { drawLettering, MAX_LETTERS } from './stroke_letters';
import { islandsOf } from './pour_islands';
import type { Tag } from './xml_tags';

/** Eagle's rotation attribute: "R90", "MR180" (mirrored, so on the bottom), "SR45" (spin: text kept as turned, even upside down). */
export function eagleRot(rot: string | undefined): { deg: number; mirror: boolean; spin: boolean } {
  const m = /^(S?)(M?)R(-?[\d.]+)$/.exec(rot ?? 'R0');
  return { deg: m ? Number(m[3]) : 0, mirror: !!m?.[2], spin: !!m?.[1] };
}

/** Points along an Eagle arc wire from (x1,y1) to (x2,y2) turning `curveDeg` counterclockwise (negative: clockwise). */
export function arcThrough(x1: number, y1: number, x2: number, y2: number, curveDeg: number): Array<[number, number]> {
  const t = (curveDeg * Math.PI) / 180, chord = Math.hypot(x2 - x1, y2 - y1);
  if (!chord || !Number.isFinite(t) || Math.abs(Math.sin(t / 2)) < 1e-9) return [];
  const r = chord / (2 * Math.sin(Math.abs(t) / 2));
  // The center sits on the chord's perpendicular bisector, on the left of x1->x2 for a counterclockwise turn under 180.
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2)) * Math.sign(t) * (Math.abs(t) > Math.PI ? -1 : 1);
  const cx = mx - (h * (y2 - y1)) / chord, cy = my + (h * (x2 - x1)) / chord;
  const a0 = Math.atan2(y1 - cy, x1 - cx), out: Array<[number, number]> = [];
  for (let k = 1; k < 36; k++) { const a = a0 + (t * k) / 36; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  return out;
}

/** What Eagle's layers are for here, each top layer with its bottom twin, which a mirrored part brings to the top. */
const SILK = { top: [21, 25], bottom: [22, 26] }, STOP = { top: [29], bottom: [30] }, KEEP_OUT = { top: [41], bottom: [42] }, COPPER = { top: [1], bottom: [16] };
const DIMENSION = 20;
const isKeepOut = (layer: number) => layer === KEEP_OUT.top[0] || layer === KEEP_OUT.bottom[0];
type Purpose = typeof SILK;

interface Text { layer: number; words: string; x: number; y: number; sizeMm: number; penShare: number; rot: string | undefined; align: string }
interface Pad { name: string; x: number; y: number; w: number; h: number; angleRad: number; cornerMm: number; side: 'top' | 'bottom' | 'through'; stop: boolean; thermals: boolean }
/** Everything a package or the board itself draws, by Eagle layer. */
class Drawing {
  readonly layers = new Map<number, InkBuilder>();
  readonly texts: Text[] = [];
  readonly pads: Pad[] = [];
  ink(layer: number): InkBuilder { return this.layers.get(layer) ?? this.layers.set(layer, new InkBuilder()).get(layer)!; }
  runs(purpose: Purpose, mirrored: boolean): InkRun<number[]>[] { return purpose[mirrored ? 'bottom' : 'top'].flatMap((layer) => this.layers.get(layer)?.runs ?? []); }
}

interface Pour { points: number[]; borderMm: number; isolateMm: number; rank: number; isCutout: boolean; hasIslands: boolean; hasThermals: boolean }
interface Signal { wires: InkBuilder; vias: Array<{ x: number; y: number; dMm: number; drillMm: number; alwaysOpen: boolean }>; pours: Pour[]; pads: Set<string> }
interface Element { name: string; value: string; packageKey: string; x: number; y: number; rot: string | undefined; isSmashed: boolean; texts: Text[]; attributes: Map<string, string> }

const padKey = (element: string, pad: string) => `${element}\u0000${pad}`;
/** Eagle's own share of a text's height its pen takes, percent, where the file gives none. */
const DEFAULT_PEN_PERCENT = 8;
/** A capital's height as a share of the size Eagle gives its text. */
const CAPITAL_SHARE = 0.85;
const DEFAULT_CLEARANCE_MM = 0.2, DEFAULT_MASK_MARGIN_MM = 0.1, DEFAULT_THERMAL_GAP_MM = 0.254;

/** Pads and texts of parts put on one board at most, and looks from a pour at what it may have to keep clear of: a package used by every part, or pours by the thousand, can ask for any number. */
const MAX_PLACED = 500_000, MAX_POUR_LOOKS = 5e7;

/** Collects the file's shapes as the reader walks its tags; draw() then lays down the face. */
export class EagleFace {
  private readonly packages = new Map<string, Drawing>();
  private readonly plain = new Drawing();
  private readonly signals: Signal[] = [];
  private readonly elements: Element[] = [];
  private library = '';
  private drawing: Drawing | null = null;
  private signal: Signal | null = null;
  private element: Element | null = null;
  private polygon: (Pour & { layer: number; curve: number }) | null = null;

  tag(t: Tag): void {
    if (t.open) this.opened(t);
    if (t.close) this.closed(t.name);
  }

  private opened(t: Tag): void {
    const a = t.attrs, num = (k: string) => Number(a[k]), layer = num('layer');
    switch (t.name) {
      case 'library': this.library = a.name ?? ''; return;
      case 'plain': this.drawing = this.plain; return;
      case 'package': this.drawing = new Drawing(); this.packages.set(`${this.library}\u0000${a.name}`, this.drawing); return;
      case 'element':
        this.element = { name: a.name ?? '', value: a.value ?? '', packageKey: `${a.library}\u0000${a.package}`, x: num('x'), y: num('y'), rot: a.rot, isSmashed: a.smashed === 'yes', texts: [], attributes: new Map() };
        this.elements.push(this.element);
        return;
      case 'attribute':
        if (!this.element || !a.name) return;
        if (a.value !== undefined) this.element.attributes.set(a.name.toUpperCase(), a.value);
        if (a.x !== undefined && a.display !== 'off') this.element.texts.push(this.textOf(t, `>${a.name}`));
        return;
      case 'signal': this.signal = { wires: new InkBuilder(), vias: [], pours: [], pads: new Set() }; this.signals.push(this.signal); return;
      case 'contactref': this.signal?.pads.add(padKey(a.element, a.pad)); return;
      case 'via': {
        const drillMm = num('drill');
        this.signal?.vias.push({ x: num('x'), y: num('y'), dMm: num('diameter') || Math.max(2 * drillMm, drillMm + 0.3), drillMm, alwaysOpen: a.alwaysstop === 'yes' });
        return;
      }
      case 'vertex': this.corner(num('x'), num('y')); if (this.polygon) this.polygon.curve = num('curve') || 0; return;
      case 'polygon':
        this.polygon = { layer, points: [], curve: 0, borderMm: num('width') || 0, isolateMm: num('isolate') || 0, rank: num('rank') || 1, isCutout: a.pour === 'cutout', hasIslands: a.orphans === 'yes', hasThermals: a.thermals !== 'no' };
        return;
      case 'smd': {
        const w = num('dx'), h = num('dy');
        this.drawing?.pads.push({ name: a.name, x: num('x'), y: num('y'), w, h, angleRad: radians(eagleRot(a.rot).deg), cornerMm: ((num('roundness') || 0) / 100) * Math.min(w, h) / 2, side: layer === COPPER.bottom[0] ? 'bottom' : 'top', stop: a.stop !== 'no', thermals: a.thermals !== 'no' });
        return;
      }
      case 'pad': {
        const drill = num('drill'), d = num('diameter') || drill * 1.6 + 0.2, isLong = a.shape === 'long' || a.shape === 'offset', angleRad = radians(eagleRot(a.rot).deg);
        // An offset pad reaches out from its hole; a long one lies across it.
        const outMm = a.shape === 'offset' ? d / 2 : 0;
        this.drawing?.pads.push({ name: a.name, x: num('x') + outMm * Math.cos(angleRad), y: num('y') + outMm * Math.sin(angleRad), w: isLong ? 2 * d : d, h: d, angleRad, cornerMm: a.shape === 'square' ? 0 : a.shape === 'octagon' ? 0.3 * d : ROUND, side: 'through', stop: a.stop !== 'no', thermals: a.thermals !== 'no' });
        return;
      }
    }
    const ink = this.signal ? (layer === COPPER.top[0] ? this.signal.wires : null) : this.drawing?.ink(layer);
    if (!ink || !this.drawing && !this.signal) return;
    switch (t.name) {
      case 'wire': {
        const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(num);
        ink.path([x1, y1, ...arcThrough(x1, y1, x2, y2, num('curve') || 0).flat(), x2, y2], num('width') || (layer === DIMENSION || isKeepOut(layer) ? 0.01 : 0));
        return;
      }
      case 'rectangle': {
        const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(num);
        ink.pad((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1), Math.abs(y2 - y1), radians(eagleRot(a.rot).deg), 0);
        return;
      }
      case 'circle': {
        const r = num('radius'), x = num('x'), y = num('y'), penMm = num('width') || 0;
        // Eagle fills a circle drawn with no width.
        if (penMm) ink.path(Array.from({ length: 49 }, (_, k) => [x + r * Math.cos((k * Math.PI) / 24), y + r * Math.sin((k * Math.PI) / 24)]).flat(), penMm);
        else ink.pad(x, y, 2 * r, 2 * r, 0, ROUND);
        return;
      }
      case 'text': this.drawing?.texts.push(this.textOf(t, t.words())); return;
    }
  }

  private textOf(t: Tag, words: string): Text {
    const a = t.attrs, percent = Number(a.ratio);
    return { layer: Number(a.layer), words, x: Number(a.x), y: Number(a.y), sizeMm: Number(a.size), penShare: (Number.isFinite(percent) && percent > 0 ? percent : DEFAULT_PEN_PERCENT) / 100, rot: a.rot, align: a.align ?? 'bottom-left' };
  }

  /** The polygon's next corner, along an arc when the corner before it says so. */
  private corner(x: number, y: number): void {
    const p = this.polygon;
    if (!p) return;
    if (p.curve && p.points.length) p.points.push(...arcThrough(p.points[p.points.length - 2], p.points[p.points.length - 1], x, y, p.curve).flat());
    p.points.push(x, y);
  }

  private closed(name: string): void {
    switch (name) {
      case 'plain': case 'package': this.drawing = null; return;
      case 'element': this.element = null; return;
      case 'signal': this.signal = null; return;
      case 'polygon': {
        const p = this.polygon;
        if (!p?.points.length) { this.polygon = null; return; }
        if (p.curve) this.corner(p.points[0], p.points[1]);
        this.polygon = null;
        const { layer, points, borderMm, isCutout } = p;
        // A corner with no place would leave the pour with no outline to show within.
        if (this.signal) { if (layer === COPPER.top[0] && allFinite(points)) this.signal.pours.push(p); return; }
        if (!this.drawing) return;
        // A cut-out in a package or on the board keeps pours out of it, as a keep-out does.
        const ink = this.drawing.ink(isCutout ? (layer === COPPER.bottom[0] ? KEEP_OUT.bottom[0] : KEEP_OUT.top[0]) : layer);
        ink.polygon(points);
        if (borderMm) ink.path([...points, points[0], points[1]], borderMm);
      }
    }
  }

  /** Lays the face down. ruleMm: a length from the design rules, null when the file has none. Returns the characters with no letter here, and what the file asks for past what is drawn. */
  draw(face: FaceBuilder, ruleMm: (name: string) => number | null, ruleNumber: (name: string) => number | null): { noLetterFor: string[]; leftOut: string[]; unsearched: number } {
    const silk = face.silk = new InkBuilder(), mask = face.maskOpenings = new InkBuilder(), copper = face.copper = new InkBuilder();
    const noLetterFor = new Set<string>(), letters = new ShapeBudget(MAX_LETTERS), placed = new ShapeBudget(MAX_PLACED);
    const clearanceMm = ruleMm('mdWireWire') ?? DEFAULT_CLEARANCE_MM, edgeClearanceMm = ruleMm('mdCopperDimension') ?? DEFAULT_CLEARANCE_MM;
    const least = ruleMm('mlMinStopFrame') ?? DEFAULT_MASK_MARGIN_MM, most = Math.max(least, ruleMm('mlMaxStopFrame') ?? least), share = ruleNumber('mvStopFrame') ?? 1;
    const maskMarginMm = (w: number, h: number) => Math.min(most, Math.max(least, share * Math.min(w, h)));
    const thermalGapMm = ruleMm('slThermalIsolate') ?? DEFAULT_THERMAL_GAP_MM;
    const openVia = ruleMm('mlViaStopLimit') ?? 0;

    /** Copper that isn't a pour, each with the pads and signal it belongs to, for the pours to keep clear of. */
    const pads: Array<Pad & { key: string }> = [], printed = new InkBuilder(), keepOut = new InkBuilder();
    keepOut.place(this.plain.runs(KEEP_OUT, false), 0, 0);
    printed.place(this.plain.runs(COPPER, false), 0, 0);
    silk.place(this.plain.runs(SILK, false), 0, 0);
    mask.place(this.plain.runs(STOP, false), 0, 0);
    const letter = (text: Text, words: string, x: number, y: number, deg: number, mirrored: boolean, spin: boolean) => {
      if (!letters.take(words.length)) return;
      const [up, along] = text.align === 'center' ? ['center', 'center'] : text.align.split('-');
      const shareOf = { left: 0, bottom: 0, center: 0.5, right: 1, top: 1 } as Record<string, number>;
      let alongLine = shareOf[along] ?? 0, upLines = shareOf[up] ?? 0, turn = ((deg % 360) + 360) % 360;
      // Eagle turns text that would read upside down round about its own middle, unless it is told to spin.
      if (!spin && turn > 90 && turn <= 270) { turn -= 180; alongLine = 1 - alongLine; upLines = 1 - upLines; }
      for (const c of drawLettering(silk, { text: words, x, y, angleRad: radians(turn), heightMm: CAPITAL_SHARE * text.sizeMm, widthMm: CAPITAL_SHARE * text.sizeMm, penMm: text.sizeMm * text.penShare, alongLine, upLines, mirrored })) noLetterFor.add(c);
    };
    /** A text's words with Eagle's placeholders filled in; null for one with nothing to say. */
    const wordsOf = (text: Text, of: Element | null): string | null => {
      const placeholder = /^>(\w+)$/.exec(text.words.trim())?.[1].toUpperCase();
      if (!placeholder) return text.words.trim() ? text.words : null;
      return (placeholder === 'NAME' ? of?.name : placeholder === 'VALUE' ? of?.value : of?.attributes.get(placeholder)) || null;
    };
    const isSilk = (layer: number, mirrored: boolean) => SILK[mirrored ? 'bottom' : 'top'].includes(layer);
    for (const text of this.plain.texts) {
      const words = wordsOf(text, null), r = eagleRot(text.rot);
      if (words && isSilk(text.layer, false)) letter(text, words, text.x, text.y, r.deg, r.mirror, r.spin);
    }
    for (const e of this.elements) {
      const drawn = this.packages.get(e.packageKey), { deg, mirror } = eagleRot(e.rot);
      if (!drawn || !Number.isFinite(e.x) || !Number.isFinite(e.y)) continue;
      if (!placed.take(drawn.texts.length + drawn.pads.length)) break;
      const place = (x: number, y: number) => { const b = placeBox({ x0: x, y0: y, x1: x, y1: y }, e.x, e.y, deg, mirror); return { x: b.x0, y: b.y0 }; };
      for (const [purpose, into] of [[SILK, silk], [STOP, mask], [KEEP_OUT, keepOut], [COPPER, printed]] as const) into.place(drawn.runs(purpose, mirror), e.x, e.y, radians(deg), mirror);
      for (const text of drawn.texts) {
        // A part whose labels were pulled off it (smashed) has them as its own texts, wherever they were moved to.
        if (!isSilk(text.layer, mirror) || (e.isSmashed && text.words.trim().startsWith('>'))) continue;
        const words = wordsOf(text, e), r = eagleRot(text.rot), at = place(text.x, text.y);
        if (words) letter(text, words, at.x, at.y, mirror ? deg - r.deg : deg + r.deg, mirror !== r.mirror, r.spin);
      }
      for (const text of e.texts) {
        const words = wordsOf(text, e), r = eagleRot(text.rot);
        if (words && isSilk(text.layer, false)) letter(text, words, text.x, text.y, r.deg, r.mirror, r.spin);
      }
      for (const pad of drawn.pads) {
        if (pad.side !== 'through' && (pad.side === 'bottom') !== mirror) continue;
        const at = place(pad.x, pad.y), angleRad = radians(deg) + (mirror ? -1 : 1) * pad.angleRad;
        pads.push({ ...pad, ...at, angleRad, key: padKey(e.name, pad.name) });
        const marginMm = maskMarginMm(pad.w, pad.h);
        if (pad.stop) mask.pad(at.x, at.y, pad.w + 2 * marginMm, pad.h + 2 * marginMm, angleRad, pad.cornerMm && pad.cornerMm + marginMm);
      }
    }

    // Pours from the lowest priority up, each cut clear of everything on another signal, and of its pours that come after.
    const pours = this.signals.flatMap((signal) => signal.pours.filter((p) => !p.isCutout).map((pour) => ({ signal, pour }))).sort((a, b) => b.pour.rank - a.pour.rank);
    const cutouts = this.signals.flatMap((signal) => signal.pours.filter((p) => p.isCutout));
    const looked = { cells: 0 }, reaches = pours.map(({ pour }) => extent(pour.points)), pourShapes = new ShapeBudget(), pourLooks = new ShapeBudget(MAX_POUR_LOOKS);
    const eachLooksAt = pads.length + shapesIn(printed.runs) + shapesIn(keepOut.runs) + this.signals.reduce((sum, signal) => sum + signal.vias.length + shapesIn(signal.wires.runs), 0) + pours.length + this.signals.length;
    let unsearched = 0;
    for (const [turn, { signal, pour }] of pours.entries()) {
      if (!pourLooks.take(eachLooksAt)) break;
      const gapMm = Math.max(pour.isolateMm, clearanceMm), closed = [...pour.points, pour.points[0], pour.points[1]], fill = new InkBuilder(), own = new InkBuilder();
      const [x0, y0, x1, y1] = reaches[turn], penMm = pour.borderMm / 2;
      const isNear = (x: number, y: number, reachMm: number) => x > x0 - reachMm && x < x1 + reachMm && y > y0 - reachMm && y < y1 + reachMm;
      fill.polygon(pour.points);
      fill.path(closed, pour.borderMm);
      own.place(signal.wires.runs, 0, 0);
      for (const v of signal.vias) own.pad(v.x, v.y, v.dMm, v.dMm, 0, ROUND);
      const nearPads = pads.filter((p) => isNear(p.x, p.y, Math.hypot(p.w, p.h) / 2 + Math.max(gapMm, thermalGapMm))), ownPads = nearPads.filter((p) => signal.pads.has(p.key));
      for (const p of ownPads) own.pad(p.x, p.y, p.w, p.h, p.angleRad, p.cornerMm);
      // A pad of the pour's own signal is held off it but for four spokes, so that it can be soldered. These come before
      // the clearances round other signals, which a spoke must not bridge.
      const spoked = pour.hasThermals ? ownPads.filter((p) => p.thermals) : [];
      for (const p of spoked) fill.pad(p.x, p.y, p.w + 2 * thermalGapMm, p.h + 2 * thermalGapMm, p.angleRad, p.cornerMm + thermalGapMm, true);
      for (const p of spoked) for (const [reachMm, quarter] of [[p.w / 2, 0], [p.h / 2, Math.PI / 2]]) {
        const outMm = reachMm + thermalGapMm, dx = outMm * Math.cos(p.angleRad + quarter), dy = outMm * Math.sin(p.angleRad + quarter);
        fill.stroke(p.x - dx, p.y - dy, p.x + dx, p.y + dy, pour.borderMm);
      }
      for (const p of nearPads) if (!signal.pads.has(p.key)) fill.pad(p.x, p.y, p.w + 2 * gapMm, p.h + 2 * gapMm, p.angleRad, p.cornerMm + gapMm, true);
      for (let k = turn + 1; k < pours.length; k++) if (pours[k].signal !== signal) {
        const theirs = pours[k].pour, apartMm = Math.max(gapMm, theirs.isolateMm), reachMm = penMm + theirs.borderMm / 2 + apartMm, [tx0, ty0, tx1, ty1] = reaches[k];
        if (tx0 - reachMm > x1 || tx1 + reachMm < x0 || ty0 - reachMm > y1 || ty1 + reachMm < y0) continue;
        fill.polygon(theirs.points, true);
        fill.path([...theirs.points, theirs.points[0], theirs.points[1]], theirs.borderMm + 2 * apartMm, true);
      }
      const cutRound = ({ strokes: s }: InkRun<number[]>) => {
        for (let i = 0; i < s.length; i += STROKE_NUMBERS) {
          const reachMm = s[i + 4] / 2 + gapMm + Math.hypot(s[i + 2] - s[i], s[i + 3] - s[i + 1]) / 2;
          if (isNear((s[i] + s[i + 2]) / 2, (s[i + 1] + s[i + 3]) / 2, reachMm)) fill.stroke(s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4] + 2 * gapMm, true);
        }
      };
      for (const other of this.signals) {
        if (other === signal) continue;
        other.wires.runs.forEach(cutRound);
        for (const v of other.vias) if (isNear(v.x, v.y, v.dMm / 2 + gapMm)) fill.pad(v.x, v.y, v.dMm + 2 * gapMm, v.dMm + 2 * gapMm, 0, ROUND, true);
      }
      for (const run of printed.runs) {
        cutRound(run);
        for (const points of run.polygons) { fill.polygon(points, true); fill.path([...points, points[0], points[1]], 2 * gapMm, true); }
        for (let i = 0, p = run.pads; i < p.length; i += INK_PAD_NUMBERS) fill.pad(p[i], p[i + 1], p[i + 2] + 2 * gapMm, p[i + 3] + 2 * gapMm, p[i + 4], p[i + 5] + gapMm, true);
      }
      for (const cut of cutouts) fill.polygon(cut.points, true);
      fill.place(keepOut.runs, 0, 0, 0, false, true);
      for (const { strokes: s } of this.plain.layers.get(DIMENSION)?.runs ?? []) for (let i = 0; i < s.length; i += STROKE_NUMBERS) fill.stroke(s[i], s[i + 1], s[i + 2], s[i + 3], 2 * edgeClearanceMm, true);
      const islands = pour.hasIslands ? null : islandsOf(fill.runs, own.runs, [x0 - penMm, y0 - penMm, x1 + penMm, y1 + penMm], pour.borderMm, looked);
      if (!islands && !pour.hasIslands) unsearched++;
      if (islands) for (let i = 0; i < islands.length; i += STROKE_NUMBERS) fill.stroke(islands[i], islands[i + 1], islands[i + 2], islands[i + 3], islands[i + 4], true);
      if (!pourShapes.take(shapesIn(fill.runs))) break;
      copper.placeInside(fill.runs, grownOutline(pour.points, pour.borderMm / 2));
    }
    copper.place(printed.runs, 0, 0);
    for (const signal of this.signals) {
      copper.place(signal.wires.runs, 0, 0);
      for (const v of signal.vias) {
        copper.pad(v.x, v.y, v.dMm, v.dMm, 0, ROUND);
        const marginMm = maskMarginMm(v.dMm, v.dMm);
        if (v.alwaysOpen || v.drillMm > openVia) mask.pad(v.x, v.y, v.dMm + 2 * marginMm, v.dMm + 2 * marginMm, 0, ROUND);
      }
    }
    for (const p of pads) copper.pad(p.x, p.y, p.w, p.h, p.angleRad, p.cornerMm);
    return { noLetterFor: [...noLetterFor], leftOut: [...(letters.isSpent ? ['lettering past 100,000 characters'] : []), ...(placed.isSpent ? ['parts past half a million pads and texts'] : []), ...(pourShapes.isSpent || pourLooks.isSpent ? ['some of the pours, which ask for more shapes than Live works out,'] : [])], unsearched };
  }
}

const radians = (deg: number) => (deg * Math.PI) / 180;
function extent(points: number[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < points.length; i += 2) { x0 = Math.min(x0, points[i]); x1 = Math.max(x1, points[i]); y0 = Math.min(y0, points[i + 1]); y1 = Math.max(y1, points[i + 1]); }
  return [x0, y0, x1, y1];
}
