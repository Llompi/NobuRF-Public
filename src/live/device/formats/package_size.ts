/**
 * A part's body size from its package name, for files that place parts but
 * draw no outline (a pick-and-place list). Every size here is a guess and the
 * import card says so. Sources: KiCad's library naming (body size written in
 * the name, "QFN-32-1EP_5x5mm"), the EIA chip sizes, and JEDEC outline
 * bodies for the common leaded packages (lead span included).
 */
const CHIP: Record<string, [number, number]> = {
  '01005': [0.4, 0.2], '0201': [0.6, 0.3], '0402': [1.0, 0.5], '0603': [1.6, 0.8], '0805': [2.0, 1.25], '1206': [3.2, 1.6], '1210': [3.2, 2.5],
  '1812': [4.5, 3.2], '2010': [5.0, 2.5], '2512': [6.4, 3.2],
  // Metric names of the same sizes.
  '0402M': [0.4, 0.2], '0603M': [0.6, 0.3], '1005': [1.0, 0.5], '1608': [1.6, 0.8], '2012': [2.0, 1.25], '3216': [3.2, 1.6], '3225': [3.2, 2.5], '4532': [4.5, 3.2], '6332': [6.4, 3.2],
};
const FIXED: Array<[RegExp, [number, number]]> = [
  [/SOT-?223/i, [6.5, 7.0]], [/SOT-?89/i, [4.5, 4.0]], [/SOT-?23|SOT-?323|SC-?70/i, [2.9, 2.4]], [/SOT-?363|SOT-?563/i, [2.0, 2.1]],
  [/SOD-?123/i, [3.7, 1.6]], [/SOD-?323/i, [2.5, 1.3]], [/SOD-?523/i, [1.6, 0.8]], [/SMA\b|DO-?214AC/i, [5.2, 2.6]], [/SMB\b|DO-?214AA/i, [5.4, 3.6]], [/SMC\b|DO-?214AB/i, [7.9, 5.9]],
  [/MSOP-?8|VSSOP-?8|TSSOP-?8/i, [3.0, 4.9]], [/TO-?252|DPAK/i, [6.6, 10]], [/TO-?263|D2PAK/i, [10.2, 15]], [/TO-?220/i, [10.2, 4.6]], [/TO-?92/i, [5.2, 4.2]],
  [/USB.?C|USB_C/i, [8.9, 7.3]], [/Micro.?USB|USB_Micro/i, [7.5, 5.0]], [/CR2032/i, [20, 20]], [/ESP32-?WROOM|ESP-?WROOM/i, [18, 25.5]],
];

/** Body width (along x before turning) and depth, mm, or null when the name says nothing usable. */
export function packageSize(name: string): [number, number] | null {
  const n = name.replace(/\s+/g, '');
  // KiCad writes the body into the name: QFN-32-1EP_5x5mm_P0.5mm, LQFP-48_7x7mm, SOIC-8_3.9x4.9mm.
  const body = /(?:^|[_-])(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)(?:x\d+(?:\.\d+)?)?mm/i.exec(n);
  if (body) return [Number(body[1]), Number(body[2])];
  const header = /(\d+)x(\d+)[_-]?P(\d+(?:\.\d+)?)mm/i.exec(n);
  if (header) return [Number(header[2]) * Number(header[3]), Number(header[1]) * Number(header[3])];
  for (const [re, size] of FIXED) if (re.test(n)) return size;
  // The family must start the name or follow a separator (ISO1050 is no SO-1050), and pin counts stay plausible.
  const leaded = /(?:^|[_\-:\s])(SOIC|SO|SOP|MSOP|TSSOP|SSOP|DIP|PDIP)-?(\d+)(?![\d.])/i.exec(n);
  if (leaded && Number(leaded[2]) >= 4 && Number(leaded[2]) <= 64 && Number(leaded[2]) % 2 === 0) {
    const pins = Number(leaded[2]), kind = leaded[1].toUpperCase();
    const pitch = kind === 'MSOP' ? 0.5 : kind === 'TSSOP' || kind === 'SSOP' ? 0.65 : kind.endsWith('DIP') ? 2.54 : 1.27;
    const span = kind.endsWith('DIP') ? 7.62 + 1.5 : kind === 'MSOP' ? 4.9 : kind === 'TSSOP' ? 6.4 : kind === 'SSOP' ? 7.8 : 6.0;
    return [(pins / 2) * pitch + 0.4, span];
  }
  const chip = /(?:^|[^0-9])(01005|0201|0402|0603|0805|1206|1210|1812|2010|2512|1005|1608|2012|3216|3225|4532|6332)(?:[^0-9]|$)/.exec(n);
  if (chip) return CHIP[chip[1]];
  return null;
}
