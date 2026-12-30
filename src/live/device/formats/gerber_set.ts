/**
 * A fab package: the Gerber layers, drill files and (when there is one) the
 * pick-and-place list every PCB tool writes for a board house, as a zip or as
 * loose files dropped together. Each file is sorted by its Gerber X2
 * FileFunction where it has one and by the naming habits of KiCad, Altium,
 * Eagle, OrCAD and gEDA where it has not. The outline comes from the
 * profile layer, the copper from the outer layers, holes from the drill
 * files, parts from the position file (sized by the courtyard layer when the
 * package has one, else by package name), and thickness and layer count from
 * a KiCad/Altium job file (.gbrjob). Whatever is missing is guessed and
 * reported as a guess.
 */
import { textOf, type Files } from './archive';
import { emptyBox, emptyDesign, growBox, okBox, placeBox, type BoardDesign, type Box, type SizeFrom } from './board_design';
import { InkBuilder } from './board_ink';
import { looksLikeDrill, readDrill } from './excellon_lite';
import { looksLikeGerber, readGerber, type GerberLayer } from './gerber_lite';
import { packageSize } from './package_size';
import { looksLikePositions, readPositions, type Placement } from './position_file';

export type LayerRole = 'top' | 'bottom' | 'inner' | 'outline' | 'drill' | 'positions' | 'silk-top' | 'mask-top' | 'courtyard-top' | 'courtyard-bottom' | 'job' | 'other';

const base = (path: string) => path.split('/').pop()!.toLowerCase();

/** A layer's role from its file name alone (the fallback when the file carries no X2 FileFunction). */
export function roleFromName(path: string): LayerRole | null {
  const n = base(path);
  if (n.endsWith('.gbrjob')) return 'job';
  if (/\.(drl|drd|xln|exc|tap|npt|cnc|nc)$|[._-]drill|drills?\.|\bnpth\b|-pth\./.test(n)) return 'drill';
  if (/\.(pos|mnt|mnb)$|pick.?place|centroid|[-_]cpl|cpl[-_.]|[-_]pos\.csv$|position/.test(n)) return 'positions';
  if (/[fb][._]c(ou)?rt?y(ar)?d/.test(n)) return n.match(/(^|[^a-z])b[._]c/) ? 'courtyard-bottom' : 'courtyard-top';
  if (/edge[._]cuts|\.gko$|\.gm\d*$|\.gml$|outline|profile|\.dim$|\.mil$|\.bor$/.test(n)) return 'outline';
  if (/(^|[^a-z])f[._]cu|\.gtl$|\.cmp$|\.top$|top[._ ]?copper|copper[._]top|toplayer|\.top\.gbr$|^top\.(gbr|ger)$/.test(n)) return 'top';
  if (/(^|[^a-z])b[._]cu|\.gbl$|\.sol$|\.bot$|bottom[._ ]?copper|copper[._]bottom|bottomlayer|\.bottom\.gbr$|^bottom\.(gbr|ger)$/.test(n)) return 'bottom';
  if (/in(ner)?\d+[._]cu|\.g\d+$|\.gp\d+$|\.ly\d+$|\.in\d+$|internalplane\d|inner\d/.test(n)) return 'inner';
  // Silkscreen and mask names say which side they are for; the bottom's fall through to the line below.
  const isBottoms = /(^|[^a-z])bot(tom)?/.test(n);
  if (!isBottoms && /(^|[^a-z])f[._]silk|\.gto$|\.(plc|tsk|sst)$|(^|[^a-z])top[._ -]?(silk|overlay|legend)|(silk|legend|overlay)(screen)?[._ -]?top/.test(n)) return 'silk-top';
  if (/(paste|cream)[._ -]?mask/.test(n)) return 'other';
  if (!isBottoms && /(^|[^a-z])f[._]mask|\.gts$|\.(stc|tsm|smt)$|(^|[^a-z])top[._ -]?(solder)?[._ -]?mask|mask[._ -]?top/.test(n)) return 'mask-top';
  if (/mask|silk|paste|cream|\.gt[osp]$|\.gb[osp]$|\.g[tb]a$|\.(stc|sts|plc|pls|crc|crs|tsm|bsm|tsk|bsk|tsp|bsp|smt|smb|sst|ssb|spt|spb)$|fab|adhes|glue|user|margin|comment|drawing|eco\d|keepout/.test(n)) return 'other';
  return null;
}

