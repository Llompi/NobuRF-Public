import { readFileSync } from 'node:fs';
import { gunzipSync, strToU8, zipSync, gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim, type Device } from '../src/live/device/device';
import { gunzipCapped, textOf, unpack, untar } from '../src/live/device/formats/archive';
import { buildDevice, classify, type BoardDesign } from '../src/live/device/formats/board_design';
import { eagleDesign } from '../src/live/device/formats/eagle';
import { arcThrough, eagleRot } from '../src/live/device/formats/eagle_face';
import { readDrill } from '../src/live/device/formats/excellon_lite';
import { readGerber } from '../src/live/device/formats/gerber_lite';
import { gerberSetDesign, roleFromName } from '../src/live/device/formats/gerber_set';
import { ipc2581Design } from '../src/live/device/formats/ipc2581';
import { xmlTags } from '../src/live/device/formats/xml_tags';
import { odbDesign, symbolSize } from '../src/live/device/formats/odb';
import { packageSize } from '../src/live/device/formats/package_size';
import { readPositions } from '../src/live/device/formats/position_file';
import { importKicad, kicadDesign } from '../src/live/device/kicad';
import { openFiles } from '../src/live/device/open_file';
import { deviceStore } from '../src/live/device/state';

const fx = (p: string) => new URL(`./fixtures/live/${p}`, import.meta.url);
const bytes = (p: string) => new Uint8Array(readFileSync(fx(p)));
const center = (b: BoardDesign['parts'][number]['box']) => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

// The nine KiCad boards, each exported by KiCad 10 as a Gerber set, IPC-2581 and ODB++ (fixtures/live/boards/SOURCES.md).
const BOARDS = ['StickHub', 'complex_hierarchy', 'ecc83-pp', 'ecc83-pp_v2', 'interf_u', 'microwave', 'pic_programmer', 'sensor', 'sonde_xilinx'];
const kicadOf = (b: string) => kicadDesign(readFileSync(fx(b === 'sensor' ? 'sensor.kicad_pcb' : `kicad/${b}.kicad_pcb`), 'utf8'));
const FORMATS: Record<string, (b: string) => BoardDesign> = {
  'Gerber set': (b) => gerberSetDesign(unpack(bytes(`boards/kicad-exports/${b}-gerbers.zip`), b)!, b),
  'IPC-2581': (b) => ipc2581Design(textOf(gunzipSync(bytes(`boards/kicad-exports/${b}.ipc2581.xml.gz`)))),
  'ODB++': (b) => odbDesign(unpack(bytes(`boards/kicad-exports/${b}-odb.zip`), b)!, b),
};
/**
 * How far a part's center may sit from where the .kicad_pcb puts it, mm, when both sized it from the same courtyard.
 * ODB++ rounds to 0.01 mm. IPC-2581 sizes a part with no courtyard in its package from the package outline, KiCad's
 * fab drawing, a little off the courtyard on diodes, transistors and connectors (0.53 to 0.84 mm on this set).
 */
const CENTER_TOL = 0.02;
const IPC_OUTLINE_TOL = 1.0;
/** Parts a format leaves out on purpose: KiCad writes C38 and JP1 (excluded from the BOM) as not populated in IPC-2581,
 *  and leaves J1, JP1 and C38 (excluded from position files) out of the Gerber set's position list. */
const LEFT_OUT: Record<string, Record<string, string[]>> = {
  'IPC-2581': { StickHub: ['C38'], pic_programmer: ['JP1'] },
  'Gerber set': { StickHub: ['J1', 'JP1', 'C38'] },
};

