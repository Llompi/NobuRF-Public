// Footage for the FEM video tutorial and promo, plus the FEM guide's stills, from one real solve of the
// shipped example in the workbench (Chromium without a WebGPU adapter, so "FEM, GPU else CPU" factors on the CPU).
// usage: npx vite --port 5198 (in another shell), then OUT=<empty dir> [STEP_S=15] node scripts/guides/fem_capture.cjs
// Writes stills/ (1440x900, the guide's shots/), frames/ (1440x810 JPEGs), progress.txt, marks.json and the .s2p. Frame by frame: the
// cursor is a DOM overlay moved in eased steps, one screenshot per frame, so motion is not tied
// to how fast this container can screenshot. During the solve, one frame every STEP_S seconds.
const { chromium } = require('playwright');
const fs = require('fs');
const OUT = process.env.OUT;
const STEP_S = Number(process.env.STEP_S || 15);
const FRAMES = `${OUT}/frames`, STILLS = `${OUT}/stills`;
fs.mkdirSync(FRAMES, { recursive: true }); fs.mkdirSync(STILLS, { recursive: true });
const VIDEO = { width: 1440, height: 810 }, STILL = { width: 1440, height: 900 };
const log = (s) => { const l = `${new Date().toISOString().slice(11, 19)} ${s}`; console.log(l); fs.appendFileSync(`${OUT}/log.txt`, l + '\n'); };
let n = 0;
const marks = [];
const mark = (name) => { marks.push({ name, frame: n, t: Date.now() }); fs.writeFileSync(`${OUT}/marks.json`, JSON.stringify(marks, null, 1)); };

