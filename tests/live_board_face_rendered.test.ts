/**
 * The board's face and its material, drawn in a browser: what the readers collect (live_board_face.test.ts) has to come
 * out of the painter as metal, mask, ink and holes in the right places, and out of the material in the right colors.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
let server: ViteDevServer, browser: Browser, page: Page;
const errors: string[] = [];
/** In the page: brings in a module of the app. An import written here would be Vitest's own. */
declare const load: (path: string) => Promise<any>;

/** The browser Playwright installed, else an installed Chrome or Edge (GitHub's runners have those), drawing without a graphics card. */
async function launchBrowser(): Promise<Browser> {
  const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  let firstError: unknown;
  for (const channel of [undefined, 'chrome', 'msedge']) {
    try { return await chromium.launch({ channel, args }); } catch (error) { firstError ??= error; }
  }
  throw firstError;
}

beforeAll(async () => {
  // The copy of three.js the app's own modules get, for a page script, which can't name it.
  const sharedThree = { name: 'shared-three', resolveId: (id: string) => (id === '/shared-three.js' ? id : null), load: (id: string) => (id === '/shared-three.js' ? 'export * from "three"' : null) };
  server = await createServer({ root: ROOT, logLevel: 'silent', plugins: [sharedThree], server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  await server.listen();
  browser = await launchBrowser();
  page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  // A bare page on the server, so that the app's own modules load from it and nothing else runs.
  await page.route('**/bare.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>bare</title><script>window.load = (path) => import(path)</script>' }));
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as { port: number }).port}/bare.html`);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

/** A 20 x 20 mm KiCad board: one pad, one track, a line of silkscreen, a hole, a buried via and a filled zone. */
const BOARD = `(kicad_pcb (version 20240108) (general (thickness 1.6)) (layers (0 "F.Cu" signal) (1 "In1.Cu" signal) (2 "In2.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (setup (pad_to_mask_clearance 0.1))
  (gr_rect (start 0 0) (end 20 20) (stroke (width 0.1)) (fill none) (layer "Edge.Cuts"))
  (gr_line (start 2 18) (end 8 18) (stroke (width 1)) (layer "F.SilkS"))
  (segment (start 5 5) (end 12 5) (width 0.6) (layer "F.Cu") (net 1))
  (via buried (at 15 15) (size 1) (drill 0.6) (layers "In1.Cu" "In2.Cu") (net 1))
  (zone (net 2) (net_name "GND") (layer "F.Cu") (filled_polygon (layer "F.Cu") (pts (xy 12 8) (xy 18 8) (xy 18 13) (xy 12 13))))
  (footprint "R:R" (layer "F.Cu") (at 5 5) (property "Reference" "R1") (property "Value" "1k")
    (pad "1" smd roundrect (at 0 0) (size 2 2) (roundrect_rratio 0.02) (solder_mask_margin -0.07) (layers "F.Cu" "F.Mask") (net 1 "A"))
    (pad "" np_thru_hole circle (at 0 5) (size 2 2) (drill 2) (layers "*.Cu" "*.Mask"))))`;
/** Where to look, mm from the board's lower left. */
const SPOTS = { pad: [5, 15], trace: [9, 15], ink: [5, 2], hole: [5, 10], buriedVia: [15, 5], pour: [15, 9.5], bare: [10, 18] } as const;
type Spot = keyof typeof SPOTS;

describe('a board drawn in a browser', () => {
  it('the face has copper, openings, ink and holes where the file does', async () => {
    const seen = await page.evaluate(async ([board, spots]) => {
      const at = '/src/live/device/';
      const [{ kicadDesign, boardArt }, { buildDevice }, { demoDevice }, { paintBoardFace }] = await Promise.all([load(`${at}kicad.ts`), load(`${at}formats/board_design.ts`), load(`${at}device.ts`), load(`${at}board_face.ts`)]);
      const { device } = buildDevice(kicadDesign(board), demoDevice()), pxPerMm = 20;
      const canvas = Object.assign(document.createElement('canvas'), { width: 20 * pxPerMm, height: 20 * pxPerMm }), ctx = canvas.getContext('2d')!;
      paintBoardFace(ctx, device, boardArt(device.art), device.screws.map(() => null), pxPerMm);
      return Object.fromEntries(Object.entries(spots).map(([name, [x, y]]) => [name, [...ctx.getImageData(Math.round(x * pxPerMm), Math.round((20 - y) * pxPerMm), 1, 1).data]]));
    }, [BOARD, SPOTS] as const) as Record<Spot, number[]>;
    expect(seen.pad).toEqual([255, 255, 0, 255]);
    expect(seen.trace).toEqual([255, 0, 0, 255]);
    expect(seen.ink).toEqual([0, 0, 255, 255]);
    expect(seen.hole[3]).toBe(0);
    expect(seen.buriedVia).toEqual([0, 0, 0, 255]);
    expect(seen.pour).toEqual([128, 0, 0, 255]);
    expect(seen.bare).toEqual([0, 0, 0, 255]);
  }, 60_000);

  it('a real board file is painted whole', async () => {
    const file = readFileSync(resolve(__dirname, 'fixtures/live/boards/eagle/esp32-thing.brd'), 'utf8');
    const share = await page.evaluate(async (board) => {
      const at = '/src/live/device/';
      const [{ eagleDesign }, { buildDevice, boardArt }, { demoDevice }, { paintBoardFace }] = await Promise.all([load(`${at}formats/eagle.ts`), load(`${at}formats/board_design.ts`), load(`${at}device.ts`), load(`${at}board_face.ts`)]);
      const { device } = buildDevice(eagleDesign(board), demoDevice()), pxPerMm = 10;
      const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(device.board.lengthMm * pxPerMm), height: Math.round(device.board.widthMm * pxPerMm) }), ctx = canvas.getContext('2d')!;
      paintBoardFace(ctx, device, boardArt(device.art), device.screws.map(() => null), pxPerMm);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height), sum = { copper: 0, open: 0, ink: 0, drilled: 0 };
      for (let i = 0; i < data.length; i += 4) { if (data[i] > 100) sum.copper++; if (data[i + 1] > 100) sum.open++; if (data[i + 2] > 100) sum.ink++; if (data[i + 3] < 100) sum.drilled++; }
      return Object.fromEntries(Object.entries(sum).map(([layer, n]) => [layer, (4 * n) / data.length]));
    }, file);
    for (const [layer, least, most] of [['copper', 0.6, 0.95], ['open', 0.1, 0.4], ['ink', 0.03, 0.25], ['drilled', 0.005, 0.05]] as const) {
      expect(share[layer], layer).toBeGreaterThan(least);
      expect(share[layer], layer).toBeLessThan(most);
    }
  }, 60_000);

  it('the material gives metal, mask, ink and holes their colors, and lays a film over the mask', async () => {
    const colors = await page.evaluate(async () => {
      const [{ BoardMaterial }, THREE] = await Promise.all([load('/src/live/device/board_material.ts'), load('/shared-three.js')]);
      const canvasOf = (paint: (ctx: CanvasRenderingContext2D) => void) => { const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 64 }); paint(canvas.getContext('2d')!); return canvas; };
      // Four squares side by side: bare metal, mask over board, ink, and a hole.
      const face = canvasOf((ctx) => { ['#ff0', '#000', '#00f'].forEach((color, i) => { ctx.fillStyle = color; ctx.fillRect(64 * i, 0, 64, 64); }); });
      const film = canvasOf(() => {}), marks = canvasOf(() => {}), shade = canvasOf(() => {});
      const material = new BoardMaterial(face, film, marks, shade, { maskOverBoard: 0x101840, maskOverCopper: 0x2848a0, maskOverTrace: 0x5080e0, bareBoard: 0xb7a677, pad: 0xf0c878, silk: 0xf5f5f5 });
      const renderer = new THREE.WebGLRenderer({ preserveDrawingBuffer: true }), scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-2, 2, 0.5, -0.5, 0.1, 10);
      renderer.setSize(256, 64); camera.position.z = 5;
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(4, 1), material), new THREE.AmbientLight(0xffffff, 2));
      // Straight down on it, or metal has nothing to mirror.
      const lamp = new THREE.DirectionalLight(0xffffff, 0.12); lamp.position.set(0, 0, 5); scene.add(lamp);
      const look = () => {
        renderer.render(scene, camera);
        const gl = renderer.getContext();
        return [32, 96, 160, 224].map((x) => { const px = new Uint8Array(4); gl.readPixels(x, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return [...px]; });
      };
      material.setThroughFilm({ metal: 1, routing: 0, silk: 1, glow: 1 });
      material.facePainted(16);
      const plain = look();
      const ctx = film.getContext('2d')!; ctx.fillStyle = '#f00'; ctx.fillRect(0, 0, 256, 64);
      material.film.needsUpdate = true;
      const filmed = look();
      material.dispose(); renderer.dispose();
      return { plain, filmed };
    });
    const [metal, mask, ink, hole] = colors.plain, bright = (c: number[]) => c[0] + c[1] + c[2];
    expect(metal[0]).toBeGreaterThan(metal[2] + 30);
    expect(mask[2]).toBeGreaterThan(mask[0] + 10);
    expect(Math.min(...ink.slice(0, 3))).toBeGreaterThan(150);
    expect(bright(hole)).toBeLessThan(40);
    expect(colors.filmed[1][0]).toBeGreaterThan(mask[0] + 100);
    expect(colors.filmed[0][2]).toBeGreaterThan(20);
    expect(errors).toEqual([]);
  }, 60_000);
});
