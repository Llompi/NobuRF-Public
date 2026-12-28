/**
 * How Live's up-front demo board is made from the SparkFun ESP32 Thing's board file: imported as a visitor's drop would
 * be, then the figures an import can only guess set by hand for one plain story: plugged into USB, Wi-Fi busy, its
 * battery full. docs/research/live-enclosure/DEMO-BOARD-SWAP.md says where each figure comes from.
 */
import { demoDevice, DeviceSim, withSurroundings, type Device, type Part } from '../../src/live/device/device';
import { caseReadingsOf, meshRegistry } from '../../src/live/device/enclosure';
import { importKicad } from '../../src/live/device/kicad';
import { creditText, SAMPLE_CASE_LABEL, SPARKFUN_ESP32_THING } from '../../src/live/device/demo_board';
import { openFiles } from '../../src/live/device/open_file';
import { sceneFromJson, sceneToJson } from '../../src/live/device/scene_file';
import { deviceStore } from '../../src/live/device/state';
import { esp32ThingCase, stlFile } from '../../tests/fixtures/live/enclosure/realistic_cases';

/** SparkFun ESP32 Thing, CC BY-SA 4.0 (tests/fixtures/live/boards/SOURCES.md), and the scene made from it. */
export const DEMO_BOARD_KICAD = 'tests/fixtures/live/boards/real/sparkfun-esp32-thing.kicad_pcb.gz';
export const DEMO_BOARD_SCENE = 'src/live/device/demo_boards/sparkfun-esp32-thing.scene.json';
/** The sample case the demo opens in, with its fan, fitted round the board in open air (demoSampleCaseJson). */
export const DEMO_SAMPLE_CASE = 'src/live/device/demo_boards/sparkfun-esp32-thing.sample-case.json';
/** The board file has no title, so the demo is named here. */
export const DEMO_BOARD_NAME = 'SparkFun ESP32 Thing';

/** The parts whose power or height is set by hand, by reference. Every other part keeps what the import gives it. */
export const HAND_SET: Record<string, Partial<Pick<Part, 'watts' | 'heightMm'>>> = {
  // ESP32-D0WDQ6 with its radio busy: about 150 mA at 3.3 V, between sending (180 to 240 mA) and listening (95 to 100).
  U2: { watts: 0.5, heightMm: 0.85 },
  // AP2112K-3.3 regulator: 155 mA for the ESP32, its flash and the power LED, from 4.63 V (USB after D2) to 3.3 V.
  U3: { watts: 0.21, heightMm: 1.15 },
  // BAT20J, the Schottky between USB and the regulator: 155 mA at 0.37 V.
  D2: { watts: 0.06, heightMm: 1.1 },
  // FT231XS, the USB-serial chip: 8 mA at 5 V.
  U4: { watts: 0.04, heightMm: 1.6 },
  // W25Q32 flash, mostly idle.
  U5: { watts: 0.01, heightMm: 1.95 },
  // MCP73831 battery charger with the battery full: 53 uA at 5 V. Charging at the 0.5 A R6 sets, it would add 0.65 W.
  U1: { watts: 0.0003 },
  // The red power LED, 1.4 mA through R4.
  D3: { watts: 0.003 },
  // Off while the board runs from USB with its battery full: the battery's switch, the reset transistors, the charge
  // LED, and the blue LED until a program lights it.
  Q1: { watts: 0 },
  Q2: { watts: 0 },
  D1: { watts: 0 },
  D4: { watts: 0 },
};

/**
 * Parts in the file that aren't on the board: SparkFun ships it with the two header rows (J1, J2) as empty holes, and
 * marks the two spots beside the antenna (L1, L2) DNP, do not populate.
 */
export const LEFT_OFF = ['J1', 'J2', 'L1', 'L2'];

/**
 * The battery's JST connector (S2B-PH, 4.8 mm tall), which an import leaves off as a jumper by its reference, JP2. Its
 * body is the outline SparkFun's footprint draws: 5.9 x 7.6 mm, its mouth at the board's front edge beside USB.
 */
const BATTERY_CONNECTOR: Part = {
  id: 'JP2', kind: 'connector', label: 'JP2 LiPo', pkg: 'JST-2-PTH', xMm: 16.1, yMm: -0.03, wMm: 5.9, dMm: 7.6, heightMm: 4.8, watts: 0,
};

/** The demo board's scene file, from the KiCad file's text. */
export function demoBoardSceneJson(kicadText: string): string {
  const { device } = importKicad(kicadText, demoDevice());
  const missing = [...Object.keys(HAND_SET), ...LEFT_OFF].filter((ref) => !device.parts.some((p) => p.id === ref));
  if (missing.length) throw new Error(`The demo board has no part ${missing.join(', ')}`);
  if (!device.ownAntenna || device.ownAntenna.unsolvableBecause !== null) throw new Error("The demo board's own antenna can't be solved from its file");
  const parts = [...device.parts.filter((p) => !LEFT_OFF.includes(p.id)).map((p) => ({ ...p, ...HAND_SET[p.id] })), BATTERY_CONNECTOR];
  // hasAntenna is the bench's patch, which an import draws where a board's own antenna is. The demo shows its own copper.
  return sceneToJson(withSurroundings({ ...device, name: DEMO_BOARD_NAME, hasAntenna: false, antennaPour: null, parts }, 'open_air'), creditText(SPARKFUN_ESP32_THING.credit!));
}

/** What the sample case sets on the board in open air: the case, the air room round the board, the vents and the fan. */
const SAMPLE_CASE_KEYS = ['surroundings', 'enclosure', 'caseMarginMm', 'inlet', 'outlet', 'inletMps', 'fan'] as const satisfies ReadonlyArray<keyof Device>;

/**
 * The sample case file, from the demo board's scene: the 0.3.1 video's case (esp32ThingCase) read round the board in
 * open air as a visitor's drop would be, then a fan put on as the Fan pick does (30 mm, on the left opening, blowing
 * in), labeled as the sample case. Its shape is kept as a scene file keeps a case's.
 */
export async function demoSampleCaseJson(boardSceneJson: string): Promise<string> {
  deviceStore.load(sceneFromJson(boardSceneJson).device, 'The demo board in open air', true);
  const [opened] = await openFiles([stlFile('sample case', esp32ThingCase())]);
  if (opened.error) throw new Error(`The sample case could not be read: ${opened.error}`);
  deviceStore.apply({ kind: 'fan' });
  const scene = JSON.parse(sceneToJson(deviceStore.get().device));
  if (scene.device.surroundings !== 'own_case' || !scene.device.fan) throw new Error('The sample case did not take the board and its fan');
  const device = Object.fromEntries(SAMPLE_CASE_KEYS.map((key) => [key, scene.device[key]]));
  device.enclosure = { ...scene.device.enclosure, meshId: 'sample-case', label: SAMPLE_CASE_LABEL, sample: true };
  // What the board in the case reads from it as the demo opens (its seat, slice and air cell), read afresh from the case
  // as the file keeps it, so the app takes them rather than reading the case before its first frame.
  const board = JSON.parse(boardSceneJson);
  const inCase = sceneFromJson(JSON.stringify({ ...board, device: { ...board.device, ...device }, enclosureMesh: scene.enclosureMesh })).device;
  new DeviceSim(inCase).tick(1, 1);
  const caseReadings = caseReadingsOf(meshRegistry.get(inCase.enclosure!.meshId)!);
  return `${JSON.stringify({ device, enclosureMesh: scene.enclosureMesh, caseReadings })}\n`;
}
