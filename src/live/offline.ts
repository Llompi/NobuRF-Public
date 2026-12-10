/**
 * A screen without a model, for a page served without a model key: the ask is
 * read for a frequency, a substrate and the views it mentions, and the answer
 * is written in OpenUI Lang, so the same Renderer and library draw it. The
 * page says when this is what answered.
 */
import type { PatchGeometry } from './patch_estimate';

const SUBSTRATES: Array<{ match: RegExp; name: string; epsR: number; tanDelta: number; hMm: number }> = [
  { match: /5880|duroid/i, name: 'RT/duroid 5880', epsR: 2.2, tanDelta: 0.0009, hMm: 0.787 },
  { match: /4003|rogers/i, name: 'RO4003C', epsR: 3.55, tanDelta: 0.0027, hMm: 0.813 },
  { match: /alumina/i, name: 'alumina', epsR: 9.8, tanDelta: 0.0001, hMm: 0.635 },
  { match: /fr-?4/i, name: 'FR-4', epsR: 4.4, tanDelta: 0.02, hMm: 1.6 },
];

const num = (x: number) => Number(x.toFixed(3)).toString();

export function composeOffline(ask: string, current: PatchGeometry, currentTargetGHz: number | null): string {
  const fMatch = ask.match(/(\d+(?:\.\d+)?)\s*(ghz|mhz)/i);
  const fGHz = fMatch ? Number(fMatch[1]) / (fMatch[2].toLowerCase() === 'mhz' ? 1000 : 1) : null;
  const hMatch = ask.match(/(\d+(?:\.\d+)?)\s*mm\b[^.]*?(thick|board|substrate)/i);
  const sub = SUBSTRATES.find((s) => s.match.test(ask));
  const views: string[] = [];
  if (/current|hot ?spot|flow|slot/i.test(ask)) views.push('CurrentMap()');
  if (/near|fring|edge|e-?field/i.test(ask)) views.push('NearField()');
  if (/pattern|far|lobe|beam|gain|directiv/i.test(ask)) views.push(/cut|plane/i.test(ask) ? 'FarField("cuts")' : 'FarField("3d")');
  if (/match|s11|return|bandwidth|resonan/i.test(ask)) views.push('ReturnLoss()');
  if (views.length === 0) views.push('CurrentMap()', 'FarField("3d")', 'ReturnLoss()');
  const epsR = sub?.epsR ?? current.epsR;
  const tanDelta = sub?.tanDelta ?? current.tanDelta;
  const hMm = hMatch ? Number(hMatch[1]) : sub?.hMm ?? current.hMm;
  const target = fGHz ?? currentTargetGHz;
  // A new frequency or substrate: let the app size the patch. Otherwise keep the one on screen.
  const patch = fGHz || sub || hMatch
    ? `Patch(${num(epsR)}, ${num(hMm)}${target ? `, ${num(target)}, ${num(tanDelta)}` : ''})`
    : `Patch(${num(epsR)}, ${num(hMm)}, ${target ? num(target) : 0}, ${num(tanDelta)}, ${num(current.lMm)}, ${num(current.wMm)}, ${num(current.feedXMm)})`;
  const title = `${target ? `${num(target)} GHz patch` : 'Patch'}${sub ? ` on ${sub.name}` : ''}`;
  const names = views.map((_, i) => `v${i}`);
  const rows: string[] = [];
  for (let i = 0; i < names.length; i += 2) rows.push(`r${i / 2} = Row([${names.slice(i, i + 2).join(', ')}])`);
  return [
    `root = Studio("${title}", [p, ${rows.map((_, i) => `r${i}`).join(', ')}, e, k])`,
    `p = ${patch}`,
    ...rows,
    ...views.map((v, i) => `${names[i]} = ${v}`),
    'k = CheckWithNobuRF()',
    'e = Readout()',
  ].join('\n');
}
