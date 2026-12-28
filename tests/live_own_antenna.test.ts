import { createHash } from 'node:crypto';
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
import { matchOf } from '../src/live/own_antenna_check';
import {
  antennaBand, feedPad, feedPoint, isGroundNet, outerCopper, OWN_ANTENNA_MAX_CELLS, ownAntennaProject, OwnAntennaUnsolvable, viasOnTheirOwnNodes,
} from '../src/live/own_antenna_project';
import { planGrid, rasterise } from '../src/project/rasterise';
import { parseProject } from '../src/project/schema';

const readingsOf = (d: Device) => { const sim = new DeviceSim(d); sim.tick(20, 40); return sim.readings(); };
const real = (file: string) => new URL(`./fixtures/live/boards/real/${file}`, import.meta.url);
/** What the panel says of a feed that runs 0.20 mm from the copper beside it on 0.267 mm cells (the ESP32 Thing, the nRF52832 breakout). */
const NARROW_FEED_NOTE = "The feed line from the port to the antenna runs 0.20 mm from the copper beside it, closer than one 0.27 mm cell of Live's mesh, so Live may read its match high in frequency; a finer solve gives a closer number.";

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

  it('a meander drawn as numberless pads is the footprint\'s own copper', async () => {
    // Electronut Labs' Bluey lays TI's SWRA117D out as its feed (1), short (2) and ten pads with no number.
    const { device, art } = await drop(real('electronut-bluey-v1.1.kicad_pcb.gz'), 'electronut-bluey-v1.1.kicad_pcb.gz');
    const own = device.ownAntenna!;
    expect(own.unsolvableBecause).toBeNull();
    expect(own.pads.filter((p) => p.name === '')).toHaveLength(10);
    expect(feedPad(own).name).toBe('1');
    expect(ownAntennaProject(device, art).feed.pad).toBe('1');
  }, 120_000); // The whole board's copper in the project: about 37 s alone.

  it('an Eagle board read through KiCad\'s own importer has filled pours, so its antenna solves', async () => {
    const { device, art } = await drop(real('sparkfun-esp8266-thing-dev.kicad_pcb.gz'), 'sparkfun-esp8266-thing-dev.kicad_pcb.gz');
    expect(device.ownAntenna?.footprint).toBe('TRACE_ANTENNA_2.4GHZ_25.7MM');
    expect(device.ownAntenna?.unsolvableBecause).toBeNull();
    expect(ownAntennaProject(device, art).feed.pad).toBe('ANT');
  });

  it('a four-layer board whose ground under the feed is on In1.Cu is fed against it, at the stackup\'s depth snapped to the mesh', async () => {
    // Watchy's feed line has no back copper under it; its ground is the GND fill on In1.Cu, 0.28 mm of core under F.Cu.
    const { device, art } = await drop(real('sqfmi-watchy.kicad_pcb.gz'), 'sqfmi-watchy.kicad_pcb.gz');
    expect(device.ownAntenna?.unsolvableBecause).toBeNull();
    const in1 = art.innerPours!.filter((p) => p.layer === 'In1.Cu' && p.net === 'GND');
    expect(in1.length).toBeGreaterThan(0);
    expect(in1[0].depthMm).toBeCloseTo(0.315, 6);
    expect(in1[0].depthGuessed).toBe(false);
    const plan = ownAntennaProject(device, art);
    const project = parseProject(plan.project);
    expect(project.stackup.filter((l) => l.type === 'copper').map((l) => l.name)).toEqual(['bottom', 'inner_ground', 'top']);
    // 1.0 mm in four 0.25 mm cells: In1.Cu goes one cell under the front.
    expect((plan.project.stackup as Array<{ name: string; thickness?: string }>).map((l) => l.thickness ?? '')).toEqual(['', '0.75 mm', '', '0.25 mm', '']);
    expect(project.ports[0].between).toEqual(['inner_ground', 'top']);
    expect(project.geometry.inner_ground.length).toBeGreaterThan(0);
    expect(plan.feed.pad).toBe('1');
    expect(plan.notes.join(' ')).toMatch(/port from the ground on In1\.Cu, 0\.315 mm under the front copper/);
    expect(plan.notes.join(' ')).toMatch(/In1\.Cu is put 0\.25 mm under the front copper, the nearest whole cell/);
    expect(plan.roughBecause.join(' ')).not.toMatch(/inner ground plane is missing/);
    expect(plan.cells).toBeLessThan(OWN_ANTENNA_MAX_CELLS);
    const { grid } = planGrid(project);
    expect(plan.cells).toBe(grid.nx * grid.ny * grid.nz);
  }, 120_000);

  it('a KiCad 5 board has no stackup, so its inner copper\'s depth is said to be guessed', () => {
    const text = new TextDecoder().decode(gunzipSync(new Uint8Array(readFileSync(real('olimex-rp2040-pico30-rev-a.kicad_pcb.gz')))));
    const design = kicadDesign(text);
    const in1 = design.art.innerPours.filter((p) => p.layer === 'In1.Cu');
    expect(in1.length).toBeGreaterThan(0);
    expect(in1.every((p) => p.net === 'GND' && p.depthGuessed && Math.abs(p.depthMm - 0.5) < 1e-9)).toBe(true);
    expect(design.art.innerPours.some((p) => p.layer === 'In2.Cu' && p.net === '+3.3V')).toBe(true);
    expect(design.guessed.join(' ')).toMatch(/Inner copper depth: the file has no stackup.*In1\.Cu 0\.50 mm, In2\.Cu 1\.00 mm/);
  });

  it('a two-layer board\'s antenna project stays as it is unless a change means to move it', async () => {
    // sha256 of each project as written with the whole board in the solve (Dec 25 2026), first 16 hex digits, with no
    // parts read off the feed. Since the feed walk (Dec 25), a board with a part fitted in series on its antenna's feed
    // is fed from that part's antenna-side pad (feed_parts.ts): its project is the old one with no parts read off the
    // feed, and a new one with.
    const written: Record<string, string> = {
      'electronut-bluey-v1.1.kicad_pcb.gz': '2a945ecddab17549', 'sparkfun-esp8266-thing-dev.kicad_pcb.gz': 'fd1caaf1692d054e',
      'sparkfun-nrf52832-breakout.kicad_pcb.gz': '6111109dcd2af01f', 'uecg-base.kicad_pcb.gz': 'f4d81ae9c4c8a8a9',
      'uecg-rev4.kicad_pcb.gz': '581db3eff417cbb1', 'wemos-c3-mini-clone.kicad_pcb.gz': 'b752b8b5381ecc09',
    };
    // Bluey's L3 has no ground under its pad: its port is on the nearest node toward the antenna that has some.
    const fedAtAPart: Record<string, string> = {
      'electronut-bluey-v1.1.kicad_pcb.gz': '7427b1ef354dd6db', 'sparkfun-esp8266-thing-dev.kicad_pcb.gz': 'ebb3b831dad81e64',
      'sparkfun-nrf52832-breakout.kicad_pcb.gz': '4a675c4783ecf104', 'uecg-base.kicad_pcb.gz': '2176354aebf50009',
      'uecg-rev4.kicad_pcb.gz': 'fe587f203086d4d1', 'wemos-c3-mini-clone.kicad_pcb.gz': 'b67da4c126b80900',
    };
    const sha = (project: unknown) => createHash('sha256').update(JSON.stringify(project)).digest('hex').slice(0, 16);
    for (const [file, hash] of Object.entries(written)) {
      const { device, art } = await drop(real(file), file);
      expect(device.board.copperLayers).toBe(2);
      expect(art.innerPours).toBeUndefined();
      const { feedParts: _, ...noFeedParts } = device.ownAntenna!;
      expect(sha(ownAntennaProject({ ...device, ownAntenna: noFeedParts }, art).project), file).toBe(hash);
      expect(sha(ownAntennaProject(device, art).project), file).toBe(fedAtAPart[file] ?? hash);
    }
  }, 300_000);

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

  it('a saved scene brings back inner ground fills, and refuses a bad one', async () => {
    const { device, art } = await drop(real('sqfmi-watchy.kicad_pcb.gz'), 'sqfmi-watchy.kicad_pcb.gz');
    const saved = sceneToJson(device);
    const backArt = boardArt(sceneFromJson(saved).device.art)!;
    expect(backArt.innerPours!.map(({ pts, ...rest }) => ({ ...rest, points: pts.length }))).toEqual(art.innerPours!.map(({ pts, ...rest }) => ({ ...rest, points: pts.length })));
    // Saved to four decimals, as the rest of the copper is.
    const furthest = Math.max(...backArt.innerPours!.flatMap((p, k) => Array.from(p.pts, (v, i) => Math.abs(v - art.innerPours![k].pts[i]))));
    expect(furthest).toBeLessThan(1e-4);
    const file = JSON.parse(saved);
    file.art.innerPours[0].layer = 'F.Cu';
    expect(() => sceneFromJson(JSON.stringify(file))).toThrow(/bad board copper/);
  }, 120_000);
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

  it('takes the whole board where it fits, and says what it cut where it does not', async () => {
    const { device, art } = await drop(real('sparkfun-esp32-thing.kicad_pcb.gz'), 'sparkfun-esp32-thing.kicad_pcb.gz');
    const { lengthMm, widthMm } = device.board;
    const whole = ownAntennaProject(device, art);
    expect(whole.window).toEqual({ x0: 0, y0: 0, x1: lengthMm, y1: widthMm });
    expect(whole.notes[0]).toMatch(/over the whole board \(25 × 59 mm\)/);
    expect(whole.roughBecause).toEqual([NARROW_FEED_NOTE]);
    // Its ground ends 0.02 mm past the feed pad's edge, so the port has to find a node with ground under it.
    expect(() => rasterise(parseProject(whole.project))).not.toThrow();
    // A smaller card takes the most ground that fits it, not less.
    const smaller = ownAntennaProject(device, art, 6_000_000);
    expect(smaller.cells).toBeLessThanOrEqual(6_000_000);
    expect(smaller.cells).toBeGreaterThan(5_900_000);
    expect(smaller.window.y0).toBeGreaterThan(0);
    const marginMm = Math.round(device.ownAntenna!.y0Mm - smaller.window.y0);
    expect(smaller.roughBecause.join(' ')).toContain(`goes on past ${marginMm} mm from the antenna`);
    // Below the least window worth solving the project stays there, and the caller refuses its cell count.
    const least = ownAntennaProject(device, art, 1_000_000);
    expect(device.ownAntenna!.y0Mm - least.window.y0).toBeCloseTo(16, 6);
    expect(least.cells).toBeGreaterThan(1_000_000);
  }, 120_000);

  it('says the reading is rough where the feed runs closer than a cell to the copper beside it, and only there', async () => {
    // The ESP32 Thing's and the nRF52832 breakout's feeds run 0.20 mm from the front ground pour, under a 0.267 mm cell,
    // for millimeters; the Thing Dev's closest, with SJ3 bridged as solder closes it, is 0.30 mm, the rest wider still.
    const narrow: Record<string, boolean> = {
      'sparkfun-esp32-thing.kicad_pcb.gz': true, 'sparkfun-nrf52832-breakout.kicad_pcb.gz': true,
      'sparkfun-esp8266-thing-dev.kicad_pcb.gz': false, 'electronut-bluey-v1.1.kicad_pcb.gz': false, 'sqfmi-watchy.kicad_pcb.gz': false,
      'uecg-base.kicad_pcb.gz': false, 'uecg-rev4.kicad_pcb.gz': false, 'wemos-c3-mini-clone.kicad_pcb.gz': false,
    };
    for (const [file, isNarrow] of Object.entries(narrow)) {
      const { device, art } = await drop(real(file), file);
      const said = ownAntennaProject(device, art).roughBecause.filter((line) => line.startsWith('The feed line from the port to the antenna runs'));
      expect(said, file).toEqual(isNarrow ? [NARROW_FEED_NOTE] : []);
    }
  }, 300_000);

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
    // Each is fed at L1's antenna-side pad, the first part fitted in series on its feed, and the parts go on after.
    expect(plan.matching).toMatchObject({ port: { part: 'L1', pad: '1' }, applied: true });
    expect(plan.notes.join(' ')).toMatch(/Fed at L1's pad on Net-\((AE|ANT)1-Pad1\), the antenna side of L1/);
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

  it('walks the feed track off the pad to the first mesh node with copper on both sides', () => {
    // Pad at x 0 with no ground under it; a track runs right to x 5; the back is copper from x 3 on.
    const art: BoardArt = {
      traces: new Float32Array([0, 0, 5, 0, 0.4, 0]), vias: new Float32Array(), pads: new Float32Array([0, 0, 0.5, 0.5, 0, 0]),
      pours: [{ pts: new Float32Array([3, -5, 20, -5, 20, 5, 3, 5]), back: true }], padSides: new Uint8Array([0]),
    };
    const footprint = { x0: -1, y0: -1, x1: 0.5, y1: 1 }, everywhere = { x0: -50, y0: -50, x1: 50, y1: 50 };
    const mesh = { x0: 0, y0: 0, cellMm: 0.25 };
    const { at, inner } = feedPoint({ name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' }, footprint, art, outerCopper(art, everywhere), mesh);
    expect(inner).toBeNull();
    expect(at[0]).toBeGreaterThanOrEqual(3);
    expect(at[0]).toBeLessThan(3.1);
    const noGround: BoardArt = { ...art, pours: [] };
    expect(() => feedPoint({ name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' }, footprint, noGround, outerCopper(noGround, everywhere), mesh)).toThrow(/No ground plane under the feed line, on the back or on an inner layer/);
    // An inner ground fill under the track feeds it where the back has none: the nearest one under the front.
    const innerGround = (layer: string, depthMm: number, x0: number, net = 'GND') => ({ pts: new Float32Array([x0, -5, 20, -5, 20, 5, x0, 5]), layer, depthMm, net, depthGuessed: false });
    const inside: BoardArt = { ...noGround, innerPours: [innerGround('In2.Cu', 0.8, 1), innerGround('In1.Cu', 0.2, 2), innerGround('In1.Cu', 0.2, 0.5, 'VCC')] };
    const fed = feedPoint({ name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' }, footprint, inside, outerCopper(inside, everywhere), mesh);
    expect(fed.inner?.layer).toBe('In1.Cu');
    expect(fed.at[0]).toBeGreaterThanOrEqual(2);
    expect(fed.at[0]).toBeLessThan(2.1);
    // A via by the first grounded point pushes the port on along the track.
    const withVia: BoardArt = { ...art, vias: new Float32Array([3.1, 0, 0.6, 0.3]) };
    const past = feedPoint({ name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' }, footprint, withVia, outerCopper(withVia, everywhere), mesh).at;
    expect(past[0]).toBeGreaterThanOrEqual(3.1 + 0.3 + 0.65 - 0.01);
    // Ground that starts at 3.05 covers the track's points before 3.125, whose nearest node, 3.0, is off it.
    const pastEdge: BoardArt = { ...art, pours: [{ pts: new Float32Array([3.05, -5, 20, -5, 20, 5, 3.05, 5]), back: true }] };
    expect(feedPoint({ name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' }, footprint, pastEdge, outerCopper(pastEdge, everywhere), mesh).at).toEqual([3.25, 0]);
  });

  it('walks from a part\'s pad toward the antenna, not out along the stub to a part to ground', () => {
    // From the pad at 0, 0: a stub runs down to a shunt part's pad at 0, -3 (listed first), the line right toward the
    // antenna. Ground lies under each past 1 mm from the pad, so either would hold the port.
    const art: BoardArt = {
      traces: new Float32Array([0, 0, 0, -3, 0.4, 0, 0, 0, 5, 0, 0.4, 0]), vias: new Float32Array(), pads: new Float32Array([0, 0, 0.5, 0.5, 0, 0]),
      pours: [{ pts: new Float32Array([1, -0.5, 20, -0.5, 20, 5, 1, 5]), back: true }, { pts: new Float32Array([-5, -20, 5, -20, 5, -1, -5, -1]), back: true }], padSides: new Uint8Array([0]),
    };
    const everywhere = { x0: -50, y0: -50, x1: 50, y1: 50 }, footprint = { x0: 40, y0: 40, x1: 41, y1: 41 }, mesh = { x0: 0, y0: 0, cellMm: 0.25 };
    const pad = { name: '1', net: 'RF', xMm: 0, yMm: 0, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' as const };
    const shuntPad: Array<[number, number]> = [[-0.3, -3.3], [0.3, -3.3], [0.3, -2.7], [-0.3, -2.7]];
    expect(feedPoint(pad, footprint, art, outerCopper(art, everywhere), mesh).at[1]).toBeLessThan(-0.9);
    const fed = feedPoint(pad, footprint, art, outerCopper(art, everywhere), mesh, [shuntPad]).at;
    expect(fed[0]).toBeGreaterThanOrEqual(1);
    expect(fed[1]).toBe(0);
    // A pad the line runs on through is no stub's end.
    const through: BoardArt = { ...art, traces: new Float32Array([...art.traces, 0, -3, 0, -6, 0.4, 0]) };
    expect(feedPoint(pad, footprint, through, outerCopper(through, everywhere), mesh, [shuntPad]).at[1]).toBeLessThan(-0.9);
  });

  /** A board with an antenna footprint at its top right, a feed track leaving the pad along `toward`, and ground on the back below it. */
  const boardWithFeed = (o: { lengthMm: number; widthMm: number; thicknessMm: number; padX: number; padY: number; trackWidthMm: number; toward: [number, number]; groundTopMm: number }) => {
    const { lengthMm, widthMm, thicknessMm, padX, padY, trackWidthMm, toward, groundTopMm } = o;
    const art: BoardArt = {
      traces: new Float32Array([padX, padY, padX + toward[0], padY + toward[1], trackWidthMm, 0]), vias: new Float32Array(),
      pads: new Float32Array([padX, padY, 0.5, 0.5, 0, 0]), padSides: new Uint8Array([0]),
      pours: [{ pts: new Float32Array([0.2, 0.2, lengthMm - 0.2, 0.2, lengthMm - 0.2, groundTopMm, 0.2, groundTopMm]), back: true }],
    };
    const own = {
      ref: 'AE1', label: 'AE1', footprint: 'IFA_2.4GHz', x0Mm: padX - 5, y0Mm: padY, x1Mm: padX + 10, y1Mm: padY + 6, unsolvableBecause: null,
      pads: [{ name: '1', net: 'RF', xMm: padX, yMm: padY, wMm: 0.5, hMm: 0.5, angleRad: 0, round: false, side: 'front' as const }],
    };
    const demo = demoDevice();
    return { art, device: { ...demo, board: { ...demo.board, lengthMm, widthMm, thicknessMm, copperLayers: 2 }, ownAntenna: own } as Device };
  };

  it('feeds a slanted track only where the solver takes the port, wherever the pad falls on the mesh', () => {
    // Copper on one side of a node isn't enough for the solver: it has to run through, in x or in y. A 0.5 mm track at
    // 45 degrees does so on some mesh positions and on none along others, which is said before the solve.
    let fed = 0;
    for (let k = 0; k < 8; k++) {
      const { device, art } = boardWithFeed({ lengthMm: 24, widthMm: 24, thicknessMm: 1.6, padX: 8 + k * 0.037, padY: 14, trackWidthMm: 0.5, toward: [2.8284, -2.8284], groundTopMm: 13.5 });
      let project: Record<string, unknown>;
      try { ({ project } = ownAntennaProject(device, art)); }
      catch (e) { expect((e as Error).message).toMatch(/has ground under it, but/); continue; }
      expect(() => rasterise(parseProject(project)), `pad moved ${k} steps`).not.toThrow();
      fed++;
    }
    expect(fed).toBeGreaterThanOrEqual(4);
  }, 120_000);

  it('says the feed line is too thin for the mesh, not that its ground is missing', () => {
    // A 0.1 mm track on 0.267 mm cells, between two mesh lines.
    const { device, art } = boardWithFeed({ lengthMm: 24, widthMm: 24, thicknessMm: 1.6, padX: 8.134, padY: 14, trackWidthMm: 0.1, toward: [0, -5], groundTopMm: 13.5 });
    expect(() => ownAntennaProject(device, art)).toThrow(/has ground under it, but within 6 mm of pad 1 .* 0\.27 mm mesh needs/);
  });

  it.each([[78.6, 39.3, 1.55], [139.8, 60, 2]])('counts the cells of a %s x %s mm board %s mm thick as the solver does', (lengthMm, widthMm, thicknessMm) => {
    const { device, art } = boardWithFeed({ lengthMm, widthMm, thicknessMm, padX: 10, padY: widthMm - 6, trackWidthMm: 0.6, toward: [0, -5], groundTopMm: widthMm - 6 });
    const plan = ownAntennaProject(device, art);
    const { grid } = planGrid(parseProject(plan.project));
    expect(plan.cells).toBe(grid.nx * grid.ny * grid.nz);
    expect(plan.cells).toBeLessThanOrEqual(OWN_ANTENNA_MAX_CELLS);
  }, 60_000);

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
