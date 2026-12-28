/**
 * The top of the Heat color scale, which the legend reads out and the board's colors are painted on.
 *
 * It holds while you stay in the view, so a fix that cools reads as cooler colors, not as the same picture rescaled
 * (the Fable review of v20: after three cooling fixes the board looked hotter). Since the top can then sit well above
 * the board, the legend also says how hot the board is now (hottestNowNote). A new setting (the room's air, the sun)
 * is a new picture, so its scale starts afresh and follows the board while it settles to that setting (a board coming
 * back indoors is still hot for a while), holding again once the top has gone SETTLED_PAINTS paints without falling
 * SETTLE_STEP_C below its lowest since. Another view, or another board, starts a fresh hold (heatHoldFor).
 *
 * What the hold keeps is a peak the board has kept for PEAK_KEPT_STEPS of the air's steps. A change that starts the
 * case's air again (a fan put on) leaves the board a few paints with no air moving over it, and its peak bumps up
 * (2.5 °C on the ESP32 Thing in its video case at a desktop's steps, 6 °C at a phone's; LAPTOP-BATCH-RESULTS.md point
 * 5): a hold that kept the bump read 74 °C with the fan on, above the 72 °C the board had settled at before it. Above
 * the kept top the scale still follows the board, so it follows the bump while it lasts and nothing drawn runs past the
 * scale's end. Counted in the air's steps, not in paints, so a slow machine (fewer steps a frame) lets the same bump go.
 */

const SETTLED_PAINTS = 40;
const SETTLE_STEP_C = 0.05;
export const PEAK_KEPT_STEPS = 120;
/** The legend names the board's hottest now once the held top is this far above it. */
export const HOTTEST_NOTE_GAP_C = 2;

export interface HeatScaleHold {
  /** The view on show and the board (deviceStore's generation) the hold belongs to. */
  shownFor: string;
  /** The setting (room air and sun) the top was set under: null until the first paint. */
  setting: string | null;
  /** The kept top: the highest peak the board has kept for PEAK_KEPT_STEPS since the hold or its setting began. */
  top: number;
  /** Paints left before the top holds again after a new setting, and the lowest peak since that setting. */
  settling: number;
  lowest: number;
  /** The board's peak at each paint over the last PEAK_KEPT_STEPS air steps. */
  recentPeaks: Array<{ step: number; peakC: number }>;
}

const newHeatScaleHold = (shownFor: string): HeatScaleHold => ({ shownFor, setting: null, top: -Infinity, settling: 0, lowest: Infinity, recentPeaks: [] });

/** The hold for this frame, asked every frame whether or not heat is painted: the same one while the view (lens) and the
 *  board (generation) stay, a fresh one once either changes. So going back to Heat (with reduced motion nothing is
 *  painted under the other view to show the change), Start over and a new board loaded in Heat each start afresh. */
export function heatHoldFor(hold: HeatScaleHold | null, lens: string, generation: number): HeatScaleHold {
  const shownFor = `${lens}|${generation}`;
  return hold?.shownFor === shownFor ? hold : newHeatScaleHold(shownFor);
}

/** The scale's top for this paint: the board's peak now (peakC), under this setting, after airSteps steps of the air
 *  since the page opened. */
export function heldHeatTop(hold: HeatScaleHold, peakC: number, setting: string, airSteps: number): number {
  if (hold.setting === null) hold.setting = setting;
  else if (hold.setting !== setting) Object.assign(hold, { setting, settling: SETTLED_PAINTS, lowest: peakC });
  if (hold.settling > 0) {
    if (peakC < hold.lowest - SETTLE_STEP_C) { hold.lowest = peakC; hold.settling = SETTLED_PAINTS; } else hold.settling--;
    hold.recentPeaks = [];
    hold.top = peakC;
    return hold.top;
  }
  hold.recentPeaks.push({ step: airSteps, peakC });
  while (hold.recentPeaks[0].step < airSteps - PEAK_KEPT_STEPS) hold.recentPeaks.shift();
  hold.top = Math.max(hold.top, Math.min(...hold.recentPeaks.map((p) => p.peakC)));
  return Math.max(hold.top, peakC);
}

/** The line under the legend while the held top (topC, from heldHeatTop) sits more than HOTTEST_NOTE_GAP_C above the
 *  board's peak now (peakC): the hottest now, so a 72 °C top over a board cooled to 54 °C doesn't read as a 72 °C board.
 *  Empty otherwise, a top that follows the board (one rising, or a bump) included. */
export const hottestNowNote = (topC: number, peakC: number): string => (topC - peakC > HOTTEST_NOTE_GAP_C ? `Hottest now ${peakC.toFixed(0)} °C` : '');
