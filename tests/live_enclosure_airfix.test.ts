/**
 * Live 0.3.1 air fixes, from the real solve of the Olimex ESP32-DevKit-LiPo in its printed case
 * (BUILD-LOG.md, "Air fix round"):
 * 1. A fan over a grille drives every hole of the grille under its bore, not one hole with the others feeding its air
 *    straight back to it.
 * 2. Parts on the board's back (a board file's back copper) sit on the underside, out of the air layer over the top.
 * Each test fails on fe7a404 (the release branch before this round) and passes after.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { blocksTheAir, caseOpenings, DeviceSim, fanGrilleNote, fanOpeningNote, fanOpeningsOf, ownCaseFanSpot, surroundingsOf, withFan, type Device, type Fan } from '../src/live/device/device';
import { placePart } from '../src/live/device/moves';
import { openFiles } from '../src/live/device/open_file';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { deviceStore } from '../src/live/device/state';
import { devKitLipoCase, grilleCase, stlFile, type FanGrille } from './fixtures/live/enclosure/realistic_cases';

const boards = new URL('./fixtures/live/boards/', import.meta.url);
const DEVKIT_LIPO = 'real/olimex-esp32-devkit-lipo-rev-d.kicad_pcb.gz';
const C3_DEVKIT_LIPO = 'real/olimex-esp32-c3-devkit-lipo-rev-d.kicad_pcb.gz';

async function openBoard(path: string): Promise<{ device: Device; read: string[] }> {
  deviceStore.reset();
  const [opened] = await openFiles([new File([readFileSync(new URL(path, boards))], path.split('/').pop()!)]);
  expect(opened.error).toBeUndefined();
  return { device: deviceStore.get().device, read: opened.opened!.report.read };
}

/** The board on the bench in a grille case: the fan on the grille's middle hole. */
async function inGrilleCase(path: string, grille: FanGrille, fan: Omit<Fan, 'onOpening' | 'onVent' | 'directionKnown'>, marginMm?: number): Promise<Device> {
  const { device: d } = await openBoard(path);
  const [dropped] = await openFiles([stlFile(`grille ${grille}`, grilleCase(d.board.lengthMm, d.board.widthMm, grille, marginMm))]);
  expect(dropped.error).toBeUndefined();
  const cased = deviceStore.get().device;
  expect(surroundingsOf(cased)).toBe('own_case');
  const left = caseOpenings(cased).map((o, i) => ({ o, i })).filter(({ o }) => o.wall === 'xMin');
  return withFan(cased, { ...fan, onVent: 'inlet', directionKnown: true, onOpening: left[Math.floor(left.length / 2)].i });
}

const TICKS = 1000;
function solve(d: Device) {
  const sim = new DeviceSim(d);
  for (let n = 0; n < TICKS; n++) sim.tick(20, 40);
  return { r: sim.readings(), flows: sim.openingFlows() };
}

describe('Air fix 1: a fan over a grille blows through every hole under its bore', () => {
  beforeEach(() => deviceStore.reset());

  it.each([
    [C3_DEVKIT_LIPO, 'holes', 30, 'out'],
    [DEVKIT_LIPO, 'slots', 25, 'in'],
  ] as const)('%s, %s grille, %i mm fan blowing %s: every grille hole carries the fan\'s way, the far slots the rest, and no part reads the sealed case', async (path, grille, sizeMm, blows) => {
    const d = await inGrilleCase(path, grille, { sizeMm, blows });
    const holes = caseOpenings(d).flatMap((o, i) => (o.wall === 'xMin' ? [i] : []));
    expect(holes.length).toBeGreaterThan(4);
    const { r, flows } = solve(d);
    expect(r.flowGaveUp).toBeFalsy();
    expect(r.partsHeldAtSealed ?? []).toEqual([]);
    const into = (wall: string) => flows.filter((f) => f.wall === wall).reduce((sum, f) => sum + f.inM3s, 0);
    const sign = blows === 'in' ? 1 : -1;
    // The far slots carry what the window the fan's size would (before: almost nothing, the grille's other holes fed
    // the fan's own hole), and what the grille carries goes through them, within 15 %.
    expect(-sign * into('xMax')).toBeGreaterThan(0.2e-3);
    expect(-sign * into('xMax')).toBeGreaterThan(0.85 * sign * into('xMin'));
    // Each hole under the fan carries air the fan's way.
    for (const i of fanOpeningsOf(d)) expect(sign * flows[i].inM3s, `hole ${i}`).toBeGreaterThan(0);
  }, 300_000);

  it("the fan covers the grille's holes under its bore and stands over their middle; the notes count them", async () => {
    const d = await inGrilleCase(C3_DEVKIT_LIPO, 'holes', { sizeMm: 30, blows: 'out' });
    const openings = caseOpenings(d);
    const row = openings.flatMap((o, i) => (o.wall === 'xMin' ? [i] : []));
    // The row the slice crosses is 8 holes on a 3.4 mm pitch, 26 mm across: all under a 30 mm fan's 28 mm bore.
    expect(row).toHaveLength(8);
    expect(fanOpeningsOf(d)).toEqual(row);
    const middle = (openings[row[0]].centerMm + openings[row[row.length - 1]].centerMm) / 2;
    expect(ownCaseFanSpot(d).yMm).toBeCloseTo(middle, 0);
    expect(fanGrilleNote(d)).toMatch(/^The 30 mm fan covers 8 openings on the left wall, a grille \d+ mm open across together, and blows through all of them\.$/);
    // A 25 mm fan (a 23 mm bore) on the grille's end hole covers the 7 holes from that end, never the far one.
    const small = withFan(d, { ...d.fan!, sizeMm: 25, onOpening: row[0] });
    expect(fanOpeningsOf(small)).toEqual(row.slice(0, 7));
    // Its far openings are the far slots and the hole it leaves out.
    expect(fanOpeningNote(small) ?? '').not.toMatch(/wider than the 2 mm opening/);
  }, 120_000);

  it('a fan over a grille that is the case\'s only way in or out moves no air, and says so', async () => {
    const { device: d } = await openBoard(C3_DEVKIT_LIPO);
    await openFiles([stlFile('grille only', grilleCase(d.board.lengthMm, d.board.widthMm, 'holes', 6, false))]);
    const cased = deviceStore.get().device;
    expect(caseOpenings(cased)).toHaveLength(8);
    const fanned = withFan(cased, { onVent: 'inlet', blows: 'out', sizeMm: 30, directionKnown: true, onOpening: 3 });
    expect(fanned.inletMps).toBe(0);
    expect(fanOpeningNote(fanned)).toBeNull();
    expect(fanGrilleNote(fanned)).toMatch(/covers every opening the case has at board height \(8, on its left wall\), so its air has no way out and the case reads as sealed/);
    const sim = new DeviceSim(fanned);
    for (let n = 0; n < 50; n++) sim.tick(20, 40);
    expect(sim.readings().airPeakMps).toBe(0);
  }, 120_000);

  it("a fan on a case with one opening a side still drives that opening alone, and the DevKit-LiPo's case reads as before", async () => {
    deviceStore.reset();
    await openFiles([stlFile('devkit lipo case', devKitLipoCase())]);
    const cased = deviceStore.get().device;
    const fanned = withFan(cased, { onVent: 'inlet', blows: 'in', sizeMm: 30, directionKnown: true, onOpening: 0 });
    expect(fanOpeningsOf(fanned)).toEqual([0]);
    expect(fanGrilleNote(fanned)).toBeNull();
  }, 60_000);
});

