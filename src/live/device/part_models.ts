/**
 * What the parts on a board look like: molded chips with bent leads and their names on top, chip resistors and
 * capacitors with metal ends in solder, crystals, buttons, LEDs, sockets and radio modules. Where each part's body and
 * leads go comes from part_solids.ts (the parts the solves read) and small_parts.ts (those that are only drawn); this
 * file only gives them a shape and a finish, inside those bounds.
 *
 * Shapes are built in millimeters with their foot on the board at y = 0, x along the part's length.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Device, Part } from './device';
import type { PartLabels } from './part_labels';
import { CLIP, leadOutMm, leadThickMm, mouthEdge, type Clip, type PartShape, type Rect } from './part_solids';
import { isNotFitted, ledColor, MAX_MARKING, type SmallPart } from './small_parts';

/** One level of a shape built up in levels: its height, its size along x and z, and how round its corners are. */
interface Level { y: number; l: number; w: number; round?: number }
const CORNER_STEPS = 3;

/** A closed solid through a stack of rounded rectangles, from the lowest to the highest, its top flat; the foot is left open. */
function stacked(levels: Level[]): THREE.BufferGeometry {
  const position: number[] = [], normal: number[] = [];
  const outline = levels.map(({ y, l, w, round = 0 }) => {
    const r = Math.min(round, l / 2, w / 2), points: Array<{ p: THREE.Vector3; out: THREE.Vector2 }> = [];
    [[1, 1], [-1, 1], [-1, -1], [1, -1]].forEach(([sx, sz], quarter) => {
      for (let k = 0; k <= CORNER_STEPS; k++) {
        const a = (quarter + k / CORNER_STEPS) * (Math.PI / 2), out = new THREE.Vector2(Math.cos(a), Math.sin(a));
        points.push({ p: new THREE.Vector3(sx * (l / 2 - r) + r * out.x, y, sz * (w / 2 - r) + r * out.y), out });
      }
    });
    return points;
  });
  const put = (p: THREE.Vector3, n: THREE.Vector3) => { position.push(p.x, p.y, p.z); normal.push(n.x, n.y, n.z); };
  for (let i = 0; i + 1 < levels.length; i++) {
    const [low, high] = [outline[i], outline[i + 1]], a = levels[i], b = levels[i + 1];
    const inward = Math.max(a.l - b.l, a.w - b.w) / 2, rise = b.y - a.y, tilt = Math.hypot(inward, rise) || 1;
    const facing = (out: THREE.Vector2) => new THREE.Vector3((out.x * rise) / tilt, inward / tilt, (out.y * rise) / tilt);
    for (let k = 0; k < low.length; k++) {
      const m = (k + 1) % low.length, nk = facing(low[k].out), nm = facing(low[m].out);
      put(low[k].p, nk); put(high[k].p, nk); put(high[m].p, nm);
      put(low[k].p, nk); put(high[m].p, nm); put(low[m].p, nm);
    }
  }
  const top = outline[outline.length - 1], up = new THREE.Vector3(0, 1, 0), middle = new THREE.Vector3(0, levels[levels.length - 1].y, 0);
  for (let k = 0; k < top.length; k++) { put(middle, up); put(top[(k + 1) % top.length].p, up); put(top[k].p, up); }
  return geometryOf(position, normal);
}

function geometryOf(position: number[], normal: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  return g;
}

/** A block with its upper edges broken, so they catch the light. */
const block = (l: number, h: number, w: number, y0 = 0, breakMm = Math.min(0.06, h / 4, l / 6, w / 6), round = breakMm): THREE.BufferGeometry =>
  stacked([{ y: y0, l, w, round }, { y: y0 + h - breakMm, l, w, round }, { y: y0 + h, l: l - 2 * breakMm, w: w - 2 * breakMm, round }]);

/** A side view drawn in x and y, given a width along z. */
function sideView(points: Array<[number, number]>, widthMm: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y))), { depth: widthMm, bevelEnabled: false });
  g.translate(0, 0, -widthMm / 2);
  g.deleteAttribute('uv');
  return g;
}

