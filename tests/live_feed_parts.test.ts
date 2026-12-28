import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { Device, FeedPart, OwnAntenna } from '../src/live/device/device';
import { boardArt, type BoardArt } from '../src/live/device/formats/board_design';
import { openFiles } from '../src/live/device/open_file';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { deviceStore } from '../src/live/device/state';
import { chipReference, partState, readingWithParts, readPartValue, reflectionDb, throughChain, walkFeed, type ChainPart } from '../src/live/feed_parts';
import { ownAntennaProject } from '../src/live/own_antenna_project';
import { parseProject } from '../src/project/schema';

const real = (file: string) => new URL(`./fixtures/live/boards/real/${file}`, import.meta.url);
async function drop(file: string, edit: (text: string) => string = (text) => text): Promise<{ device: Device; art: BoardArt }> {
  const bytes = new TextEncoder().encode(edit(new TextDecoder().decode(gunzipSync(new Uint8Array(readFileSync(real(file)))))));
  const [one] = await openFiles([new File([bytes], file.replace(/\.gz$/, ''))]);
  if (!one.opened) throw new Error(one.error);
  const device = deviceStore.get().device;
  return { device, art: boardArt(device.art)! };
}
const hash = (project: unknown) => createHash('sha256').update(JSON.stringify(project)).digest('hex').slice(0, 16);
/** The same board with no parts read off its feed: the port where Live put it before the feed walk. */
const withoutFeedParts = (d: Device): Device => { const { feedParts: _, ...own } = d.ownAntenna!; return { ...d, ownAntenna: own }; };
const portOf = (plan: ReturnType<typeof ownAntennaProject>) => parseProject(plan.project).ports[0];
/** How far the port lies from a pad's center, in board mm. */
const portFrom = (plan: ReturnType<typeof ownAntennaProject>, pad: { xMm: number; yMm: number }) => {
  const port = portOf(plan);
  return Math.hypot(parseFloat(port.x as unknown as string) + plan.window.x0 - pad.xMm, parseFloat(port.y as unknown as string) + plan.window.y0 - pad.yMm);
};
/** Half a mesh cell's diagonal: the port on the mesh node nearest a point is never farther from it. */
const nearestNodeMm = (plan: ReturnType<typeof ownAntennaProject>) => (parseFloat((plan.project.mesh as { cell: string }).cell) * Math.SQRT2) / 2 + 1e-4;

