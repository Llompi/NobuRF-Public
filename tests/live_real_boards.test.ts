import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { pointInPolygon } from '../src/import/geometry';
import { demoDevice, DeviceSim, type Device } from '../src/live/device/device';
import { textOf, unpack } from '../src/live/device/formats/archive';
import { buildDevice, emptyDesign } from '../src/live/device/formats/board_design';
import { readGerber } from '../src/live/device/formats/gerber_lite';
import { gerberSetDesign, positionShift } from '../src/live/device/formats/gerber_set';
import type { Placement } from '../src/live/device/formats/position_file';
import { boardArt, kicadDesign } from '../src/live/device/kicad';
import { openFiles } from '../src/live/device/open_file';
import { deviceStore } from '../src/live/device/state';

// Openly licensed boards from outside the repo, dropped as a visitor would (fixtures/live/boards/real/SOURCES.md).
const dir = new URL('./fixtures/live/boards/real/', import.meta.url);
const files = readdirSync(dir).filter((f) => /\.(gz|zip)$/.test(f)).sort();
const bytes = (file: string) => new Uint8Array(readFileSync(new URL(file, dir)));

/** Each board's size on the bench, mm: its outline as the maker drew it (Edge.Cuts, the Dimension layer, the profile Gerber). */
const SIZE_MM: Record<string, [number, number]> = {
  'adafruit-feather-rp2040.brd.gz': [50.8, 22.86],
  'adafruit-metro-esp32-s2.brd.gz': [53.34, 68.58],
  'bresser-esp32-pico-d4.kicad_pcb.gz': [25, 27.5],
  'electronut-bluey-v1.1.kicad_pcb.gz': [59.182, 41.001],
  'olimex-esp32-c3-devkit-lipo-rev-d.kicad_pcb.gz': [27.94, 38.1],
  'olimex-esp32-c6-evb-rev-a.kicad_pcb.gz': [100, 70],
  'olimex-esp32-devkit-lipo-rev-d.kicad_pcb.gz': [27.94, 48.26],
  'olimex-rp2040-pico30-rev-a.kicad_pcb.gz': [21, 51],
  'rp2040-minimal-gerbers.zip': [52, 51],
  'rp2040-minimal.kicad_pcb.gz': [52, 51],
  'sparkfun-blynk-board-esp8266.brd.gz': [50.04, 41.91],
  'sparkfun-esp32-thing.kicad_pcb.gz': [25.4, 58.93], // 1.00 x 2.32 in, through KiCad's Eagle importer
  'sparkfun-esp8266-thing-dev.brd.gz': [55.37, 25.91],
  'sparkfun-esp8266-thing-dev.kicad_pcb.gz': [55.37, 25.91], // the same board through KiCad's Eagle importer
  'sparkfun-nrf52832-breakout.brd.gz': [17.78, 52.07],
  'sparkfun-nrf52832-breakout.kicad_pcb.gz': [17.78, 52.07],
  'sparkfun-redboard.brd.gz': [68.58, 53.34],
  'sqfmi-watchy.kicad_pcb.gz': [33.8, 45.96],
  'uecg-base.kicad_pcb.gz': [37.5, 18], // half-round end drawn as a KiCad 5 arc
  'uecg-rev4.kicad_pcb.gz': [63, 22], // half-round ends drawn as KiCad 5 arcs
  'wemos-c3-mini-clone.kicad_pcb.gz': [25.41, 34.18],
};
/** Boards with a 2.4 GHz antenna drawn in copper (KiCad's Texas_SWRA117D, SparkFun's TRACE_ANTENNA). */
const TRACE_ANTENNA = [
  'bresser-esp32-pico-d4.kicad_pcb.gz', 'electronut-bluey-v1.1.kicad_pcb.gz', 'sparkfun-blynk-board-esp8266.brd.gz', 'sparkfun-esp32-thing.kicad_pcb.gz',
  'sparkfun-esp8266-thing-dev.brd.gz', 'sparkfun-esp8266-thing-dev.kicad_pcb.gz', 'sparkfun-nrf52832-breakout.brd.gz',
  'sparkfun-nrf52832-breakout.kicad_pcb.gz', 'sqfmi-watchy.kicad_pcb.gz', 'uecg-base.kicad_pcb.gz', 'uecg-rev4.kicad_pcb.gz',
  'wemos-c3-mini-clone.kicad_pcb.gz',
];

