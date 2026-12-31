/**
 * The names printed on parts, all on one picture, so a board full of marked parts costs one texture. Each part asks for
 * its label (want), shapes that show labels are made from them (sheet), and paint lays the picture out: again only when
 * the labels asked for have changed, since parts are rebuilt at every step of a drag.
 */
import * as THREE from 'three';
import { InkBuilder, STROKE_NUMBERS } from './formats/board_ink';
import { drawLettering } from './formats/stroke_letters';

export interface LabelWanted {
  text: string;
  /** The room for it, along the words and across them, mm. */
  lengthMm: number; widthMm: number;
  /** Dark on metal; pale on a dark package. */
  onMetal: boolean;
  /** Which corner pin 1's dot goes in, seen with the words upright, or null for none. */
  dot: { x: number; y: number } | null;
}
export interface PrintedLabel extends LabelWanted { /** Its place on the picture, 0 to 1: left, bottom, right, top. */ on: [number, number, number, number] }
export interface LabelSheet { geometry: THREE.BufferGeometry; /** Takes the labels' places from their matrices again. */ move: () => void }

const PICTURE_PX = 2048;
/** Sharp enough for a 0603 resistor's figures up close; a board with more to print gets fewer. */
const MOST_PX_PER_MM = 72;
const GAP_PX = 4;
/** Letters no taller than this, and none under the least, which would be a smudge, mm. */
const TALLEST_MM = 1.05, LEAST_MM = 0.14;
/** Down from one line's top to the next's, in letter heights, and a letter's usual width with its gap. */
const LINE_STEP = 1.6;

/** Every way to break a name into up to three lines, at its spaces, dashes and slashes. */
function lineBreaks(text: string): string[][] {
  const words = text.trim().split(/(?<=[-/_])|\s+/).filter(Boolean), out = [[words.join('')]];
  if (/\s/.test(text.trim())) out[0] = [text.trim().replace(/\s+/g, ' ')];
  const glue = (from: number, to: number) => words.slice(from, to).join(/\s/.test(text.trim()) ? ' ' : '');
  for (let i = 1; i < words.length && i < 8; i++) {
    out.push([glue(0, i), glue(i, words.length)]);
    for (let j = i + 1; j < words.length && j < 8; j++) out.push([glue(0, i), glue(i, j), glue(j, words.length)]);
  }
  return out;
}

/** The strokes of lettering 1 mm tall about the origin, and how long the longest line is. */
function lettered(lines: string[]): { strokes: number[]; lengthMm: number } {
  const ink = new InkBuilder();
  drawLettering(ink, { text: lines.join('\n'), x: 0, y: 0, angleRad: 0, heightMm: 1, widthMm: 0.92, penMm: 0.13, alongLine: 0.5, upLines: 0.5, mirrored: false });
  const strokes = ink.runs.flatMap((run) => run.strokes);
  let reach = 0;
  for (let i = 0; i < strokes.length; i += STROKE_NUMBERS) reach = Math.max(reach, Math.abs(strokes[i]), Math.abs(strokes[i + 2]));
  return { strokes, lengthMm: 2 * reach + 0.13 };
}

/** The lines and letter height that print a name largest in its room, or null when it can't be read at any size. */
export function fitted(want: LabelWanted): { strokes: number[]; heightMm: number } | null {
  let best: { strokes: number[]; heightMm: number } | null = null;
  const roomAcross = want.widthMm * (want.dot ? 0.62 : 0.8);
  for (const lines of want.text.trim() ? lineBreaks(want.text) : []) {
    const { strokes, lengthMm } = lettered(lines), heightMm = Math.min(TALLEST_MM, (0.88 * want.lengthMm) / lengthMm, roomAcross / (1 + LINE_STEP * (lines.length - 1)));
    if (strokes.length && heightMm >= LEAST_MM && heightMm > (best?.heightMm ?? 0) * 1.05) best = { strokes, heightMm };
  }
  return best;
}

export class PartLabels {
  private readonly canvas = document.createElement('canvas');
  private readonly texture = new THREE.CanvasTexture(this.canvas);
  readonly material: THREE.MeshStandardMaterial;
  private wanted = new Map<string, PrintedLabel>();
  private painted = '';
  private sheets: Array<() => void> = [];

