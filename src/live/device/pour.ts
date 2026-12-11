/**
 * The copper pour near the patch, as the cards and the scripted screens see it: where a callout on it pins, what it
 * reads, and when it pulls the antenna enough to be worth pointing at. Copper near a small antenna is common in
 * shipping products and costs little; the question is how close is too close, so this only speaks up when the pour
 * eats a good share of the room the antenna has above the band's lower edge. The physics is pourShift in moves.ts.
 */
import type { Device } from './device';
import type { LensReading } from './lens_read';
import { antennaGHz, RADIO_BAND } from './moves';

/** How far the pour pulls the antenna down, MHz (0 with no pour). */
export function pourPullMHz(d: Device): number {
  if (!d.antennaPour || d.hasAntenna === false) return 0;
  return (antennaGHz({ ...d, antennaPour: null }) - antennaGHz(d)) * 1000;
}

/**
 * Whether the pour is close enough to point at: it pulls the antenna down by more than half its margin to the band's
 * lower edge. The margin is the room the patch has above that edge without the pour, and never less than a centered
 * antenna would have (half the band), so a patch tuned near the edge is not flagged for copper that barely touches it.
 */
export function pourMatters(d: Device): boolean {
  if (!d.antennaPour || d.hasAntenna === false) return false;
  const roomMHz = (antennaGHz({ ...d, antennaPour: null }) - RADIO_BAND[0]) * 1000;
  const marginMHz = Math.max(roomMHz, (RADIO_BAND[1] - RADIO_BAND[0]) * 500);
  return pourPullMHz(d) > marginMHz / 2;
}

/**
 * Where a callout on the pour pins, as (x mm, y mm, height mm): the pour's inner edge facing one of the patch's
 * radiating edges (the ends of its resonant length, along x), at its middle. Of the two, the one toward the middle of
 * the board, where there is room for the card. Null with no pour or no antenna.
 */
export function pourAnchor(d: Device): [number, number, number] | null {
  if (!d.antennaPour || d.hasAntenna === false) return null;
  const a = d.antenna, g = Math.max(0, d.antennaPour.gapMm);
  const inboard = a.xMm + a.lMm / 2 < d.board.lengthMm / 2;
  return [inboard ? a.xMm + a.lMm + g : a.xMm - g, a.yMm + a.wMm / 2, 0.3];
}

/** A callout's reading on the pour: the gap, with the pull it costs the antenna ("1.5 mm gap · −38 MHz"). */
export function pourReading(d: Device): LensReading | null {
  if (!d.antennaPour || d.hasAntenna === false) return null;
  // Copper beside the long edges can push the antenna up a little; say which way it moved.
  // Rounded to 10 MHz: the solver comparison backs the pull to about ±1 %, not to the megahertz.
  const pull = 10 * Math.round(pourPullMHz(d) / 10);
  return { label: pull === 0 ? 'gap · about 0 MHz' : `gap · about ${pull > 0 ? `−${pull}` : `+${-pull}`} MHz`, value: Math.max(0, d.antennaPour.gapMm), unit: 'mm', digits: 1 };
}
