import { describe, expect, it } from 'vitest';
import { demoDevice } from '../src/live/device/device';
import { gestureAsk, gestures, onPourEdge, outFromPatchMm, POUR_GAP_MAX_MM, pourGapForDrag, whereOnBoard } from '../src/live/device/gestures';
import { composeBenchOffline } from '../src/live/device/offline';
import { deviceStore } from '../src/live/device/state';

describe('gestures as asks', () => {
  const d = demoDevice();
  it('a press in the middle says so, with the load, and the fallback shows the bend', () => {
    const { caption, ask } = gestureAsk({ kind: 'press', xMm: d.board.lengthMm / 2, yMm: d.board.widthMm / 2, newtons: 23.6 }, d);
    expect(caption).toBe('Pressed the board near the middle, 24 N');
    expect(ask).toMatch(/pressed the board near the middle, at \(\d+, \d+\) mm with 24 N/);
    expect(composeBenchOffline(ask)).toMatch(/"flex"/);
  });
  it('a press at the edge names the edge or the part beside it', () => {
    expect(whereOnBoard(d, 1, d.board.widthMm / 2)).toMatch(/^(toward the left edge|by the )/);
  });
  it('a drag names the part and how far it went, and the fallback shows the heat', () => {
    const reg = d.parts.find((p) => p.id === 'reg')!;
    const { caption, ask } = gestureAsk({ kind: 'drag', id: 'reg', fromMm: [reg.xMm, reg.yMm], toMm: [reg.xMm + 3, reg.yMm + 4] }, d);
    expect(caption).toBe(`Moved the ${reg.label.toLowerCase()} 5 mm`);
    expect(ask).toContain(`moved reg (${reg.label})`);
    expect(composeBenchOffline(ask)).toMatch(/"heat"/);
  });
  it('a tap asks about that part by its id', () => {
    expect(gestureAsk({ kind: 'tap', id: 'mcu' }, d).ask).toMatch(/^Tell me about mcu \(/);
  });
  it('listeners get each gesture until they stop listening', () => {
    const got: string[] = [];
    const off = gestures.on((g) => got.push(g.kind));
    gestures.emit({ kind: 'tap', id: 'reg' });
    off();
    gestures.emit({ kind: 'tap', id: 'reg' });
    expect(got).toEqual(['tap']);
  });
});

describe('undo', () => {
  it('takes back a move and a change by hand, newest first, and skips checkpoints that changed nothing', () => {
    deviceStore.reset();
    const start = JSON.stringify(deviceStore.get().device);
    // A move the up-front board can take as it opens (it opens with its fan on, in its sample case).
    expect(deviceStore.apply({ kind: 'copper_pour' })).toBe(true);
    const withPour = JSON.stringify(deviceStore.get().device);
    deviceStore.checkpoint();
    deviceStore.update((dev) => ({ ...dev, press: { xMm: 40, yMm: 20, newtons: 20 } }));
    deviceStore.checkpoint(); // a tap that moved nothing
    expect(deviceStore.undo()).toBe(true);
    expect(JSON.stringify(deviceStore.get().device)).toBe(withPour);
    expect(deviceStore.undo()).toBe(true);
    expect(JSON.stringify(deviceStore.get().device)).toBe(start);
    expect(deviceStore.get().log).toEqual([]);
    expect(deviceStore.undo()).toBe(false);
  });
});

describe('the lens steers the ask', () => {
  const d = demoDevice();
  it('the same drag asks about heat in Heat, the band in Radio, strain in Flex', () => {
    const g = { kind: 'drag' as const, id: 'reg', fromMm: [60, 34] as [number, number], toMm: [58, 47] as [number, number] };
    expect(gestureAsk(g, d, 'heat').ask).toMatch(/cool/);
    expect(gestureAsk(g, d, 'radio').ask).toMatch(/in band/);
    expect(gestureAsk(g, d, 'flex').ask).toMatch(/strain/);
    expect(composeBenchOffline(gestureAsk(g, d, 'radio').ask)).toMatch(/"radio"/);
    expect(composeBenchOffline(gestureAsk(g, d, 'air').ask)).toMatch(/"air"/);
  });
  it('a reroute names the trace and its lengths', () => {
    const { caption, ask } = gestureAsk({ kind: 'reroute', id: 'bat-reg', fromLenMm: 20.4, toLenMm: 31.6 }, d, 'heat');
    expect(caption).toBe('Rerouted battery to regulator (20 to 32 mm)');
    expect(gestureAsk({ kind: 'reroute', id: 'usb-reg', fromLenMm: 23, toLenMm: 44 }, d).caption).toBe('Rerouted USB power in (23 to 44 mm)');
    expect(ask).toMatch(/trace bat-reg .* was 20 mm long, now 32 mm/);
  });
  it('under a press a reroute states the measured strain, so a longer route that strains less is not read as worse', () => {
    const pressed = { ...d, press: { xMm: 56, yMm: 39, newtons: 12 } };
    const g = { kind: 'reroute' as const, id: 'reg-mcu', fromLenMm: 12, toLenMm: 22, fromStrainMicro: 472.4, toStrainMicro: 405.2 };
    expect(gestureAsk(g, pressed, 'flex').ask).toMatch(/Measured peak strain on it: 472 µε before, 405 µε now/);
    expect(gestureAsk(g, d, 'flex').ask).not.toMatch(/Measured/);
  });
});

describe('undo past a new board', () => {
  it('a new board starts afresh: Z does not bring the old board back under the new screen', () => {
    deviceStore.reset();
    deviceStore.apply({ kind: 'fan' });
    const other = { ...deviceStore.get().device, board: { ...deviceStore.get().device.board, lengthMm: 120 }, art: 'kicad-test' };
    deviceStore.load(other, 'Loaded test.kicad_pcb');
    expect(deviceStore.undo()).toBe(false);
    expect(deviceStore.get().device.board.lengthMm).toBe(120);
    deviceStore.reset();
  });
});

describe('dragging the pour edge', () => {
  const d = { ...demoDevice(), antennaPour: { gapMm: 2 } };
  const a = d.antenna, midY = a.yMm + a.wMm / 2, midX = a.xMm + a.lMm / 2;
  it('measures out from the patch the way the edge is drawn: along a side, off a corner, and negative inside', () => {
    expect(outFromPatchMm(d, a.xMm - 3, midY)).toBeCloseTo(3);
    expect(outFromPatchMm(d, midX, a.yMm + a.wMm + 4)).toBeCloseTo(4);
    expect(outFromPatchMm(d, a.xMm - 2, a.yMm - 5)).toBeCloseTo(5);
    expect(outFromPatchMm(d, a.xMm + 1, midY)).toBeCloseTo(-1);
  });
  it('the edge is the handle on every side, and only there', () => {
    expect(onPourEdge(d, a.xMm - 2, midY)).toBe(true);
    expect(onPourEdge(d, a.xMm + a.lMm + 2.5, midY)).toBe(true);
    expect(onPourEdge(d, midX, a.yMm - 1.5)).toBe(true);
    expect(onPourEdge(d, a.xMm - 6, midY)).toBe(false);
    expect(onPourEdge(d, midX, midY)).toBe(false);
    expect(onPourEdge({ ...d, antennaPour: null }, a.xMm - 2, midY)).toBe(false);
    expect(onPourEdge({ ...d, antennaPour: undefined }, a.xMm - 2, midY)).toBe(false);
    expect(onPourEdge({ ...d, hasAntenna: false }, a.xMm - 2, midY)).toBe(false);
  });
  it('the gap follows the pointer out from the patch, keeps where it was grabbed, and stays within 0.1 to 15 mm (touching copper is not a gap)', () => {
    expect(pourGapForDrag(d, a.xMm - 4, midY)).toBe(4);
    expect(pourGapForDrag(d, midX, a.yMm + a.wMm + 6.04)).toBe(6);
    // Grabbed 0.5 mm outside the edge: the edge keeps that offset instead of jumping to the pointer.
    expect(pourGapForDrag(d, a.xMm - 4, midY, 0.5)).toBe(3.5);
    expect(pourGapForDrag(d, midX, midY)).toBe(0.1);
    expect(pourGapForDrag(d, a.xMm - 40, midY)).toBe(POUR_GAP_MAX_MM);
    expect(POUR_GAP_MAX_MM).toBe(15);
  });
  it('letting go asks about the tuning, in the Radio view whichever view it was dragged in', () => {
    const { caption, ask } = gestureAsk({ kind: 'pour', fromGapMm: 3, toGapMm: 0.5 }, d, 'heat');
    expect(caption).toBe('Moved the pour edge: gap 3.0 to 0.5 mm');
    expect(ask).toMatch(/from 3\.0 mm to 0\.5 mm from the patch.*in band\? I am looking at the radio view/);
    expect(composeBenchOffline(ask)).toMatch(/"radio"/);
  });
});

describe('tapping the antenna', () => {
  it('asks about the patch in the lens it was tapped in: the radio screen in Radio and All, the bend in Flex', () => {
    const { caption, ask } = gestureAsk({ kind: 'tap', id: 'antenna' }, demoDevice(), 'flex');
    expect(caption).toBe('Picked the patch antenna');
    expect(ask).toMatch(/detune/);
    expect(composeBenchOffline(ask)).toMatch(/Bench\("[^"]*", "flex"/);
    expect(composeBenchOffline(gestureAsk({ kind: 'tap', id: 'antenna' }, demoDevice(), 'radio').ask)).toMatch(/"radio"/);
    expect(composeBenchOffline(gestureAsk({ kind: 'tap', id: 'antenna' }, demoDevice(), 'all').ask)).toMatch(/"radio"/);
  });
});
