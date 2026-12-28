/**
 * Live 0.3.1 enclosures, fix round 3, case reading: one check (or more) per finding of
 * docs/research/live-enclosure/FIX-BRIEF-3.md this branch fixes (T1, T2, T3, T6, T7, T11), each failing on a754cb8
 * and passing after its fix, plus one check over the whole corpus of realistic case meshes
 * (tests/fixtures/live/enclosure/realistic_cases.ts): cases built the way CAD exports them, one watertight solid each,
 * never numbers tuned to pass.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import * as device from '../src/live/device/device';
import { AIR_LAYER_MM, DeviceSim, demoDevice, NEW_FAN, type Device } from '../src/live/device/device';
import { importMesh } from '../src/live/device/meshes';
import { meshRegistry, sliceEnclosure, type EnclosureSlice } from '../src/live/device/enclosure';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import {
  lidBossesAndRib, lowCase, realisticCases, recessedGrille, roundCase, sealedShelledBox, stlFile, turnedInsideOut, ventedBoxWithTJunctions, ventedShelledBox, type Triangle,
} from './fixtures/live/enclosure/realistic_cases';

// Names this round adds, read loosely so that each check runs to its own assertion on a754cb8, where they don't exist.
const api = device as unknown as {
  caseBottomBelowBoardMm: (d: Device) => number;
  fanEntryMps: (d: Device) => number;
};

const read = (name: string, triangles: Triangle[], base = demoDevice()) => importMesh(stlFile(name, triangles), base);
const openingsOf = (d: Device) => device.caseOpenings(d);
/** The case's slice as the device reads it, for the board and parts it has. */
const sliceOf = (d: Device): EnclosureSlice =>
  sliceEnclosure(meshRegistry.get(d.enclosure!.meshId)!, { ...d.board, tallestPartMm: Math.max(0, ...d.parts.map((p) => p.heightMm)) }, device.airCellMm(d));
/** An air grid cell's middle, board mm. */
const cellMiddleMm = (s: EnclosureSlice, k: number): [number, number] => [s.originMm[0] + ((k % s.nx) + 0.5) * s.dMm, s.originMm[1] + (Math.floor(k / s.nx) + 0.5) * s.dMm];

describe('Fix round 3, case reading: P1', () => {
  it('T1 a sealed hollow box exported as one solid with an inner cavity opens as a sealed own case, not a solid block', async () => {
    const sealed = await read('sealed shelled box', sealedShelledBox());
    expect(device.surroundingsOf(sealed.device)).toBe('own_case');
    expect(openingsOf(sealed.device)).toEqual([]);
    expect(sealed.notes.join(' ')).not.toMatch(/solid at board height/);
    // The same file exported inside out as a whole (its cavity's skin then faces out) reads the same, and says so.
    const inverted = await read('sealed shelled box inside out', turnedInsideOut(sealedShelledBox()));
    expect(device.surroundingsOf(inverted.device)).toBe('own_case');
    expect(openingsOf(inverted.device)).toEqual([]);
    expect(inverted.notes.join(' ')).toMatch(/turned round/);
    // With a vent through each end wall, the outside and the cavity are one shell, and both vents are found.
    const vented = await read('vented shelled box', ventedShelledBox());
    expect(openingsOf(vented.device).map((o) => o.wall)).toEqual(['xMin', 'xMax']);
  });

  it('T2 separate vents stay separate openings, and each slot of a recessed grille is its own opening, cut as wide as it reads', async () => {
    // Two vents 45 degrees apart on one side of a round case open into the same room air inside its outside box.
    const round = await read('round case, vents at 15 and 60 degrees', roundCase([15, 60]));
    const roundOpenings = openingsOf(round.device);
    expect(roundOpenings, JSON.stringify(roundOpenings)).toHaveLength(2);
    for (const o of roundOpenings) expect(Math.abs(o.widthMm - 15.4), JSON.stringify(o)).toBeLessThanOrEqual(2);

    const grille = await read('recessed grille', recessedGrille());
    const slots = openingsOf(grille.device).filter((o) => o.wall === 'xMin');
    // The three slots at file y -13..-9, -2..2 and 9..13 are board y 17, 28 and 39 (the case's middle is at board y 28).
    expect(slots.map((o) => Math.round(o.centerMm)), JSON.stringify(slots)).toEqual([17, 28, 39]);
    for (const o of slots) expect(Math.abs(o.widthMm - 4)).toBeLessThanOrEqual(1);
    // No air cell the grille opens lies on a slat: each is within an air cell of its own slot.
    const slice = sliceOf(grille.device);
    for (const o of slice.openings.filter((x) => x.wall === 'xMin')) {
      for (const k of o.cells) expect(Math.abs(cellMiddleMm(slice, k)[1] - o.centerMm), `cell of the ${o.centerMm.toFixed(0)} mm slot`).toBeLessThanOrEqual(o.widthMm / 2 + slice.dMm);
    }
    // A 30 mm fan on the middle slot moves at least the air its speed over that slot's width carries.
    const middle = openingsOf(grille.device).findIndex((o) => o.wall === 'xMin' && Math.round(o.centerMm) === 28);
    const fanned = device.withFan(grille.device, { ...NEW_FAN, sizeMm: 30, onOpening: middle });
    const sim = new DeviceSim(fanned);
    for (let n = 0; n < 400; n++) sim.tick(20, 40);
    const wantM3s = api.fanEntryMps(fanned) * slots[1].widthMm * 1e-3 * AIR_LAYER_MM * 1e-3;
    const gotM3s = sim.openingFlows()[middle].inM3s;
    expect(gotM3s / wantM3s, `${(gotM3s * 1e6).toFixed(0)} of ${(wantM3s * 1e6).toFixed(0)} cm3/s`).toBeGreaterThanOrEqual(0.8);
  }, 120_000);
});

