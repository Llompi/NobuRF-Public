/**
 * The Radio lens's three views of the field near the antenna, drawn from near_field.ts's estimate:
 * - arrows: which way the field points and how hard, on a sheet just above the copper (light on any phone);
 * - shells: see-through shells of equal field strength rising off the patch (a ray march; heavier on old phones);
 * - lines: the field lines on one upright slice through the patch, leaving the edges as the wave.
 * Every view moves through one RF cycle every CYCLE_SECONDS, in place; nothing grows over time.
 */
import * as THREE from 'three';
import { fieldLineSlice, fieldSheet, fieldVolume, type FieldSheet, type NearFieldPatch, type NearFieldStyle } from '../near_field';

export type { NearFieldStyle };
export const NEAR_FIELD_STYLES: { style: NearFieldStyle; label: string; says: string }[] = [
  { style: 'arrows', label: 'Arrows', says: 'Which way the field points just above the copper, and how hard' },
  { style: 'shells', label: 'Shells', says: 'Where the wave goes as it rises off the patch' },
  { style: 'lines', label: 'Lines', says: 'Field lines leaving the patch edges, in one slice' },
];

/** One RF cycle on screen, s: slow enough to follow, fast enough to read as a wave. */
export const CYCLE_SECONDS = 1.8;
/** Height of the arrow sheet above the copper, and its spacing, mm. */
const SHEET_HEIGHT_MM = 4, SHEET_STEP_MM = 5;
/** Arrows weaker than this (on the squashed 0 to 1 scale) aren't drawn. */
const ARROW_FLOOR = 0.12;
/** Node spacing of the shells' box and of the lines' slice, mm. */
const VOLUME_STEP_MM = 3, SLICE_STEP_MM = 1;
/** Contours drawn across the lines' range. */
const LINE_LEVELS = 7;

/** Where the board sits in the scene: board mm to scene units (the scene is y-up, board y runs toward -z). */
export interface BoardFrame { lengthMm: number; widthMm: number; topY: number }
const toSceneX = (f: BoardFrame, xMm: number) => xMm - f.lengthMm / 2;
const toSceneZ = (f: BoardFrame, yMm: number) => -(yMm - f.widthMm / 2);

const WARM_STOPS = [0x3d0707, 0x9a1710, 0xee5418, 0xffa84a, 0xfff1cc].map((h) => new THREE.Color(h));
const GLSL_WARM = /* glsl */ `
vec3 warm(float x) {
  x = clamp(x, 0.0, 1.0);
  vec3 a = vec3(0.024, 0.001, 0.001), b = vec3(0.32, 0.006, 0.004), c = vec3(0.85, 0.09, 0.009), d = vec3(1.0, 0.40, 0.056), e = vec3(1.0, 0.89, 0.60);
  return x < 0.25 ? mix(a, b, x / 0.25) : x < 0.5 ? mix(b, c, (x - 0.25) / 0.25) : x < 0.75 ? mix(c, d, (x - 0.5) / 0.25) : mix(d, e, (x - 0.75) / 0.25);
}
vec3 diverging(float x) {           // teal for minus, dark at zero, orange for plus (linear colour)
  vec3 minus = vec3(0.02, 0.62, 0.58), plus = vec3(1.0, 0.36, 0.05);
  return x < 0.0 ? minus * -x : plus * x;
}`;

