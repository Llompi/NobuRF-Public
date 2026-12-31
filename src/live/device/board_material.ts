/**
 * The board's top as a material: mask over copper, bare gold, bare board, ink and drilled holes, worked out at every
 * screen pixel from the face picture (board_face.ts), with the colors of the view on show laid over the mask like a
 * film. The film is small and soft, since a temperature or a strain changes over millimeters; the face under it is
 * sharp, and is sent to the graphics chip only when the layout changes.
 */
import * as THREE from 'three';

export interface BoardColors { maskOverBoard: number; maskOverCopper: number; maskOverTrace: number; bareBoard: number; pad: number; silk: number }

/** How the face reads through a view's film: how much of the pads' metal, of the routing and of the silkscreen stays, 0 to
 *  1, and how far the film lights itself, so its colors keep to the legend in the shade. */
export interface ThroughFilm { metal: number; routing: number; silk: number; glow: number }

const HEAD = /* glsl */`
varying vec2 vBoardUv;
uniform sampler2D faceMap, filmMap, marksMap, shadeMap;
uniform bool marksShown;
uniform vec2 faceTexel;
uniform vec3 maskOverBoard, maskOverCopper, maskOverTrace, bareBoard, padMetal, silkInk;
uniform float faceLodOf2Mm, faceLodOfCrown;
const float CROWN = 0.45;
uniform vec4 throughFilm; // metal, routing, silk, glow

// What the face picture says of one spot: a pour is half red and a trace or pad full red, so routing can be told from it.
struct Face { float copper, trace, open, ink, drilled; };
Face faceAt(vec2 at) {
  vec4 t = texture2D(faceMap, at);
  vec3 c = t.rgb / max(t.a, 1e-3);
  return Face(min(1.0, 2.0 * c.r), max(0.0, 2.0 * c.r - 1.0), c.g, c.b * (1.0 - c.g), 1.0 - t.a);
}
// Height over the bare board, mm: 35 um of copper, 20 um of mask, and a little ink.
float heightOf(Face f) { return 0.035 * f.copper + 0.02 * (1.0 - f.open) + 0.012 * f.ink - 0.1 * f.drilled; }
// A film's color, kept with its opacity multiplied in, as light.
vec3 filmLight(vec4 film) { return sRGBTransferEOTF(vec4(film.rgb / max(film.a, 1e-3), 1.0)).rgb; }
`;

const COLOR = /* glsl */`
Face face = faceAt(vBoardUv);
// A pour drawn as lines side by side, as Eagle plots one, is as red as a trace: where nearly all of the 2 mm around is, it is a pour.
face.trace *= 1.0 - smoothstep(0.6, 0.8, textureLod(faceMap, vBoardUv, faceLodOf2Mm).r);
float metal = face.copper * face.open;
vec4 film = texture2D(filmMap, vBoardUv);
vec4 marks = marksShown ? texture2D(marksMap, vBoardUv) : vec4(0.0);
vec3 filmColor = filmLight(film);
// Routing under a film: darker than a bright color, lighter than a dark one, so it reads on both.
float filmBright = smoothstep(0.1, 0.2, dot(filmColor, vec3(0.2126, 0.7152, 0.0722)));
vec3 routed = mix(mix(filmColor, vec3(1.0), 0.3), filmColor * 0.42, filmBright);
vec3 filmOnFace = mix(filmColor, routed, face.trace * (1.0 - face.open) * throughFilm.y);
vec3 mask = mix(mix(maskOverBoard, maskOverCopper, face.copper), maskOverTrace, face.trace);
vec3 bare = mix(mask, bareBoard, face.open * (1.0 - face.copper));
vec3 boardColor = mix(mix(bare, silkInk, face.ink), padMetal, metal);
// The film lies over the mask; metal and ink stand through it as far as the view lets them.
float filmCover = film.a * (1.0 - max(metal * throughFilm.x, face.ink * throughFilm.z));
boardColor = mix(boardColor, filmOnFace, filmCover);
float metalShown = metal * (1.0 - filmCover) * (1.0 - marks.a), inkShown = face.ink * (1.0 - filmCover);
vec3 filmGlow = throughFilm.w * filmCover * filmOnFace;
if (marks.a > 0.0) { vec3 marksColor = filmLight(marks); boardColor = mix(boardColor, marksColor, marks.a); filmGlow = mix(filmGlow, 0.5 * marksColor, marks.a); }
float undrilled = 1.0 - face.drilled;
diffuseColor.rgb = boardColor * mix(0.04, 1.0, undrilled);
`;

