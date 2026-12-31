/** A local web server on a folder, and a browser to open its pages in, for the tests that measure a rendered layout. */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, sep } from 'node:path';
import { chromium, type Browser } from 'playwright';

const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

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

export async function openBrowserOn(folder: string): Promise<{ base: string; browser: Browser; close: () => Promise<void> }> {
  const browser = await launchBrowser();
  const server = createServer((request, response) => {
    let path = join(folder, decodeURIComponent(new URL(request.url!, 'http://x').pathname));
    if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
    if (!path.startsWith(folder + sep) || !existsSync(path)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    createReadStream(path).pipe(response);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    browser,
    close: async () => {
      await browser.close();
      await new Promise((done) => server.close(done));
    },
  };
}