/** A Gerber's role from its X2 FileFunction ("Copper,L1,Top", "Profile,NP", "Other,Courtyard"...). */
function roleFromFunction(ff: string): LayerRole {
  const [kind, a, b] = ff.split(',');
  if (kind === 'Copper') return b === 'Top' || (a === 'L1' && !b) ? 'top' : b === 'Bot' ? 'bottom' : 'inner';
  if (kind === 'Profile') return 'outline';
  if (kind === 'Legend' && a === 'Top') return 'silk-top';
  if (kind === 'Soldermask' && a === 'Top') return 'mask-top';
  if (/Courtyard/i.test(ff)) return /Bot/i.test(ff) ? 'courtyard-bottom' : 'courtyard-top';
  return 'other';
}

/** True when the files hold at least one Gerber copper or outline layer: a fab package, not something else zipped. */
export function isGerberSet(files: Files): boolean {
  for (const [path, bytes] of files) {
    const role = roleFromName(path);
    if (role === 'top' || role === 'bottom' || role === 'outline') return true;
    if (role === null && bytes.length < 50_000_000 && looksLikeGerber(textOf(bytes.subarray(0, 20000)))) return true;
  }
  return false;
}

/** Group a layer's drawn strokes into connected outlines and give each its box (for courtyards). */
function strokeLoops(layer: GerberLayer): Box[] {
  const parent = new Map<string, string>();
  const key = (x: number, y: number) => `${Math.round(x * 100)},${Math.round(y * 100)}`;
  const find = (k: string): string => { let r = k; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(k, r); return r; };
  const s = layer.strokes;
  for (let i = 0; i < s.length; i += 5) {
    const a = key(s[i], s[i + 1]), b = key(s[i + 2], s[i + 3]);
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    parent.set(find(a), find(b));
  }
  const boxes = new Map<string, Box>();
  for (let i = 0; i < s.length; i += 5) {
    const r = find(key(s[i], s[i + 1]));
    const b = boxes.get(r) ?? emptyBox();
    growBox(b, s[i], s[i + 1]); growBox(b, s[i + 2], s[i + 3]);
    boxes.set(r, b);
  }
  for (const g of layer.regions) { const b = emptyBox(); for (let i = 0; i < g.length; i += 2) growBox(b, g[i], g[i + 1]); boxes.set(`r${boxes.size}`, b); }
  return [...boxes.values()].filter(okBox);
}

const area = (b: Box) => (b.x1 - b.x0) * (b.y1 - b.y0);
const inside = (b: Box, x: number, y: number) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Copper this far outside the outline is not drawn (logos and fab notes some CAM tools put on copper). */
const OFF_BOARD_MM = 1;

/** Whether two files of one role belong to two boards: the same name in two folders, or names alike in all but the board's own. */
function areTwoBoards(a: string, b: string): boolean {
  const [x, y] = [base(a), base(b)];
  if (x === y) return a !== b;
  let same = 0;
  while (same < Math.min(x.length, y.length) && x[x.length - 1 - same] === y[y.length - 1 - same]) same++;
  const ending = x.slice(x.length - same);
  return roleFromName(ending) !== null || /[a-z0-9].*\./.test(ending);
}

/** How alike two files are named: in the same folder first, then by how many letters their names start alike. */
function kinship(a: string, b: string): number {
  const folder = (path: string) => path.slice(0, path.lastIndexOf('/') + 1), [x, y] = [base(a), base(b)];
  let same = 0;
  while (same < Math.min(x.length, y.length) && x[same] === y[same]) same++;
  return same + (folder(a) === folder(b) ? 1000 : 0);
}