function halfFloatTexture(values: Float32Array, width: number, height: number): THREE.DataTexture {
  const data = new Uint16Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = THREE.DataUtils.toHalfFloat(values[i * 2]);
    data[i * 4 + 1] = THREE.DataUtils.toHalfFloat(values[i * 2 + 1]);
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/** lightBackground: a pale theme, where glow added on top would vanish, so the lines are drawn dark over it instead. */
export function createNearFieldView(scene: THREE.Scene, lightBackground: boolean) {
  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);
  const shared = { uOmegaT: { value: 0 }, uOpacity: { value: 0 } };
  let style: NearFieldStyle = 'arrows';
  let builtFor = '';

  // ---- arrows
  const cone = new THREE.ConeGeometry(0.75, 3.4, 10).translate(0, 1.7, 0);
  const arrowMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x401006, roughness: 0.45, metalness: 0.1, transparent: true });
  let arrows: THREE.InstancedMesh | null = null, sheet: FieldSheet | null = null;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), pos = new THREE.Vector3(), scl = new THREE.Vector3(), col = new THREE.Color();
  let sheetFrame: BoardFrame | null = null;

  // ---- shells
  const shellMaterial = new THREE.ShaderMaterial({
    uniforms: {
      ...shared, atlas: { value: null as THREE.Texture | null }, boxMin: { value: new THREE.Vector3() }, boxMax: { value: new THREE.Vector3() },
      gridX0: { value: 0 }, gridZ0: { value: 0 }, gridTop: { value: 0 }, n: { value: new THREE.Vector3() }, step: { value: 1 }, tiles: { value: new THREE.Vector2() }, reach: { value: 1 },
    },
    vertexShader: /* glsl */ `varying vec3 vWorld; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform float uOmegaT, uOpacity, gridX0, gridZ0, gridTop, step, reach;
      uniform sampler2D atlas; uniform vec3 boxMin, boxMax, n; uniform vec2 tiles;
      varying vec3 vWorld;
      ${GLSL_WARM}
      vec2 slice(float layer, vec2 ij) {
        vec2 uv = (vec2(mod(layer, tiles.x), floor(layer / tiles.x)) * n.xy + clamp(ij + 0.5, vec2(0.5), n.xy - 0.5)) / (tiles * n.xy);
        return texture2D(atlas, uv).rg;
      }
      float fieldAt(vec3 p) {
        vec3 g = vec3((p.x - gridX0) / step, (gridZ0 - p.z) / step, (p.y - gridTop) / step);
        float l0 = clamp(floor(g.z), 0.0, n.z - 2.0), tl = clamp(g.z - l0, 0.0, 1.0);
        vec2 pq = mix(slice(l0, g.xy), slice(l0 + 1.0, g.xy), tl);
        return pq.x * cos(uOmegaT) + pq.y * sin(uOmegaT);
      }
      void main() {
        vec3 ro = cameraPosition, rd = normalize(vWorld - cameraPosition);
        vec3 t0 = (boxMin - ro) / rd, t1 = (boxMax - ro) / rd, tsm = min(t0, t1), tbg = max(t0, t1);
        float tn = max(max(tsm.x, tsm.y), max(tsm.z, 0.0)), tf = min(min(tbg.x, tbg.y), tbg.z);
        if (tf <= tn) discard;
        float dt = (tf - tn) / 72.0;
        vec3 acc = vec3(0.0); float alpha = 0.0;
        vec3 mid = 0.5 * (boxMin + boxMax);
        for (int i = 0; i < 72; i++) {
          if (alpha > 0.97) break;
          vec3 p = ro + rd * (tn + (float(i) + 0.5) * dt);
          float v = fieldAt(p), m = abs(v);
          // Levels the field reaches well above the copper, not only beside the edges, so the shells rise into view.
          float inner = (m - 0.25) / 0.035, outer = (m - 0.42) / 0.035;
          float shell = exp(-inner * inner) + 0.7 * exp(-outer * outer);
          float away = length(vec2(p.x - mid.x, p.z - mid.z)) + 0.6 * max(p.y - boxMin.y - 0.35 * reach, 0.0);
          float fade = 1.0 - smoothstep(reach * 0.6, reach * 1.05, away);
          float a = clamp(shell * fade * dt * 0.06, 0.0, 1.0);
          acc += (1.0 - alpha) * a * diverging(sign(v) * (0.55 + 0.45 * m)) * 1.6;
          alpha += (1.0 - alpha) * a;
        }
        gl_FragColor = vec4(alpha > 0.0 ? acc / alpha : vec3(0.0), alpha * uOpacity);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, side: THREE.FrontSide,
  });
  let shellBox: THREE.Mesh | null = null;

  // ---- lines
  const lineMaterial = new THREE.ShaderMaterial({
    uniforms: { ...shared, flux: { value: null as THREE.Texture | null }, nodes: { value: new THREE.Vector2(2, 2) } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uOmegaT, uOpacity; uniform sampler2D flux; uniform vec2 nodes; varying vec2 vUv;
      ${GLSL_WARM}
      void main() {
        vec2 pq = texture2D(flux, vUv * (nodes - 1.0) / nodes + 0.5 / nodes).rg;   // the plane's edges sit on the end nodes
        float v = pq.x * cos(uOmegaT) + pq.y * sin(uOmegaT);
        // A monotonic squash of the instantaneous value: same contours (the field lines), more evenly spaced.
        float f = sign(v) * sqrt(abs(v)) * ${LINE_LEVELS.toFixed(1)};
        float d = abs(fract(f + 0.5) - 0.5), line = 1.0 - smoothstep(0.0, max(fwidth(f) * 1.3, 1e-4), d);
        float m = length(pq);
        float edge = smoothstep(0.0, 0.08, vUv.x) * smoothstep(0.0, 0.08, 1.0 - vUv.x) * smoothstep(0.0, 0.15, 1.0 - vUv.y);
        float strength = line * (0.25 + 0.75 * smoothstep(0.02, 0.4, sqrt(m))) * edge * uOpacity;
        gl_FragColor = LIGHT_BACKGROUND == 1 ? vec4(warm(0.3 + 0.45 * sqrt(m)), min(1.0, strength * 1.6)) : vec4(warm(0.35 + 0.65 * sqrt(m)) * 1.4, strength);
        #include <colorspace_fragment>
      }`,
    // A number, not a boolean: three.js leaves a define set to false out of the shader altogether.
    defines: { LIGHT_BACKGROUND: lightBackground ? 1 : 0 },
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: lightBackground ? THREE.NormalBlending : THREE.AdditiveBlending,
  });
  let linePlane: THREE.Mesh | null = null;

  function clear() {
    for (const child of [...group.children]) {
      group.remove(child);
      if (child !== arrows) (child as THREE.Mesh).geometry.dispose();
    }
    arrows?.dispose();
    arrows = null; shellBox = null; linePlane = null;
    shellMaterial.uniforms.atlas.value?.dispose(); shellMaterial.uniforms.atlas.value = null;
    lineMaterial.uniforms.flux.value?.dispose(); lineMaterial.uniforms.flux.value = null;
  }

  /** (Re)build the view on show for this patch, board and reach (mm); cheap when nothing changed. */
  function build(patch: NearFieldPatch, frame: BoardFrame, reachMm: number) {
    const key = JSON.stringify([style, patch, frame, reachMm]);
    if (key === builtFor) return;
    builtFor = key;
    clear();
    if (style === 'arrows') {
      sheet = fieldSheet(patch, -SHEET_STEP_MM, -SHEET_STEP_MM, frame.lengthMm + SHEET_STEP_MM, frame.widthMm + SHEET_STEP_MM, SHEET_HEIGHT_MM, SHEET_STEP_MM);
      sheetFrame = frame;
      arrows = new THREE.InstancedMesh(cone, arrowMaterial, sheet.nx * sheet.ny);
      arrows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      arrows.renderOrder = 4;
      arrows.frustumCulled = false;
      group.add(arrows);
    } else if (style === 'shells') {
      const volume = fieldVolume(patch, reachMm, reachMm, VOLUME_STEP_MM);
      const cols = Math.ceil(Math.sqrt(volume.nz)), rows = Math.ceil(volume.nz / cols);
      const atlas = new Float32Array(cols * volume.nx * rows * volume.ny * 2), atlasW = cols * volume.nx;
      for (let l = 0; l < volume.nz; l++) {
        const ox = (l % cols) * volume.nx, oy = Math.floor(l / cols) * volume.ny;
        for (let j = 0; j < volume.ny; j++) for (let i = 0; i < volume.nx; i++) {
          const from = ((l * volume.ny + j) * volume.nx + i) * 2, to = ((oy + j) * atlasW + ox + i) * 2;
          atlas[to] = volume.values[from]; atlas[to + 1] = volume.values[from + 1];
        }
      }
      const u = shellMaterial.uniforms;
      u.atlas.value = halfFloatTexture(atlas, atlasW, rows * volume.ny);
      u.tiles.value.set(cols, rows);
      u.n.value.set(volume.nx, volume.ny, volume.nz);
      u.step.value = volume.stepMm;
      u.gridX0.value = toSceneX(frame, volume.x0Mm);
      u.gridZ0.value = toSceneZ(frame, volume.y0Mm);
      u.gridTop.value = frame.topY;
      u.reach.value = reachMm;
      const span = (volume.nx - 1) * volume.stepMm, height = (volume.nz - 1) * volume.stepMm;
      u.boxMin.value.set(toSceneX(frame, volume.x0Mm), frame.topY + 0.6, toSceneZ(frame, volume.y0Mm + span));
      u.boxMax.value.set(toSceneX(frame, volume.x0Mm + span), frame.topY + height, toSceneZ(frame, volume.y0Mm));
      shellBox = new THREE.Mesh(new THREE.BoxGeometry(span, height - 0.6, span), shellMaterial);
      shellBox.position.set(toSceneX(frame, volume.x0Mm + span / 2), frame.topY + 0.3 + height / 2, toSceneZ(frame, volume.y0Mm + span / 2));
      shellBox.renderOrder = 7;
      shellBox.frustumCulled = false;
      group.add(shellBox);
    } else {
      const slice = fieldLineSlice(patch, reachMm, reachMm * 0.8, SLICE_STEP_MM);
      lineMaterial.uniforms.flux.value = halfFloatTexture(slice.values, slice.nx, slice.nz);
      lineMaterial.uniforms.nodes.value.set(slice.nx, slice.nz);
      const width = (slice.nx - 1) * slice.stepMm, height = (slice.nz - 1) * slice.stepMm;
      linePlane = new THREE.Mesh(new THREE.PlaneGeometry(width, height), lineMaterial);
      linePlane.position.set(toSceneX(frame, slice.x0Mm + width / 2), frame.topY + height / 2, toSceneZ(frame, slice.yMm));
      linePlane.renderOrder = 5;
      group.add(linePlane);
    }
  }

  function placeArrows(cw: number, sw: number) {
    if (!arrows || !sheet || !sheetFrame) return;
    const v = sheet.values;
    for (let node = 0; node < sheet.nx * sheet.ny; node++) {
      const at = node * 6;
      // Board axes (x, y, z up) to scene axes (x, y up, -board y).
      const ex = v[at] * cw + v[at + 1] * sw, ey = v[at + 2] * cw + v[at + 3] * sw, ez = v[at + 4] * cw + v[at + 5] * sw;
      dir.set(ex, ez, -ey);
      const m = Math.min(dir.length(), 1);
      if (m > 1e-4) dir.divideScalar(m); else dir.set(0, 1, 0);
      q.setFromUnitVectors(up, dir);
      // Arrows grow in from the floor, so they don't blink on and off as the field swings.
      const size = THREE.MathUtils.smoothstep(m, ARROW_FLOOR, 2 * ARROW_FLOOR) * (0.3 + 1.0 * m);
      const i = node % sheet.nx, j = Math.floor(node / sheet.nx);
      pos.set(toSceneX(sheetFrame, sheet.x0Mm + i * sheet.stepMm), sheetFrame.topY + sheet.zMm, toSceneZ(sheetFrame, sheet.y0Mm + j * sheet.stepMm));
      scl.set(size, size * (0.4 + 1.2 * m), size);
      m4.compose(pos, q, scl);
      arrows.setMatrixAt(node, m4);
      const xk = Math.min(0.999, m * 1.1) * 4, seg = Math.floor(xk);
      col.copy(WARM_STOPS[seg]).lerp(WARM_STOPS[seg + 1], xk - seg);
      arrows.setColorAt(node, col);
    }
    arrows.instanceMatrix.needsUpdate = true;
    if (arrows.instanceColor) arrows.instanceColor.needsUpdate = true;
  }

  return {
    group,
    get style() { return style; },
    setStyle(next: NearFieldStyle) { if (next !== style) { style = next; builtFor = ''; } },
    build,
    /** Move to this point of the cycle (seconds of animation) at this opacity (0 to 1), seen from the camera at eye. */
    show(seconds: number, opacity: number, eye: THREE.Vector3) {
      // The shells march from the box's near face; from inside the box there is none, so they start from its far one.
      const { boxMin, boxMax } = shellMaterial.uniforms;
      const inside = eye.x > boxMin.value.x && eye.x < boxMax.value.x && eye.y > boxMin.value.y && eye.y < boxMax.value.y && eye.z > boxMin.value.z && eye.z < boxMax.value.z;
      shellMaterial.side = inside ? THREE.BackSide : THREE.FrontSide;
      const w = ((seconds / CYCLE_SECONDS) % 1) * Math.PI * 2;
      shared.uOmegaT.value = w;
      shared.uOpacity.value = opacity;
      arrowMaterial.opacity = opacity;
      placeArrows(Math.cos(w), Math.sin(w));
    },
    dispose() {
      clear();
      cone.dispose(); arrowMaterial.dispose(); shellMaterial.dispose(); lineMaterial.dispose();
      scene.remove(group);
    },
  };
}
