import { readFileSync } from 'node:fs';
import { gunzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim, type Device } from '../src/live/device/device';
import { boardArt, type BoardArt } from '../src/live/device/formats/board_design';
import { kicadDesign } from '../src/live/device/kicad';
import { openFiles } from '../src/live/device/open_file';
import { readingRows, sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { bandReading } from '../src/live/device/lens_read';
import { moveBlocked } from '../src/live/device/moves';
import { deviceStore } from '../src/live/device/state';
import { viewTrust } from '../src/live/device/view_trust';
import { matchOf, OWN_ANTENNA_MAX_CELLS } from '../src/live/own_antenna_check';
import {
  antennaBand, feedPad, feedPoint, isGroundNet, outerCopper, ownAntennaProject, OwnAntennaUnsolvable, viasOnTheirOwnNodes,
} from '../src/live/own_antenna_project';
import { planGrid, rasterise } from '../src/project/rasterise';
import { parseProject } from '../src/project/schema';

const readingsOf = (d: Device) => { const sim = new DeviceSim(d); sim.tick(20, 40); return sim.readings(); };
const real = (file: string) => new URL(`./fixtures/live/boards/real/${file}`, import.meta.url);

/** Drop a board on the bench as a visitor would, and return what landed. */
async function drop(url: URL, name: string): Promise<{ device: Device; art: BoardArt }> {
  let bytes: Uint8Array = new Uint8Array(readFileSync(url));
  if (name.endsWith('.gz') && !name.endsWith('.tar.gz')) { bytes = gunzipSync(bytes); name = name.slice(0, -3); }
  const [one] = await openFiles([new File([new Uint8Array(bytes)], name)]);
  if (!one.opened) throw new Error(one.error);
  const device = deviceStore.get().device;
  return { device, art: boardArt(device.art)! };
}

describe('an imported board keeps its own antenna', () => {
  it('a KiCad printed antenna: its pads with nets and sides, its own copper drawn', async () => {
    const { device, art } = await drop(real('wemos-c3-mini-clone.kicad_pcb.gz'), 'wemos-c3-mini-clone.kicad_pcb.gz');
    const own = device.ownAntenna!;
    expect(own.ref).toBe('ANT1');
    expect(own.unsolvableBecause).toBeNull();
    expect(own.pads.map((p) => [p.name, p.net, p.side])).toEqual([['1', 'Net-(ANT1-Pad1)', 'front'], ['2', 'GND', 'both']]);
    // The meander is the footprint's own F.Cu polygon: a front pour inside the footprint's box.
    const inBox = (x: number, y: number) => x >= own.x0Mm && x <= own.x1Mm && y >= own.y0Mm && y <= own.y1Mm;
    expect(art.pours.some((p) => !p.back && inBox(p.pts[0], p.pts[1]))).toBe(true);
    expect(art.padSides).toHaveLength(art.pads.length / 6);
  });

  it('an Eagle board keeps pour outlines only, so its antenna says why it cannot be solved', async () => {
    const { device } = await drop(new URL('./fixtures/live/boards/eagle/esp32-thing.brd', import.meta.url), 'esp32-thing.brd');
    expect(device.ownAntenna?.unsolvableBecause).toMatch(/outline, not its fill/);
    expect(() => ownAntennaProject(device, boardArt(device.art)!)).toThrow(OwnAntennaUnsolvable);
  });

  it('a chip antenna has no copper of its own to solve', async () => {
    const { device } = await drop(real('bresser-esp32-pico-d4.kicad_pcb.gz'), 'bresser-esp32-pico-d4.kicad_pcb.gz');
    expect(device.ownAntenna?.unsolvableBecause).toMatch(/chip antenna or a connector/);
  });

  it('a board without an antenna footprint has none, and the solve says so', async () => {
    const { device, art } = await drop(real('rp2040-minimal.kicad_pcb.gz'), 'rp2040-minimal.kicad_pcb.gz');
    expect(device.ownAntenna).toBeNull();
    expect(() => ownAntennaProject(device, art)).toThrow(/no antenna footprint/);
  });

  it('a saved scene brings back the antenna footprint and the pads\' sides', async () => {
    const { device, art } = await drop(real('uecg-base.kicad_pcb.gz'), 'uecg-base.kicad_pcb.gz');
    const { device: back } = sceneFromJson(sceneToJson(device));
    expect(back.ownAntenna).toEqual(device.ownAntenna);
    expect(Array.from(boardArt(back.art)!.padSides!)).toEqual(Array.from(art.padSides!));
  });
});

describe('the solver project for an imported antenna', () => {
  /** A small two-layer board as the own-antenna solve writes one, with these vias; the solver's mesh comes from planGrid. */
  const viaBoard = (h: number, W: number, H: number, vias: Array<{ x: number; y: number; drill: number }>) => {
    const mmText = (x: number) => `${Number(x.toFixed(4))} mm`;
    const rect = (x0: number, y0: number, x1: number, y1: number) => [[mmText(x0), mmText(y0)], [mmText(x1), mmText(y0)], [mmText(x1), mmText(y1)], [mmText(x0), mmText(y1)]];
    const pml = { type: 'pml', cells: 8 };
    return {
      noburf_project: 1, name: 'via-grid', variables: {}, materials: {},
      stackup: [{ type: 'copper', name: 'bottom', material: 'pec' }, { type: 'dielectric', name: 'core', material: 'FR-4', thickness: mmText(h) }, { type: 'copper', name: 'top', material: 'pec' }],
      board: { outline: rect(0, 0, W, H) },
      geometry: { bottom: [{ id: 'b', op: 'add', polygon: rect(0, 0, W, H) }], top: [{ id: 't', op: 'add', polygon: rect(0, 0, W, H) }] },
      ports: [{ id: 'feed', x: mmText(0.6), y: mmText(H / 2), between: ['bottom', 'top'], reference_impedance_ohm: 50 }],
      ...(vias.length ? { vias: vias.map((v, k) => ({ id: `via-${k + 1}`, x: mmText(v.x), y: mmText(v.y), drill: mmText(v.drill), between: ['bottom', 'top'] })) } : {}),
      boundaries: { x_min: pml, x_max: pml, y_min: pml, y_max: pml, z_min: pml, z_max: pml },
      mesh: { cell: mmText(h / Math.ceil(h / 0.3)), air_margin_cells: { xy: 2, below: 2, above: 2 } },
      analysis: { f_min_ghz: 1.5, f_max_ghz: 3.4, n_freq: 11, loss_reference_ghz: 2.44, stop: { energy_decay_db: 40, max_steps: 100 } },
      outputs: { zin_at_ghz: [2.44] },
    };
  };
  /** The vias the own-antenna solve keeps on this board, and whether the solver takes them. */
  const keptOn = (h: number, W: number, H: number, vias: Array<{ x: number; y: number; drill: number }>) => {
    const { mesh } = planGrid(parseProject(viaBoard(h, W, H, [])));
    const kept = viasOnTheirOwnNodes(vias, { x0: 0, y0: 0, x1: W, y1: H }, mesh);
    return { kept, solverTakesThem: () => rasterise(parseProject(viaBoard(h, W, H, kept))) };
  };
  const via = (x: number, y: number, drill = 0.2) => ({ x, y, drill });

  it('keeps vias the solver takes: one per mesh node, the wider where two meet, none reaching off the board', () => {
    // 40 mm out on a 1.6 mm board, the written cell (0.2667 mm) and 1.6 / 6 put these on different nodes.
    expect(() => rasterise(parseProject(viaBoard(1.6, 45, 8, [via(40, 4, 0.1), via(40.135, 4, 0.1)])))).toThrow(/share grid edges/);
    const far = keptOn(1.6, 45, 8, [via(40, 4, 0.1), via(40.135, 4, 0.1)]);
    expect(far.kept).toHaveLength(1);
    expect(far.solverTakesThem).not.toThrow();
    const apart = keptOn(1.6, 45, 8, [via(40.135, 4, 0.1), via(40.27, 4, 0.1)]);
    expect(apart.kept).toHaveLength(2);
    expect(apart.solverTakesThem).not.toThrow();
    // A half-cell tie on a 1.2 mm board, where the solver's lines carry rounding noise.
    const tie = keptOn(1.2, 10, 6, [via(1.5, 3, 0.3), via(1.65, 3, 0.2)]);
    expect(tie.solverTakesThem).not.toThrow();
    // Where two meet, the wider barrel stays; a wide drill holds several nodes.
    expect(keptOn(1.6, 10, 10, [via(2.1, 2.1), via(2.12, 2.1, 0.3)]).kept).toEqual([via(2.12, 2.1, 0.3)]);
    expect(keptOn(1.6, 10, 10, [via(4, 4, 1), via(4.25, 4.25)]).kept).toEqual([via(4, 4, 1)]);
    // A barrel reaching past the board's edge is left out.
    const edge = keptOn(1.6, 10, 10, [via(9.95, 5, 0.6)]);
    expect(edge.kept).toEqual([]);
    expect(edge.solverTakesThem).not.toThrow();
  });

  it.each(['wemos-c3-mini-clone.kicad_pcb.gz', 'uecg-base.kicad_pcb.gz', 'uecg-rev4.kicad_pcb.gz'])('%s: a valid project, fed at pad 1, small enough for a browser', async (file) => {
    const { device, art } = await drop(real(file), file);
    const plan = ownAntennaProject(device, art);
    expect(plan.feed.pad).toBe('1');
    expect(plan.feed.xMm).toBeGreaterThanOrEqual(plan.window.x0);
    expect(plan.feed.xMm).toBeLessThanOrEqual(plan.window.x1);
    expect(plan.centerGHz).toBe(2.44);
    const project = parseProject(plan.project);
    expect(project.geometry.top.length).toBeGreaterThan(0);
    expect(project.geometry.bottom.length).toBeGreaterThan(0);
    // The short to ground is a plated pad, which joins the layers as a via.
    const short = device.ownAntenna!.pads.find((p) => p.name === '2')!;
    expect(project.vias?.some((v) => Math.abs(parseFloat(v.x) + plan.window.x0 - short.xMm) < 1e-3 && Math.abs(parseFloat(v.y) + plan.window.y0 - short.yMm) < 1e-3)).toBe(true);
    // The solver takes it as it is: every via on mesh nodes of its own (uECG rev 4 stacks vias on its plated pads).
    expect(() => rasterise(project)).not.toThrow();
    const { grid } = planGrid(project);
    expect(grid.nx * grid.ny * grid.nz).toBeLessThan(OWN_ANTENNA_MAX_CELLS);
    // The count known before the solve starts matches the solver's own grid.
    expect(plan.cells).toBe(grid.nx * grid.ny * grid.nz);
    // No cell is over 0.3 mm, and the board is a whole number of them.
    const cellMm = parseFloat(project.mesh.cell as unknown as string);
    expect(cellMm).toBeLessThanOrEqual(0.3);
    expect(Math.abs(device.board.thicknessMm / cellMm - Math.round(device.board.thicknessMm / cellMm))).toBeLessThan(1e-3);
    // Ground cut off at the window's edge is said to make the result rough.
    const cut = plan.window.x0 > 0 || plan.window.y0 > 0 || plan.window.x1 < device.board.lengthMm || plan.window.y1 < device.board.widthMm;
    expect(plan.roughBecause.length > 0).toBe(cut);
    expect(plan.notes.join(' ')).toMatch(/Left out: the parts between the radio chip and the antenna/);
  }, 120_000); // About 40 s alone; a laptop running the whole suite at once has taken past 60 s.

});

describe('footprint copper as KiCad draws it', () => {
  const board = (shape: string) => `(kicad_pcb (version 20221018) (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (gr_rect (start 0 0) (end 30 20) (layer "Edge.Cuts") (stroke (width 0.1) (type solid)) (fill none))
  (footprint "RF_Antenna:Test" (layer "F.Cu") (at 10 10)
    (property "Reference" "AE1") (property "Value" "2.4GHz")
    ${shape}
    (pad "1" smd rect (at 0 0) (size 0.5 0.5) (layers "F.Cu") (net 1 "RF"))))`;
  it('fills a filled shape and strokes an outline', () => {
    const filled = kicadDesign(board('(fp_circle (center 3 0) (end 5 0) (stroke (width 0.2) (type solid)) (fill solid) (layer "F.Cu"))'));
    expect(filled.art.pours).toHaveLength(1);
    const ring = kicadDesign(board('(fp_circle (center 3 0) (end 5 0) (stroke (width 0.2) (type solid)) (fill none) (layer "F.Cu"))'));
    expect(ring.art.pours).toHaveLength(0);
    expect(ring.art.traces.length / 6).toBe(24);
    expect(ring.antennas[0].drawsCopper).toBe(true);
  });
});

describe('own antenna pieces', () => {
  it('names a band from the footprint, or says it assumed one', () => {
    expect(antennaBand({ footprint: 'RF_Antenna:Texas_SWRA117D_2.4GHz_Right', label: 'ANT1' })).toEqual({ centerGHz: 2.44, named: true });
    expect(antennaBand({ footprint: 'LoRa_868MHz_PCB', label: 'AE1' })).toEqual({ centerGHz: 0.868, named: true });
    expect(antennaBand({ footprint: 'MyAntenna', label: 'AE1' })).toEqual({ centerGHz: 2.44, named: false });
    expect(antennaBand({ footprint: 'RF_Antenna:PCB_Antenna_2G4', label: 'AE1' })).toEqual({ centerGHz: 2.44, named: true });
    expect(antennaBand({ footprint: 'LTE_4G_Antenna', label: 'AE1' })).toEqual({ centerGHz: 2.44, named: false });
    expect(antennaBand({ footprint: 'WiFi_2.4/5GHz', label: 'AE1' }).named).toBe(false);
    expect(antennaBand({ footprint: 'Cable_Antenna', label: 'AE1' }).named).toBe(false);
    expect(antennaBand({ footprint: 'Chip_2.4-2.5GHz', label: 'AE1' })).toEqual({ centerGHz: 2.44, named: true });
    expect(antennaBand({ footprint: 'Whip_2400-2500 MHz', label: 'AE1' })).toEqual({ centerGHz: 2.44, named: true });
    expect(antennaBand({ footprint: 'LoRa_863-870MHz', label: 'AE1' })).toEqual({ centerGHz: 0.8665, named: true });
  });

  it('takes the one antenna pad off ground as the feed, and refuses when it cannot tell', () => {
    const pad = (name: string, net: string) => ({ name, net, xMm: 0, yMm: 0, wMm: 1, hMm: 1, angleRad: 0, round: false, side: 'front' as const });
    const own = { ref: 'AE1', label: 'AE1', footprint: 'x', x0Mm: 0, y0Mm: 0, x1Mm: 1, y1Mm: 1, unsolvableBecause: null };
    expect(feedPad({ ...own, pads: [pad('1', 'RF_OUT'), pad('2', 'GND')] }).name).toBe('1');
    expect(() => feedPad({ ...own, pads: [pad('1', 'RF_A'), pad('2', 'RF_B')] })).toThrow(/can't tell which one feeds it/);
    expect(isGroundNet('GNDD')).toBe(true);
    expect(isGroundNet('Net-(AE1-Pad1)')).toBe(false);
  });

  it('walks the feed track off the pad to the first point with copper on both sides', () => {
    // Pad at x 0 with no ground under it; a track runs right to x 5; the back is copper from x 3 on.
    const art: BoardArt = {
      traces: new Float32Array([0, 0, 5, 0, 0.4, 0]), vias: new Float32Array(), pads: new Float32Array([0, 0, 0.5, 0.5, 0, 0]),
      pours: [{ pts: new Float32Array([3, -5, 20, -5, 20, 5, 3, 5]), back: true }], padSides: new Uint8Array([0]),
    };
    const footprint = { x0: -1, y0: -1, x1: 0.5, y1: 1 }, everywhere = { x0: -50, y0: -50, x1: 50, y1: 50 };
    const at = feedPoint({ name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' }, footprint, art, outerCopper(art, everywhere));
    expect(at[0]).toBeGreaterThanOrEqual(3);
    expect(at[0]).toBeLessThan(3.1);
    const noGround: BoardArt = { ...art, pours: [] };
    expect(() => feedPoint({ name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' }, footprint, noGround, outerCopper(noGround, everywhere))).toThrow(/No ground plane on the back/);
    // A via by the first grounded point pushes the port on along the track.
    const withVia: BoardArt = { ...art, vias: new Float32Array([3.1, 0, 0.6, 0.3]) };
    const past = feedPoint({ name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' }, footprint, withVia, outerCopper(withVia, everywhere));
    expect(past[0]).toBeGreaterThanOrEqual(3.1 + 0.3 + 0.65 - 0.01);
  });

  it('reads the best match and the -10 dB band off a curve', () => {
    const f = [2.2, 2.3, 2.4, 2.5, 2.6], db = [-3, -11, -18, -12, -4];
    expect(matchOf(f, db, [2.3, 2.5])).toEqual({ worstInBandDb: -11, bestInBandDb: -18, coversBand: true, bestGHz: 2.4, bestDb: -18, matchedBandGHz: [2.3, 2.5] });
    expect(matchOf(f, [-1, -2, -3, -2, -1], [2.3, 2.5])).toMatchObject({ coversBand: false, matchedBandGHz: null });
    // A deep dip outside the band does not decide whether the band is covered.
    expect(matchOf(f, [-25, -3, -15, -15, -3], [2.4, 2.5])).toMatchObject({ coversBand: true, bestGHz: 2.2, worstInBandDb: -15 });
    expect(() => matchOf(f, db, [3, 4])).toThrow(/no frequency inside/);
  });
});

describe('every view says how far to trust it', () => {
  it('the demo patch is estimated, a board\'s own antenna is a stand-in until solved', async () => {
    expect(viewTrust('radio', demoDevice(), null)?.kind).toBe('estimated');
    expect(viewTrust('device', demoDevice(), null)).toBeNull();
    const { device } = await drop(real('wemos-c3-mini-clone.kicad_pcb.gz'), 'wemos-c3-mini-clone.kicad_pcb.gz');
    // With the board's own antenna, the patch's band reading and the readings export call it a stand-in, and judge no band.
    expect(bandReading(device, 2.41)).toEqual({ label: 'stand-in patch, not your antenna', value: 2.41, unit: 'GHz', digits: 2 });
    expect(bandReading(demoDevice(), 2.41).state).toBe('good');
    // and there is no patch of theirs to retune.
    expect(moveBlocked(device, 'retune_antenna')).toMatch(/only stands in for ANT1/);
    expect(moveBlocked(demoDevice(), 'retune_antenna')).toBeNull();
    expect(readingRows(device, readingsOf(device), 2.41).find((x) => x.what === 'antenna best match')!.name).toBe('stand-in patch at ANT1, not your antenna');
    expect(viewTrust('radio', device, null)).toEqual({ kind: 'stand-in', line: 'A 2.4 GHz patch drawn where ANT1 is, not your antenna. Ask about your antenna to open the panel that solves it.' });
    expect(viewTrust('radio', device, { rough: false })).toEqual({ kind: 'estimated', line: 'ANT1\'s own copper, solved full-wave on your GPU. No measured board has checked this solve yet.' });
    expect(viewTrust('radio', device, { rough: true })?.line).toMatch(/roughly \(its panel says why\)/);
    expect(viewTrust('heat', device, null)?.line).toMatch(/guessed from names/);
    expect(viewTrust('all', device, null)?.line).toMatch(/the radio is a stand-in patch/);
    const chip = await drop(real('bresser-esp32-pico-d4.kicad_pcb.gz'), 'bresser-esp32-pico-d4.kicad_pcb.gz');
    expect(viewTrust('radio', chip.device, null)?.line).toMatch(/can't be solved from this file/);
  });
});
