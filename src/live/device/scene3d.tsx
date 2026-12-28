/**
 * The device in 3D: the board with the chosen physics painted on it, the
 * parts, the case, air streaming through it, the field near the antenna. Orbit with
 * the mouse; drag a part to move it; with the Flex lens, press the board.
 * Callouts (OpenUI components) pin themselves to parts through anchorRegistry.
 */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { fieldMap } from '../patch_estimate';
import { createNearFieldView, NEAR_FIELD_STYLES } from './near_field_view';
import { cardRect, nudgeIntoView, pickSpots, type Quad, type Soft } from './card_layout';
import { antennaEfficiency, pourReport } from './moves';
import { deviceStore, strainOn, useDevice, type Lens } from './state';
import { heatHoldFor, heldHeatTop, hottestNowNote } from './heat_scale';
import { airEntersRight, airMoving, airSpeedInMps, antennaBoxMm, antennaName, antennaShownAsCopper, BENCH_FLOOR_BELOW_BOARD_MM, CASE_WALL_MM, caseBottomBelowBoardMm, caseOutsideMm, standoffHeightMm, surroundingsOf, type Device, type DeviceFields, type Fan } from './device';
import { fanFrameGeometry, fanRotorGeometry } from './fan_geometry';
import { meshRegistry } from './meshes';
import { gestures, onPourEdge, outFromPatchMm, pourGapForDrag, VENT_NAME } from './gestures';
import { pourAnchor } from './pour';
import { leaderEnd, onlyRequiredLabels, placeTags, type TagRoom, type TagSpot } from './tag_layout';
import { caseFaces } from './case_faces';
import { caseOutline, caseOutlineMaterial } from './case_outline';
import { airThroughVent, antennaLensReading, focusLens, partLensReading } from './lens_read';
import { hovered, menuFor, offerMove, suggestionFor, targetId, type PointerTarget } from './suggest';
import { grabBend, nearestTrace, traceLengthMm, tracePath } from './traces';
import { boardArt, type BoardArt } from './kicad';
import { mouthEdge, partShapes, screwHeadsMm, SCREW_HEAD, STANDOFF, standoffsMm } from './part_solids';
import { isPhone, onTouchChange, takesTouch, VIEW_CONTROLS_ID } from './phone';
import { InPhoneSlot } from './phone_slot';
import { CAMERA_FOV_DEG, CAMERA_TARGET_Y_MM, caseSizeShare, centerInRoom, convexOutline, FAN_FRAME_DEPTH_MM, fanCornersMm, frameDevice, framedCornersMm, framingMoved, lookPointOnBoard, outsideFanPlace, OPENING_POSES, openingPose, REST_VIEW, touchOrbitLimits, type FramingInputs, type Point3, type ScreenBox } from './view_framing';
import { ownAntennaSolvedFor, ownSolveOf, useOwnAntennaCheck, type SolvedCurrentMap } from '../own_antenna_check';

// ------------------------------------------------------------------ colors

type Stops = Array<[number, [number, number, number]]>;
/** Inferno-like for heat. */
const HEAT: Stops = [[0, [12, 8, 40]], [0.3, [90, 20, 110]], [0.55, [190, 50, 80]], [0.8, [248, 140, 40]], [1, [252, 250, 180]]];
/** Cool ramp for air speed. */
const AIR: Stops = [[0, [14, 40, 90]], [0.4, [30, 120, 210]], [0.75, [90, 215, 240]], [1, [225, 250, 255]]];
/** Strain: deep indigo to bright violet to white. */
const STRAIN: Stops = [[0, [10, 9, 34]], [0.25, [44, 28, 130]], [0.5, [112, 58, 235]], [0.75, [196, 120, 255]], [1, [255, 244, 255]]];
/** Current magnitude (radio). */
const CURRENT: Stops = [[0, [5, 8, 22]], [0.35, [14, 52, 150]], [0.7, [36, 150, 228]], [1, [170, 236, 255]]];

/** The look on trial (bench.tsx's ?theme=); the blueprint look draws the hardware as white line work on blue paper. */
const THEME = ((t) => (t && ['studio', 'pop', 'blueprint', 'glass', 'electric'].includes(t) ? t : 'pop'))(new URLSearchParams(location.search).get('theme'));
const BLUEPRINT = THEME === 'blueprint';
const POP = THEME === 'pop';

function ramp(stops: Stops, t: number): [number, number, number] {
  let x = Math.min(1, Math.max(0, t));
  // The pop look draws fields as hard-edged bands, like a contour map.
  if (POP) x = (Math.min(6, Math.floor(x * 7)) + 0.5) / 7;
  for (let i = 1; i < stops.length; i++) if (x <= stops[i][0]) {
    const [t0, c0] = stops[i - 1], [t1, c1] = stops[i], u = (x - t0) / (t1 - t0);
    return [c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u];
  }
  return stops[stops.length - 1][1];
}

/** The ramp as a CSS gradient, for the legend. gamma matches how the lens maps values to the ramp. */
function cssRamp(stops: Stops, gamma = 1): string {
  const parts: string[] = [];
  for (let i = 0; i <= 10; i++) { const [r, g, b] = ramp(stops, (i / 10) ** gamma); parts.push(`rgb(${r | 0},${g | 0},${b | 0}) ${i * 10}%`); }
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

const LEGEND: Record<Lens, { title: string; bar: string }> = {
  device: { title: '', bar: '' },
  heat: { title: 'Board temperature', bar: cssRamp(HEAT) },
  air: { title: 'Air warmth', bar: cssRamp(HEAT) },
  flex: { title: 'Board strain', bar: cssRamp(STRAIN, 0.6) },
  radio: { title: 'Patch current', bar: cssRamp(CURRENT) },
  all: { title: 'Everything: heat scale shown', bar: cssRamp(HEAT) },
};

// ------------------------------------------------------------------ capture

/**
 * The hook capture.ts saves pictures and clips through. afterRender runs right after each frame is drawn, while the
 * WebGL canvas still holds it, so the renderer needs no preserveDrawingBuffer. holdCamera ends the opening move, as
 * a touch on the scene does, so every frame of a capture sees the same camera. turnRad turns the
 * camera that far around the board on top of wherever it is; like the phone tilt, each frame takes the last frame's
 * turn back first.
 */
export const sceneCapture = { canvas: null as HTMLCanvasElement | null, holdCamera: false, turnRad: 0, afterRender: new Set<(canvas: HTMLCanvasElement) => void>() };

// ---------------------------------------------------------- anchor registry

/** manual: where the person dragged the card, its top-left from the pin, px. reach: how far out the layout set it. */
type Anchor = { el: HTMLElement; target: string; x: number; y: number; shown: boolean; s: number; z: number; manual?: [number, number]; reach?: number; rect?: number[]; tag?: TagSpot | null };
const anchors = new Set<Anchor>();
/** Pin a DOM element to a part id ('antenna', 'board', a part's id, or 'inlet'). Returns the unpin function. */
export function pinToPart(el: HTMLElement, target: string): () => void {
  const a: Anchor = { el, target, x: NaN, y: NaN, shown: false, s: NaN, z: NaN };
  anchors.add(a);
  return () => anchors.delete(a);
}
// Dev builds let the video director pin its cursor to a part or a board spot.
if (import.meta.env.DEV) (window as unknown as { __pinToPart: typeof pinToPart }).__pinToPart = pinToPart;
if (import.meta.env.DEV) (window as unknown as { __anchors: typeof anchors }).__anchors = anchors;

/** Where a target sits on the flat board, as (x mm, y mm, height mm) in out; false if there is no such target. */
function anchorPoint(d: Device, target: string, out: THREE.Vector3): boolean {
  if (target === 'antenna') { const a = antennaBoxMm(d); if (!a) return false; out.set(a.xMm + a.lMm / 2, a.yMm + a.wMm / 2, 1); return true; }
  if (target === 'board') { out.set(d.board.lengthMm / 2, d.board.widthMm, 0); return true; }
  // 'at:x,y': a spot on the board, mm (the video director points the cursor at one).
  if (target.startsWith('at:')) { const [x, y] = target.slice(3).split(',').map(Number); if (!Number.isFinite(x) || !Number.isFinite(y)) return false; out.set(x, y, 0); return true; }
  if (target === 'press') { if (!d.press) return false; out.set(d.press.xMm, d.press.yMm, 2); return true; }
  if (target === 'pour') { const p = pourAnchor(d); if (!p) return false; out.set(...p); return true; }
  if (target === 'hottest') { const h = deviceStore.get().shownReadings?.hottest; if (!h) return false; out.set(h.xMm, h.yMm, 3); return true; }
  if (target === 'inlet') { if (!d.inlet) return false; out.set(-d.caseMarginMm, d.inlet.yMm, 6); return true; }
  // The top of the case's far end wall, for the label that names the demo's sample case.
  if (target === 'case') { if (!d.enclosure) return false; const c = caseOutsideMm(d); out.set((d.board.lengthMm + c.lengthMm) / 2, d.board.widthMm / 2, c.heightMm - caseBottomBelowBoardMm(d)); return true; }
  if (target === 'outlet') { if (!d.outlet) return false; out.set(d.board.lengthMm + d.caseMarginMm, d.outlet.yMm, 6); return true; }
  for (const p of d.parts) if (p.id === target) { out.set(p.xMm + p.wMm / 2, p.yMm + p.dMm / 2, p.underside ? -d.board.thicknessMm - p.heightMm - 1 : p.heightMm + 1); return true; }
  const tr = d.traces?.find((t) => t.id === target), path = tr && tracePath(d, tr);
  if (path) {
    // The middle of the trace by length.
    let half = traceLengthMm(d, tr!) / 2;
    for (let i = 0; i + 1 < path.length; i++) {
      const seg = Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]);
      if (half <= seg && seg > 0) { const u = half / seg; out.set(path[i][0] + (path[i + 1][0] - path[i][0]) * u, path[i][1] + (path[i + 1][1] - path[i][1]) * u, 0.3); return true; }
      half -= seg;
    }
  }
  return false;
}

/** Whether a card pinned on this target has a place on the board now: not a part that is gone, a press let go, or the
 *  hottest spot before there are readings. (Turned out of view is still placed: the camera, not the board, hides it.) */
export function canPin(d: Device, target: string): boolean {
  return anchorPoint(d, target, new THREE.Vector3());
}

/** The board's top is kept off by labels in cells this many along its length and twice as many across (deviceForLabels). */
const LABEL_CELLS_ALONG = 4;
/** Labels keep this far inside the screen's edges, px. */
const TAG_EDGE_PX = 6;
/**
 * Places the opening view's part labels (placeTags): off every part, pin, other label, the fan's face and the page's
 * boxes, each with a short leader drawn whole to its pin; a label with no clear place shows nothing, not even its pin.
 * The required labels (the main chip, the antenna, the sample case) always show; on a phone (onlyRequiredLabels) they
 * are the only ones. Every size is read before any label changes, so the page lays out once. The room's boxes and the
 * pins are px in the view.
 */
function layoutTags(all: Set<Anchor>, room: Omit<TagRoom, 'area'>, viewW: number, viewH: number): void {
  const shown = [...all].filter((a) => a.shown && a.el.classList.contains('device-tag'));
  const fewer = onlyRequiredLabels(viewW, viewH);
  const required = (a: Anchor) => a.el.dataset.required === '1';
  const tags = shown.filter((a) => required(a) || !fewer);
  for (const a of shown) if (!tags.includes(a) && a.el.dataset.crowded !== '1') { a.el.dataset.crowded = '1'; a.tag = null; }
  if (tags.length === 0) return;
  const texts = tags.map((a) => a.el.querySelector<HTMLElement>(':scope > .device-tag-text')!);
  const wants = tags.map((a, i) => ({ x: a.x, y: a.y, w: texts[i].offsetWidth, h: texts[i].offsetHeight, required: required(a) }));
  const places = placeTags(wants, { ...room, area: [TAG_EDGE_PX, TAG_EDGE_PX, viewW - TAG_EDGE_PX, viewH - TAG_EDGE_PX] }, tags.map((a) => a.tag ?? null));
  tags.forEach((a, i) => {
    const found = places[i], t = wants[i];
    a.tag = found?.spot ?? null;
    const crowded = found ? '' : '1';
    if (a.el.dataset.crowded !== crowded) a.el.dataset.crowded = crowded;
    if (!found) return;
    const place = found.box, [ex, ey] = leaderEnd(t, place);
    const vars: Array<[string, string]> = [
      ['--tag-left', `${Math.round(place[0] - t.x)}px`], ['--tag-top', `${Math.round(place[1] - t.y)}px`],
      ['--leader-len', `${Math.round(Math.hypot(ex - t.x, ey - t.y))}px`], ['--leader-angle', `${Math.round((Math.atan2(ey - t.y, ex - t.x) * 180) / Math.PI)}deg`],
    ];
    for (const [name, value] of vars) if (a.el.style.getPropertyValue(name) !== value) a.el.style.setProperty(name, value);
  });
}

function layoutCards(all: Set<Anchor>, viewW: number, viewH: number, soft: Soft[] = []): void {
  const shown: Array<{ a: Anchor; card: HTMLElement }> = [];
  for (const a of all) {
    const card = a.shown ? a.el.querySelector<HTMLElement>(':scope > .callout-card') : null;
    if (card) shown.push({ a, card });
  }
  if (shown.length === 0) return;
  // The page's own panels (headline, readings, full solve, ask bar, the notes on show and the chips of those folded, and
  // the card saying how far to trust the view) count as cards already placed.
  const origin = shown[0].a.el.offsetParent?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const fixed = [...document.querySelectorAll<HTMLElement>('.bench-title, .rail-panel, .next-steps, .bench-ask, .import-notes > :not([data-folded]), .dock-chips, .view-trust, .field-style-switch')].map((e) => {
    const r = e.getBoundingClientRect();
    return [r.left - origin.left, r.top - origin.top, r.right - origin.left, r.bottom - origin.top];
  });
  const sized = shown.map(({ a, card }) => ({ x: a.x, y: a.y, w: card.offsetWidth * a.s, h: card.offsetHeight * a.s, quad: (a.el.dataset.quad as Quad) || 'ur', reach: a.reach }));
  // Cards the person dragged stay where they were put; the others make room for them.
  const held = shown.flatMap(({ a }, i) => (a.manual ? [[a.x + a.manual[0], a.y + a.manual[1], a.x + a.manual[0] + sized[i].w, a.y + a.manual[1] + sized[i].h]] : []));
  const free = shown.map((_, i) => i).filter((i) => !shown[i].a.manual);
  const spots = pickSpots(free.map((i) => sized[i]), viewW, viewH, [...fixed, ...held], soft);
  shown.forEach(({ a, card }, i) => {
    const c = sized[i];
    let quad = (a.el.dataset.quad as Quad) || 'ur', rect: number[];
    if (a.manual) {
      // A dragged card stays where it was put, but never off the screen.
      const r = [a.x + a.manual[0], a.y + a.manual[1], a.x + a.manual[0] + c.w, a.y + a.manual[1] + c.h], [dx, dy] = nudgeIntoView(r, viewW, viewH);
      rect = [r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy];
    }
    else {
      const spot = spots[free.indexOf(i)];
      quad = spot.quad; a.reach = spot.reach;
      if (a.el.dataset.quad !== quad) a.el.dataset.quad = quad;
      // When no spot fits (a pin near the screen's edge), slide the card back on screen rather than cut it off.
      const r = cardRect(quad, c.x, c.y, c.w, c.h, spot.reach), [dx, dy] = nudgeIntoView(r, viewW, viewH);
      rect = [r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy];
    }
    a.rect = rect;
    const base = cardRect(quad, c.x, c.y, c.w, c.h);
    const nx = `${Math.round(rect[0] - base[0])}px`, ny = `${Math.round(rect[1] - base[1])}px`;
    if (card.style.getPropertyValue('--nudge-x') !== nx) card.style.setProperty('--nudge-x', nx);
    if (card.style.getPropertyValue('--nudge-y') !== ny) card.style.setProperty('--nudge-y', ny);
    // The leader runs from the pin to the nearest point of the card, wherever the card sits.
    const line = a.el.querySelector<SVGLineElement>(':scope > .callout-leader line');
    if (line) {
      const lx = Math.min(Math.max(a.x, rect[0]), rect[2]) - a.x, ly = Math.min(Math.max(a.y, rect[1]), rect[3]) - a.y;
      line.setAttribute('x2', String(Math.round(lx))); line.setAttribute('y2', String(Math.round(ly)));
    }
  });
}

/** Drag a card by its body (not its buttons) to put it anywhere; it stays there, its leader following. */
function dragCards(relayout: () => void): () => void {
  let drag: { a: Anchor; sx: number; sy: number; m0: [number, number]; id: number } | null = null;
  const down = (e: PointerEvent) => {
    const t = e.target instanceof Element ? e.target : null;
    const card = t?.closest<HTMLElement>('.callout > .callout-card');
    if (!card || t!.closest('button, a, input, select') || e.button !== 0) return;
    if (drag) return;
    const a = [...anchors].find((x) => x.el === card.parentElement);
    if (!a?.rect) return;
    relayout();
    drag = { a, sx: e.clientX, sy: e.clientY, m0: [a.rect![0] - a.x, a.rect![1] - a.y], id: e.pointerId };
    card.classList.add('dragging');
    try { card.setPointerCapture(e.pointerId); } catch { /* the pointer may already be gone */ }
    e.preventDefault();
  };
  const move = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.a.manual = [drag.m0[0] + e.clientX - drag.sx, drag.m0[1] + e.clientY - drag.sy];
    relayout();
  };
  const up = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.a.el.querySelector('.callout-card')?.classList.remove('dragging');
    drag = null;
  };
  document.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  return () => {
    document.removeEventListener('pointerdown', down);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
  };
}

// ------------------------------------------------------------------ helpers

/** An imported board's pours, under the mask on the base layer. */
function drawPours(ctx: CanvasRenderingContext2D, art: BoardArt, s: number, toY: (mm: number) => number): void {
  for (const pour of art.pours) {
    ctx.fillStyle = pour.back ? 'rgba(40,120,92,0.10)' : 'rgba(52,140,108,0.2)';
    ctx.beginPath();
    for (let i = 0; i < pour.pts.length; i += 2) (i ? ctx.lineTo : ctx.moveTo).call(ctx, pour.pts[i] * s, toY(pour.pts[i + 1]));
    ctx.closePath();
    ctx.fill();
  }
}

/**
 * An imported board's tracks, pads and vias in a light ink on their own layer, drawn over the lens's colors the way
 * the silkscreen is, so the routing still reads under a heat or strain map. Back-layer tracks are fainter.
 */
function drawCopper(ctx: CanvasRenderingContext2D, art: BoardArt, s: number, toY: (mm: number) => number): void {
  ctx.lineCap = 'round';
  for (const back of [1, 0]) {
    ctx.strokeStyle = back ? 'rgba(246,232,206,0.38)' : 'rgba(250,238,214,0.85)';
    for (let i = 0; i < art.traces.length; i += 6) {
      if (art.traces[i + 5] !== back) continue;
      ctx.lineWidth = Math.max(0.8, art.traces[i + 4] * s);
      ctx.beginPath();
      ctx.moveTo(art.traces[i] * s, toY(art.traces[i + 1]));
      ctx.lineTo(art.traces[i + 2] * s, toY(art.traces[i + 3]));
      ctx.stroke();
    }
  }
  ctx.fillStyle = 'rgba(255,244,220,0.72)';
  for (let i = 0; i < art.pads.length; i += 6) {
    const w = art.pads[i + 2] * s, h = art.pads[i + 3] * s;
    ctx.save();
    ctx.translate(art.pads[i] * s, toY(art.pads[i + 1]));
    ctx.rotate(-art.pads[i + 4]);
    ctx.beginPath();
    if (art.pads[i + 5]) ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, 7);
    else ctx.rect(-w / 2, -h / 2, w, h);
    ctx.fill();
    ctx.restore();
  }
  for (let i = 0; i < art.vias.length; i += 4) {
    const x = art.vias[i] * s, y = toY(art.vias[i + 1]);
    ctx.fillStyle = 'rgba(255,244,220,0.95)';
    ctx.beginPath(); ctx.arc(x, y, (art.vias[i + 2] / 2) * s, 0, 7); ctx.fill();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath(); ctx.arc(x, y, (art.vias[i + 3] / 2) * s, 0, 7); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
}

/** Copper for the built-in demo board: buses between its parts (front), a few return paths (back), pads and stitching vias. */
function demoArt(d: Device): BoardArt {
  const traces: number[] = [], vias: number[] = [], pads: number[] = [];
  const byId = (id: string) => d.parts.find((p) => p.id === id);
  const mid = (p: Device['parts'][number]) => [p.xMm + p.wMm / 2, p.yMm + p.dMm / 2];
  // A bus of n tracks from part p to part q: out, a 45° jog, in; the jog's ends get a via on back-layer runs.
  const bus = (pid: string, qid: string, n: number, pitch: number, w: number, back: 0 | 1) => {
    const p = byId(pid), q = byId(qid);
    if (!p || !q) return;
    const [x0, y0] = mid(p), [x1, y1] = mid(q);
    for (let k = 0; k < n; k++) {
      const off = (k - (n - 1) / 2) * pitch;
      const dx = x1 - x0, dy = y1 - y0, diag = Math.min(Math.abs(dx), Math.abs(dy)) * 0.6;
      const mx = x0 + Math.sign(dx) * (Math.abs(dx) - diag) * 0.5;
      const pts = [[x0, y0 + off], [mx, y0 + off], [mx + Math.sign(dx) * diag, y0 + off + Math.sign(dy) * diag], [x1, y1 + off * 0.6]];
      for (let i = 0; i + 1 < pts.length; i++) traces.push(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, back);
      if (back) for (const [x, y] of [pts[0], pts[pts.length - 1]]) vias.push(x, y, 0.7, 0.3);
    }
  };
  // Signal buses are drawing only; the power and RF traces are the device's own (traces.ts), which the physics reads.
  bus('mcu', 'usb', 4, 0.7, 0.25, 0);
  bus('mcu', 'bat', 2, 1.1, 0.3, 1);
  bus('usb', 'bat', 2, 1.6, 0.4, 1);
  // Short fan-out stubs with vias around the chip.
  const mcu = byId('mcu');
  if (mcu) for (let k = 0; k < 6; k++) {
    const up = k % 2 === 0, x = mcu.xMm + 1 + (k * (mcu.wMm - 2)) / 5, y0 = up ? mcu.yMm + mcu.dMm + 0.6 : mcu.yMm - 0.6, y1 = up ? y0 + 2.6 : y0 - 2.6;
    traces.push(x, y0, x + (up ? 1.2 : -1.2), y1, 0.25, 0);
    vias.push(x + (up ? 1.2 : -1.2), y1, 0.6, 0.25);
  }
  // A pad under each of a chip's pins, in its footprint (part_solids.ts draws the pins there).
  for (const shape of partShapes(d, undefined).values()) for (const l of shape.leads) pads.push((l.x0 + l.x1) / 2, (l.y0 + l.y1) / 2, l.x1 - l.x0, l.y1 - l.y0 + 0.14, 0, 0);
  // Stitching vias over the ground pour, off the patch and the parts.
  const a = d.antenna, L = d.board.lengthMm, W = d.board.widthMm;
  const rnd = mulberry(11);
  for (let k = 0; k < 120 && vias.length < 4 * 90; k++) {
    const x = 2 + rnd() * (L - 4), y = 2 + rnd() * (W - 4);
    if (d.hasAntenna !== false && x > a.xMm - 3 && x < a.xMm + a.lMm + 3 && y > a.yMm - 3 && y < a.yMm + a.wMm + 3) continue;
    if (d.parts.some((p) => x > p.xMm - 1.5 && x < p.xMm + p.wMm + 1.5 && y > p.yMm - 1.5 && y < p.yMm + p.dMm + 1.5)) continue;
    vias.push(x, y, 0.72, 0.3);
  }
  return { traces: new Float32Array(traces), vias: new Float32Array(vias), pads: new Float32Array(pads), pours: [] };
}