const SURFACE = /* glsl */`
float roughnessFactor = mix(mix(mix(0.5, 0.85, max(inkShown, face.open)), 0.3, metalShown), 1.0, face.drilled);
`;

const NORMAL = /* glsl */`
{
  // The copper's edges catch the light: the slope of the face's height, along the board's two sides.
  float here = heightOf(face);
  float slopeX = (heightOf(faceAt(vBoardUv + vec2(faceTexel.x, 0.0))) - here) * faceMmPerTexelInverse;
  float slopeY = (heightOf(faceAt(vBoardUv + vec2(0.0, faceTexel.y))) - here) * faceMmPerTexelInverse;
  // Plating is never dead flat: a pad crowns a little toward its middle, so it takes light on one side and shade on the other.
  if (metal > 0.0) {
    vec2 step = faceTexel * faceMmPerTexelInverse * 0.1;
    vec4 west = textureLod(faceMap, vBoardUv - vec2(step.x, 0.0), faceLodOfCrown), east = textureLod(faceMap, vBoardUv + vec2(step.x, 0.0), faceLodOfCrown);
    vec4 south = textureLod(faceMap, vBoardUv - vec2(0.0, step.y), faceLodOfCrown), north = textureLod(faceMap, vBoardUv + vec2(0.0, step.y), faceLodOfCrown);
    slopeX += metal * CROWN * (east.g - west.g);
    slopeY += metal * CROWN * (north.g - south.g);
  }
  normal = normalize(normal - 0.6 * (slopeX * (viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz - slopeY * (viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz));
}
`;

// A film's own glow is left alone, so a view's colors keep to its legend beside a part.
const SHADE = /* glsl */`
float roomLight = 1.0 - texture2D(shadeMap, vBoardUv).a;
reflectedLight.indirectDiffuse *= roomLight;
reflectedLight.indirectSpecular *= roomLight;
#ifdef USE_CLEARCOAT
clearcoatSpecularIndirect *= roomLight;
#endif
`;

/** A part's footprint on the board and how tall it stands, mm; angleRad turns it about its middle. */
export interface Shading { xMm: number; yMm: number; lengthMm: number; widthMm: number; heightMm: number; angleRad: number }
const SHADE_DEPTH = 0.8;

/** Paints the soft dark round the foot of each part, where it stands between the board and the room's light: a taller part's reaches further. */
export function paintPartShade(ctx: CanvasRenderingContext2D, parts: Shading[], pxPerMm: number): void {
  const { width, height } = ctx.canvas;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.fillStyle = '#000';
  ctx.shadowColor = `rgba(0, 0, 0, ${SHADE_DEPTH})`;
  // Only the blur is wanted, so the shape itself is drawn off the canvas and its shadow is thrown back on.
  ctx.shadowOffsetX = 4 * width;
  for (const p of parts) {
    ctx.shadowBlur = 2 * Math.min(1.2, 0.6 * p.heightMm) * pxPerMm;
    ctx.setTransform(1, 0, 0, 1, p.xMm * pxPerMm - 4 * width, height - p.yMm * pxPerMm);
    ctx.rotate(-p.angleRad);
    ctx.fillRect((-p.lengthMm / 2) * pxPerMm, (-p.widthMm / 2) * pxPerMm, p.lengthMm * pxPerMm, p.widthMm * pxPerMm);
  }
  ctx.restore();
}

export class BoardMaterial extends THREE.MeshPhysicalMaterial {
  readonly face: THREE.CanvasTexture;
  readonly film: THREE.CanvasTexture;
  readonly marks: THREE.CanvasTexture;
  /** How much of the room's light the parts on the board keep from it, as opacity (paintPartShade). */
  readonly shade: THREE.CanvasTexture;
  private readonly own: Record<string, THREE.IUniform>;

