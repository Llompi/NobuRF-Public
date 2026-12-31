/**
 * The workbench's toolbar, tab note and drawing tools, measured in a browser. The page is served as it stands, without its script,
 * so this checks workbench.html and the stylesheets and needs no build and no GPU.
 */
import { resolve } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openBrowserOn } from './browser_helpers';

let repo: { base: string; browser: Browser; close: () => Promise<void> };

beforeAll(async () => { repo = await openBrowserOn(resolve(__dirname, '..')); }, 60_000);
afterAll(() => repo?.close());

/** The page as it looks before the first solve, with unsaved changes (the widest the toolbar gets while nothing is wrong). */
async function measure(width: number) {
  const page = await repo.browser.newPage({ viewport: { width, height: 800 } });
  await page.route('**/*.ts', (route) => route.abort());
  await page.goto(`${repo.base}workbench.html`, { waitUntil: 'load' });
  const layout = await page.evaluate(async () => {
    const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
    find('#validity').className = 'validity good';
    find('#validity').textContent = 'Ready to solve';
    find('#save').classList.add('unsaved');
    find('#tab-off-reason').textContent = 'Solve the project to see this.';
    find('#trace-margin-label').hidden = false;
    find('#trace-cut').hidden = false;
    await document.fonts.ready;
    const box = (selector: string) => find(selector).getBoundingClientRect();
    return {
      barHeight: box('.bar').height,
      nameToSource: box('.source-link').left - box('.wordmark').right,
      sourceToBadge: box('.alpha-badge').left - box('.source-link').right,
      solveTop: box('#solve').top,
      noteHeight: box('#tab-off-reason').height,
      toolGroup: box('.draw-tools .segmented').width,
      toolRows: new Set([...document.querySelectorAll('[data-tool]')].map((b) => b.getBoundingClientRect().top)).size,
      toolsPerRow: Math.max(...[...document.querySelectorAll('[data-tool]')].map((b, _, all) => [...all].filter((o) => o.getBoundingClientRect().top === b.getBoundingClientRect().top).length)),
      scrollsSideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  await page.close();
  return layout;
}

describe('workbench layout in a browser', () => {
  // One row on a 1440 px laptop, two down to a tablet, three on a phone (its third row is a label over a select).
  it.each([[1440, 56], [1280, 96], [768, 96], [393, 168], [360, 168]])('keeps the toolbar compact at %i px', async (width, tallest) => {
    const layout = await measure(width);
    expect(layout.barHeight).toBeLessThanOrEqual(tallest);
    expect(layout.nameToSource).toBeGreaterThanOrEqual(3);
    expect(layout.sourceToBadge).toBeGreaterThanOrEqual(3);
    expect(layout.scrollsSideways).toBe(false);
  }, 30_000);

  it('puts Solve on the first row of a phone', async () => {
    expect((await measure(393)).solveTop).toBeLessThan(20);
  }, 30_000);

  // Traces once wrapped alone onto a second row, against the right edge.
  it('lays the six drawing tools out as two full rows of three on a phone', async () => {
    const layout = await measure(393);
    expect([layout.toolRows, layout.toolsPerRow]).toEqual([2, 3]);
    expect(layout.toolGroup).toBeGreaterThan(393 - 40);
  }, 30_000);

  // Its top and bottom were once both set on phones, which stretched the note down the whole board.
  it.each([1440, 393])('keeps the note on a greyed-out tab as tall as its text at %i px', async (width) => {
    expect((await measure(width)).noteHeight).toBeLessThan(60);
  }, 30_000);
});