/** Board texture resolution, px per mm: 16 on a small board (the ESP32 Thing's fine pitch reads at that), less on a big one
 *  so the texture stays under TEX_BUDGET_PX in area and TEX_MOST_SIDE_PX along its longer side. */
const TEX_PER_MM = 16;
const TEX_BUDGET_PX = 420_000;
/** The longest side the board texture may have, px: the largest texture every phone's WebGL takes (MAX_TEXTURE_SIZE). */
const TEX_MOST_SIDE_PX = 4096;
/** The board's hairlines (the patch's sheen, the Flex view's mesh) were tuned at 8 px per mm, 1 px wide: this wide, mm.
 *  On a big board, drawn at fewer px per mm, they stay 1 px wide so they still show. */
const HAIRLINE_MM = 1 / 8;
/** The patch's sheen lines were 5 px apart at 8 px per mm: this far apart, mm (and never under 5 px on a big board). */
const SHEEN_STRIDE_MM = 5 / 8;
const hairlinePx = (s: number) => Math.max(1, HAIRLINE_MM * s);
/** The demo board's area, mm²: the work per frame the bench is tuned for. */
const DEMO_AREA_MM2 = 90 * 56;
/** The Radio view's legend title on a board with its own antenna: its solved current, or what is drawn until it is solved. */
function radioLegend(d: Device, own: NonNullable<Device['ownAntenna']>, solved: boolean): string {
  if (solved) return `Current on ${own.ref}`;
  return antennaShownAsCopper(d) ? `${own.ref}, the board's own copper, not solved yet` : 'Stand-in patch current';
}

const texPerMm = (b: { lengthMm: number; widthMm: number }) =>
  Math.min(TEX_PER_MM, Math.sqrt(TEX_BUDGET_PX / (b.lengthMm * b.widthMm)), TEX_MOST_SIDE_PX / Math.max(b.lengthMm, b.widthMm));
/** Air tracers: each one a head and a short trail of where it has been. */
const PARTICLES = 1100;
const TRAIL = 8;
/** Time the bend solve may take per frame, ms: a press or a thicker board bends in over a few frames instead of freezing the page. */
const FLEX_BUDGET_MS = 6;
/** Most of a frame the live solves may take, so drawing keeps an even 60 fps on a laptop GPU. */
const SIM_BUDGET_MS = 6;
/** What the case is drawn from: rebuilt when any of it changes. */
const caseKeyOf = (d: Device) => JSON.stringify([surroundingsOf(d), d.inlet, d.outlet, d.enclosure ?? null, d.fan ?? null]);
/** The page boxes that turn with the camera (live.css): read as laid out, before their turn. */
const TURNS_WITH_CAMERA = '.rail-panel, .lens-legend';
/** The page's boxes the device is framed clear of: the top bar and the view's heading, the tools at the foot (the phone's
 *  dock and view tabs, the Drag and Hold bar or the ask box typed in, the caption a gesture shows, the chips of what to
 *  ask next), the view's own controls (the field's Arrows, Shells and Lines), its legend, the notes column once it holds
 *  a note, and the panels at the right of a wide screen (the readings, a part, a solve). */
const PAGE_BOXES = '.bench-bar, .device-intro-head, .challenge-head, .phone-dock, .lens-switch, .gesture-hints, .ask-bar, .gesture-caption, .view-controls, .field-style-switch, .next-steps, .lens-legend, .import-stack, .rail-panel';
const CASE_Y0 = -BENCH_FLOOR_BELOW_BOARD_MM; // deep enough that the largest drawn bend (1.5 × BEND_SHOWN_MM) stays above the floor
/** How far the largest deflection is drawn, mm, when a press is first applied. */
const BEND_SHOWN_MM = 3.5;
export const FADE_MS = 650;
const INTRO_MS = 1500;
/** How wide a case's outline is drawn, CSS px. */
const CASE_OUTLINE_PX = 1.5;

/** The case's shadow on the bench, in two parts: a close shadow hugging its foot all round (CONTACT_HUG_MM wide), and
 *  the soft shadow it casts, shifted away from the key light (which stands up and to the left, toward the viewer) by
 *  CONTACT_CAST_SHIFT per mm of the case's height and fading out over CONTACT_CAST_BLUR_MM. */
const CONTACT_SHADOW_OPACITY = 0.34;
const CONTACT_HUG_MM = 3;
const CONTACT_CAST_BLUR_MM = 9;
const CONTACT_CAST_SHARE = 0.6;
const CONTACT_CAST_SHIFT = { x: 0.2, z: -0.22 };
/** The shadow's texture cells per mm, fewer on a case so big that a side would pass CONTACT_SHADOW_MOST_CELLS. */
const CONTACT_SHADOW_CELLS_PER_MM = 1.5;
const CONTACT_SHADOW_MOST_CELLS = 1024;

/** How far a point (x, z) is outside a footprint halfL by halfW round (cx, cz), mm (negative inside). */
function outsideFootprint(x: number, z: number, cx: number, cz: number, halfL: number, halfW: number): number {
  const dx = Math.abs(x - cx) - halfL, dz = Math.abs(z - cz) - halfW;
  return Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0);
}

/** The case's shadow on the bench (see above) for a footprint footL by footW mm and heightMm tall, as an alpha map over
 *  a rectangle span.l by span.w mm centered on the footprint, which reaches past both parts. */
function contactShadowTexture(footL: number, footW: number, heightMm: number): { texture: THREE.DataTexture; span: { l: number; w: number } } {
  const shiftX = CONTACT_CAST_SHIFT.x * heightMm, shiftZ = CONTACT_CAST_SHIFT.z * heightMm;
  const l = footL + 2 * (CONTACT_CAST_BLUR_MM + Math.abs(shiftX)), w = footW + 2 * (CONTACT_CAST_BLUR_MM + Math.abs(shiftZ));
  const cellsPerMm = Math.min(CONTACT_SHADOW_CELLS_PER_MM, CONTACT_SHADOW_MOST_CELLS / Math.max(l, w));
  const nx = Math.min(CONTACT_SHADOW_MOST_CELLS, Math.ceil(l * cellsPerMm)), ny = Math.min(CONTACT_SHADOW_MOST_CELLS, Math.ceil(w * cellsPerMm));
  const data = new Uint8Array(nx * ny * 4);
  const smooth = (u: number) => { const t = clamp01(u); return t * t * (3 - 2 * t); };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    // The texture's rows run up the plane, which lies flat with its up along the scene's -z.
    const x = ((i + 0.5) / nx - 0.5) * l, z = -((j + 0.5) / ny - 0.5) * w;
    const hugOut = outsideFootprint(x, z, 0, 0, footL / 2, footW / 2), castOut = outsideFootprint(x, z, shiftX, shiftZ, footL / 2, footW / 2);
    const hug = 1 - smooth(Math.abs(hugOut) / CONTACT_HUG_MM);
    const cast = CONTACT_CAST_SHARE * (castOut <= 0 ? 1 : (1 - smooth(castOut / CONTACT_CAST_BLUR_MM)) ** 2);
    // Under the case itself the bench is hidden by its floor; only the band just inside the foot shows through the walls.
    const alpha = hugOut < -CONTACT_HUG_MM ? 0 : Math.max(hug, cast);
    data.fill(Math.round(alpha * 255), (j * nx + i) * 4, (j * nx + i) * 4 + 4);
  }
  const texture = new THREE.DataTexture(data, nx, ny);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, span: { l, w } };
}

const easeOut = (u: number) => 1 - (1 - u) ** 3;
const clamp01 = (u: number) => Math.min(1, Math.max(0, u));

// ---------------------------------------------------------- tilt (phones)
/** Tilting the phone turns the view a little: the change in pose, not the pose, so any way you hold it is rest. */
const tiltWant = { a: 0, p: 0 };
let tiltBase: { b: number; g: number } | null = null;
let tiltOn = false;
function onOrient(e: DeviceOrientationEvent) {
  if (e.beta == null || e.gamma == null) return;
  if (!tiltBase) tiltBase = { b: e.beta, g: e.gamma };
  tiltBase.b += (e.beta - tiltBase.b) * 0.015;
  tiltBase.g += (e.gamma - tiltBase.g) * 0.015;
  tiltWant.a = Math.max(-0.22, Math.min(0.22, (e.gamma - tiltBase.g) * -0.012));
  tiltWant.p = Math.max(-0.12, Math.min(0.12, (e.beta - tiltBase.b) * -0.008));
}
type OrientPermission = { requestPermission?: () => Promise<'granted' | 'denied'> };
/** Whether turning on tilt needs a tap first (iOS asks for motion access). */
export const tiltNeedsTap = typeof DeviceOrientationEvent !== 'undefined' && typeof (DeviceOrientationEvent as unknown as OrientPermission).requestPermission === 'function';
/** Start following the phone's tilt; on iOS call it from a tap. Resolves to whether tilt is on. */
export async function enableTilt(): Promise<boolean> {
  if (tiltOn || typeof DeviceOrientationEvent === 'undefined') return tiltOn;
  const ask = (DeviceOrientationEvent as unknown as OrientPermission).requestPermission;
  if (ask && (await ask().catch(() => 'denied')) !== 'granted') return false;
  window.addEventListener('deviceorientation', onOrient);
  tiltOn = true;
  return true;
}

function disposeTree(g: THREE.Object3D) {
  g.traverse((o) => {
    const geo = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (geo) geo.dispose();
    // An instanced mesh holds its per-instance matrices on the GPU as well.
    if (o instanceof THREE.InstancedMesh) o.dispose();
  });
  g.clear();
}

/** A soft round sprite, white in the middle. */
function glowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d')!;
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/** The bench under the device: a pool of cool light with a faint grid, darkest right under the case. */
function floorTexture(caseL: number, caseW: number, sizeMm: number): THREE.CanvasTexture {
  const n = 1024, c = document.createElement('canvas');
  c.width = c.height = n;
  const x = c.getContext('2d')!, k = n / sizeMm;
  const pool = x.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  pool.addColorStop(0, 'rgba(86,150,190,0.40)');
  pool.addColorStop(0.3, 'rgba(46,88,120,0.13)');
  pool.addColorStop(0.7, 'rgba(20,40,60,0.03)');
  pool.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = pool;
  x.fillRect(0, 0, n, n);
  // Grid, 10 mm, kept only where the pool is lit.
  x.globalCompositeOperation = 'source-atop';
  x.strokeStyle = 'rgba(150,205,240,0.16)';
  x.lineWidth = 1;
  x.beginPath();
  for (let mm = -sizeMm / 2; mm <= sizeMm / 2; mm += 10) {
    const p = Math.round(n / 2 + mm * k) + 0.5;
    x.moveTo(p, 0); x.lineTo(p, n); x.moveTo(0, p); x.lineTo(n, p);
  }
  x.stroke();
  const fade = x.createRadialGradient(n / 2, n / 2, n * 0.12, n / 2, n / 2, n * 0.42);
  fade.addColorStop(0, 'rgba(0,0,0,0)');
  fade.addColorStop(1, 'rgba(0,0,0,1)');
  x.globalCompositeOperation = 'destination-out';
  x.fillStyle = fade;
  x.fillRect(0, 0, n, n);
  // Contact shadow.
  x.globalCompositeOperation = 'source-over';
  x.filter = 'blur(22px)';
  x.fillStyle = 'rgba(0,2,5,0.86)';
  const w = caseL * k * 1.04, h = caseW * k * 1.06;
  x.fillRect(n / 2 - w / 2, n / 2 - h / 2, w, h);
  x.filter = 'blur(7px)';
  x.fillStyle = 'rgba(0,1,3,0.8)';
  x.fillRect(n / 2 - (caseL * k) / 2, n / 2 - (caseW * k) / 2, caseL * k, caseW * k);
  x.filter = 'none';
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function mulberry(seed: number) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const DESIGNATOR: Record<string, string> = { chip: 'U', regulator: 'U', battery: 'BT', connector: 'J' };

// -------------------------------------------------------------------- scene

const lineWork = new THREE.LineBasicMaterial({ color: 0xf2f8ff, transparent: true, opacity: 0.9 });
/** Outline every mesh in a group with crisp edges (blueprint look). */
function inkEdges(group: THREE.Object3D) {
  if (!BLUEPRINT) return;
  const meshes: THREE.Mesh[] = [];
  group.traverse((o) => { if ((o as THREE.Mesh).isMesh && !(o as THREE.InstancedMesh).isInstancedMesh) meshes.push(o as THREE.Mesh); });
  for (const m of meshes) {
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 30), lineWork);
    e.position.copy(m.position); e.rotation.copy(m.rotation); e.scale.copy(m.scale);
    m.parent!.add(e);
    const mat = m.material as THREE.MeshStandardMaterial;
    if (mat && 'color' in mat && !mat.transparent) { m.material = BLUEPRINT_FILL; }
  }
}
const BLUEPRINT_FILL = new THREE.MeshStandardMaterial({ color: 0x1d5a9a, roughness: 0.9, metalness: 0 });

