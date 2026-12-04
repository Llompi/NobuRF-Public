/**
 * The shared layout, measured in a browser: on every page with the site header, the header, wordmark, tabs,
 * headline and footer sit where they sit on the landing page, at a phone, laptop and large-monitor width, and
 * nothing scrolls sideways. tests/site_layout.test.ts reads the files for the usual ways a page drifts; this
 * one catches the rest, whatever rule causes it. Fonts and other requests off the local server are blocked,
 * so every page renders with the same fallback fonts.
 */
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SITE = resolve(__dirname, '..', 'site');
const HEADERLESS = new Set(['privacy']);
const WIDTHS = [390, 1440, 2560];
const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };

const framedPages = ['', ...readdirSync(SITE, { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(SITE, e.name, 'index.html')) && !HEADERLESS.has(e.name))
  .map((e) => `${e.name}/`)];

let server: Server;
let base: string;
let browser: Browser;

/** The browser Playwright installed, else an installed Chrome or Edge (GitHub's runners and the laptop have those). */
async function launchBrowser(): Promise<Browser> {
  let firstError: unknown;
  for (const channel of [undefined, 'chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel });
    } catch (error) {
      firstError ??= error;
    }
  }
  throw firstError;
}

beforeAll(async () => {
  server = createServer((request, response) => {
    let path = join(SITE, decodeURIComponent(new URL(request.url!, 'http://x').pathname));
    if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
    if (!path.startsWith(SITE) || !existsSync(path)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    createReadStream(path).pipe(response);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await launchBrowser();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await new Promise((done) => server?.close(done));
});

async function measure(path: string, width: number) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.route('**/*', (route) => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
  await page.goto(base + path, { waitUntil: 'load' });
  const layout = await page.evaluate(() => {
    const box = (element: Element | null) => {
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)];
    };
    const left = (element: Element | null) => (element ? Math.round(element.getBoundingClientRect().left) : null);
    return {
      rootFontSize: getComputedStyle(document.documentElement).fontSize,
      header: box(document.querySelector('.site-header')),
      headerFrame: box(document.querySelector('.site-header .page')),
      wordmark: box(document.querySelector('.wordmark')),
      tabs: [...document.querySelectorAll('.site-nav a')].map(box),
      headlineLeft: left(document.querySelector('main h1')),
      footerFrameLeftAndWidth: box(document.querySelector('.site-footer .page'))?.filter((_, i) => i === 0 || i === 2),
      scrollsSideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  await page.close();
  return layout;
}

describe('site layout in a browser', () => {
  it.each(WIDTHS)('every page matches the landing page at %i px', async (width) => {
    const landing = await measure('', width);
    expect(landing.scrollsSideways).toBe(false);
    for (const path of framedPages.slice(1)) {
      const own = await measure(path, width);
      expect({ path, ...own }).toEqual({ path, ...landing });
    }
  }, 120_000);
});