export function gerberSetDesign(files: Files, label: string): BoardDesign {
  const design = emptyDesign('Gerber set');
  const layers = new Map<LayerRole, Array<{ path: string; layer?: GerberLayer; text: string }>>();
  const unknown: string[] = [];
  for (const [path, bytes] of files) {
    if (/(^|\/)(__MACOSX|\.)/.test(path)) continue;
    const text = textOf(bytes);
    let role = roleFromName(path);
    if (role === 'job') { (layers.get('job') ?? layers.set('job', []).get('job')!).push({ path, text }); continue; }
    if (looksLikeDrill(text)) role = 'drill';
    else if (looksLikeGerber(text)) {
      const layer = readGerber(text);
      // KiCad tags courtyards "Other,User": the name says more than the function there.
      if (layer.fileFunction && !(role?.startsWith('courtyard') && layer.fileFunction.startsWith('Other'))) role = roleFromFunction(layer.fileFunction);
      else if (role === 'drill' || role === 'positions') role = null; // a Gerber named like something else
      if (role === null) { unknown.push(base(path)); continue; }
      if (role !== 'other') (layers.get(role) ?? layers.set(role, []).get(role)!).push({ path, layer, text: '' });
      continue;
    } else if (role !== 'positions' && looksLikePositions(text)) role = 'positions';
    if (role === 'drill' || role === 'positions') (layers.get(role) ?? layers.set(role, []).get(role)!).push({ path, text });
    else if (role !== 'other') unknown.push(base(path));
  }
  // Two boards in one set: only the first one's files are used.
  const coppers = (layers.get('top') ?? layers.get('bottom') ?? []).map((l) => l.path), [mine] = coppers;
  if (coppers.some((other) => areTwoBoards(mine, other))) {
    const others: string[] = [];
    for (const [role, list] of layers) layers.set(role, list.filter(({ path }) => {
      const isMine = coppers.every((copper) => kinship(path, mine) >= kinship(path, copper));
      if (!isMine) others.push(path);
      return isMine;
    }));
    design.skipped.push(`Files of another board in the set: ${others.join(', ')} (used the board of ${mine}).`);
  }
  // One file per role: a set with two top copper files (two boards zipped together, or Altium's GM1..GMn mechanical
  // layers all named like outlines) uses the likeliest one and names the rest as left out.
  const likeliest: Partial<Record<LayerRole, RegExp>> = { outline: /\.gko$|\.gm1$|edge|outline|profile|\.gml$|\.mil$/i };
  for (const role of ['top', 'bottom', 'outline'] as const) {
    const list = layers.get(role);
    if (!list || list.length < 2) continue;
    const pick = list.find((l) => /Profile/.test(l.layer?.fileFunction ?? '')) ?? list.find((l) => likeliest[role]?.test(base(l.path))) ?? list[0];
    design.skipped.push(`${role === 'outline' ? 'Other outline or mechanical layers' : `Other ${role} copper files`}: ${list.filter((l) => l !== pick).map((l) => base(l.path)).join(', ')} (used ${base(pick.path)}).`);
    layers.set(role, [pick]);
  }
  for (const role of ['top', 'bottom', 'outline'] as const) {
    const used = layers.get(role)?.[0];
    if (used?.layer?.assumed.length) design.guessed.push(`${base(used.path)}: ${used.layer.assumed.join('; ')}.`);
  }
  const top = layers.get('top')?.[0]?.layer, bottom = layers.get('bottom')?.[0]?.layer;
  const outlineLayer = layers.get('outline')?.[0]?.layer;
  if (!top && !bottom && !outlineLayer) throw new Error(`${label} has no copper or outline Gerber the bench could find (looked for X2 file functions and KiCad, Altium, Eagle, OrCAD names)`);
  const names = (role: LayerRole) => (layers.get(role) ?? []).map((l) => base(l.path)).join(', ');

  // Job file: thickness, layer count, project name.
  const job = layers.get('job')?.[0];
  if (job) {
    try {
      const j = JSON.parse(job.text) as { GeneralSpecs?: { BoardThickness?: number; LayerNumber?: number; ProjectId?: { Name?: string } } };
      const g = j.GeneralSpecs ?? {};
      if (typeof g.BoardThickness === 'number' && g.BoardThickness > 0) design.thicknessMm = g.BoardThickness;
      if (typeof g.LayerNumber === 'number' && g.LayerNumber > 0) design.copperLayers = g.LayerNumber;
      design.title = g.ProjectId?.Name || undefined;
      design.read.push(`Stackup: from the job file ${base(job.path)}${design.thicknessMm ? `, ${design.thicknessMm} mm thick` : ''}${design.copperLayers ? `, ${design.copperLayers} copper layers` : ''}.`);
    } catch { design.skipped.push(`${base(job.path)}: not a readable job file.`); }
  }
  if (design.copperLayers === null) {
    const count = (top ? 1 : 0) + (bottom ? 1 : 0) + (layers.get('inner')?.length ?? 0);
    if (count) { design.copperLayers = count; design.read.push(`Copper layers: ${count}, counted from the copper Gerbers.`); }
  }

  // Outline.
  if (outlineLayer && okBox(outlineLayer.bounds)) {
    // The outline is the drawn center line; strokes' pen width is not part of the board.
    const b = emptyBox(), s = outlineLayer.strokes;
    for (let i = 0; i < s.length; i += 5) { growBox(b, s[i], s[i + 1]); growBox(b, s[i + 2], s[i + 3]); }
    for (const g of outlineLayer.regions) for (let i = 0; i < g.length; i += 2) growBox(b, g[i], g[i + 1]);
    if (okBox(b)) { design.outline = b; design.read.push(`Board outline: ${names('outline')}.`); }
  }
  if (!design.outline) {
    const b = emptyBox();
    for (const l of [top, bottom]) if (l && okBox(l.bounds)) { growBox(b, l.bounds.x0, l.bounds.y0); growBox(b, l.bounds.x1, l.bounds.y1); }
    if (okBox(b)) { design.outline = b; design.guessed.push('Board outline: no outline layer, so the board edge is the copper\'s extent.'); }
  }
  const edge = design.outline!;
  const near = (x: number, y: number) => x >= edge.x0 - OFF_BOARD_MM && x <= edge.x1 + OFF_BOARD_MM && y >= edge.y0 - OFF_BOARD_MM && y <= edge.y1 + OFF_BOARD_MM;

  // Copper: drawn strokes as tracks, flashes as pads, regions as pours.
  let off = 0, clear = 0;
  for (const [layer, back] of [[top, false], [bottom, true]] as const) {
    if (!layer) continue;
    const s = layer.strokes, f = layer.flashes;
    for (let i = 0; i < s.length; i += 5) {
      if (!near(s[i], s[i + 1]) && !near(s[i + 2], s[i + 3])) { off++; continue; }
      design.art.trace(s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], back);
    }
    for (let i = 0; i < f.length; i += 5) { if (!near(f[i], f[i + 1])) { off++; continue; } design.art.pad(f[i], f[i + 1], f[i + 2], f[i + 3], 0, f[i + 4] === 1); }
    for (const g of layer.regions) { if (!near(g[0], g[1])) { off++; continue; } design.art.pour(g, back); }
    clear += layer.clear;
    for (const [what, n] of layer.passedOver) design.skipped.push(`${what}: ${plural(n, 'time')}.`);
  }
  // The top as it is made, for the board's face: its copper with every cut-out, the silkscreen and the mask's openings.
  if (top || bottom) design.art.face.copper = top?.ink ?? new InkBuilder();
  for (const [role, layer] of [['silk-top', 'silk'], ['mask-top', 'maskOpenings']] as const) for (const { path, layer: read } of layers.get(role) ?? []) {
    (design.art.face[layer] ??= new InkBuilder()).place(read!.ink.runs, 0, 0);
    if (read!.assumed.length) design.guessed.push(`${base(path)}: ${read!.assumed.join('; ')}.`);
    for (const [what, n] of read!.passedOver) design.skipped.push(`${base(path)}: ${what}: ${plural(n, 'time')}.`);
  }
  if (top || bottom) design.read.push(`Copper: ${[top && names('top'), bottom && names('bottom')].filter(Boolean).join(' and ')}, drawn as tracks, pads and pours.`);
  if (layers.get('inner')?.length) design.skipped.push(`Inner copper (${names('inner')}): counted, not drawn; the bench draws the outer layers.`);
  if (clear) design.skipped.push(`Cut-outs drawn in clear polarity: ${plural(clear, 'shape')} cut on the board's face, but not where the copper round the antenna is worked out.`);
  if (off) design.skipped.push(`Copper outside the board outline: ${plural(off, 'shape')} (logos or fab notes) not drawn.`);

  // Drills: small plated holes are vias; all holes are candidates for screws.
  const drills = layers.get('drill') ?? [];
  let holeCount = 0, offHoles = 0;
  for (const d of drills) {
    const r = readDrill(d.text, base(d.path));
    design.guessed.push(...r.assumed);
    for (let i = 0; i < r.slots.length; i += 5) design.art.face.slot(r.slots[i], r.slots[i + 1], r.slots[i + 2], r.slots[i + 3], r.slots[i + 4]);
    for (let i = 0; i < r.holes.length; i += 4) {
      const [x, y, dMm, plated] = [r.holes[i], r.holes[i + 1], r.holes[i + 2], r.holes[i + 3] === 1];
      if (!near(x, y)) { offHoles++; continue; }
      holeCount++;
      design.holes.push({ x, y, dMm, plated });
      if (plated && dMm <= 0.6) design.art.via(x, y, Math.max(dMm * 2, dMm + 0.3), dMm);
    }
  }
  if (drills.length) {
    design.read.push(`Holes: ${plural(holeCount, 'hole')} from ${names('drill')}.`);
    if (offHoles) design.skipped.push(`Holes outside the board outline: ${plural(offHoles, 'hole')}${holeCount ? '' : ' (all of them: the drill file\'s units or number format may be guessed wrong, see Guessed)'}.`);
  } else design.skipped.push('Holes: no drill file, so no vias or screw holes from the file.');

  // Parts from the position file, sized by the courtyard drawn around each.
  const pos = layers.get('positions') ?? [];
  if (!pos.length) {
    design.skipped.push('Parts: Gerbers carry no part list. Add the pick-and-place (CPL, centroid, .pos) file to the drop or the zip to get the parts.');
  } else {
    const placements: Placement[] = [];
    for (const p of pos) {
      try { const r = readPositions(p.text, base(p.path)); placements.push(...r.placements); design.guessed.push(...r.assumed); }
      catch (e) { design.skipped.push((e as Error).message); }
    }
    const courtyards = { top: [] as Box[], bottom: [] as Box[] };
    for (const side of ['top', 'bottom'] as const) for (const l of layers.get(`courtyard-${side}`) ?? []) courtyards[side].push(...strokeLoops(l.layer!));
    // Positions far from the board mean the list uses another origin (KiCad's drill/place origin, say, when the Gerbers
    // were plotted without it). Where the parts' centers meet their own pads at one shift, the list is moved by it;
    // otherwise no parts rather than parts in the wrong place.
    const countOnBoard = (list: Placement[]) => list.filter((p) => near(p.x, p.y)).length;
    const positionFiles = pos.map((p) => base(p.path)).join(', ');
    let onBoard = countOnBoard(placements);
    if (placements.length && onBoard < placements.length / 2) {
      const shift = positionShift(placements, top, bottom);
      const shifted = shift ? placements.map((p) => ({ ...p, x: p.x + shift.dx, y: p.y + shift.dy })) : [];
      if (shift && countOnBoard(shifted) >= placements.length / 2) {
        placements.splice(0, placements.length, ...shifted);
        onBoard = countOnBoard(placements);
        design.guessed.push(`Part places: ${positionFiles} ${pos.length === 1 ? 'uses' : 'use'} another origin than the Gerbers, so the list was moved ${+shift.dx.toFixed(3)} mm in x and ${+shift.dy.toFixed(3)} mm in y, where ${shift.agree} of ${shift.tried} parts' centers meet their own pads.`);
      }
    }
    if (placements.length && onBoard < placements.length / 2) {
      design.skipped.push(`Parts: ${plural(placements.length, 'placement')} in ${positionFiles}, but ${placements.length - onBoard} fall off the board, so the list uses another origin; parts left off rather than misplaced.`);
    } else {
      for (const p of placements) {
        if (!near(p.x, p.y)) continue;
        // The smallest courtyard loop around the part, used only when no other part's center is in it: courtyards that
        // touch share corners and chain into one loop, which would size each part as the whole group.
        const side = placements.filter((q) => q.bottom === p.bottom);
        const yard = courtyards[p.bottom ? 'bottom' : 'top'].filter((b) => inside(b, p.x, p.y)).sort((a, b) => area(a) - area(b))
          .find((b) => side.filter((q) => inside(b, q.x, q.y)).length === 1);
        let box: Box, sizeFrom: SizeFrom;
        // A loop as big as half the board is the board's own edge drawn on the courtyard layer, not a part.
        if (yard && area(yard) < area(edge) / 2) { box = yard; sizeFrom = 'courtyard'; }
        else {
          const size = packageSize(p.pkg) ?? packageSize(p.value);
          sizeFrom = size ? 'package name' : 'default';
          const [w, h] = size ?? [3, 3];
          box = placeBox({ x0: -w / 2, y0: -h / 2, x1: w / 2, y1: h / 2 }, p.x, p.y, p.rotDeg, p.bottom);
        }
        design.parts.push({ ref: p.ref, value: p.value, pkg: p.pkg, box, sizeFrom, bottom: p.bottom });
      }
      if (onBoard < placements.length) design.skipped.push(`Parts off the board: ${plural(placements.length - onBoard, 'placement')} (fab notes or a panel origin) left off.`);
      if (courtyards.top.length || courtyards.bottom.length) design.read.push(`Part outlines: from the courtyard layers (${[names('courtyard-top'), names('courtyard-bottom')].filter(Boolean).join(', ')}).`);
    }
  }
  if (unknown.length) design.skipped.push(`Files not recognized: ${unknown.slice(0, 6).join(', ')}${unknown.length > 6 ? ` and ${unknown.length - 6} more` : ''}.`);
  design.title ??= commonStem([...files.keys()].map(base)) || undefined;
  return design;
}

