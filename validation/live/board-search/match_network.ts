// Put a board's own matching parts (read from its files) on a solved antenna impedance, in post-processing.
//
//   npx tsx validation/live/board-search/match_network.ts --plan <name.matching.json> <solve.out.json | sweep.csv>
//   npx tsx validation/live/board-search/match_network.ts <networks.json> <board key> <solve.out.json>
//
// --plan takes what Live's own-antenna project read off the board file (probe_board.ts writes it beside the project):
// the port sits on the antenna-side pad of the first part fitted in series on the feed, so the copper from the antenna
// to it was solved in series, and the chain is the parts from there to the chip. This is the honest reading.
//
// networks.json lists, per board, the parts by hand, from the chip's RF pin to the antenna feed pad ('series' or
// 'shunt' to ground, value as printed in the board's files, 'DNP' for not fitted, 'TRACE' for a jumper closed by
// copper), and the chip's RF reference. That was for solves with the port at the antenna's own feed pad, where the
// line toward the chip hangs off the port as an open stub (stub_sensitivity.py says how much it moves the reading), so
// those readings are estimates.
//
// The solve is a solver output (.json with fGHz, zRe, zIm) or the sweep a laptop run of Live writes (.csv with columns
// f_GHz, Z_re_ohm, Z_im_ohm).
//
// The math is Live's own (src/live/feed_parts.ts): ideal parts (no ESR, no self-resonance), and the reading is the
// power-wave reflection seen by a source of the chip's impedance, |(Zin - Zs*)/(Zin + Zs)|.
import { readFileSync } from 'node:fs';
import { readingWithParts, readPartValue, type ChainPart, type ChipReference } from '../../../src/live/feed_parts';

interface HandPart { part: string; place: 'series' | 'shunt'; value: string }
interface HandNetwork { chip: string; reference: { ohm: [number, number] } | 'from-50'; referenceSource: string; parts: HandPart[]; designedAtGHz?: number }

/** A hand-listed network as Live's chain: antenna side first; DNP shunts left off, an unfitted series part refused. */
function chainOfHand(net: HandNetwork): ChainPart[] {
  return [...net.parts].reverse().flatMap((p): ChainPart[] => {
    if (p.value === 'DNP') { if (p.place === 'series') throw new Error(`series part ${p.part} is not fitted: the feed is open`); return []; }
    if (p.value === 'TRACE') return [{ part: p.part, place: p.place, value: 'closed', si: 'short' }];
    const si = readPartValue(p.part, p.value);
    if (!si) throw new Error(`can't read part value "${p.value}" of ${p.part}`);
    return [{ part: p.part, place: p.place, value: p.value, si }];
  });
}

const args = process.argv.slice(2);
let board: string, chain: ChainPart[], reference: ChipReference | null, bandGHz: [number, number], outFile: string, extra: Record<string, unknown> = {};
if (args[0] === '--plan') {
  const m = JSON.parse(readFileSync(args[1], 'utf8'));
  if (!m.applied) throw new Error(`${args[1]}: the parts don't go on after this solve (${m.whyNot})`);
  board = args[1]; chain = m.chain; reference = m.reference; bandGHz = m.bandGHz; outFile = args[2];
  extra = { portAt: m.port, notFitted: m.notFitted, chipPart: m.chip };
} else {
  const [netFile, key, out] = args;
  const net: HandNetwork = JSON.parse(readFileSync(netFile, 'utf8'))[key];
  board = key; chain = chainOfHand(net); bandGHz = [2.4, 2.4835]; outFile = out;
  reference = net.reference === 'from-50' ? { chip: net.chip, from50AtGHz: net.designedAtGHz ?? 2.44, source: net.referenceSource } : { chip: net.chip, ohm: net.reference.ohm, source: net.referenceSource };
}
/** A sweep as a laptop run of Live writes it: a header row, then one frequency per row. */
function sweepCsv(text: string) {
  const [head, ...rows] = text.trim().split(/\r?\n/).map((line) => line.split(','));
  const column = (name: string) => {
    const k = head.indexOf(name);
    if (k < 0) throw new Error(`${outFile} has no ${name} column (it has ${head.join(', ')})`);
    return rows.map((r) => Number(r[k]));
  };
  return { fGHz: column('f_GHz'), zRe: column('Z_re_ohm'), zIm: column('Z_im_ohm') };
}
const out = outFile.endsWith('.csv') ? sweepCsv(readFileSync(outFile, 'utf8')) : JSON.parse(readFileSync(outFile, 'utf8'));
if (!out.zRe || !out.zIm || [...out.zRe, ...out.zIm].some((v: number) => !Number.isFinite(v))) throw new Error(`${outFile} holds no impedance`);
const r = readingWithParts(chain, reference, out.fGHz, out.zRe, out.zIm, bandGHz);
const round = (s: { bestGHz: number; bestDb: number; bandDb: [number, number]; under10GHz: [number, number] | null }) => ({
  bestGHz: +s.bestGHz.toFixed(3), bestDb: +s.bestDb.toFixed(2), bandDb: s.bandDb.map((x) => +x.toFixed(2)), under10GHz: s.under10GHz ? s.under10GHz.map((x) => +x.toFixed(3)) : null,
});
console.log(JSON.stringify({
  board, ...extra, chip: reference?.chip ?? null, chipSourceOhm: r.chipSourceOhm.map((x) => +x.toFixed(2)), referenceSource: reference?.source ?? '50 ohm: no chip figure',
  parts: chain.map((p) => `${p.part} ${p.place} ${p.value}`), solve: { steps: out.steps, stoppedOnEnergy: out.stoppedOnEnergy, decayDb: out.decay },
  bareAgainst50: round(r.bareAgainst50), bareAgainstChip: round(r.bareAgainstChip), withParts: round(r.withParts),
}, null, 1));