(async () => {
  const profile = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-video-'));
  const ctx = await chromium.launchPersistentContext(profile, { viewport: VIDEO, deviceScaleFactor: 2, colorScheme: 'dark', acceptDownloads: true });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const c = document.createElement('div');
      c.id = '__cursor';
      c.innerHTML = '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2 L2 22 L7.5 17 L11 25.5 L14.5 24 L11 15.8 L18.5 15.8 Z" fill="#fff" stroke="#000" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: 2147483647, pointerEvents: 'none', transform: 'translate(-100px,-100px)', filter: 'drop-shadow(0 2px 3px rgba(0,0,0,.5))' });
      const r = document.createElement('div');
      r.id = '__ring';
      Object.assign(r.style, { position: 'fixed', left: '0', top: '0', width: '36px', height: '36px', margin: '-18px 0 0 -18px', borderRadius: '50%', border: '2px solid rgba(255,255,255,.9)', zIndex: 2147483646, pointerEvents: 'none', opacity: '0' });
      document.body.append(r, c);
    });
  });
  const cur = { x: 1000, y: 600 };
  const setCursor = (x, y, ring = 0, ringScale = 1) => page.evaluate(([x, y, ring, s]) => {
    document.getElementById('__cursor').style.transform = `translate(${x - 2}px,${y - 2}px)`;
    const r = document.getElementById('__ring');
    r.style.transform = `translate(${x}px,${y}px) scale(${s})`; r.style.opacity = String(ring);
  }, [x, y, ring, ringScale]);
  const frame = async () => { await page.screenshot({ path: `${FRAMES}/${String(n).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 92 }); n++; };
  const hold = async (k) => { for (let i = 0; i < k; i++) await frame(); };
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const easeInOutQuint = (t) => (t < 0.5 ? 16 * t ** 5 : 1 - Math.pow(-2 * t + 2, 5) / 2);
  async function moveTo(x, y, k = 18) {
    const x0 = cur.x, y0 = cur.y;
    for (let i = 1; i <= k; i++) { const e = easeInOutQuint(i / k); await setCursor(x0 + (x - x0) * e, y0 + (y - y0) * e); await frame(); }
    cur.x = x; cur.y = y;
  }
  async function center(sel) { const b = await page.locator(sel).first().boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }
  async function clickRing(after) {
    // press: ring appears and shrinks a little; the real action happens on the press frame
    await setCursor(cur.x, cur.y, 1, 0.8); await frame();
    if (after) await after();
    for (let i = 1; i <= 6; i++) { const t = easeOut(i / 6); await setCursor(cur.x, cur.y, 1 - t, 0.8 + 0.7 * t); await frame(); }
    await setCursor(cur.x, cur.y, 0, 1);
  }
  async function still(name) {
    await page.setViewportSize(STILL); await page.evaluate(() => { document.getElementById('__cursor').style.opacity = '0'; });
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${STILLS}/${name}.png` });
    await page.evaluate(() => { document.getElementById('__cursor').style.opacity = '1'; });
    await page.setViewportSize(VIDEO); await page.waitForTimeout(700);
    log(`still ${name}`);
  }

  await page.goto('http://localhost:5198/workbench.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  log(`quota ${JSON.stringify(await page.evaluate(() => navigator.storage.estimate()))}`);
  await setCursor(cur.x, cur.y);
  mark('start'); await hold(30);

  // 1. Examples menu. A native select draws no popup in a screenshot, so show the pick by the value changing.
  let p = await center('#examples');
  await moveTo(p.x, p.y, 22); await hold(6);
  await clickRing(() => page.selectOption('#examples', { label: 'fem/wide-section-line.json' }));
  await page.waitForTimeout(2500);
  mark('example-open'); await hold(45);
  await still('1-model');

  // 2. Solver menu
  p = await center('#solver-choice');
  await moveTo(p.x, p.y, 24); await hold(6);
  await clickRing(() => page.selectOption('#solver-choice', 'fem-auto'));
  await page.waitForTimeout(400);
  mark('solver-picked'); await hold(36);
  await still('2-solver');

  // 3. Solve
  p = await center('#solve');
  await moveTo(p.x, p.y, 20); await hold(6);
  const t0 = Date.now();
  await clickRing(() => page.click('#solve'));
  mark('solve-clicked'); await hold(20);
  await moveTo(1300, 700, 26); // out of the way
  mark('timelapse-start');
  let stillTaken = false;
  for (;;) {
    const done = await page.evaluate(() => document.getElementById('solve').textContent === 'Solve');
    if (done) break;
    await frame();
    if (!stillTaken && Date.now() - t0 > 20000) { await still('3-progress'); stillTaken = true; }
    const text = await page.locator('#progress').first().innerText({ timeout: 500 }).catch(() => '');
    fs.appendFileSync(`${OUT}/progress.txt`, `${((Date.now() - t0) / 1000).toFixed(0)}\t${n - 1}\t${text.replace(/\s+/g, ' ')}\n`);
    await page.waitForTimeout(STEP_S * 1000);
  }
  const secs = (Date.now() - t0) / 1000;
  log(`solve seconds ${secs}`);
  fs.writeFileSync(`${OUT}/run.txt`, `solve seconds ${secs}\n`);
  await page.waitForTimeout(1000);
  mark('solved'); await hold(45);
  await still('4-sparams');

  // 4. Result tabs
  for (const [tab, name] of [['#tab-smith', '5-smith'], ['#tab-impedance', '6-impedance'], ['#tab-sparams', null]]) {
    p = await center(tab);
    await moveTo(p.x, p.y, 20); await hold(4);
    await clickRing(() => page.click(tab));
    await page.waitForTimeout(600);
    mark(`tab ${tab}`); await hold(40);
    if (name) await still(name);
  }

  // 5. Touchstone export
  const btn = page.getByRole('button', { name: 'Touchstone' });
  const b = await btn.boundingBox();
  await moveTo(b.x + b.width / 2, b.y + b.height / 2, 22); await hold(4);
  let dl = null;
  await clickRing(async () => { [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }).catch(() => null), btn.click()]); });
  if (dl) await dl.saveAs(`${OUT}/${dl.suggestedFilename()}`);
  mark('exported'); await hold(40);

  fs.appendFileSync(`${OUT}/run.txt`, await page.locator('body').innerText().then((t) => t.slice(-6000)));
  fs.writeFileSync(`${OUT}/console.txt`, logs.join('\n'));
  log(`done, ${n} frames`);
  await ctx.close();
})().catch((e) => { log(`FAILED ${e.stack}`); process.exit(1); });