/** Pads this far apart, at most, are taken as the two pads of one part when looking for its center. */
const PAD_PAIR_MM = 4;
/** Placements tried when looking for a position list's shift; more only cost time. */
const SHIFT_SAMPLE = 60;
/** Sampled parts whose pads name the candidate shifts, and how many of those candidates are counted over every sampled part. */
const SHIFT_SEEDS = 8, SHIFT_CANDIDATES = 24;
/** Shift bins (0.01 mm) packed into one number: up to plus or minus 10 m either way. */
const BIN_OFFSET = 1 << 20, BIN_SPAN = 1 << 21;

/**
 * The shift that puts a position list's part centers on their own pads, when the list uses another origin than the
 * Gerbers. A part's center is a pad (a chip's thermal pad) or the midpoint of two like pads (a resistor, a capacitor):
 * each placement votes for every shift that lands it on such a point, to 0.01 mm, and the shift most parts agree on
 * wins. Null unless at least half the parts tried, and three or more, agree.
 */
export function positionShift(placements: Placement[], top: GerberLayer | undefined, bottom: GerberLayer | undefined): { dx: number; dy: number; agree: number; tried: number } | null {
  const centersOf = (layer: GerberLayer | undefined): number[] => {
    if (!layer) return [];
    const f = layer.flashes, order: number[] = [];
    for (let i = 0; i < f.length; i += 5) order.push(i);
    order.sort((a, b) => f[a] - f[b]);
    const out: number[] = [];
    for (let a = 0; a < order.length; a++) {
      const i = order[a];
      out.push(f[i], f[i + 1]);
      for (let b = a + 1; b < order.length && f[order[b]] - f[i] <= PAD_PAIR_MM; b++) {
        const j = order[b];
        if (f[j + 2] !== f[i + 2] || f[j + 3] !== f[i + 3] || Math.hypot(f[j] - f[i], f[j + 1] - f[i + 1]) > PAD_PAIR_MM) continue;
        out.push((f[i] + f[j]) / 2, (f[i + 1] + f[j + 1]) / 2);
      }
    }
    return out;
  };
  const centers = { top: centersOf(top), bottom: centersOf(bottom) };
  const step = Math.max(1, Math.floor(placements.length / SHIFT_SAMPLE));
  const tried = placements.filter((_, i) => i % step === 0).slice(0, SHIFT_SAMPLE);
  // A part votes for a 0.01 mm bin of shift when one of its side's pad centers sits that far from it, rounded to the bin;
  // it counts as near a bin when it votes for that bin or one of its eight neighbors, so a shift on a bin's edge
  // (x.xx5 mm, split by rounding) still gathers every part's vote. A few seed parts name the candidate shifts, so the
  // count over every sampled part only runs for those, never over every pad of every part.
  const binsOf = (p: Placement): Int32Array => {
    const c = centers[p.bottom ? 'bottom' : 'top'], out = new Int32Array(c.length);
    for (let i = 0; i < c.length; i += 2) { out[i] = Math.round((c[i] - p.x) * 100); out[i + 1] = Math.round((c[i + 1] - p.y) * 100); }
    return out;
  };
  const binKey = (bx: number, by: number) => (bx + BIN_OFFSET) * BIN_SPAN + (by + BIN_OFFSET);
  const seedStep = Math.max(1, Math.floor(tried.length / SHIFT_SEEDS));
  const seeds = tried.filter((_, i) => i % seedStep === 0).slice(0, SHIFT_SEEDS);
  const seedVotes = new Map<number, { bx: number; by: number; votes: number }>();
  for (const seed of seeds) {
    const bins = binsOf(seed), mine = new Set<number>();
    for (let i = 0; i < bins.length; i += 2) {
      const k = binKey(bins[i], bins[i + 1]);
      if (mine.has(k)) continue;
      mine.add(k);
      const v = seedVotes.get(k);
      if (v) v.votes++; else seedVotes.set(k, { bx: bins[i], by: bins[i + 1], votes: 1 });
    }
  }
  const nearSeedVotes = (bx: number, by: number) => {
    let n = 0;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) n += seedVotes.get(binKey(bx + di, by + dj))?.votes ?? 0;
    return n;
  };
  const candidates = [...seedVotes.values()]
    .map((b) => ({ ...b, score: nearSeedVotes(b.bx, b.by) }))
    .filter((b) => b.score >= Math.max(2, seeds.length / 3))
    .sort((a, b) => b.score - a.score)
    .slice(0, SHIFT_CANDIDATES);
  const triedBins = tried.map(binsOf);
  /** For each of the 3x3 bins round (bx, by), how many sampled parts vote for it exactly; and how many vote anywhere in it. */
  const votesRound = (bx: number, by: number) => {
    const exact = new Array<number>(9).fill(0);
    let near = 0;
    for (const bins of triedBins) {
      const seen = new Array<boolean>(9).fill(false);
      for (let i = 0; i < bins.length; i += 2) {
        const di = bins[i] - bx, dj = bins[i + 1] - by;
        if (di >= -1 && di <= 1 && dj >= -1 && dj <= 1) seen[(di + 1) * 3 + dj + 1] = true;
      }
      if (seen.some(Boolean)) near++;
      seen.forEach((hit, cell) => { if (hit) exact[cell]++; });
    }
    return { exact, near };
  };
  let best: { bx: number; by: number; exact: number[]; near: number } | null = null;
  for (const c of candidates) {
    const v = votesRound(c.bx, c.by);
    if (!best || v.near > best.near) best = { bx: c.bx, by: c.by, ...v };
  }
  if (!best || best.near < 3 || best.near < tried.length / 2) return null;
  // The shift itself: the bin round the winner with the most exact votes.
  const cell = best.exact.indexOf(Math.max(...best.exact));
  const dx = (best.bx + Math.floor(cell / 3) - 1) / 100, dy = (best.by + (cell % 3) - 1) / 100;
  return { dx, dy, agree: best.near, tried: tried.length };
}

/** The name the files share before their layer suffix ("arduino-uno" from arduino-uno.gtl, arduino-uno.gbl). */
function commonStem(names: string[]): string {
  const stems = names.map((n) => n.replace(/\.[^.]+$/, '').replace(/[-_.](f|b)[._](cu|mask|silks?|silkscreen|paste|fab|courtyard|crtyd|adhesive)$|[-_.](edge[._]cuts|npth|pth|job|pos|top|bottom|all-pos)$/i, ''));
  const counts = new Map<string, number>();
  for (const s of stems) counts.set(s, (counts.get(s) ?? 0) + 1);
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return best && best[1] > 1 ? best[0] : '';
}