const at = (g: THREE.BufferGeometry, x: number, y = 0, z = 0) => g.translate(x, y, z);

/** A standoff's clip, its edge toward +x: x from the standoff's middle, y from the board's middle plane. Its hook slopes down
 *  toward the board, so the board can be pressed in past it. */
export function clipShape({ inMm, wallMm, armMm }: Clip, boardMm: number): THREE.BufferGeometry {
  const t = boardMm / 2, edge = inMm, out = inMm + wallMm;
  return sideView([[0, -t - armMm], [out, -t - armMm], [out, t + 0.45 * CLIP.riseMm], [edge + 0.4 * wallMm, t + CLIP.riseMm], [edge, t + CLIP.riseMm],
    [edge - CLIP.reachMm, t + 0.4 * CLIP.riseMm], [edge - CLIP.reachMm, t + 0.02], [edge + CLIP.slitMm, t + 0.02], [edge + CLIP.slitMm, -t], [0, -t]], CLIP.widthMm);
}

/** A gull-wing lead: out of the body at 0, down, and flat on its pad at the far end. */
function gullWing(lengthMm: number, widthMm: number, bodyHeightMm: number): THREE.BufferGeometry {
  const t = leadThickMm(bodyHeightMm), out = leadOutMm(bodyHeightMm) - t / 2;
  return sideView([[-0.05, out], [0.17 * lengthMm, out], [0.42 * lengthMm, 0], [lengthMm, 0], [lengthMm, t], [0.5 * lengthMm, t], [0.25 * lengthMm, out + t], [-0.05, out + t]], widthMm);
}

const FILLET_STEPS = 6;
/** Solder drawn up a part's metal end, in a smooth hollow curve down to its pad. */
function fillet(upMm: number, outMm: number, widthMm: number): THREE.BufferGeometry {
  const position: number[] = [], normal: number[] = [], z = widthMm / 2;
  // A quarter of an ellipse round the point up and out from the solder's corner.
  const on = (k: number) => { const a = (k / FILLET_STEPS) * (Math.PI / 2), c = Math.cos(a), s = Math.sin(a), n = Math.hypot(c / outMm, s / upMm); return { x: outMm * (1 - c), y: upMm * (1 - s), nx: c / outMm / n, ny: s / upMm / n }; };
  const put = (p: { x: number; y: number }, side: number, nx: number, ny: number, nz: number) => { position.push(p.x, p.y, side * z); normal.push(nx, ny, nz); };
  for (let k = 0; k < FILLET_STEPS; k++) {
    const p = on(k), q = on(k + 1);
    for (const [point, side] of [[p, -1], [p, 1], [q, 1], [p, -1], [q, 1], [q, -1]] as const) put(point, side, point.nx, point.ny, 0);
    for (const point of [{ x: 0, y: 0 }, q, p]) put(point, 1, 0, 0, 1);
    for (const point of [{ x: 0, y: 0 }, p, q]) put(point, -1, 0, 0, -1);
  }
  return geometryOf(position, normal);
}

const FINISHES = {
  mold: { color: 0x1b1c1f, roughness: 0.55 },
  ferrite: { color: 0x34363a, roughness: 0.7 },
  alumina: { color: 0xe9e6de, roughness: 0.6 },
  resistorTop: { color: 0x111214, roughness: 0.35 },
  capacitor: { color: 0x9c7650, roughness: 0.5 },
  capacitorPale: { color: 0xb59a78, roughness: 0.5 },
  fuse: { color: 0x26382c, roughness: 0.55 },
  tin: { color: 0xc3c6ca, metalness: 1, roughness: 0.34 },
  solder: { color: 0xb4b8bd, metalness: 1, roughness: 0.27 },
  lid: { color: 0xc9c5ba, metalness: 1, roughness: 0.3 },
  steel: { color: 0xc4c9cf, metalness: 1, roughness: 0.26 },
  gold: { color: 0xe6b450, metalness: 1, roughness: 0.28 },
  ceramic: { color: 0x3a332d, roughness: 0.7 },
  socket: { color: 0x17181b, roughness: 0.6 },
  ivory: { color: 0xe8e0cb, roughness: 0.55 },
  plunger: { color: 0x26282c, roughness: 0.45 },
  moduleBoard: { color: 0x14171c, roughness: 0.6 },
  inside: { color: 0x08090b, roughness: 0.8 },
} satisfies Record<string, THREE.MeshStandardMaterialParameters>;
type Finish = keyof typeof FINISHES | `lens:${number}`;
interface Piece { shape: THREE.BufferGeometry; finish: Finish }