describe('reading a part on the feed', () => {
  it('reads values with their units, or the reference letter\'s', () => {
    expect(readPartValue('C8', '5.6pF')).toMatchObject({ kind: 'C' });
    expect(readPartValue('C8', '5.6pF')!.si).toBeCloseTo(5.6e-12, 20);
    expect(readPartValue('C8', '0.8 pF')!.si).toBeCloseTo(0.8e-12, 20);
    expect(readPartValue('L1', '3.9nH')!.si).toBeCloseTo(3.9e-9, 18);
    expect(readPartValue('L1', '0R')).toEqual({ kind: 'R', si: 0 });
    expect(readPartValue('C3', '4n7')!.si).toBeCloseTo(4.7e-9, 18);
    expect(readPartValue('R1', '4R7')).toEqual({ kind: 'R', si: 4.7 });
    expect(readPartValue('R1', '10k')).toEqual({ kind: 'R', si: 10_000 });
    expect(readPartValue('C1', '100')).toEqual({ kind: 'C', si: 100 });
    for (const v of ['TBD', 'ESP32', '10k', '']) expect(readPartValue('C1', v), v).toBeNull();
    expect(readPartValue('U1', '3.3')).toBeNull();
  });

  it('tells fitted, not fitted, closed and open jumpers, and values it can\'t read', () => {
    const part = (ref: string, value: string, footprint = '0402', dnp = false) => ({ ref, value, footprint, dnp });
    expect(partState(part('C8', '5.6pF'))).toMatchObject({ is: 'fitted', value: { kind: 'C' } });
    for (const v of ['DNP', 'N.C.', 'NC', 'NF', 'do not place']) expect(partState(part('C5', v)).is, v).toBe('not fitted');
    expect(partState(part('C5', '1pF', '0402', true)).is).toBe('not fitted');
    expect(partState(part('L1', 'TBD')).is).toBe('unknown');
    // SparkFun's paste jumpers, as their footprints name them; KiCad's own.
    expect(partState(part('SJ3', 'TRACE', 'PAD-JUMPER-2-NC_BY_PASTE_NO_SILK')).is).toBe('closed');
    expect(partState(part('SJ4', 'U.FL', 'PAD-JUMPER-2-NO_NO_SILK')).is).toBe('open');
    expect(partState(part('JP1', '', 'Jumper:SolderJumper-2_P1.3mm_Bridged_RoundedPad1.0x1.5mm')).is).toBe('closed');
    expect(partState(part('JP2', '', 'Jumper:SolderJumper-2_P1.3mm_Open_RoundedPad1.0x1.5mm')).is).toBe('open');
    expect(partState(part('JP3', 'Jumper', 'Jumper:SolderJumper-2')).is).toBe('unknown');
    // A capacitor or inductor of 0 is no part; a resistor of 0 is a link.
    for (const [ref, v] of [['C8', '0pF'], ['C8', '0'], ['L1', '0nH']]) expect(partState(part(ref, v)).is, `${ref} ${v}`).toBe('unknown');
    expect(partState(part('R1', '0R')).is).toBe('fitted');
  });

  it('knows the chip makers\' RF impedances it was given, and no others', () => {
    expect(chipReference({ value: 'ESP3212', footprint: 'QFN48-0.4MM' })).toMatchObject({ chip: 'ESP32', ohm: [25, 0] });
    expect(chipReference({ value: 'ESP32-S3', footprint: 'QFN-56' })).toMatchObject({ chip: 'ESP32-S3', ohm: [35, 0] });
    expect(chipReference({ value: 'ESP8266', footprint: 'QFN32' })).toMatchObject({ chip: 'ESP8266', ohm: [39, 6] });
    expect(chipReference({ value: 'NRF52832', footprint: 'QFN48' })).toMatchObject({ chip: 'nRF52832', from50AtGHz: 2.44 });
    expect(chipReference({ value: 'ESP32-C3', footprint: 'QFN-32' })).toBeNull();
    expect(chipReference({ value: 'STM32WB55', footprint: 'QFN-48' })).toBeNull();
  });
});