async function drop(file: string): Promise<Device> {
  const [one] = await openFiles([new File([bytes(file)], file)]);
  expect(one.error, file).toBeUndefined();
  return deviceStore.get().device;
}

describe('real boards open on the first drop', () => {
  it('has every board sized', () => expect(files).toEqual(Object.keys(SIZE_MM).sort()));

  it.each(files)('%s: the maker\'s size, parts on the board', async (file) => {
    const d = await drop(file);
    const [L, W] = SIZE_MM[file];
    expect(d.board.lengthMm).toBeCloseTo(L, 2);
    expect(d.board.widthMm).toBeCloseTo(W, 2);
    expect(d.parts.length).toBeGreaterThan(0);
    for (const p of d.parts) {
      if (p.kind === 'connector') {
        // USB, barrel jacks and edge headers overhang the edge by design; they must still touch the board.
        expect(p.xMm < L && p.xMm + p.wMm > 0 && p.yMm < W && p.yMm + p.dMm > 0, `${p.id} misses the board`).toBe(true);
      } else {
        expect(p.xMm, p.id).toBeGreaterThanOrEqual(-2);
        expect(p.yMm, p.id).toBeGreaterThanOrEqual(-2);
        expect(p.xMm + p.wMm, p.id).toBeLessThanOrEqual(L + 2);
        expect(p.yMm + p.dMm, p.id).toBeLessThanOrEqual(W + 2);
      }
    }
    expect(d.hasAntenna).toBe(TRACE_ANTENNA.includes(file));
  });

  it.each(files)('%s: 20 ticks of the live sim give finite readings', async (file) => {
    const sim = new DeviceSim(await drop(file));
    for (let i = 0; i < 20; i++) sim.tick();
    const r = sim.readings();
    for (const [k, v] of Object.entries({ ...r.partTempC, hottestC: r.hottest.c, hottestX: r.hottest.xMm, hottestY: r.hottest.yMm, strain: r.maxStrainMicro, deflect: r.maxDeflectMm, air: r.airPeakMps })) {
      expect(Number.isFinite(v), k).toBe(true);
    }
  }, 60000);
});

describe('the SparkFun ESP32 Thing, converted from Eagle', () => {
  /** Share of the antenna's box that filled copper covers on one side, sampled on a 40 x 40 grid. */
  function pouredShare(d: Device, back: boolean): number {
    const antenna = d.ownAntenna!;
    const pours = boardArt(d.art)!.pours.filter((p) => p.back === back)
      .map((p) => Array.from({ length: p.pts.length / 2 }, (_, i): [number, number] => [p.pts[2 * i], p.pts[2 * i + 1]]));
    let covered = 0;
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) {
      const point: [number, number] = [
        antenna.x0Mm + (antenna.x1Mm - antenna.x0Mm) * (i + 0.5) / 40,
        antenna.y0Mm + (antenna.y1Mm - antenna.y0Mm) * (j + 0.5) / 40,
      ];
      if (pours.some((pour) => pointInPolygon(pour, point))) covered++;
    }
    return covered / 1600;
  }

  it('has no ground poured over its antenna, as on the board SparkFun sells', async () => {
    // The maker keeps ground off the antenna with zero-width lines on Eagle's restrict layers. KiCad's importer drops
    // them; without them ground filled 84 % of the box on the front and all of it on the back.
    const d = await drop('sparkfun-esp32-thing.kicad_pcb.gz');
    expect(pouredShare(d, false)).toBeLessThan(0.45); // the antenna's own copper
    expect(pouredShare(d, true)).toBeLessThan(0.05);
  });
});

