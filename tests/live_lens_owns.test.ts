import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim, type DeviceReadings } from '../src/live/device/device';
import { gestureAsk } from '../src/live/device/gestures';
import { airThroughVent, readingAt } from '../src/live/device/lens_read';
import { composeBenchOffline } from '../src/live/device/offline';
import { lensLine } from '../src/live/device/part_info';
import { deviceStore } from '../src/live/device/state';
import { menuFor, suggestionFor, targetId } from '../src/live/device/suggest';

const lensOf = (program: string) => /^root = Bench\("[^"]*", "(\w+)"/m.exec(program)?.[1];
const readings = (over: Partial<DeviceReadings>): DeviceReadings => ({ partTempC: {}, traceStrainMicro: {}, maxStrainMicro: 0, hottest: { c: 40, xMm: 0, yMm: 0 }, ...over } as DeviceReadings);

/** A demo device with its air and heat settled a little, so the fields read something. */
function settled(press = false) {
  const d = demoDevice();
  if (press) d.press = { xMm: 50, yMm: 28, newtons: 20 };
  const sim = new DeviceSim(d);
  for (let k = 0; k < 40; k++) sim.tick(20, 20, 1e9);
  return { d, sim, f: sim.fields(), r: sim.readings() };
}

describe('the lens keeps itself under a gesture', () => {
  it('a screen answering a gesture made in Air stays in Air; a typed ask lets the screen pick', () => {
    deviceStore.reset();
    deviceStore.setLens('air');
    deviceStore.answering(true);
    deviceStore.screenLens('heat');
    expect(deviceStore.get().lens).toBe('air');
    deviceStore.answering(false);
    deviceStore.screenLens('heat');
    expect(deviceStore.get().lens).toBe('heat');
  });
  it('in All, a gesture screen still picks the lens', () => {
    deviceStore.setLens('all');
    deviceStore.answering(true);
    deviceStore.screenLens('radio');
    expect(deviceStore.get().lens).toBe('radio');
    deviceStore.answering(false);
    deviceStore.setLens('all');
  });
  it('the ask names the view in a focused lens, and not in All', () => {
    const d = demoDevice();
    expect(gestureAsk({ kind: 'tap', id: 'bat' }, d, 'air').ask).toMatch(/I am looking at the air view: answer in it\.$/);
    expect(gestureAsk({ kind: 'tap', id: 'bat' }, d, 'all').ask).not.toMatch(/looking at the/);
    // A lens the gestures do not know (a plain device view) asks like All.
    expect(gestureAsk({ kind: 'tap', id: 'bat' }, d, 'device').ask).not.toMatch(/looking at the/);
  });
  it('the offline screen for any gesture made in a lens is in that lens', () => {
    const d = demoDevice();
    const gs = [
      { kind: 'tap' as const, id: 'bat' }, { kind: 'tap' as const, id: 'antenna' }, { kind: 'tap' as const, id: 'inlet' },
      { kind: 'press' as const, xMm: 50, yMm: 28, newtons: 20 },
      { kind: 'drag' as const, id: 'reg', fromMm: [60, 34] as [number, number], toMm: [58, 47] as [number, number] },
      { kind: 'reroute' as const, id: 'bat-reg', fromLenMm: 20, toLenMm: 30 },
    ];
    for (const lens of ['radio', 'heat', 'air', 'flex'])
      for (const g of gs) expect([lens, g.kind, lensOf(composeBenchOffline(gestureAsk(g, d, lens).ask, d.parts))]).toEqual([lens, g.kind, lens]);
  });
  it('a press in Heat or Air says it barely matters there and shows the bend; in Radio it watches the antenna', () => {
    const d = demoDevice(), g = { kind: 'press' as const, xMm: 50, yMm: 28, newtons: 20 };
    const heat = composeBenchOffline(gestureAsk(g, d, 'heat').ask);
    expect(gestureAsk(g, d, 'heat').ask).toMatch(/barely/);
    expect(heat).toMatch(/Callout\("press"/);
    expect(composeBenchOffline(gestureAsk(g, d, 'radio').ask)).toMatch(/Callout\("antenna"/);
    expect(gestureAsk(g, d, 'radio').ask).toMatch(/antenna/);
    // Flex and All keep the bend screen.
    expect(lensOf(composeBenchOffline(gestureAsk(g, d, 'all').ask))).toBe('flex');
  });
  it('the antenna is asked about in the lens: warmth in Heat, the bend in Flex, the band in Radio', () => {
    const d = demoDevice();
    expect(gestureAsk({ kind: 'tap', id: 'antenna' }, d, 'heat').ask).toMatch(/warm/);
    expect(gestureAsk({ kind: 'tap', id: 'antenna' }, d, 'flex').ask).toMatch(/bending/);
    expect(gestureAsk({ kind: 'tap', id: 'antenna' }, d, 'radio').ask).toMatch(/band center/);
  });
  it('a part tap without the view line still finds its lens from the question (older asks)', () => {
    expect(lensOf(composeBenchOffline('Tell me about reg (Regulator): how much does it strain when the board is pressed, and what would stiffen it?'))).toBe('flex');
  });
});

describe('vents are targets', () => {
  it('a tap on a vent asks about it in the lens and the offline screen pins a card on it', () => {
    const d = demoDevice();
    const { caption, ask } = gestureAsk({ kind: 'tap', id: 'inlet' }, d, 'air');
    expect(caption).toBe('Picked the inlet vent');
    expect(ask).toMatch(/^Tell me about the inlet vent: /);
    const screen = composeBenchOffline(ask, d.parts);
    expect(screen).toMatch(/Callout\("inlet"/);
    expect(lensOf(screen)).toBe('air');
    expect(composeBenchOffline(gestureAsk({ kind: 'tap', id: 'outlet' }, d, 'heat').ask)).toMatch(/Callout\("outlet"/);
    expect(gestureAsk({ kind: 'tap', id: 'inlet' }, d, 'heat').ask).toMatch(/cool/);
    // With no lens named, a vent is about the air.
    expect(lensOf(composeBenchOffline(gestureAsk({ kind: 'tap', id: 'inlet' }, d, 'all').ask))).toBe('air');
  });
  it('a vent maps to its callout id and offers vent moves, not antenna moves', () => {
    const d = demoDevice(), t = { kind: 'vent' as const, id: 'inlet' as const };
    expect(targetId(t)).toBe('inlet');
    expect(suggestionFor(d, readings({}), 2.44, t, 'air')).toMatchObject({ move: 'wider_vents' });
    expect(menuFor(d, readings({}), 2.44, t, 'air').map((m) => m.move)).toEqual(['wider_vents', 'fan']);
  });
  it('air goes through both vents of the demo case, and a closed vent reads nothing', () => {
    const { d, f } = settled();
    expect(airThroughVent(d, f.air, 'inlet')).toBeGreaterThan(0.01);
    expect(airThroughVent(d, f.air, 'outlet')).toBeGreaterThan(0.01);
    expect(airThroughVent({ ...d, inlet: null }, f.air, 'inlet')).toBe(0);
  });
});

describe('the callout reads in the lens', () => {
  const { d, f, r } = settled();
  it('the battery reads °C in Heat and All, air in Air, strain in Flex, its gap to the antenna in Radio', () => {
    expect(readingAt('bat', 'heat', d, r, f, 2.44)?.unit).toBe('°C');
    expect(readingAt('bat', 'all', d, r, f, 2.44)?.unit).toBe('°C');
    expect(readingAt('bat', 'device', d, r, f, 2.44)?.unit).toBe('°C');
    const air = readingAt('bat', 'air', d, r, f, 2.44)!;
    expect(air.unit).toBe('m/s');
    expect(air.label).toMatch(/air/);
    expect(readingAt('bat', 'flex', d, r, f, 2.44)?.unit).toBe('µε');
    expect(readingAt('bat', 'radio', d, r, f, 2.44)?.unit).toBe('mm from antenna');
  });
  it('the radio chip that drives the antenna reads the band in Radio', () => {
    expect(readingAt('mcu', 'radio', d, r, f, 2.44)).toMatchObject({ unit: 'GHz', state: 'good' });
    expect(readingAt('feed', 'radio', d, r, f, 2.30)).toMatchObject({ unit: 'GHz', state: 'bad' });
  });
  it('the antenna reads the band in Radio and All, the lens field elsewhere', () => {
    expect(readingAt('antenna', 'radio', d, r, f, 2.44)?.unit).toBe('GHz');
    expect(readingAt('antenna', 'all', d, r, f, 2.44)?.unit).toBe('GHz');
    expect(readingAt('antenna', 'heat', d, r, f, 2.44)?.unit).toBe('°C');
    expect(readingAt('antenna', 'air', d, r, f, 2.44)?.unit).toBe('m/s');
    expect(readingAt('antenna', 'flex', d, r, f, 2.44)?.unit).toBe('µε');
  });
  it('under a press, Flex reads the strain under the part', () => {
    const p = settled(true);
    const s = readingAt('reg', 'flex', p.d, p.r, p.f, 2.44)!;
    expect(s.label).toMatch(/strain under it/);
    expect(s.value).toBeGreaterThan(0);
  });
  it('vents read the air through them', () => {
    expect(readingAt('inlet', 'air', d, r, f, 2.44)).toMatchObject({ unit: 'm/s', label: 'air through the inlet' });
  });
});

describe('the part card leads with the lens', () => {
  const { d, f, r } = settled();
  const bat = d.parts.find((p) => p.id === 'bat')!, mcu = d.parts.find((p) => p.id === 'mcu')!;
  it('air, flex, radio and heat each lead with their own line', () => {
    expect(lensLine('air', d, bat, r.partTempC.bat, f, 2.44)).toMatch(/air/i);
    expect(lensLine('flex', d, bat, r.partTempC.bat, f, 2.44)).toMatch(/press/);
    expect(lensLine('radio', d, bat, r.partTempC.bat, f, 2.44)).toMatch(/mm from the antenna/);
    expect(lensLine('radio', d, mcu, r.partTempC.mcu, f, 2.44)).toMatch(/Drives the antenna/);
    expect(lensLine('heat', d, mcu, r.partTempC.mcu, f, 2.44)).toMatch(/°C/);
  });
});

describe('suggestions and the menu follow the lens', () => {
  const d = demoDevice();
  const hot = readings({ partTempC: { mcu: 75, reg: 75 }, hottest: { c: 75, xMm: 60, yMm: 30 } });
  it('in Radio, the radio chip never offers copper; out of band it offers a retune', () => {
    const s = suggestionFor(d, hot, 2.44, { kind: 'part', id: 'mcu' }, 'radio');
    expect(s && 'move' in s ? s.move : null).not.toBe('copper_pour');
    expect(suggestionFor(d, hot, 2.30, { kind: 'part', id: 'mcu' }, 'radio')).toMatchObject({ move: 'retune_antenna' });
    expect(menuFor(d, hot, 2.30, { kind: 'part', id: 'mcu' }, 'radio').map((m) => m.move)).toEqual(['retune_antenna']);
  });
  it('in Heat a hot part offers copper first; in Air the vents first', () => {
    expect(suggestionFor(d, hot, 2.44, { kind: 'part', id: 'reg' }, 'heat')).toMatchObject({ move: 'copper_pour' });
    expect(suggestionFor(d, hot, 2.44, { kind: 'part', id: 'reg' }, 'air')).toMatchObject({ move: 'wider_vents' });
    expect(menuFor(d, hot, 2.44, { kind: 'part', id: 'reg' }, 'air')[0].move).toBe('wider_vents');
    expect(menuFor(d, hot, 2.44, { kind: 'part', id: 'reg' }, 'air').map((m) => m.move)).not.toContain('copper_pour');
  });
  it('in Air a tall cool part says it stands in the stream', () => {
    expect(suggestionFor(d, readings({ partTempC: { bat: 30 } }), 2.44, { kind: 'part', id: 'bat' }, 'air')).toMatchObject({ hint: expect.stringMatching(/stream/) });
  });
  it('in Flex under a strong press a part offers a screw or a thicker board', () => {
    const pressed = { ...d, press: { xMm: 50, yMm: 28, newtons: 24 } };
    const menu = menuFor(pressed, readings({ maxStrainMicro: 1500 }), 2.44, { kind: 'part', id: 'reg' }, 'flex').map((m) => m.move);
    expect(menu).toEqual(['add_screw', 'thicker_board']);
  });
  it('in Heat the antenna offers nothing; All keeps what it offered before', () => {
    expect(suggestionFor(d, null, 2.30, { kind: 'antenna' }, 'heat')).toBeNull();
    expect(suggestionFor(d, null, 2.30, { kind: 'antenna' })).toMatchObject({ move: 'retune_antenna' });
    expect(suggestionFor(d, hot, 2.44, { kind: 'part', id: 'reg' })).toMatchObject({ move: 'copper_pour' });
  });
});

describe('a screen tells the truth after its own fix and after a let-go', () => {
  it('with no press, strain readings are neither good nor bad, and say there is no press', () => {
    const { d, r, f } = settled(false);
    const press = readingAt('press', 'flex', d, r, f, 2.44)!;
    expect(press.state).toBeUndefined();
    expect(press.label).toMatch(/no press now/);
    const trace = readingAt('reg-mcu', 'flex', d, r, f, 2.44)!;
    expect(trace.state).toBeUndefined();
    const pressed = settled(true);
    // No sourced strain limit: neutral under a press too. Only the radio band carries a verdict.
    expect(readingAt('press', 'flex', pressed.d, pressed.r, pressed.f, 2.44)!.state).toBeUndefined();
    expect(readingAt('antenna', 'radio', pressed.d, pressed.r, pressed.f, 2.30)!.state).toBe('bad');
  });
  it('a retune that lands in band retitles the screen as back in band, and only then', async () => {
    const { fixedTitle } = await import('../src/live/device/moves');
    expect(fixedTitle('retune_antenna', true)).toBe('Antenna back in band');
    expect(fixedTitle('retune_antenna', false)).toBe('Antenna retuned');
    expect(fixedTitle('move_part', true)).toBeNull();
  });
  it('a card follows the press it saw: one added just after it mounts counts, a new one after release is not the old one', async () => {
    const { nextPressPhase } = await import('../src/live/device/moves');
    let p = nextPressPhase('none', true);
    expect(p).toBe('pressed');
    p = nextPressPhase(p, false);
    expect(p).toBe('released');
    expect(nextPressPhase(p, true)).toBe('again');
    expect(nextPressPhase('none', false)).toBe('none');
  });
  it('a card stops repeating words its numbers no longer back: later changes and a released press name themselves', async () => {
    const { cardTitleNow } = await import('../src/live/device/moves');
    const base = { text: 'Lower strain, still bending', fixes: ['add_screw'], newest: null, press: 'pressed' as const, inBandNow: true };
    expect(cardTitleNow(base)).toBe('Lower strain, still bending');
    expect(cardTitleNow({ ...base, newest: { label: 'Use a 2.4 mm board', move: { kind: 'thicker_board' } } })).toBe('Applied: Use a 2.4 mm board');
    expect(cardTitleNow({ ...base, newest: { label: 'Add a screw by the press', move: { kind: 'add_screw' } } })).toBe('A screw holds the board');
    expect(cardTitleNow({ ...base, press: 'released' })).toBe('Thumb off, the board is flat');
    expect(cardTitleNow({ ...base, press: 'again' })).toBe('Pressed again');
    expect(cardTitleNow({ ...base, text: 'Warmest spot on the board', fixes: ['fan'], newest: { label: 'Swapped in TLV62569 buck', move: { kind: 'swap' } } })).toBe('Swapped in TLV62569 buck');
  });
});