export function DeviceScene() {
  const host = useRef<HTMLDivElement>(null);
  const legendLo = useRef<HTMLSpanElement>(null);
  const legendHi = useRef<HTMLSpanElement>(null);
  const legendNote = useRef<HTMLSpanElement>(null);
  const lens = useDevice((s) => s.lens);
  const hoverRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const lensRef = useRef<Lens>(lens);
  lensRef.current = lens;

  useEffect(() => {
    const el = host.current!;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(isPhone() ? 1.5 : 2, window.devicePixelRatio));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
    el.prepend(renderer.domElement);
    sceneCapture.canvas = renderer.domElement;
    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const envTarget = pmrem.fromScene(room, 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.45;
    room.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 1, 1, 2000);
    const target = new THREE.Vector3(0, CAMERA_TARGET_Y_MM, 0);
    // The resting view, where the opening move ends.
    const REST = REST_VIEW;
    let camAzShown = NaN, camPolShown = NaN;
    const rootStyle = document.documentElement.style;
    /** The directed camera's pose; fit is the framing's share of the pose's distance (frameDevice). */
    const cam = { az: REST.az, polar: REST.polar, dist: REST.dist, fit: 1 };
    const placeCamera = () => {
      const r = cam.dist * cam.fit, sp = Math.sin(cam.polar);
      camera.position.set(target.x + r * sp * Math.sin(cam.az), target.y + r * Math.cos(cam.polar), target.z + r * sp * Math.cos(cam.az));
      camera.lookAt(target);
    };
    placeCamera();
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(target);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 60;
    controls.maxDistance = 420;
    controls.maxPolarAngle = Math.PI * 0.49;
    /** Until the person touches the scene the camera is ours: one opening move, then it holds still. */
    let directed = true;
    /** Where the directed camera looks and how close (1 = the whole board), eased toward focusWant each frame. */
    const focusWant = { x: 0, z: 0, zoom: 1 }, focusNow = { x: 0, z: 0, zoom: 1 };
    const focusPt = new THREE.Vector3();
    /** Lead the eye: ease the camera onto a part, trace or 'at:x,y' spot (null: back to the whole board). Directed camera only. */
    const focusOn = (what: string | null, zoom = 1.8) => {
      if (!what || !anchorPoint(d, what, focusPt)) { focusWant.x = 0; focusWant.z = 0; focusWant.zoom = 1; return; }
      focusWant.x = focusPt.x - d.board.lengthMm / 2; focusWant.z = -(focusPt.y - d.board.widthMm / 2); focusWant.zoom = zoom;
    };
    if (import.meta.env.DEV) (window as unknown as { __focus: typeof focusOn }).__focus = focusOn;

    scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x0a0c10, 0.35));
    const key = new THREE.DirectionalLight(0xffffff, 1.25);
    key.position.set(-70, 170, 80);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -75; key.shadow.camera.right = 75; key.shadow.camera.top = 60; key.shadow.camera.bottom = -60;
    key.shadow.camera.near = 60; key.shadow.camera.far = 320;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.25;
    key.shadow.radius = 5;
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x6fc4ee, 0.9);
    rim.position.set(120, 50, -140);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(0x8fa8ff, 0.2);
    fill.position.set(60, 40, 160);
    scene.add(fill);

    let d = deviceStore.get().device;
    /** The board's size share the camera was last scaled for (caseSizeShare). */
    let sizeShown = 1;
    /** Scale what depends on the board's size: orbit limits, the far plane (a phone's fit pushes the camera back further)
     *  and the key light's shadow box, so a big board keeps its shadows to the edges. */
    const sizeCamera = (size: number) => {
      sizeShown = size;
      controls.minDistance = 60 * Math.min(1, size); controls.maxDistance = 420 * Math.max(1, size) * 1.3;
      camera.far = 2000 * Math.max(1, size * 1.5); camera.updateProjectionMatrix();
      const k = Math.max(1, size);
      key.shadow.camera.left = -75 * k; key.shadow.camera.right = 75 * k; key.shadow.camera.top = 60 * k; key.shadow.camera.bottom = -60 * k; key.shadow.camera.far = 320 * k;
      key.shadow.camera.updateProjectionMatrix();
    };
    sizeCamera(caseSizeShare(d));
    placeCamera();

    // The bench under the device.
    const FLOOR_MM = 520;
    const floorMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_MM, FLOOR_MM), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = CASE_Y0 - 0.6;
    floor.renderOrder = -2;
    scene.add(floor);
    floor.visible = !BLUEPRINT && !POP;
    function buildFloor() {
      floorMat.map?.dispose();
      floorMat.map = floorTexture(d.board.lengthMm + 2 * d.caseMarginMm, d.board.widthMm + 2 * d.caseMarginMm, FLOOR_MM);
      floorMat.needsUpdate = true;
    }

    // ---------------------------------------------------------------- board
    const texCanvas = document.createElement('canvas');
    const baseCanvas = document.createElement('canvas');
    const silkCanvas = document.createElement('canvas');
    /** The trace the hand is rerouting, drawn brighter ('pour' for the pour's edge under the pointer or in the hand). */
    let heldTrace: string | null = null;
    /** Traces wired to the part under the pointer, as ',id,id,': they light up with it, so you see what a change there touches. */
    let linked = '';
    const lit = (id: string) => id === heldTrace || linked.includes(`,${id},`);
    const copperCanvas = document.createElement('canvas');
    const fieldCanvas = document.createElement('canvas');
    const currentCanvas = document.createElement('canvas');
    const texCtx = texCanvas.getContext('2d')!;
    const fieldCtx = fieldCanvas.getContext('2d')!;
    let fieldImg: ImageData | null = null;
    const texture = new THREE.CanvasTexture(texCanvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    const boardGroup = new THREE.Group();
    scene.add(boardGroup);
    let top: THREE.Mesh, skirt: THREE.Mesh, outline: THREE.LineLoop;
    /** The flat board's edge, dashed, shown under a bend so the eye reads the bend as drawn larger than life. */
    let ghost: THREE.LineLoop | null = null;
    const ghostMat = new THREE.LineDashedMaterial({ color: BLUEPRINT ? 0xffffff : 0x182848, dashSize: 1.6, gapSize: 1.2, transparent: true, opacity: 0.55, depthTest: false });
    /** Board nodes around the edge, as indices into the field grid. */
    let perimeter: Array<[number, number]> = [];
    /** The deflection as drawn, mm (already exaggerated), per field node. */
    let shown = new Float32Array(0);
    let shownNx = 1, shownNy = 1;
    // The texture also lights the board a little, so the data glows in the dark.
    const topMat = new THREE.MeshPhysicalMaterial({ map: texture, emissiveMap: texture, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.55, metalness: 0.0, clearcoat: 0.6, clearcoatRoughness: 0.22, envMapIntensity: 0.3 });
    const bottomMat = new THREE.MeshStandardMaterial({ color: 0x0b1a16, roughness: 0.7, side: THREE.BackSide, shadowSide: THREE.DoubleSide });
    const skirtMat = new THREE.MeshStandardMaterial({ color: 0x6f6a3c, roughness: 0.75, side: THREE.DoubleSide });
    const outlineMat = new THREE.LineBasicMaterial({ color: BLUEPRINT ? 0xffffff : 0x9fd8c4, transparent: true, opacity: BLUEPRINT ? 0.95 : 0.35 });

    function buildBoard() {
      disposeTree(boardGroup);
      const L = d.board.lengthMm, W = d.board.widthMm, th = d.board.thicknessMm;
      const fields = deviceStore.sim.fields().board;
      const nx = fields.nx, ny = fields.ny;
      const geo = new THREE.PlaneGeometry(L, W, nx - 1, ny - 1);
      geo.rotateX(-Math.PI / 2);
      top = new THREE.Mesh(geo, topMat);
      top.position.y = th / 2;
      top.receiveShadow = true;
      const bottom = new THREE.Mesh(geo, bottomMat);
      bottom.position.y = -th / 2;
      bottom.castShadow = true;
      // The board's cut edge and its outline follow the bend.
      perimeter = [];
      for (let i = 0; i < nx; i++) perimeter.push([i, 0]);
      for (let j = 1; j < ny; j++) perimeter.push([nx - 1, j]);
      for (let i = nx - 2; i >= 0; i--) perimeter.push([i, ny - 1]);
      for (let j = ny - 2; j >= 1; j--) perimeter.push([0, j]);
      const n = perimeter.length, sp = new Float32Array(n * 6), op = new Float32Array(n * 3), idx: number[] = [];
      for (let k = 0; k < n; k++) {
        const [i, j] = perimeter[k], x = (i / (nx - 1)) * L - L / 2, z = W / 2 - (j / (ny - 1)) * W;
        sp.set([x, th / 2, z, x, -th / 2, z], k * 6);
        op.set([x, th / 2 + 0.02, z], k * 3);
        const a = k * 2, b = ((k + 1) % n) * 2;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
      sg.setIndex(idx);
      sg.computeVertexNormals();
      skirt = new THREE.Mesh(sg, skirtMat);
      const og = new THREE.BufferGeometry();
      og.setAttribute('position', new THREE.BufferAttribute(op, 3));
      outline = new THREE.LineLoop(og, outlineMat);
      ghost = new THREE.LineLoop(og.clone(), ghostMat);
      ghost.computeLineDistances();
      ghost.visible = false;
      ghost.renderOrder = 5;
      boardGroup.add(top, bottom, skirt, outline, ghost);
      shown = new Float32Array(nx * ny);
      shownNx = nx; shownNy = ny;
      bentFlat = false;
      for (const c of [texCanvas, baseCanvas, silkCanvas, copperCanvas]) { const k = texPerMm(d.board); c.width = Math.round(L * k); c.height = Math.round(W * k); }
      // A canvas that changed size needs a new GPU texture, or the old one's pixels show through.
      texture.dispose();
      fieldCanvas.width = nx;
      fieldCanvas.height = ny;
      fieldImg = fieldCtx.createImageData(nx, ny);
      buildParts();
      buildCase();
      buildFloor();
    }

    /** The drawn deflection at a point on the board, mm, by bilinear lookup. */
    function shownAt(xMm: number, yMm: number): number {
      const fx = clamp01(xMm / d.board.lengthMm) * (shownNx - 1), fy = clamp01(yMm / d.board.widthMm) * (shownNy - 1);
      const i = Math.min(shownNx - 2, Math.floor(fx)), j = Math.min(shownNy - 2, Math.floor(fy)), u = fx - i, v = fy - j, k = j * shownNx + i;
      return (shown[k] * (1 - u) + shown[k + 1] * u) * (1 - v) + (shown[k + shownNx] * (1 - u) + shown[k + shownNx + 1] * u) * v;
    }

    // ---------------------------------------------------------------- parts
    const partsGroup = new THREE.Group();
    scene.add(partsGroup);
    /** Everything that sits on the board and so rides its bend: where it stands (mm) and its height when flat. */
    type Rider = { o: THREE.Object3D; xMm: number; yMm: number; y0: number };
    let riders: Rider[] = [];
    const M = {
      steel: new THREE.MeshStandardMaterial({ color: 0xd4d9e0, metalness: 1, roughness: 0.22 }),
      steelDark: new THREE.MeshStandardMaterial({ color: 0x8a929c, metalness: 1, roughness: 0.38 }),
      shell: new THREE.MeshStandardMaterial({ color: 0xbfc6cf, metalness: 1, roughness: 0.3 }),
      port: new THREE.MeshStandardMaterial({ color: 0x090a0c, roughness: 0.6 }),
      pack: new THREE.MeshPhysicalMaterial({ color: 0x121419, roughness: 0.42, metalness: 0.1, clearcoat: 0.55, clearcoatRoughness: 0.3 }),
      solid: new THREE.MeshPhysicalMaterial({ color: 0x1b222b, roughness: 0.38, metalness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.25, sheen: 0.4, sheenColor: new THREE.Color(0x6fc4ea) }),
      solidEdge: new THREE.LineBasicMaterial({ color: 0x8fdcff, transparent: true, opacity: 0.55 }),
      mark: new THREE.MeshStandardMaterial({ color: 0x3b4048, roughness: 0.5 }),
      pin: new THREE.MeshStandardMaterial({ color: 0xcfd5dc, metalness: 1, roughness: 0.28 }),
      holder: new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.55 }),
      screw: new THREE.MeshStandardMaterial({ color: 0xaeb6bf, metalness: 1, roughness: 0.3 }),
      slot: new THREE.MeshStandardMaterial({ color: 0x1a1d22, metalness: 0.6, roughness: 0.5 }),
    };
    /** What part_solids draws for the board's parts, worked out again only when the parts, the copper or the board's
     *  size (a USB's mouth goes to the nearest edge) change. */
    let shapesFor: { parts: Device['parts']; art: string | undefined; lengthMm: number; widthMm: number; shapes: ReturnType<typeof partShapes> } | null = null;
    const drawnShapes = () => {
      const { lengthMm, widthMm } = d.board;
      if (shapesFor?.parts !== d.parts || shapesFor.art !== d.art || shapesFor.lengthMm !== lengthMm || shapesFor.widthMm !== widthMm) shapesFor = { parts: d.parts, art: d.art, lengthMm, widthMm, shapes: partShapes(d, boardArt(d.art)) };
      return shapesFor.shapes;
    };
    function buildParts() {
      disposeTree(partsGroup);
      riders = [];
      const L = d.board.lengthMm, W = d.board.widthMm, t = d.board.thicknessMm / 2;
      const shadowed = (m: THREE.Mesh) => { m.castShadow = true; m.receiveShadow = true; return m; };
      const shapes = drawnShapes();
      for (const p of d.parts) {
        const shape = shapes.get(p.id)!, g = new THREE.Group(), h = shape.heightMm, b = shape.body;
        const bw = b.x1 - b.x0, bd = b.y1 - b.y0, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
        if (p.kind === 'battery') {
          const r = p.wMm / 2;
          const clip = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(r + 0.9, r + 0.9, h * 0.45, 64), M.holder));
          clip.position.y = -h / 2 + h * 0.225;
          const cell = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(r, r, h * 0.82, 64), M.steel));
          cell.position.y = -h / 2 + h * 0.5;
          const cap = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.86, r * 0.9, h * 0.12, 64), M.steelDark));
          cap.position.y = h / 2 - h * 0.06;
          g.add(clip, cell, cap);
        } else if (p.kind === 'mesh') {
          // A solid the person brought: drawn in the bench's own style, satin body with lit edges.
          const geom = meshRegistry.get(p.id);
          if (geom) {
            const body = shadowed(new THREE.Mesh(geom, M.solid));
            const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geom, 28), M.solidEdge);
            g.add(body, edges);
          } else g.add(shadowed(new THREE.Mesh(new THREE.BoxGeometry(p.wMm, h, p.dMm), M.solid)));
        } else if (p.kind === 'connector') {
          const shell = shadowed(new THREE.Mesh(new THREE.BoxGeometry(bw, h, bd), M.shell));
          // The opening faces the board's nearest edge.
          const edge = mouthEdge(b, d), facesEnd = edge === 'xMin' || edge === 'xMax';
          const mouth = new THREE.Mesh(new THREE.BoxGeometry(facesEnd ? 0.3 : bw * 0.78, h * 0.55, facesEnd ? bd * 0.78 : 0.3), M.port);
          if (facesEnd) mouth.position.x = (edge === 'xMax' ? 1 : -1) * (bw / 2 + 0.02);
          else mouth.position.z = (edge === 'yMin' ? 1 : -1) * (bd / 2 + 0.02);
          g.add(shell, mouth);
        } else {
          const body = shadowed(new THREE.Mesh(new THREE.BoxGeometry(bw, h, bd), M.pack));
          g.add(body);
          if (shape.look !== 'two_ended' && Math.min(bw, bd) > 1.6) {
            const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.06, 20), M.mark);
            dot.position.set(-bw / 2 + 0.8, h / 2 + 0.03, bd / 2 - 0.8);
            g.add(dot);
          }
          // Its leads on their pads, or a two-ended part's metal caps.
          if (shape.leads.length) {
            const leads = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), M.pin, shape.leads.length);
            const m4 = new THREE.Matrix4(), at = new THREE.Vector3(), size = new THREE.Vector3(), turn = new THREE.Quaternion();
            shape.leads.forEach((l, i) => {
              at.set((l.x0 + l.x1) / 2 - cx, -h / 2 + l.heightMm / 2, -((l.y0 + l.y1) / 2 - cy));
              size.set(l.x1 - l.x0, l.heightMm, l.y1 - l.y0);
              leads.setMatrixAt(i, m4.compose(at, turn, size));
            });
            g.add(leads);
          }
        }
        // A part on the underside hangs below the board, mirrored top to bottom (the riders below set its tilt).
        const y0 = p.underside ? -(t + h / 2) : t + h / 2;
        if (p.underside) g.scale.y = -1;
        g.position.set(cx - L / 2, y0, -(cy - W / 2));
        g.traverse((o) => { o.userData.partId = p.id; });
        partsGroup.add(g);
        riders.push({ o: g, xMm: cx, yMm: cy, y0 });
      }
      // Screw heads, as wide as the room round each lets them be; a guessed screw (no hole in the board) has none.
      const heads = screwHeadsMm(d, shapes);
      d.screws.forEach((s, i) => {
        const r = heads[i];
        if (r === null) return;
        const g = new THREE.Group(), yc = t + SCREW_HEAD.heightMm / 2;
        const head = new THREE.Mesh(new THREE.CylinderGeometry(r * SCREW_HEAD.topShare, r, SCREW_HEAD.heightMm, 32), M.screw);
        head.castShadow = true;
        const slot = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.41, r * 0.41, 0.1, 6), M.slot);
        slot.position.y = SCREW_HEAD.heightMm / 2;
        g.add(head, slot);
        g.position.set(s.xMm - L / 2, yc, -(s.yMm - W / 2));
        partsGroup.add(g);
        riders.push({ o: g, xMm: s.xMm, yMm: s.yMm, y0: yc });
      });
      inkEdges(partsGroup);
      paintBase();
      bentFlat = false;
    }

    // ---------------------------------------------------------- press marker
    const pressGroup = new THREE.Group();
    pressGroup.visible = false;
    scene.add(pressGroup);
    const pressMat = new THREE.MeshBasicMaterial({ color: 0xead8ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const pulseMat = pressMat.clone();
    const flat = (g: THREE.BufferGeometry) => { g.rotateX(-Math.PI / 2); return g; };
    const pressRing = new THREE.Mesh(flat(new THREE.RingGeometry(2.6, 2.95, 48)), pressMat);
    const pressPulse = new THREE.Mesh(flat(new THREE.RingGeometry(2.8, 3.0, 48)), pulseMat);
    const arrow = new THREE.Group();
    const arrowTip = new THREE.Mesh(new THREE.ConeGeometry(1.3, 3.2, 24), pressMat);
    arrowTip.rotation.x = Math.PI;
    arrowTip.position.y = 1.6;
    const arrowStem = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 7, 12), pressMat);
    arrowStem.position.y = 6.6;
    arrow.add(arrowTip, arrowStem);
    pressGroup.add(pressRing, pressPulse, arrow);

    // A USB cable's plug: slides into the connector when a cable is what pushes the board, and back out when unplugged.
    const plug = new THREE.Group();
    plug.visible = false;
    // The metal shell reaches from the connector's mouth out through the case's port hole; the molded body stays outside.
    const SHELL_MM = 6.5;
    const plugShell = new THREE.Mesh(new THREE.BoxGeometry(SHELL_MM, 2.2, 6.6), new THREE.MeshStandardMaterial({ color: 0xc9ced6, metalness: 0.9, roughness: 0.3 }));
    plugShell.position.x = SHELL_MM / 2;
    const plugBody = new THREE.Mesh(new THREE.BoxGeometry(14, 5.2, 9.4), new THREE.MeshStandardMaterial({ color: 0x20242b, roughness: 0.55 }));
    plugBody.position.x = SHELL_MM + 7;
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, 26, 20), new THREE.MeshStandardMaterial({ color: 0x20242b, roughness: 0.6 }));
    cable.rotation.z = Math.PI / 2;
    cable.position.x = SHELL_MM + 14 + 13;
    plug.add(plugShell, plugBody, cable);
    scene.add(plug);
    let plugIn = 0;

    // ----------------------------------------------------------------- case
    const caseGroup = new THREE.Group();
    scene.add(caseGroup);
    /** The case can fade away and back (the video opens on the bare board): 1 = drawn as usual. */
    const caseFade = { want: deviceStore.get().caseShown ? 1 : 0, now: 1 };
    let caseBase: Array<{ m: THREE.Material; opacity: number; transparent: boolean }> | null = null;
    const fadeCase = () => {
      const k = calm ? 1 : 0.06;
      if (Math.abs(caseFade.want - caseFade.now) < 1e-3 && caseBase === null) return;
      caseFade.now += (caseFade.want - caseFade.now) * k;
      if (Math.abs(caseFade.want - caseFade.now) < 1e-3) caseFade.now = caseFade.want;
      caseBase ??= [caseWall, caseLid, caseLine, caseOutlineLine, slatMat, trayMat, shellOutsideMat, shellInsideMat, shellCutMat, shellShadowMat].map((m) => ({ m, opacity: m.opacity, transparent: m.transparent }));
      for (const b of caseBase) {
        const t = b.transparent || caseFade.now < 0.999;
        if (b.m.transparent !== t) { b.m.transparent = t; b.m.needsUpdate = true; }
        b.m.opacity = b.opacity * caseFade.now;
      }
      for (const o of caseGroup.children) if (o.type !== 'Mesh' || !(o as THREE.Mesh).geometry.type.startsWith('Cylinder')) o.visible = caseFade.now > 0.01 || !!o.userData.vent || !!o.userData.fan;
      shellGroup.visible = caseFade.now > 0.01;
      if (caseFade.now === 1 && caseFade.want === 1) caseBase = null;
    };
    /** The antenna's efficiency with the copper as it is now, kept per antenna and pour (the pour solve is ~100 ms). */
    let effKey = '', effVal: number | null = null;
    const effNow = () => { const k = JSON.stringify([d.antenna, d.antennaPour]); if (k !== effKey) { effKey = k; effVal = antennaEfficiency(d); } return effVal; };
    if (import.meta.env.DEV) (window as unknown as { __pourReport: () => ReturnType<typeof pourReport> }).__pourReport = () => pourReport(deviceStore.get().device);
    if (import.meta.env.DEV) (window as unknown as { __pour: (gapMm: number | null) => void }).__pour = (gapMm) => deviceStore.update((x) => ({ ...x, antennaPour: gapMm === null ? null : { gapMm } }));
    // The pour's cost as numbers (shiftMHz, bandwidthMHz and efficiency as [without, with], efficiency a 0-1 share).
    if (import.meta.env.DEV) (window as unknown as { __caseShown: (v: number) => void }).__caseShown = (v: number) => { caseFade.want = Math.min(1, Math.max(0, v)); if (calm) fadeCase(); };

    /** The case's walls: frosted plastic with some body, so the case reads as a box while the board still shows through. */
    const caseWall = new THREE.MeshPhysicalMaterial({ color: 0xdfe7ef, transparent: true, opacity: 0.34, roughness: 0.42, metalness: 0, clearcoat: 0.5, clearcoatRoughness: 0.3, side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 1.2 });
    /** The lid: the same plastic, thinner and clearer, since the heat and airflow are read through it. */
    const caseLid = new THREE.MeshPhysicalMaterial({ color: 0xe8eef4, transparent: true, opacity: 0.13, roughness: 0.3, metalness: 0, clearcoat: 0.7, clearcoatRoughness: 0.2, side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 1.4 });
    const caseLine = new THREE.LineBasicMaterial({ color: BLUEPRINT ? 0xf2f8ff : POP ? 0x16224d : 0x86cdea, transparent: true, opacity: BLUEPRINT ? 0.85 : POP ? 0.9 : 0.42 });
    /** A case's outline and its openings' rims (case_outline.ts), CASE_OUTLINE_PX wide in caseLine's color. */
    const caseOutlineLine = caseOutlineMaterial(caseLine.color, caseLine.opacity, CASE_OUTLINE_PX);
    const slatMat = new THREE.MeshStandardMaterial({ color: 0x4a5866, metalness: 0.9, roughness: 0.35 });
    /** A fan's dark gray plastic: the frame a little flatter than the rotor, so the blades read against it. */
    const fanMat = new THREE.MeshStandardMaterial({ color: 0x2b3036, roughness: 0.7, metalness: 0.05 });
    const fanRotorMat = new THREE.MeshStandardMaterial({ color: 0x5a636e, roughness: 0.5, metalness: 0.08 });
    const fanArrowMat = new THREE.MeshStandardMaterial({ color: 0x3aa8ff, emissive: 0x0d3a66, roughness: 0.4 });
    const trayMat = new THREE.MeshStandardMaterial({ color: 0x12161c, roughness: 0.62, metalness: 0.2 });
    /** The person's own case, drawn as a real enclosure (case_faces.ts): its outside skin almost clear, so the board keeps
     *  its color through the near walls and the lid; */
    const shellOutsideMat = new THREE.MeshPhysicalMaterial({ color: 0xeef3f8, transparent: true, opacity: 0.07, roughness: 0.25, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.2, depthWrite: false, envMapIntensity: 0.8 });
    /** its inside skin (the far walls and the floor, seen from inside) in a light plastic, behind the board and its
     *  shadow; drawn before the airflow streaks, which run in front of it; */
    const shellInsideMat = new THREE.MeshStandardMaterial({ color: 0xe9edf1, transparent: true, opacity: 0.55, roughness: 0.7, metalness: 0, depthWrite: false, envMapIntensity: 0.7 });
    /** and the faces cut through its walls at the openings solid, so the walls' thickness shows. */
    const shellCutMat = new THREE.MeshStandardMaterial({ color: 0xf2f4f6, roughness: 0.6, metalness: 0, side: THREE.DoubleSide });
    /** The case's soft shadow on the bench (contactShadowTexture). */
    const shellShadowMat = new THREE.MeshBasicMaterial({ color: 0x0b1530, transparent: true, opacity: CONTACT_SHADOW_OPACITY, depthWrite: false, toneMapped: false });
    /** Draws nothing: the vents' pick boxes. */
    const ventHitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
    /**
     * A fan at a wall or an edge: its frame and rotor (fan_geometry.ts), and an arrow the way it blows (hidden in the
     * Device view). nearFace is where the frame's face toward the board stands, scene mm; normal is the scene axis the fan
     * faces along and outSign the way out to the room along it, which the frame takes up FAN_FRAME_DEPTH_MM deep. The
     * arrow sits just inside the near face for a fan blowing in, past the far face for one blowing out. Each piece goes
     * straight into caseGroup, so the starter box's arrow (vent given) stays a tap target for its vent.
     */
    const drawFan = (fan: Fan, nearFace: { x: number; z: number }, yc: number, normal: 'x' | 'z', outSign: number, mostMm: number, vent?: 'inlet' | 'outlet') => {
      const sizeMm = Math.min(fan.sizeMm, mostMm);
      const alongX = normal === 'x';
      const along = (mm: number) => ({ x: nearFace.x + (alongX ? outSign * mm : 0), z: nearFace.z + (alongX ? 0 : outSign * mm) });
      const middle = along(FAN_FRAME_DEPTH_MM / 2);
      // Fan-local z runs along the fan's axis, its struts on the back (z < 0), turned to face the board.
      const turn = alongX ? (outSign * Math.PI) / 2 : outSign > 0 ? 0 : Math.PI;
      const frame = new THREE.Mesh(fanFrameGeometry(sizeMm), fanMat), rotor = new THREE.Mesh(fanRotorGeometry(sizeMm), fanRotorMat);
      for (const piece of [frame, rotor]) {
        piece.position.set(middle.x, yc, middle.z);
        piece.rotation.y = turn;
        piece.userData.fan = true;
        caseGroup.add(piece);
      }
      const inward = fan.blows === 'in' ? -outSign : outSign;
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(2.6, 6, 18), fanArrowMat);
      if (alongX) arrow.rotation.z = inward > 0 ? -Math.PI / 2 : Math.PI / 2;
      else arrow.rotation.x = inward > 0 ? Math.PI / 2 : -Math.PI / 2;
      const arrowAt = along(fan.blows === 'in' ? -3 : FAN_FRAME_DEPTH_MM + 5);
      arrow.position.set(arrowAt.x, yc, arrowAt.z);
      if (vent) arrow.userData.vent = vent;
      else arrow.userData.fan = true;
      arrow.userData.fanArrow = true;
      caseGroup.add(arrow);
    };
    /** The fan outside the starter box, where outsideFanPlace stands it. */
    const drawFanOutsideTheBox = () => {
      const place = outsideFanPlace(d);
      if (place) drawFan(d.fan!, place.nearFace, place.yc, place.normal, place.outSign, place.sizeMm);
    };
    /** The person's own case: its shape sitting on the bench's floor round the board. Built only when the case changes,
     *  since a printed case's edges take a while to find and the bench's walls rebuild on every part move. */
    const shellGroup = new THREE.Group();
    scene.add(shellGroup);
    function buildShell() {
      // Everything in this group is its own copy; the shape itself is the registry's, kept for the scene file.
      disposeTree(shellGroup);
      const shape = surroundingsOf(d) === 'own_case' && d.enclosure ? meshRegistry.get(d.enclosure.meshId) : undefined;
      if (!shape) return;
      shape.computeBoundingBox();
      // The case stands where the air solve reads the board in it: on its standoffs, or at its assumed seat.
      shellGroup.position.y = -caseBottomBelowBoardMm(d) - shape.boundingBox!.min.y;
      const { outside, inside, cut } = caseFaces(shape);
      const meshOf = (corners: Float32Array, material: THREE.Material, renderOrder: number) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, material);
        m.renderOrder = renderOrder;
        m.receiveShadow = true;
        return m;
      };
      // The inside skin goes first, as a backdrop the streaks and field draw over; the outside skin after them.
      const insideMesh = meshOf(inside, shellInsideMat, 1), outsideMesh = meshOf(outside, shellOutsideMat, 4), cutMesh = meshOf(cut, shellCutMat, 0);
      cutMesh.castShadow = true;
      // The case's shadow on the bench, just over the case's foot.
      const box = shape.boundingBox!;
      const contact = contactShadowTexture(box.max.x - box.min.x, box.max.z - box.min.z, box.max.y - box.min.y);
      shellShadowMat.alphaMap?.dispose();
      shellShadowMat.alphaMap = contact.texture;
      shellShadowMat.needsUpdate = true;
      const shadowGeometry = new THREE.PlaneGeometry(contact.span.l, contact.span.w);
      shadowGeometry.rotateX(-Math.PI / 2);
      const shadow = new THREE.Mesh(shadowGeometry, shellShadowMat);
      shadow.position.set((box.min.x + box.max.x) / 2, box.min.y + 0.05, (box.min.z + box.max.z) / 2);
      shadow.renderOrder = -1;
      // The outline where it turns from the camera and the rims of its openings, no inside edges (case_outline.ts), so
      // it reads as one clear case and no edge slices across the board. Only real edges (folds over 25 degrees), so a
      // printed case's facets don't scribble over it.
      const outline = caseOutline(shape, 25), lines = new LineSegmentsGeometry().setPositions(outline.positions);
      lines.setAttribute('faceA', new THREE.InstancedBufferAttribute(outline.faceA, 3));
      lines.setAttribute('faceB', new THREE.InstancedBufferAttribute(outline.faceB, 3));
      lines.setAttribute('rimFacing', new THREE.InstancedBufferAttribute(outline.rimFacing, 3));
      lines.setAttribute('edgeMiddle', new THREE.InstancedBufferAttribute(outline.middle, 3));
      const outlineLines = new LineSegments2(lines, caseOutlineLine);
      outlineLines.renderOrder = 5;
      shellGroup.add(shadow, cutMesh, insideMesh, outsideMesh, outlineLines);
    }
    function buildCase() {
      disposeTree(caseGroup);
      const surr = surroundingsOf(d);
      drawFanOutsideTheBox();
      if (surr === 'open_air') return;
      // The starter box stands at the height the air solve takes for it: the bench's own, or a case it is sized to.
      const L = d.board.lengthMm + 2 * d.caseMarginMm, W = d.board.widthMm + 2 * d.caseMarginMm;
      const y0 = CASE_Y0, h = caseOutsideMm(d).heightMm;
      // The person's own case (drawn by buildShell) stands in for the bench's walls.
      const shellShape = surr === 'own_case' && d.enclosure ? meshRegistry.get(d.enclosure.meshId) : undefined;
      const wall = (w: number, depth: number, x: number, z: number) => {
        const g = new THREE.BoxGeometry(w, h, depth);
        const m = new THREE.Mesh(g, caseWall);
        m.position.set(x, y0 + h / 2, z);
        m.renderOrder = 3;
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(g), caseLine);
        e.position.copy(m.position);
        caseGroup.add(m, e);
      };
      // Long walls, unless the person's own case is drawn.
      if (!shellShape) {
        wall(L, CASE_WALL_MM, 0, -W / 2);
        wall(L, CASE_WALL_MM, 0, W / 2);
        // The lid, resting on the walls.
        const lidG = new THREE.BoxGeometry(L + CASE_WALL_MM, CASE_WALL_MM, W + CASE_WALL_MM);
        const lid = new THREE.Mesh(lidG, caseLid);
        lid.position.set(0, y0 + h + CASE_WALL_MM / 2, 0);
        lid.renderOrder = 4;
        const lidEdges = new THREE.LineSegments(new THREE.EdgesGeometry(lidG), caseLine);
        lidEdges.position.copy(lid.position);
        caseGroup.add(lid, lidEdges);
      }
      // End walls with their vent openings left out, and a port cut where a connector faces the wall (a USB-C hole).
      const endWall = (x: number, vent: Device['inlet']) => {
        const side = Math.sign(x);
        // A connector gets a hole only where it sits at this end of the board, facing the wall.
        const nearEnd = (p: Device['parts'][number]) => (side > 0 ? d.board.lengthMm - (p.xMm + p.wMm) : p.xMm) <= d.caseMarginMm + 2;
        const ports = d.parts.filter((p) => p.kind === 'connector' && Math.sign(p.xMm + p.wMm / 2 - d.board.lengthMm / 2) === side && nearEnd(p))
          // A recessed port: the hole fits a cable plug's molded body (about 10 x 5.5 mm), so the plug reaches the connector.
          .map((p) => { const zc = -(p.yMm + p.dMm / 2 - d.board.widthMm / 2), yc = (p.underside ? -1 : 1) * (d.board.thicknessMm / 2 + p.heightMm / 2), hw = Math.max(p.dMm / 2 + 0.6, 5.3), hh = Math.max(p.heightMm / 2 + 0.5, 3.0);
            return { z0: zc - hw, z1: zc + hw, y0: yc - hh, y1: yc + hh }; });
        const vz = vent ? [-(vent.yMm - d.board.widthMm / 2) - vent.openMm / 2, -(vent.yMm - d.board.widthMm / 2) + vent.openMm / 2] : null;
        // Walk the wall's length between every opening edge; each stretch is solid, a vent, or a port.
        const cuts = [-W / 2, W / 2, ...(vz ?? []), ...ports.flatMap((q) => [q.z0, q.z1])].map((z) => Math.min(W / 2, Math.max(-W / 2, z))).sort((m, n) => m - n);
        const piece = (za: number, zb: number, ya: number, yb: number) => {
          if (zb - za < 0.05 || yb - ya < 0.05) return;
          const g = new THREE.BoxGeometry(CASE_WALL_MM, yb - ya, zb - za);
          const m = new THREE.Mesh(g, caseWall);
          m.position.set(x, (ya + yb) / 2, (za + zb) / 2);
          m.renderOrder = 3;
          const e = new THREE.LineSegments(new THREE.EdgesGeometry(g), caseLine);
          e.position.copy(m.position);
          caseGroup.add(m, e);
        };
        for (let k = 0; k + 1 < cuts.length; k++) {
          const za = cuts[k], zb = cuts[k + 1], zm = (za + zb) / 2;
          if (vz && zm > vz[0] && zm < vz[1]) continue;
          const port = ports.find((q) => zm > q.z0 && zm < q.z1);
          if (!port) { piece(za, zb, y0, y0 + h); continue; }
          piece(za, zb, y0, port.y0);
          piece(za, zb, port.y1, y0 + h);
        }
        if (!vent || !vz) return;
        const wallX = x, ventY0 = y0, ventH = h;
        const zc = (vz[0] + vz[1]) / 2, yc = ventY0 + ventH / 2;
        // An unseen box over the opening, so the vent can be pointed at and tapped.
        const hit = new THREE.Mesh(new THREE.BoxGeometry(5, ventH, vz[1] - vz[0]), ventHitMat);
        hit.position.set(wallX, yc, zc);
        hit.userData.vent = side < 0 ? 'inlet' : 'outlet';
        caseGroup.add(hit);
        // Slats across the opening.
        for (let k = 1; k < 5; k++) {
          const slat = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.7, vent.openMm), slatMat);
          slat.position.set(wallX, ventY0 + (k * ventH) / 5, zc);
          slat.rotation.z = 0.35;
          caseGroup.add(slat);
        }
        const fan = d.fan;
        if (!fan || (fan.onVent === 'inlet') !== (side < 0)) return;
        // The fan over the vent, its near face 4 mm in from the wall's line.
        drawFan(fan, { x: wallX - side * 4, z: zc }, yc, 'x', side, ventH - 1, side < 0 ? 'inlet' : 'outlet');
      };
      // Your own case's openings are in its shape (buildShell): the starter box's vents are not drawn on it, and its fan
      // is drawn on its own opening (drawFanOutsideTheBox).
      if (!shellShape) {
        endWall(-L / 2, d.inlet);
        endWall(L / 2, d.outlet);
      }
      // The person's own case brings its own floor: a second one at the same height would flicker through it.
      if (!shellShape) {
        const floorG = new THREE.PlaneGeometry(L, W);
        floorG.rotateX(-Math.PI / 2);
        const caseFloor = new THREE.Mesh(floorG, trayMat);
        caseFloor.position.y = y0;
        caseFloor.receiveShadow = true;
        caseGroup.add(caseFloor);
      }
      // Standoffs under the screws, from the floor the board is seated over: the bench's, or your own case's floor as
      // the air solve reads it, so they neither sink through it nor float over it.
      const postHeight = standoffHeightMm(d);
      const posts = standoffsMm(d, drawnShapes());
      d.screws.forEach((s, i) => {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(posts[i] * (STANDOFF.topMm / STANDOFF.footMm), posts[i], postHeight, 20), M.holder);
        post.position.set(s.xMm - d.board.lengthMm / 2, -d.board.thicknessMm / 2 - postHeight / 2, -(s.yMm - d.board.widthMm / 2));
        caseGroup.add(post);
      });
    }

    // --------------------------------------------------------------- airflow
    const SEG = TRAIL - 1;
    const trailPos = new Float32Array(PARTICLES * SEG * 6);
    const trailCol = new Float32Array(PARTICLES * SEG * 6);
    const headPos = new Float32Array(PARTICLES * 3);
    const headCol = new Float32Array(PARTICLES * 3);
    /** Where each tracer has been, newest first, board mm. */
    const hx = new Float32Array(PARTICLES * TRAIL), hy = new Float32Array(PARTICLES * TRAIL);
    const pz = new Float32Array(PARTICLES), life = new Float32Array(PARTICLES), age = new Float32Array(PARTICLES);
    /** How bright each trail point is, falling off toward the tail. */
    const tailFade = new Float32Array(TRAIL);
    for (let n = 0; n < TRAIL; n++) tailFade[n] = (1 - n / (TRAIL - 1)) ** 1.6;
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
    trailGeo.setAttribute('color', new THREE.BufferAttribute(trailCol, 3));
    const trailMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const streaks = new THREE.LineSegments(trailGeo, trailMat);
    streaks.frustumCulled = false;
    streaks.renderOrder = 2;
    const headGeo = new THREE.BufferGeometry();
    headGeo.setAttribute('position', new THREE.BufferAttribute(headPos, 3));
    headGeo.setAttribute('color', new THREE.BufferAttribute(headCol, 3));
    const sprite = glowTexture();
    const headMat = new THREE.PointsMaterial({ map: sprite, size: 1.5, sizeAttenuation: true, vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const heads = new THREE.Points(headGeo, headMat);
    heads.frustumCulled = false;
    heads.renderOrder = 2;
    scene.add(streaks, heads);
    const spawn = (k: number, f: DeviceFields['air']) => {
      // Some at the vent the air comes in by (the right one when a fan sends it right to left), the rest anywhere there
      // is air, so the whole case reads.
      let x = 0, y = 0;
      const entry = surroundingsOf(d) === 'starter_box' ? (airEntersRight(d) ? d.outlet : d.inlet) : null;
      if (entry && Math.random() < 0.22) {
        const fromLeft = -d.caseMarginMm + 0.6 + Math.random() * 5;
        x = airEntersRight(d) ? d.board.lengthMm - fromLeft : fromLeft;
        y = entry.yMm + (Math.random() - 0.5) * entry.openMm * 0.94;
      }
      else for (let tries = 0; tries < 6; tries++) {
        const ci = Math.floor(Math.random() * f.nx), cj = Math.floor(Math.random() * f.ny);
        x = f.originMm[0] + (ci + Math.random()) * f.dMm; y = f.originMm[1] + (cj + Math.random()) * f.dMm;
        if (!f.solid[cj * f.nx + ci] && f.speed[cj * f.nx + ci] > 1e-4) break;
      }
      const o = k * TRAIL;
      for (let n = 0; n < TRAIL; n++) { hx[o + n] = x; hy[o + n] = y; }
      pz[k] = d.board.thicknessMm / 2 + 1.4 + Math.random() * 5.5;
      life[k] = 45 + Math.random() * 90;
      age[k] = 0;
    };
    let airReady = false;

    // ------------------------------------------------------------- field near the antenna
    /** The Radio lens's field view (arrows, shells or lines), estimated from the stand-in patch's model. */
    const nearField = createNearFieldView(scene, POP);
    /** How far the shells and the lines reach from the patch's middle, mm: past the board's and the case's near
     *  edges, without swallowing the whole device. */
    const FIELD_REACH_OF_CASE_DIAGONAL = 0.42;
    const fieldReachMm = () => { const c = caseOutsideMm(d); return FIELD_REACH_OF_CASE_DIAGONAL * Math.hypot(c.lengthMm, c.widthMm); };
    /** The patch's middle in the scene, just above the board. */
    const fieldCenter = () => ({ x: d.antenna.xMm + d.antenna.lMm / 2 - d.board.lengthMm / 2, y: d.board.thicknessMm / 2 + 0.4, z: -(d.antenna.yMm + d.antenna.wMm / 2 - d.board.widthMm / 2) });
    /** Whether the view on show reaches up and out past the board (shells, lines), so the camera makes room for it. */
    const fieldNeedsRoom = () => nearField.style !== 'arrows';
    function buildNearField(fGHz: number) {
      nearField.setStyle(deviceStore.get().nearField);
      const a = d.antenna;
      nearField.build({ xMm: a.xMm, yMm: a.yMm, lMm: a.lMm, wMm: a.wMm, fGHz },
        { lengthMm: d.board.lengthMm, widthMm: d.board.widthMm, topY: d.board.thicknessMm / 2 }, fieldReachMm());
    }

    // -------------------------------------------------------------- texture
    /** The bare board: solder mask, routed copper under it, bright pads, the patch. Redrawn only when the layout changes. */
    function paintBase() {
      const W = d.board.widthMm, L = d.board.lengthMm, s = texPerMm(d.board), a = d.antenna;
      const toY = (mm: number) => (W - mm) * s;
      const ctx = baseCanvas.getContext('2d')!;
      const cw = baseCanvas.width, ch = baseCanvas.height;
      const mask = ctx.createLinearGradient(0, 0, cw, ch);
      mask.addColorStop(0, BLUEPRINT ? '#1a5594' : POP ? '#1b2a5c' : '#0c3026');
      mask.addColorStop(1, BLUEPRINT ? '#164a83' : POP ? '#16224d' : '#08221c');
      ctx.fillStyle = mask;
      ctx.fillRect(0, 0, cw, ch);
      // Ground pour under the mask, pulled back from the patch.
      ctx.fillStyle = 'rgba(40,120,92,0.16)';
      ctx.fillRect(1.2 * s, 1.2 * s, cw - 2.4 * s, ch - 2.4 * s);
      const ant = d.hasAntenna !== false;
      ctx.fillStyle = '#0a2a22';
      if (ant) ctx.fillRect((a.xMm - 2.5) * s, toY(a.yMm + a.wMm + 2.5), (a.lMm + 5) * s, (a.wMm + 5) * s);
      // Copper under the mask reads as lighter green.
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#1b5a47';
      const route = (x0: number, y0: number, x1: number, y1: number, k: number, n: number, pitch: number, w: number) => {
        ctx.lineWidth = w * s;
        const off = (k - (n - 1) / 2) * pitch;
        const dx = x1 - x0, dy = y1 - y0, diag = Math.min(Math.abs(dx), Math.abs(dy)) * 0.6;
        const mx = x0 + Math.sign(dx) * (Math.abs(dx) - diag) * 0.5, my = y0 + off;
        ctx.beginPath();
        ctx.moveTo(x0 * s, toY(y0 + off));
        ctx.lineTo(mx * s, toY(my));
        ctx.lineTo((mx + Math.sign(dx) * diag) * s, toY(my + Math.sign(dy) * diag));
        ctx.lineTo((x1 - Math.sign(dx) * 0.01) * s, toY(y1 + off * 0.6));
        ctx.lineTo(x1 * s, toY(y1 + off * 0.6));
        ctx.stroke();
      };
      const byId = (id: string) => d.parts.find((p) => p.id === id);
      const mcu = byId('mcu'), usb = byId('usb');
      const mid = (p: NonNullable<typeof mcu>) => [p.xMm + p.wMm / 2, p.yMm + p.dMm / 2] as const;
      const link = (p: typeof mcu, q: typeof mcu, n: number, pitch: number, w: number) => {
        if (!p || !q) return;
        const [px, py] = mid(p), [qx, qy] = mid(q);
        for (let k = 0; k < n; k++) route(px, py, qx, qy, k, n, pitch, w);
      };
      const art = boardArt(d.art);
      const cu = copperCanvas.getContext('2d')!;
      cu.clearRect(0, 0, copperCanvas.width, copperCanvas.height);
      if (art) { drawPours(ctx, art, s, toY); drawCopper(cu, art, s, toY); }
      else {
        link(mcu, usb, 4, 0.7, 0.25);
        // The named power traces under the mask; the one in the hand glows.
        for (const t of d.traces ?? []) {
          if (t.to === 'antenna') continue;
          const pts = tracePath(d, t);
          if (!pts) continue;
          ctx.strokeStyle = lit(t.id) ? '#7fe0c0' : '#1f6a54';
          ctx.lineWidth = t.wMm * s;
          ctx.beginPath();
          pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, toY(y)) : ctx.moveTo(x * s, toY(y))));
          ctx.stroke();
        }
        // The demo board gets the same light copper ink as an imported one, so its routing reads under the lenses.
        drawCopper(cu, demoArt(d), s, toY);
      }
      // The named power and RF traces sit on top in bright copper with a dark edge, so they read as things to grab.
      cu.lineCap = 'round'; cu.lineJoin = 'round';
      for (const t of d.traces ?? []) {
        const pts = tracePath(d, t);
        if (!pts) continue;
        const line = () => { cu.beginPath(); pts.forEach(([x, y], i) => (i ? cu.lineTo(x * s, toY(y)) : cu.moveTo(x * s, toY(y)))); cu.stroke(); };
        if (lit(t.id)) { cu.strokeStyle = 'rgba(255,255,255,0.9)'; cu.lineWidth = (t.wMm + 1.6) * s; line(); }
        cu.strokeStyle = 'rgba(18,26,51,0.9)'; cu.lineWidth = (t.wMm + 0.8) * s; line();
        cu.strokeStyle = lit(t.id) ? '#ffffff' : '#ffe3bd'; cu.lineWidth = t.wMm * s; line();
      }
      // The feed line from the radio chip to the patch, exposed copper.
      const copper = ctx.createLinearGradient(a.xMm * s, toY(a.yMm + a.wMm), (a.xMm + a.lMm) * s, toY(a.yMm));
      copper.addColorStop(0, '#d79a5e');
      copper.addColorStop(0.35, '#f0c48f');
      copper.addColorStop(0.5, '#c98347');
      copper.addColorStop(0.8, '#e3ab72');
      copper.addColorStop(1, '#b87440');
      // The RF feed into the patch, exposed copper.
      for (const t of ant ? d.traces ?? [] : []) {
        if (t.to !== 'antenna') continue;
        const pts = tracePath(d, t);
        if (!pts) continue;
        ctx.strokeStyle = lit(t.id) ? '#ffd9a8' : '#c98a52';
        ctx.lineWidth = t.wMm * s;
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, toY(y)) : ctx.moveTo(x * s, toY(y))));
        ctx.stroke();
      }
      // Stitching vias, kept off the patch and the parts.
      const rnd = mulberry(7);
      for (let k = 0; k < (art ? 0 : 150); k++) {
        const x = 2 + rnd() * (L - 4), y = 2 + rnd() * (W - 4);
        if (ant && x > a.xMm - 3 && x < a.xMm + a.lMm + 3 && y > a.yMm - 3 && y < a.yMm + a.wMm + 3) continue;
        if (d.parts.some((p) => x > p.xMm - 1.5 && x < p.xMm + p.wMm + 1.5 && y > p.yMm - 1.5 && y < p.yMm + p.dMm + 1.5)) continue;
        ctx.fillStyle = 'rgba(214,170,110,0.75)';
        ctx.beginPath(); ctx.arc(x * s, toY(y), 0.36 * s, 0, 7); ctx.fill();
        ctx.fillStyle = '#06140f';
        ctx.beginPath(); ctx.arc(x * s, toY(y), 0.15 * s, 0, 7); ctx.fill();
      }
      // A ground pour crept up to the patch: copper on the same layer, its edge a set gap from the patch outline.
      const pour = ant ? d.antennaPour : null;
      if (pour) {
        const g = Math.max(0, pour.gapMm), reach = 7;
        const ox = a.xMm - g - reach, oy = a.yMm - g - reach, ow = a.lMm + 2 * (g + reach), oh = a.wMm + 2 * (g + reach);
        ctx.save();
        ctx.beginPath();
        ctx.rect(ox * s, toY(oy + oh), ow * s, oh * s);
        ctx.rect((a.xMm - g) * s, toY(a.yMm + a.wMm + g), (a.lMm + 2 * g) * s, (a.wMm + 2 * g) * s);
        ctx.fillStyle = 'rgba(222,168,104,0.62)';
        ctx.fill('evenodd');
        // The inner edge is a handle: it lights up under the pointer and in the hand.
        ctx.strokeStyle = lit('pour') ? '#ffffff' : '#f6d3a2';
        ctx.lineWidth = (lit('pour') ? 0.4 : 0.18) * s;
        ctx.strokeRect((a.xMm - g) * s, toY(a.yMm + a.wMm + g), (a.lMm + 2 * g) * s, (a.wMm + 2 * g) * s);
        ctx.restore();
      }
      // The patch: bare copper with a soft sheen and a crisp edge.
      const px = a.xMm * s, py = toY(a.yMm + a.wMm), pw = a.lMm * s, ph = a.wMm * s;
      if (ant) {
      ctx.fillStyle = copper;
      ctx.fillRect(px, py, pw, ph);
      ctx.save();
      ctx.beginPath(); ctx.rect(px, py, pw, ph); ctx.clip();
      ctx.globalAlpha = 0.07;
      ctx.strokeStyle = '#fff3e0';
      ctx.lineWidth = hairlinePx(s);
      ctx.beginPath();
      for (let k = -ph; k < pw; k += Math.max(5, SHEEN_STRIDE_MM * s)) { ctx.moveTo(px + k, py + ph); ctx.lineTo(px + k + ph, py); }
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,226,186,0.7)';
      ctx.lineWidth = 0.12 * s;
      ctx.strokeRect(px + 0.06 * s, py + 0.06 * s, pw - 0.12 * s, ph - 0.12 * s);
      }
      // Pads under the parts and rings around the screws.
      ctx.fillStyle = '#d9c6a0';
      const shapes = drawnShapes();
      for (const p of art ? [] : d.parts) {
        if (p.kind === 'battery') { ctx.beginPath(); ctx.arc((p.xMm + p.wMm / 2) * s, toY(p.yMm + p.dMm / 2), (p.wMm / 2 + 1.6) * s, 0, 7); ctx.fillStyle = '#0a241d'; ctx.fill(); ctx.fillStyle = '#d9c6a0'; continue; }
        for (const l of shapes.get(p.id)!.leads) ctx.fillRect(l.x0 * s, toY(l.y1 + 0.07), (l.x1 - l.x0) * s, (l.y1 - l.y0 + 0.14) * s);
      }
      // A hole's plated ring shows just past its screw's head; a guessed screw has no hole, so no ring.
      const heads = screwHeadsMm(d, shapes);
      d.screws.forEach((sc, i) => {
        const r = heads[i];
        if (r === null) return;
        ctx.strokeStyle = '#d2a56a';
        ctx.lineWidth = 0.9 * s;
        ctx.beginPath(); ctx.arc(sc.xMm * s, toY(sc.yMm), (r + 0.7) * s, 0, 7); ctx.stroke();
      });
      // Silkscreen, kept on its own layer so it stays readable over the data.
      const sk = silkCanvas.getContext('2d')!;
      sk.clearRect(0, 0, cw, ch);
      sk.strokeStyle = 'rgba(236,242,246,0.72)';
      sk.fillStyle = 'rgba(236,242,246,0.78)';
      sk.lineWidth = 0.2 * s;
      sk.font = `600 ${1.9 * s}px ui-monospace, "IBM Plex Mono", Menlo, monospace`;
      sk.textBaseline = 'bottom';
      const count: Record<string, number> = {};
      for (const p of d.parts) {
        const tag = DESIGNATOR[p.kind] ?? 'U';
        count[tag] = (count[tag] ?? 0) + 1;
        const x = (p.xMm - 0.9) * s, y = toY(p.yMm + p.dMm + 0.9), w = (p.wMm + 1.8) * s, h = (p.dMm + 1.8) * s, c = 1.2 * s;
        if (p.kind === 'battery') { sk.beginPath(); sk.arc((p.xMm + p.wMm / 2) * s, toY(p.yMm + p.dMm / 2), (p.wMm / 2 + 2.2) * s, 0, 7); sk.stroke(); }
        else {
          // Corner ticks.
          sk.beginPath();
          for (const [ax, ay, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]] as const) { sk.moveTo(ax + sx * c, ay); sk.lineTo(ax, ay); sk.lineTo(ax, ay + sy * c); }
          sk.stroke();
        }
        // An imported part keeps the reference its board file gave it; the demo's parts are numbered by kind.
        const ownRef = /^(U|IC|J|P|CN|USB|D|Q|L|BT|FAN|SW|Y|M|LED)\d+_*$/i.exec(p.id);
        sk.fillText(ownRef ? p.id.replace(/_+$/, '').toUpperCase() : `${tag}${count[tag]}`, x, y - 0.4 * s);
      }
      if (d.hasAntenna !== false) sk.fillText('ANT1  2.4 GHz', a.xMm * s, toY(a.yMm + a.wMm + 0.7));
      sk.textBaseline = 'alphabetic';
      sk.font = `600 ${2.3 * s}px ui-monospace, "IBM Plex Mono", Menlo, monospace`;
      sk.fillStyle = 'rgba(236,242,246,0.6)';
      sk.textAlign = 'right';
      sk.fillText(d.name ?? 'NobuRF  SENSOR-1  REV A', (L - 8) * s, toY(2.2));
      sk.textAlign = 'left';
    }

    let currentKey = '';
    /** In the All lens strain is drawn only where it is high, over the heat map. */
    let strainOnly = false;
    /** Smallest and largest value on the color scale of the lens on show; for heat, also the legend's note on it. */
    const scale = { lo: 0, hi: 0, gain: 0, heatNote: '' };
    /** Held tops of the heat and strain color scales, and the view (and press) they were set in. The loop checks every
     *  frame that they still belong to the view and board on show (heatHoldFor), and starts them afresh when not. */
    const scaleHold = { heat: heatHoldFor(null, lensRef.current, deviceStore.get().generation), flex: { key: '', hi: -Infinity }, air: { hi: -Infinity } };
    /** The air's steps run since the page opened: the heat scale's hold counts in them (heat_scale.ts). */
    let airStepsRun = 0;
    /** The air grid's warmth as an image, one pixel a cell (the air grid is coarser than the board's and spans the case). */
    const airCanvas = document.createElement('canvas'), airCtx = airCanvas.getContext('2d')!;
    let airImg: ImageData | null = null;
    /** The Air lens's warmth scale, °C above the room at its top (0 when the Air lens has not drawn): streaks share it. */
    let airSpan = 0;
    /** One lens's data over the board, at the given opacity. */
    function drawField(fields: DeviceFields, which: Lens, alpha: number) {
      if (alpha <= 0 || which === 'device') return;
      if (which === 'all') {
        const on = deviceStore.get().allShows;
        if (on.heat) drawField(fields, 'heat', alpha);
        if (d.press && on.flex) { strainOnly = true; drawField(fields, 'flex', alpha); strainOnly = false; }
        if (on.radio) drawPatchCurrent(alpha);
        return;
      }
      const ctx = texCtx, W = d.board.widthMm, s = texPerMm(d.board), b = fields.board;
      ctx.globalAlpha = alpha;
      if ((which === 'heat' || which === 'flex') && fieldImg) {
        const src = which === 'heat' ? b.tempC : b.strainMicro, data = fieldImg.data, heat = which === 'heat';
        let lo = Infinity, hi = -Infinity;
        for (let k = 0; k < b.nx * b.ny; k++) { const v = src[k]; if (v < lo) lo = v; if (v > hi) hi = v; }
        if (heat) lo = d.airC;
        // The top of the scale holds while you stay in the view (and, for strain, under the same press), so a fix
        // that cools or stiffens reads as cooler or calmer colors, not as the same picture rescaled (heat_scale.ts).
        const peakNow = hi;
        if (heat) hi = heldHeatTop(scaleHold.heat, hi, `${d.airC}|${d.sunWm2 ?? 0}`, airStepsRun);
        else {
          const holdKey = `${lensShown}|${d.press ? 1 : 0}`;
          if (scaleHold.flex.key !== holdKey) scaleHold.flex = { key: holdKey, hi: -Infinity };
          hi = Math.max(hi, scaleHold.flex.hi);
          scaleHold.flex.hi = hi;
        }
        const span = Math.max(hi - lo, heat ? 5 : 50);
        if (which === lensShown || (heat && lensShown === 'all')) { scale.lo = lo; scale.hi = lo + span; if (heat) scale.heatNote = hottestNowNote(hi, peakNow); }
        for (let j = 0; j < b.ny; j++) for (let i = 0; i < b.nx; i++) {
          const o = ((b.ny - 1 - j) * b.nx + i) * 4, t = clamp01((src[j * b.nx + i] - lo) / span);
          // Strain piles up in small spots, so its scale is stretched to show the quieter regions too.
          const u = heat ? t : t ** 0.6;
          const [r, g, bb] = ramp(heat ? HEAT : STRAIN, u);
          data[o] = r; data[o + 1] = g; data[o + 2] = bb; data[o + 3] = heat ? 232 : strainOnly ? 255 * u * u : 225 + 30 * u;
        }
        fieldCtx.putImageData(fieldImg, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(fieldCanvas, 0, 0, texCanvas.width, texCanvas.height);
        if (!heat && !strainOnly) {
          // A fine mesh over the board, so the bend reads as a surface.
          ctx.strokeStyle = 'rgba(214,190,255,0.14)';
          ctx.lineWidth = hairlinePx(s);
          // A line an odd number of px wide sits on a pixel's middle, so it stays crisp.
          const crisp = (Math.round(ctx.lineWidth) % 2) / 2;
          ctx.beginPath();
          for (let x = 5; x < d.board.lengthMm; x += 5) { ctx.moveTo(x * s + crisp, 0); ctx.lineTo(x * s + crisp, texCanvas.height); }
          for (let y = W % 5 || 5; y < W; y += 5) { ctx.moveTo(0, y * s + crisp); ctx.lineTo(texCanvas.width, y * s + crisp); }
          ctx.stroke();
        }
      }
      if (which === 'radio') {
        // The rest of the board steps back so the patch carries the picture.
        ctx.fillStyle = 'rgba(4,10,16,0.62)';
        ctx.fillRect(0, 0, texCanvas.width, texCanvas.height);
        if (antennaShownAsCopper(d) && !ownAntennaSolvedFor(d)) drawOwnCopper(alpha);
        drawPatchCurrent(alpha);
      }
      if (which === 'air') {
        ctx.fillStyle = 'rgba(3,8,14,0.62)';
        ctx.fillRect(0, 0, texCanvas.width, texCanvas.height);
        drawAirWarmth(fields.air, which === lensShown);
      }
      ctx.globalAlpha = 1;
    }

    /**
     * The air's warmth over the board: room-temperature air stays clear and warmer air glows on the heat ramp, so the
     * plume off a hot part and the warm pocket behind a part blocking the stream show where they are. The scale starts
     * at the room and its top follows the air's warmth smoothly; it spans at least 10 °C, so air a few
     * degrees warm (normal in a vented case) stays faint and only air that is really trapped or heated glows. Air above the top of the scale shows at its top color.
     */
    function drawAirWarmth(a: DeviceFields['air'], setsScale: boolean) {
      const moving = airMoving(d);
      if (setsScale) { scale.lo = d.airC; scale.hi = moving ? scale.hi : d.airC; }
      if (!moving) { airSpan = 0; return; }
      if (!airImg || airImg.width !== a.nx || airImg.height !== a.ny) { airCanvas.width = a.nx; airCanvas.height = a.ny; airImg = airCtx.createImageData(a.nx, a.ny); }
      // The top of the scale is the 95th percentile of the open air, not its peak: the warmest air sits in a few cells
      // pressed against a hot part, and scaling to those would leave the plume and the pocket behind a part too faint.
      const warm: number[] = [];
      for (let k = 0; k < a.nx * a.ny; k++) if (!a.solid[k]) warm.push(a.tempC[k]);
      warm.sort((x, y) => x - y);
      let hi = warm.length ? warm[Math.floor(0.95 * (warm.length - 1))] : d.airC;
      // The top eases toward that (about a second at full frame rate) instead of holding its highest: right after a
      // move the flow swings before it settles, and a held peak from that swing would leave the settled picture faint.
      const hold = scaleHold.air;
      hold.hi = Number.isFinite(hold.hi) ? hold.hi + (hi - hold.hi) * 0.05 : hi;
      hi = hold.hi;
      const span = Math.max(hi - d.airC, 10), data = airImg.data;
      if (setsScale) scale.hi = d.airC + span;
      airSpan = span;
      for (let j = 0; j < a.ny; j++) for (let i = 0; i < a.nx; i++) {
        const k = j * a.nx + i, o = ((a.ny - 1 - j) * a.nx + i) * 4, t = clamp01((a.tempC[k] - d.airC) / span);
        const [r, g, bb] = ramp(HEAT, t);
        data[o] = r; data[o + 1] = g; data[o + 2] = bb; data[o + 3] = a.solid[k] ? 0 : 240 * Math.min(1, t * 1.4);
      }
      airCtx.putImageData(airImg, 0, 0);
      const s = texPerMm(d.board), W = d.board.widthMm;
      texCtx.imageSmoothingEnabled = true;
      texCtx.imageSmoothingQuality = 'high';
      texCtx.drawImage(airCanvas, a.originMm[0] * s, (W - a.originMm[1] - a.ny * a.dMm) * s, a.nx * a.dMm * s, a.ny * a.dMm * s);
    }

    /** The solve of the board's own antenna, when one has finished for this board: its current on their copper. */
    let solvedCanvasFor: SolvedCurrentMap | null = null;
    const solvedCanvas = document.createElement('canvas');
    function drawSolvedCurrent(alpha: number): boolean {
      const m = ownAntennaSolvedFor(d)?.current;
      if (!m) return false;
      if (solvedCanvasFor !== m) {
        solvedCanvasFor = m;
        solvedCanvas.width = m.nx; solvedCanvas.height = m.ny;
        const cx = solvedCanvas.getContext('2d')!, im = cx.createImageData(m.nx, m.ny);
        for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) {
          const v = m.magnitude[j * m.nx + i], o = ((m.ny - 1 - j) * m.nx + i) * 4;
          if (v <= 0) continue;
          const [r, g, bb] = ramp(CURRENT, v);
          im.data[o] = r; im.data[o + 1] = g; im.data[o + 2] = bb; im.data[o + 3] = 250;
        }
        cx.putImageData(im, 0, 0);
      }
      const ctx = texCtx, W = d.board.widthMm, s = texPerMm(d.board);
      ctx.globalAlpha = alpha;
      ctx.imageSmoothingEnabled = false;
      const x0 = m.nodeXMm[0], x1 = m.nodeXMm[m.nx - 1], y0 = m.nodeYMm[0], y1 = m.nodeYMm[m.ny - 1];
      ctx.drawImage(solvedCanvas, x0 * s, (W - y1) * s, (x1 - x0) * s, (y1 - y0) * s);
      return true;
    }

    /** The board's own antenna in the Radio view before its solve: its copper stays lit while the rest of the board steps back. */
    function drawOwnCopper(alpha: number) {
      const a = antennaBoxMm(d)!, s = texPerMm(d.board);
      const x = a.xMm * s, y = (d.board.widthMm - a.yMm - a.wMm) * s, w = a.lMm * s, h = a.wMm * s;
      texCtx.globalAlpha = alpha;
      for (const layer of [baseCanvas, copperCanvas]) texCtx.drawImage(layer, x, y, w, h, x, y, w, h);
    }

    function drawPatchCurrent(alpha: number) {
      if (drawSolvedCurrent(alpha)) return;
      if (d.hasAntenna === false) return;
      const ctx = texCtx, W = d.board.widthMm, s = texPerMm(d.board), a = d.antenna, fields = deviceStore.sim.fields();
        const key = JSON.stringify([a, d.board]);
        if (currentKey !== key) {
          currentKey = key;
          const m = fieldMap(fields.antenna, fields.antenna.f10GHz, 64, 64);
          currentCanvas.width = m.nx; currentCanvas.height = m.ny;
          const cx = currentCanvas.getContext('2d')!, im = cx.createImageData(m.nx, m.ny);
          for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) {
            const k = j * m.nx + i, o = ((m.ny - 1 - j) * m.nx + i) * 4;
            const [r, g, bb] = ramp(CURRENT, m.j[k]);
            im.data[o] = r; im.data[o + 1] = g; im.data[o + 2] = bb; im.data[o + 3] = 240;
          }
          cx.putImageData(im, 0, 0);
        }
      ctx.globalAlpha = alpha;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(currentCanvas, a.xMm * s, (W - a.yMm - a.wMm) * s, a.lMm * s, a.wMm * s);
      ctx.strokeStyle = 'rgba(150,225,255,0.85)';
      ctx.lineWidth = 0.14 * s;
      ctx.strokeRect(a.xMm * s, (W - a.yMm - a.wMm) * s, a.lMm * s, a.wMm * s);
    }

    /**
     * A pour by the patch is part of the radio picture, so the Radio lens keeps it on show over its dimmed board:
     * the copper, its inner edge, and the gap as a dimension beside the patch on the side with more board.
     */
    function drawPourOver(alpha: number) {
      const gap = d.hasAntenna === false ? undefined : d.antennaPour?.gapMm;
      if (gap === undefined || gap === null) return;
      const ctx = texCtx, W = d.board.widthMm, L = d.board.lengthMm, s = texPerMm(d.board), a = d.antenna;
      const g = Math.max(0, gap), reach = 7, toY = (mm: number) => (W - mm) * s;
      const ex = (a.xMm - g) * s, ey = toY(a.yMm + a.wMm + g), ew = (a.lMm + 2 * g) * s, eh = (a.wMm + 2 * g) * s;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.rect((a.xMm - g - reach) * s, toY(a.yMm + a.wMm + g + reach), (a.lMm + 2 * (g + reach)) * s, (a.wMm + 2 * (g + reach)) * s);
      ctx.rect(ex, ey, ew, eh);
      ctx.fillStyle = 'rgba(222,168,104,0.42)';
      ctx.fill('evenodd');
      ctx.strokeStyle = lit('pour') ? '#ffffff' : '#f6d3a2';
      ctx.lineWidth = (lit('pour') ? 0.4 : 0.24) * s;
      ctx.strokeRect(ex, ey, ew, eh);
      // The dimension, off a non-radiating side (the feed comes in at a radiating one) where there is more board:
      // a line across the gap at the patch's middle, a tick at the patch and one at the pour.
      const front = a.yMm >= W - a.yMm - a.wMm, dir = front ? -1 : 1;
      const y0 = toY(front ? a.yMm : a.yMm + a.wMm), y1 = y0 - dir * g * s, x = (a.xMm + a.lMm / 2) * s;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.14 * s;
      ctx.beginPath();
      ctx.moveTo(x, y0); ctx.lineTo(x, y1);
      for (const y of [y0, y1]) { ctx.moveTo(x - 0.9 * s, y); ctx.lineTo(x + 0.9 * s, y); }
      ctx.stroke();
      // The number just past the pour's edge, on the copper, kept on the board and dark-rimmed so it reads.
      const label = `gap ${g.toFixed(1)} mm`, size = 2.2 * s, pad = 0.8 * s;
      ctx.font = `700 ${size}px ui-monospace, "IBM Plex Mono", Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(label).width;
      const tx = Math.min(L * s - pad - tw / 2, Math.max(pad + tw / 2, x));
      const ty = Math.min(W * s - pad - size / 2, Math.max(pad + size / 2, y1 - dir * (pad + size / 2)));
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(6,12,20,0.9)';
      ctx.lineWidth = 0.7 * s;
      ctx.strokeText(label, tx, ty);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, tx, ty);
      ctx.restore();
    }

    /** The lens on show and the one it is fading in from. */
    let lensShown: Lens = lensRef.current, lensFrom: Lens = lensShown, fadeStart = -1e9;
    const GLOW: Record<Lens, number> = { device: 0.22, heat: 0.3, flex: 0.45, radio: 0.4, air: 0.12, all: 0.32 };
    function paint(fields: DeviceFields, mix: number) {
      texCtx.globalAlpha = 1;
      texCtx.drawImage(baseCanvas, 0, 0);
      if (mix < 1) drawField(fields, lensFrom, 1 - mix);
      drawField(fields, lensShown, mix);
      // Copper ink over the lens colors (not over the Radio lens, whose picture is the patch's current), and the patch
      // itself over the Heat, Air and Flex colors so the antenna never vanishes under them.
      const lensMix = (f: (l: Lens) => number) => f(lensFrom) + (f(lensShown) - f(lensFrom)) * mix;
      const ink = lensMix((l) => (l === 'radio' ? 0 : 1));
      if (ink > 0) { texCtx.globalAlpha = ink; texCtx.drawImage(copperCanvas, 0, 0); }
      const patch = d.hasAntenna === false ? 0 : lensMix((l) => (l === 'heat' || l === 'air' || l === 'flex' ? 0.92 : 0));
      if (patch > 0) {
        const s = texPerMm(d.board), a = d.antenna, x = (a.xMm - 0.3) * s, y = (d.board.widthMm - a.yMm - a.wMm - 0.3) * s, w = (a.lMm + 0.6) * s, h = (a.wMm + 0.6) * s;
        texCtx.globalAlpha = patch;
        texCtx.drawImage(baseCanvas, x, y, w, h, x, y, w, h);
      }
      const pourOn = lensMix((l) => (l === 'radio' ? 1 : 0));
      if (pourOn > 0) drawPourOver(pourOn);
      texCtx.globalAlpha = 1;
      texCtx.drawImage(silkCanvas, 0, 0);
      topMat.emissiveIntensity = GLOW[lensFrom] + (GLOW[lensShown] - GLOW[lensFrom]) * mix;
      texture.needsUpdate = true;
    }

    /** How much of the bend is on show, 0 to 1, easing in and out with the Flex lens. */
    let flexAmt = 0, bentFlat = false, pressRef = 0, pressKey = '', pressBoardKey = '';
    function bend(fields: DeviceFields, lensNow: Lens) {
      const b = fields.board;
      if (b.nx !== shownNx || b.ny !== shownNy) return;
      flexAmt += ((lensNow === 'flex' || (lensNow === 'all' && d.press && deviceStore.get().allShows.flex) ? 1 : 0) - flexAmt) * 0.14;
      if (flexAmt < 0.002) flexAmt = 0;
      if (flexAmt === 0 && bentFlat) { pressGroup.visible = false; return; }
      let max = 0;
      for (let k = 0; k < b.deflectMm.length; k++) max = Math.max(max, Math.abs(b.deflectMm[k]));
      // Exaggerate so a fraction of a millimeter reads. The scale is set by the first press and then held,
      // so a stiffer board visibly bends less.
      // Held until the press itself changes (lifted, moved or harder): a re-solve after a thicker board can pass
      // through a flat frame, and must not re-zoom the bend to look the same.
      const pk = d.press ? `${d.press.xMm},${d.press.yMm},${d.press.newtons}` : '';
      // The reference is the largest bend seen under this press on the board it was made on (the solve settles over
      // a few frames, so the first frame alone would be too small and later stiffer boards would be zoomed back up).
      const bk = `${pk}|${d.board.thicknessMm}|${d.board.copperLayers}`;
      if (pk !== pressKey) { pressKey = pk; pressRef = 0; pressBoardKey = bk; }
      if (!d.press) pressRef = 0;
      else if (bk === pressBoardKey) pressRef = Math.max(pressRef, max);
      const gain = pressRef > 0 ? Math.min(BEND_SHOWN_MM / pressRef, (BEND_SHOWN_MM * 1.5) / max) : 0;
      scale.gain = gain;
      let moving = 0;
      for (let k = 0; k < shown.length; k++) {
        const want = b.deflectMm[k] * gain * flexAmt, step = (want - shown[k]) * 0.2;
        shown[k] += step;
        moving = Math.max(moving, Math.abs(step));
      }
      const p = top.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = p.array as Float32Array;
      for (let j = 0; j < b.ny; j++) for (let i = 0; i < b.nx; i++) {
        // PlaneGeometry rows run from +W/2 down after rotation; flip j.
        arr[((b.ny - 1 - j) * b.nx + i) * 3 + 1] = -shown[j * b.nx + i];
      }
      p.needsUpdate = true;
      top.geometry.computeVertexNormals();
      const th = d.board.thicknessMm / 2;
      const sp = skirt.geometry.getAttribute('position') as THREE.BufferAttribute, sa = sp.array as Float32Array;
      const op = outline.geometry.getAttribute('position') as THREE.BufferAttribute, oa = op.array as Float32Array;
      for (let k = 0; k < perimeter.length; k++) {
        const y = -shown[perimeter[k][1] * b.nx + perimeter[k][0]];
        sa[k * 6 + 1] = th + y; sa[k * 6 + 4] = -th + y; oa[k * 3 + 1] = th + 0.02 + y;
      }
      sp.needsUpdate = true;
      op.needsUpdate = true;
      // Parts and screws ride the board where they stand, tilting with its slope.
      for (const r of riders) {
        r.o.position.y = r.y0 - shownAt(r.xMm, r.yMm);
        r.o.rotation.z = -(shownAt(r.xMm + 2, r.yMm) - shownAt(r.xMm - 2, r.yMm)) / 4;
        r.o.rotation.x = -(shownAt(r.xMm, r.yMm + 2) - shownAt(r.xMm, r.yMm - 2)) / 4;
      }
      bentFlat = flexAmt === 0 && moving < 1e-4;
      pressGroup.visible = flexAmt > 0.02 && !!d.press;
      if (ghost) ghost.visible = flexAmt > 0.05 && Math.abs(shown.reduce((m, v) => Math.max(m, Math.abs(v)), 0)) > 0.2;
    }

    function placePlug() {
      const port = d.parts.find((q) => q.id === 'usb');
      const want = d.press?.by === 'usb' && port ? 1 : 0;
      plugIn += (want - plugIn) * 0.12;
      plug.visible = !!port && plugIn > 0.01;
      if (!plug.visible || !port) return;
      const L = d.board.lengthMm, W = d.board.widthMm, cx = port.xMm + port.wMm / 2, cy = port.yMm + port.dMm / 2;
      // Out past the board's edge, then home: the shell's tip 5 mm inside the connector's mouth (its +x face).
      const mouth = port.xMm + port.wMm - 5;
      plug.position.set(mouth + (1 - plugIn) * 22 - L / 2, (port.underside ? -1 : 1) * (d.board.thicknessMm / 2 + port.heightMm / 2) - shownAt(cx, cy), -(cy - W / 2));
    }

    function markPress(now: number) {
      placePlug();
      fadeCase();
      if (!pressGroup.visible || !d.press) return;
      const L = d.board.lengthMm, W = d.board.widthMm;
      pressGroup.position.set(d.press.xMm - L / 2, d.board.thicknessMm / 2 + 0.25 - shownAt(d.press.xMm, d.press.yMm), -(d.press.yMm - W / 2));
      const u = calm ? 0.35 : (now / 1800) % 1;
      pressPulse.scale.setScalar(1 + u * 2.4);
      pulseMat.opacity = 0.7 * (1 - u) * flexAmt;
      pressMat.opacity = 0.85 * flexAmt;
      arrow.position.y = 1.2 + (calm ? 0 : 0.9 * (0.5 + 0.5 * Math.sin(now / 420)));
    }

    function advect(fields: DeviceFields, lensNow: Lens, frame: number) {
      // Bright in the Air lens, a faint hint in the Heat lens, gone otherwise.
      const want = lensNow === 'air' ? 1 : lensNow === 'all' ? (deviceStore.get().allShows.air ? 0.75 : 0) : lensNow === 'heat' ? 0.12 : 0;
      trailMat.opacity += (want - trailMat.opacity) * 0.12;
      headMat.opacity = trailMat.opacity * 0.55;
      const show = trailMat.opacity > 0.01 && airMoving(d);
      streaks.visible = heads.visible = show;
      if (!show) return;
      const f = fields.air;
      if (!airReady) { for (let k = 0; k < PARTICLES; k++) { spawn(k, f); age[k] = Math.random() * 40; } airReady = true; }
      const L = d.board.lengthMm, W = d.board.widthMm;
      // Lattice to m/s; a sealed case's lattice has no inlet speed, and its air doesn't move.
      const inMps = airSpeedInMps(d);
      const toMps = f.uIn > 0 ? inMps / f.uIn : 0;
      const ref = Math.max(0.2, inMps * 2);
      const shift = frame % 3 === 0;
      const mmPerFrame = 1.7; // per m/s
      for (let k = 0; k < PARTICLES; k++) {
        const o = k * TRAIL;
        const ci = Math.floor((hx[o] - f.originMm[0]) / f.dMm), cj = Math.floor((hy[o] - f.originMm[1]) / f.dMm);
        const inside = ci >= 0 && cj >= 0 && ci < f.nx && cj < f.ny;
        const c = inside ? cj * f.nx + ci : -1;
        if (!inside || f.solid[c] || life[k] <= 0) { spawn(k, f); }
        const cc = inside && !f.solid[c] && life[k] > 0 ? c : -1;
        const vx = cc >= 0 ? f.ux[cc] * toMps : 0, vy = cc >= 0 ? f.uy[cc] * toMps : 0; // m/s
        const sp = Math.hypot(vx, vy), fast = Math.min(1, sp / ref);
        // Still air has nothing to show: let those tracers go early.
        life[k] -= fast < 0.06 ? 4 : 1;
        age[k] += 1;
        if (shift) for (let n = TRAIL - 1; n > 0; n--) { hx[o + n] = hx[o + n - 1]; hy[o + n] = hy[o + n - 1]; }
        hx[o] += vx * mmPerFrame;
        hy[o] += vy * mmPerFrame;
        // In the Air lens a streak takes on the warmth of the air it is in, on the floor's scale: the stream stays blue
        // and air that has passed a hot part, or sits in a pocket behind one, reads warm along its whole streak.
        const cw = cc >= 0 && airSpan > 0 && lensNow === 'air' ? clamp01((f.tempC[cc] - d.airC) / airSpan) : 0;
        let [r, g, bb] = ramp(AIR, fast);
        if (cw > 0) { const [wr, wg, wb] = ramp(HEAT, 0.5 + 0.5 * cw); r += (wr - r) * cw; g += (wg - g) * cw; bb += (wb - bb) * cw; }
        const lum = Math.min(1, age[k] / 14) * Math.min(1, Math.max(0, life[k]) / 18) * (0.25 + 0.75 * fast) / 255;
        const y3 = pz[k];
        let q = k * SEG * 6;
        for (let n = 0; n < SEG; n++, q += 6) {
          trailPos[q] = hx[o + n] - L / 2; trailPos[q + 1] = y3; trailPos[q + 2] = -(hy[o + n] - W / 2);
          trailPos[q + 3] = hx[o + n + 1] - L / 2; trailPos[q + 4] = y3; trailPos[q + 5] = -(hy[o + n + 1] - W / 2);
          const a0 = lum * tailFade[n], a1 = lum * tailFade[n + 1];
          trailCol[q] = r * a0; trailCol[q + 1] = g * a0; trailCol[q + 2] = bb * a0;
          trailCol[q + 3] = r * a1; trailCol[q + 4] = g * a1; trailCol[q + 5] = bb * a1;
        }
        const h = k * 3, hl = lum * 0.8;
        headPos[h] = hx[o] - L / 2; headPos[h + 1] = y3; headPos[h + 2] = -(hy[o] - W / 2);
        headCol[h] = r * hl; headCol[h + 1] = g * hl; headCol[h + 2] = bb * hl;
      }
      trailGeo.attributes.position.needsUpdate = true;
      trailGeo.attributes.color.needsUpdate = true;
      headGeo.attributes.position.needsUpdate = true;
      headGeo.attributes.color.needsUpdate = true;
    }

    // ------------------------------------------------------------ interaction
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const hitPoint = new THREE.Vector3();
    let dragging: { pointer: number; id: string; dx: number; dy: number; from: [number, number] } | null = null;
    /** The pour's edge in the hand: how far off the edge it was grabbed, and the gap it started at, mm. */
    let pourDrag: { pointer: number; offset: number; from: number } | null = null;
    const boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -d.board.thicknessMm / 2);
    const aim = (e: PointerEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
    };
    const toBoardMm = (e: PointerEvent) => {
      aim(e);
      // The board is drawn bent under a press: walk the hit onto the bent surface (a few steps settle it).
      let at: { x: number; y: number } | null = null;
      for (let k = 0; k < 4; k++) {
        boardPlane.constant = -(d.board.thicknessMm / 2 - (at ? shownAt(at.x, at.y) : 0));
        if (!ray.ray.intersectPlane(boardPlane, hitPoint)) return at;
        at = { x: hitPoint.x + d.board.lengthMm / 2, y: -hitPoint.z + d.board.widthMm / 2 };
      }
      return at;
    };
    /** The distance the framing stood the camera at when the person took it, scaled with the board after: a pinch on a
     *  touch screen keeps within TOUCH_ZOOM of it. */
    let framedDistMm = REST.dist;
    /**
     * The orbit limits for the camera the person has: on a screen that takes touch (a laptop's too), a pinch keeps the
     * device between 0.6 and 1.5 times its framed size; with a mouse alone, the board's size sets them (sizeCamera),
     * widened to take in where the camera stands, so the first turn starts from there, not from a jump to a limit. Set
     * at the takeover, after a board change and when the screen starts or stops taking touch.
     */
    const applyOrbitLimits = () => {
      if (directed) return;
      if (takesTouch()) { Object.assign(controls, touchOrbitLimits(framedDistMm)); return; }
      sizeCamera(sizeShown);
      const dist = camera.position.distanceTo(controls.target);
      controls.maxDistance = Math.max(controls.maxDistance, dist * 1.5); controls.minDistance = Math.min(controls.minDistance, dist / 2);
    };
    const stopTouchWatch = onTouchChange(applyOrbitLimits);
    const takeOver = () => {
      if (!directed) return;
      controls.target.copy(target);
      framedDistMm = REST.dist * framingNow.scale;
      directed = false;
      applyOrbitLimits();
      // The framing is the person's from here, re-centered only when a page box moves: what it is worked out from is
      // taken now, so the first touch moves nothing.
      framedFrom = framingInputs(pageBoxes());
    };
    /** What the pointer is on: a part, a trace, the antenna, the bare board, or nothing. */
    const onAntenna = (at: { x: number; y: number }) => {
      const a = antennaBoxMm(d);
      return !!a && at.x > a.xMm && at.x < a.xMm + a.lMm && at.y > a.yMm && at.y < a.yMm + a.wMm;
    };
    const targetAt = (e: PointerEvent | MouseEvent) => {
      const at = toBoardMm(e as PointerEvent);
      aim(e as PointerEvent);
      const partHit = ray.intersectObjects(partsGroup.children, true).find((h) => h.object.userData.partId);
      const part = partHit ? d.parts.find((p) => p.id === partHit.object.userData.partId) : undefined;
      const onBoard = !!at && inBoard(at);
      // A vent in the case wall, when the pointer is on it and not on the board in front of it.
      const ventHit = part || onBoard ? undefined : ray.intersectObjects(caseGroup.children, false).find((h) => h.object.userData.vent);
      const vent = ventHit ? ventHit.object.userData.vent as 'inlet' | 'outlet' : null;
      // On the antenna, the antenna wins over the feed that runs into it.
      const trace = !part && at && !(onBoard && onAntenna(at)) ? nearestTrace(d, at.x, at.y, 0.8) : null;
      const target: PointerTarget = part ? { kind: 'part', id: part.id }
        : vent ? { kind: 'vent', id: vent }
        : trace ? { kind: 'trace', id: trace.id }
        : at && onBoard && onAntenna(at) ? { kind: 'antenna' }
        : at && onBoard ? { kind: 'board', xMm: at.x, yMm: at.y } : null;
      return { at, part, trace, vent, onBoard, target };
    };
    /** The move worth offering on a target: the fix a model card already pinned there wins over the built-in rules. */
    const offerFor = (target: PointerTarget) => {
      const id = targetId(target);
      // A datasheet card's other-part buttons are a list to browse, not a fix to offer: picking a part is the designer's call.
      const card = id ? [...document.querySelectorAll<HTMLButtonElement>(`[data-target="${CSS.escape(id)}"] .fix:not(:disabled)`)]
        .find((b) => b.offsetParent !== null && !b.closest('.pi-swaps')) ?? null : null;
      const st = deviceStore.get();
      return { card, suggestion: card ? { hint: card.textContent ?? '' } : suggestionFor(st.device, st.readings, st.antennaGHz, target, st.lens) };
    };

    // The magic-wand outline: whatever the pointer rests on lights up in the lens color, ringed with marching ants.
    const LENS_HEX: Record<Lens, number> = { device: 0x7890c8, all: 0x96c8ff, radio: 0x5fd0ef, heat: 0xff7896, air: 0x7ad6ea, flex: 0xb46ee6 };
    const wand = new THREE.Group();
    wand.visible = false;
    wand.renderOrder = 10;
    const wandFillMat = new THREE.MeshBasicMaterial({ color: 0x96c8ff, transparent: true, opacity: 0.25, depthWrite: false });
    const wandLineMat = new THREE.LineBasicMaterial({ color: 0x96c8ff, transparent: true, depthTest: false });
    const wandAntsMat = new THREE.LineDashedMaterial({ color: 0x182848, dashSize: 0.9, gapSize: 0.7, transparent: true, depthTest: false });
    let wandKey = '', wandShownAt = 0;
    let wandAnts: THREE.LineSegments | null = null;
    scene.add(wand);
    /** The box a target fills on screen, in scene units, or null when it has no outline (the bare board, a trace). */
    const wandBox = (t: PointerTarget): THREE.Box3 | null => {
      if (t?.kind === 'part') {
        const g = partsGroup.children.find((o) => o.userData.partId === t.id);
        return g ? new THREE.Box3().setFromObject(g) : null;
      }
      if (t?.kind === 'vent') {
        const hit = caseGroup.children.find((o) => o.userData.vent === t.id);
        return hit ? new THREE.Box3().setFromObject(hit) : null;
      }
      if (t?.kind === 'antenna') {
        const a = antennaBoxMm(d)!, L = d.board.lengthMm, W = d.board.widthMm, top = d.board.thicknessMm / 2 + shownAt(a.xMm + a.lMm / 2, a.yMm + a.wMm / 2);
        return new THREE.Box3(new THREE.Vector3(a.xMm - L / 2, top - 0.05, -(a.yMm + a.wMm - W / 2)), new THREE.Vector3(a.xMm + a.lMm - L / 2, top + 0.5, -(a.yMm - W / 2)));
      }
      return null;
    };
    const setWand = (t: PointerTarget) => {
      const key = t && (t.kind === 'part' || t.kind === 'antenna' || t.kind === 'vent') ? targetId(t)! : '';
      if (key === wandKey) return;
      wandKey = key;
      for (const c of [...wand.children]) { wand.remove(c); (c as THREE.Mesh).geometry.dispose(); }
      wandAnts = null;
      const box = wandBox(t);
      if (!box) { wand.visible = false; return; }
      const size = box.getSize(new THREE.Vector3()).addScalar(1.8);
      const geo = new THREE.BoxGeometry(size.x, size.y, size.z);
      const edges = new THREE.EdgesGeometry(geo);
      wandAnts = new THREE.LineSegments(edges.clone(), wandAntsMat);
      wandAnts.computeLineDistances();
      // Two lens-colored rings a hair apart read as one bold line (WebGL draws lines one pixel wide).
      const outer = new THREE.LineSegments(edges, wandLineMat);
      outer.scale.setScalar(1.025);
      wand.add(new THREE.Mesh(geo, wandFillMat), new THREE.LineSegments(edges, wandLineMat), outer, wandAnts);
      wand.visible = true;
      wandShownAt = performance.now();
    };
    /** Each frame: follow the target as the board bends, pop in, and march the ants. */
    const tickWand = (now: number) => {
      if (!wand.visible) return;
      const box = wandBox(hovered.target);
      if (!box) { setWand(null); return; }
      box.getCenter(wand.position);
      const hex = LENS_HEX[lensRef.current];
      wandFillMat.color.setHex(hex); wandLineMat.color.setHex(hex);
      const u = calm ? 1 : clamp01((now - wandShownAt) / 180);
      wand.scale.setScalar(1.12 - 0.12 * easeOut(u));
      wandFillMat.opacity = 0.14 + 0.12 * u + (calm ? 0 : 0.06 * Math.sin(now / 260));
      if (wandAnts && !calm) {
        const ld = wandAnts.geometry.getAttribute('lineDistance') as THREE.BufferAttribute;
        const base = (wandAnts.userData.base ??= Float32Array.from(ld.array as Float32Array)) as Float32Array;
        const shift = ((now / 1000) * 2.4) % 1.6;
        for (let i = 0; i < base.length; i++) (ld.array as Float32Array)[i] = base[i] + shift;
        ld.needsUpdate = true;
      }
    };

    // The pointer shows what a press would do here: grab a part, press the board, bend a trace, ask the antenna.
    const cursorOf = (svg: string, x = 12, y = 12, fallback = 'pointer') =>
      `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'>${svg}</svg>`)}") ${x} ${y}, ${fallback}`;
    const ink = (path: string) => `<path d='${path}' fill='none' stroke='white' stroke-width='4.5' stroke-linecap='round' stroke-linejoin='round'/><path d='${path}' fill='none' stroke='%23182848' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/>`.replace(/%23/g, '#');
    const CURSOR = {
      // A fingertip over a ring: hold to press here.
      press: cursorOf(`${ink('M16 4v11m-4-4 4 4 4-4')}<ellipse cx='16' cy='22' rx='9' ry='4' fill='rgba(180,110,230,0.25)' stroke='white' stroke-width='4'/><ellipse cx='16' cy='22' rx='9' ry='4' fill='none' stroke='#182848' stroke-width='2'/>`, 16, 22, 'crosshair'),
      // A bend handle on a wire: drag to reroute.
      reroute: cursorOf(`${ink('M4 26c6 0 8-6 12-10s6-10 12-10')}<circle cx='16' cy='16' r='4.5' fill='white' stroke='#182848' stroke-width='2'/>`, 16, 16, 'move'),
      // A spark: tap to ask about the antenna.
      ask: cursorOf(`${ink('M16 5v6m0 10v6M5 16h6m10 0h6M9 9l3 3m8 8 3 3m0-14-3 3m-8 8-3 3')}<circle cx='16' cy='16' r='3' fill='#5fd0ef' stroke='#182848' stroke-width='1.5'/>`, 16, 16, 'pointer'),
    };
    const setCursor = (t: PointerTarget) => {
      renderer.domElement.style.cursor = !t ? '' : t.kind === 'part' ? 'grab' : t.kind === 'trace' ? CURSOR.reroute : t.kind === 'antenna' || t.kind === 'vent' ? CURSOR.ask : CURSOR.press;
    };

    /** What the lens shows under the pointer: a part's or trace's name, that lens's number there, and the fix worth making (F). */
    // The pointer resting on a part: its reading follows the physics (a fix made with F changes it under the hand).
    let lastHover: PointerEvent | null = null;
    const showHover = (e: PointerEvent) => {
      const tip = hoverRef.current;
      if (!tip) return;
      lastHover = e;
      const { at, part, trace: under, vent, onBoard, target: hit } = targetAt(e);
      // The pour's inner edge is a handle (it wins over the feed that crosses it): drag it to set the gap.
      const edge = !part && !vent && !!at && onBoard && onPourEdge(d, at.x, at.y);
      const trace = edge ? null : under;
      const target: PointerTarget = edge && at ? { kind: 'board', xMm: at.x, yMm: at.y } : hit;
      const st = deviceStore.get(), f = deviceStore.sim.fields(), b = f.board, lensNow = lensRef.current;
      const cell = (x: number, y: number) => { const i = Math.floor(x / b.dMm), j = Math.floor(y / b.dMm); return i >= 0 && j >= 0 && i < b.nx && j < b.ny ? j * b.nx + i : -1; };
      let name = '', value = '';
      if (part) name = part.label;
      else if (trace) name = d.traces!.find((t) => t.id === trace.id)!.label;
      else if (target?.kind === 'antenna') name = antennaName(d);
      else if (vent) name = VENT_NAME[vent];
      // Each lens reads its own number under the pointer; a part or the patch reads what that lens looks for there.
      const focus = focusLens(lensNow);
      const own = focus && part ? partLensReading(focus, st.device, part, f, st.antennaGHz)
        : focus && focus !== 'radio' && target?.kind === 'antenna' ? antennaLensReading(focus, st.device, f) : null;
      if (vent) { if (lensNow !== 'radio' && lensNow !== 'flex') value = `${airThroughVent(st.device, f.air, vent).toFixed(2)} m/s air through it`; }
      else if (own) value = own.unit === 'GHz' ? `${own.value.toFixed(3)} GHz best match` : own.unit === 'mm from antenna' ? `${own.value.toFixed(0)} mm from the antenna` : `${own.value.toFixed(own.digits)} ${own.unit} ${own.label}`;
      else if (lensNow === 'radio') { if (!d.ownAntenna && (name === 'Patch antenna' || trace?.id === 'feed')) value = `${st.antennaGHz.toFixed(3)} GHz best match`; }
      else if (lensNow === 'flex') {
        if (trace) value = `${Math.round(st.readings?.traceStrainMicro[trace.id] ?? 0)} µε peak on it`;
        else if (onBoard && at) { const k = cell(at.x, at.y); if (k >= 0) value = `${Math.round(b.strainMicro[k])} µε`; }
      } else if (lensNow === 'air') {
        const a = f.air;
        if (at) { const i = Math.floor((at.x - a.originMm[0]) / a.dMm), j = Math.floor((at.y - a.originMm[1]) / a.dMm); if (i >= 0 && j >= 0 && i < a.nx && j < a.ny && !a.solid[j * a.nx + i]) value = `${a.speed[j * a.nx + i].toFixed(2)} m/s air`; }
      } else if (part && st.shownReadings) value = `${st.shownReadings.partTempC[part.id].toFixed(1)} °C`;
      else if (onBoard && at) { const k = cell(at.x, at.y); if (k >= 0) value = `${b.tempC[k].toFixed(1)} °C`; }
      if (edge) { name = 'Ground pour edge'; value = `gap ${(d.antennaPour?.gapMm ?? 0).toFixed(1)} mm · ${st.antennaGHz.toFixed(2)} GHz${effNow() === null ? '' : ` · ${Math.round(100 * effNow()!)} % efficient`}`; }
      setCursor(target);
      if (edge) renderer.domElement.style.cursor = 'grab';
      setWand(target);
      const offer = offerFor(target);
      hovered.target = target; hovered.card = offer.card; hovered.suggestion = offer.suggestion;
      // The trace under the pointer glows, so it reads as something to grab.
      const glow = edge ? 'pour' : trace?.id ?? null;
      const owner = part?.id ?? (target?.kind === 'antenna' ? 'antenna' : null);
      const wired = owner ? `,${(d.traces ?? []).filter((t) => t.from === owner || t.to === owner).map((t) => t.id).join(',')},` : '';
      if ((glow !== heldTrace || wired !== linked) && !rerouting) { heldTrace = glow; linked = wired; paintBase(); }
      if (!name && !value) { tip.hidden = true; return; }
      tip.hidden = false;
      tip.textContent = '';
      // What a press does here, in two words, above the reading.
      const verb = edge ? 'Drag to set the gap' : !target ? '' : target.kind === 'part' ? 'Drag to move' : target.kind === 'trace' ? 'Drag to reroute' : target.kind === 'antenna' || target.kind === 'vent' ? 'Click to ask' : 'Hold to press';
      if (verb) { const v = document.createElement('small'); v.textContent = verb; tip.appendChild(v); }
      if (name) { const n = document.createElement('strong'); n.textContent = name; tip.appendChild(n); }
      if (value) { const v = document.createElement('span'); v.textContent = value; tip.appendChild(v); }
      const s = offer.suggestion;
      if (s) {
        const row = document.createElement('em');
        if (offer.card || 'move' in s) { const k = document.createElement('kbd'); k.textContent = 'F'; row.appendChild(k); }
        row.appendChild(document.createTextNode('move' in s ? s.label : s.hint));
        tip.appendChild(row);
      }
      const r = renderer.domElement.getBoundingClientRect();
      tip.style.transform = `translate(${e.clientX - r.left + 18}px, ${e.clientY - r.top + 20}px)`;
    };
    const hoverTick = setInterval(() => { if (lastHover && hoverRef.current && !hoverRef.current.hidden && !dragging && !pressing && !rerouting && !pourDrag) showHover(lastHover); }, 300);
    const hideHover = () => {
      lastHover = null;
      if (hoverRef.current) hoverRef.current.hidden = true;
      if (!dragging && !rerouting && !pressing && !pourDrag) renderer.domElement.style.cursor = '';
      if ((heldTrace || linked) && !rerouting && !pourDrag) { heldTrace = null; linked = ''; paintBase(); }
      hovered.target = null; hovered.card = null; hovered.suggestion = null;
      setWand(null);
    };

    // Right-click: the moves for what is under the pointer, the suggested one first, and a way to ask about it.
    const closeMenu = () => { const m = menuRef.current; if (m) { m.hidden = true; m.textContent = ''; } };
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      const m = menuRef.current;
      if (!m) return;
      const { target } = targetAt(e);
      if (!target) { closeMenu(); return; }
      const st = deviceStore.get();
      const items: Array<{ label: string; run: () => void; lead?: boolean }> = [];
      const offer = offerFor(target);
      if (offer.card) { const b = offer.card; items.push({ label: b.textContent ?? '', lead: true, run: () => { b.click(); gestures.say(`Applied: ${b.textContent}`); } }); }
      for (const it of menuFor(st.device, st.readings, st.antennaGHz, target, st.lens)) {
        if (items.some((x) => x.label === it.label)) continue;
        items.push({ label: it.label, lead: items.length === 0, run: () => { if (deviceStore.apply(offerMove(it), it.label)) gestures.say(`Applied: ${it.label}`); } });
      }
      if (target.kind === 'board') items.push({ label: 'Press here', run: () => pressAt({ x: target.xMm, y: target.yMm }) });
      if (target.kind === 'part' && target.id === 'usb' && st.device.press?.by !== 'usb') items.push({ label: 'Plug in a cable', lead: items.length === 0, run: plugUsb });
      if (st.device.press) items.push({ label: st.device.press.by === 'usb' ? 'Unplug the cable' : 'Let go of the press', run: letGo });
      else items.push({ label: 'Ask about it', run: () => gestures.emit({ kind: 'tap', id: targetId(target)! }) });
      m.textContent = '';
      for (const it of items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = it.label;
        if (it.lead) b.className = 'lead';
        b.onclick = () => { closeMenu(); it.run(); };
        m.appendChild(b);
      }
      const r = renderer.domElement.getBoundingClientRect();
      m.style.transform = `translate(${e.clientX - r.left}px, ${e.clientY - r.top}px)`;
      m.hidden = false;
      if (hoverRef.current) hoverRef.current.hidden = true;
      (m.firstElementChild as HTMLButtonElement | null)?.focus({ preventScroll: true });
    };
    const onMenuKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const open = menuRef.current && !menuRef.current.hidden;
      closeMenu();
      const t = e.target instanceof Element ? e.target : null;
      if (!open && !t?.closest('input, textarea, select, [contenteditable]')) letGo();
    };
    const onDocDown = (e: PointerEvent) => { if (menuRef.current && !menuRef.current.hidden && !menuRef.current.contains(e.target as Node)) closeMenu(); };
    /** Take the thumb off: the board springs back flat (Esc does the same). */
    const letGo = () => {
      if (!deviceStore.get().device.press) return;
      deviceStore.checkpoint();
      const wasCable = deviceStore.get().device.press?.by === 'usb';
      deviceStore.update((dev) => ({ ...dev, press: null }));
      gestures.say(wasCable ? 'Unplugged: the board springs back' : 'Let go: the board springs back');
    };
    /** A USB cable plugged into the port pushes down on the connector: asked about like a press. */
    const plugUsb = (newtons = 10) => {
      const port = deviceStore.get().device.parts.find((q) => q.id === 'usb');
      if (!port) return;
      closeMenu();
      deviceStore.checkpoint();
      deviceStore.update((dev) => ({ ...dev, press: { xMm: port.xMm + port.wMm / 2, yMm: port.yMm + port.dMm / 2, newtons, by: 'usb' } }));
      deviceStore.sim.refineFlex();
      gestures.emit({ kind: 'plug', id: port.id, newtons });
    };
    if (import.meta.env.DEV) (window as unknown as { __plugUsb: typeof plugUsb; __unplug: typeof letGo }).__plugUsb = plugUsb;
    if (import.meta.env.DEV) (window as unknown as { __unplug: typeof letGo }).__unplug = letGo;
    /** Shift-click or "Press here": a 20 N press at once, asked about like a held one. */
    const pressAt = (at: { x: number; y: number }) => {
      deviceStore.checkpoint();
      setPress(at, 20);
      // The lens you are in stays: the screen answers the press in it (Heat and Air say it barely matters; Radio shows the shift).
      deviceStore.sim.refineFlex();
      const p = deviceStore.get().device.press;
      if (p) gestures.emit({ kind: 'press', xMm: p.xMm, yMm: p.yMm, newtons: p.newtons });
    };
    // Press and hold on the board in the Flex or All lens: your finger becomes the load, and holding longer presses harder.
    let hold: { id: number; x0: number; y0: number; timer: number; at: { x: number; y: number }; trace: { id: string; seg: number } | null } | null = null;
    /** A trace being rerouted: which one, the bend in the hand, and its length when picked up. */
    let rerouting: { pointer: number; id: string; bend: number; lenMm: number; strainMicro: number } | null = null;
    let pressing: { id: number; start: number; movedAt: number; from: { x0: number; y0: number; at: { x: number; y: number }; trace: { id: string; seg: number } | null; lens: Lens } } | null = null;
    const inBoard = (at: { x: number; y: number }) => at.x > 0 && at.y > 0 && at.x < d.board.lengthMm && at.y < d.board.widthMm;
    const setPress = (at: { x: number; y: number }, newtons: number) =>
      deviceStore.update((dev) => ({ ...dev, press: { xMm: at.x, yMm: at.y, newtons: Math.round(newtons) } }));
    const cancelHold = () => { if (hold) { clearTimeout(hold.timer); hold = null; } };
    /** A pointer that went down on a vent: lifted without moving, it asks about the vent. */
    let ventTap: { id: number; x0: number; y0: number; vent: 'inlet' | 'outlet' } | null = null;
    // Pressing or dragging a part leaves the camera ours; turning the view takes the camera over.
    const onDown = (e: PointerEvent) => {
      // Right and middle buttons belong to the menu and the view, not to a press or a drag.
      if (e.button > 0) return;
      hideHover();
      if (hold && e.pointerId !== hold.id) cancelHold();
      if (pressing && e.pointerId !== pressing.id) return;
      aim(e);
      const hit = ray.intersectObjects(partsGroup.children, true).find((h) => h.object.userData.partId);
      const at = toBoardMm(e);
      if (hit && at) {
        const p = d.parts.find((x) => x.id === hit.object.userData.partId)!;
        dragging = { pointer: e.pointerId, id: p.id, dx: at.x - p.xMm, dy: at.y - p.yMm, from: [p.xMm, p.yMm] };
        controls.enabled = false;
        renderer.domElement.style.cursor = 'grabbing';
        deviceStore.checkpoint();
        deviceStore.select(p.id);
        try { renderer.domElement.setPointerCapture(e.pointerId); } catch { /* the pointer may already be gone */ }
        return;
      }
      // The pour's inner edge: drag it toward or away from the patch to set the gap.
      const pour = d.antennaPour;
      if (pour && at && inBoard(at) && !e.shiftKey && onPourEdge(d, at.x, at.y)) {
        pourDrag = { pointer: e.pointerId, offset: outFromPatchMm(d, at.x, at.y) - pour.gapMm, from: pour.gapMm };
        heldTrace = 'pour';
        paintBase();
        controls.enabled = false;
        renderer.domElement.style.cursor = 'grabbing';
        deviceStore.checkpoint();
        try { renderer.domElement.setPointerCapture(e.pointerId); } catch { /* the pointer may already be gone */ }
        return;
      }
      if (at && inBoard(at) && e.button === 0 && e.shiftKey) { closeMenu(); pressAt(at); return; }
      // A vent is asked about with a tap; a drag from it turns the view.
      const tv = at && inBoard(at) ? null : targetAt(e).target;
      if (tv?.kind === 'vent') { ventTap = { id: e.pointerId, x0: e.clientX, y0: e.clientY, vent: tv.id }; takeOver(); return; }
      if (lensRef.current === 'flex' && at && inBoard(at) && e.shiftKey === false && e.button === 0 && e.altKey) {
        deviceStore.update((dev) => ({ ...dev, press: { xMm: at.x, yMm: at.y, newtons: dev.press?.newtons ?? 20 } }));
        return;
      }
      // Any lens: holding still on the board is a press (moving first is a turn of the view instead).
      if (at && inBoard(at) && e.button === 0 && !hold) {
        const id = e.pointerId;
        const near = nearestTrace(d, at.x, at.y, 1.2);
        // The press starts after 280 ms of holding still. A busy machine runs the timer late with the move that came
        // first still unread, so a late timer waits one short beat for it: distance moved decides, time only when none was.
        const down = performance.now();
        const press = (late: boolean) => {
          if (!hold || hold.id !== id) return;
          if (late && performance.now() - down > 400) { hold.timer = window.setTimeout(() => press(false), 60); return; }
          pressing = { id, start: performance.now(), movedAt: 0, from: { x0: hold.x0, y0: hold.y0, at: hold.at, trace: hold.trace, lens: lensRef.current } };
          controls.enabled = false;
          try { renderer.domElement.setPointerCapture(id); } catch { /* the pointer may already be gone */ }
          deviceStore.checkpoint();
          setPress(hold.at, 12);
          hold = null;
          navigator.vibrate?.(12);
        };
        hold = { id, x0: e.clientX, y0: e.clientY, at, trace: near && { id: near.id, seg: near.seg }, timer: window.setTimeout(() => press(true), 280) };
        return;
      }
      takeOver();
    };
    /** The pointer moved off where it went down before the hold became a press: reroute the trace under it, or turn the view. */
    const movedOff = (e: PointerEvent, tr: { id: string; seg: number } | null, at: { x: number; y: number }) => {
        if (tr) {
          const t = d.traces?.find((q) => q.id === tr.id);
          deviceStore.checkpoint();
          let bend = -1;
          deviceStore.update((dev) => { bend = grabBend(dev, tr.id, tr.seg, at.x, at.y); return dev; });
          if (t && bend >= 0) {
            rerouting = { pointer: e.pointerId, id: tr.id, bend, lenMm: traceLengthMm(d, t), strainMicro: strainOn(d, tr.id) };
            heldTrace = tr.id;
            controls.enabled = false;
            try { renderer.domElement.setPointerCapture(e.pointerId); } catch { /* the pointer may already be gone */ }
          }
        } else takeOver();
    };
    const onMove = (e: PointerEvent) => {
      if (hold && e.pointerId === hold.id && Math.hypot(e.clientX - hold.x0, e.clientY - hold.y0) > 8) {
        const { trace, at } = hold;
        cancelHold();
        movedOff(e, trace, at);
      }
      // A busy frame can fire the hold before a move that happened first is read: the move wins, and the press is taken back.
      if (pressing && e.pointerId === pressing.id && e.timeStamp < pressing.start && Math.hypot(e.clientX - pressing.from.x0, e.clientY - pressing.from.y0) > 8) {
        const { trace, at, lens: was } = pressing.from;
        pressing = null;
        deviceStore.undo();
        if (deviceStore.get().lens !== was) deviceStore.setLens(was);
        controls.enabled = true;
        movedOff(e, trace, at);
      }
      if (rerouting && e.pointerId === rerouting.pointer) {
        const at = toBoardMm(e);
        if (at && inBoard(at)) {
          const { id, bend } = rerouting;
          deviceStore.update((dev) => ({ ...dev, traces: dev.traces?.map((t) => (t.id === id ? { ...t, bends: t.bends.map((b, i) => (i === bend ? [Math.round(at.x * 2) / 2, Math.round(at.y * 2) / 2] as [number, number] : b)) } : t)) }));
        }
        return;
      }
      if (pourDrag && e.pointerId === pourDrag.pointer) {
        const at = toBoardMm(e);
        if (!at) return;
        const gapMm = pourGapForDrag(d, at.x, at.y, pourDrag.offset);
        if (gapMm !== d.antennaPour?.gapMm) deviceStore.update((dev) => (dev.antennaPour ? { ...dev, antennaPour: { ...dev.antennaPour, gapMm, sides: undefined } } : dev));
        return;
      }
      if (!e.buttons && !dragging && !pressing) showHover(e);
      if (pressing && e.pointerId === pressing.id) {
        // Moving the press means a new bend solve, so follow the finger a few times a second, not every event.
        const at = toBoardMm(e), now = performance.now(), cur = d.press;
        if (at && inBoard(at) && now - pressing.movedAt > 450 && (!cur || Math.hypot(at.x - cur.xMm, at.y - cur.yMm) >= 2)) {
          pressing.movedAt = now;
          setPress(at, pressNewtons());
        }
        return;
      }
      if (!dragging) return;
      const at = toBoardMm(e);
      if (!at) return;
      const id = dragging.id, dx = dragging.dx, dy = dragging.dy;
      deviceStore.update((dev) => ({
        ...dev,
        parts: dev.parts.map((p) => (p.id === id ? { ...p, xMm: Math.min(dev.board.lengthMm - p.wMm, Math.max(0, at.x - dx)), yMm: Math.min(dev.board.widthMm - p.dMm, Math.max(0, at.y - dy)) } : p)),
      }));
    };
    const pressNewtons = () => (pressing ? Math.min(40, 12 + 28 * ((performance.now() - pressing.start) / 1600)) : 12);
    const onUp = (e: PointerEvent) => {
      if (ventTap && e.pointerId === ventTap.id) {
        const { vent, x0, y0 } = ventTap;
        ventTap = null;
        if (e.type === 'pointerup' && Math.hypot(e.clientX - x0, e.clientY - y0) <= 8) gestures.emit({ kind: 'tap', id: vent });
      }
      if (hold && e.pointerId === hold.id) {
        // Let go before the hold became a press, without moving: a tap on the antenna or a trace asks about it.
        const target = onAntenna(hold.at) ? 'antenna' : hold.trace?.id;
        if (target && e.type === 'pointerup') gestures.emit({ kind: 'tap', id: target });
        cancelHold();
      }
      if (pourDrag) {
        if (e.pointerId !== pourDrag.pointer) return;
        // Let go of the pour's edge: if the gap changed, ask what that did to the tuning.
        const to = deviceStore.get().device.antennaPour?.gapMm;
        if (e.type === 'pointerup' && to !== undefined && to !== pourDrag.from) gestures.emit({ kind: 'pour', fromGapMm: pourDrag.from, toGapMm: to });
        pourDrag = null;
        heldTrace = null;
        paintBase();
        controls.enabled = true;
        return;
      }
      // A second finger lifting ends nothing but its own gesture.
      if (pressing && e.pointerId !== pressing.id) return;
      if (rerouting && e.pointerId !== rerouting.pointer) return;
      if (dragging && e.pointerId !== dragging.pointer) return;
      if (pressing) {
        // Land the press where the finger lifted, then let the bend solve run to the end once.
        const at = e.type === 'pointerup' ? toBoardMm(e) : null;
        if (at && inBoard(at)) setPress(at, d.press?.newtons ?? pressNewtons());
        deviceStore.sim.refineFlex();
        const p = deviceStore.get().device.press;
        if (p && e.type === 'pointerup') gestures.emit({ kind: 'press', xMm: p.xMm, yMm: p.yMm, newtons: p.newtons });
      }
      if (rerouting) {
        const t = deviceStore.get().device.traces?.find((q) => q.id === rerouting!.id);
        if (t && e.type === 'pointerup') gestures.emit({ kind: 'reroute', id: t.id, fromLenMm: rerouting.lenMm, toLenMm: traceLengthMm(deviceStore.get().device, t), fromStrainMicro: rerouting.strainMicro, toStrainMicro: strainOn(deviceStore.get().device, t.id) });
        rerouting = null;
        heldTrace = null;
        paintBase();
      }
      if (dragging && e.type === 'pointerup') {
        const p = deviceStore.get().device.parts.find((x) => x.id === dragging!.id);
        if (p) {
          const moved = Math.hypot(p.xMm - dragging.from[0], p.yMm - dragging.from[1]);
          gestures.emit(moved >= 2 ? { kind: 'drag', id: p.id, fromMm: dragging.from, toMm: [p.xMm, p.yMm] } : { kind: 'tap', id: p.id });
        }
      }
      pressing = null;
      dragging = null;
      controls.enabled = true;
    };
    renderer.domElement.addEventListener('pointerleave', hideHover);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onMenuKey);
    document.addEventListener('pointerdown', onDocDown, true);
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerup', onUp);
    renderer.domElement.addEventListener('pointercancel', onUp);
    renderer.domElement.addEventListener('wheel', takeOver, { passive: true });

    // ------------------------------------------------------------------ loop
    buildBoard();
    buildShell();
    if (calm) fadeCase();
    /** What the parts are built from: a change rebuilds them. */
    const partsKeyOf = (dev: Device) => JSON.stringify([dev.parts, dev.screws, dev.antenna]);
    let boardKey = JSON.stringify([d.board, d.caseMarginMm, d.art]);
    let partsKey = partsKeyOf(d);
    let caseKey = caseKeyOf(d);
    let traceKey = JSON.stringify([d.traces ?? null, d.antennaPour ?? null]);
    let startOvers = deviceStore.get().startOvers;
    const unsub = deviceStore.subscribe(() => {
      const wantCase = deviceStore.get().caseShown ? 1 : 0;
      if (wantCase !== caseFade.want) { caseFade.want = wantCase; if (calm) fadeCase(); }
      if (deviceStore.get().startOvers !== startOvers) {
        // Start over opens the board as a fresh page does: the camera is ours again, the opening turn plays and the
        // framing is worked out afresh, so a view the person pinched or turned off the board comes back.
        startOvers = deviceStore.get().startOvers;
        directed = true; t0 = -1; framed = false; framedFrom = null; openingTurned = false;
        // The labels go with the turn and come back where it ends.
        for (const a of anchors) if (a.el.classList.contains('device-tag')) { a.tag = null; delete a.el.dataset.crowded; }
        // The orbit limits as the board's size sets them, before any takeover widened or narrowed them.
        sizeCamera(sizeShown);
      }
      const next = deviceStore.get().device;
      if (next === d) return;
      d = next;
      const bk = JSON.stringify([d.board, d.caseMarginMm, d.art]);
      if (bk !== boardKey) {
        // A board of another size: frame its case, keeping the angle the person left the camera at.
        const size = caseSizeShare(d);
        const scale = size / sizeShown;
        sizeCamera(size);
        if (!directed && scale !== 1) { const offset = camera.position.clone().sub(controls.target).multiplyScalar(scale); controls.target.set(0, 2, 0); camera.position.copy(controls.target).add(offset); controls.update(); framedDistMm *= scale; }
        if (directed) placeCamera();
        // sizeCamera set the board's own limits: a touch screen's pinch limits go back on.
        applyOrbitLimits();
        boardKey = bk; buildBoard(); partsKey = partsKeyOf(d); caseKey = caseKeyOf(d); buildShell(); return; }
      const pk = partsKeyOf(d);
      if (pk !== partsKey) { partsKey = pk; traceKey = JSON.stringify([d.traces ?? null, d.antennaPour ?? null]); buildParts(); buildCase(); }
      const tk = JSON.stringify([d.traces ?? null, d.antennaPour ?? null]);
      if (tk !== traceKey) { traceKey = tk; paintBase(); }
      const ck = caseKeyOf(d);
      if (ck !== caseKey) { caseKey = ck; buildCase(); buildShell(); }
    });
    let viewW = 1, viewH = 1;
    /** Whether the field's shells or lines are wanted in the view now (they fade in after). */
    let fieldRoomWanted = false;
    /** How far the field view has faded in, 0 to 1. */
    let fieldShown = 0;
    /** The framing on show and the one it eases to (frameDevice). The first is taken at once, so the opening never shows a
     *  framing still on its way. */
    const framingNow = { scale: 1, offsetX: 0, offsetY: 0 }, framingWant = { ...framingNow };
    let framed = false, framedFrom: FramingInputs | null = null;
    const showFraming = () => {
      camera.setViewOffset(viewW, viewH, framingNow.offsetX, framingNow.offsetY, viewW, viewH);
      camera.updateProjectionMatrix();
      cam.fit = framingNow.scale;
      if (directed) placeCamera();
    };
    /** Where an element is laid out, px from the page's top left, before any transform. */
    const layoutBox = (e: HTMLElement): ScreenBox => {
      let x = 0, y = 0;
      for (let at: HTMLElement | null = e; at; at = at.offsetParent as HTMLElement | null) { x += at.offsetLeft; y += at.offsetTop; }
      return [x, y, x + e.offsetWidth, y + e.offsetHeight];
    };
    /**
     * The page's boxes over the view, px from its top left: what the device is kept clear of. A notes column with nothing
     * in it yet is left out. The panels and the legend that turn with the camera (--cam-az, --cam-pol in live.css) are
     * read as laid out, before their turn, so a turn of the view never moves the framing; the rest as drawn (a centered
     * bar is placed by its transform).
     */
    const pageBoxes = (): ScreenBox[] => {
      const view = el.getBoundingClientRect(), viewLaid = layoutBox(el), boxes: ScreenBox[] = [];
      for (const e of document.querySelectorAll<HTMLElement>(PAGE_BOXES)) {
        if (e.classList.contains('import-stack') && ![...e.children].some((c) => !c.classList.contains('visually-hidden') && c.getClientRects().length > 0)) continue;
        let box: ScreenBox;
        if (e.matches(TURNS_WITH_CAMERA)) { const r = layoutBox(e); box = [r[0] - viewLaid[0], r[1] - viewLaid[1], r[2] - viewLaid[0], r[3] - viewLaid[1]]; }
        else { const r = e.getBoundingClientRect(); box = [r.left - view.left, r.top - view.top, r.right - view.left, r.bottom - view.top]; }
        if (box[2] > box[0] && box[3] > box[1]) boxes.push(box);
      }
      return boxes;
    };
    /** What the framing is worked out from now (framingMoved): while the camera is ours, what is framed too. */
    const framingInputs = (boxes: ScreenBox[]): FramingInputs => ({ viewW, viewH, boxes, scene: directed ? JSON.stringify([caseKeyOf(d), boardKey, partsKey, fieldRoomWanted]) : null });
    /**
     * Fit the device (and the field's shells or lines while they show) in the room the page leaves: while the camera is
     * ours, at every pose of the opening move, worked out again when the page's boxes or what is framed change. Once the
     * person has taken the camera it keeps their distance and turn, and the view offset alone moves, only when a page
     * box comes, goes, moves or changes size (not on a turn, a lens or a case change).
     */
    const reframe = (boxes: ScreenBox[]) => {
      if (viewW < 2 || viewH < 2) return;
      const inputs = framingInputs(boxes);
      if (!framingMoved(framedFrom, inputs)) return;
      framedFrom = inputs;
      const look = directed ? { x: 0, y: CAMERA_TARGET_Y_MM, z: 0 } : controls.target;
      const points: Point3[] = framedCornersMm(d).map(([x, y, z]) => [x - look.x, y - look.y, z - look.z]);
      if (fieldRoomWanted) {
        // A little past the shells' and lines' reach, so their outer edge isn't cut by the screen's: their rim on the
        // board's plane and their crown.
        const reach = fieldReachMm() * 1.1, c = fieldCenter();
        for (let k = 0; k < 16; k++) { const a = (k / 16) * 2 * Math.PI; points.push([c.x + reach * Math.cos(a) - look.x, c.y - look.y, c.z + reach * Math.sin(a) - look.z]); }
        points.push([c.x - look.x, c.y + reach - look.y, c.z - look.z]);
      }
      if (directed) Object.assign(framingWant, frameDevice(viewW, viewH, boxes, points, OPENING_POSES));
      else {
        const rel = camera.position.clone().sub(controls.target), dist = rel.length();
        const centered = centerInRoom(viewW, viewH, boxes, points, { az: Math.atan2(rel.x, rel.z), polar: Math.acos(rel.y / dist), dist });
        if (centered) { framingWant.offsetX = centered.offsetX; framingWant.offsetY = centered.offsetY; }
      }
      if (!framed) { framed = true; Object.assign(framingNow, framingWant); showFraming(); }
    };
    const resize = () => {
      viewW = el.clientWidth; viewH = el.clientHeight;
      renderer.setSize(viewW, viewH, false);
      caseOutlineLine.resolution.set(viewW, viewH);
      camera.aspect = viewW / Math.max(1, viewH);
      // A new size is framed at once, not eased.
      framed = false; framedFrom = null;
      reframe(pageBoxes());
      showFraming();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    let raf = 0, frame = 0, t0 = -1, legendText = '', phoneCached = isPhone();
    /** Whether the directed camera's opening turn has ended (the labels wait for it). */
    let openingTurned = false;
    const tilt = { a: 0, p: 0 }, tiltShown = { a: 0, p: 0 };
    let captureTurnShown = 0;
    const sph = new THREE.Spherical(), relV = new THREE.Vector3();
    const orbitBy = (da: number, dp: number) => {
      relV.copy(camera.position).sub(controls.target);
      sph.setFromVector3(relV);
      sph.theta += da;
      sph.phi += dp;
      camera.position.copy(controls.target).add(relV.setFromSpherical(sph));
      camera.lookAt(controls.target);
    };
    const v = new THREE.Vector3();
    /** The board and its parts as screen rectangles, for the cards to keep clear of where they can. */
    const corner = new THREE.Vector3();
    const screenBox = (x0: number, y0: number, x1: number, y1: number, z: number): number[] => {
      const L = d.board.lengthMm, W = d.board.widthMm, r = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
        corner.set(x - L / 2, z, -(y - W / 2)).project(camera);
        const sx = ((corner.x + 1) / 2) * viewW, sy = ((1 - corner.y) / 2) * viewH;
        r[0] = Math.min(r[0], sx); r[1] = Math.min(r[1], sy); r[2] = Math.max(r[2], sx); r[3] = Math.max(r[3], sy);
      }
      return r;
    };
    const deviceOnScreen = (): Soft[] => [
      { r: screenBox(0, 0, d.board.lengthMm, d.board.widthMm, 0), weight: 0.5 },
      ...d.parts.map((p) => ({ r: screenBox(p.xMm, p.yMm, p.xMm + p.wMm, p.yMm + p.dMm, p.underside ? 0 : p.heightMm), weight: 1.0 })),
    ];
    const relayoutCards = () => layoutCards(anchors, viewW, viewH, deviceOnScreen());
    /** What the labels keep off, px: the board's top as drawn (in small cells, so the empty corners of its turned outline
     *  stay free), every part on it, round its base and its top (leaders keep off these too), and the fan as drawn
     *  (solids: no label or leader crosses it). */
    const deviceForLabels = (): { cells: ScreenBox[]; parts: ScreenBox[]; solids: Array<Array<[number, number]>> } => {
      const L = d.board.lengthMm, W = d.board.widthMm, top = d.board.thicknessMm / 2, cells: ScreenBox[] = [], parts: ScreenBox[] = [];
      for (let i = 0; i < LABEL_CELLS_ALONG; i++) for (let j = 0; j < LABEL_CELLS_ALONG * 2; j++) {
        const [x0, x1] = [(i * L) / LABEL_CELLS_ALONG, ((i + 1) * L) / LABEL_CELLS_ALONG], [y0, y1] = [(j * W) / (LABEL_CELLS_ALONG * 2), ((j + 1) * W) / (LABEL_CELLS_ALONG * 2)];
        cells.push(screenBox(x0, y0, x1, y1, top) as ScreenBox);
      }
      for (const p of d.parts) {
        if (p.underside) continue;
        const base = screenBox(p.xMm, p.yMm, p.xMm + p.wMm, p.yMm + p.dMm, top), up = screenBox(p.xMm, p.yMm, p.xMm + p.wMm, p.yMm + p.dMm, top + p.heightMm);
        parts.push([Math.min(base[0], up[0]), Math.min(base[1], up[1]), Math.max(base[2], up[2]), Math.max(base[3], up[3])]);
      }
      // The fan as drawn, its convex outline (its box would take in pins beside it): no label or leader crosses it, so
      // the blades show.
      const fanPlace = outsideFanPlace(d), fan: Array<[number, number]> = [];
      if (fanPlace) for (const [x, y, z] of fanCornersMm(fanPlace)) {
        corner.set(x, y, z).project(camera);
        fan.push([((corner.x + 1) / 2) * viewW, ((1 - corner.y) / 2) * viewH]);
      }
      return { cells, parts, solids: fan.length ? [convexOutline(fan)] : [] };
    };
    const stopCardDrag = dragCards(relayoutCards);
    // Dev only: where each frame's time goes (window.__prof()), to keep video takes smooth.
    const prof: Record<string, number[]> | null = import.meta.env.DEV ? {} : null;
    let pt = 0;
    const mark = (k: string) => { if (!prof) return; const n = performance.now(); (prof[k] ??= []).push(n - pt); if (prof[k].length > 600) prof[k].shift(); pt = n; };
    if (prof) (window as unknown as { __prof: () => unknown }).__prof = () => Object.fromEntries(Object.entries(prof).map(([k, v]) => { const x = v.slice().sort((a, b) => a - b); return [k, { p50: +x[x.length >> 1].toFixed(2), p95: +x[Math.floor(x.length * 0.95)].toFixed(2), max: +x[x.length - 1].toFixed(2) }]; }));
    let simScale = 1;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (prof) pt = performance.now();
      if (t0 < 0) t0 = now;
      const lensNow = lensRef.current, phoneNow = frame % 30 === 0 ? (phoneCached = isPhone()) : phoneCached;
      // A big imported board costs more per step: take fewer steps a frame so the page keeps its frame rate.
      const work = Math.min(1, Math.max(0.3, DEMO_AREA_MM2 / (d.board.lengthMm * d.board.widthMm)));
      // The solves share the frame with drawing: steps scale down when a slow machine spends more than SIM_BUDGET_MS
      // on them, so the picture keeps an even frame rate (an uneven one reads as stutter, worst in screen recordings).
      const simStart = performance.now();
      const airSteps = Math.max(1, Math.round(((lensNow === 'air' || lensNow === 'heat' || lensNow === 'all' ? 6 : 2) / (phoneNow ? 2 : 1)) * work * simScale));
      deviceStore.sim.tick(airSteps, Math.max(2, Math.round(12 * work * simScale)), Math.min(FLEX_BUDGET_MS, SIM_BUDGET_MS));
      airStepsRun += airSteps;
      const simMs = performance.now() - simStart;
      simScale = Math.min(1, Math.max(0.15, simScale * (simMs > SIM_BUDGET_MS ? 0.85 : simMs < SIM_BUDGET_MS * 0.6 ? 1.04 : 1)));
      mark('sim');
      frame++;
      deviceStore.ticked(frame % 12 === 0);
      mark('ticked');
      const fields = deviceStore.sim.fields();
      if (lensNow !== lensShown) { lensFrom = lensShown; lensShown = lensNow; fadeStart = calm ? -1e9 : now; }
      // A held scale belongs to one view of one board: another view or board starts both afresh (heat_scale.ts).
      const heatHold = heatHoldFor(scaleHold.heat, lensShown, deviceStore.get().generation);
      if (heatHold !== scaleHold.heat) { scaleHold.heat = heatHold; scaleHold.flex.key = ''; }
      const mix = clamp01((now - fadeStart) / FADE_MS);
      if (frame % 3 === 0 || mix < 1 || now - fadeStart < FADE_MS + 80) paint(fields, mix);
      mark('paint');
      bend(fields, lensNow);
      mark('bend');
      markPress(now);
      // The fan's arrow is the airflow's story, told in the views that show air; in the Device view it would only show
      // through the case wall (a fan blowing in has it just inside the wall). Set after fadeCase, which shows the case's pieces.
      for (const o of caseGroup.children) if (o.userData.fanArrow) o.visible = lensShown !== 'device';
      tickWand(now);
      advect(fields, lensNow, frame);
      mark('advect');
      // The field near the antenna fades in with the Radio lens. It is the stand-in patch's; once their own antenna is
      // solved, its current on their copper is the picture.
      const fieldAmt = fieldShown;
      const fieldWant = d.hasAntenna === false || ownAntennaSolvedFor(d) ? 0 : lensNow === 'radio' ? 1 : lensNow === 'all' && deviceStore.get().allShows.radio ? 0.55 : 0;
      const fieldNext = calm ? fieldWant : fieldAmt + (fieldWant - fieldAmt) * 0.1;
      fieldShown = fieldNext < 0.003 ? 0 : fieldNext;
      nearField.group.visible = fieldShown > 0;
      if (nearField.group.visible || fieldWant > 0) buildNearField(fields.antenna.f10GHz);
      fieldRoomWanted = fieldWant > 0 && fieldNeedsRoom();
      if (nearField.group.visible) {
        nearField.show(calm ? 0 : (now - t0) / 1000, fieldShown, camera.position);
      }
      // Fit the device in the room the page leaves it (the page's boxes move as panels come and go), easing to a new fit.
      // The boxes are read once for the framing and the labels.
      const boxesNow = frame % 10 === 0 ? pageBoxes() : null;
      if (boxesNow) reframe(boxesNow);
      if (Math.abs(framingWant.scale - framingNow.scale) > 1e-4 * framingNow.scale || Math.abs(framingWant.offsetX - framingNow.offsetX) > 0.2 || Math.abs(framingWant.offsetY - framingNow.offsetY) > 0.2) {
        const k = calm ? 1 : 0.12;
        framingNow.scale += (framingWant.scale - framingNow.scale) * k;
        framingNow.offsetX += (framingWant.offsetX - framingNow.offsetX) * k;
        framingNow.offsetY += (framingWant.offsetY - framingNow.offsetY) * k;
        showFraming();
      }
      // A held press keeps pressing harder.
      if (pressing && frame % 6 === 0 && d.press) { const n = Math.round(pressNewtons()); if (n !== d.press.newtons) setPress({ x: d.press.xMm, y: d.press.yMm }, n); }
      // Phone tilt: take back last frame's turn, let the camera move as usual, then add this frame's.
      tilt.a += (tiltWant.a - tilt.a) * 0.12; tilt.p += (tiltWant.p - tilt.p) * 0.12;
      if (captureTurnShown) orbitBy(-captureTurnShown, 0);
      if (tiltShown.a || tiltShown.p) orbitBy(-tiltShown.a, -tiltShown.p);
      // The opening move, then the camera holds still (a moving view kept the cards and their text drifting), until the
      // person takes the camera.
      if (sceneCapture.holdCamera && directed) takeOver();
      if (directed) {
        const u = calm ? 1 : easeOut(clamp01((now - t0) / INTRO_MS));
        openingTurned = u >= 1;
        Object.assign(cam, openingPose(u));
        const k = calm ? 1 : 0.05;
        focusNow.x += (focusWant.x - focusNow.x) * k; focusNow.z += (focusWant.z - focusNow.z) * k; focusNow.zoom += (focusWant.zoom - focusNow.zoom) * k;
        // The field's shells and lines are fitted in the room by the framing (reframe), so the camera only follows a focus.
        target.set(focusNow.x, CAMERA_TARGET_Y_MM, focusNow.z);
        cam.dist /= focusNow.zoom;
        placeCamera();
      } else {
        controls.update();
        if (takesTouch()) {
          // A two-finger drag pans the look point: it stays over the board, and the camera moves with it.
          const [x, y, z] = lookPointOnBoard([controls.target.x, controls.target.y, controls.target.z], d);
          if (x !== controls.target.x || y !== controls.target.y || z !== controls.target.z) {
            relV.set(x, y, z).sub(controls.target);
            controls.target.add(relV); camera.position.add(relV);
          }
        }
      }
      if (tiltOn && (Math.abs(tilt.a) > 1e-4 || Math.abs(tilt.p) > 1e-4)) { orbitBy(tilt.a, tilt.p); tiltShown.a = tilt.a; tiltShown.p = tilt.p; }
      else tiltShown.a = tiltShown.p = 0;
      captureTurnShown = sceneCapture.turnRad;
      if (captureTurnShown) orbitBy(captureTurnShown, 0);
      mark('pre-render');
      renderer.render(scene, camera);
      for (const tap of sceneCapture.afterRender) tap(renderer.domElement);
      mark('render');
      // The interface lives in the scene: cards and panels turn with the camera, and nearer cards sit larger and in front.
      const rel = camera.position.clone().sub(controls.target);
      const azDeg = (Math.atan2(rel.x, rel.z) - REST.az) * (180 / Math.PI), polDeg = (Math.acos(rel.y / rel.length()) - REST.polar) * (180 / Math.PI);
      if (Math.abs(azDeg - camAzShown) > 0.05 || Math.abs(polDeg - camPolShown) > 0.05) {
        camAzShown = azDeg; camPolShown = polDeg;
        rootStyle.setProperty('--cam-az', azDeg.toFixed(2));
        rootStyle.setProperty('--cam-pol', polDeg.toFixed(2));
      }
      const refDist = rel.length();
      // Pin callouts to their parts.
      const L = d.board.lengthMm, W = d.board.widthMm;
      for (const a of anchors) {
        let on = anchorPoint(d, a.target, v);
        let depth = 1;
        if (on) {
          const onBoard = v.x >= 0 && v.x <= L && v.y >= 0 && v.y <= W;
          v.set(v.x - L / 2, v.z - (onBoard ? shownAt(v.x, v.y) : 0), -(v.y - W / 2));
          depth = refDist / Math.max(1, v.distanceTo(camera.position));
          v.project(camera);
          on = v.z < 1;
        }
        if (on) {
          const sc = Math.round(Math.min(1.14, Math.max(0.82, depth)) * 100) / 100;
          if (sc !== a.s) { a.s = sc; a.el.style.setProperty('--depth-scale', String(sc)); a.el.style.zIndex = String(Math.round(sc * 100)); }
        }
        if (on !== a.shown) { a.shown = on; a.el.style.visibility = on ? 'visible' : 'hidden'; }
        if (!on) continue;
        const x = Math.round(((v.x + 1) / 2) * viewW * 2) / 2, y = Math.round(((1 - v.y) / 2) * viewH * 2) / 2;
        if (x !== a.x || y !== a.y) { a.x = x; a.y = y; a.el.style.transform = `translate(${x}px, ${y}px)`; }
      }
      // Keep cards off each other: a few times a second, each shown card takes the side of its pin that overlaps the
      // cards already placed (and the screen edge) least, staying where it is unless another side is clearly clearer.
      mark('anchors');
      if (boxesNow && anchors.size) {
        relayoutCards();
        // The labels wait for the opening turn to end, so they come in once, where they stay, rather than slide with it.
        if (!directed || openingTurned) {
          const { cells, parts, solids } = deviceForLabels();
          layoutTags(anchors, { boardTop: cells, keepOff: [...parts, ...boxesNow], leaderKeepOff: parts, solids }, viewW, viewH);
        }
      }
      mark('relayout');
      // The legend's ends, a few times a second.
      if (frame % 12 === 0 && legendLo.current && legendHi.current && legendNote.current) {
        let lo = 'low', hi = 'peak', note = '';
        if (lensShown === 'heat' || lensShown === 'all') { lo = `${scale.lo.toFixed(0)} °C`; hi = `${scale.hi.toFixed(0)} °C`; note = scale.heatNote; }
        else if (lensShown === 'flex') { lo = '0'; hi = `${scale.hi.toFixed(0)} µε`; note = scale.gain > 0 ? `Bend drawn ${scale.gain >= 10 ? scale.gain.toFixed(0) : scale.gain.toFixed(1)}× larger` : ''; }
        else if (lensShown === 'air') {
          const moving = airMoving(d);
          lo = `${scale.lo.toFixed(0)} °C`; hi = moving ? `${scale.hi.toFixed(0)} °C` : '';
          note = moving ? 'Streaks move with the air, colored by its warmth' : 'No air moving';
        }
        else if (fieldShown > 0) note = `${NEAR_FIELD_STYLES.find((x) => x.style === nearField.style)!.says}. Estimated from the patch's edges.`;
        const text = `${lo}|${hi}|${note}`;
        if (text !== legendText) { legendText = text; legendLo.current.textContent = lo; legendHi.current.textContent = hi; legendNote.current.textContent = note; }
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      stopCardDrag();
      cancelAnimationFrame(raf);
      unsub();
      ro.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('pointerleave', hideHover);
      clearInterval(hoverTick);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onMenuKey);
      document.removeEventListener('pointerdown', onDocDown, true);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('pointercancel', onUp);
      cancelHold();
      renderer.domElement.removeEventListener('wheel', takeOver);
      stopTouchWatch();
      for (const g of [boardGroup, partsGroup, caseGroup, pressGroup]) disposeTree(g);
      nearField.dispose();
      // The shell's own shape stays in meshRegistry for the next mount; its drawn copies and edge lines are this view's.
      disposeTree(shellGroup);
      shellShadowMat.alphaMap?.dispose();
      trailGeo.dispose();
      headGeo.dispose();
      floor.geometry.dispose();
      floorMat.map?.dispose();
      texture.dispose();
      sprite.dispose();
      envTarget.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      sceneCapture.canvas = null;
    };
  }, []);

  const legendDevice = useDevice((st) => st.device);
  const nearFieldStyle = useDevice((st) => st.nearField);
  const allShowsRadio = useDevice((st) => st.allShows.radio);
  useOwnAntennaCheck(); // re-render when the antenna solve finishes
  const ownSolved = ownSolveOf(legendDevice);
  // Copper with no current solved on it yet has no scale to explain.
  const copperUnsolved = lens === 'radio' && !ownSolved && !!antennaShownAsCopper(legendDevice);
  const fieldOnShow = legendDevice.hasAntenna !== false && !ownSolved && (lens === 'radio' || (lens === 'all' && allShowsRadio));
  return (
    <div ref={host} className="device-scene">
      <div ref={hoverRef} className="hover-read" hidden aria-hidden="true" />
      <div ref={menuRef} className="part-menu" role="menu" hidden />
      <div className={`lens-legend lens-legend-${lens}`} aria-hidden="true" style={lens === 'device' ? { display: 'none' } : undefined}>
        <span className="lens-legend-title">{lens === 'radio' && legendDevice.ownAntenna ? radioLegend(legendDevice, legendDevice.ownAntenna, !!ownSolved) : LEGEND[lens].title}</span>
        <span className="lens-legend-bar" style={copperUnsolved ? { display: 'none' } : { background: LEGEND[lens].bar }} />
        {/* Hidden, not taken out: the frame loop writes the ends and the note in place. */}
        <span className="lens-legend-ends" style={copperUnsolved ? { display: 'none' } : undefined}><span ref={legendLo} /><span ref={legendHi} /></span>
        <span className="lens-legend-note" ref={legendNote} />
      </div>
      {/* The radio view's own control: on an upright phone it sits in the dock right above the view tabs, and turned
          sideways under the heading, each in its place in the bench's markup (and so in the order Tab takes). */}
      {fieldOnShow && (
        <InPhoneSlot id={VIEW_CONTROLS_ID} sidewaysToo>
          <div className="field-style-switch" role="group" aria-label="How to draw the field near the antenna">
            {NEAR_FIELD_STYLES.map(({ style, label, says }) => (
              <button key={style} type="button" aria-pressed={nearFieldStyle === style} title={says} onClick={() => deviceStore.setNearField(style)}>{label}</button>
            ))}
          </div>
        </InPhoneSlot>
      )}
    </div>
  );
}
