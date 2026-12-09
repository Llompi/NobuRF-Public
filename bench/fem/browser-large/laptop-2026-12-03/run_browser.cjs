// Runs the large FEM page in installed Edge and saves evidence. Usage: node run_browser.cjs <outDir>
const path = require('node:path'), fs = require('node:fs'), { execFile } = require('node:child_process');
const { createRequire } = require('node:module');
const { chromium } = createRequire(path.resolve(__dirname, '../nobuRF-femlarge/package.json'))('playwright');
const out = path.resolve(process.argv[2]); fs.mkdirSync(out, { recursive: true });
const t0 = Date.now(), save = (n, s) => fs.writeFileSync(path.join(out, n), s);
const note = (s) => { const line = `${new Date().toISOString()} ${((Date.now() - t0) / 1000).toFixed(0)}s ${s}`; console.log(line); fs.appendFileSync(path.join(out, 'driver.log'), line + '\n'); };
let minFree = Infinity;
const ram = () => execFile('powershell', ['-NoProfile', '-Command', "$o=Get-CimInstance Win32_OperatingSystem; $g=(nvidia-smi --query-gpu=memory.used,utilization.gpu --format=csv,noheader,nounits); \"$($o.FreePhysicalMemory) $($o.FreeVirtualMemory) $g\""], (e, so) => {
  const text = e ? 'sample failed ' + e.message : so.trim(); const free = Number(text.split(' ')[0]); if (free > 0) minFree = Math.min(minFree, free);
  fs.appendFileSync(path.join(out, 'ram.log'), `${((Date.now() - t0) / 1000).toFixed(0)}s freePhysKB freeVirtKB gpuMB,gpuUtil: ${text}\n`);
});
(async () => {
  ram(); const ramTimer = setInterval(ram, 30000);
  const browser = await chromium.launch({ channel: 'msedge', headless: false, args: ['--enable-unsafe-webgpu'] });
  let exit = 0, page, dead = null;
  try {
    note('edge ' + browser.version());
    browser.on('disconnected', () => { dead = dead || 'browser disconnected'; note('browser disconnected'); });
    page = await (await browser.newContext({ deviceScaleFactor: 1, viewport: { width: 1280, height: 900 } })).newPage();
    page.on('console', (m) => note(`console.${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => note('pageerror: ' + e.stack));
    page.on('crash', () => { dead = 'page crashed'; note('PAGE CRASHED'); });
    await page.goto('http://localhost:4173/fem-large.html');
    const isolated = await page.evaluate(() => crossOriginIsolated); note('crossOriginIsolated ' + isolated);
    if (!isolated) throw new Error('not cross-origin isolated');
    await page.selectOption('#project', 'patch-5g8'); await page.fill('#max-unknowns', '250000'); await page.fill('#memory-gib', '2'); await page.check('#float32-factor');
    await page.click('#run'); note('clicked Solve');
    let seen = 0, state = 'running'; const deadline = Date.now() + 90 * 60000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10000));
      if (dead) throw new Error(dead);
      const s = await page.evaluate(() => ({ state: document.body.dataset.state, log: document.querySelector('#log').textContent }));
      save('log.txt', s.log); if (s.log.length > seen) { process.stdout.write(s.log.slice(seen)); seen = s.log.length; }
      state = s.state; if (state !== 'running') break;
    }
    note('final state ' + state); if (state !== 'done') exit = 2;
    for (const id of ['status', 'summary', 'passes']) save(id + '.txt', await page.locator('#' + id).evaluate((e) => e.tagName === 'TABLE' ? [...e.rows].map((r) => [...r.cells].map((c) => c.textContent).join('\t')).join('\n') : e.textContent));
    await page.screenshot({ path: path.join(out, 'page.png'), fullPage: true });
    if (state === 'done') for (const [id, file] of [['download-touchstone', 's11.s1p'], ['download-json', 'fem_result.json']]) save(file, await page.evaluate(async (i) => (await fetch(document.getElementById(i).href)).text(), id));
  } catch (e) { note('FAILED ' + e.stack); exit = 1; }
  clearInterval(ramTimer); note('min free physical MB ' + (minFree / 1024).toFixed(0));
  await browser.close().catch(() => {}); process.exit(exit);
})().catch((e) => { note('FATAL ' + e.stack); process.exit(1); });