/** Pieces of one finish joined into one shape each, to draw them in one go. */
function joined(pieces: Piece[]): Piece[] {
  const byFinish = new Map<Finish, THREE.BufferGeometry[]>();
  for (const p of pieces) byFinish.set(p.finish, [...(byFinish.get(p.finish) ?? []), p.shape]);
  return [...byFinish].map(([finish, shapes]) => {
    const flat = shapes.map((s) => (s.index ? s.toNonIndexed() : s)), shape = flat.length === 1 ? flat[0] : mergeGeometries(flat);
    for (const s of [...shapes, ...flat]) if (s !== shape) s.dispose();
    return { finish, shape };
  });
}

/** Metal ends on a two-ended part, wrapped a little past its body, each in its solder. */
function metalEnds(l: number, w: number, h: number): Piece[] {
  const cap = Math.min(0.24 * l, 0.6), out = Math.min(0.38, 0.45 * w);
  return [-1, 1].flatMap((side) => {
    const solder = fillet(0.55 * h, out, 0.94 * w);
    if (side < 0) solder.rotateY(Math.PI);
    return [
      { finish: 'tin' as const, shape: at(block(cap, h, w, 0, Math.min(0.07, h / 5)), side * (l / 2 - cap / 2)) },
      { finish: 'solder' as const, shape: at(solder, side * (l / 2 - 0.02)) },
    ];
  });
}

/** A chip LED: gold ends, a white base and a clear cap tinted by what it lights. */
function led(l: number, w: number, h: number, color: number): Piece[] {
  const base = 0.4 * h;
  return [
    ...metalEnds(l, w, base),
    { finish: 'alumina', shape: block(0.7 * l, base * 1.02, 0.97 * w) },
    { finish: `lens:${color}`, shape: stacked([{ y: base, l: 0.66 * l, w: 0.9 * w, round: 0.1 }, { y: 0.8 * h, l: 0.6 * l, w: 0.84 * w, round: 0.14 }, { y: h, l: 0.48 * l, w: 0.66 * w, round: 0.16 }]) },
  ];
}

/** A small part's shape by its look. */
function smallPieces(p: SmallPart): Piece[] {
  const { lengthMm: l, widthMm: w, heightMm: h } = p, between = l - Math.min(0.24 * l, 0.6);
  switch (p.look) {
    case 'resistor': return [...metalEnds(l, w, h), { finish: 'alumina', shape: block(between, 0.86 * h, 0.97 * w) }, { finish: 'resistorTop', shape: block(l - 2 * Math.min(0.24 * l, 0.6), 0.13 * h, 0.9 * w, 0.86 * h) }];
    case 'capacitor': return [...metalEnds(l, w, h), { finish: w >= 1 ? 'capacitorPale' : 'capacitor', shape: block(between, 0.95 * h, 0.95 * w, 0, Math.min(0.08, h / 6)) }];
    case 'inductor': return [...metalEnds(l, w, h), { finish: 'ferrite', shape: block(between, 0.96 * h, 0.96 * w) }];
    case 'fuse': return [...metalEnds(l, w, h), { finish: 'fuse', shape: block(between, 0.9 * h, 0.96 * w) }];
    case 'led': return led(l, w, h, ledColor(p.marking));
    case 'crystal': return [
      { finish: 'ceramic', shape: block(l, 0.45 * h, w, 0, 0.03, 0.12) },
      { finish: 'lid', shape: block(l - 0.3, 0.55 * h, w - 0.3, 0.45 * h, Math.min(0.08, h / 6), Math.min(0.3, w / 5)) },
    ];
    case 'button': return [
      { finish: 'socket', shape: block(l, 0.5 * h, w, 0, 0.05, 0.1) },
      { finish: 'steel', shape: block(0.94 * l, 0.16 * h, 0.9 * w, 0.5 * h, 0.05, 0.2) },
      { finish: 'plunger', shape: block(0.46 * l, 0.34 * h, 0.5 * w, 0.66 * h, 0.08, w) },
    ];
    case 'can': return [
      { finish: 'socket', shape: block(l, 0.14 * h, w, 0, 0.05, 0.3) },
      { finish: 'steel', shape: stacked([{ y: 0.14 * h, l: 0.96 * l, w: 0.96 * w, round: l }, { y: 0.96 * h, l: 0.96 * l, w: 0.96 * w, round: l }, { y: h, l: 0.88 * l, w: 0.88 * w, round: l }]) },
    ];
  }
}
/** Where a small part's name goes: the clear flat of its top. */
const smallTop = (p: SmallPart): { l: number; w: number; onMetal: boolean } | null =>
  p.look === 'resistor' ? { l: 0.5 * p.lengthMm, w: 0.78 * p.widthMm, onMetal: false }
    : p.look === 'crystal' ? { l: p.lengthMm - 0.7, w: p.widthMm - 0.6, onMetal: true }
      : p.look === 'can' ? { l: 0.6 * p.lengthMm, w: 0.6 * p.widthMm, onMetal: true } : null;

