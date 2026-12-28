import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ago, compare, freeName, memoryStore, outlineOf, snapshotOf, type BoardMeta, type Snapshot } from '../src/live/device/boards';
import { boardsSession, mark, openBoard, remove, resetBoardsForTest, sinceLine, startBoards } from '../src/live/device/board_session';
import { deviceStore } from '../src/live/device/state';
import { demoDevice, type Device } from '../src/live/device/device';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { creditTextOf, isUnchangedUpFrontDemo, UP_FRONT_DEMO, upFrontDevice } from '../src/live/device/demo_board';
import { outlineOf as outline } from '../src/live/device/boards';

/** The name the up-front board is saved under: its silkscreen name, or the made-up sensor's. */
const UP_FRONT_NAME = upFrontDevice().name ?? 'Wireless sensor';
/** A change to the up-front board: it opens with a 30 mm fan in its sample case, and this puts a 50 mm one there. */
const biggerFan = () => deviceStore.apply({ kind: 'set_fan', fan: { ...deviceStore.get().device.fan!, sizeMm: 50 } });
/** A board as a scene file keeps it: its copper and its case's shape are registered again under new ids when the file is read. */
const asSaved = (d: Device) => ({ ...d, art: d.art === undefined ? undefined : expect.any(String), ...(d.enclosure ? { enclosure: { ...d.enclosure, meshId: expect.any(String) } } : {}) });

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

    biggerFan();
    await runUntilSettled();
    await boardsSession.saveNow();
    const [m] = await store.all();
    expect(m.name).toBe(UP_FRONT_NAME);
    expect(sceneFromJson((await store.scene(m.id))!).device).toEqual(asSaved(deviceStore.get().device));
    expect(m.last!.airPeakMps).toBeGreaterThan(1);
    expect(sinceLine()).toMatch(/Since they opened this board: .*°C/);
    const saved = deviceStore.get().device;

    // A later visit: the bench starts on the demo, then picks up the saved board.
    resetBoardsForTest(); deviceStore.reset();
    await startBoards({ resume: true, store });
    expect(deviceStore.get().device).toEqual(asSaved(saved));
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

    deviceStore.apply({ kind: 'copper_pour' });
    expect(boardsSession.get().welcome).toBe(false);
    await runUntilSettled();
    expect(sinceLine()).toMatch(/^\(Since their last visit: /);
    mark();
    expect(sinceLine()).toBe('');
  }, 120000);

  it('a change made before the solves settle still gets a before: the board as it began, settled on the side', async () => {
    await startBoards({ resume: false, store: memoryStore() });
    biggerFan(); // straight away, before any reading
    for (let i = 0; i < 400 && !boardsSession.get().baseline; i++) await new Promise((r) => setTimeout(r, 20));
    await runUntilSettled();
    expect(boardsSession.get().baseline?.kind).toBe('opened');
    expect(sinceLine()).toMatch(/Fastest air \d\.\d→\d\.\d m\/s/);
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
    biggerFan();
    await boardsSession.saveNow();
    all = await store.all();
    expect(all.map((b) => b.name)).toEqual([UP_FRONT_NAME]);
    // A scene file the same size as the board on the bench is still a board of its own, not written over it.
    deviceStore.load({ ...demoDevice(), name: 'Gateway rev C' }, 'Opened gateway.noburf-live.json', true);
    await boardsSession.saveNow();
    all = await store.all();
    expect(all.map((b) => b.name).sort()).toEqual(['Gateway rev C', UP_FRONT_NAME].sort());
    expect(sceneFromJson((await store.scene(all.find((b) => b.name === UP_FRONT_NAME)!.id))!).device.name).toBe(upFrontDevice().name);
    expect(await openBoard('nope')).toBe(false);
    expect(boardsSession.get().error).toMatch(/could not be read/);
  }, 120000);

  it('a change still waiting to be written when another board takes the bench is written to its own board', async () => {
    const store = memoryStore();
    await startBoards({ resume: false, store });
    biggerFan();
    await boardsSession.saveNow();
    deviceStore.apply({ kind: 'copper_pour' }); // not yet written...
    const edited = deviceStore.get().device;
    deviceStore.reset(); // ...when Start over takes the bench
    await new Promise((r) => setTimeout(r, 50));
    const [m] = await store.all();
    expect(sceneFromJson((await store.scene(m.id))!).device).toEqual(asSaved(edited));
  }, 60000);

  it('saves nothing while paused (the challenge board), starts once, and a deleted board stays deleted', async () => {
    const store = memoryStore();
    let challenge = true;
    await Promise.all([startBoards({ resume: false, store, paused: () => challenge }), startBoards({ resume: false, store })]);
    biggerFan();
    await boardsSession.saveNow();
    expect(await store.all()).toEqual([]);
    challenge = false;
    deviceStore.apply({ kind: 'copper_pour' });
    await boardsSession.saveNow();
    const [m] = await store.all();
    expect(m.name).toBe(UP_FRONT_NAME);
    // Another tab deletes it; this tab's next readings write must not bring it back.
    await store.remove(m.id);
    await store.put({ ...m, savedAt: 1 });
    expect(await store.all()).toEqual([]);
  }, 60000);

  it('reopening a board within one visit does not count as another visit', async () => {
    const store = memoryStore();
    await startBoards({ resume: false, store });
    biggerFan();
    await runUntilSettled();
    await boardsSession.saveNow();
    const [a] = await store.all();
    deviceStore.reset();
    deviceStore.apply({ kind: 'copper_pour' });
    await boardsSession.saveNow();
    for (let i = 0; i < 3; i++) { await openBoard(a.id); await openBoard((await store.all()).find((b) => b.id !== a.id)!.id); }
    expect((await store.all()).find((b) => b.id === a.id)!.visits).toEqual([]);
  }, 120000);

  /** A store holding one saved board, as an earlier visit would have left it. */
  async function storeWith(d: Device, name: string, meta: Partial<BoardMeta> = {}) {
    const store = memoryStore();
    const m: BoardMeta = { id: 'b1', name, createdAt: 1, savedAt: 1, openedAt: 1, outline: outline(d), last: null, visits: [], ...meta };
    await store.put(m, sceneToJson(d, creditTextOf(d)));
    return store;
  }
  /** A store holding a record exactly as an older build's board session saved it (tests/fixtures/live/saved_boards). */
  async function storeFromFixture(file: string, edit: (scene: { device: Device }) => void = () => {}) {
    const saved = JSON.parse(readFileSync(new URL(`./fixtures/live/saved_boards/${file}`, import.meta.url), 'utf8')) as { meta: BoardMeta; scene: { device: Device } };
    edit(saved.scene);
    const store = memoryStore();
    await store.put(saved.meta, JSON.stringify(saved.scene));
    return { store, meta: saved.meta, sceneText: JSON.stringify(saved.scene) };
  }
  const isUpFrontOpening = () => {
    const d = deviceStore.get().device;
    return d.surroundings === upFrontDevice().surroundings && d.enclosure?.sample === true && d.fan?.sizeMm === 30;
  };
  /** A change of the person's own, and the wait for it to be written. */
  async function changeAndSave() {
    biggerFan();
    await new Promise((r) => setTimeout(r, 20));
    await boardsSession.saveNow();
  }

  it('a returning visit opens the demo in its sample case in place of the demo saved unchanged, and saves the next change over that record', async () => {
    // A fresh visit opens in the sample case with its fan.
    await startBoards({ resume: true, store: memoryStore() });
    expect(isUpFrontOpening()).toBe(true);

    // Saved before the sample case existed (no version on the record): the board in open air with no fan, otherwise as
    // it opened then.
    const [openAirOpening] = UP_FRONT_DEMO.earlierOpenings();
    expect(openAirOpening.surroundings).toBe('open_air');
    expect(openAirOpening.fan ?? null).toBeNull();
    for (const [saved, meta] of [[openAirOpening, {}], [upFrontDevice(), { demo: UP_FRONT_DEMO.version }]] as const) {
      resetBoardsForTest(); deviceStore.reset();
      const store = await storeWith(saved, UP_FRONT_NAME, meta);
      await startBoards({ resume: true, store });
      expect(isUpFrontOpening()).toBe(true);
      // The record is the board on the bench: the next change saves over it, as the new opening plus the change, rather
      // than starting "SparkFun ESP32 Thing 2".
      expect(boardsSession.get()).toMatchObject({ currentId: 'b1', welcome: false });
      await changeAndSave();
      const all = await store.all();
      expect(all.map((b) => [b.id, b.name, b.demo])).toEqual([['b1', UP_FRONT_NAME, UP_FRONT_DEMO.version]]);
      const written = sceneFromJson((await store.scene('b1'))!).device;
      expect(written.enclosure?.sample).toBe(true);
      expect(written.fan?.sizeMm).toBe(50);
    }
  }, 120000);

  it('older saves of the demo, as 0db850cb and 0.3.0 wrote them, open the demo in its sample case; changed ones stay in the boards list untouched', async () => {
    // 0db850cb: the ESP32 Thing in open air with U3 dragged 1 mm (an accidental drag on a phone reads the same).
    const older = await storeFromFixture('esp32-thing-open-air-0db850cb.json');
    expect(older.meta.demo).toBeUndefined();
    await startBoards({ resume: true, store: older.store });
    expect(isUpFrontOpening()).toBe(true);
    expect(boardsSession.get()).toMatchObject({ currentId: null, welcome: false });
    expect(boardsSession.get().boards.map((b) => b.id)).toEqual([older.meta.id]);
    // A change saves the new demo as a record of its own, named apart from the older copy, which keeps what it held.
    await changeAndSave();
    const all = await older.store.all();
    expect(all.map((b) => b.name).sort()).toEqual([UP_FRONT_NAME, UP_FRONT_DEMO.nameBesideOlderCopy].sort());
    expect(all.find((b) => b.id !== older.meta.id)!.demo).toBe(UP_FRONT_DEMO.version);
    expect(await older.store.scene(older.meta.id)).toBe(older.sceneText);

    // The same save with the drag taken back: no change of the person's own, so the record is taken over.
    resetBoardsForTest(); deviceStore.reset();
    const undone = await storeFromFixture('esp32-thing-open-air-0db850cb.json', (scene) => {
      scene.device.parts = scene.device.parts.map((p) => (p.id === 'U3' ? { ...p, xMm: upFrontDevice().parts.find((q) => q.id === 'U3')!.xMm } : p));
    });
    await startBoards({ resume: true, store: undone.store });
    expect(isUpFrontOpening()).toBe(true);
    expect(boardsSession.get().currentId).toBe(undone.meta.id);

    // 0.3.0: the made-up sensor that opened it, with its regulator dragged. The new demo opens; the sensor stays listed,
    // and a saved copy of the new demo takes the board's own name (the sensor has another).
    resetBoardsForTest(); deviceStore.reset();
    const sensor = await storeFromFixture('made-up-sensor-0.3.0.json');
    await startBoards({ resume: true, store: sensor.store });
    expect(isUpFrontOpening()).toBe(true);
    expect(boardsSession.get().currentId).toBeNull();
    await changeAndSave();
    expect((await sensor.store.all()).map((b) => b.name).sort()).toEqual([UP_FRONT_NAME, 'Wireless sensor'].sort());
    expect(await sensor.store.scene(sensor.meta.id)).toBe(sensor.sceneText);
  }, 120000);

  it('an older save of the demo that the person opens from the list and keeps working on is resumed on later visits', async () => {
    const older = await storeFromFixture('esp32-thing-open-air-0db850cb.json');
    await startBoards({ resume: true, store: older.store });
    expect(boardsSession.get().currentId).toBeNull();
    // They pick the older copy from the list, raise U3's power and it is saved.
    expect(await openBoard(older.meta.id)).toBe(true);
    deviceStore.apply({ kind: 'set_power', part: 'U3', watts: 0.4 });
    await new Promise((r) => setTimeout(r, 20));
    await boardsSession.saveNow();
    expect((await older.store.all()).find((b) => b.id === older.meta.id)!.demo).toBe(false);

    // The next visit picks up where they left off: that record, with their change, not the demo beside it.
    resetBoardsForTest(); deviceStore.reset();
    await startBoards({ resume: true, store: older.store });
    expect(boardsSession.get().currentId).toBe(older.meta.id);
    expect(deviceStore.get().device.parts.find((p) => p.id === 'U3')!.watts).toBe(0.4);
    expect(deviceStore.get().device.surroundings).toBe('open_air');
  }, 120000);

  it('a returning visit reopens the demo as it opens now with changes of the person\'s own, and a board of their own, exactly as saved', async () => {
    const opening = upFrontDevice();
    const moved: Device = { ...opening, parts: opening.parts.map((p) => (p.id === 'U3' ? { ...p, xMm: p.xMm + 1 } : p)) };
    await startBoards({ resume: true, store: await storeWith(moved, UP_FRONT_NAME, { demo: UP_FRONT_DEMO.version }) });
    expect(deviceStore.get().device).toEqual(asSaved(moved));
    expect(boardsSession.get()).toMatchObject({ currentId: 'b1', welcome: true });

    // The up-front board's own file, brought in by the person (not begun as the demo): as saved, in open air.
    resetBoardsForTest(); deviceStore.reset();
    const [openAirOpening] = UP_FRONT_DEMO.earlierOpenings();
    const theirCopy: Device = { ...openAirOpening, parts: openAirOpening.parts.map((p) => (p.id === 'U3' ? { ...p, watts: 0.3 } : p)) };
    await startBoards({ resume: true, store: await storeWith(theirCopy, UP_FRONT_NAME, { demo: false }) });
    expect(boardsSession.get().currentId).toBe('b1');
    expect(deviceStore.get().device.surroundings).toBe('open_air');

    // A board of their own saved before the stamp: as saved.
    resetBoardsForTest(); deviceStore.reset();
    const d = demoDevice();
    const imported: Device = { ...d, name: 'My board', board: { ...d.board, lengthMm: 100 }, screws: [] };
    await startBoards({ resume: true, store: await storeWith(imported, 'My board') });
    expect(deviceStore.get().device).toEqual(asSaved(imported));
    expect(boardsSession.get().currentId).toBe('b1');
  }, 60000);

  it('a board begun as the demo is stamped with the demo\'s version, one from a file is not', async () => {
    const store = memoryStore();
    await startBoards({ resume: false, store });
    await changeAndSave();
    expect((await store.all())[0].demo).toBe(UP_FRONT_DEMO.version);
    const own = { ...demoDevice(), name: 'Gateway rev C' };
    deviceStore.load(own, 'Opened Gateway rev C');
    await new Promise((r) => setTimeout(r, 20));
    await boardsSession.saveNow();
    expect((await store.all()).find((b) => b.name === 'Gateway rev C')!.demo).toBe(false);
  }, 60000);

  it('the earlier openings are read once, not on every check of a saved board', () => {
    const spy = vi.spyOn(UP_FRONT_DEMO, 'earlierOpenings');
    for (let i = 0; i < 3; i++) isUnchangedUpFrontDemo(upFrontDevice());
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
    spy.mockRestore();
  });
});
