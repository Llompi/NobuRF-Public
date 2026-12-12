/**
 * Pick-and-place (centroid, CPL, position) files: the list a fab's assembly
 * line uses, and the only place a Gerber set says where its parts are. Reads
 * KiCad (.pos text and CSV), JLCPCB CPL, Altium "Pick Place", Eagle
 * .mnt/.mnb and plain CSVs that name a designator and X/Y columns. Units come
 * from the header or the values ("12.5mm", "450mil"); when neither says, mm
 * is assumed and the report says so.
 */
export interface Placement { ref: string; value: string; pkg: string; x: number; y: number; rotDeg: number; bottom: boolean }
export interface PositionRead { placements: Placement[]; assumed: string[] }

const REF = /^(ref|refdes|designator|reference|part|name|component|comp)$/i;
const X = /^(posx|mid ?x|center-?x|cx|x|ref ?x|x ?\(mm\)|center-x\(mm\)|center-x\(mil\)|pos ?x)$/i;
const Y = /^(posy|mid ?y|center-?y|cy|y|ref ?y|y ?\(mm\)|center-y\(mm\)|center-y\(mil\)|pos ?y)$/i;
const ROT = /^(rot|rotation|angle|rotate)$/i;
const SIDE = /^(side|layer|tb|top\/bottom|mirror)$/i;
const VAL = /^(val|value|comment)$/i;
const PKG = /^(package|footprint|pattern|pkg)$/i;

/** One line split by its delimiter, double quotes honored. */
function split(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '', q = false;
  if (delim === ' ') {
    // Whitespace-aligned lists (Altium's legacy Pick Place, Eagle): runs of spaces split, quoted names stay whole.
    for (const ch of line.trim()) {
      // A quote opens only at a token's start (HDR_0.1" is an inch mark) and closes only a quoted token.
      if (ch === '"' && (q || !cur)) q = !q;
      else if (/\s/.test(ch) && !q) { if (cur) out.push(cur); cur = ''; }
      else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === delim && !q) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** A space-split header's two-word names back together: "Mid X", "Ref Y", "Pad X", "Center X", "Pos Y". */
function joinTwoWordNames(cols: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < cols.length; i++) {
    if (/^(mid|ref|pad|center|pos)$/i.test(cols[i]) && /^[xy](\(m(m|il)\))?$/i.test(cols[i + 1] ?? '')) { out.push(`${cols[i]} ${cols[i + 1]}`); i++; }
    else out.push(cols[i]);
  }
  return out;
}

const clean = (h: string) => h.replace(/^[#\s"]+|["\s]+$/g, '').replace(/\s+/g, ' ');

/** True when the text reads as a position file (it has a header naming a designator and an X column). */
export const looksLikePositions = (text: string) => findHeader(text.split(/\r?\n/).slice(0, 40)) !== null;

function findHeader(lines: string[]): { at: number; delim: string; cols: string[] } | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const delim of [',', '\t', ';', ' ']) {
      const parts = split(line.replace(/^#\s*/, ''), delim).map(clean);
      // "Mid X" split in two is joined back, unless that takes the designator column ("Ref X Y" keeps Ref alone).
      const joined = delim === ' ' ? joinTwoWordNames(parts) : parts;
      const cols = joined.some((c) => REF.test(c)) ? joined : parts;
      if (cols.length >= 3 && cols.some((c) => REF.test(c)) && cols.some((c) => X.test(c)) && cols.some((c) => Y.test(c))) return { at: i, delim, cols };
    }
  }
  return null;
}

export function readPositions(text: string, fileName: string): PositionRead {
  const lines = text.split(/\r?\n/);
  const assumed: string[] = [];
  const eagle = /\.mn[tb]$/i.test(fileName);
  const head = eagle ? null : findHeader(lines.slice(0, 60));
  const top = text.slice(0, 3000);
  let unit: number | null = /\(mm\)|unit\s*=\s*mm|units used:\s*mm/i.test(top) ? 1
    : /\(mils?\)|units used:\s*mils?/i.test(top) ? 0.0254
      : /unit\s*=\s*(in|inch)\b/i.test(top) ? 25.4 : null;
  const rows: Array<{ ref: string; value: string; pkg: string; x: string; y: string; rot: string; side: string }> = [];
  if (head) {
    const at = (re: RegExp) => head.cols.findIndex((c) => re.test(c));
    const iR = at(REF), iX = at(X), iY = at(Y), iRot = at(ROT), iS = at(SIDE), iV = at(VAL), iP = at(PKG);
    if (iS < 0) assumed.push(`${fileName}: no side column, so every part is taken as on top.`);
    for (const line of lines.slice(head.at + 1)) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const c = split(line, head.delim);
      if (c.length < 3 || !c[iR]) continue;
      rows.push({ ref: c[iR], value: iV >= 0 ? c[iV] ?? '' : '', pkg: iP >= 0 ? c[iP] ?? '' : '', x: c[iX] ?? '', y: c[iY] ?? '', rot: iRot >= 0 ? c[iRot] ?? '0' : '0', side: iS >= 0 ? c[iS] ?? '' : '' });
    }
  } else if (eagle) {
    // Eagle mountsmd.ulp: name x y rotation value package, mm, one file per side.
    for (const line of lines) {
      const c = line.trim().split(/\s+/);
      if (c.length < 4 || !Number.isFinite(Number(c[1]))) continue;
      rows.push({ ref: c[0], x: c[1], y: c[2], rot: c[3], value: c[4] ?? '', pkg: c[5] ?? '', side: /\.mnb$/i.test(fileName) ? 'bottom' : 'top' });
    }
    unit ??= 1;
  } else throw new Error(`${fileName} has no header naming a designator and X/Y columns`);

  const suffixUnit = rows.map((r) => /(mm|mil|in)\s*$/i.exec(r.x)?.[1]?.toLowerCase()).find(Boolean);
  if (suffixUnit) unit = suffixUnit === 'mm' ? 1 : suffixUnit === 'mil' ? 0.0254 : 25.4;
  if (unit === null) { unit = 1; assumed.push(`${fileName}: no unit given, positions read as mm.`); }
  const num = (v: string) => Number(v.replace(/[a-z\s]+$/i, ''));
  const placements: Placement[] = [];
  for (const r of rows) {
    const x = num(r.x) * unit, y = num(r.y) * unit;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    placements.push({ ref: r.ref, value: r.value, pkg: r.pkg, x, y, rotDeg: num(r.rot) || 0, bottom: /^(b|bot|bottom|bottomlayer|bottom layer|back|m|yes)$/i.test(r.side.trim()) || /bottom/i.test(r.side) });
  }
  if (!placements.length) throw new Error(`${fileName} lists no parts`);
  return { placements, assumed };
}
