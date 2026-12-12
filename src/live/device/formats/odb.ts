/**
 * ODB++ (Siemens' open fab format; Mentor Xpedition/PADS, Altium, Cadence,
 * KiCad 9+ write it): a folder tree, usually shipped as .tgz or .zip. The
 * matrix lists the layers in stack order, the step's profile is the board
 * outline, eda/data holds each package's bounds, comp_+_top/comp_+_bot place
 * the components, and each layer's features file holds its copper or holes.
 * Units per file (UNITS=MM or INCH); symbol sizes are microns or mils.
 */
import { gunzipCapped, newBudget, textOf, type Budget, type Files } from './archive';
import { emptyBox, emptyDesign, growBox, okBox, placeBox, type BoardDesign, type Box } from './board_design';

const ARC_STEP_RAD = (10 * Math.PI) / 180;

/** The job's root inside the archive (the folder holding matrix/matrix), or null when this is not ODB++. */
export function odbRoot(files: Files): string | null {
  for (const path of files.keys()) {
    const m = /^(.*?)matrix\/matrix(\.gz)?$/i.exec(path);
    if (m) return m[1];
  }
  return null;
}

function fileText(files: Files, path: string, budget: Budget): string | null {
  const plain = files.get(path) ?? files.get(path.toLowerCase());
  if (plain) return textOf(plain);
  const gz = files.get(`${path}.gz`) ?? files.get(`${path}.Z`) ?? files.get(`${path}.z`);
  if (!gz) return null;
  if (gz[0] === 0x1f && gz[1] === 0x8b) return textOf(gunzipCapped(gz, budget));
  throw new Error(`${path}.Z uses Unix compress, which the bench can't open; save the ODB++ job uncompressed or as .tgz`);
}

/** The job's units from misc/info (files without their own UNITS line use them), or null when it states none. */
let jobUnits: number | null = null;
/** Files read during the current odbDesign call with no UNITS of their own and none from the job: read as inches,
 *  ODB++'s default, and reported as assumed. */
let unitless = 0;
const unitsLine = (text: string) => { const m = /^\s*UNITS\s*=\s*(\w+)/im.exec(text); return m ? (/^MM$/i.test(m[1]) ? 1 : 25.4) : null; };
const unitsOf = (text: string) => {
  const own = unitsLine(text) ?? jobUnits;
  if (own === null) unitless++;
  return own ?? 25.4;
};

/** A standard symbol's size (w, h, round) in mm: r300 is a 300 µm (MM jobs) or 300 mil (INCH jobs) circle. */
export function symbolSize(name: string, toMm: number): { w: number; h: number; round: boolean } | null {
  const small = toMm === 1 ? 0.001 : 0.0254; // microns or mils, to mm
  let m = /^r([\d.]+)$/.exec(name);
  if (m) { const d = Number(m[1]) * small; return { w: d, h: d, round: true }; }
  m = /^s([\d.]+)$/.exec(name);
  if (m) { const d = Number(m[1]) * small; return { w: d, h: d, round: false }; }
  m = /^(rect|oval|di|el|oct)([\d.]+)x([\d.]+)/.exec(name);
  if (m) return { w: Number(m[2]) * small, h: Number(m[3]) * small, round: m[1] === 'oval' || m[1] === 'el' };
  m = /^(donut_r|donut_s|thr|ths|hex_l|hex_s)([\d.]+)/.exec(name);
  if (m) { const d = Number(m[2]) * small; return { w: d, h: d, round: m[1].endsWith('r') }; }
  return null;
}

interface Features { toMm: number; syms: string[]; lines: string[] }
const parseFeatures = (text: string): Features => {
  const lines = text.split(/\r?\n/);
  return { toMm: unitsOf(text), syms: lines.filter((l) => l.startsWith('$')).map((l) => l.split(/\s+/)[1] ?? ''), lines };
};

