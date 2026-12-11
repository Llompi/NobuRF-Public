/**
 * The one patch a Live screen is about. The model's answer seeds it (the
 * Patch component's props); dragging and sliders change it; every view reads
 * it and redraws from the estimate. Nothing here waits on the model.
 */
import { useSyncExternalStore } from 'react';
import { inputImpedance, patchModel, type PatchGeometry, type PatchModel } from './patch_estimate';

export interface LiveState {
  geometry: PatchGeometry;
  /** The frequency the person asked for, GHz, or null. */
  targetGHz: number | null;
  model: PatchModel;
  /** Milliseconds the last full redraw of the estimate took, measured in the views. */
  lastEstimateMs: number | null;
  /** The real solve of the current geometry, when one has run. */
  check: CheckState;
  /** The dimension a view is pointing at (hovered in "what moves it"), drawn highlighted on the patch. */
  highlight: Dimension | null;
  /** The band the person must cover, GHz, when they gave one. */
  band: [number, number] | null;
  /**
   * The last real solve's resonance over the estimate's, for the board it ran
   * on. While the patch stays on that board and near that size, the estimate
   * is shown scaled by it ("anchored to the solve").
   */
  anchor: Anchor | null;
}

export type Dimension = 'lMm' | 'wMm' | 'hMm' | 'epsR' | 'feedXMm';

export interface Anchor { ratio: number; geometry: PatchGeometry }

/** The anchor holds while the board is the same and L, W are within 10 % of the solved patch. */
export function anchorHolds(a: Anchor | null, g: PatchGeometry): a is Anchor {
  if (!a) return false;
  const s = a.geometry;
  return Math.abs(s.epsR - g.epsR) < 1e-9 && Math.abs(s.hMm - g.hMm) < 1e-9 && Math.abs(s.tanDelta - g.tanDelta) < 1e-9
    && Math.abs(g.lMm / s.lMm - 1) <= 0.1 && Math.abs(g.wMm / s.wMm - 1) <= 0.1;
}

export type CheckState =
  | { status: 'idle' }
  | { status: 'running'; geometryKey: string; progress: number; label: string }
  | { status: 'done'; geometryKey: string; solvedPeakGHz: number; estimatePeakGHz: number; fGHz: number[]; s11Db: number[]; seconds: number; solver: string }
  | { status: 'error'; geometryKey: string; message: string };

export const DEFAULT_GEOMETRY: PatchGeometry = { lMm: 28.5, wMm: 38, hMm: 1.6, epsR: 4.4, tanDelta: 0.02, feedXMm: 8, feedYMm: 0 };

export function geometryKey(g: PatchGeometry): string {
  return [g.lMm, g.wMm, g.hMm, g.epsR, g.tanDelta, g.feedXMm, g.feedYMm].map((v) => v.toFixed(3)).join('|');
}

/** Keep a geometry the model can draw: positive sizes, probe on the patch. */
export function clampGeometry(g: PatchGeometry): PatchGeometry {
  const lMm = Math.min(300, Math.max(2, g.lMm));
  const wMm = Math.min(300, Math.max(2, g.wMm));
  return {
    lMm, wMm,
    hMm: Math.min(20, Math.max(0.1, g.hMm)),
    epsR: Math.min(20, Math.max(1, g.epsR)),
    tanDelta: Math.min(0.1, Math.max(0, g.tanDelta)),
    feedXMm: Math.min(lMm / 2, Math.max(0.5, g.feedXMm)),
    feedYMm: Math.min(wMm / 2 - 0.5, Math.max(-wMm / 2 + 0.5, g.feedYMm)),
  };
}

let state: LiveState = { geometry: DEFAULT_GEOMETRY, targetGHz: null, model: patchModel(DEFAULT_GEOMETRY), lastEstimateMs: null, check: { status: 'idle' }, highlight: null, band: null, anchor: null };
const listeners = new Set<() => void>();

function set(next: Partial<LiveState>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export const live = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  setGeometry(partial: Partial<PatchGeometry>) {
    const geometry = clampGeometry({ ...state.geometry, ...partial });
    if (geometryKey(geometry) === geometryKey(state.geometry)) return;
    set({ geometry, model: patchModel(geometry) });
  },
  setTarget(targetGHz: number | null) {
    set({ targetGHz });
  },
  setEstimateMs(ms: number) {
    state = { ...state, lastEstimateMs: ms }; // no re-render: shown on the next one
  },
  setCheck(check: CheckState) {
    set({ check });
  },
  setHighlight(highlight: Dimension | null) {
    if (highlight !== state.highlight) set({ highlight });
  },
  setBand(band: [number, number] | null) {
    set({ band });
  },
  setAnchor(anchor: Anchor | null) {
    set({ anchor });
  },
};

export function useLive<T>(select: (s: LiveState) => T): T {
  return useSyncExternalStore(live.subscribe, () => select(live.get()));
}

/**
 * The length that puts TM10 on a frequency, other sizes held: f10 falls as L
 * grows, so bisection on the estimate itself. Instant; it is the estimate's
 * answer, not a solved one.
 */
export function lengthForGHz(g: PatchGeometry, fGHz: number): number | null {
  const f = (l: number) => patchModel({ ...g, lMm: l, feedXMm: Math.min(g.feedXMm, l / 2) }).f10GHz;
  let lo = 2, hi = 300;
  if (f(lo) < fGHz || f(hi) > fGHz) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > fGHz) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Balanis eq. 14-6: the width that radiates well at f, mm. */
export function widthForGHz(fGHz: number, epsR: number): number {
  return (299.792458 / (2 * fGHz)) * Math.sqrt(2 / (epsR + 1));
}

/**
 * The probe inset where the estimate's input resistance at TM10 is 50 ohm,
 * searched from the edge toward the center (R falls there as cos^2); the
 * edge itself when even the edge reads below 50 ohm.
 */
export function insetFor50(g: PatchGeometry): number {
  const r = (x: number) => {
    const m = patchModel({ ...g, feedXMm: x, feedYMm: 0 });
    return inputImpedance(m, m.f10GHz).re;
  };
  let lo = 0.5, hi = g.lMm / 2 - 0.5;
  if (r(lo) <= 50) return lo;
  if (r(hi) >= 50) return hi;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (r(mid) > 50) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** A geometry from what the model gave: sizes it left out come from the estimate, for the target. */
export function seedGeometry(
  given: { epsR: number; hMm: number; tanDelta?: number; targetGHz: number | null; lMm?: number; wMm?: number; feedXMm?: number },
  current: PatchGeometry,
): PatchGeometry {
  const ok = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const tanDelta = typeof given.tanDelta === 'number' && given.tanDelta >= 0 ? given.tanDelta : current.tanDelta;
  const f = given.targetGHz;
  const wMm = ok(given.wMm) ? given.wMm : f ? widthForGHz(f, given.epsR) : current.wMm;
  let g: PatchGeometry = clampGeometry({ ...current, epsR: given.epsR, hMm: given.hMm, tanDelta, wMm, lMm: ok(given.lMm) ? given.lMm : current.lMm, feedYMm: 0 });
  if (!ok(given.lMm) && f) g = clampGeometry({ ...g, lMm: lengthForGHz(g, f) ?? g.lMm });
  return clampGeometry({ ...g, feedXMm: ok(given.feedXMm) ? given.feedXMm : insetFor50(g) });
}