describe('one board, four files: every format lands where the .kicad_pcb does', () => {
  for (const board of BOARDS) for (const [format, read] of Object.entries(FORMATS)) {
    it(`${board} as ${format}`, () => {
      const k = kicadOf(board), d = read(board);
      // Outline: ODB++ writes coordinates to 0.01 mm.
      for (const c of ['x0', 'y0', 'x1', 'y1'] as const) expect(d.outline![c], c).toBeCloseTo(k.outline![c], 1);
      // Every export here states its stackup (the Gerber sets through their job file).
      expect(d.copperLayers).toBe(k.copperLayers);
      // KiCad's ODB++ has no board thickness, only each layer's, written to 0.01 mm (35 µm copper reads 0.03).
      const thickTol = format === 'ODB++' ? 0.01 * (2 * k.copperLayers! - 1) + 0.001 : 0.0005;
      expect(Math.abs(d.thicknessMm! - k.thicknessMm!)).toBeLessThanOrEqual(thickTol);
      const leftOut = LEFT_OUT[format]?.[board] ?? [];
      let checked = 0, sizedDifferently = 0, guessedNear = 0;
      for (const p of k.parts) {
        const q = d.parts.find((x) => x.ref === p.ref);
        if (leftOut.includes(p.ref)) { expect(q, `${p.ref} should be left out`).toBeUndefined(); continue; }
        expect(q, `${p.ref} missing`).toBeDefined();
        const [ax, ay] = center(p.box), [bx, by] = center(q!.box);
        // Graphic-only "footprints" (microwave's POLY shapes) have no body to compare; the bench leaves them off.
        if (p.ref === 'POLY') continue;
        // A Gerber set's part without its own courtyard loop is sized from its package name at the position file's
        // point, the footprint origin: a guess the report names. That point must still be on the part.
        if (format === 'Gerber set' && q!.sizeFrom !== 'courtyard') {
          const m = 1; // sensor's R1 origin sits 0.8 mm off its courtyard
          expect(bx >= p.box.x0 - m && bx <= p.box.x1 + m && by >= p.box.y0 - m && by <= p.box.y1 + m, `${p.ref} origin on the part`).toBe(true);
          guessedNear++;
          continue;
        }
        // A footprint with no courtyard is sized from its pads in the .kicad_pcb, but from the exported package
        // outline (which takes in the silkscreen) in ODB++ and IPC-2581: two honest sizes of different things.
        if (p.sizeFrom === 'pads' && q!.sizeFrom !== 'pads') { sizedDifferently++; continue; }
        const tol = format === 'IPC-2581' && q!.sizeFrom === 'package outline' ? IPC_OUTLINE_TOL : CENTER_TOL;
        expect(Math.hypot(ax - bx, ay - by), `${p.ref} center`).toBeLessThanOrEqual(tol);
        checked++;
      }
      const comparable = k.parts.filter((p) => p.ref !== 'POLY' && !leftOut.includes(p.ref)).length - sizedDifferently;
      if (format === 'Gerber set') expect(checked + guessedNear).toBe(comparable);
      else expect(checked).toBeGreaterThanOrEqual(Math.floor(comparable * 0.9));
    });
  }

  it('the parts the Gerber set sized by guess are named in the report', () => {
    const d = FORMATS['Gerber set']('pic_programmer');
    expect(d.parts.find((p) => p.ref === 'P3')!.sizeFrom).not.toBe('courtyard');
    const { report } = buildDevice(d, demoDevice());
    expect(report.guessed.join(' ')).toMatch(/Part sizes: \d+ part/);
  });

  it('each format\'s board runs in the live sim with finite readings', () => {
    for (const [, read] of Object.entries(FORMATS)) {
      const sim = new DeviceSim(buildDevice(read('interf_u'), demoDevice()).device);
      for (let i = 0; i < 10; i++) sim.tick();
      const r = sim.readings();
      expect(Object.values(r.partTempC).every(Number.isFinite)).toBe(true);
      expect(Number.isFinite(r.hottest.c)).toBe(true);
    }
  }, 60000);
});

describe('real fab packages from other tools', () => {
  // Official sizes: Arduino Uno 68.6 x 53.3 mm; Particle Core 0.8 x 1.4 in; Bus Pirate v3.6 60 x 37 mm (its .gko).
  it.each([
    ['arduino-uno', 68.58, 53.34], ['core', 20.32, 35.56], ['bus-pirate', 60.0, 37.0],
  ])('%s opens at its real size, holes read, nothing passed off as read that was guessed', (name, L, W) => {
    const d = gerberSetDesign(unpack(bytes(`boards/gerber-sets/${name}.zip`), name)!, name);
    const { device, report } = buildDevice(d, demoDevice());
    expect(device.board.lengthMm).toBeCloseTo(L, 1);
    expect(device.board.widthMm).toBeCloseTo(W, 1);
    expect(d.holes.length).toBeGreaterThan(40);
    expect(d.art.traces.length / 6).toBeGreaterThan(300);
    // No job file and no position file in these: thickness guessed, parts named as missing.
    expect(report.guessed.join(' ')).toMatch(/thickness/i);
    expect(report.skipped.join(' ')).toMatch(/pick-and-place/);
    expect(report.read.join(' ')).not.toMatch(/thick/);
  });

  it('the Arduino\'s copper logo outside the outline is left off and counted', () => {
    const { report } = buildDevice(gerberSetDesign(unpack(bytes('boards/gerber-sets/arduino-uno.zip'), 'u')!, 'u'), demoDevice());
    expect(report.skipped.join(' ')).toMatch(/outside the board outline: \d+ shapes/);
  });

  it('a drill file with no stated number format says how it was read', () => {
    const d = gerberSetDesign(unpack(bytes('boards/gerber-sets/bus-pirate.zip'), 'b')!, 'b');
    expect(d.guessed.join(' ')).toMatch(/without a decimal point.*2\.4 inch/);
  });
});

