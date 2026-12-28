/**
 * The board Live opens with, in one place. To put another board up front, point UP_FRONT_DEMO at it: the bench, Start
 * over, the saved boards list, the Device view's headline and the AI's opening words all read it from here.
 *
 * demoDevice() in device.ts stays the made-up wireless sensor that 0.3.0 opened with. It is kept unchanged as a test
 * fixture, because the frozen 0.3.1 acceptance tests and the starter box goldens read it. It no longer opens the app.
 */
import { demoDevice, isSampleCase, withoutSampleCase, withSurroundings, type Device } from './device';
import { pinBoardArt } from './formats/board_design';
import { sceneFromJson } from './scene_file';
import sparkfunEsp32ThingScene from './demo_boards/sparkfun-esp32-thing.scene.json';
import sparkfunEsp32ThingSampleCase from './demo_boards/sparkfun-esp32-thing.sample-case.json';

/** How the demo's sample case is named: a case made for the demo board, never the person's own. */
export const SAMPLE_CASE_LABEL = 'the sample case';

export interface UpFrontDemo {
  /** Which opening of the board this is, counted up each time how it opens changes (its case, its fan): a saved record
   *  of the demo stamped with an older one, or with none, opens as the board opens now (board_session.ts). */
  version: number;
  /** Builds the board as it opens. */
  build: () => Device;
  /** Builds the board as it opened in earlier releases, each one way: a saved copy left as one of these opens as the
   *  board opens now. */
  earlierOpenings: () => Device[];
  /** What the Device view headline calls it before it is changed into the person's own ("A wireless sensor"). */
  headlineName: string;
  /** One sentence for the AI on what is on screen when a visit starts. */
  aiIntro: string;
  /** The credit the board's license asks for, shown in the app and the docs; null for a board of this repo's own. */
  credit: { line: string; sourceUrl: string; licenseUrl: string } | null;
  /** What a saved copy of the board as it opens now is named while a changed copy of an older opening stays in the
   *  person's boards, so the two are told apart. */
  nameBesideOlderCopy: string;
}

/** The made-up wireless sensor 0.3.0 opened with, in open air. */
export const MADE_UP_SENSOR: UpFrontDemo = {
  version: 1,
  build: () => withSurroundings(demoDevice(), 'open_air'),
  earlierOpenings: () => [],
  headlineName: 'A wireless sensor',
  aiIntro: 'On screen is a small wireless sensor, in 3D: a 90 x 56 mm FR-4 board with a 2.4 GHz patch antenna at the left end, a radio chip (mcu, 0.6 W), a regulator (reg, 0.9 W), a coin cell (bat) and a USB connector (usb), four corner screws.',
  credit: null,
  nameBesideOlderCopy: 'Wireless sensor',
};

/**
 * SparkFun's ESP32 Thing, a real open hardware board (CC BY-SA 4.0), read from its board file with the power of its warm
 * parts set for one plain story: plugged into USB, Wi-Fi busy, its battery full. Its antenna is drawn in the board's own
 * copper, so the Radio view shows and solves the real one. demo_boards/README.md says what changed from the file. It
 * opens in a sample case made for it (the 0.3.1 video's case), with a 30 mm fan on the case's left opening blowing in;
 * the Case bar takes it to open air in one pick.
 */
