/**
 * A small curated parts library whose numbers come from datasheets, each with
 * where it was read. A part swapped in from here sets its own power on the
 * board, worked out from the device: the radio's current in its mode, the
 * regulator's loss carrying that current, the connector's contact loss.
 * Sizes the datasheet text did not give are kept from the part it replaces.
 */
import { antennaKeepOutMm, type Device, type Part, type PartKind } from './device';

export interface Cite { doc: string; url: string; where: string }
export interface Spec { label: string; text: string; cite: Cite }

export type Category = 'regulator' | 'radio' | 'battery' | 'connector';

export interface RadioMode {
  id: string;
  label: string;
  /** Supply current in this mode, A, and the voltage the datasheet measured it at. */
  currentA: number;
  measuredV: number;
  /** Power the radio sends into the antenna, dBm (leaves the chip, so it is not heat). */
  rfOutDbm: number;
  cite: Cite;
}

export interface CatalogPart {
  id: string;
  name: string;
  maker: string;
  category: Category;
  kind: PartKind;
  /** One line: what it is. */
  what: string;
  /** Body size on the board, mm, when the datasheet gives it; absent means the replaced part's size is kept. */
  body?: { wMm: number; dMm: number; cite: Cite };
  /** Height above the board, mm (max), when the datasheet gives it. */
  heightMm?: { value: number; cite: Cite };
  specs: Spec[];
  modes?: RadioMode[];
  regulator?: { type: 'ldo' | 'buck'; outV: number; iqA: number; iqCite: Cite; maxA?: number; maxCite?: Cite; efficiencyMax?: number; efficiencyCite?: Cite };
  connector?: { contactOhm: number; cite: Cite };
  battery?: { pulseA: number; cite: Cite };
}

const AMS1117: Cite = { doc: 'AMS1117 datasheet (Advanced Monolithic Systems)', url: 'https://files.waveshare.com/upload/b/b8/AMS1117-datasheet.pdf', where: 'Electrical Characteristics' };
const TLV62569: Cite = { doc: 'TI TLV62569 datasheet, SLVSDG1C', url: 'https://www.ti.com/lit/pdf/slvsdg1', where: 'Features; 6.5 Electrical Characteristics' };
const ESP32C3: Cite = { doc: 'Espressif ESP32-C3 datasheet v2.5', url: 'https://documentation.espressif.com/esp32-c3_datasheet_en.html', where: 'Table 5-7, 3.3 V, 25 °C, 100 % TX duty, peak' };
const NRF52840: Cite = { doc: 'Nordic nRF52840 Product Brief v2.0', url: 'https://www.farnell.com/datasheets/2624111.pdf', where: 'Current consumption, DC-DC at 3 V' };
const NRF52840_PKG: Cite = { doc: 'Nordic nRF52840 Product Specification', url: 'https://docs.nordicsemi.com/r/bundle/ps_nrf52840/page/mec_spec.html', where: 'aQFN73 7 x 7 mm, Table 1' };
const CC2652R: Cite = { doc: 'TI CC2652R datasheet, SWRS207J', url: 'https://www.ti.com/lit/gpn/cc2652r', where: '8.6 Power Consumption, Radio Modes, VDDS 3.0 V, DC/DC on' };
const CR2032: Cite = { doc: 'Energizer CR2032 datasheet, EBC-4120F', url: 'https://assets.rs-online.com/v1698850139/Datasheets/fcff0b16226da70e14ee78f55512077d.pdf', where: 'Specifications' };
const USB4105: Cite = { doc: 'GCT USB4105 product specification, Rev A1', url: 'https://www.farnell.com/datasheets/3187780.pdf', where: '4.1 Ratings; 6.1.1 Low level contact resistance' };

