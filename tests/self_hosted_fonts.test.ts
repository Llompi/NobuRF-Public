/**
 * noburf.com's privacy page says no data is collected, so no page may ask a third party for its fonts:
 * a Google Fonts link hands every visitor's address to Google. The fonts live in site/assets/fonts and
 * src/ui/fonts (SIL OFL, licenses beside them). This scans every tracked page, stylesheet and script that
 * the site or the app is built from. launch/ is left out: it holds desk-run capture pages for videos,
 * which scripts/build_site.sh never copies to the site.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const THIRD_PARTY_FONTS = /fonts\.googleapis\.com|fonts\.gstatic\.com/i;

const files = execFileSync('git', ['ls-files', '-z', '--', '*.html', '*.css', '*.ts', '*.js', '*.mjs', 'site/_headers'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0')
  .filter((f) => f && !f.startsWith('launch/') && !f.startsWith('tests/'));

describe('fonts come from noburf.com itself', () => {
  it('finds the pages', () => {
    expect(files).toEqual(expect.arrayContaining(['workbench.html', 'fem-large.html', 'site/index.html', 'site/privacy/index.html']));
  });

  it('no page, stylesheet or script asks Google Fonts', () => {
    expect(files.filter((f) => THIRD_PARTY_FONTS.test(readFileSync(resolve(ROOT, f), 'utf8')))).toEqual([]);
  });
});
