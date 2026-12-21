/**
 * Pictures and clips of the 3D view, made in the browser. Each frame is taken
 * right after the scene draws it (sceneCapture.afterRender), copied onto a 2D
 * canvas over the page's background, with one caption line and the wordmark
 * burned in, so a picture still says what it shows once it leaves the app.
 * The clip records that 2D canvas with MediaRecorder while the camera swings
 * slowly around the board and back.
 */
import { ownSolveOf } from '../own_antenna_check';
import { FADE_MS, sceneCapture } from './scene3d';
import { deviceStore, type Lens } from './state';
import { CLIP_SECONDS, clipTurnRad, picturedViews, viewCaption, viewFileName, viewsZip, type ClipSupport } from './take_away';

/** How long a view settles before its picture: the lens fade, then time for the air streaks to fill in. */
const VIEW_SETTLE_MS = FADE_MS + 650;
/** The view counts as stopped when no frame comes for this long (a browser stops drawing a tab in the background). */
const STALL_MS = 2500;
const CLIP_FRAMES_PER_SECOND = 30;
const CLIP_BITS_PER_SECOND = 8e6;

/**
 * Calls onFrame right after each frame is drawn until it returns true, with the camera held still meanwhile.
 * Rejects with what onFrame throws, or when the view stops drawing.
 */
function eachFrame(onFrame: (canvas: HTMLCanvasElement) => boolean): Promise<void> {
  if (!sceneCapture.canvas) return Promise.reject(new Error('The 3D view is not on the page.'));
  sceneCapture.holdCamera = true;
  return new Promise((resolve, reject) => {
    let lastFrameAt = performance.now();
    const finish = (failure?: Error) => {
      sceneCapture.afterRender.delete(tap);
      sceneCapture.holdCamera = false;
      clearInterval(watch);
      if (failure) reject(failure); else resolve();
    };
    const tap = (canvas: HTMLCanvasElement) => {
      lastFrameAt = performance.now();
      try { if (onFrame(canvas)) finish(); } catch (e) { finish(e as Error); }
    };
    const watch = setInterval(() => { if (performance.now() - lastFrameAt > STALL_MS) finish(new Error('The view stopped drawing. Keep this tab in front while it saves.')); }, 250);
    sceneCapture.afterRender.add(tap);
  });
}

function frameCanvasFor(source: HTMLCanvasElement): HTMLCanvasElement {
  return Object.assign(document.createElement('canvas'), { width: source.width, height: source.height });
}

/** Cut text to fit maxWidth, ending in an ellipsis when it had to be cut. */
function fitted(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) end--;
  return `${text.slice(0, end)}…`;
}

/** The page's colors and type a frame is painted in; read once per picture or clip, since reading styles costs a recalc. */
interface FrameLook { backdrop: string; color: string; fontFamily: string; scale: number }

function frameLookOf(source: HTMLCanvasElement): FrameLook {
  const backdrop = getComputedStyle(document.body).backgroundColor;
  if (!backdrop || backdrop === 'transparent' || /rgba\(.*,\s*0\)$/.test(backdrop)) throw new Error('The page has no background color to put behind the picture.');
  const style = getComputedStyle(source);
  // Text is sized against the canvas's CSS width, so it reads like the app's 13 px captions at any pixel ratio.
  return { backdrop, color: style.color, fontFamily: style.fontFamily, scale: source.width / Math.max(1, source.clientWidth || source.width) };
}