export const CATALOG: CatalogPart[] = [
  {
    id: 'ams1117-3.3', name: 'AMS1117-3.3', maker: 'Advanced Monolithic Systems', category: 'regulator', kind: 'regulator',
    what: 'Linear regulator: turns 5 V into 3.3 V by burning the difference as heat',
    body: { wMm: 6.5, dMm: 3.5, cite: { ...AMS1117, where: 'Package Dimensions, 3 lead SOT-223 (mid of 6.30 to 6.71 by 3.30 to 3.71 mm)' } },
    heightMm: { value: 1.8, cite: { ...AMS1117, where: 'Package Dimensions, 3 lead SOT-223' } },
    specs: [
      { label: 'Dropout', text: '1.1 V at 800 mA', cite: AMS1117 },
      { label: 'Max output', text: '800 mA', cite: { ...AMS1117, where: 'Features' } },
      { label: 'θJA', text: '90 °C/W on a copper area (46 to 90 by mounting)', cite: { ...AMS1117, where: 'Absolute Maximum Ratings, note' } },
    ],
    regulator: { type: 'ldo', outV: 3.3, iqA: 0.005, iqCite: { ...AMS1117, where: 'Electrical Characteristics, quiescent current 5 mA typ' }, maxA: 0.8, maxCite: { ...AMS1117, where: 'Features' } },
  },
  {
    id: 'tlv62569', name: 'TLV62569 buck', maker: 'Texas Instruments', category: 'regulator', kind: 'regulator',
    what: 'Switching regulator: steps 5 V down to 3.3 V with little loss',
    body: { wMm: 2.9, dMm: 1.6, cite: { ...TLV62569, where: 'DBV mechanical drawing (2.75 to 3.05 by 1.45 to 1.75 mm)' } },
    heightMm: { value: 1.45, cite: { ...TLV62569, where: 'DBV mechanical drawing, max height' } },
    specs: [
      { label: 'Efficiency', text: 'up to 95 %', cite: { ...TLV62569, where: 'Features' } },
      { label: 'Quiescent', text: '35 µA, not switching', cite: { ...TLV62569, where: '6.5 Electrical Characteristics' } },
      { label: 'Inductor', text: '2.2 µH, 4 x 4 mm in TI\'s example', cite: { ...TLV62569, where: 'Table 4; 8.2 Typical Application' } },
    ],
    regulator: { type: 'buck', outV: 3.3, iqA: 35e-6, iqCite: { ...TLV62569, where: '6.5 Electrical Characteristics' }, efficiencyMax: 0.95, efficiencyCite: { ...TLV62569, where: 'Features: up to 95 % efficiency' } },
  },
  {
    id: 'esp32-c3', name: 'ESP32-C3', maker: 'Espressif', category: 'radio', kind: 'chip',
    what: 'Wi-Fi and Bluetooth LE radio with a RISC-V processor',
    body: { wMm: 5, dMm: 5, cite: { ...ESP32C3, where: 'Section 7, QFN32 5 x 5 mm' } },
    specs: [
      { label: 'Wi-Fi TX', text: '335 mA at 21 dBm', cite: ESP32C3 },
      { label: 'Wi-Fi RX', text: '84 mA', cite: ESP32C3 },
    ],
    modes: [
      { id: 'tx', label: 'Wi-Fi sending', currentA: 0.335, measuredV: 3.3, rfOutDbm: 21, cite: { ...ESP32C3, where: 'Table 5-7, TX 802.11b 1 Mbps at 21 dBm, peak, 100 % duty' } },
      { id: 'rx', label: 'Wi-Fi listening', currentA: 0.084, measuredV: 3.3, rfOutDbm: -Infinity, cite: { ...ESP32C3, where: 'Table 5-7, RX 802.11b/g/n HT20' } },
    ],
  },
  {
    id: 'nrf52840', name: 'nRF52840', maker: 'Nordic Semiconductor', category: 'radio', kind: 'chip',
    what: 'Bluetooth LE and Thread radio with an Arm Cortex-M4',
    body: { wMm: 7, dMm: 7, cite: NRF52840_PKG },
    heightMm: { value: 0.85, cite: NRF52840_PKG },
    specs: [
      { label: 'TX +8 dBm', text: '14.8 mA', cite: NRF52840 },
      { label: 'RX 1 Mbps', text: '4.6 mA', cite: NRF52840 },
    ],
    modes: [
      { id: 'tx8', label: 'Sending at +8 dBm', currentA: 0.0148, measuredV: 3, rfOutDbm: 8, cite: NRF52840 },
      { id: 'tx0', label: 'Sending at 0 dBm', currentA: 0.0048, measuredV: 3, rfOutDbm: 0, cite: NRF52840 },
      { id: 'rx', label: 'Listening', currentA: 0.0046, measuredV: 3, rfOutDbm: -Infinity, cite: NRF52840 },
    ],
  },
  {
    id: 'cc2652r', name: 'CC2652R', maker: 'Texas Instruments', category: 'radio', kind: 'chip',
    what: 'Zigbee, Thread and Bluetooth LE radio with an Arm Cortex-M4F',
    body: { wMm: 7, dMm: 7, cite: { ...CC2652R, where: 'Device Information, VQFN (48) 7.00 x 7.00 mm' } },
    specs: [
      { label: 'TX +5 dBm', text: '9.2 mA', cite: CC2652R },
      { label: 'RX', text: '6.9 mA', cite: CC2652R },
    ],
    modes: [
      { id: 'tx5', label: 'Sending at +5 dBm', currentA: 0.0092, measuredV: 3, rfOutDbm: 5, cite: CC2652R },
      { id: 'tx0', label: 'Sending at 0 dBm', currentA: 0.007, measuredV: 3, rfOutDbm: 0.3, cite: { ...CC2652R, where: '8.6 and Table 8-1 (setting 0 gives 0.3 dBm)' } },
      { id: 'rx', label: 'Listening', currentA: 0.0069, measuredV: 3, rfOutDbm: -Infinity, cite: CC2652R },
    ],
  },
  {
    id: 'cr2032', name: 'CR2032', maker: 'Energizer', category: 'battery', kind: 'battery',
    what: 'Lithium coin cell, 3 V',
    body: { wMm: 20, dMm: 20, cite: { ...CR2032, where: 'Specifications, diameter 19.80 to 20.00 mm' } },
    heightMm: { value: 3.2, cite: { ...CR2032, where: 'Specifications, height 2.90 to 3.20 mm' } },
    specs: [
      { label: 'Capacity', text: '225 mAh to 2.0 V, 10 kΩ load', cite: CR2032 },
      { label: 'Pulse test', text: '6.8 mA into 400 Ω', cite: CR2032 },
    ],
    battery: { pulseA: 0.0068, cite: { ...CR2032, where: 'Specifications, pulse test 6.8 mA at 2.7 V' } },
  },
  {
    id: 'usb4105', name: 'USB4105 USB-C', maker: 'GCT', category: 'connector', kind: 'connector',
    what: 'USB Type-C receptacle that brings 5 V onto the board',
    specs: [
      { label: 'VBUS rating', text: '5 A across the VBUS pins', cite: { ...USB4105, where: '4.1 Ratings' } },
      { label: 'Contact R', text: '40 mΩ max, new', cite: USB4105 },
    ],
    connector: { contactOhm: 0.04, cite: USB4105 },
  },
];