  constructor(face: HTMLCanvasElement, film: HTMLCanvasElement, marks: HTMLCanvasElement, shade: HTMLCanvasElement, colors: BoardColors) {
    super({ metalness: 0, clearcoat: 0.5, clearcoatRoughness: 0.3 });
    // Each picture's colors come with its opacity multiplied in, as a canvas keeps them, so a hole's or a film's edge
    // blends without a dark rim.
    const picture = (canvas: HTMLCanvasElement) => Object.assign(new THREE.CanvasTexture(canvas), { premultiplyAlpha: true });
    this.face = Object.assign(picture(face), { anisotropy: 8 });
    this.film = Object.assign(picture(film), { generateMipmaps: false, minFilter: THREE.LinearFilter });
    this.marks = Object.assign(picture(marks), { generateMipmaps: false, minFilter: THREE.LinearFilter });
    this.shade = Object.assign(new THREE.CanvasTexture(shade), { generateMipmaps: false, minFilter: THREE.LinearFilter });
    this.own = {
      shadeMap: { value: this.shade },      faceMap: { value: this.face }, filmMap: { value: this.film }, marksMap: { value: this.marks }, marksShown: { value: false },
      faceTexel: { value: new THREE.Vector2(1, 1) }, faceMmPerTexelInverse: { value: 1 }, faceLodOf2Mm: { value: 0 }, faceLodOfCrown: { value: 0 }, throughFilm: { value: new THREE.Vector4() },
      maskOverBoard: { value: new THREE.Color(colors.maskOverBoard) }, maskOverCopper: { value: new THREE.Color(colors.maskOverCopper) },
      maskOverTrace: { value: new THREE.Color(colors.maskOverTrace) }, bareBoard: { value: new THREE.Color(colors.bareBoard) },
      padMetal: { value: new THREE.Color(colors.pad) }, silkInk: { value: new THREE.Color(colors.silk) },
    };
  }

  /** The face was painted afresh, at this many px per mm. */
  facePainted(pxPerMm: number): void {
    const canvas = this.face.image as HTMLCanvasElement;
    (this.own.faceTexel.value as THREE.Vector2).set(1 / canvas.width, 1 / canvas.height);
    this.own.faceMmPerTexelInverse.value = pxPerMm;
    this.own.faceLodOf2Mm.value = Math.log2(2 * pxPerMm);
    this.own.faceLodOfCrown.value = Math.max(0, Math.log2(0.2 * pxPerMm));
    this.face.needsUpdate = true;
  }

  showMarks(shown: boolean): void {
    this.own.marksShown.value = shown;
    if (shown) this.marks.needsUpdate = true;
  }

  setThroughFilm({ metal, routing, silk, glow }: ThroughFilm): void { (this.own.throughFilm.value as THREE.Vector4).set(metal, routing, silk, glow); }

  /** The canvases changed size: a picture of another size needs a new place on the graphics chip. */
  resized(): void { for (const picture of [this.face, this.film, this.marks, this.shade]) picture.dispose(); }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    Object.assign(shader.uniforms, this.own);
    const swap = (source: string, chunk: string, by: string) => {
      const include = `#include <${chunk}>`;
      if (!source.includes(include)) throw new Error(`The board's material: three's shader has no ${include} to build on`);
      return source.replace(include, by);
    };
    shader.vertexShader = swap(shader.vertexShader, 'uv_vertex', '#include <uv_vertex>\nvBoardUv = uv;').replace('void main() {', 'varying vec2 vBoardUv;\nvoid main() {');
    let f = swap(shader.fragmentShader, 'clipping_planes_pars_fragment', `#include <clipping_planes_pars_fragment>\nuniform float faceMmPerTexelInverse;\n${HEAD}`);
    f = swap(f, 'map_fragment', COLOR);
    f = swap(f, 'roughnessmap_fragment', SURFACE);
    f = swap(f, 'metalnessmap_fragment', 'float metalnessFactor = metalShown * undrilled;');
    f = swap(f, 'normal_fragment_maps', NORMAL);
    f = swap(f, 'emissivemap_fragment', 'totalEmissiveRadiance = filmGlow * undrilled;');
    f = swap(f, 'lights_physical_fragment', '#include <lights_physical_fragment>\nmaterial.clearcoat *= (1.0 - face.open) * (1.0 - inkShown) * undrilled;');
    f = swap(f, 'aomap_fragment', SHADE);
    shader.fragmentShader = f;
  }

  override dispose(): void {
    for (const picture of [this.face, this.film, this.marks, this.shade]) picture.dispose();
    super.dispose();
  }
}
