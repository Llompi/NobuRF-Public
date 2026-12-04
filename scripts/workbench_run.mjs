// Runs the workbench in a real browser the way a person would, and writes what happened to a folder a
// reviewer can judge: one screenshot per state, the console's errors and warnings, and a summary. It is
// the shared tool for hands-on checks and for the flow map's screens (docs/flows), so a
// thread reuses it instead of writing its own Playwright script. `npm run workbench -- --help` lists the
// options from OPTIONS below, the one place they are described.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TABS = ['model', 'sparams', 'smith', 'impedance', 'farfield', 'emissions', 'line', 'pair', 'sensitivity'];
/** Every option: its value's name (null for a flag) and what it adds. parseArgs and --help both read this. */
const OPTIONS = {
  example: ['file', 'opens an example from the Examples menu'],
  project: ['file.json', 'opens a project file instead'],
  solve: [null, 'solves, with a shot partway through'],
  'solve-timeout': ['s', 'how long a solve may take (default 600)'],
  tabs: ['all|model,sparams,...', 'a shot of each result tab; tabs with no result yet are listed, not captured'],
  dialogs: [null, 'the New project and Import dialogs; the run stops if a dialog\'s buttons are cut off or covered'],
  materials: ['search', 'the Add material dialog, filtered by the search text, with the same button check'],
  trace: [null, 'a Chrome performance trace (trace.json), with the count of main-thread tasks over 50 ms'],
  url: ['url', 'a running app, such as https://noburf.com/app/; without it the tool starts Vite on this checkout'],
  gpu: [null, 'the real GPU; without it WebGPU runs on SwiftShader, about a minute for a 3000-step solve, so keep solves small'],
  'no-webgl': [null, 'WebGL off, like a cloud browser without a GPU: the 3D view shows its note and solves run on the CPU; not with --gpu'],
  channel: ['msedge', 'another installed browser (check the solver line in the log)'],
  light: [null, 'the light color scheme'],
  'keep-going': [null, 'exit 0 even when the page throws an uncaught error'],
};
const VALUE_OPTIONS = Object.keys(OPTIONS).filter((o) => OPTIONS[o][0] !== null);
const FLAG_OPTIONS = Object.keys(OPTIONS).filter((o) => OPTIONS[o][0] === null);
const USAGE = ['usage: npm run workbench -- <out dir> [options]', '',
  ...Object.entries(OPTIONS).map(([name, [value, what]]) => `  --${name}${value ? ` <${value}>` : ''}`.padEnd(34) + what)].join('\n');
const NO_WEBGL = ['--disable-webgl', '--disable-webgl2'];
const SWIFTSHADER = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'];
const VIEW = { width: 1440, height: 900 }; // the flow map's screens are this size

function parseArgs(argv) {
  const options = {};
  const positional = [];
  if (argv[0] === '--help') return null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const name = a.slice(2);
    if (FLAG_OPTIONS.includes(name)) options[name] = true;
    else if (VALUE_OPTIONS.includes(name)) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`--${name} needs a value`);
      options[name] = argv[++i];
    } else throw new Error(`unknown option --${name}; options: ${[...VALUE_OPTIONS, ...FLAG_OPTIONS].map((o) => `--${o}`).join(' ')}`);
  }
  if (positional.length !== 1) throw new Error(USAGE);
  const tabs = options.tabs === 'all' ? TABS : (options.tabs?.split(',') ?? []);
  const unknownTab = tabs.find((t) => !TABS.includes(t));
  if (unknownTab) throw new Error(`no tab "${unknownTab}"; tabs: ${TABS.join(', ')}`);
  if (options.example && options.project) throw new Error('pick one of --example and --project');
  if (options.gpu && options['no-webgl']) throw new Error('pick one of --gpu and --no-webgl');
  const solveTimeoutS = Number(options['solve-timeout'] ?? 600);
  if (!Number.isFinite(solveTimeoutS) || solveTimeoutS <= 0) throw new Error(`--solve-timeout wants seconds, a positive number; got ${options['solve-timeout']}`);
  return { ...options, out: resolve(positional[0]), tabs, solveTimeoutMs: solveTimeoutS * 1000 };
}

const freePort = () => new Promise((done, failed) => {
  const server = createServer().listen(0, () => { const { port } = server.address(); server.close(() => done(port)); }).on('error', failed);
});