describe('Eagle boards against KiCad\'s own Eagle importer', () => {
  it.each(['esp32-thing', 'ESP32_Thing_Plus'])('%s: outline, layers and every pad where KiCad puts them', (name) => {
    const e = eagleDesign(readFileSync(fx(`boards/eagle/${name}.brd`), 'utf8'));
    const k = kicadDesign(textOf(gunzipSync(bytes(`boards/eagle/${name}.kicad-import.kicad_pcb.gz`))));
    for (const c of ['x0', 'y0', 'x1', 'y1'] as const) expect(e.outline![c]).toBeCloseTo(k.outline![c], 4);
    expect(e.copperLayers).toBe(k.copperLayers);
    const ep = e.art.pads, kp = k.art.pads;
    expect(Math.abs(ep.length - kp.length) / 6).toBeLessThanOrEqual(2);
    for (let i = 0; i < ep.length; i += 6) {
      let best = Infinity;
      for (let j = 0; j < kp.length; j += 6) best = Math.min(best, Math.hypot(ep[i] - kp[j], ep[i + 1] - kp[j + 1]));
      expect(best, `pad at ${ep[i]}, ${ep[i + 1]}`).toBeLessThan(0.001);
    }
    expect(e.art.vias.length).toBe(k.art.vias.length);
  });
  it('sizes a part by its body drawing and its pads together', () => {
    // SparkFun's RedBoard power jack draws on tDocu only the end that hangs off the board; its pads are on the board.
    const brd = `<?xml version="1.0"?><eagle version="9.6.2"><drawing><board><plain>
      <wire x1="0" y1="0" x2="30" y2="0" width="0" layer="20"/><wire x1="30" y1="0" x2="30" y2="20" width="0" layer="20"/>
      <wire x1="30" y1="20" x2="0" y2="20" width="0" layer="20"/><wire x1="0" y1="20" x2="0" y2="0" width="0" layer="20"/></plain>
      <libraries><library name="L"><packages><package name="JACK">
      <wire x1="-5" y1="4.5" x2="-5" y2="-4.5" width="0.2" layer="51"/><wire x1="-5" y1="4.5" x2="-3.5" y2="4.5" width="0.2" layer="51"/>
      <smd name="VIN" x="0" y="5.7" dx="2" dy="2.4" layer="1"/><smd name="GND" x="0" y="-5.7" dx="2" dy="2.4" layer="1"/>
      </package></packages></library></libraries>
      <elements><element name="J3" library="L" package="JACK" value="POWER_JACK" x="10" y="10"/></elements><signals></signals></board></drawing></eagle>`;
    const [j3] = eagleDesign(brd).parts;
    expect(j3.sizeFrom).toBe('package outline');
    for (const [k, v] of Object.entries({ x0: 5, y0: 3.1, x1: 11, y1: 16.9 })) expect(j3.box[k as keyof typeof j3.box], k).toBeCloseTo(v, 9);
  });
  it('reads the rotation attribute', () => {
    expect(eagleRot('MR90')).toEqual({ deg: 90, mirror: true, spin: false });
    expect(eagleRot('R270')).toEqual({ deg: 270, mirror: false, spin: false });
    expect(eagleRot(undefined)).toEqual({ deg: 0, mirror: false, spin: false });
  });
  it('the ESP32 Thing\'s antenna becomes the bench patch, and its pours are said to be drawn as outlines', () => {
    const { device, report } = buildDevice(eagleDesign(readFileSync(fx('boards/eagle/esp32-thing.brd'), 'utf8')), demoDevice());
    expect(device.hasAntenna).toBe(true);
    expect(report.guessed.join(' ')).toMatch(/outline, not its fill/);
  });
});

describe('Eagle curved outline wires', () => {
  const box = (pts: Array<[number, number]>) => pts.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
  it('a round board of two half-circle wires spans its full circle', () => {
    const b = box([...arcThrough(0, 0, 10, 0, 180), ...arcThrough(10, 0, 0, 0, 180)]);
    [-0, -5, 10, 5].forEach((v, i) => expect(b[i]).toBeCloseTo(v, 1));
  });
  it('a quarter turn counterclockwise keeps its radius about the right center', () => {
    for (const [x, y] of arcThrough(10, 0, 0, 10, 90)) expect(Math.hypot(x, y)).toBeCloseTo(10, 6);
    for (const [x, y] of arcThrough(0, 10, 10, 0, -90)) expect(Math.hypot(x, y)).toBeCloseTo(10, 6);
  });
});