describe('walking the feed', () => {
  const pad = (name: string, net: string, xMm = 0): OwnAntenna['pads'][number] => ({ name, net, xMm, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' });
  const two = (ref: string, value: string, a: string, b: string, footprint = '0402'): FeedPart => ({ ref, value, footprint, dnp: false, padCount: 2, pads: [pad('1', a), pad('2', b)] });
  const chip: FeedPart = { ref: 'U1', value: 'ESP32-D0WD', footprint: 'QFN-48', dnp: false, padCount: 49, pads: [pad('1', 'LNA_IN')] };
  const antenna = (feedParts: FeedPart[]): OwnAntenna => ({ ref: 'E1', label: 'E1', footprint: 'TRACE', x0Mm: 0, y0Mm: 0, x1Mm: 1, y1Mm: 1, unsolvableBecause: null, pads: [pad('1', 'ANT'), pad('2', 'GND')], feedParts });

  it('puts the port on the first part fitted in series and the rest after it, past a closed jumper', () => {
    const walk = walkFeed(antenna([
      two('SJ1', 'TRACE', 'ANT', 'A2', 'PAD-JUMPER-2-NC_BY_PASTE'), two('L2', 'DNP', 'A2', 'GND'), two('C1', '5.6pF', 'A2', 'LNA_IN'),
      two('L1', '2.7nH', 'LNA_IN', 'GND'), chip,
    ]), 'ANT');
    expect(walk.port?.part.ref).toBe('C1');
    expect(walk.port?.net).toBe('A2');
    expect(walk.bridged.map((p) => p.ref)).toEqual(['SJ1']);
    expect(walk.chain.map((c) => `${c.part} ${c.place}`)).toEqual(['C1 series', 'L1 shunt']);
    expect(walk.notFitted.map((p) => p.ref)).toEqual(['L2']);
    expect(walk.chip?.reference).toMatchObject({ chip: 'ESP32' });
    expect(walk.chainWhyNot).toBeNull();
  });

  it('keeps the port at the feed pad when the first part in series has no value, or the feed splits', () => {
    const tbd = walkFeed(antenna([two('C7', 'TBD', 'ANT', 'GND'), two('L1', 'TBD', 'ANT', 'RF'), two('C9', 'TBD', 'RF', 'GND')]), 'ANT');
    expect(tbd.port).toBeNull();
    expect(tbd.portStaysBecause).toMatch(/L1 in series has no value Live can read \(TBD\)/);
    const split = walkFeed(antenna([two('C1', '1pF', 'ANT', 'A'), two('C2', '1pF', 'ANT', 'B')]), 'ANT');
    expect(split.port).toBeNull();
    expect(split.portStaysBecause).toMatch(/splits at C1, C2/);
    const zero = walkFeed(antenna([two('C8', '0pF', 'ANT', 'LNA_IN'), chip]), 'ANT');
    expect(zero.port).toBeNull();
    expect(zero.portStaysBecause).toMatch(/C8 in series has no value Live can read \(0pF\)/);
    expect(walkFeed(antenna([chip]), 'ANT').port).toBeNull();
    expect(walkFeed(antenna([]), 'ANT')).toMatchObject({ port: null, portStaysBecause: null, chip: null });
  });

  it('moves the port but keeps the parts off when one past it has no value', () => {
    const walk = walkFeed(antenna([two('C1', '5.6pF', 'ANT', 'LNA_IN'), two('L1', 'TBD', 'LNA_IN', 'GND'), chip]), 'ANT');
    expect(walk.port?.part.ref).toBe('C1');
    expect(walk.chainWhyNot).toMatch(/L1 has no value Live can read/);
  });

  it('takes the one part of three or more pads at the feed\'s end as the chip, past a test point, and refuses two', () => {
    const testPoint: FeedPart = { ref: 'TP1', value: 'TP', footprint: 'TestPoint', dnp: false, padCount: 1, pads: [pad('1', 'LNA_IN')] };
    const ufl: FeedPart = { ref: 'J1', value: 'U.FL', footprint: 'U.FL', dnp: false, padCount: 3, pads: [pad('1', 'LNA_IN')] };
    expect(walkFeed(antenna([two('C1', '5.6pF', 'ANT', 'LNA_IN'), testPoint, chip]), 'ANT').chip?.part.ref).toBe('U1');
    const both = walkFeed(antenna([two('C1', '5.6pF', 'ANT', 'LNA_IN'), ufl, chip]), 'ANT');
    expect(both.chip).toBeNull();
    expect(both.chainWhyNot).toMatch(/the feed ends on J1, U1, so it can't tell which is the radio chip/);
  });

  it('puts a fitted shunt between the antenna and the port on at the port', () => {
    const walk = walkFeed(antenna([two('C15', '1pF', 'ANT', 'GND'), two('L1', '0R', 'ANT', 'LNA_IN'), chip]), 'ANT');
    expect(walk.chain.map((c) => `${c.part} ${c.place} ${c.value}`)).toEqual(['C15 shunt 1pF', 'L1 series 0R']);
  });
});

describe('the network on the solved impedance', () => {
  it('cascades ideal parts and reads the match against the chip', () => {
    const C = (part: string, place: ChainPart['place'], pF: number): ChainPart => ({ part, place, value: `${pF}pF`, si: { kind: 'C', si: pF * 1e-12 } });
    const f = 2.44e9, xc = -1 / (2 * Math.PI * f * 5.6e-12);
    const series = throughChain([C('C8', 'series', 5.6)], [25, 0], f);
    expect(series[0]).toBe(25);
    expect(series[1]).toBeCloseTo(xc, 9);
    // A shunt then a series part, antenna side first: (50 || jXc) + jXc.
    const z = throughChain([C('Cp', 'shunt', 5.6), C('Cs', 'series', 5.6)], [50, 0], f);
    const par = { re: (50 * xc * xc) / (2500 + xc * xc), im: (2500 * xc) / (2500 + xc * xc) };
    expect(z[0]).toBeCloseTo(par.re, 9);
    expect(z[1]).toBeCloseTo(par.im + xc, 9);
    // A conjugate match reads no reflection; a matched 50 ohm load against 50 ohm neither.
    expect(reflectionDb([25, 10], [25, -10])).toBeLessThan(-200);
    // The series 5.6 pF cancels +j11.6 ohm of antenna reactance: against 25 ohm, matched at 2.44 GHz.
    const r = readingWithParts([C('C8', 'series', 5.6)], { chip: 'ESP32', ohm: [25, 0], source: 'test' }, [2.4, 2.44, 2.48], [25, 25, 25], [-xc, -xc, -xc], [2.4, 2.4835]);
    expect(r.withParts.bestGHz).toBe(2.44);
    expect(r.withParts.bestDb).toBeLessThan(-40);
    expect(r.bareAgainst50.bestDb).toBeGreaterThan(-10);
    // A part that gives no number stops the reading rather than skipping the point.
    const zeroC: ChainPart = { part: 'C8', place: 'series', value: '0pF', si: { kind: 'C', si: 0 } };
    expect(() => readingWithParts([zeroC], null, [2.4, 2.44], [25, 25], [0, 0], [2.4, 2.4835])).toThrow(/reads NaN dB/);
  });
});

describe('Live\'s port on real boards', () => {
  it('the SparkFun ESP32 Thing is fed at C8\'s antenna-side pad, and nothing else in its project moves', async () => {
    const { device, art } = await drop('sparkfun-esp32-thing.kicad_pcb.gz');
    const c8 = device.ownAntenna!.feedParts!.find((p) => p.ref === 'C8')!;
    expect(c8.value).toBe('5.6pF');
    const onAntennaSide = c8.pads.find((p) => p.net === 'TRACE_ANT')!;
    const plan = ownAntennaProject(device, art), before = ownAntennaProject(withoutFeedParts(device), art);
    expect(plan.matching).toMatchObject({ port: { part: 'C8', net: 'TRACE_ANT' }, applied: true, notFitted: ['L2', 'L1'], chip: { ref: 'U2' } });
    expect(plan.matching!.chain.map((c) => `${c.part} ${c.place} ${c.value}`)).toEqual(['C8 series 5.6pF']);
    expect(plan.matching!.reference).toMatchObject({ chip: 'ESP32', ohm: [25, 0] });
    // On the mesh node nearest C8's pad, which has front copper and the back ground under it.
    expect(portFrom(plan, onAntennaSide)).toBeLessThanOrEqual(nearestNodeMm(plan));
    // About 4.6 mm of line from where the port was to C8, now solved in series.
    const port = portOf(plan), old = portOf(before);
    expect(Math.hypot(parseFloat(port.x as unknown as string) - parseFloat(old.x as unknown as string), parseFloat(port.y as unknown as string) - parseFloat(old.y as unknown as string))).toBeGreaterThan(4);
    expect({ ...plan.project, ports: [] }).toEqual({ ...before.project, ports: [] });
    const notes = plan.notes.join(' ');
    expect(notes).toMatch(/Fed at C8's pad on TRACE_ANT, the antenna side of C8 \(5\.6pF\), the first part fitted in series/);
    // Live shows the bare antenna at C8 against 50 Ω, and says C8 is not in that reading.
    expect(notes).toMatch(/is solved in series, as on the board\. Live shows the antenna there, against 50 Ω\./);
    expect(notes).toMatch(/Left out: the parts from C8 to U2 \(C8 5\.6pF in series\), inner copper layers, parts' bodies and the case\./);
    expect(notes).not.toMatch(/ideal parts|25 \+ j0|after the solve/);
    expect(notes).toMatch(/Not fitted, so left out: L2 and L1\./);
    expect(notes).not.toMatch(/parts between the radio chip and the antenna/);
  }, 120_000);

  it('the SparkFun ESP8266 Thing Dev is fed past its closed jumper SJ3, at C7, with SJ3 bridged in copper', async () => {
    const { device, art } = await drop('sparkfun-esp8266-thing-dev.kicad_pcb.gz');
    const plan = ownAntennaProject(device, art), before = ownAntennaProject(withoutFeedParts(device), art);
    expect(plan.matching).toMatchObject({ port: { part: 'C7', net: 'LNA2' }, applied: true, notFitted: ['SJ4', 'L2', 'L1'] });
    const c7 = device.ownAntenna!.feedParts!.find((p) => p.ref === 'C7')!.pads.find((p) => p.net === 'LNA2')!;
    expect(portFrom(plan, c7)).toBeLessThanOrEqual(nearestNodeMm(plan));
    // One more front shape, the bridge over SJ3's paste gap; the rest as before.
    const top = (p: typeof plan) => (p.project.geometry as { top: unknown[] }).top;
    expect(top(plan).length).toBe(top(before).length + 1);
    expect(plan.notes.join(' ')).toMatch(/SJ3, a closed solder jumper on the way, is bridged with copper, as solder closes it\./);
  }, 120_000);

  it('Watchy\'s feed parts are TBD, so its port and project stay as they were', async () => {
    const { device, art } = await drop('sqfmi-watchy.kicad_pcb.gz');
    const plan = ownAntennaProject(device, art);
    expect(hash(plan.project)).toBe(hash(ownAntennaProject(withoutFeedParts(device), art).project));
    expect(plan.matching).toMatchObject({ port: null, applied: false, unread: ['L1', 'C7'] });
    expect(plan.notes.join(' ')).toMatch(/The port stays at the antenna's pad: L1 in series has no value Live can read \(TBD\)\. No value in the file for C7, so left out\./);
    expect(plan.notes.join(' ')).toMatch(/Left out: the parts between the radio chip and the antenna/);
  }, 120_000);

  it('Bluey\'s first part in series has no ground under its pad, so the port takes the nearest node toward the antenna the solver takes', async () => {
    const { device, art } = await drop('electronut-bluey-v1.1.kicad_pcb.gz');
    const plan = ownAntennaProject(device, art), before = ownAntennaProject(withoutFeedParts(device), art);
    expect(plan.matching).toMatchObject({ port: { part: 'L3', pad: '2' }, applied: true });
    const l3 = device.ownAntenna!.feedParts!.find((p) => p.ref === 'L3')!.pads.find((p) => p.name === '2')!;
    const off = portFrom(plan, l3);
    expect(off).toBeGreaterThan(1);
    expect(off).toBeLessThan(1.5);
    expect({ ...plan.project, ports: [] }).toEqual({ ...before.project, ports: [] });
    expect(plan.notes.join(' ')).toMatch(/L3's pad holds no mesh node the solver takes as a port \(front copper and ground across a cell, clear of vias\), so the port sits on the nearest one along the line, 1\.2 mm from the pad toward the antenna/);
  }, 120_000);

  it('a first part in series with no node it can take keeps the port at the antenna\'s pad, and says why', async () => {
    const { device, art } = await drop('sparkfun-esp32-thing.kicad_pcb.gz');
    // C8's antenna-side pad moved past the board's edge: no copper, no track and no ground there.
    const own = device.ownAntenna!;
    const feedParts = own.feedParts!.map((p) => (p.ref !== 'C8' ? p : { ...p, pads: p.pads.map((q) => (q.net === 'TRACE_ANT' ? { ...q, xMm: -5 } : q)) }));
    const plan = ownAntennaProject({ ...device, ownAntenna: { ...own, feedParts } }, art);
    expect(hash(plan.project)).toBe(hash(ownAntennaProject(withoutFeedParts(device), art).project));
    expect(plan.matching).toMatchObject({ port: null, applied: false });
    expect(plan.notes.join(' ')).toMatch(/The port stays at the antenna's pad: C8's pad, the first part fitted in series on the feed, has no mesh node within 6 mm of it along the feed with ground under it, clear of vias, inside the solve's window\./);
  }, 120_000);

  it('a saved scene brings the feed parts back, and refuses a bad one', async () => {
    const { device } = await drop('sparkfun-esp32-thing.kicad_pcb.gz');
    const saved = sceneToJson(device);
    expect(sceneFromJson(saved).device.ownAntenna!.feedParts).toEqual(device.ownAntenna!.feedParts);
    const file = JSON.parse(saved);
    file.device.ownAntenna.feedParts[0].pads[0].xMm = 'left';
    expect(() => sceneFromJson(JSON.stringify(file))).toThrow(/bad antenna feed parts/);
  }, 120_000);

  it('a feed part with a value or net longer than a scene keeps is cut to fit, so the saved scene loads, and the walk still meets its nets', async () => {
    const longNet = `TRACE_ANT_${'X'.repeat(250)}`, longValue = `ESP3212${'-'.repeat(250)}`;
    const { device, art } = await drop('sparkfun-esp32-thing.kicad_pcb.gz', (text) => text.replaceAll('"TRACE_ANT"', `"${longNet}"`)
      .replace('(fp_text value "ESP3212"', `(fp_text value "${longValue}"`));
    const parts = device.ownAntenna!.feedParts!;
    expect(parts.find((p) => p.ref === 'U2')!.value).toHaveLength(200);
    expect(parts.find((p) => p.ref === 'C8')!.pads.some((q) => q.net === longNet.slice(0, 200))).toBe(true);
    expect(sceneFromJson(sceneToJson(device)).device.ownAntenna!.feedParts).toEqual(parts);
    expect(ownAntennaProject(device, art).matching).toMatchObject({ port: { part: 'C8' }, chip: { ref: 'U2' } });
  }, 120_000);
});