/** Vite on a free port, serving this checkout. Resolves once it answers. */
async function startVite() {
  const port = await freePort();
  const vite = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  vite.stdout.on('data', (d) => { output += d; });
  vite.stderr.on('data', (d) => { output += d; });
  const url = `http://localhost:${port}/workbench.html`;
  for (let waited = 0; waited < 30_000; waited += 250) {
    if (vite.exitCode !== null) throw new Error(`vite exited (${vite.exitCode}):\n${output}`);
    const answered = await fetch(url, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
    if (answered) return { url, stop: () => vite.kill() };
    await sleep(250);
  }
  vite.kill();
  throw new Error(`vite did not answer on ${url} within 30 s:\n${output}`);
}

function gitDescribe(out) {
  try {
    const head = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    // Vite serves untracked files too, so they count; only this run's own output folder is left out.
    const outInside = relative(ROOT, out);
    const exclude = outInside && !outInside.startsWith('..') ? [`:(exclude)${outInside}`] : [];
    const dirty = execFileSync('git', ['-C', ROOT, 'status', '--porcelain', '--', '.', ...exclude], { encoding: 'utf8' }).trim() ? ' with uncommitted changes' : '';
    return `${head}${dirty}`;
  } catch {
    return 'not a git checkout';
  }
}

/** Main-thread tasks over 50 ms in a Chromium trace: how many, and the longest. */
export function longTasks(traceJson) {
  const events = JSON.parse(traceJson).traceEvents ?? [];
  const durations = events.filter((e) => e.name === 'RunTask' && e.ph === 'X' && e.dur > 50_000).map((e) => e.dur / 1000);
  return { count: durations.length, longestMs: durations.length ? Math.max(...durations) : 0 };
}

async function run(args) {
  if (existsSync(args.out) && readdirSync(args.out).length) throw new Error(`${args.out} is not empty; give each run its own folder, so a pack holds only this run`);
  mkdirSync(args.out, { recursive: true });
  const server = args.url ? { url: args.url, stop: () => {} } : await startVite();
  const stopOnSignal = () => { server.stop(); process.exit(130); };
  process.once('SIGINT', stopOnSignal).once('SIGTERM', stopOnSignal);
  try {
    await runIn(server, args);
  } finally {
    server.stop();
  }
}

async function runIn(server, args) {
  const browser = await chromium.launch({ ...(args.channel ? { channel: args.channel } : {}), args: args.gpu ? ['--enable-unsafe-webgpu'] : args['no-webgl'] ? NO_WEBGL : SWIFTSHADER });
  try {
    await drive(browser, server, args);
  } finally {
    await browser.close();
  }
}

async function drive(browser, server, args) {
  const checkout = gitDescribe(args.out);
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1, colorScheme: args.light ? 'light' : 'dark', acceptDownloads: true });
  const page = await context.newPage();
  const consoleLines = [];
  const pageErrors = [];
  const shots = [];
  const notes = [];
  const log = (line) => { console.log(line); notes.push(line); };
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleLines.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => { pageErrors.push(e.message); consoleLines.push(`uncaught: ${e.message}`); });
  page.on('requestfailed', (r) => consoleLines.push(`request failed: ${r.url()} (${r.failure()?.errorText})`));
  page.on('dialog', (d) => { consoleLines.push(`dialog accepted: ${d.message()}`); return d.accept(); });

  const shot = async (name) => {
    await page.mouse.move(VIEW.width - 2, VIEW.height - 2);
    await sleep(300);
    const file = `${String(shots.length + 1).padStart(2, '0')}-${name}.png`;
    await page.screenshot({ path: join(args.out, file) });
    shots.push(file);
  };
  // A dialog whose buttons are cut off can't be finished with confidence, so the run stops there. The
  // middle of each edge of each button (2 px in, clear of the rounded corners) must be on screen with the
  // button topmost there, so a button clipped by the dialog's edge, scrolled away or covered fails too.
  // A button hidden on purpose (no box at all) is skipped.
  const checkDialogButtons = async (dialog) => {
    const hidden = await page.$$eval(`${dialog} .dialog-actions button`, (buttons) => buttons.filter((b) => {
      if (b.getClientRects().length === 0) return false;
      const r = b.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const edges = [[x, r.top + 2], [x, r.bottom - 2], [r.left + 2, y], [r.right - 2, y]];
      return edges.some(([px, py]) => !b.contains(document.elementFromPoint(px, py)));
    }).map((b) => b.textContent.trim()));
    if (hidden.length) throw new Error(`${dialog}: ${hidden.join(', ')} not visible in the ${VIEW.width}x${VIEW.height} window`);
  };
  const messages = () => page.$$eval('#messages li', (items) => items.slice(0, 4).map((li) => li.innerText.replace(/\s+/g, ' ').trim()));

  let failure = null;
  try {
    if (args.trace) await browser.startTracing(page, { path: join(args.out, 'trace.json'), categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
    await page.goto(server.url);
    await page.waitForSelector('#new');
    const adapter = await page.evaluate(async () => {
      const a = await navigator.gpu?.requestAdapter();
      return a ? [a.info?.vendor, a.info?.architecture, a.info?.description].filter(Boolean).join(' ') || 'an adapter with no info' : 'none';
    });
    log(`WebGPU adapter: ${adapter}`);
    await sleep(1000);
    await shot('start');

    if (args.dialogs) {
      for (const [button, dialog, name] of [['#new', '#new-dialog', 'new-dialog'], ['#import', '#import-dialog', 'import-dialog']]) {
        await page.click(button);
        await page.waitForSelector(`${dialog}[open]`);
        await shot(name);
        await checkDialogButtons(dialog);
        await page.keyboard.press('Escape');
        await page.waitForSelector(`${dialog}:not([open])`, { state: 'attached' });
      }
    }

    if (args.example) {
      const value = await page.$eval('#examples', (s, f) => [...s.options].find((o) => o.textContent === f)?.value, args.example);
      if (!value) throw new Error(`no example "${args.example}"; the list: ${(await page.$$eval('#examples option', (os) => os.map((o) => o.textContent))).slice(1).join(', ')}`);
      await page.selectOption('#examples', value);
    } else if (args.project) {
      await page.setInputFiles('#open-file', resolve(args.project));
    }
    if (args.example || args.project) {
      await sleep(1500);
      await shot('opened');
      log(`opened ${args.example ?? args.project}: ${(await messages())[0] ?? 'no message'}`);
    }

    if (args.materials !== undefined) {
      await page.click('#tree button[data-action="add-material"]');
      await page.waitForSelector('#material-dialog[open]');
      await page.fill('#material-search', args.materials);
      await sleep(400);
      await shot('materials');
      await checkDialogButtons('#material-dialog');
      await page.click('#material-cancel'); // Escape would only clear the search field
      await page.waitForSelector('#material-dialog:not([open])', { state: 'attached' });
    }

    if (args.solve) {
      const started = Date.now();
      await page.click('#solve');
      let progressShot = false;
      for (;;) {
        await sleep(1000);
        const solving = await page.evaluate(() => document.getElementById('validity')?.textContent === 'Solving');
        if (solving && !progressShot && Date.now() - started > 3000) { await shot('solving'); progressShot = true; }
        if (!solving && Date.now() - started > 2000) break;
        if (Date.now() - started > args.solveTimeoutMs) throw new Error(`the solve did not finish in ${args.solveTimeoutMs / 1000} s (raise --solve-timeout, or use a smaller project)`);
      }
      const latest = (await messages()).join(' | ');
      if (await page.isDisabled('#tab-sparams')) throw new Error(`the solve gave no result: ${latest}`);
      log(`solve ended after ${((Date.now() - started) / 1000).toFixed(0)} s: ${latest}`);
    }

    for (const tab of args.tabs) {
      if (await page.isDisabled(`#tab-${tab}`)) { log(`tab ${tab} is disabled here (no result for it yet), not captured`); continue; }
      await page.click(`#tab-${tab}`);
      await sleep(800);
      await shot(tab);
    }
  } catch (e) {
    failure = e;
    log(`stopped: ${e.message.split('\n')[0]}`);
    await shot('stopped').catch(() => log('no screenshot of the stopped state: the page was gone'));
  }
  let traceSaved = false;
  if (args.trace) traceSaved = await browser.stopTracing().then(() => true, (e) => { log(`no trace: ${e.message}`); return false; });

  let traceLine = '';
  if (traceSaved) {
    const { count, longestMs } = longTasks(readFileSync(join(args.out, 'trace.json'), 'utf8'));
    traceLine = `- Performance trace: trace.json (open in Chrome DevTools, Performance panel). ${count} main-thread task(s) over 50 ms, the longest ${longestMs.toFixed(0)} ms.\n`;
  }
  writeFileSync(join(args.out, 'console.txt'), consoleLines.length ? `${consoleLines.join('\n')}\n` : 'No console errors or warnings.\n');
  writeFileSync(join(args.out, 'README.md'), [
    '# Workbench run',
    '',
    `- Checkout: ${checkout}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    `- Page: ${server.url}, ${args.light ? 'light' : 'dark'} scheme, ${VIEW.width}x${VIEW.height}${args['no-webgl'] ? ', WebGL off' : ''}`,
    `- Command: npm run workbench -- ${process.argv.slice(2).join(' ')}`,
    ...notes.map((n) => `- ${n}`),
    `- Console: ${consoleLines.length} error(s) or warning(s), ${pageErrors.length} uncaught (console.txt)`,
    traceLine.trimEnd(),
    '',
    '## Screens',
    '',
    ...shots.map((s) => `![${s}](${s})`),
    '',
  ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n'));
  console.log(`wrote ${shots.length} screenshot(s), console.txt and README.md to ${args.out}`);
  if (failure) throw failure;
  if (pageErrors.length && !args['keep-going']) {
    console.error(`the page threw ${pageErrors.length} uncaught error(s), first: ${pageErrors[0]}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = (() => { try { return parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); } })();
  if (args === null) console.log(USAGE);
  else run(args).catch((e) => { console.error(e.message ?? e); process.exitCode = 1; });
}