export const catalogPart = (id: string | undefined): CatalogPart | undefined => (id ? CATALOG.find((c) => c.id === id) : undefined);

/** Every citation a catalog part leans on, for the card's sources and the export. */
export function citesOf(c: CatalogPart): Cite[] {
  const all = [c.body?.cite, c.heightMm?.cite, ...c.specs.map((s) => s.cite), ...(c.modes ?? []).map((m) => m.cite), c.regulator?.iqCite, c.regulator?.maxCite, c.regulator?.efficiencyCite, c.connector?.cite, c.battery?.cite];
  const seen = new Set<string>();
  return all.filter((x): x is Cite => !!x && !seen.has(`${x.url}|${x.where}`) && !!seen.add(`${x.url}|${x.where}`));
}

/** The supply the board runs from (USB), V. A design input the card shows, not a datasheet number. */
export const USB_V = 5;

/** The part on the board a catalog part says what it is. */
export type BoardPart = Part;

const modeOf = (c: CatalogPart, p: BoardPart): RadioMode | undefined => c.modes?.find((m) => m.id === p.mode) ?? c.modes?.[0];
const dbmToW = (dbm: number) => (Number.isFinite(dbm) ? 10 ** (dbm / 10) / 1000 : 0);

/** The 3.3 V rail's regulator: the first regulator on the board; the others feed nothing. */
export const railRegulator = (d: Device) => d.parts.find((p) => p.kind === 'regulator');
/** The supply socket: the first connector on the board carries the board's input current; the others carry none. */
export const supplyConnector = (d: Device) => d.parts.find((p) => p.kind === 'connector');