/** Walk a features file's surfaces: each contour (OB..OE) as a flat x y list, island or hole. */
function surfaces(f: Features, each: (pts: number[], island: boolean, negative: boolean) => void) {
  let pts: number[] | null = null, island = true, negative = false;
  for (const raw of f.lines) {
    const t = raw.split(';')[0].trim().split(/\s+/);
    if (t[0] === 'S') negative = t[1] === 'N';
    else if (t[0] === 'OB') { pts = [Number(t[1]) * f.toMm, Number(t[2]) * f.toMm]; island = t[3] !== 'H'; }
    else if (t[0] === 'OS' && pts) pts.push(Number(t[1]) * f.toMm, Number(t[2]) * f.toMm);
    else if (t[0] === 'OC' && pts) {
      const [xe, ye, xc, yc] = t.slice(1, 5).map((v) => Number(v) * f.toMm), cw = t[5] === 'Y';
      const x0 = pts[pts.length - 2], y0 = pts[pts.length - 1], r = Math.hypot(x0 - xc, y0 - yc), a0 = Math.atan2(y0 - yc, x0 - xc);
      let sweep = Math.atan2(ye - yc, xe - xc) - a0;
      if (cw) { if (sweep >= 0) sweep -= 2 * Math.PI; } else if (sweep <= 0) sweep += 2 * Math.PI;
      const n = Math.max(1, Math.ceil(Math.abs(sweep) / ARC_STEP_RAD));
      for (let k = 1; k < n; k++) pts.push(xc + r * Math.cos(a0 + (sweep * k) / n), yc + r * Math.sin(a0 + (sweep * k) / n));
      pts.push(xe, ye);
    } else if (t[0] === 'OE' && pts) { each(pts, island, negative); pts = null; }
  }
}