  constructor(room: THREE.Texture, roomLight: number, anisotropy: number) {
    this.canvas.width = this.canvas.height = 4;
    Object.assign(this.texture, { colorSpace: THREE.SRGBColorSpace, anisotropy });
    this.material = new THREE.MeshStandardMaterial({ map: this.texture, transparent: true, depthWrite: false, roughness: 0.75, envMap: room, envMapIntensity: roomLight, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  }

  /** Forgets what was asked for, before a board's parts ask again. */
  start(): void { this.wanted = new Map(); this.sheets = []; }

  want(label: LabelWanted): PrintedLabel {
    const key = JSON.stringify([label.text, +label.lengthMm.toFixed(2), +label.widthMm.toFixed(2), label.onMetal, label.dot]);
    const had = this.wanted.get(key);
    if (had) return had;
    const made: PrintedLabel = { ...label, on: [0, 0, 0, 0] };
    this.wanted.set(key, made);
    return made;
  }

  /** Flat labels as one shape, each lying where its matrix puts it. Their places on the picture come with paint. */
  sheet(labels: Array<{ label: PrintedLabel; matrix: THREE.Matrix4 }>): LabelSheet {
    const n = labels.length, position = new THREE.BufferAttribute(new Float32Array(n * 12), 3), normal = new THREE.BufferAttribute(new Float32Array(n * 12), 3), uv = new THREE.BufferAttribute(new Float32Array(n * 8), 2);
    const geometry = new THREE.BufferGeometry(), v = new THREE.Vector3();
    geometry.setAttribute('position', position); geometry.setAttribute('normal', normal); geometry.setAttribute('uv', uv);
    geometry.setIndex(labels.flatMap((_, i) => [0, 1, 2, 0, 2, 3].map((k) => 4 * i + k)));
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const move = () => {
      labels.forEach(({ label, matrix }, i) => corners.forEach(([sx, sy], k) => {
        v.set((sx * label.lengthMm) / 2, 0, (-sy * label.widthMm) / 2).applyMatrix4(matrix); position.setXYZ(4 * i + k, v.x, v.y, v.z);
        v.set(0, 1, 0).transformDirection(matrix); normal.setXYZ(4 * i + k, v.x, v.y, v.z);
      }));
      position.needsUpdate = normal.needsUpdate = true;
    };
    move();
    this.sheets.push(() => {
      labels.forEach(({ label: { on } }, i) => corners.forEach(([sx, sy], k) => uv.setXY(4 * i + k, sx < 0 ? on[0] : on[2], sy < 0 ? on[1] : on[3])));
      uv.needsUpdate = true;
    });
    return { geometry, move };
  }

  /** Lays out and paints what was asked for, and tells the shapes where it went. */
  paint(): void {
    const labels = [...this.wanted.values()], key = [...this.wanted.keys()].sort().join('\n');
    // The same labels are laid out in the same order, so a drag finds each where it was.
    labels.sort((a, b) => b.widthMm - a.widthMm || b.lengthMm - a.lengthMm || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0) || (JSON.stringify(a.dot) < JSON.stringify(b.dot) ? -1 : 1));
    let px = MOST_PX_PER_MM, heightPx = 0, places: Array<[number, number]> = [];
    for (; labels.length; px *= 0.8) {
      let x = 0, y = 0, row = 0, isTooWide = false;
      places = labels.map((l) => {
        const w = Math.ceil(l.lengthMm * px) + GAP_PX, h = Math.ceil(l.widthMm * px) + GAP_PX;
        if (x + w > PICTURE_PX) { x = 0; y += row; row = 0; }
        isTooWide ||= w > PICTURE_PX;
        const at: [number, number] = [x, y];
        x += w; row = Math.max(row, h);
        return at;
      });
      heightPx = y + row;
      if (!isTooWide && heightPx <= PICTURE_PX) break;
    }
    const height = Math.max(4, 2 ** Math.ceil(Math.log2(Math.max(4, heightPx))));
    labels.forEach((l, i) => { const [x, y] = places[i]; l.on = [x / PICTURE_PX, 1 - (y + l.widthMm * px) / height, (x + l.lengthMm * px) / PICTURE_PX, 1 - y / height]; });
    for (const place of this.sheets) place();
    this.sheets = [];
    if (key === this.painted) return;
    this.painted = key;
    if (this.canvas.width !== PICTURE_PX || this.canvas.height !== height) { this.canvas.width = PICTURE_PX; this.canvas.height = height; this.texture.dispose(); }
    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, PICTURE_PX, height);
    ctx.lineCap = ctx.lineJoin = 'round';
    labels.forEach((l, i) => {
      ctx.save();
      ctx.translate(places[i][0] + (l.lengthMm * px) / 2, places[i][1] + (l.widthMm * px) / 2);
      ctx.scale(px, -px);
      const fit = fitted(l), least = Math.min(l.lengthMm, l.widthMm);
      if (l.dot) {
        // Pin 1's dimple: a shallow round hollow, its far side catching the light.
        const r = Math.min(0.4, 0.09 * least), cx = l.dot.x * (l.lengthMm / 2 - 1.7 * r), cy = l.dot.y * (l.widthMm / 2 - 1.7 * r);
        ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2 * Math.PI); ctx.fill();
        ctx.strokeStyle = 'rgba(190,195,202,0.5)'; ctx.lineWidth = 0.16 * r; ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2 * Math.PI); ctx.stroke();
      }
      if (fit) {
        ctx.strokeStyle = l.onMetal ? 'rgba(38,36,34,0.85)' : 'rgba(214,217,220,0.86)';
        ctx.scale(fit.heightMm, fit.heightMm);
        ctx.lineWidth = fit.strokes[4];
        ctx.beginPath();
        for (let k = 0; k < fit.strokes.length; k += STROKE_NUMBERS) { ctx.moveTo(fit.strokes[k], fit.strokes[k + 1]); ctx.lineTo(fit.strokes[k + 2], fit.strokes[k + 3]); }
        ctx.stroke();
      }
      ctx.restore();
    });
    this.texture.needsUpdate = true;
  }

  dispose(): void { this.texture.dispose(); this.material.dispose(); }
}
