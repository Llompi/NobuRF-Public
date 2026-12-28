/**
 * Every page of the site shares one layout. The landing page once widened its own frame in its own <style>,
 * so the guide and video pages kept the old width and the header moved from page to page. These checks keep
 * the frame, the header and the guide list in one place each:
 * - the frame tokens (--page-width, --gutter, --measure) are set only in site/assets/site.css, and no page
 *   restyles the frame itself (.page, main, body, the header);
 * - every page with the site header has the same header: same wordmark, same tabs, same links;
 * - the landing page's guide cards, the list in site/assets/guides.<hash>.js and the guide folders agree;
 * - the guide script's name carries its content hash. The zone's browser cache keeps /assets/ files for
 *   hours (docs/hosting.md), so a changed script needs a new name, or returning readers keep the old list.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SITE = resolve(__dirname, '..', 'site');

// Pages that stand alone on purpose, without the site header. 404.html is served at whatever address was
// missed, so it can't use relative links and carries its own minimal styles; the privacy page is one statement.
const HEADERLESS = new Set(['404.html', 'privacy/index.html']);

function sitePages(): string[] {
  const pages = ['index.html', '404.html'];
  for (const entry of readdirSync(SITE, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(SITE, entry.name, 'index.html'))) pages.push(`${entry.name}/index.html`);
  }
  return pages;
}

const pages = sitePages();
const guideScripts = readdirSync(join(SITE, 'assets')).filter((name) => /^guides\b.*\.js$/.test(name));
const guideScript = guideScripts[0];

/** The width in pixels of a WebP file, from its first chunk (VP8, VP8L or VP8X). */
function webpWidth(file: string): number {
  const bytes = readFileSync(file);
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') return bytes.readUInt16LE(26) & 0x3fff;
  if (chunk === 'VP8L') return 1 + (bytes.readUInt16LE(21) & 0x3fff);
  if (chunk === 'VP8X') return 1 + bytes.readUIntLE(24, 3);
  throw new Error(`${file} is not a WebP file`);
}
const html = (page: string) => readFileSync(join(SITE, page), 'utf8');
const inlineStyles = (source: string) => ([...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
  + [...source.matchAll(/\sstyle="([^"]*)"/g)].map((m) => m[1]).join('\n')).replace(/\/\*[\s\S]*?\*\//g, '');

/** A page's link resolved against the site root, so `../#guides` on a guide page equals `#guides` on the landing page. */
function siteHref(page: string, href: string): string {
  if (/^[a-z]+:/i.test(href)) return href;
  const [path, hash = ''] = href.split('#');
  const resolved = path ? posix.normalize(posix.join(posix.dirname(`/${page}`), path)) : posix.dirname(`/${page}`);
  return `${resolved.replace(/\/?$/, '/')}${hash ? `#${hash}` : ''}`.replace('//', '/');
}

function header(page: string) {
  const block = html(page).match(/<header class="site-header">([\s\S]*?)<\/header>/)?.[1];
  if (!block) return null;
  const links = [...block.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({
    className: attrs.match(/class="([^"]*)"/)?.[1] ?? '',
    href: siteHref(page, attrs.match(/href="([^"]*)"/)![1]),
    text: inner.replace(/<img\b[^>]*src="([^"]*)"[^>]*>/g, (_, src) => `[img ${siteHref(page, src)}]`).replace(/\s+/g, ' ').trim(),
  }));
  // The wordmark goes to the top of the landing page; from there that is #main, from elsewhere the page itself.
  for (const link of links) if (link.className === 'wordmark' && link.href === '/#main') link.href = '/';
  return { framed: /^\s*<div class="page">/.test(block), links };
}