/** A molded package: sides that lean in above and below the line its leads come out at. */
function molded(l: number, h: number, w: number): THREE.BufferGeometry {
  const lean = Math.min(0.12 * h, 0.06 * Math.min(l, w)), out = leadOutMm(h), edge = Math.min(0.05, h / 10);
  return stacked([
    { y: Math.min(0.08, 0.1 * h), l: l - 2 * lean, w: w - 2 * lean }, { y: out, l, w },
    { y: h - edge, l: l - 2 * lean, w: w - 2 * lean }, { y: h, l: l - 2 * lean - 2 * edge, w: w - 2 * lean - 2 * edge },
  ]);
}

/** A socket's shell: a tube with its mouth toward +x, closed at the back, dark inside. */
function shell(deep: number, h: number, across: number, wall: number, round: number, finish: Finish, tongue: Finish | null): Piece[] {
  const rounded = (path: THREE.Path, a: number, b: number, r: number) => {
    const x = a / 2, y = b / 2, q = Math.min(r, x, y) - 1e-3;
    if (q <= 0.01) return path.moveTo(-x, -y).lineTo(x, -y).lineTo(x, y).lineTo(-x, y).lineTo(-x, -y);
    return path.moveTo(-x + q, -y).lineTo(x - q, -y).absarc(x - q, -y + q, q, -Math.PI / 2, 0, false).lineTo(x, y - q).absarc(x - q, y - q, q, 0, Math.PI / 2, false)
      .lineTo(-x + q, y).absarc(-x + q, y - q, q, Math.PI / 2, Math.PI, false).lineTo(-x, -y + q).absarc(-x + q, -y + q, q, Math.PI, 1.5 * Math.PI, false);
  };
  const drawnOut = (face: THREE.Shape, x0: number, x1: number) => {
    const g = new THREE.ExtrudeGeometry(face, { depth: x1 - x0, bevelEnabled: false, curveSegments: 6 }).rotateY(Math.PI / 2).translate(x0, h / 2, 0);
    g.deleteAttribute('uv');
    return g;
  };
  const face = new THREE.Shape(), mouth = new THREE.Shape(), innerRound = Math.max(0, round - wall);
  rounded(face, across, h, round);
  face.holes.push(rounded(new THREE.Path(), across - 2 * wall, h - 2 * wall, innerRound) as THREE.Path);
  rounded(mouth, across - 2 * wall, h - 2 * wall, innerRound);
  const back = -deep / 2, plate = Math.min(wall, 0.1 * deep);
  return [
    { finish, shape: drawnOut(face, back, deep / 2) }, { finish, shape: drawnOut(mouth, back, back + plate) }, { finish: 'inside', shape: drawnOut(mouth, back + plate, back + 0.35 * deep) },
    ...(tongue ? [{ finish: tongue, shape: at(block(deep * 0.75, 0.24 * h, 0.7 * across, 0.38 * h, 0.03), -deep * 0.08) }] : []),
  ];
}