describe("Air fix 2: parts on the board's back sit on its underside", () => {
  beforeEach(() => deviceStore.reset());

  it.each([
    ['KiCad', DEVKIT_LIPO, ['EXT1', 'EXT2']],
    ['KiCad (a regulator on the back)', C3_DEVKIT_LIPO, ['L1', 'EXT1', 'EXT2', 'U2']],
    ['Eagle', 'eagle/ESP32_Thing_Plus.brd', ['U28', 'U65']],
    ['Gerbers with a position file', 'kicad-exports/StickHub-gerbers.zip', ['D22', 'D23', 'D24', 'D25', 'J9', 'U1', 'U2']],
    ['ODB++', 'kicad-exports/sonde_xilinx-odb.zip', ['J2']],
    ['IPC-2581', 'kicad-exports/sonde_xilinx.ipc2581.xml.gz', ['J2']],
  ])('%s: the back copper\'s parts read as on the underside, and the import says so', async (_format, path, back) => {
    const { device: d, read } = await openBoard(path);
    expect(d.parts.filter((p) => p.underside).map((p) => p.id).sort()).toEqual([...back].sort());
    for (const p of d.parts) if (p.underside) expect(blocksTheAir(p)).toBe(false);
    // The line names them (past four, the first three and how many more).
    const named = back.length > 4 ? [...back].sort().slice(0, 1) : back;
    expect(read.some((line) => line.startsWith('Underside:') && named.every((id) => line.includes(id)))).toBe(true);
  }, 120_000);

  it("in a snug case the back headers no longer wall off the air: the fan's air crosses the board", async () => {
    // 2 mm of air round the board: the headers along both long edges, read on top, walled the fan's opening off.
    const d = await inGrilleCase(DEVKIT_LIPO, 'window', { sizeMm: 25, blows: 'out' }, 2);
    const { r, flows } = solve(d);
    expect(r.flowGaveUp).toBeFalsy();
    expect(r.partsHeldAtSealed ?? []).toEqual([]);
    expect(flows.filter((f) => f.wall === 'xMax').reduce((sum, f) => sum + f.inM3s, 0)).toBeGreaterThan(0);
  }, 300_000);

  it('a top part and an underside part can share a place; a scene keeps the side and refuses a bad one', async () => {
    const { device: d } = await openBoard(DEVKIT_LIPO);
    const ext = d.parts.find((p) => p.id === 'EXT1')!;
    const diode = d.parts.find((p) => p.id === 'D1')!;
    const onlyThese = (header: typeof ext) => ({ ...d, parts: [header, diode] });
    // Over the header's end, clear of the board's (unshown) patch antenna's keep-out.
    expect(placePart(onlyThese(ext), diode, 1, 1)).toEqual({ xMm: 1, yMm: 1 });
    expect(placePart(onlyThese({ ...ext, underside: undefined }), diode, 1, 1)).toBeNull();
    const back = sceneFromJson(sceneToJson(d)).device;
    expect(back.parts.find((p) => p.id === 'EXT1')!.underside).toBe(true);
    expect(back.parts.find((p) => p.id === 'U5')!.underside).toBeUndefined();
    const bad = JSON.parse(sceneToJson(d));
    bad.device.parts.find((p: { id: string }) => p.id === 'EXT1').underside = 'yes';
    expect(() => sceneFromJson(JSON.stringify(bad))).toThrow(/EXT1 has a bad side/);
  }, 60_000);
});
