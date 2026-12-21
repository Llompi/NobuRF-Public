import { beforeEach, describe, expect, it } from 'vitest';
import { ago, compare, freeName, memoryStore, outlineOf, snapshotOf, type Snapshot } from '../src/live/device/boards';
import { boardsSession, mark, openBoard, remove, resetBoardsForTest, sinceLine, startBoards } from '../src/live/device/board_session';
import { deviceStore } from '../src/live/device/state';
import { demoDevice } from '../src/live/device/device';
import { sceneFromJson } from '../src/live/device/scene_file';

const snap = (parts: Record<string, number>, extra: Partial<Snapshot> = {}): Snapshot => ({
  atMs: 0, parts: Object.fromEntries(Object.entries(parts).map(([id, c]) => [id, { label: id, c }])), hottestC: Math.max(...Object.values(parts)), airPeakMps: 1, antennaGHz: 2.44, strainMicro: 0, ...extra,
});

describe('what moved between two snapshots', () => {
  it('lists parts that moved, biggest first, and leaves out settling noise', () => {
    const { changes } = compare(snap({ reg: 67, mcu: 50, usb: 40 }), snap({ reg: 46, mcu: 47, usb: 40.3 }));
    expect(changes.map((c) => c.key)).toEqual(['part:reg', 'part:mcu']);
    expect(changes[0]).toMatchObject({ from: 67, to: 46, unit: '°C' });
  });

  it('reads air, antenna and strain, and names parts added or removed', () => {
    const { changes, added, removed } = compare(snap({ reg: 60, bat: 30 }), snap({ reg: 60, fan: 30 }, { airPeakMps: 1.8, antennaGHz: 2.41, strainMicro: 900 }));
    expect(changes.map((c) => c.key)).toEqual(['air', 'antenna', 'strain']);
    expect(added).toEqual(['fan']);
    expect(removed).toEqual(['bat']);
  });

  it('says nothing moved for the same readings, and skips the antenna on a board without one', () => {
    expect(compare(snap({ reg: 60 }), snap({ reg: 60.2 })).changes).toEqual([]);
    expect(compare(snap({ reg: 60 }, { antennaGHz: null }), snap({ reg: 60 }, { antennaGHz: 2.5 })).changes).toEqual([]);
  });

  it('names boards apart and says when in plain words', () => {
    expect(freeName('Wireless sensor', ['Wireless sensor', 'Wireless sensor 2'])).toBe('Wireless sensor 3');
    expect(freeName('  ', [])).toBe('Untitled board');
    expect(ago(1000, 1000 + 30e3)).toBe('just now');
    expect(ago(0, 3 * 3600e3)).toBe('3 h ago');
    expect(ago(0, 30 * 3600e3)).toBe('yesterday');
  });

  it('a board with no antenna keeps none in its outline or snapshot', () => {
    const d = { ...demoDevice(), hasAntenna: false };
    expect(outlineOf(d).antenna).toBeNull();
    const r = { partTempC: { reg: 50 }, caseAirC: 25, hottest: { c: 50, xMm: 0, yMm: 0 }, maxStrainMicro: 0, maxDeflectMm: 0, airPeakMps: 0.3, airPeakAtFanLimit: false, traceStrainMicro: {} };
    expect(snapshotOf(d, r, 2.4).antennaGHz).toBeNull();
    expect(Object.keys(snapshotOf(d, r, 2.4).parts)).toEqual(['reg']);
  });
});

/** Run the live solves until three readings in a row agree, as the bench's frame loop would. */
async function runUntilSettled() {
  for (let i = 0; i < 400; i++) {
    deviceStore.sim.tick(20, 30);
    deviceStore.ticked(true);
    await new Promise((r) => setTimeout(r, 0));
  }
}

