/**
 * Taking the work away from the bench: a picture of each view in one zip and a
 * short clip of the view on screen, saved beside the scene file. This module is
 * the plain part (which views, file names, captions, the zip, whether this
 * browser can record a clip), so it runs in tests; capture.ts draws and records.
 */
import { TRUST_WORD, viewTrust, type OwnSolve } from './view_trust';
import { zipSync } from 'fflate';
import { airMoving, antennaShownAsCopper, showsRadio, type Device } from './device';
import type { AllShows, Lens } from './state';

export const VIEW_NAME: Record<Lens, string> = { device: 'Device', all: 'All', radio: 'Radio', heat: 'Heat', air: 'Air', flex: 'Flex' };

/** The views pictured, in the order of the lens keys 1 to 5; Radio only when the board has an antenna. */
export function picturedViews(d: Device): Lens[] {
  return (['all', 'radio', 'heat', 'air', 'flex'] as const).filter((lens) => lens !== 'radio' || showsRadio(d));
}

/** The board's name as people read it on a picture. */
export const boardName = (d: Device) => d.name ?? 'Demo sensor board';

/** The start of every file name saved from this board: its name in lowercase letters, digits and single hyphens. */
export function fileBase(d: Device): string {
  const base = (d.name ?? '').toLowerCase().replace(/[^a-z0-9_]+/g, '-').replace(/^-+|-+$/g, '');
  return base || 'noburf-live';
}

export const viewFileName = (d: Device, lens: Lens) => `${fileBase(d)}-${lens}.png`;
export const viewsZipName = (d: Device) => `${fileBase(d)}-views.zip`;
export const clipFileName = (d: Device, lens: Lens) => `${fileBase(d)}-${lens}.webm`;

const ALL_WORDS: Record<keyof AllShows, string> = { heat: 'heat', radio: 'signal', air: 'airflow', flex: 'bending' };

/** What a view shows, in a few plain words. */
export function viewShows(d: Device, lens: Lens, allShows: AllShows, ownAntennaSolved: OwnSolve | null): string {
  switch (lens) {
    case 'device': return 'The board and its parts';
    case 'heat': return 'Board temperature, brighter is hotter';
    case 'air': return airMoving(d) ? 'Air through the case, colored by its warmth' : 'Air warmth, no air moving';
    case 'flex': return d.press ? `Board strain under a ${d.press.newtons} N press, bend drawn larger` : 'Board strain, nothing pressing the board';
    case 'radio':
      if (!ownAntennaSolved && antennaShownAsCopper(d)) return `${d.ownAntenna!.ref}, the antenna in the board's own copper, not solved yet`;
      return ownAntennaSolved ? 'Current on your antenna, brighter copper carries more' : d.ownAntenna ? 'Stand-in patch current, not your antenna' : 'Patch current, brighter carries more';
    case 'all': {
      const words = (Object.keys(ALL_WORDS) as Array<keyof AllShows>).filter((v) => allShows[v]).map((v) => ALL_WORDS[v]);
      if (words.length === 0) throw new Error('the All view is set to show nothing');
      const listed = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0];
      return `${listed[0].toUpperCase()}${listed.slice(1)} ${words.length > 1 ? 'together' : 'only'}`;
    }
  }
}

/** The one line burned into a picture or a clip: board, view, how far to trust it, and what the view shows. */
export function viewCaption(d: Device, lens: Lens, allShows: AllShows, ownAntennaSolved: OwnSolve | null): string {
  const trust = viewTrust(lens, d, ownAntennaSolved, allShows.radio);
  return `${boardName(d)} · ${VIEW_NAME[lens]}${trust ? ` · ${TRUST_WORD[trust.kind]}` : ''} · ${viewShows(d, lens, allShows, ownAntennaSolved)}`;
}

/** The pictures as one zip. PNG is already compressed, so the zip stores them as they are. */
export function viewsZip(pictures: Array<{ name: string; png: Uint8Array }>): Uint8Array {
  if (pictures.length === 0) throw new Error('no pictures to put in the zip');
  return zipSync(Object.fromEntries(pictures.map((p) => [p.name, [p.png, { level: 0 }]])));
}

export const CLIP_SECONDS = 7;
/** How far the clip swings the camera each way around the board, radians (about 20 degrees). */
export const CLIP_SWING_RAD = 0.35;
/** The camera's turn t seconds into the clip: one slow swing out and back, so the clip ends where it began and loops. */
export const clipTurnRad = (tSeconds: number) => CLIP_SWING_RAD * Math.sin((2 * Math.PI * Math.min(Math.max(tSeconds, 0), CLIP_SECONDS)) / CLIP_SECONDS);

/** WebM types to record, best first. */
const WEBM_TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export type ClipSupport = { ok: true; mimeType: string } | { ok: false; why: string };

/** Whether this browser can record the view as WebM: MediaRecorder, a canvas that streams, and a WebM type it records. */
export function clipSupport(recorder: { isTypeSupported(type: string): boolean } | undefined, canvasStreams: boolean): ClipSupport {
  if (!recorder || !canvasStreams) return { ok: false, why: 'This browser cannot record video, so there is no clip to save.' };
  const mimeType = WEBM_TYPES.find((t) => recorder.isTypeSupported(t));
  return mimeType ? { ok: true, mimeType } : { ok: false, why: 'This browser does not record WebM video, so there is no clip to save.' };
}