const HEADER_PITCH_MM = 2.54;
/** A connector by its name: a USB socket's shell, a white battery or cable socket, a pin header, or a dark housing. l runs into the board, w along its edge. */
function connector(name: string, l: number, h: number, w: number): Piece[] {
  if (/usb|type.?c\b/i.test(name)) return shell(l, h, w, 0.25, /usb.?c(?![a-z])|type.?c(?![a-z])/i.test(name) ? h : 0.5, 'steel', 'socket');
  if (/jst|molex|hirose|\b(ph|xh|gh|sh)\b|fpc|ffc|zif/i.test(name)) return shell(l, h, w, Math.min(0.7, h / 6), 0.1, 'ivory', null);
  if (/header|pin_?socket|(^|[\s:])\d+x\d+(?![\d.]*\s*mm)/i.test(name)) {
    const nl = Math.max(1, Math.round(l / HEADER_PITCH_MM)), nw = Math.max(1, Math.round(w / HEADER_PITCH_MM)), pins: Piece[] = [];
    for (let i = 0; i < nl && nl * nw <= 200; i++) for (let j = 0; j < nw; j++) pins.push({ finish: 'gold', shape: at(block(0.64, h, 0.64, 0, 0.12), ((i + 0.5) / nl - 0.5) * l, 0, ((j + 0.5) / nw - 0.5) * w) });
    return [{ finish: 'socket', shape: block(l, 0.75 * h, w, 0, 0.12) }, ...pins];
  }
  return shell(l, h, w, Math.min(0.6, h / 5), 0.1, 'socket', null);
}

const RADIO_MODULE = /WROOM|WROVER|ESP32-\w*-?MINI|ESP-?12|RF_Module|_module/i;
/** The metal over a radio module covers this much of its board's length, with the antenna's end left clear. */
const SHIELD_SHARE = 0.7;

/** The words a chip carries: its value as the board file or the library names it, without its reference; none for a made-up part. */
export function printedName(p: Part): string {
  if (p.catalogId) return p.label.slice(0, MAX_MARKING);
  const [first, ...rest] = p.label.split(' ');
  return first.replace(/[^A-Za-z0-9_]/g, '') === p.id.replace(/_+$/, '') ? rest.join(' ').replace(/^~$/, '').slice(0, MAX_MARKING) : '';
}

/** Turns a shape built along x to stand along the board: its x toward this direction in the board's plane (y up the board). */
const facingTurn = (dx: number, dy: number) => Math.atan2(dy, dx);

/** Which way a chip's name reads and where its dot goes, from where pin 1 is: pin 1's row lies under the words of a
 *  chip with two rows, and pin 1's corner is the upper left of one with pads all round, as makers print them. */
export function readingOf(shape: PartShape, pinOne: { x: number; y: number } | null): { turn: number; dot: { x: number; y: number } | null } {
  const b = shape.body, w = b.x1 - b.x0, d = b.y1 - b.y0;
  if (!pinOne) return { turn: w >= d ? 0 : Math.PI / 2, dot: null };
  const px = pinOne.x - (b.x0 + b.x1) / 2, py = pinOne.y - (b.y0 + b.y1) / 2;
  const dot = { x: Math.sign(px) || -1, y: Math.sign(py) || 1 };
  if (shape.look === 'two_ended') return { turn: w >= d ? 0 : Math.PI / 2, dot: null };
  if (shape.look === 'leaded') {
    const rowsAcrossX = shape.leads.length > 0 && shape.leads.every((l) => l.x1 <= b.x0 + 1e-6 || l.x0 >= b.x1 - 1e-6);
    const up = rowsAcrossX ? facingTurn(-Math.sign(px) || 1, 0) : facingTurn(0, -Math.sign(py) || 1);
    return { turn: up - Math.PI / 2, dot };
  }
  return { turn: facingTurn(dot.x, dot.y) - 0.75 * Math.PI, dot };
}