/** Chips on the rail whose power no datasheet backs (not from the library, and no source from your AI), so a figure built on them says so. */
export function assumedLoads(d: Device): Part[] {
  return d.parts.filter((p) => p.kind === 'chip' && !catalogPart(p.catalogId) && p.watts > 0 && !p.powerFrom);
}

/** Chips on the rail whose power the person set themselves, with no source. */
function yourLoads(d: Device): Part[] {
  return d.parts.filter((p) => p.kind === 'chip' && !catalogPart(p.catalogId) && p.watts > 0 && p.powerFrom?.by === 'you');
}

/** Chips on the rail whose power your AI set from a datasheet it read, which NobuRF has not checked. */
function aiSourcedLoads(d: Device): Part[] {
  return d.parts.filter((p) => p.kind === 'chip' && !catalogPart(p.catalogId) && p.watts > 0 && p.powerFrom?.by === 'your_ai');
}

/** Power the rail's loads take, W: library radios from their mode (power at the voltage the datasheet measured), other chips from their assumed power. */
export function railLoadW(d: Device): number {
  return d.parts.reduce((w, p) => w + (p.kind === 'chip' ? supplyPowerW(p) : 0), 0);
}

export interface PowerWork { watts: number; how: string; caveats: string[] }

const loadsNote = (d: Device): string[] => {
  const listed = (parts: Part[]) => parts.map((p) => `${p.label} ${fmtW(p.watts)}`).join(', ');
  const assumed = assumedLoads(d), yours = yourLoads(d), fromAi = aiSourcedLoads(d);
  return [
    ...(assumed.length ? [`Load includes ${listed(assumed)}, assumed, not from a datasheet`] : []),
    ...(yours.length ? [`Load includes ${listed(yours)}, set by you or your AI, no source`] : []),
    ...(fromAi.length ? [`Load includes ${listed(fromAi)}, from your AI, not checked by NobuRF`] : []),
  ];
};

/** How much heat a part makes on this board and how that was worked out. Parts not from the library say their power is assumed. */
export function powerOf(d: Device, part: Part): PowerWork | null {
  const p = part as BoardPart, c = catalogPart(p.catalogId);
  if (!c) return null;
  if (c.modes) {
    const m = modeOf(c, p)!;
    const rf = dbmToW(m.rfOutDbm);
    const watts = Math.max(0, m.measuredV * m.currentA - rf);
    const reg = railRegulator(d);
    return {
      watts,
      how: `${m.measuredV} V × ${fmtA(m.currentA)}${rf > 0 ? ` − ${fmtW(rf)} sent to the antenna` : ''}`,
      caveats: [
        'Datasheet current at full duty: a radio that sleeps between packets runs cooler',
        ...(reg && !catalogPart(reg.catalogId) ? [`The ${reg.label.toLowerCase()}'s power is assumed and does not follow this radio; swap in a library regulator`] : []),
      ],
    };
  }
  if (c.regulator) {
    const r = c.regulator;
    const feeds = railRegulator(d)?.id === p.id;
    const loadW = feeds ? railLoadW(d) : 0, loadA = loadW / r.outV;
    const notes = feeds ? loadsNote(d) : ['Feeds nothing here (the first regulator on the board carries the rail); only its quiescent current'];
    if (r.type === 'ldo') {
      const watts = (USB_V - r.outV) * loadA + USB_V * r.iqA;
      return {
        watts,
        how: `(${USB_V} − ${r.outV} V) × ${fmtA(loadA)} + ${USB_V} V × ${fmtA(r.iqA)} quiescent`,
        caveats: [...(r.maxA && loadA > r.maxA ? [`Over its ${fmtA(r.maxA)} rating`] : []), ...notes],
      };
    }
    const eff = r.efficiencyMax!;
    const watts = loadW * (1 / eff - 1);
    return { watts, how: `${fmtW(loadW)} out at ${(eff * 100).toFixed(0)} % efficiency`, caveats: ['Datasheet says up to 95 %, so this is its best case', ...notes] };
  }
  if (c.connector) {
    if (supplyConnector(d)?.id !== p.id) return { watts: 0, how: 'Carries no current here (the first connector on the board is the supply)', caveats: [] };
    const inA = supplyCurrentA(d);
    const watts = inA * inA * 2 * c.connector.contactOhm;
    return { watts, how: `${fmtA(inA)}² × 2 contacts × ${(c.connector.contactOhm * 1000).toFixed(0)} mΩ`, caveats: ['Worst case: one contact each way at the rated maximum resistance', ...loadsNote(d)] };
  }
  return supplyConnector(d)
    ? { watts: 0, how: 'The board runs from its connector here, so the cell carries no current', caveats: [] }
    : { watts: 0, how: 'No supply drawing on it is modeled here', caveats: [] };
}