interface MatrixLayer { row: number; context: string; type: string; name: string }
function readMatrix(text: string): MatrixLayer[] {
  const out: MatrixLayer[] = [];
  for (const block of text.split(/LAYER\s*\{/).slice(1)) {
    const get = (k: string) => new RegExp(`^\\s*${k}\\s*=\\s*(.*)$`, 'mi').exec(block)?.[1].trim() ?? '';
    out.push({ row: Number(get('ROW')), context: get('CONTEXT').toUpperCase(), type: get('TYPE').toUpperCase(), name: get('NAME').toLowerCase() });
  }
  return out.sort((a, b) => a.row - b.row);
}

export function odbDesign(files: Files, label: string): BoardDesign {
  const root = odbRoot(files);
  if (root === null) throw new Error(`${label} has no matrix/matrix, so it is not an ODB++ job`);
  const design = emptyDesign('ODB++');
  const budget = newBudget();
  unitless = 0;
  const read = (p: string) => fileText(files, root + p, budget);
  jobUnits = unitsLine(read('misc/info') ?? '');
  const matrix = readMatrix(read('matrix/matrix') ?? '');
  const steps = [...new Set([...files.keys()].flatMap((p) => { const m = new RegExp(`^${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}steps/([^/]+)/profile`, 'i').exec(p); return m ? [m[1]] : []; }))];
  const step = steps.find((s) => /^(pcb|board|step|pcb1)$/i.test(s)) ?? steps.find((s) => !/panel|array/i.test(s)) ?? steps[0];
  if (!step) throw new Error(`${label}: the ODB++ job has no step with a profile`);
  const sp = (p: string) => read(`steps/${step}/${p}`);
  if (steps.length > 1) design.skipped.push(`Steps: read "${step}" of ${steps.join(', ')} (panels and arrays are left out).`);
  design.title = textOf(files.get(`${root}misc/info`) ?? new Uint8Array()).match(/JOB_NAME\s*=\s*(.+)/)?.[1]?.trim() || root.replace(/\/$/, '').split('/').pop() || undefined;

  // Outline: the step's profile.
  const profileText = sp('profile');
  if (profileText) {
    const box = emptyBox();
    surfaces(parseFeatures(profileText), (pts, island) => { if (island) for (let i = 0; i < pts.length; i += 2) growBox(box, pts[i], pts[i + 1]); });
    if (okBox(box)) { design.outline = box; design.read.push('Board outline: the step\'s profile.'); }
  }

  // Stack: signal layers in matrix order.
  const board = matrix.filter((l) => l.context === 'BOARD');
  const signal = board.filter((l) => /^(SIGNAL|POWER_GROUND|MIXED)$/.test(l.type));
  if (signal.length) { design.copperLayers = signal.length; design.read.push(`Copper layers: ${signal.length}, from the layer matrix.`); }
  for (const p of [`steps/${step}/attrlist`, 'misc/attrlist']) {
    const t = read(p);
    const m = t && /^\s*\.board_thickness\s*=\s*([\d.]+)/m.exec(t);
    if (m && Number(m[1]) > 0) { design.thicknessMm = Number(m[1]) * unitsOf(t!); design.read.push(`Thickness: ${+design.thicknessMm.toFixed(3)} mm from .board_thickness.`); break; }
  }
  if (design.thicknessMm === null) {
    // KiCad writes no .board_thickness, but gives every copper and dielectric layer its .layer_dielectric thickness.
    let sum = 0, all = true;
    for (const l of board.filter((b) => /^(SIGNAL|POWER_GROUND|MIXED|DIELECTRIC)$/.test(b.type))) {
      const t = sp(`layers/${l.name}/attrlist`);
      const m = t && /^\s*\.layer_dielectric\s*=\s*([\d.]+)/m.exec(t);
      if (m) sum += Number(m[1]) * unitsOf(t!); else all = false;
    }
    if (sum > 0 && all) { design.thicknessMm = sum; design.guessed.push(`Thickness: ${+sum.toFixed(3)} mm, the layers' own thicknesses added up as the file rounds them (no board thickness given).`); }
  }

  // Copper on the outer layers.
  let clear = 0;
  for (const [layer, back] of [[signal[0], false], [signal.length > 1 ? signal[signal.length - 1] : undefined, true]] as const) {
    if (!layer) continue;
    const text = sp(`layers/${layer.name}/features`);
    if (!text) continue;
    const f = parseFeatures(text);
    for (const raw of f.lines) {
      const t = raw.split(';')[0].trim().split(/\s+/);
      const neg = (i: number) => t[i] === 'N';
      if (t[0] === 'L' && t.length >= 7) {
        if (neg(6)) { clear++; continue; }
        const s = symbolSize(f.syms[Number(t[5])] ?? '', f.toMm);
        design.art.trace(Number(t[1]) * f.toMm, Number(t[2]) * f.toMm, Number(t[3]) * f.toMm, Number(t[4]) * f.toMm, s ? Math.min(s.w, s.h) : 0.15, back);
      } else if (t[0] === 'A' && t.length >= 11) {
        if (neg(8)) { clear++; continue; }
        const [xs, ys, xe, ye, xc, yc] = t.slice(1, 7).map((v) => Number(v) * f.toMm), cw = t[10] === 'Y';
        const s = symbolSize(f.syms[Number(t[7])] ?? '', f.toMm), w = s ? Math.min(s.w, s.h) : 0.15;
        const r = Math.hypot(xs - xc, ys - yc), a0 = Math.atan2(ys - yc, xs - xc);
        let sweep = Math.atan2(ye - yc, xe - xc) - a0;
        if (cw) { if (sweep >= 0) sweep -= 2 * Math.PI; } else if (sweep <= 0) sweep += 2 * Math.PI;
        const n = Math.max(1, Math.ceil(Math.abs(sweep) / ARC_STEP_RAD));
        let px = xs, py = ys;
        for (let k = 1; k <= n; k++) { const qx = k === n ? xe : xc + r * Math.cos(a0 + (sweep * k) / n), qy = k === n ? ye : yc + r * Math.sin(a0 + (sweep * k) / n); design.art.trace(px, py, qx, qy, w, back); px = qx; py = qy; }
      } else if (t[0] === 'P' && t.length >= 5) {
        if (neg(4)) { clear++; continue; }
        const s = symbolSize(f.syms[Number(t[3])] ?? '', f.toMm);
        // Orientation: 0-3 are quarter turns, 4-7 the same mirrored, 8 and 9 give the angle next (clockwise).
        const o = Number(t[6] ?? 0), deg = o >= 8 ? Number(t[7] ?? 0) : (o % 4) * 90;
        if (s) design.art.pad(Number(t[1]) * f.toMm, Number(t[2]) * f.toMm, s.w, s.h, (-deg * Math.PI) / 180, s.round);
      }
    }
    surfaces(f, (pts, island, negative) => { if (negative) clear++; else if (island) design.art.pour(pts, back); });
  }
  if (!design.art.empty) design.read.push(`Copper: ${[signal[0]?.name, signal.length > 1 ? signal[signal.length - 1].name : null].filter(Boolean).join(' and ')}, drawn as tracks, pads and pours.`);
  if (signal.length > 2) design.skipped.push(`Inner copper: ${signal.length - 2} layers counted, not drawn.`);
  if (clear) design.skipped.push(`Negative (clear) features: ${clear} not subtracted.`);

  // Holes from drill layers, plated or not from each feature's .drill attribute or the layer's tools file.
  let vias = 0, other = 0;
  for (const layer of board.filter((l) => l.type === 'DRILL')) {
    const text = sp(`layers/${layer.name}/features`);
    if (!text) continue;
    const f = parseFeatures(text);
    const attrNames = f.lines.filter((l) => l.startsWith('@')).map((l) => l.split(/\s+/)[1]);
    const drillAttr = attrNames.indexOf('.drill');
    const nonPlatedLayer = /non.?plated|npth/i.test(layer.name);
    for (const raw of f.lines) {
      const [geom, attrs = ''] = raw.split(';');
      const t = geom.trim().split(/\s+/);
      if (t[0] !== 'P') continue;
      const s = symbolSize(f.syms[Number(t[3])] ?? '', f.toMm);
      if (!s) continue;
      const kind = drillAttr >= 0 ? new RegExp(`(?:^|,)${drillAttr}=(\\d)`).exec(attrs)?.[1] : undefined;
      // .drill options: 0 plated, 1 non_plated, 2 via.
      const plated = kind ? kind !== '1' : !nonPlatedLayer;
      const x = Number(t[1]) * f.toMm, y = Number(t[2]) * f.toMm;
      design.holes.push({ x, y, dMm: s.w, plated });
      if (kind === '2' || (!kind && plated && s.w <= 0.6)) { design.art.via(x, y, Math.max(2 * s.w, s.w + 0.3), s.w); vias++; } else other++;
    }
  }
  if (vias + other) design.read.push(`Holes: ${vias} vias and ${other} other holes, from the drill layers.`);

  // Packages (eda/data) and components.
  const eda = sp('eda/data');
  const pkgs: Box[] = [];
  if (eda) {
    const toMm = unitsOf(eda);
    // Each PKG line gives the package's bounds, but writers differ on what they include (KiCad's take in text);
    // the outline records that follow it (RC, CR, SQ, or a CT..CE contour), before its first PIN, are the body.
    let outline: Box | null = null, inPkg = false;
    const done = () => { if (inPkg && outline && okBox(outline)) pkgs[pkgs.length - 1] = outline; };
    for (const line of eda.split(/\r?\n/)) {
      const t = line.split(';')[0].trim().split(/\s+/);
      const v = (i: number) => Number(t[i]) * toMm;
      if (t[0] === 'PKG') {
        done();
        pkgs.push({ x0: v(3), y0: v(4), x1: v(5), y1: v(6) });
        outline = emptyBox(); inPkg = true;
      } else if (t[0] === 'PIN' || t[0] === 'NET' || t[0] === 'FGR') { done(); inPkg = false; }
      else if (inPkg && outline) {
        if (t[0] === 'RC') { growBox(outline, v(1), v(2)); growBox(outline, v(1) + v(3), v(2) + v(4)); }
        else if (t[0] === 'CR') { growBox(outline, v(1) - v(3), v(2) - v(3)); growBox(outline, v(1) + v(3), v(2) + v(3)); }
        else if (t[0] === 'SQ') { growBox(outline, v(1) - v(3), v(2) - v(3)); growBox(outline, v(1) + v(3), v(2) + v(3)); }
        else if (t[0] === 'OB' || t[0] === 'OS') growBox(outline, v(1), v(2));
        else if (t[0] === 'OC') growBox(outline, v(1), v(2));
      }
    }
    done();
  }
  let unsized = 0;
  for (const [side, bottom] of [['comp_+_top', false], ['comp_+_bot', true]] as const) {
    const text = sp(`layers/${side}/components`);
    if (!text) continue;
    const toMm = unitsOf(text);
    let last: BoardDesign['parts'][number] | null = null;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('CMP ')) {
        const t = line.split(';')[0].trim().split(/\s+/);
        const pkg = pkgs[Number(t[1])], x = Number(t[2]) * toMm, y = Number(t[3]) * toMm, rot = Number(t[4]) || 0, mirror = t[5] === 'M';
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const ok = pkg && okBox(pkg);
        if (!ok) unsized++;
        // ODB++ turns clockwise, a mirrored part mirrored first: placeBox mirrors, then turns counterclockwise by -rot.
        const box = placeBox(ok ? pkg : { x0: -1.5, y0: -1.5, x1: 1.5, y1: 1.5 }, x, y, -rot, mirror);
        last = { ref: t[6] ?? '', value: t[7] ?? '', pkg: t[7] ?? '', box, sizeFrom: ok ? 'package outline' : 'default', bottom };
        design.parts.push(last);
      } else if (last && line.startsWith('PRP ')) {
        const m = /^PRP\s+(Value|VALUE|value)\s+'([^']*)'/.exec(line);
        if (m) last.value = m[2];
      }
    }
  }
  if (unsized) design.guessed.push(`Part sizes: ${unsized} components point at no package in eda/data, so they are drawn 3 mm square.`);
  if (unitless) design.guessed.push('Units: some files state no UNITS and the job none either, so they are read as inches (ODB++\'s default).');
  return design;
}