/** Quarter turns from 0, 0 to 3. */
const quarterOf = (turn: number) => ((Math.round(turn / (Math.PI / 2)) % 4) + 4) % 4;

export interface SmallPartsModel {
  group: THREE.Group;
  /** Sets each part on the bent board: how far down the board is at a place, mm. */
  ride: (downAt: (xMm: number, yMm: number) => number) => void;
}

export class PartModels {
  private readonly unseen = new THREE.MeshBasicMaterial({ visible: false, transparent: true });
  private readonly finishes = new Map<Finish, THREE.MeshStandardMaterial>();
  constructor(private readonly labels: PartLabels, private readonly room: THREE.Texture, private readonly roomLight: number, private readonly drawnAs: THREE.Material | null) {}

  private finish(name: Finish): THREE.Material {
    if (this.drawnAs) return this.drawnAs;
    let m = this.finishes.get(name);
    if (!m) {
      const lens = name.startsWith('lens:') ? Number(name.slice(5)) : null;
      m = lens === null ? new THREE.MeshStandardMaterial(FINISHES[name as keyof typeof FINISHES])
        : new THREE.MeshStandardMaterial({ color: new THREE.Color(lens).lerp(new THREE.Color(0xffffff), 0.35), roughness: 0.16, transparent: true, opacity: 0.86 });
      m.envMap = this.room;
      m.envMapIntensity = this.roomLight;
      this.finishes.set(name, m);
    }
    return m;
  }

  private add(to: THREE.Group, pieces: Piece[], turn = 0): void {
    for (const { shape, finish } of joined(pieces)) {
      const mesh = new THREE.Mesh(shape, this.finish(finish));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.rotation.y = turn;
      to.add(mesh);
    }
  }

  /** A name printed flat at a height, turned to read, with pin 1's dot in the corner it is in. */
  private print(to: THREE.Group, text: string, l: number, w: number, y: number, turn: number, dot: { x: number; y: number } | null, onMetal = false): void {
    if (this.drawnAs || (!text && !dot)) return;
    const quarter = quarterOf(turn), [along, across] = quarter % 2 ? [w, l] : [l, w], c = Math.cos((-quarter * Math.PI) / 2), s = Math.sin((-quarter * Math.PI) / 2);
    const label = this.labels.want({ text, lengthMm: along, widthMm: across, onMetal, dot: dot && { x: Math.round(dot.x * c - dot.y * s), y: Math.round(dot.x * s + dot.y * c) } });
    const mesh = new THREE.Mesh(this.labels.sheet([{ label, matrix: new THREE.Matrix4() }]).geometry, this.labels.material);
    mesh.position.y = y;
    mesh.rotation.y = (quarter * Math.PI) / 2;
    mesh.receiveShadow = true;
    to.add(mesh);
  }