/** The current the board draws from its supply connector, A: the rail's loads and the regulator's loss, at USB's 5 V. */
export const supplyCurrentA = (d: Device) => (railLoadW(d) + railRegulatorLossW(d)) / USB_V;

/** A part's own supply power, W: a library radio's mode (volts × amps), else its set watts. */
export function supplyPowerW(p: Part): number {
  const c = catalogPart((p as BoardPart).catalogId), m = c && modeOf(c, p as BoardPart);
  return m ? m.measuredV * m.currentA : p.watts;
}

/** A library radio's supply current in its mode, A; null for anything else. */
export function radioCurrentA(p: Part): number | null {
  const c = catalogPart((p as BoardPart).catalogId), m = c && modeOf(c, p as BoardPart);
  return m ? m.currentA : null;
}

/** What a library radio sends into its antenna in its mode, W; null for anything else. */
export function radioOutW(p: Part): number | null {
  const c = catalogPart((p as BoardPart).catalogId), m = c && modeOf(c, p as BoardPart);
  return m ? dbmToW(m.rfOutDbm) : null;
}

function railRegulatorLossW(d: Device): number {
  const reg = railRegulator(d);
  if (!reg) return 0;
  return powerOf(d, reg)?.watts ?? reg.watts;
}

/** Set every catalog part's power from the device as it is now; parts not from the catalog keep theirs. */
export function powerParts(d: Device): Device {
  // Loads first, then the regulator that carries them, then the connector that carries both.
  let out = d;
  for (const kind of ['chip', 'regulator', 'connector', 'battery'] as PartKind[]) {
    out = { ...out, parts: out.parts.map((p) => (p.kind === kind && (p as BoardPart).catalogId ? { ...p, watts: round(powerOf(out, p)!.watts) } : p)) };
  }
  return out;
}

const round = (w: number) => Math.round(w * 1000) / 1000;
export const fmtA = (a: number) => (a >= 1 ? `${a.toFixed(2)} A` : a >= 0.1 ? `${(a * 1000).toFixed(0)} mA` : a >= 0.001 ? `${(a * 1000).toFixed(1)} mA` : `${(a * 1e6).toFixed(0)} µA`);
export const fmtW = (w: number) => (w >= 0.1 ? `${w.toFixed(2)} W` : `${(w * 1000).toFixed(0)} mW`);

const overlaps = (a: { xMm: number; yMm: number; wMm: number; dMm: number }, b: { xMm: number; yMm: number; wMm: number; dMm: number }) =>
  a.xMm < b.xMm + b.wMm && b.xMm < a.xMm + a.wMm && a.yMm < b.yMm + b.dMm && b.yMm < a.yMm + a.dMm;