export const SPARKFUN_ESP32_THING: UpFrontDemo = {
  // 1: open air with no fan; 2: in the sample case with a 30 mm fan.
  version: 2,
  // The sample case comes with what was read from it, so the first visit doesn't read the case before its first frame.
  build: () => sceneFromJson(JSON.stringify({
    ...sparkfunEsp32ThingScene,
    device: { ...sparkfunEsp32ThingScene.device, ...sparkfunEsp32ThingSampleCase.device },
    enclosureMesh: sparkfunEsp32ThingSampleCase.enclosureMesh,
  }), sparkfunEsp32ThingSampleCase.caseReadings).device,
  // Before the sample case, the board opened in open air with no fan.
  earlierOpenings: () => [sceneFromJson(JSON.stringify(sparkfunEsp32ThingScene)).device],
  headlineName: 'An ESP32 dev board',
  aiIntro: "On screen is a real open hardware board, in 3D: the SparkFun ESP32 Thing, a 25 x 59 mm FR-4 board plugged into USB with Wi-Fi busy and its battery full, in a sample case made for this demo (45 x 79 x 34 mm, not the visitor's own) with a 30 mm fan on its left side opening blowing in; open air and the starter box are one pick away in the Case bar. It has an ESP32 Wi-Fi chip (U2, 0.5 W), a 3.3 V regulator (U3, 0.21 W), an input diode (D2), a USB-serial chip (U4), a flash chip (U5), a battery charger with nothing to charge (U1) and a micro-USB port (JP15). Its antenna, E1, is drawn in the board's own copper for 2.4 GHz Wi-Fi, across the end away from USB, and the full solve runs on that copper. The solve reads the antenna itself at the antenna side of its matching capacitor C8, against 50 ohm, with C8 not included. Three fine solves of this board (0.20 to 0.1455 mm cells, validation/live/esp32thing-candidate/mesh-check/fine/) put its best match at about 2.56 GHz, within about 1 % of each other, just above the 2.400 to 2.4835 GHz band, and the finest reads about -5 to -6.5 dB across the band; with C8 against the ESP32's 25 ohm the best match moves to about 2.74 GHz. Live's own quick solve reads 2.80 GHz, because the feed runs closer to the copper beside it than one of its cells.",
  credit: {
    line: 'Board: SparkFun ESP32 Thing, by SparkFun Electronics, CC BY-SA 4.0. Read from its Eagle file through KiCad; part powers set for this demo.',
    sourceUrl: 'https://github.com/sparkfun/ESP32_Thing',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  },
  nameBesideOlderCopy: 'SparkFun ESP32 Thing in the sample case',
};

/** The board up front: change this line to put another board there. */
export const UP_FRONT_DEMO: UpFrontDemo = SPARKFUN_ESP32_THING;

let built: Device | null = null;
/** The up-front board, built once, so its copper keeps one id for the visit (Start over keeps it), pinned so imports
 *  never drop it. Never handed out to be changed. */
function builtOnce(): Device {
  if (built) return built;
  built = UP_FRONT_DEMO.build();
  if (built.art) pinBoardArt(built.art);
  return built;
}
/** A fresh copy of the up-front board, as it opens. */
export const upFrontDevice = (): Device => structuredClone(builtOnce());

/**
 * A saved copy of the up-front board, given what an earlier 0.3.1 build didn't keep in it: which of its screws the import
 * guessed (by position), and where each part that is still its file's size sat on its pads (by id), so it is drawn as the
 * board opens now. Any other board comes back as it is.
 */
export function withUpFrontMarks(d: Device): Device {
  if (!isUpFrontBoard(d)) return d;
  const upFront = builtOnce();
  const guessedThere = (x: number, y: number) => upFront.screws.some((u) => u.guessed && Math.hypot(u.xMm - x, u.yMm - y) < 1e-6);
  return {
    ...d,
    screws: d.screws.map((sc) => (!sc.guessed && guessedThere(sc.xMm, sc.yMm) ? { ...sc, guessed: true as const } : sc)),
    parts: d.parts.map((p) => {
      const u = upFront.parts.find((q) => q.id === p.id);
      const fits = !p.importedFootprint && !p.catalogId && u?.importedFootprint && u.wMm === p.wMm && u.dMm === p.dMm;
      return fits ? { ...p, importedFootprint: u.importedFootprint } : p;
    }),
  };
}

/**
 * Whether this is the up-front board: by its name and size, which a part moved, a save and a reload all keep (its copper
 * gets a new id when a saved board is read back).
 */
export function isUpFrontBoard(d: Pick<Device, 'name' | 'board'>): boolean {
  const upFront = builtOnce();
  return upFront.name !== undefined && d.name === upFront.name && d.board.lengthMm === upFront.board.lengthMm && d.board.widthMm === upFront.board.widthMm;
}

/**
 * What a person can change on a board, as JSON: its parts (where they sit, their size and power), the antenna and its
 * pour, a press, the traces, the room and the sun, the board and where its screws are (not whether the import guessed
 * them, which an earlier release's file doesn't say), and what surrounds it (the case or none,
 * the vents and the fan). Not what a reload gives anew (its copper's and case shape's ids) or what a release of Live
 * may add to the file. A part the saved board lacks is left out, since an earlier release's file had one part fewer.
 */