  /** A part the solves read, in a group whose origin is the middle of its body, on the board. */
  part(p: Part, shape: PartShape, board: Pick<Device, 'board'>, pinOne: { x: number; y: number } | null): THREE.Group {
    const g = new THREE.Group(), b = shape.body, h = shape.heightMm, w = b.x1 - b.x0, d = b.y1 - b.y0, name = `${p.pkg ?? ''} ${p.label}`, text = printedName(p);
    if (isNotFitted(p.id, text)) {
      // Its pads stay bare, as on the real board; what is left is unseen and only there to be picked.
      const unseen = new THREE.Mesh(block(w, h, d), this.unseen);
      g.add(unseen);
      return g;
    }
    if (p.kind === 'connector') {
      const out = { xMin: [-1, 0], xMax: [1, 0], yMin: [0, -1], yMax: [0, 1] }[mouthEdge(b, board)];
      this.add(g, connector(name, out[0] ? w : d, h, out[0] ? d : w), facingTurn(out[0], out[1]));
      return g;
    }
    if (RADIO_MODULE.test(name) && Math.min(w, d) > 9) return this.radioModule(g, shape, text, pinOne);
    const inBody = (r: Rect) => ({ x: (r.x0 + r.x1) / 2 - (b.x0 + b.x1) / 2, y: (r.y0 + r.y1) / 2 - (b.y0 + b.y1) / 2, l: r.x1 - r.x0, w: r.y1 - r.y0 });
    if (shape.look === 'two_ended') {
      const alongX = shape.leads.every((l) => Math.abs(inBody(l).y) < 1e-6), whole = alongX ? shape.leads[1].x1 - shape.leads[0].x0 : shape.leads[1].y1 - shape.leads[0].y0, across = alongX ? d : w, turn = alongX ? 0 : Math.PI / 2;
      if (/LED/i.test(name)) this.add(g, led(whole, across, Math.min(h, 0.75 * across), ledColor(name)), turn);
      else if (/^L\d/i.test(p.id)) this.add(g, [...metalEnds(whole, across, h), { finish: 'ferrite', shape: block(0.8 * whole, 0.97 * h, 0.96 * across) }], turn);
      else {
        const body = alongX ? w : d, tab = (whole - body) / 2, flat = Math.min(0.2, 0.2 * h);
        this.add(g, [{ finish: 'mold', shape: molded(body, h, across) }, ...[-1, 1].map((side): Piece => ({ finish: 'tin', shape: at(block(tab + 0.1, flat, 0.42 * across), side * (whole / 2 - tab / 2 - 0.05)) }))], turn);
        this.print(g, text, 0.86 * w, 0.86 * d, h + 0.004, turn, null);
      }
      return g;
    }
    this.add(g, [{ finish: 'mold', shape: shape.look === 'leaded' ? molded(w, h, d) : block(w, h, d, 0, Math.min(0.035, h / 8)) }]);
    this.leads(g, shape, inBody);
    const { turn, dot } = readingOf(shape, pinOne);
    this.print(g, text, 0.9 * w, 0.9 * d, h + 0.004, turn, dot);
    return g;
  }

  /** Bent leads on their pads, one shape set down once for each, with the solder at their feet. */
  private leads(g: THREE.Group, shape: PartShape, inBody: (r: Rect) => { x: number; y: number; l: number; w: number }): void {
    if (!shape.leads.length) return;
    const all = shape.leads.map((lead) => {
      const c = inBody(lead), b = shape.body, onX = lead.x1 <= b.x0 + 1e-6 || lead.x0 >= b.x1 - 1e-6;
      const side = Math.sign(onX ? c.x : c.y), long = onX ? c.l : c.w;
      return { x: onX ? c.x - (side * long) / 2 : c.x, y: onX ? c.y : c.y - (side * long) / 2, turn: onX ? facingTurn(side, 0) : facingTurn(0, side), long, wide: onX ? c.w : c.l };
    });
    const long = all[0].long, wide = all[0].wide;
    if (!(long > 0 && wide > 0)) return;
    const foot = at(stacked([{ y: 0, l: 0.72 * long, w: 1.3 * wide, round: 0.1 }, { y: 0.05, l: 0.66 * long, w: 1.12 * wide, round: 0.08 }]), 0.72 * long);
    const turnUp = new THREE.Vector3(0, 1, 0), m = new THREE.Matrix4(), q = new THREE.Quaternion();
    for (const { shape: geometry, finish } of joined([{ finish: 'tin', shape: gullWing(long, wide, shape.heightMm) }, { finish: 'solder', shape: foot }])) {
      const set = new THREE.InstancedMesh(geometry, this.finish(finish), all.length);
      all.forEach((l, i) => set.setMatrixAt(i, m.compose(new THREE.Vector3(l.x, 0, -l.y), q.setFromAxisAngle(turnUp, l.turn), new THREE.Vector3(l.long / long, 1, l.wide / wide))));
      set.castShadow = finish === 'tin';
      set.receiveShadow = true;
      g.add(set);
    }
  }

