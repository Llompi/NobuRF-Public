import { readFileSync } from 'node:fs';
import { gunzipSync, strFromU8 } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { snapshot } from '../src/live/agent/actions';
import {
  antennaBoxMm, antennaName, antennaShownAsCopper, caseOpenings, DeviceSim, isSampleCase, showsRadio, surroundingsChange, surroundingsLabels, surroundingsOf, withSurroundings, type Device,
} from '../src/live/device/device';
import { creditOf, creditTextOf, demoNameOf, SPARKFUN_ESP32_THING, UP_FRONT_DEMO, upFrontDevice } from '../src/live/device/demo_board';
import { boardArt, registerBoardArt } from '../src/live/device/formats/board_design';
import { deviceHeadline } from '../src/live/device/headline';
import { readingAt } from '../src/live/device/lens_read';
import { applyMove, placePart } from '../src/live/device/moves';
import { composeBenchOffline } from '../src/live/device/offline';
import { openFiles } from '../src/live/device/open_file';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { deviceStore } from '../src/live/device/state';
import { picturedViews, viewShows } from '../src/live/device/take_away';
import { viewTrust } from '../src/live/device/view_trust';
import { ownAntennaProject } from '../src/live/own_antenna_project';
import { caseReadingsOf, meshRegistry } from '../src/live/device/enclosure';
import { DEMO_BOARD_KICAD, DEMO_BOARD_SCENE, DEMO_SAMPLE_CASE, demoBoardSceneJson, demoSampleCaseJson, HAND_SET, LEFT_OFF } from '../scripts/live/demo_board_scene';
import { esp32ThingCase, scaledBy, stlFile } from './fixtures/live/enclosure/realistic_cases';

const root = new URL('../', import.meta.url);
/** Settled as the release numbers were read: the starter box goldens' ticks. */
const settle = (d: Device) => { const sim = new DeviceSim(d); for (let n = 0; n < 1500; n++) sim.tick(20, 40); return sim.readings(); };
const hottestPart = (temps: Record<string, number>) => Object.entries(temps).sort((a, b) => b[1] - a[1])[0][0];
/** The demo board as its scene file reads, in open air: what the sample case is fitted round. */
const inOpenAir = () => sceneFromJson(readFileSync(new URL(DEMO_BOARD_SCENE, root), 'utf8')).device;