describe('a position list on another origin than its Gerbers', () => {
  // Pads 1 mm wide: R1 and R2 have two each, U1 one thermal pad; the list puts each part 100 mm left of and 100 mm
  // above its pads, as a KiCad .pos written from a drill/place origin at (100, 100) beside Gerbers plotted without it.
  const gerber = `%FSLAX46Y46*%\n%MOMM*%\n%ADD10R,1.000000X0.600000*%\n%ADD11R,3.000000X3.000000*%\nD10*\n${
    [[110, -90], [112, -90], [120, -95], [120, -97]].map(([x, y]) => `X${x * 1e6}Y${y * 1e6}D03*`).join('\n')
  }\nD11*\nX130000000Y-80000000D03*\nM02*\n`;
  const place = (ref: string, x: number, y: number): Placement => ({ ref, value: '', pkg: '', x, y, rotDeg: 0, bottom: false });
  const placements = [place('R1', 11, 10), place('R2', 20, 4), place('U1', 30, 20)];

  it('finds the shift that puts every part center on its own pads', () => {
    expect(positionShift(placements, readGerber(gerber), undefined)).toEqual({ dx: 100, dy: -100, agree: 3, tried: 3 });
  });

  it('finds none when the centers meet no pads at one shift', () => {
    expect(positionShift([place('R1', 11, 10), place('R2', 25, 4), place('U1', 33, 27)], readGerber(gerber), undefined)).toBeNull();
  });

  it('puts the RP2040 minimal design\'s parts where its KiCad board has them', () => {
    // KiCad 7 wrote this .pos from the drill/place origin (100, 100) and the Gerbers from the page's own origin.
    const g = gerberSetDesign(unpack(bytes('rp2040-minimal-gerbers.zip'), 'rp2040-minimal-gerbers.zip')!, 'rp2040-minimal');
    const k = kicadDesign(textOf(gunzipSync(bytes('rp2040-minimal.kicad_pcb.gz'))));
    expect(g.guessed.join(' ')).toMatch(/moved 100 mm in x and -100 mm in y/);
    expect(g.parts.map((p) => p.ref).sort()).toEqual(k.parts.map((p) => p.ref).sort());
    // Chips are centered on their footprint's origin, so the list's point is the chip's center (sized here by name).
    for (const ref of ['U1', 'U2', 'U3']) {
      const a = g.parts.find((p) => p.ref === ref)!.box, b = k.parts.find((p) => p.ref === ref)!.box;
      expect(Math.hypot((a.x0 + a.x1 - b.x0 - b.x1) / 2, (a.y0 + a.y1 - b.y0 - b.y1) / 2), ref).toBeLessThan(0.5);
    }
  });
});

describe('screws from mounting footprints and bare holes together', () => {
  it('takes bare unplated holes beside mounting-hole footprints, once each', () => {
    const design = emptyDesign('test board');
    design.outline = { x0: 0, y0: 0, x1: 50, y1: 20 };
    design.mounts.push({ x: 2.5, y: 2.5 });
    // A bare hole on the mount itself (its drill) and one at the far corner, as Adafruit's Feathers have them.
    design.holes.push({ x: 2.5, y: 2.5, dMm: 2.5, plated: false }, { x: 47.5, y: 17.5, dMm: 2.5, plated: false });
    const { device, report } = buildDevice(design, demoDevice());
    expect(device.screws).toEqual([{ xMm: 2.5, yMm: 2.5 }, { xMm: 47.5, yMm: 17.5 }]);
    expect(report.read).toContain('Screws: 1 mounting hole.');
    expect(report.guessed.join(' ')).toMatch(/1 unplated hole of 2.2 mm or more/);
  });

  it('gives the Feather RP2040 all four corners', async () => {
    const d = await drop('adafruit-feather-rp2040.brd.gz');
    expect(d.screws).toHaveLength(4);
  });
});