  /** A radio module: its own small board with a metal shield over all but the antenna's end. */
  private radioModule(g: THREE.Group, shape: PartShape, text: string, pinOne: { x: number; y: number } | null): THREE.Group {
    const b = shape.body, w = b.x1 - b.x0, d = b.y1 - b.y0, h = Math.max(shape.heightMm, 1.2), alongX = w > d, l = Math.max(w, d), across = Math.min(w, d), under = 0.35 * h;
    // Pin 1 sits by the antenna's end, so the shield keeps to the other.
    const side = pinOne ? -Math.sign(alongX ? pinOne.x - (b.x0 + b.x1) / 2 : pinOne.y - (b.y0 + b.y1) / 2) || 1 : 1, off = (side * l * (1 - SHIELD_SHARE)) / 2 - side * 0.4, turn = alongX ? 0 : Math.PI / 2;
    this.add(g, [{ finish: 'moduleBoard', shape: block(l, under, across, 0, 0.03) }, { finish: 'steel', shape: at(block(SHIELD_SHARE * l - 0.4, h - under, across - 1.2, under, 0.12, 0.4), off) }], turn);
    const words = new THREE.Group();
    this.print(words, text, alongX ? 0.6 * l : 0.8 * across, alongX ? 0.8 * across : 0.6 * l, h + 0.004, 0, null, true);
    words.position.set(alongX ? off : 0, 0, alongX ? 0 : -off);
    g.add(words);
    return g;
  }

  /** The small parts, one draw for each finish of each size; they stand on the board's top, topMm over its middle. */
  small(parts: SmallPart[], board: Device['board'], topMm: number): SmallPartsModel {
    const group = new THREE.Group(), sets: Array<{ mesh: THREE.InstancedMesh; parts: SmallPart[] }> = [], kinds = new Map<string, SmallPart[]>();
    for (const p of parts) {
      const key = [p.look, p.lengthMm.toFixed(2), p.widthMm.toFixed(2), p.heightMm.toFixed(2), p.look === 'led' ? ledColor(p.marking) : ''].join('|');
      kinds.set(key, [...(kinds.get(key) ?? []), p]);
    }
    for (const alike of kinds.values()) for (const { shape, finish } of joined(smallPieces(alike[0]))) {
      const mesh = new THREE.InstancedMesh(shape, this.finish(finish), alike.length);
      mesh.castShadow = finish !== 'solder';
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      group.add(mesh);
      sets.push({ mesh, parts: alike });
    }
    const named = this.drawnAs ? [] : parts.flatMap((p) => { const top = smallTop(p); return top && p.marking ? [{ p, label: this.labels.want({ text: p.marking, lengthMm: top.l, widthMm: top.w, onMetal: top.onMetal, dot: null }), matrix: new THREE.Matrix4() }] : []; });
    const names = this.labels.sheet(named);
    if (named.length) {
      const mesh = new THREE.Mesh(names.geometry, this.labels.material);
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    const place = new THREE.Vector3(), turn = new THREE.Quaternion(), tilt = new THREE.Quaternion(), slope = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1), upward = new THREE.Vector3(0, 1, 0), m = new THREE.Matrix4();
    const ride: SmallPartsModel['ride'] = (downAt) => {
      const pose = (p: SmallPart, liftMm: number, readable: boolean) => {
        const { xMm: x, yMm: y } = p;
        // Words read from below or from the right, whichever end the file calls the first.
        const angle = readable ? p.angleRad - Math.PI * Math.round((p.angleRad - Math.PI / 4) / Math.PI) : p.angleRad;
        tilt.setFromEuler(slope.set(-(downAt(x, y + 2) - downAt(x, y - 2)) / 4, 0, -(downAt(x + 2, y) - downAt(x - 2, y)) / 4));
        place.set(0, liftMm, 0).applyQuaternion(tilt).add(new THREE.Vector3(x - board.lengthMm / 2, topMm - downAt(x, y), -(y - board.widthMm / 2)));
        return m.compose(place, turn.setFromAxisAngle(upward, angle).premultiply(tilt), one);
      };
      for (const set of sets) { set.parts.forEach((p, i) => set.mesh.setMatrixAt(i, pose(p, 0, false))); set.mesh.instanceMatrix.needsUpdate = true; }
      for (const n of named) n.matrix.copy(pose(n.p, n.p.heightMm + 0.004, true));
      names.move();
    };
    ride(() => 0);
    return { group, ride };
  }

  dispose(): void { this.unseen.dispose(); for (const m of this.finishes.values()) m.dispose(); }
}