describe('site layout', () => {
  it('finds the pages', () => {
    expect(pages).toContain('index.html');
    expect(pages.length).toBeGreaterThan(5);
  });

  // A page drafted with {PLACEHOLDER} markers for numbers still to come must not go out with one left in it.
  it.each(pages)('%s has no unfilled {PLACEHOLDER} marker', (page) => {
    expect(html(page)).not.toMatch(/\{[A-Z][A-Z0-9_]+\}/);
  });

  it.each(pages)('%s does not set its own frame', (page) => {
    const styles = inlineStyles(html(page));
    expect(styles, 'frame tokens belong in site/assets/site.css').not.toMatch(/--(page-width|gutter|measure)\s*:/);
    // A rule whose selector is the frame itself (not a descendant like `.page h1`) and changes its width or margins.
    const frameRules = [...styles.matchAll(/(^|[{};])\s*([^{};@]+)\{([^}]*)\}/g)]
      .filter(([, , selector]) => selector.split(',').some((s) => /^(\.page|main|body|\.site-header(\s+\.page)?|\.site-footer(\s+\.page)?)$/.test(s.trim())))
      .filter(([, , , body]) => /(^|;)\s*(max-width|width|margin-inline|padding-inline|margin|padding)\s*:/.test(body));
    if (page === '404.html') return; // standalone on purpose, see HEADERLESS
    expect(frameRules.map(([rule]) => rule.trim())).toEqual([]);
  });

  it.each(pages.filter((p) => p !== '404.html'))('%s uses the shared stylesheets and no other', (page) => {
    const stylesheets = [...html(page).matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1].replace(/^(\.\.\/)+/, ''));
    expect(stylesheets).toContain('assets/site.css');
    for (const sheet of stylesheets) expect(['assets/site.css', 'assets/fonts.css'].includes(sheet), sheet).toBe(true);
  });

  // site.css draws a screenshot larger on a wide screen, which only stays sharp from a file with twice the pixels.
  it.each(pages)('%s marks screenshots that have only the pixels they are drawn with', (page) => {
    const images = [...html(page).matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).filter((tag) => /src="[^"]*assets\/guides\/[^"/]+\.webp"/.test(tag));
    for (const tag of images) {
      const file = join(SITE, posix.dirname(page), tag.match(/src="([^"]+)"/)![1]);
      const drawnWidth = Number(tag.match(/\swidth="(\d+)"/)![1]);
      const density = webpWidth(file) / drawnWidth;
      if (tag.includes('data-density="1"')) expect(density, tag).toBeLessThan(1.9);
      else expect(density, `${tag}: a 1x file needs data-density="1"`).toBeGreaterThanOrEqual(1.99);
    }
  });

  const framedPages = pages.filter((p) => !HEADERLESS.has(p));
  it.each(framedPages)('%s has the shared header, footer and guide picker', (page) => {
    const landing = header('index.html');
    const own = header(page);
    expect(own, 'site header').not.toBeNull();
    expect(own!.framed, 'header content sits in .page').toBe(true);
    // aria-current marks the page's own tab and is the one thing allowed to differ.
    expect(own!.links).toEqual(landing!.links);
    expect(html(page)).toMatch(/<footer class="site-footer">\s*<div class="page">/);
    // The landing page has the list itself; there the Guides tab scrolls to it.
    if (page === 'index.html') expect(html(page)).not.toContain('guides.js');
    else expect(html(page)).toContain(`<script src="../assets/${guideScript}" defer></script>`);
  });
});

describe('guide list', () => {
  const script = readFileSync(join(SITE, 'assets', guideScript), 'utf8');

  it('the guide script is named for its content', () => {
    expect(guideScripts).toHaveLength(1);
    const named = `guides.${createHash('sha256').update(script).digest('hex').slice(0, 8)}.js`;
    expect(guideScript, `rename site/assets/${guideScript} to ${named} and update the pages that load it`).toBe(named);
  });
  const listed: { slug: string; title: string }[] = JSON.parse(script.match(/const GUIDES = (\[[\s\S]*?\]);/)![1]);
  const landingCards = [...html('index.html').matchAll(/<a class="guide-card" href="([^"]+)\/">[\s\S]*?<span class="guide-card-title">([^<]+)<\/span>/g)]
    .map(([, slug, title]) => ({ slug, title: title.replace(/&nbsp;/g, ' ') }));

  it('the landing page shows the guides in the same order and words as the guide script', () => {
    expect(landingCards).toEqual(listed);
  });

  it('every listed guide has a page and a thumbnail, and every step-by-step page is listed', () => {
    for (const { slug } of listed) {
      expect(existsSync(join(SITE, slug, 'index.html')), slug).toBe(true);
      expect(existsSync(join(SITE, 'assets/guides/thumbs', `${slug}.webp`)), `${slug} thumbnail`).toBe(true);
    }
    const howTos = pages.filter((p) => html(p).includes('"@type": "HowTo"')).map((p) => p.replace('/index.html', ''));
    expect(howTos.length).toBeGreaterThan(0);
    for (const slug of howTos) expect(listed.map((g) => g.slug)).toContain(slug);
  });
});

describe("the homepage's field lines", () => {
  const names = readdirSync(join(SITE, 'assets')).filter((name) => name.startsWith('field-lines.'));
  const script = readFileSync(join(SITE, 'assets', names[0]), 'utf8');

  it('the drawing code is named for its content, and the homepage loads that name', () => {
    expect(names).toHaveLength(1);
    const named = `field-lines.${createHash('sha256').update(script).digest('hex').slice(0, 8)}.js`;
    expect(names[0], `rename site/assets/${names[0]} to ${named} and update site/index.html`).toBe(named);
    expect(html('index.html')).toContain(`from './assets/${named}'`);
  });

  it('the table of the solved field is whole', () => {
    const { axialCount, rhoCount, psi } = JSON.parse(script.match(/^const TABLE = (.*);$/m)![1]);
    expect(Buffer.from(psi, 'base64')).toHaveLength(2 * axialCount * rhoCount);
  });
});
