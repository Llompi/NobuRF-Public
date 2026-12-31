/**
 * Walk the tags of an XML file (IPC-2581, Eagle) with their attributes, in
 * order, without building a tree: both formats put what the bench needs in
 * attributes, and a 50 MB IPC-2581 file walks this way in the time a DOM
 * would take to allocate. Works the same in the browser and in Node tests.
 */
export interface Tag {
  /** Local name, namespace prefix dropped. */
  name: string;
  attrs: Record<string, string>;
  /** '<a/>' and '<a>' open; '</a>' closes. A self-closing tag opens and closes at once. */
  open: boolean;
  close: boolean;
  /** The words right after the tag, up to the next one: what <text>...</text> holds. */
  words: () => string;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** A numeric reference as its character; one past Unicode's range stays as written rather than failing the file. */
const codePoint = (m: string, n: number) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m);
const unescape = (s: string) => (s.includes('&') ? s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => (e[0] === '#' ? codePoint(m, e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITY[e] ?? m)) : s);

export function* xmlTags(text: string): Generator<Tag> {
  const tag = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const attr = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    const attrs: Record<string, string> = {};
    if (m[3]) for (let a = attr.exec(m[3]); a; a = attr.exec(m[3])) attrs[a[1].replace(/^.*:/, '')] = unescape(a[2] ?? a[3]);
    attr.lastIndex = 0;
    const name = m[2].replace(/^.*:/, '');
    const after = tag.lastIndex;
    yield { name, attrs, open: m[1] !== '/', close: m[1] === '/' || m[4] === '/', words: () => { const end = text.indexOf('<', after); return unescape(text.slice(after, end < 0 ? undefined : end)); } };
  }
}

/** The root element's name, from the first tag that is not a declaration or comment. */
export function xmlRoot(text: string): string | null {
  const m = /<([A-Za-z_][\w.:-]*)[\s>/]/.exec(text.slice(0, 4000).replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/g, ''));
  return m ? m[1].replace(/^.*:/, '') : null;
}