/** The page's background, the 3D frame, the caption bottom left and the wordmark bottom right. */
function paintFrame(frame: HTMLCanvasElement, source: HTMLCanvasElement, caption: string, look: FrameLook): void {
  const ctx = frame.getContext('2d');
  if (!ctx) throw new Error('This browser could not draw the picture.');
  const { width: w, height: h } = frame;
  ctx.fillStyle = look.backdrop;
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);
  const size = 13 * look.scale, pad = 16 * look.scale, baseline = h - pad;
  ctx.fillStyle = look.color;
  ctx.textBaseline = 'alphabetic';
  ctx.font = `600 ${size}px ${look.fontFamily}`;
  ctx.textAlign = 'right';
  ctx.globalAlpha = 0.7;
  ctx.fillText('NobuRF Live', w - pad, baseline);
  const markWidth = ctx.measureText('NobuRF Live').width;
  ctx.globalAlpha = 0.92;
  ctx.font = `${size}px ${look.fontFamily}`;
  ctx.textAlign = 'left';
  ctx.fillText(fitted(ctx, caption, w - 3 * pad - markWidth), pad, baseline);
  ctx.globalAlpha = 1;
}

const pngOf = (frame: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) => frame.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('This browser could not encode the picture.'))), 'image/png'));

/**
 * A picture of each view at the current camera, as one zip. Each view is switched on, left to settle, and taken
 * on the next frame drawn; the view the person had comes back after, even when a picture fails.
 */
export async function pictureViews(onView: (lens: Lens) => void): Promise<Blob> {
  const { device: d, lens: lensBefore, allShows, generation } = deviceStore.get();
  const pictures: Array<{ name: string; png: Uint8Array }> = [];
  try {
    for (const lens of picturedViews(d)) {
      onView(lens);
      deviceStore.setLens(lens);
      const switchedAt = performance.now();
      let png: Promise<Blob> | null = null;
      await eachFrame((canvas) => {
        if (deviceStore.get().generation !== generation) throw new Error('A different board came onto the bench while the pictures were being made.');
        if (performance.now() - switchedAt < VIEW_SETTLE_MS) return false;
        const frame = frameCanvasFor(canvas);
        paintFrame(frame, canvas, viewCaption(d, lens, allShows, ownSolveOf(d)), frameLookOf(canvas));
        png = pngOf(frame);
        return true;
      });
      pictures.push({ name: viewFileName(d, lens), png: new Uint8Array(await (await png!).arrayBuffer()) });
    }
  } finally {
    deviceStore.setLens(lensBefore);
  }
  return new Blob([viewsZip(pictures) as BlobPart], { type: 'application/zip' });
}

/** A CLIP_SECONDS WebM of the view on screen, the camera swinging slowly around the board and back to where it was. */
export async function recordClip(support: Extract<ClipSupport, { ok: true }>): Promise<Blob> {
  const { device: d, lens, allShows } = deviceStore.get();
  const caption = viewCaption(d, lens, allShows, ownSolveOf(d));
  const source = sceneCapture.canvas;
  if (!source) throw new Error('The 3D view is not on the page.');
  const frame = frameCanvasFor(source);
  const look = frameLookOf(source);
  const stream = frame.captureStream(CLIP_FRAMES_PER_SECOND);
  const recorder = new MediaRecorder(stream, { mimeType: support.mimeType, videoBitsPerSecond: CLIP_BITS_PER_SECOND });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = (e) => reject(new Error(`Recording failed: ${(e as Event & { error?: DOMException }).error?.message ?? 'the browser stopped it'}`));
  });
  // Recording starts on the first frame painted, so the clip never opens on an empty canvas.
  let startedAt = NaN;
  try {
    await eachFrame((canvas) => {
      if (canvas.width !== frame.width || canvas.height !== frame.height) throw new Error('The window changed size while the clip was recording. Try again and leave it as it is until it finishes.');
      paintFrame(frame, canvas, caption, look);
      if (recorder.state === 'inactive') { recorder.start(); startedAt = performance.now(); }
      const seconds = (performance.now() - startedAt) / 1000;
      sceneCapture.turnRad = clipTurnRad(seconds);
      return seconds >= CLIP_SECONDS;
    });
  } finally {
    sceneCapture.turnRad = 0;
    if (recorder.state !== 'inactive') recorder.stop();
    for (const track of stream.getTracks()) track.stop();
  }
  await stopped;
  if (chunks.length === 0) throw new Error('The recording came back empty.');
  return new Blob(chunks, { type: 'video/webm' });
}