/** A spot for a part of this size: as close to (cx, cy) as possible, on the board, clear of the antenna and the other parts. */
function freeSpot(d: Device, ignore: string | null, wMm: number, dMm: number, cx: number, cy: number): { xMm: number; yMm: number } | null {
  const keepOut = antennaKeepOutMm(d);
  const others = [...(keepOut ? [keepOut] : []), ...d.parts.filter((p) => p.id !== ignore)];
  let best: { xMm: number; yMm: number } | null = null, bestGap = Infinity;
  for (let y = 1; y <= d.board.widthMm - dMm - 1; y += 0.5) for (let x = 1; x <= d.board.lengthMm - wMm - 1; x += 0.5) {
    const gap = Math.hypot(x + wMm / 2 - cx, y + dMm / 2 - cy);
    if (gap >= bestGap) continue;
    const box = { xMm: x, yMm: y, wMm, dMm };
    if (!others.some((o) => overlaps(box, o))) { best = { xMm: x, yMm: y }; bestGap = gap; }
  }
  return best;
}

/** Put a catalog part in place of a part on the board: same id, so its traces stay wired. Null when it does not fit. */
export function swapPart(d: Device, partId: string, catalogId: string, mode?: string): Device | null {
  const old = d.parts.find((p) => p.id === partId), c = catalogPart(catalogId);
  if (!old || !c || categoryOf(old) !== c.category) return null;
  if (mode !== undefined && !c.modes?.some((m) => m.id === mode)) return null;
  const wMm = c.body?.wMm ?? old.wMm, dMm = c.body?.dMm ?? old.dMm;
  const at = freeSpot(d, old.id, wMm, dMm, old.xMm + old.wMm / 2, old.yMm + old.dMm / 2);
  if (!at) return null;
  const next: BoardPart = { ...old, ...at, wMm, dMm, kind: c.kind, label: c.name, heightMm: c.heightMm?.value ?? old.heightMm, catalogId: c.id, mode: c.modes ? (mode ?? c.modes[0].id) : undefined };
  if (!next.mode) delete next.mode;
  // The library part brings its own package and power; the old part's (and the pads it sat on) no longer describe it.
  delete next.pkg;
  delete next.powerFrom;
  delete next.importedFootprint;
  return powerParts({ ...d, parts: d.parts.map((p) => (p.id === old.id ? next : p)) });
}

/** Add a catalog part at the free spot nearest the board's middle. Null when there is no room. */
export function addPart(d: Device, catalogId: string): Device | null {
  const c = catalogPart(catalogId);
  if (!c) return null;
  // A part the datasheet gives no size or height for takes them from one of its kind on the board; with none to copy, it is not added.
  const like = d.parts.find((p) => p.kind === c.kind);
  if ((!c.body || !c.heightMm) && !like) return null;
  const wMm = c.body?.wMm ?? like!.wMm, dMm = c.body?.dMm ?? like!.dMm;
  const at = freeSpot(d, null, wMm, dMm, d.board.lengthMm / 2, d.board.widthMm / 2);
  if (!at) return null;
  const base = c.category === 'radio' ? 'radio' : c.category;
  let id = base;
  for (let n = 2; d.parts.some((p) => p.id === id); n++) id = `${base}${n}`;
  const part: BoardPart = { id, kind: c.kind, label: c.name, ...at, wMm, dMm, heightMm: c.heightMm?.value ?? like!.heightMm, watts: 0, catalogId: c.id };
  if (c.modes) part.mode = c.modes[0].id;
  return powerParts({ ...d, parts: [...d.parts, part] });
}

/** Change a catalog radio's mode; the regulator and connector follow. */
export function setMode(d: Device, partId: string, mode: string): Device | null {
  const p = d.parts.find((x) => x.id === partId) as BoardPart | undefined;
  const c = catalogPart(p?.catalogId);
  if (!p || !c?.modes?.some((m) => m.id === mode)) return null;
  return powerParts({ ...d, parts: d.parts.map((x) => (x.id === partId ? { ...x, mode } : x)) });
}

/** Catalog parts that could stand in for this one: same category as its kind. */
export function alternativesFor(part: Part): CatalogPart[] {
  const cat = categoryOf(part);
  return cat ? CATALOG.filter((c) => c.category === cat && c.id !== part.catalogId) : [];
}

/** The library category a part on the board belongs to; null for imported solids. */
export function categoryOf(part: Part): Category | null {
  return part.kind === 'regulator' ? 'regulator' : part.kind === 'chip' ? 'radio' : part.kind === 'battery' ? 'battery' : part.kind === 'connector' ? 'connector' : null;
}