function personsChoices(d: Device, partIds?: Set<string>): string {
  const parts = d.parts.filter((p) => !partIds || partIds.has(p.id)).map((p) => [p.id, p.kind, p.xMm, p.yMm, p.wMm, p.dMm, p.heightMm, p.watts, p.underside ?? false]).sort();
  const enclosure = d.enclosure && { sample: d.enclosure.sample ?? false, lengthMm: d.enclosure.lengthMm, widthMm: d.enclosure.widthMm, heightMm: d.enclosure.heightMm };
  return JSON.stringify([parts, d.antenna, d.antennaPour ?? null, d.press, d.traces ?? null, d.airC, d.sunWm2 ?? 0, d.board, d.screws.map((sc) => [sc.xMm, sc.yMm]), d.surroundings ?? 'starter_box', enclosure ?? null, d.inlet, d.outlet, d.fan ?? null]);
}

/** Every opening of the up-front board, as it opens now and as it opened in earlier releases, read once. */
let openings: Device[] | null = null;
const allOpenings = () => (openings ??= [builtOnce(), ...UP_FRONT_DEMO.earlierOpenings()]);

/**
 * Whether a saved board is the up-front board as it opens now or as it opened in an earlier release, with no change of
 * the person's own (personsChoices): such a copy opens as the board opens now. d is the device a saved scene file holds.
 */
export function isUnchangedUpFrontDemo(d: Device): boolean {
  if (!isUpFrontBoard(d)) return false;
  const ids = new Set(d.parts.map((p) => p.id)), saved = personsChoices(d);
  return allOpenings().some((opening) => opening.parts.filter((p) => ids.has(p.id)).length === ids.size && personsChoices(opening, ids) === saved);
}

/** Whether a saved board is a demo board, changed or not, rather than a board of the person's own: the up-front board,
 *  or the made-up sensor that opened 0.3.0 (its parts, its size and no name of its own). */
export function isDemoBoard(d: Pick<Device, 'parts' | 'name' | 'board'>): boolean {
  const sensor = demoDevice().board;
  return isUpFrontBoard(d) || (isMadeUpSensor(d) && d.name === undefined && d.board.lengthMm === sensor.lengthMm && d.board.widthMm === sensor.widthMm);
}
/**
 * The bench a board of the person's own starts from when it replaces the board there: the demo's sample case and its fan
 * were made for the demo, so they stay with it. The fan goes even after a pick of Open air or the Starter box carried it
 * along, and a board taken out of the sample case opens in open air. A case of the person's own still carries over.
 */
export function benchForNewBoard(bench: Device): Device {
  const fromDemo = isUpFrontBoard(bench) || isSampleCase(bench);
  const uncased = isSampleCase(bench) ? { ...withoutSampleCase(bench), surroundings: 'open_air' as const } : bench;
  return fromDemo ? { ...uncased, fan: null } : uncased;
}

/** The credit to show with the board on the bench: the up-front board's license credit while it is the one there. */
export const creditOf = (d: Pick<Device, 'name' | 'board'>): UpFrontDemo['credit'] => (isUpFrontBoard(d) ? UP_FRONT_DEMO.credit : null);

/** A credit as one line of text with its links, for a saved scene file to carry. */
export const creditText = (credit: NonNullable<UpFrontDemo['credit']>): string => `${credit.line} Source: ${credit.sourceUrl} License: ${credit.licenseUrl}`;

/** The bench board's credit as that line; undefined for a board that needs none. */
export function creditTextOf(d: Pick<Device, 'name' | 'board'>): string | undefined {
  const credit = creditOf(d);
  return credit ? creditText(credit) : undefined;
}

/** Whether the board on the bench is the made-up sensor (its parts by id), wherever it came from. */
export const isMadeUpSensor = (d: Pick<Device, 'parts'>): boolean => ['mcu', 'reg', 'bat'].every((id) => d.parts.some((p) => p.id === id));

/** What the headline calls the board on the bench when it is a demo board, not the person's own; null for their own. */
export function demoNameOf(d: Pick<Device, 'parts' | 'name' | 'board'>): string | null {
  if (isMadeUpSensor(d)) return MADE_UP_SENSOR.headlineName;
  return isUpFrontBoard(d) ? UP_FRONT_DEMO.headlineName : null;
}