describe('your boards, kept as you work', () => {
  beforeEach(() => { resetBoardsForTest(); deviceStore.reset(); });

  it('saves the demo once changed, reopens it as it was, and compares with the last visit', async () => {
    const store = memoryStore();
    await startBoards({ resume: true, store });
    await runUntilSettled();
    expect(await store.all()).toEqual([]); // an untouched demo is not saved
    expect(boardsSession.get().baseline?.kind).toBe('opened');

    deviceStore.apply({ kind: 'fan' });
    await runUntilSettled();
    await boardsSession.saveNow();
    const [m] = await store.all();
    expect(m.name).toBe('Wireless sensor');
    expect(sceneFromJson((await store.scene(m.id))!).device).toEqual(deviceStore.get().device);
    expect(m.last!.airPeakMps).toBeGreaterThan(1);
    expect(sinceLine()).toMatch(/Since they opened this board: .*°C/);
    const saved = deviceStore.get().device;

    // A later visit: the bench starts on the demo, then picks up the saved board.
    resetBoardsForTest(); deviceStore.reset();
    await startBoards({ resume: true, store });
    expect(deviceStore.get().device).toEqual(saved);
    const s = boardsSession.get();
    expect(s.welcome).toBe(true);
    expect(s.baseline).toMatchObject({ kind: 'visit', snap: m.last });
    expect((await store.all())[0].visits).toHaveLength(1);
    await runUntilSettled();
    expect(sinceLine()).toBe(''); // nothing changed since then
    // While readings stream in, the latest is written within a couple of seconds, without waiting for a pause.
    const t0 = Date.now();
    while (Date.now() - t0 < 1800) { deviceStore.sim.tick(1, 1); deviceStore.ticked(true); await new Promise((r) => setTimeout(r, 20)); }
    expect((await store.all())[0].last!.atMs).toBeGreaterThan(m.last!.atMs);

    deviceStore.apply({ kind: 'wider_vents' });
    expect(boardsSession.get().welcome).toBe(false);
    await runUntilSettled();
    expect(sinceLine()).toMatch(/^\(Since their last visit: /);
    mark();
    expect(sinceLine()).toBe('');
  }, 120000);

  it('a change made before the solves settle still gets a before: the board as it began, settled on the side', async () => {
    await startBoards({ resume: false, store: memoryStore() });
    deviceStore.apply({ kind: 'fan' }); // straight away, before any reading
    for (let i = 0; i < 400 && !boardsSession.get().baseline; i++) await new Promise((r) => setTimeout(r, 20));
    await runUntilSettled();
    expect(boardsSession.get().baseline?.kind).toBe('opened');
    expect(sinceLine()).toMatch(/Fastest air 0\.\d→\d\.\d m\/s/);
  }, 120000);

  it('a board from a file is saved at once as a board of its own; a deleted one stays deleted', async () => {
    const store = memoryStore();
    await startBoards({ resume: false, store });
    const d = demoDevice();
    deviceStore.load({ ...d, name: 'My board', board: { ...d.board, lengthMm: 80 }, screws: [] }, 'Loaded my-board.kicad_pcb');
    await boardsSession.saveNow();
    let all = await store.all();
    expect(all.map((b) => b.name)).toEqual(['My board']);
    await remove(all[0].id);
    deviceStore.apply({ kind: 'fan' });
    await boardsSession.saveNow();
    expect(await store.all()).toEqual([]);

    // Start over and change the demo: that is a new board, saved.
    deviceStore.reset();
    deviceStore.apply({ kind: 'fan' });
    await boardsSession.saveNow();
    all = await store.all();
    expect(all.map((b) => b.name)).toEqual(['Wireless sensor']);
    // A scene file the same size as the board on the bench is still a board of its own, not written over it.
    deviceStore.load({ ...demoDevice(), name: 'Gateway rev C' }, 'Opened gateway.noburf-live.json', true);
    await boardsSession.saveNow();
    all = await store.all();
    expect(all.map((b) => b.name).sort()).toEqual(['Gateway rev C', 'Wireless sensor']);
    expect(sceneFromJson((await store.scene(all.find((b) => b.name === 'Wireless sensor')!.id))!).device.name).toBeUndefined();
    expect(await openBoard('nope')).toBe(false);
    expect(boardsSession.get().error).toMatch(/could not be read/);
  }, 120000);

  it('a change still waiting to be written when another board takes the bench is written to its own board', async () => {
    const store = memoryStore();
    await startBoards({ resume: false, store });
    deviceStore.apply({ kind: 'fan' });
    await boardsSession.saveNow();
    deviceStore.apply({ kind: 'wider_vents' }); // not yet written...
    const edited = deviceStore.get().device;
    deviceStore.reset(); // ...when Start over takes the bench
    await new Promise((r) => setTimeout(r, 50));
    const [m] = await store.all();
    expect(sceneFromJson((await store.scene(m.id))!).device).toEqual(edited);
  }, 60000);

  it('saves nothing while paused (the challenge board), starts once, and a deleted board stays deleted', async () => {
    const store = memoryStore();
    let challenge = true;
    await Promise.all([startBoards({ resume: false, store, paused: () => challenge }), startBoards({ resume: false, store })]);
    deviceStore.apply({ kind: 'fan' });
    await boardsSession.saveNow();
    expect(await store.all()).toEqual([]);
    challenge = false;
    deviceStore.apply({ kind: 'wider_vents' });
    await boardsSession.saveNow();
    const [m] = await store.all();
    expect(m.name).toBe('Wireless sensor');
    // Another tab deletes it; this tab's next readings write must not bring it back.
    await store.remove(m.id);
    await store.put({ ...m, savedAt: 1 });
    expect(await store.all()).toEqual([]);
  }, 60000);

  it('reopening a board within one visit does not count as another visit', async () => {
    const store = memoryStore();
    await startBoards({ resume: false, store });
    deviceStore.apply({ kind: 'fan' });
    await runUntilSettled();
    await boardsSession.saveNow();
    const [a] = await store.all();
    deviceStore.reset();
    deviceStore.apply({ kind: 'wider_vents' });
    await boardsSession.saveNow();
    for (let i = 0; i < 3; i++) { await openBoard(a.id); await openBoard((await store.all()).find((b) => b.id !== a.id)!.id); }
    expect((await store.all()).find((b) => b.id === a.id)!.visits).toEqual([]);
  }, 120000);
});
