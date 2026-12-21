import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { demoDevice, type Device } from '../src/live/device/device';
import type { AllShows } from '../src/live/device/state';
import {
  CLIP_SECONDS, CLIP_SWING_RAD, clipFileName, clipSupport, clipTurnRad, fileBase, picturedViews, viewCaption, viewFileName, viewsZip, viewsZipName,
} from '../src/live/device/take_away';

const everything: AllShows = { heat: true, radio: true, air: true, flex: true };
const named = (name: string): Device => ({ ...demoDevice(), name });

describe('taking the views away', () => {
  it('pictures Radio only on a board with an antenna', () => {
    expect(picturedViews(demoDevice())).toEqual(['all', 'radio', 'heat', 'air', 'flex']);
    expect(picturedViews({ ...demoDevice(), hasAntenna: false })).toEqual(['all', 'heat', 'air', 'flex']);
  });

  it('names files after the board, in plain lowercase', () => {
    const d = named('Sensor, rev "B"');
    expect(fileBase(d)).toBe('sensor-rev-b');
    expect(viewFileName(d, 'heat')).toBe('sensor-rev-b-heat.png');
    expect(viewsZipName(d)).toBe('sensor-rev-b-views.zip');
    expect(clipFileName(d, 'air')).toBe('sensor-rev-b-air.webm');
    expect(fileBase({ ...demoDevice(), name: undefined })).toBe('noburf-live');
    expect(fileBase(named('***'))).toBe('noburf-live');
  });

  it('captions each picture with the board, the view and what it shows, on one line', () => {
    const d = named('Tracker v2');
    expect(viewCaption(d, 'heat', everything, null)).toBe('Tracker v2 · Heat · Estimated · Board temperature, brighter is hotter');
    expect(viewCaption(d, 'all', everything, null)).toBe('Tracker v2 · All · Estimated · Heat, signal, airflow and bending together');
    expect(viewCaption(d, 'all', { heat: false, radio: false, air: true, flex: false }, null)).toBe('Tracker v2 · All · Estimated · Airflow only');
    expect(viewCaption(d, 'flex', everything, null)).toBe('Tracker v2 · Flex · Estimated · Board strain, nothing pressing the board');
    expect(viewCaption({ ...d, press: { xMm: 10, yMm: 10, newtons: 20 } }, 'flex', everything, null)).toBe('Tracker v2 · Flex · Estimated · Board strain under a 20 N press, bend drawn larger');
    expect(viewCaption({ ...d, inletMps: 0 }, 'air', everything, null)).toBe('Tracker v2 · Air · Estimated · Air warmth, no air moving');
    expect(viewCaption({ ...demoDevice(), name: undefined }, 'radio', everything, null)).toBe('Demo sensor board · Radio · Estimated · Patch current, brighter carries more');
    for (const lens of picturedViews(d)) expect(viewCaption(d, lens, everything, null)).not.toMatch(/\n|—|–| - /);
  });

  it('refuses an All view set to show nothing', () => {
    expect(() => viewCaption(demoDevice(), 'all', { heat: false, radio: false, air: false, flex: false }, null)).toThrow(/nothing/);
  });

  it('zips one PNG per view, byte for byte', () => {
    const png = (n: number) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, n]);
    const zip = unzipSync(viewsZip([{ name: 'board-heat.png', png: png(1) }, { name: 'board-air.png', png: png(2) }]));
    expect(Object.keys(zip).sort()).toEqual(['board-air.png', 'board-heat.png']);
    expect(Array.from(zip['board-heat.png'])).toEqual(Array.from(png(1)));
    expect(Array.from(zip['board-air.png'])).toEqual(Array.from(png(2)));
    expect(() => viewsZip([])).toThrow();
  });

  it('swings the camera out and back, so the clip loops', () => {
    expect(clipTurnRad(0)).toBe(0);
    expect(Math.abs(clipTurnRad(CLIP_SECONDS))).toBeLessThan(1e-12);
    expect(clipTurnRad(CLIP_SECONDS / 4)).toBeCloseTo(CLIP_SWING_RAD, 12);
    expect(clipTurnRad(CLIP_SECONDS * 3)).toBe(clipTurnRad(CLIP_SECONDS));
    expect(CLIP_SECONDS).toBeGreaterThanOrEqual(6);
    expect(CLIP_SECONDS).toBeLessThanOrEqual(8);
  });

  it('records a clip only where the browser can record WebM, and says why not otherwise', () => {
    const records = (types: string[]) => ({ isTypeSupported: (t: string) => types.includes(t) });
    expect(clipSupport(records(['video/webm;codecs=vp9', 'video/webm']), true)).toEqual({ ok: true, mimeType: 'video/webm;codecs=vp9' });
    expect(clipSupport(records(['video/webm']), true)).toEqual({ ok: true, mimeType: 'video/webm' });
    const noRecorder = clipSupport(undefined, true), noStream = clipSupport(records(['video/webm']), false), noWebm = clipSupport(records(['video/mp4']), true);
    for (const answer of [noRecorder, noStream, noWebm]) expect(answer.ok).toBe(false);
    expect(noRecorder).toEqual({ ok: false, why: 'This browser cannot record video, so there is no clip to save.' });
    expect(noWebm).toEqual({ ok: false, why: 'This browser does not record WebM video, so there is no clip to save.' });
  });
});
