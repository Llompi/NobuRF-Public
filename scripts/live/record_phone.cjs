/**
 * Records NobuRF Live on a phone-sized screen for the demo video: a finger
 * presses the middle of the case in the Flex lens, then the Heat lens.
 * A translucent dot marks the finger; it exists only in this recording.
 *
 *   node scripts/live/record_phone.cjs [url] [out-dir]
 *   (defaults http://localhost:5173/live.html and ./live-phone-recording;
 *    LIVE_SWIFTSHADER=1 on machines without a GPU)
 */
const path = require('node:path');
const URL = process.argv[2] ?? 'http://localhost:5173/live.html';
const OUT = path.resolve(process.argv[3] ?? 'live-phone-recording');
const { chromium, devices } = require('playwright');
(async () => {
const browser = await chromium.launch(process.env.LIVE_SWIFTSHADER ? { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } : {});
const ctx = await browser.newContext({ ...devices['iPhone 15'], recordVideo: { dir: OUT, size: { width: 786, height: 1704 } } });
const page = await ctx.newPage();
await page.addInitScript(() => {
  addEventListener('DOMContentLoaded', () => {
    const dot = document.createElement('div');
    dot.style.cssText = 'position:fixed;z-index:99999;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgba(30,40,80,.28);border:2px solid rgba(255,255,255,.9);pointer-events:none;opacity:0;transition:opacity .15s,transform .15s;transform:scale(.6)';
    document.body.appendChild(dot);
    const show = (e) => { const t = e.touches[0]; if (!t) return; dot.style.left = t.clientX + 'px'; dot.style.top = t.clientY + 'px'; dot.style.opacity = '1'; dot.style.transform = 'scale(1)'; };
    addEventListener('touchstart', show, true); addEventListener('touchmove', show, true);
    addEventListener('touchend', () => { dot.style.opacity = '0'; dot.style.transform = 'scale(.6)'; }, true);
  });
});
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(URL);
await page.waitForTimeout(5000);
const cdp = await ctx.newCDPSession(page);
const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
const vp = page.viewportSize();
const cx = vp.width * 0.5, cy = vp.height * 0.42;
await page.getByRole('button', { name: 'Flex' }).tap();
await page.waitForTimeout(2500);
await page.screenshot({ path: path.join(OUT, 'before.png') });
await touch('touchStart', cx, cy);
for (let i = 0; i < 26; i++) { await page.waitForTimeout(100); await touch('touchMove', cx + i * 0.3, cy); }
await page.screenshot({ path: path.join(OUT, 'holding.png') });
await page.waitForTimeout(400);
await touch('touchEnd', cx, cy);
await page.waitForTimeout(4000);
await page.screenshot({ path: path.join(OUT, 'after.png') });
await page.getByRole('button', { name: 'Heat' }).tap();
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(OUT, 'end.png') });
console.log('errors', errs);
await ctx.close(); await browser.close();
})();