describe("Live's up-front demo board is the SparkFun ESP32 Thing", () => {
  beforeEach(() => deviceStore.reset());

  it('is the board up front, and the committed scene is what make_demo_board writes from the KiCad file', () => {
    expect(UP_FRONT_DEMO).toBe(SPARKFUN_ESP32_THING);
    const kicadText = strFromU8(gunzipSync(readFileSync(new URL(DEMO_BOARD_KICAD, root))));
    expect(readFileSync(new URL(DEMO_BOARD_SCENE, root), 'utf8')).toBe(demoBoardSceneJson(kicadText));
  });

  it('opens in its sample case with a fan, named as a sample case, with open air one pick away', () => {
    const d = deviceStore.get().device;
    expect(d).toEqual(upFrontDevice());
    expect(surroundingsOf(d)).toBe('own_case');
    expect(isSampleCase(d)).toBe(true);
    expect(d.enclosure).toMatchObject({ label: 'the sample case', sample: true, lengthMm: expect.closeTo(45.4, 1), widthMm: expect.closeTo(78.9, 1), heightMm: 34 });
    expect(d.fan).toMatchObject({ sizeMm: 30, onOpening: 0, blows: 'in', directionKnown: true });
    expect(caseOpenings(d).map((o) => [o.wall, Math.round(o.widthMm)])).toEqual([['xMin', 24], ['xMax', 24], ['yMin', 13]]);
    expect(surroundingsLabels(d).own_case).toBe('Sample case');
    expect(deviceHeadline(demoNameOf(d), surroundingsOf(d), { sampleCase: isSampleCase(d), fan: !!d.fan })).toBe('An ESP32 dev board in a sample case with a fan');
    // Open air is one pick in the Case bar; the sample case is set aside then (Z or Start over brings it back), so the
    // bench never keeps a case that isn't the person's, and own case can't be picked without one.
    const aired = surroundingsChange(d, 'open_air').device;
    expect(surroundingsOf(aired)).toBe('open_air');
    expect(aired.enclosure).toBeNull();
    expect(aired.fan).toMatchObject({ sizeMm: 30, fromSide: 'xMin' });
    expect(() => surroundingsChange(aired, 'own_case')).toThrow(/case/i);
    expect(surroundingsChange(d, 'starter_box').device.enclosure).toBeNull();
  });

  it('opens named as a demo, with the credit its license asks for', () => {
    const d = deviceStore.get().device;
    expect(d.board.lengthMm).toBeCloseTo(25.4, 2);
    expect(d.board.widthMm).toBeCloseTo(58.93, 2);
    expect(d.art).toBeDefined();
    for (const ref of LEFT_OFF) expect(d.parts.map((p) => p.id)).not.toContain(ref);
    expect(deviceHeadline(demoNameOf(d), 'open_air')).toBe('An ESP32 dev board in open air');
    // A change of surroundings, a save and a reload keep it the demo, with its credit; a board of the person's own is theirs.
    deviceStore.apply({ kind: 'set_surroundings', surroundings: 'open_air' });
    const reloaded = sceneFromJson(sceneToJson(deviceStore.get().device)).device;
    expect(reloaded.art).not.toBe(d.art);
    expect(demoNameOf(reloaded)).toBe('An ESP32 dev board');
    expect(creditOf(reloaded)).toBe(SPARKFUN_ESP32_THING.credit);
    expect(demoNameOf({ ...d, name: 'Gateway rev C' })).toBeNull();
    expect(creditOf({ ...d, name: 'Gateway rev C' })).toBeNull();
    // A scene file someone saves and shares carries the credit too, and opens as it was.
    const saved = sceneToJson(d, creditTextOf(d));
    expect(JSON.parse(saved).credit).toMatch(/SparkFun Electronics, CC BY-SA 4\.0.*github\.com\/sparkfun\/ESP32_Thing.*licenses\/by-sa\/4\.0/);
    expect(creditOf(sceneFromJson(saved).device)).toBe(SPARKFUN_ESP32_THING.credit);
    expect(creditTextOf({ ...d, name: 'Gateway rev C' })).toBeUndefined();
    // CC BY-SA 4.0 asks for the maker, the license and that it was changed; the links go to both.
    expect(SPARKFUN_ESP32_THING.credit).toEqual({
      line: expect.stringMatching(/SparkFun ESP32 Thing, by SparkFun Electronics, CC BY-SA 4\.0\..*part powers set for this demo/),
      sourceUrl: 'https://github.com/sparkfun/ESP32_Thing',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    });
  });

  it('shows its own antenna in the Radio view, in the copper SparkFun drew, with no patch standing in', () => {
    const d = upFrontDevice();
    expect(d.hasAntenna).toBe(false);
    expect(d.antennaPour).toBeNull();
    expect(d.ownAntenna).toMatchObject({ ref: 'E1', unsolvableBecause: null });
    expect(antennaShownAsCopper(d)).toBe(d.ownAntenna);
    expect(antennaName(d)).toBe('E1 antenna');
    // The antenna runs across the end of the board away from USB.
    const box = antennaBoxMm(d)!, usb = d.parts.find((p) => p.id === 'JP15')!;
    expect(box.lMm).toBeGreaterThan(0.9 * d.board.lengthMm);
    expect(box.yMm).toBeGreaterThan(0.8 * d.board.widthMm);
    expect(usb.yMm).toBeLessThan(0.1 * d.board.widthMm);
    expect(showsRadio(d)).toBe(true);
    expect(picturedViews(d)).toContain('radio');
    // Before a solve the view is the board as it is, so it carries no estimate label; after one it says what was solved.
    expect(viewTrust('radio', d, null)).toBeNull();
    expect(viewTrust('radio', d, { rough: false })).toMatchObject({ kind: 'estimated', line: expect.stringMatching(/^E1's own copper, solved full-wave/) });
    for (const said of [viewShows(d, 'radio', deviceStore.get().allShows, null), composeBenchOffline('How is the antenna doing?', d.parts, d)]) {
      expect(said).toMatch(/E1/);
      expect(said).not.toMatch(/stand-in|patch/i);
    }
    // The full solve is built from that copper, fed where the ESP32 feeds it.
    expect(ownAntennaProject(d, boardArt(d.art)!).feed.pad).toBe('ANT');
  });

  it('keeps parts, readings and the AI on the antenna where it is, not on the patch it does not have', () => {
    const d = upFrontDevice(), box = antennaBoxMm(d)!, chip = d.parts.find((p) => p.id === 'U5')!;
    // A chip has room beside where it sits, below the antenna, and none on the antenna.
    expect(placePart(d, chip, chip.xMm + 0.2, chip.yMm)).not.toBeNull();
    expect(placePart(d, chip, chip.xMm, box.yMm)).toBeNull();
    const sim = new DeviceSim(d);
    for (let n = 0; n < 200; n++) sim.tick(20, 40);
    const r = sim.readings(), reading = readingAt('antenna', 'heat', d, r, sim.fields(), 2.44)!;
    expect(reading.label).toBe('antenna temperature');
    // The end of the board the antenna is on runs cooler than the ESP32.
    expect(reading.value).toBeLessThan(r.partTempC.U2 - 3);
    expect(readingAt('antenna', 'radio', d, r, sim.fields(), 2.44)).toBeNull();
    const look = snapshot();
    expect(look.antenna).toBeNull();
    expect(look.ownAntenna).toMatchObject({ ref: 'E1', xMm: expect.closeTo(box.xMm, 1), yMm: expect.closeTo(box.yMm, 1), solved: null });
  });

  it("the AI's opening words name parts the board has", () => {
    const named = [...SPARKFUN_ESP32_THING.aiIntro.matchAll(/\(([A-Z][A-Z0-9]+)[,)]/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(3);
    const ids = upFrontDevice().parts.map((p) => p.id);
    for (const id of named) expect(ids).toContain(id);
  });

  it('the parts set by hand carry their figures, and the ESP32 runs hottest in open air', () => {
    const d = inOpenAir();
    for (const [ref, set] of Object.entries(HAND_SET)) expect(d.parts.find((p) => p.id === ref)).toMatchObject(set);
    expect(d.parts.reduce((sum, p) => sum + p.watts, 0)).toBeCloseTo(0.823, 3);
    const r = settle(d);
    expect(hottestPart(r.partTempC)).toBe('U2');
    expect(r.hottest.c).toBeGreaterThan(40);
    expect(r.hottest.c).toBeLessThan(55);
  }, 120_000);

  it('in its sample case with the fan, as it opens, the ESP32 and the regulator settle at about 54 °C, as the video shows', () => {
    const r = settle(upFrontDevice());
    for (const ref of ['U2', 'U3']) {
      expect(r.partTempC[ref], ref).toBeGreaterThan(52);
      expect(r.partTempC[ref], ref).toBeLessThan(56.5);
    }
  }, 120_000);

  it('in its video case Live finds both vents and the USB opening, and a fan on a vent cools the ESP32 by over 15 °C', async () => {
    deviceStore.load(inOpenAir(), 'The demo board in open air', true);
    const [opened] = await openFiles([stlFile('esp32 thing case', esp32ThingCase())]);
    expect(opened.error).toBeUndefined();
    const cased = deviceStore.get().device;
    expect(surroundingsOf(cased)).toBe('own_case');
    expect(caseOpenings(cased).map((o) => [o.wall, Math.round(o.widthMm)])).toEqual([['xMin', 24], ['xMax', 24], ['yMin', 13]]);
    const still = settle(cased);
    const fanned = applyMove(cased, { kind: 'fan' });
    expect(fanned.fan).toMatchObject({ onOpening: 0, blows: 'in' });
    const blown = settle(fanned);
    expect(hottestPart(still.partTempC)).toBe('U2');
    expect(still.partTempC.U2 - blown.partTempC.U2).toBeGreaterThan(15);
    // The starter box still takes it, for the one-tap tour of the three choices.
    expect(surroundingsOf(withSurroundings(cased, 'starter_box'))).toBe('starter_box');
  }, 300_000);

  it('the same case drawn in centimeters, in a file with no unit, is read in centimeters by the guess and offers the others', async () => {
    const [opened] = await openFiles([stlFile('esp32 thing case cm', scaledBy(esp32ThingCase(), 0.1))]);
    expect(opened.opened!.solidUnit!.reading).toEqual({ readIn: 'centimeter', picked: false, canReadIn: ['millimeter', 'inch'] });
    const cased = deviceStore.get().device;
    expect(surroundingsOf(cased)).toBe('own_case');
    expect(caseOpenings(cased)).toHaveLength(3);
  }, 120_000);

  // Last, since reading boards in fills the bench's few slots for board copper, and the up-front board's falls out.
  it('the committed sample case is what make_demo_board writes round the committed scene', async () => {
    expect(readFileSync(new URL(DEMO_SAMPLE_CASE, root), 'utf8')).toBe(await demoSampleCaseJson(readFileSync(new URL(DEMO_BOARD_SCENE, root), 'utf8')));
  }, 120_000);

  it("comes with what was read from its sample case, equal to a fresh read, so the first visit doesn't read the case", () => {
    const sampleCase = JSON.parse(readFileSync(new URL(DEMO_SAMPLE_CASE, root), 'utf8'));
    const board = JSON.parse(readFileSync(new URL(DEMO_BOARD_SCENE, root), 'utf8'));
    const text = JSON.stringify({ ...board, device: { ...board.device, ...sampleCase.device }, enclosureMesh: sampleCase.enclosureMesh });
    // Read afresh, as a drop of the case is: the seat, slice, features and air cell it works out.
    const fresh = sceneFromJson(text).device;
    new DeviceSim(fresh).tick(1, 1);
    const freshShape = meshRegistry.get(fresh.enclosure!.meshId)!;
    expect(caseReadingsOf(freshShape)).toEqual(sampleCase.caseReadings);
    // With the readings it carries: the same board, and nothing read beyond them.
    const seeded = sceneFromJson(text, sampleCase.caseReadings).device;
    new DeviceSim(seeded).tick(1, 1);
    expect(seeded).toEqual({ ...fresh, art: expect.any(String), enclosure: { ...fresh.enclosure, meshId: expect.any(String) } });
    expect(caseReadingsOf(meshRegistry.get(seeded.enclosure!.meshId)!)).toEqual(sampleCase.caseReadings);
    expect(new DeviceSim(seeded).readings()).toEqual(new DeviceSim(fresh).readings());
  });

  it('keeps its copper after more boards are brought than the copper store holds, so Start over shows it with copper', () => {
    const art = upFrontDevice().art!;
    const copper = boardArt(art)!;
    expect(copper).toBeDefined();
    for (let k = 0; k < 8; k++) registerBoardArt(`brought-board-${k}`, copper);
    expect(boardArt(art)).toBe(copper);
    // The store still drops the oldest of the boards brought.
    expect(boardArt('brought-board-0')).toBeUndefined();
    expect(boardArt('brought-board-7')).toBe(copper);
    deviceStore.reset();
    expect(boardArt(deviceStore.get().device.art)).toBe(copper);
  });

  /** A board of the person's own, dropped on the bench as a KiCad file. */
  const dropTheirBoard = async () => {
    const kicadText = strFromU8(gunzipSync(readFileSync(new URL(DEMO_BOARD_KICAD, root))));
    const [opened] = await openFiles([new File([kicadText], 'theirs.kicad_pcb')]);
    expect(opened.error).toBeUndefined();
    return deviceStore.get().device;
  };

  it("a board of the person's own leaves the sample case and its fan with the demo, and opens in open air", async () => {
    deviceStore.reset();
    expect(deviceStore.get().device.fan).toBeTruthy();
    const theirs = await dropTheirBoard();
    expect(surroundingsOf(theirs)).toBe('open_air');
    expect(theirs.enclosure ?? null).toBeNull();
    expect(theirs.fan ?? null).toBeNull();
  }, 60_000);

  it.each(['open_air', 'starter_box'] as const)("the demo's fan stays with the demo when %s was picked before the person's board came", async (picked) => {
    deviceStore.reset();
    deviceStore.apply({ kind: 'set_surroundings', surroundings: picked });
    expect(surroundingsOf(deviceStore.get().device)).toBe(picked);
    expect(deviceStore.get().device.fan, 'the fan came along with the pick').toBeTruthy();
    const theirs = await dropTheirBoard();
    expect(theirs.fan ?? null).toBeNull();
    expect(surroundingsOf(theirs)).toBe('open_air');
  }, 60_000);
});