describe('Gerber reader', () => {
  const head = '%FSLAX26Y26*%\n%MOMM*%\n%ADD10C,0.2*%\n%ADD11R,1X0.5*%\n';
  it('draws strokes, flashes and regions in mm', () => {
    const g = readGerber(`${head}D10*\nX0Y0D02*\nX10000000Y0D01*\nD11*\nX5000000Y5000000D03*\nG36*\nX0Y0D02*\nX1000000Y0D01*\nX1000000Y1000000D01*\nX0Y0D01*\nG37*\nM02*\n`);
    expect(g.strokes).toEqual([0, 0, 10, 0, 0.2]);
    expect(g.flashes).toEqual([5, 5, 1, 0.5, 0]);
    expect(g.regions).toHaveLength(1);
  });
  it('reads G74 quarter arcs, whose I and J carry no sign', () => {
    // A quarter circle of radius 1 from (1,0) to (0,1) about the origin, counterclockwise.
    const g = readGerber(`${head}D10*\nG74*\nX1000000Y0D02*\nG03X0Y1000000I1000000J0D01*\nM02*\n`);
    const s = g.strokes;
    for (let i = 0; i < s.length; i += 5) expect(Math.hypot(s[i + 2], s[i + 3])).toBeCloseTo(1, 6);
    expect(s[s.length - 3]).toBeCloseTo(0, 9);
    expect(s[s.length - 2]).toBeCloseTo(1, 9);
  });
  it('repeats a step-and-repeat block and reads past %OF', () => {
    const g = readGerber(`%FSLAX26Y26*%\n%MOMM*%\n%OFA0B0*%\n%ADD10C,0.2*%\n%SRX2Y3I5J5*%\nD10*\nX0Y0D03*\n%SR*%\nM02*\n`);
    expect(g.flashes.length / 5).toBe(6);
    expect(g.passedOver.size).toBe(0);
  });
  it('implied decimals with leading zeros left off (FSLA) and trailing zeros left off (FST)', () => {
    expect(readGerber('%FSLAX24Y24*%\n%MOIN*%\n%ADD10C,0.01*%\nD10*\nX10000Y5000D03*\n').flashes.slice(0, 2)).toEqual([25.4, 12.7]);
    expect(readGerber('%FSTAX24Y24*%\n%MOIN*%\n%ADD10C,0.01*%\nD10*\nX01Y005D03*\n').flashes.slice(0, 2)).toEqual([25.4, 12.7]);
  });
  it('reads a 6 MB layer in linear time', () => {
    const body = Array.from({ length: 300_000 }, (_, i) => `X${i * 10}Y${(i % 1000) * 10}D01*`).join('\n');
    const t0 = performance.now();
    const g = readGerber(`${head}D10*\nX0Y0D02*\n${body}\nM02*\n`);
    expect(g.strokes.length / 5).toBe(300_000);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
  it('caps hostile step-and-repeat and macro outlines, and survives a bad macro variable', () => {
    const big = readGerber(`${head}%SRX3000Y3000I1J1*%\nD10*\nX0Y0D03*\nX1Y1D03*\n%SR*%\nM02*\n`);
    expect(big.flashes.length / 5).toBe(2);
    expect([...big.passedOver.keys()].join()).toMatch(/step-and-repeat of 3000 x 3000/);
    const poly = readGerber('%FSLAX26Y26*%\n%MOMM*%\n%AMP*\n4,1,30000000,0,0,1,1,0*%\n%ADD11P*%\n%AMQ*\n1,1,$A,0,0*%\n%ADD12Q*%\nD11*\nX0Y0D03*\n');
    expect(poly.flashes.length / 5).toBe(1);
  });
  it('says when units and number format were assumed', () => {
    expect(readGerber('%ADD10C,0.01*%\nD10*\nX0Y0D02*\nX20000Y10000D01*\n').assumed).toEqual(['units not stated, read as inches', 'number format not stated, read as 2.4 with leading zeros left off']);
    expect(readGerber(`${head}D10*\nX0Y0D03*\n`).assumed).toEqual([]);
  });
  it('sizes a macro flash from its primitives', () => {
    const g = readGerber('%FSLAX26Y26*%\n%MOMM*%\n%AMOC8*\n5,1,8,0,0,1.08239X$1,22.5*%\n%ADD10OC8,2*%\nD10*\nX0Y0D03*\n');
    expect(g.flashes[2]).toBeCloseTo(2 * 1.08239, 4);
  });
});

describe('drill reader', () => {
  it('reads decimal, LZ and TZ coordinates and plating', () => {
    expect(readDrill('M48\nMETRIC\nT1C0.3\n%\nT1\nX1.5Y-2.0\nM30\n', 'a.drl').holes).toEqual([1.5, -2, 0.3, 1]);
    // INCH,LZ 2.4: leading zeros kept, trailing left off, so 0125 is 01.25 in.
    expect(readDrill('M48\nINCH,LZ\nT1C0.0280\n%\nT01\nX0125Y025\n', 'b.txt').holes.slice(0, 2).map((v) => +v.toFixed(4))).toEqual([31.75, 63.5]);
    // INCH,TZ: trailing zeros kept, so 7536 is 0.7536 in.
    expect(readDrill('M48\nINCH,TZ\nT1C0.02\n%\nT01\nX7536Y4995\n', 'c.drd').holes.slice(0, 2).map((v) => +v.toFixed(4))).toEqual([19.1414, 12.6873]);
    expect(readDrill('M48\n; #@! TA.AperFunction,NonPlated,NPTH,ComponentDrill\nMETRIC\nT1C3.2\n%\nT1\nX0Y0\n', 'd.drl').holes[3]).toBe(0);
    expect(readDrill('M48\nMETRIC\nT1C3.2\n%\nT1\nX0Y0\n', 'board-NPTH.drl').holes[3]).toBe(0);
  });
});

describe('repeats and gaps', () => {
  it('Excellon R repeats the last hole', () => {
    expect(readDrill('M48\nMETRIC\nT1C1.0\n%\nT1\nX1.0Y1.0\nR3X2.0\nM30\n', 'a.drl').holes.filter((_, i) => i % 4 === 0)).toEqual([1, 3, 5, 7]);
  });
  it('a flash with an aperture never defined is counted as left out', () => {
    const g = readGerber('%FSLAX26Y26*%\n%MOMM*%\nD99*\nX0Y0D03*\n');
    expect([...g.passedOver.keys()]).toEqual(['aperture D99 used but never defined (its flashes left out)']);
  });
  it('a position list with no side column says every part was put on top', () => {
    expect(readPositions('Ref,PosX,PosY,Rot\nU1,1,2,0\n', 'p.csv').assumed.join()).toMatch(/no side column/);
  });
});

describe('limits against hostile or broken files', () => {
  const head = '%FSLAX26Y26*%\n%MOMM*%\n%ADD10C,0.2*%\n';
  it('a step-and-repeat block that would add millions of shapes is drawn once', () => {
    const body = Array.from({ length: 50_000 }, (_, i) => `X${i}Y0D01*`).join('\n');
    const g = readGerber(`${head}%SRX20Y20I1J1*%\nD10*\nX0Y0D02*\n${body}\n%SR*%\nM02*\n`);
    expect(g.strokes.length / 5).toBe(50_000);
    expect([...g.passedOver.keys()].join()).toMatch(/step-and-repeat adding/);
  });
  it('a layer with no * reads in linear time', () => {
    const t0 = performance.now();
    readGerber('X1%%'.repeat(1_500_000));
    expect(performance.now() - t0).toBeLessThan(3000);
  });
  it('a drill file stops at 200k holes and says so', () => {
    const r = readDrill(`M48\nMETRIC\nT1C0.3\n%\nT1\nX0.0Y0.0\n${'R9999X0.001\n'.repeat(30)}M30\n`, 'big.drl');
    expect(r.holes.length / 4).toBe(200_000);
    expect(r.assumed.join()).toMatch(/more than 200000 holes/);
  });
  it('a position header "Ref X Y" keeps Ref as the designator', () => {
    expect(readPositions('Ref X Y Rot Side\nU1 1 2 0 top\nU2 3 4 90 bottom\n', 'p.txt').placements.map((p) => [p.ref, p.x, p.y])).toEqual([['U1', 1, 2], ['U2', 3, 4]]);
  });
  it('an inch mark inside a name is no quote', () => {
    const [p] = readPositions('Designator Footprint Mid X Mid Y TB Rotation Comment\nJ1 HDR_0.1" 10mm 20mm T 0 HDR1X2\n', 'pp.txt').placements;
    expect([p.ref, p.pkg, p.x, p.y]).toEqual(['J1', 'HDR_0.1"', 10, 20]);
  });
});

describe('layer names from KiCad, Altium, Eagle, OrCAD and gEDA', () => {
  it.each([
    ['board-F_Cu.gbr', 'top'], ['board-F.Cu.gtl', 'top'], ['board.GTL', 'top'], ['board.cmp', 'top'], ['board.top', 'top'], ['copper_top.gbr', 'top'], ['board.toplayer.ger', 'top'], ['board.top.gbr', 'top'],
    ['board-B_Cu.gbr', 'bottom'], ['board.gbl', 'bottom'], ['board.sol', 'bottom'], ['board.BOT', 'bottom'], ['copper_bottom.gbr', 'bottom'], ['board.bottomlayer.ger', 'bottom'],
    ['board-In1_Cu.gbr', 'inner'], ['board.g2', 'inner'], ['board.LY2', 'inner'], ['board.internalplane1.ger', 'inner'],
    ['board-Edge_Cuts.gbr', 'outline'], ['board.gko', 'outline'], ['board.gm1', 'outline'], ['board.GML', 'outline'], ['board.DIM', 'outline'], ['profile.gbr', 'outline'], ['board.boardoutline.ger', 'outline'],
    ['board.drl', 'drill'], ['board-NPTH.drl', 'drill'], ['board.xln', 'drill'], ['board.drills.xln', 'drill'],
    ['board-top-pos.csv', 'positions'], ['board.mnt', 'positions'], ['Pick Place for board.txt', 'positions'], ['CPL-board.csv', 'positions'],
    ['board-F_Courtyard.gbr', 'courtyard-top'], ['board-B_Courtyard.gbr', 'courtyard-bottom'],
    ['board-F_Mask.gbr', 'mask-top'], ['board.gto', 'silk-top'], ['board.topsilk.gbr', 'silk-top'], ['board.bottommask.gbr', 'other'], ['board-job.gbrjob', 'job'],
  ])('%s is %s', (name, role) => expect(roleFromName(name)).toBe(role));
});

describe('pick-and-place lists', () => {
  it('KiCad CSV (no unit said: read as mm, and said so)', () => {
    const r = readPositions('Ref,Val,Package,PosX,PosY,Rot,Side\n"U1","ESP32","QFN-32_5x5mm",10.5,-20.25,90,top\n"C1","1u","C_0402",1,2,0,bottom\n', 'b-pos.csv');
    expect(r.placements[0]).toEqual({ ref: 'U1', value: 'ESP32', pkg: 'QFN-32_5x5mm', x: 10.5, y: -20.25, rotDeg: 90, bottom: false });
    expect(r.placements[1].bottom).toBe(true);
    expect(r.assumed.join(' ')).toMatch(/read as mm/);
  });
  it('JLCPCB CPL with mm suffixes', () => {
    const r = readPositions('Designator,Mid X,Mid Y,Layer,Rotation\nU2,12.7mm,3.5mm,Top,180\n', 'CPL.csv');
    expect(r.placements[0]).toMatchObject({ ref: 'U2', x: 12.7, y: 3.5, rotDeg: 180, bottom: false });
    expect(r.assumed).toEqual([]);
  });
  it.each([
    ['plain', 'Designator Footprint Mid X Mid Y Ref X Ref Y Pad X Pad Y TB Rotation Comment\nU1 SOIC8 10.00mm 20.00mm 9.00mm 19.00mm 8.00mm 18.00mm B 90.00 LM358\n'],
    ['quoted', '"Designator" "Footprint" "Mid X" "Mid Y" "Ref X" "Ref Y" "Pad X" "Pad Y" "TB" "Rotation" "Comment"\n"U1" "SOIC8" "10.00mm" "20.00mm" "9.00mm" "19.00mm" "8.00mm" "18.00mm" "B" "90.00" "LM358"\n'],
  ])('Altium legacy space-aligned Pick Place (%s)', (_, t) => {
    const [p] = readPositions(t, 'Pick Place for board.txt').placements;
    expect([p.ref, p.pkg, p.value, p.x, p.y, p.rotDeg, p.bottom]).toEqual(['U1', 'SOIC8', 'LM358', 10, 20, 90, true]);
  });
  it('Altium Pick Place in mils', () => {
    const t = 'Altium Designer Pick and Place Locations\nUnits used:     mils\n\n"Designator","Comment","Layer","Footprint","Center-X(mil)","Center-Y(mil)","Rotation","Description"\n"U3","LM1117","BottomLayer","SOT-223","1000","500","270",""\n';
    expect(readPositions(t, 'Pick Place for x.txt').placements[0]).toMatchObject({ ref: 'U3', x: 25.4, y: 12.7, rotDeg: 270, bottom: true });
  });
  it('KiCad .pos text and Eagle .mnb', () => {
    const pos = '### Footprint positions\n## Unit = mm, Angle = deg.\n# Ref     Val       Package                PosX       PosY       Rot  Side\nU1        STM32     LQFP-48_7x7mm_P0.5mm   100.0000   -50.0000   0.0000  top\n';
    expect(readPositions(pos, 'x-top.pos').placements[0]).toMatchObject({ ref: 'U1', x: 100, y: -50, pkg: 'LQFP-48_7x7mm_P0.5mm' });
    expect(readPositions('IC1 10.16 20.32 90 ATMEGA TQFP32\n', 'x.mnb').placements[0]).toMatchObject({ ref: 'IC1', x: 10.16, y: 20.32, rotDeg: 90, bottom: true, pkg: 'TQFP32' });
  });
});

describe('package sizes from names (guesses, labeled as such)', () => {
  it.each([
    ['QFN-32-1EP_5x5mm_P0.5mm', [5, 5]], ['LQFP-48_7x7mm_P0.5mm', [7, 7]], ['SOIC-8_3.9x4.9mm_P1.27mm', [3.9, 4.9]],
    ['PinHeader_1x04_P2.54mm_Vertical', [10.16, 2.54]], ['R_0603_1608Metric', [1.6, 0.8]], ['C_0402', [1.0, 0.5]], ['SOT-23-5', [2.9, 2.4]],
    ['SOT-223-3_TabPin2', [6.5, 7.0]], ['TSSOP-20', [6.9, 6.4]], ['DIP-8', [10.56, 9.12]], ['MSOP-10', [2.9, 4.9]], ['ISO1050', null], ['SOIC-127', null], ['mystery', null],
  ] as const)('%s', (name, size) => {
    const s = packageSize(name);
    if (size === null) expect(s).toBeNull();
    else { expect(s![0]).toBeCloseTo(size[0], 2); expect(s![1]).toBeCloseTo(size[1], 2); }
  });
});

describe('mounting holes by name', () => {
  // KiCad's library and H refs; the BeagleBone Black's Allegro IPC-2581 names its four plated holes MTG1-4, MTGH200C125D_PL.
  it.each([['H1', '', 'MountingHole:MountingHole_3.2mm_M3'], ['MTG1', '', 'MTGH200C125D_PL'], ['MH2', '', 'HOLE125']])('%s %s', (ref, value, lib) => {
    expect(classify(ref, value, lib).kind).toBe('hole');
  });
  it('leaves an MTG-less part alone', () => expect(classify('U1', 'MTG', 'QFN-32').kind).not.toBe('hole'));
});

describe('XML attribute text', () => {
  it('keeps an out-of-range character reference as written', () => {
    const [t] = [...xmlTags('<Component refDes="R&#xFFFFFFF;1" part="A&amp;B"/>')];
    expect([t.attrs.refDes, t.attrs.part]).toEqual(['R&#xFFFFFFF;1', 'A&B']);
  });
});

describe('archives and ODB++ symbols', () => {
  it('stops a gzip bomb at the unpacking limit instead of inflating it', () => {
    // 64 MB of zeros packs to about 64 KB; with 1 MB left of the allowance it stops there, not after inflating it all.
    const bomb = gzipSync(new Uint8Array(64 * 1024 * 1024), { level: 9 });
    const budget = { bytes: 1024 * 1024 };
    expect(() => gunzipCapped(bomb, budget)).toThrow(/more than 400 MB/);
    expect(budget.bytes).toBeGreaterThan(-2 * 1024 * 1024);
  });
  it('unzips, untars and gunzips', () => {
    const zip = zipSync({ 'a/b.txt': strToU8('hi') });
    expect(textOf(unpack(zip, 'x.zip')!.get('a/b.txt')!)).toBe('hi');
    // A one-file ustar archive written by hand: header, then the 512-byte body block, then the end blocks.
    const tar = new Uint8Array(512 * 4);
    const put = (at: number, s: string) => { for (let i = 0; i < s.length; i++) tar[at + i] = s.charCodeAt(i); };
    put(0, 'job/matrix/matrix'); put(124, '00000000003 '); put(156, '0'); put(257, 'ustar');
    put(512, 'abc');
    expect(textOf(untar(tar).get('job/matrix/matrix')!)).toBe('abc');
    expect(textOf(unpack(gzipSync(tar), 'job.tgz')!.get('job/matrix/matrix')!)).toBe('abc');
  });
  it('reads standard symbol sizes in microns (MM jobs) and mils (INCH jobs)', () => {
    expect(symbolSize('r300', 1)).toEqual({ w: 0.3, h: 0.3, round: true });
    expect(symbolSize('rect600x1550xr150', 1)).toMatchObject({ w: 0.6, h: 1.55 });
    expect(symbolSize('r10', 25.4)!.w).toBeCloseTo(0.254, 6);
    expect(symbolSize('custom_logo', 1)).toBeNull();
  });
});

describe('the KiCad reader on the shared builder', () => {
  it('reads round courtyards (fp_circle) it used to miss', () => {
    const d = kicadOf('ecc83-pp');
    const u1 = d.parts.find((p) => p.ref === 'U1')!;
    expect(u1.sizeFrom).toBe('courtyard');
    // The ECC83 valve socket's courtyard is a circle about 21 mm across.
    expect(u1.box.x1 - u1.box.x0).toBeGreaterThan(20);
  });
  it('still gives notes for old callers, read lines first', () => {
    const { notes, report } = importKicad(readFileSync(fx('sensor.kicad_pcb'), 'utf8'), demoDevice());
    expect(notes[0]).toBe(report.read[0]);
  });
});

describe('opening files on the bench', () => {
  const file = (name: string, data: Uint8Array | string) => new File([typeof data === 'string' ? data : new Uint8Array(data)], name);
  const open = async (...files: File[]) => openFiles(files);
  const board = () => deviceStore.get().device as Device;

  it('loose fab files dropped together become one board with parts', async () => {
    const zip = unpack(bytes('boards/kicad-exports/interf_u-gerbers.zip'), 'z')!;
    const [r] = await open(...[...zip].map(([n, b]) => file(n, b)));
    expect(r.error).toBeUndefined();
    expect(r.opened!.replacesBoard).toBe(true);
    expect(board().board.lengthMm).toBeCloseTo(115.57, 2);
    expect(board().parts.length).toBe(9);
  });
  it('a zipped Gerber set dropped with its position list beside it gets the parts', async () => {
    const all = unpack(bytes('boards/kicad-exports/interf_u-gerbers.zip'), 'z')!;
    const pos = [...all].filter(([n]) => /pos/i.test(n));
    expect(pos.length).toBeGreaterThan(0);
    const zip = zipSync(Object.fromEntries([...all].filter(([n]) => !/pos/i.test(n))));
    const answers = await open(file('interf_u-gerbers.zip', zip), ...pos.map(([n, b]) => file(n.split('/').pop()!, b)));
    expect(answers).toHaveLength(1);
    expect(answers[0].error).toBeUndefined();
    expect(board().parts.length).toBe(9);
  });
  it('a position list beside a zip that has its own is named as not used, not read twice', async () => {
    const all = unpack(bytes('boards/kicad-exports/interf_u-gerbers.zip'), 'z')!;
    const [n, b] = [...all].find(([name]) => /pos/i.test(name))!;
    const answers = await open(file('interf_u-gerbers.zip', bytes('boards/kicad-exports/interf_u-gerbers.zip')), file(n.split('/').pop()!, b));
    expect(answers).toHaveLength(1);
    expect(board().parts.length).toBe(9);
    expect(answers[0].opened!.report.skipped.join()).toMatch(/not used, since interf_u-gerbers.zip has its own position list/);
  });
  it('a drill file on the board is not also reported missing', () => {
    const d = FORMATS['Gerber set']('interf_u');
    expect(d.read.join()).toMatch(/Holes: \d+ holes/);
    expect(d.skipped.join()).not.toMatch(/no drill file/);
  });
  it('a zip, a tgz, an IPC-2581 and an Eagle board each open', async () => {
    for (const [name, data, L] of [
      ['interf_u-gerbers.zip', bytes('boards/kicad-exports/interf_u-gerbers.zip'), 115.57],
      ['interf_u.tgz', gzipSync(bytes('boards/kicad-exports/interf_u-gerbers.zip')), 115.57], // a zip gzipped again opens too
      ['interf_u.xml', gunzipSync(bytes('boards/kicad-exports/interf_u.ipc2581.xml.gz')), 115.57],
      ['esp32-thing.brd', bytes('boards/eagle/esp32-thing.brd'), 25.4],
    ] as const) {
      const [r] = await open(file(name, data));
      expect(r.error, name).toBeUndefined();
      expect(board().board.lengthMm, name).toBeCloseTo(L, 2);
    }
  });
  it('closed formats get told what to export instead', async () => {
    const answers = await open(file('board.PcbDoc', 'x'), file('main.brd', '\u0000\u0001binary'), file('proj.epro', 'x'), file('old.brd', 'PCBNEW-BOARD Version 1'), file('case.step', 'ISO-10303-21;'));
    expect(answers[0].error).toMatch(/Altium.*IPC-2581/);
    expect(answers[1].error).toMatch(/Allegro.*IPC-2581 or ODB\+\+/);
    expect(answers[2].error).toMatch(/EasyEDA/);
    expect(answers[3].error).toMatch(/KiCad 4/);
    expect(answers[4].error).toMatch(/STL, glTF or 3MF/);
  });
  it('a position list alone says it needs its Gerbers', async () => {
    const [r] = await open(file('board-pos.csv', 'Ref,Val,Package,PosX,PosY,Rot,Side\n"U1","x","y",1,2,0,top\n'));
    expect(r.error).toMatch(/pick-and-place list.*Gerbers/);
  });
});
