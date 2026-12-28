/**
 * Writes Live's up-front demo board (src/live/device/demo_boards/) from the SparkFun ESP32 Thing's board file in the
 * test fixtures: the board as Live imports it, with its warm parts' power and height set by hand (the figures and how
 * they were worked out are in docs/research/live-enclosure/DEMO-BOARD-SWAP.md), in open air; and the sample case with
 * its fan that the demo opens in, fitted round that board.
 * Run: npx tsx scripts/live/make_demo_board.ts
 * tests/live_demo_board.test.ts checks the committed files are what this writes.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, strFromU8 } from 'fflate';
import { DEMO_BOARD_KICAD, DEMO_BOARD_SCENE, DEMO_SAMPLE_CASE, demoBoardSceneJson, demoSampleCaseJson } from './demo_board_scene';

const root = new URL('../../', import.meta.url);
const kicadText = strFromU8(gunzipSync(readFileSync(new URL(DEMO_BOARD_KICAD, root))));
const sceneJson = demoBoardSceneJson(kicadText);
writeFileSync(new URL(DEMO_BOARD_SCENE, root), sceneJson);
console.log(`Wrote the demo board: ${sceneJson.length} characters.`);
const sampleCaseJson = await demoSampleCaseJson(sceneJson);
writeFileSync(new URL(DEMO_SAMPLE_CASE, root), sampleCaseJson);
console.log(`Wrote its sample case: ${sampleCaseJson.length} characters.`);