describe('Fix round 3, case reading: P2', () => {
  it('T3 lid screw bosses at the mounting holes and a lid rib over the board are obstacles in the air, not a reason to leave the case', async () => {
    const r = await read('lid bosses and rib', lidBossesAndRib());
    expect(device.surroundingsOf(r.device), r.notes.join(' ')).toBe('own_case');
    expect(openingsOf(r.device).map((o) => o.wall)).toEqual(['xMin', 'xMax']);
    // The bosses stand in the air grid as wall: the cell over the first mounting hole's boss side (board 1.5, 4) is wall.
    const slice = sliceOf(r.device);
    const at = (x: number, y: number) => slice.wall[Math.floor((y - slice.originMm[1]) / slice.dMm) * slice.nx + Math.floor((x - slice.originMm[0]) / slice.dMm)];
    expect(at(1.5, 4)).toBe(1);
    expect(() => { const sim = new DeviceSim(device.withFan(r.device, { ...NEW_FAN, onOpening: 0 })); for (let n = 0; n < 50; n++) sim.tick(20, 40); }).not.toThrow();
  });

  it('T3 (a guard) a wall right across the case still parts the board\'s air into two vented halves, so the board opens in open air', async () => {
    // A rib from the floor to the lid across the whole inside, at the board's middle: the 2D slice can't see round it.
    const split = await read('full-width wall', fullWidthWall());
    expect(device.surroundingsOf(split.device)).toBe('open_air');
    expect(split.notes.join(' ')).toMatch(/doesn't sit inside the case/);
  });

  it('T6 a case whose faces are split with T-junctions reads as the same case', async () => {
    const r = await read('T-junctions', ventedBoxWithTJunctions());
    expect(device.surroundingsOf(r.device)).toBe('own_case');
    expect(openingsOf(r.device).map((o) => [o.wall, Math.round(o.widthMm)])).toEqual([['xMin', 20], ['xMax', 20]]);
    expect(r.notes.join(' ')).not.toMatch(/thin wall/);
  });

  it('T7 a 16 mm case seats the board on its 3 mm standoffs, measured, and the note says so', async () => {
    const r = await read('16 mm case on 3 mm standoffs', lowCase(16, 3));
    expect(device.surroundingsOf(r.device), r.notes.join(' ')).toBe('own_case');
    const slice = sliceOf(r.device);
    expect(slice.boardSeat).toBe('standoffs');
    expect(Math.abs(slice.boardAboveFloorMm - 3)).toBeLessThanOrEqual(0.05);
    expect(r.notes.join(' ')).toMatch(/sits on its standoffs, 3\.0 mm over the case's floor \(read from its shape\)/);
    // The scene draws the case where the solve reads the board in it: its bottom 2 + 3 + 0.8 mm under the board's middle.
    expect(api.caseBottomBelowBoardMm(r.device)).toBeCloseTo(5.8, 1);
  });

  it('T7 with no standoffs the board is lowered toward the floor to fit under the lid, and the note says the height is assumed', async () => {
    const r = await read('15 mm case', lowCase(15, 0));
    expect(device.surroundingsOf(r.device), r.notes.join(' ')).toBe('own_case');
    const slice = sliceOf(r.device);
    expect(slice.boardSeat).toBe('assumed');
    // Its lid's underside is 13 mm over the bottom: the 6 mm battery fits with the board's underside 3.4 mm over the floor.
    expect(slice.boardAboveFloorMm).toBeGreaterThanOrEqual(3);
    expect(slice.lidUndersideAboveBoardMm).toBeGreaterThanOrEqual(6 - 1e-6);
    expect(r.notes.join(' ')).toMatch(/taken to sit 3\.4 mm over the case's floor \(assumed\)/);
    // Too low even with the board 3 mm over the floor: open air, and the note says where the board was taken to sit.
    const low = await read('12 mm case', lowCase(12, 0));
    expect(device.surroundingsOf(low.device)).toBe('open_air');
    expect(low.notes.join(' ')).toMatch(/doesn't fit under the lid/);
    expect(low.notes.join(' ')).toMatch(/\(assumed\)/);
  });
});

describe('Fix round 3, case reading: P3', () => {
  it('T11 the case shape is read once per shape, not once for every height the floor and lid are searched at', () => {
    const tris = ventedShelledBox();
    const positions: number[] = [];
    for (const t of tris) for (const [x, y, z] of t) positions.push(x, z, -y);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.center();
    let reads = 0;
    const getAttribute = geometry.getAttribute.bind(geometry);
    geometry.getAttribute = ((name: string) => { reads++; return getAttribute(name); }) as typeof geometry.getAttribute;
    const board = demoDevice().board;
    sliceEnclosure(geometry, { ...board, tallestPartMm: 6 }, 2);
    sliceEnclosure(geometry, { ...board, tallestPartMm: 2 }, 1);
    expect(reads).toBeLessThanOrEqual(2);
  });
});

describe('Fix round 3, the realistic case corpus', () => {
  it('reads every case as the right surroundings with the right openings and seat, and save and reload keeps it', async () => {
    for (const c of realisticCases()) {
      const r = await read(c.name, c.triangles);
      const d = r.device;
      expect(device.surroundingsOf(d), `${c.name}: ${r.notes.join(' ')}`).toBe(c.expected.surroundings);
      const openings = openingsOf(d);
      expect(openings.map((o) => o.wall), c.name).toEqual(c.expected.openingWalls);
      openings.forEach((o, n) => expect(Math.abs(o.widthMm - c.expected.openingWidthsMm[n]), `${c.name} opening ${n}`).toBeLessThanOrEqual(device.airCellMm(d)));
      expect(sliceOf(d).boardSeat, c.name).toBe(c.expected.boardSeat);
      const back = sceneFromJson(sceneToJson(d)).device;
      expect(device.surroundingsOf(back), c.name).toBe(c.expected.surroundings);
      expect(openingsOf(back), c.name).toEqual(openings);
      expect(() => new DeviceSim(back).tick(2, 2), c.name).not.toThrow();
    }
  }, 120_000);
});

/** The vented demo box with a 2 mm wall from floor to lid right across its inside at the board's middle. */
function fullWidthWall(): Triangle[] {
  const box = ventedShelledBox();
  // The wall as its own body that overlaps the case's front and back walls, as a second exported body would.
  const [x0, x1, y0, y1, z0, z1] = [-1, 1, -35, 35, 1, 17.5];
  const p = (i: number, j: number, k: number): [number, number, number] => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
  const quads = [[p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]];
  return [...box, ...quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as Triangle[])];
}
