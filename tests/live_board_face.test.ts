import { readFileSync } from 'node:fs';
import { gunzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { demoDevice } from '../src/live/device/device';
import { textOf, unpack } from '../src/live/device/formats/archive';
import { boardArt, buildDevice, registerBoardArt, PAD_SIDE, type BoardDesign } from '../src/live/device/formats/board_design';
import { FaceBuilder, grownOutline, INK_PAD_NUMBERS, InkBuilder, STROKE_NUMBERS, withHoles, type InkRun } from '../src/live/device/formats/board_ink';
import { eagleDesign } from '../src/live/device/formats/eagle';
import { readDrill } from '../src/live/device/formats/excellon_lite';
import { readGerber } from '../src/live/device/formats/gerber_lite';
import { gerberSetDesign, roleFromName } from '../src/live/device/formats/gerber_set';
import { ipc2581Design } from '../src/live/device/formats/ipc2581';
import { odbDesign } from '../src/live/device/formats/odb';
import { islandsOf } from '../src/live/device/formats/pour_islands';
import { kicadDesign } from '../src/live/device/kicad';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { outlineMeetsBox } from '../src/live/device/view_framing';

const fx = (p: string) => new URL(`./fixtures/live/${p}`, import.meta.url);
const bytes = (p: string) => new Uint8Array(readFileSync(fx(p)));

type Runs = InkRun<ArrayLike<number>>[];
/** Whether a layer has ink at a point: what its last shape there laid down. A drawing of its own, not the bench's. */
function inked(runs: Runs, x: number, y: number): boolean {
  const isIn = (q: ArrayLike<number>) => {
    let turns = 0;
    for (let i = 0, j = q.length - 2; i < q.length; j = i, i += 2) if (q[i + 1] > y !== q[j + 1] > y && x < q[i] + ((y - q[i + 1]) * (q[j] - q[i])) / (q[j + 1] - q[i + 1])) turns += q[j + 1] > q[i + 1] ? 1 : -1;
    return turns !== 0;
  };
  for (let r = runs.length - 1; r >= 0; r--) {
    const { clear, strokes: s, pads: p, polygons, inside } = runs[r];
    if (inside && !isIn(inside)) continue;
    const hit = () => {
      for (let i = 0; i < s.length; i += STROKE_NUMBERS) {
        const dx = s[i + 2] - s[i], dy = s[i + 3] - s[i + 1], t = Math.min(1, Math.max(0, ((x - s[i]) * dx + (y - s[i + 1]) * dy) / (dx * dx + dy * dy || 1)));
        if (Math.hypot(x - s[i] - t * dx, y - s[i + 1] - t * dy) <= s[i + 4] / 2) return true;
      }
      for (let i = 0; i < p.length; i += INK_PAD_NUMBERS) {
        const cos = Math.cos(p[i + 4]), sin = Math.sin(p[i + 4]), corner = p[i + 5], u = Math.abs((x - p[i]) * cos + (y - p[i + 1]) * sin) - p[i + 2] / 2 + corner, v = Math.abs((y - p[i + 1]) * cos - (x - p[i]) * sin) - p[i + 3] / 2 + corner;
        if (u <= corner && v <= corner && (u <= 0 || v <= 0 || Math.hypot(u, v) <= corner)) return true;
      }
      return polygons.some(isIn);
    };
    if (hit()) return !clear;
  }
  return false;
}

/** A read board's top layers as the bench draws them, from its corner. */
function layersOf(design: BoardDesign) {
  const { device, report } = buildDevice(design, demoDevice()), art = boardArt(device.art)!, face = art.face!;
  let copper: Runs | null = face.copper;
  if (!copper) {
    const drawn = new InkBuilder();
    for (const pour of art.pours) if (!pour.back) drawn.polygon([...pour.pts]);
    for (let i = 0; i < art.traces.length; i += 6) if (art.traces[i + 5] === 0) drawn.stroke(art.traces[i], art.traces[i + 1], art.traces[i + 2], art.traces[i + 3], art.traces[i + 4]);
    for (let i = 0; i < art.pads.length; i += 6) if (art.padSides?.[i / 6] !== PAD_SIDE.back) drawn.pad(art.pads[i], art.pads[i + 1], art.pads[i + 2], art.pads[i + 3], art.pads[i + 4], art.pads[i + 5] ? Infinity : face.padCornersMm?.[i / 6] ?? 0);
    for (let i = 0; i < art.vias.length; i += 4) drawn.pad(art.vias[i], art.vias[i + 1], art.vias[i + 2], art.vias[i + 2], 0, Infinity);
    copper = [...drawn.runs, ...(face.moreCopper ?? [])];
  }
  return { device, report, silk: face.silk as Runs | null, mask: face.maskOpenings as Runs | null, copper, holes: [{ clear: false, strokes: face.holes, pads: [], polygons: [] }] as Runs };
}

/** The share of points over the board where two drawings of a layer differ, and the share the first has ink at. */
function compare(a: Runs, b: Runs, lengthMm: number, widthMm: number) {
  let differ = 0, ink = 0;
  const across = 70;
  for (let i = 0; i < across; i++) for (let j = 0; j < across; j++) {
    // Off a regular grid, which could fall in step with a row of pads.
    const x = ((i + ((j * 0.618) % 1)) / across) * lengthMm, y = ((j + ((i * 0.618) % 1)) / across) * widthMm, first = inked(a, x, y);
    if (first) ink++;
    if (first !== inked(b, x, y)) differ++;
  }
  return { differ: differ / across ** 2, ink: ink / across ** 2 };
}

describe('one board, four files: the same silkscreen, mask, copper and holes', () => {
  const kicadOf = (b: string) => kicadDesign(readFileSync(fx(b === 'sensor' ? 'sensor.kicad_pcb' : `kicad/${b}.kicad_pcb`), 'utf8'));
  for (const board of ['StickHub', 'complex_hierarchy', 'ecc83-pp', 'interf_u', 'microwave', 'pic_programmer', 'sensor', 'sonde_xilinx']) it(board, () => {
    const own = layersOf(kicadOf(board)), { lengthMm, widthMm } = own.device.board;
    const files = {
      'ODB++': layersOf(odbDesign(unpack(bytes(`boards/kicad-exports/${board}-odb.zip`), board)!, board)),
      'IPC-2581': layersOf(ipc2581Design(textOf(gunzipSync(bytes(`boards/kicad-exports/${board}.ipc2581.xml.gz`))))),
      'Gerber set': layersOf(gerberSetDesign(unpack(bytes(`boards/kicad-exports/${board}-gerbers.zip`), board)!, board)),
    };
    // A .kicad_pcb keeps lettering, in ink or in copper, as words, drawn here with letters close to KiCad's; an export has KiCad's own.
    const most = { silk: 0.022, copper: 0.016, mask: 0.008, holes: 0.001 };
    for (const [format, read] of Object.entries(files)) for (const layer of ['silk', 'mask', 'copper', 'holes'] as const) {
      // KiCad's Gerber sets here were exported without their silkscreen and mask files.
      if (format === 'Gerber set' && (layer === 'silk' || layer === 'mask')) { expect(read[layer]).toBeNull(); continue; }
      // KiCad leaves a layer with nothing on it out of the other two.
      const { differ, ink } = compare(own[layer]!, read[layer] ?? [], lengthMm, widthMm);
      expect(differ, `${format} ${layer}, ${(100 * ink).toFixed(1)} % inked`).toBeLessThan(most[layer]);
    }
    for (const layer of ['silk', 'mask', 'copper'] as const) expect(compare(files['IPC-2581'][layer] ?? [], files['ODB++'][layer] ?? [], lengthMm, widthMm).differ, `IPC-2581 against ODB++, ${layer}`).toBeLessThan(0.008);
  });
});

describe('an Eagle board against the same board through KiCad', () => {
  const eagle = layersOf(eagleDesign(readFileSync(fx('boards/eagle/esp32-thing.brd'), 'utf8')));
  const kicad = layersOf(kicadDesign(textOf(gunzipSync(bytes('boards/real/sparkfun-esp32-thing.kicad_pcb.gz')))));
  const { lengthMm, widthMm } = eagle.device.board;
  it.each([['silk', 0.02], ['mask', 0.02], ['holes', 0.005]] as const)('%s', (layer, most) => {
    expect(compare(eagle[layer]!, kicad[layer]!, lengthMm, widthMm).differ).toBeLessThan(most);
  });
  it('works its pour out: clear of other signals, and no island round the antenna', () => {
    expect(compare(eagle.copper!, kicad.copper!, lengthMm, widthMm).differ).toBeLessThan(0.06);
    // Beside the antenna at the top of the board, where the file's pour outline runs and its fill must not.
    expect(inked(eagle.copper!, 22, widthMm - 4)).toBe(false);
  });
});

describe('Eagle pours beside each other', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => `<vertex x="${x}" y="${y}"/>`).join('');
  const pour = (corners: string, rank = 1) => `<polygon width="0.2" layer="1" isolate="0.3" orphans="yes" rank="${rank}">${corners}</polygon>`;
  const pad = (name: string, x: number, y: number) => `<element name="${name}" library="l" package="p" value="" x="${x}" y="${y}"/>`;
  const wire = (x1: number, y1: number, x2: number, y2: number) => `<wire x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" width="0.3" layer="1"/>`;
  const copperOf = (elements: string, signals: string) => {
    const board = `<?xml version="1.0"?><eagle version="9"><drawing><board><plain><wire x1="0" y1="0" x2="40" y2="0" width="0" layer="20"/><wire x1="40" y1="0" x2="40" y2="20" width="0" layer="20"/><wire x1="40" y1="20" x2="0" y2="20" width="0" layer="20"/><wire x1="0" y1="20" x2="0" y2="0" width="0" layer="20"/></plain><libraries><library name="l"><packages><package name="p"><smd name="1" x="0" y="0" dx="1" dy="1" layer="1"/></package></packages></library></libraries><elements>${elements}</elements><signals>${signals}</signals></board></drawing></eagle>`;
    return layersOf(eagleDesign(board)).copper!;
  };
  const GND = (more: string) => `<signal name="GND">${more}${pour(rect(2, 2, 20, 18))}</signal>`, VCC = (more: string, x0 = 20.8) => `<signal name="VCC">${more}${pour(rect(x0, 2, 38, 18))}</signal>`;
  it('one pour\'s clearances stop at its own outline', () => {
    // A ground wire runs from the ground pour into the other, which keeps off it there and nowhere else.
    const copper = copperOf('', GND(wire(10, 10, 25, 10)) + VCC(''));
    expect([[12, 10.3], [22.5, 10.3], [22.5, 11]].map(([x, y]) => inked(copper, x, y))).toEqual([true, false, true]);
  });
  it('pours of one signal that overlap are one', () => {
    const copper = copperOf('', `<signal name="GND">${pour(rect(2, 2, 20, 18))}${pour(rect(18, 2, 38, 18), 2)}</signal>`);
    expect([17.7, 18, 19, 20.2, 20.5].map((x) => inked(copper, x, 10))).toEqual([true, true, true, true, true]);
  });
  it('pours of two signals that overlap are kept apart', () => {
    const copper = copperOf('', GND('') + VCC('', 15));
    expect([14, 14.75, 15.5].map((x) => inked(copper, x, 10))).toEqual([true, false, true]);
  });
  it.each([['before', ['A', 'B']], ['after', ['B', 'A']]])('a pad\'s spokes don\'t bridge to a neighbor of another signal %s it in the file', (_, order) => {
    const at: Record<string, string> = { A: pad('A', 10, 10), B: pad('B', 11.3, 10) };
    const copper = copperOf(order.map((name) => at[name]).join(''), GND('<contactref element="A" pad="1"/>') + '<signal name="S"><contactref element="B" pad="1"/></signal>');
    expect([[10, 10.6], [10.65, 10]].map(([x, y]) => inked(copper, x, y))).toEqual([true, false]);
  });
  it('a pad outside the pour gets no spokes', () => {
    const copper = copperOf(pad('A', 21.2, 10), GND('<contactref element="A" pad="1"/>'));
    expect([[21.2, 10], [21.2, 10.65]].map(([x, y]) => inked(copper, x, y))).toEqual([true, false]);
  });
});

describe('IPC-2581 layers and shapes', () => {
  const file = (dictionary: string, features: string) => `<?xml version="1.0"?><IPC-2581><Content>${dictionary}</Content><Ecad><CadHeader units="MILLIMETER"/><CadData><Layer name="T" layerFunction="CONDUCTOR" side="TOP"/><Layer name="B" layerFunction="CONDUCTOR" side="BOTTOM"/><Layer name="S" layerFunction="SILKSCREEN" side="TOP"/><Step><Profile><Polygon><PolyBegin x="0" y="0"/><PolyStepSegment x="20" y="0"/><PolyStepSegment x="20" y="20"/><PolyStepSegment x="0" y="20"/></Polygon></Profile>${features}</Step></CadData></Ecad></IPC-2581>`;
  it('a board with copper on its bottom only has a bare top', () => {
    const { copper } = layersOf(ipc2581Design(file('<DictionaryStandard units="MILLIMETER"><EntryStandard id="C"><Circle diameter="2"/></EntryStandard></DictionaryStandard>', '<LayerFeature layerRef="B"><Set><Pad><Location x="5" y="5"/><StandardPrimitiveRef id="C"/></Pad></Set></LayerFeature>')));
    expect(inked(copper!, 5, 5)).toBe(false);
  });
  it('a set of negative polarity cuts its layer', () => {
    const line = (width: number) => `<Line startX="2" startY="5" endX="8" endY="5"><LineDesc lineWidth="${width}"/></Line>`;
    const { copper } = layersOf(ipc2581Design(file('', `<LayerFeature layerRef="T"><Set polarity="POSITIVE">${line(2)}</Set><Set polarity="NEGATIVE">${line(0.4)}</Set></LayerFeature>`)));
    expect([[5, 5], [5, 5.6]].map(([x, y]) => inked(copper!, x, y))).toEqual([false, true]);
  });
  it('a pad shape used by itself, not in a pad, is drawn where its block puts it', () => {
    const { silk } = layersOf(ipc2581Design(file('<DictionaryStandard units="MILLIMETER"><EntryStandard id="C"><RectCenter width="4" height="1"/></EntryStandard></DictionaryStandard>',
      '<LayerFeature layerRef="T"><Set><Line startX="1" startY="1" endX="2" endY="1"><LineDesc lineWidth="0.2"/></Line></Set></LayerFeature><LayerFeature layerRef="S"><Set><Features><Xform rotation="90"/><Location x="5" y="5"/><StandardPrimitiveRef id="C"/></Features></Set></LayerFeature>')));
    expect([[5, 6.5], [6.5, 5]].map(([x, y]) => inked(silk!, x, y))).toEqual([true, false]);
    // A shape with no place of its own is left out and counted, not put at the file's origin.
    const adrift = ipc2581Design(file('<DictionaryStandard units="MILLIMETER"><EntryStandard id="C"><Circle diameter="2"/></EntryStandard></DictionaryStandard>', '<LayerFeature layerRef="S"><Set><GlobalFiducial><Location x="15" y="15"/><StandardPrimitiveRef id="C"/></GlobalFiducial></Set></LayerFeature>'));
    expect([adrift.art.face.silk!.runs.length, adrift.skipped.join()]).toEqual([0, expect.stringMatching(/1 shape by a name/)]);
  });
  it('a circle and a rectangle kept by name are drawn, hollow or filled', () => {
    const { silk } = layersOf(ipc2581Design(file('<DictionaryUser units="MILLIMETER"><EntryUser id="ring"><UserSpecial><Circle diameter="4"><LineDesc lineWidth="0.2"/><FillDesc fillProperty="HOLLOW"/></Circle></UserSpecial></EntryUser><EntryUser id="bar"><UserSpecial><RectCenter width="3" height="1"/></UserSpecial></EntryUser></DictionaryUser>',
      '<LayerFeature layerRef="T"><Set><Line startX="1" startY="1" endX="2" endY="1"><LineDesc lineWidth="0.2"/></Line></Set></LayerFeature><LayerFeature layerRef="S"><Set><Features><Location x="5" y="5"/><UserPrimitiveRef id="ring"/></Features><Features><Xform rotation="90"/><Location x="12" y="12"/><UserPrimitiveRef id="bar"/></Features></Set></LayerFeature>')));
    expect([[5, 5], [7, 5], [12, 13.3], [13.3, 12]].map(([x, y]) => inked(silk!, x, y))).toEqual([false, true, true, false]);
  });
});

describe('Gerber sets', () => {
  const layer = (x: number, fn = '') => new TextEncoder().encode(`${fn}%FSLAX36Y36*%\n%MOMM*%\n%ADD10C,1*%\nD10*\nX${x}000000Y5000000D03*\nM02*\n`);
  const outline = new TextEncoder().encode('%FSLAX36Y36*%\n%MOMM*%\n%ADD10C,0.1*%\nD10*\nX0Y0D02*\nX20000000Y0D01*\nX20000000Y10000000D01*\nX0Y10000000D01*\nX0Y0D01*\nM02*\n');
  it.each([['named apart', (board: string, name: string) => `${board}-${name}`], ['in folders', (board: string, name: string) => `${board}/${name}`]])('two boards in one zip, %s: the first one\'s silkscreen and mask only', (_, path) => {
    const files = new Map([[path('one', 'F_Cu.gbr'), layer(3)], [path('one', 'F_Silkscreen.gbr'), layer(4)], [path('one', 'F_Mask.gbr'), layer(3)], [path('one', 'Edge_Cuts.gbr'), outline],
      [path('two', 'F_Cu.gbr'), layer(13)], [path('two', 'F_Silkscreen.gbr'), layer(14)], [path('two', 'F_Mask.gbr'), layer(13)], [path('two', 'Edge_Cuts.gbr'), outline]]);
    const { silk, mask, report } = layersOf(gerberSetDesign(files, 'set'));
    expect([inked(silk!, 4, 5), inked(silk!, 14, 5), inked(mask!, 3, 5), inked(mask!, 13, 5)]).toEqual([true, false, true, false]);
    expect(report.skipped.join('\n')).toContain('another board');
  });
  it('two copper files of one board keep its silkscreen', () => {
    const { silk } = layersOf(gerberSetDesign(new Map([['top.gbr', layer(3)], ['top_copper_v2.gbr', layer(5)], ['top_silk.gbr', layer(4)], ['outline.gbr', outline]]), 'set'));
    expect(inked(silk!, 4, 5)).toBe(true);
  });
  it('the bottom\'s mask and silkscreen are not taken for the top\'s', () => {
    expect(['solderstopmask_top.gbr', 'solderstopmask_bottom.gbr', 'stop_mask_bottom.gbr', 'laptop-mask-bottom.gbr', 'laptop_silk_bottom.gbr', 'robot-F_Mask.gbr'].map(roleFromName)).toEqual(['mask-top', 'other', 'other', 'other', 'other', 'mask-top']);
  });
  it('a paste mask is no solder mask', () => {
    expect(['pastemask_top.gbr', 'paste_mask_top.gbr', 'soldermask_top.gbr', 'board-F_Mask.gbr'].map(roleFromName)).toEqual(['other', 'other', 'mask-top', 'mask-top']);
  });
});

describe('files that ask for too much', () => {
  const quick = <T,>(read: () => T): T => { const from = performance.now(), out = read(); expect(performance.now() - from).toBeLessThan(5000); return out; };
  const named = (entries: string) => `<IPC-2581><Content><DictionaryUser units="MILLIMETER">${entries}</DictionaryUser></Content><Ecad><CadHeader units="MILLIMETER"/><CadData><Layer name="S" layerFunction="SILKSCREEN" side="TOP"/><Step/></CadData></Ecad></IPC-2581>`;
  it('IPC-2581 shapes that each use the one before twice, or themselves', () => {
    const twice = (id: string, of: string) => `<EntryUser id="${id}"><Features><UserPrimitiveRef id="${of}"/></Features><Features><UserPrimitiveRef id="${of}"/></Features></EntryUser>`;
    const doubling = quick(() => ipc2581Design(named(`<EntryUser id="s0"><Circle diameter="1"/></EntryUser>${Array.from({ length: 60 }, (_, k) => twice(`s${k + 1}`, `s${k}`)).join('')}`)));
    expect(doubling.skipped.join()).toMatch(/million/);
    quick(() => ipc2581Design(named(twice('a', 'a'))));
  });
  it('a Gerber macro of a thousand circles, flashed ten thousand times', () => {
    const flashes = Array.from({ length: 10_000 }, (_, k) => `X${k}Y0D03*`).join('\n');
    const { ink, passedOver } = quick(() => readGerber(`%FSLAX36Y36*%\n%MOMM*%\n%AMBig*${'1,1,1,0,0*'.repeat(1000)}%\n%ADD10Big*%\nD10*\n${flashes}\nM02*\n`));
    expect(ink.runs[0].pads.length / INK_PAD_NUMBERS).toBeLessThanOrEqual(1_000_000);
    expect([...passedOver.keys()].join()).toMatch(/million/);
  });
  it('a cut-out of a hundred thousand corners', () => {
    const hole = Array.from({ length: 100_000 }, (_, k) => [Math.cos(k / 15915), Math.sin(k / 15915)]).flat();
    expect(withHoles([-3, -3, 3, -3, 3, 3, -3, 3], [hole]).length).toBe(8 + 2 + hole.length + 2 + 2);
  });
  const eagle = (elements: string, signals: string, packages = '') => `<?xml version="1.0"?><eagle version="9"><drawing><board><plain><wire x1="0" y1="0" x2="100" y2="0" width="0" layer="20"/><wire x1="100" y1="0" x2="100" y2="100" width="0" layer="20"/><wire x1="100" y1="100" x2="0" y2="0" width="0" layer="20"/></plain><libraries><library name="l"><packages>${packages}</packages></library></libraries><elements>${elements}</elements><signals>${signals}</signals></board></drawing></eagle>`;
  const signal = (k: number, corners: number[][]) => `<signal name="N${k}"><polygon width="0.2" layer="1">${corners.map(([x, y]) => `<vertex x="${x}" y="${y}"/>`).join('')}</polygon></signal>`;
  const odb = (features: string, more: Record<string, string> = {}, layers = '') => odbDesign(new Map(Object.entries({
    'matrix/matrix': `${layers}LAYER {\nROW=900\nCONTEXT=BOARD\nTYPE=SIGNAL\nNAME=TOP\n}\n`, 'misc/info': 'UNITS=MM\n', 'steps/pcb/profile': 'UNITS=MM\nS P 0\nOB 0 0 I\nOS 20 0\nOS 20 20\nOE\nSE\n', 'steps/pcb/layers/top/features': `UNITS=MM\n${features}`, ...more,
  }).map(([path, words]) => [path, new TextEncoder().encode(words)])), 'job');
  const surfaces = (count: number) => `UNITS=MM\n${'S P 0\nOB 0 0 I\nOS 1 0\nOS 1 1\nOE\nSE\n'.repeat(count)}`;
  it('ODB++ text with no quote, symbols past the budget, and one layer listed over and over', () => {
    expect(quick(() => odb(`T 0 0 f P 0${' '.repeat(50_000)}x\n`)).skipped.join()).toMatch(/text in a form not known/);
    expect(odb("T 1 1 standard P 0  1.5 1.5  0.5 'IT''S' 1\n").art.face.copper!.runs[0].strokes.length).toBeGreaterThan(20);
    expect(quick(() => odb(`$0 big\n${'P 0 0 0 P 0 0\n'.repeat(100_000)}`, { 'symbols/big/features': surfaces(100_000) })).skipped.join()).toMatch(/million/);
    const silk = (name: string, row: number) => `LAYER {\nROW=${row}\nCONTEXT=BOARD\nTYPE=SILK_SCREEN\nNAME=${name}\n}\n`;
    const again = quick(() => odb('', { 'steps/pcb/layers/silk/features': surfaces(1000) }, Array.from({ length: 300 }, (_, k) => silk('SILK', k)).join('')));
    expect(again.art.face.silk!.runs.reduce((sum, run) => sum + run.polygons.length, 0)).toBe(1000);
    expect(odb('', { 'steps/pcb/layers/a/features': surfaces(200_000), 'steps/pcb/layers/b/features': surfaces(200_000) }, silk('A', 1) + silk('B', 2)).skipped.join()).toMatch(/layers past a million/);
  });
  it('Eagle parts of thousands of pads and texts, and thousands of pours that look at them all', () => {
    const parts = (count: number, inside: string) => eagle(Array.from({ length: count }, (_, k) => `<element name="U${k}" library="l" package="p" value="" x="5" y="5"/>`).join(''), '', `<package name="p">${inside}</package>`);
    expect(quick(() => eagleDesign(parts(6000, '<text x="0" y="0" size="1" layer="21">&gt;VALUE</text>'.repeat(6000)))).skipped.join()).toMatch(/half a million/);
    const vias = '<via x="90" y="90" drill="0.3"/>'.repeat(50_000);
    expect(quick(() => eagleDesign(eagle('', `<signal name="V">${vias}</signal>${Array.from({ length: 3000 }, (_, k) => signal(k, [[1, 1], [2, 1], [1, 2]])).join('')}`))).skipped.join()).toMatch(/some of the pours/);
  });
  it('small parts, pads and holes by the thousand at one spot', () => {
    const parts = (count: number, pads: number) => eagle(Array.from({ length: count }, (_, k) => `<element name="R${k}" library="l" package="p" value="1k" x="5" y="5"/>`).join(''), '', `<package name="p">${Array.from({ length: pads }, (_, k) => `<smd name="${k}" x="${k % 5}" y="${Math.floor(k / 5)}" dx="0.4" dy="0.4" layer="1"/>`).join('')}</package>`);
    quick(() => buildDevice(eagleDesign(parts(3000, 10)), demoDevice()));
    quick(() => buildDevice(eagleDesign(parts(1000, 1000)), demoDevice()));
    quick(() => buildDevice(odb('', { 'steps/pcb/layers/drill/features': `UNITS=MM\n$0 r1000\n${'P 5 5 0 P 0 0\n'.repeat(100_000)}` }, 'LAYER {\nROW=1000\nCONTEXT=BOARD\nTYPE=DRILL\nNAME=DRILL\n}\n'), demoDevice()));
  });
  it('KiCad properties by the thousand on a board of thousands of parts', () => {
    const many = Array.from({ length: 10_000 }, (_, k) => k);
    quick(() => kicadDesign(`(kicad_pcb (version 20240108) (general (thickness 1.6)) ${many.map((k) => `(property "P${k}" "x")`).join('')} (gr_rect (start 0 0) (end 40 20) (stroke (width 0.1)) (fill none) (layer "Edge.Cuts")) ${many.map((k) => `(footprint "R:R" (layer "F.Cu") (at 5 5) (property "Reference" "R${k}"))`).join('')})`));
  });
  it('a large pour among hundreds of small shapes still loses its island', () => {
    const ring = [[40, 40], [60, 40], [60, 60], [40, 60], [40, 40]], small = Array.from({ length: 600 }, (_, k) => { const x = 3 + 3 * (k % 30), y = 3 + 1.5 * Math.floor(k / 30); return signal(k, [[x, y], [x + 0.5, y], [x, y + 0.5]]); }).join('');
    const wires = ring.slice(1).map(([x, y], k) => `<wire x1="${ring[k][0]}" y1="${ring[k][1]}" x2="${x}" y2="${y}" width="0.3" layer="1"/>`).join('');
    const design = quick(() => eagleDesign(eagle('', `<signal name="R">${wires}</signal><signal name="GND"><via x="80" y="60" drill="0.3"/><polygon width="0.2" layer="1" rank="6"><vertex x="1" y="1"/><vertex x="99" y="1"/><vertex x="99" y="99"/><vertex x="1" y="99"/></polygon></signal>${small}`)));
    expect([[55, 45], [70, 45]].map(([x, y]) => inked(design.art.face.copper!.runs, x, y))).toEqual([false, true]);
    expect(design.skipped.join()).not.toMatch(/Islands/);
  });
  it('ODB++ symbols that are each made of all the others', () => {
    const names = Array.from({ length: 40 }, (_, k) => `own${k}`), uses = `UNITS=MM\n${names.map((name, k) => `$${k} ${name}`).join('\n')}\n${names.map((_, k) => `P 0 0 ${k} P 0 0`).join('\n')}\n`;
    const files = new Map(Object.entries({
      'matrix/matrix': 'LAYER {\nROW=1\nCONTEXT=BOARD\nTYPE=SIGNAL\nNAME=TOP\n}\n', 'misc/info': 'UNITS=MM\n', 'steps/pcb/profile': 'UNITS=MM\nS P 0\nOB 0 0 I\nOS 20 0\nOS 20 20\nOE\nSE\n', 'steps/pcb/layers/top/features': uses,
      ...Object.fromEntries(names.map((name) => [`symbols/${name}/features`, uses])),
    }).map(([path, words]) => [path, new TextEncoder().encode(words)]));
    expect(quick(() => odbDesign(files, 'job')).skipped.join()).toMatch(/symbol own0/);
  });
  it('Eagle pours by the thousand, apart or on top of each other', () => {
    const apart = quick(() => eagleDesign(eagle('', Array.from({ length: 2000 }, (_, k) => { const x = 2 * (k % 45), y = 2 * Math.floor(k / 45); return signal(k, [[x, y], [x + 1, y], [x, y + 1]]); }).join(''))));
    // Each is drawn by itself: no cuts for pours nowhere near it.
    expect(apart.art.face.copper!.runs.filter((run) => !run.clear).length).toBe(2000);
    expect(apart.art.face.copper!.runs.filter((run) => run.clear).reduce((sum, run) => sum + run.polygons.length, 0)).toBe(0);
    const stacked = (count: number) => quick(() => eagleDesign(eagle('', Array.from({ length: count }, (_, k) => signal(k, [[1, 1], [99, 1], [99, 99], [1, 99]])).join(''))));
    expect(stacked(150).skipped.join()).not.toMatch(/million/);
    expect(stacked(2000).skipped.join()).toMatch(/some of the pours/);
  });
  it('a pour with a corner nowhere is left out, and the board saves and opens', () => {
    const { device } = buildDevice(eagleDesign(eagle('', signal(1, [[1, 1], [50, 1], [50, 50]]) + '<signal name="BAD"><polygon width="0.2" layer="1"><vertex x="1" y="1"/><vertex y="20"/><vertex x="9" y="9"/><vertex x="5" y="1"/></polygon></signal>')), demoDevice());
    expect(() => sceneFromJson(sceneToJson(device))).not.toThrow();
  });
  it('a value printed many times over is cut short, and said to be', () => {
    const long = 'A'.repeat(4000), kicad = (items: string) => `(kicad_pcb (version 20240108) (general (thickness 1.6)) (property "A" "${long}") (gr_rect (start 0 0) (end 40 20) (stroke (width 0.1)) (fill none) (layer "Edge.Cuts")) ${items})`;
    const once = (words: string) => `(gr_text "${words}" (at 20 10) (layer "F.SilkS"))`;
    for (const items of [once('${A}'.repeat(1000)), once('${A}').repeat(1000), once('B'.repeat(100_001))]) expect(quick(() => kicadDesign(kicad(items))).skipped.join()).toMatch(/Lettering: more on this board/);
    expect(kicadDesign(kicad(once('${A}'))).skipped.join()).not.toMatch(/Lettering/);
    const element = (k: number) => `<element name="U${k}" library="l" package="p" value="${long}" x="5" y="5"/>`;
    expect(quick(() => eagleDesign(eagle(element(1) + element(2), '', `<package name="p">${'<text x="0" y="0" size="1" layer="21">&gt;VALUE</text>'.repeat(1000)}</package>`))).skipped.join()).toMatch(/lettering past 100,000/);
  });
  it('a wide pen, and many pours on one board', () => {
    const fill = new InkBuilder(), own = new InkBuilder();
    fill.polygon([0, 0, 100, 0, 100, 100, 0, 100]);
    own.pad(50, 50, 1, 1, 0, Infinity);
    expect(quick(() => islandsOf(fill.runs, own.runs, [0, 0, 100, 100], 10))).toEqual([]);
    const looked = { cells: 0 }, boards = quick(() => Array.from({ length: 200 }, () => islandsOf(fill.runs, own.runs, [0, 0, 100, 100], 1, looked)));
    expect(boards[boards.length - 1]).toBeNull();
  });
});

describe('KiCad lettering and pads', () => {
  const board = (items: string) => `(kicad_pcb (version 20240108) (general (thickness 1.6)) (title_block (title "Beacon") (rev "C2")) (property "BATCH" "77") (gr_rect (start 0 0) (end 40 20) (stroke (width 0.1)) (fill none) (layer "Edge.Cuts")) (segment (start 35 18) (end 38 18) (width 0.3) (layer "F.Cu") (net 0)) ${items})`;
  const silkOf = (items: string) => layersOf(kicadDesign(board(items))).silk!;
  const text = (words: string, at = '20 10') => `(gr_text "${words}" (at ${at}) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))`;
  it('fills in the title block\'s words and the project\'s own, and leaves an unknown name as written', () => {
    expect(silkOf(text('${REVISION} ${title} ${BATCH}'))).toEqual(silkOf(text('C2 Beacon 77')));
    expect(silkOf(text('${NOBODY}'))[0].strokes.length).toBeGreaterThan(silkOf(text('NOBODY'))[0].strokes.length);
  });
  it('KiCad 5\'s %V fills in a value that is a name itself', () => {
    const part = (words: string) => silkOf(`(footprint "R:R" (layer "F.Cu") (at 5 5) (property "Value" "\${MPN}") (property "MPN" "AB12") (fp_text user "${words}" (at 0 0) (layer "F.SilkS")))`);
    expect(part('%V')).toEqual(part('AB12'));
  });
  it('knockout text is cut out of a bar of ink', () => {
    const silk = silkOf('(gr_text "I" (at 20 10) (layer "F.SilkS" knockout) (effects (font (size 2 2) (thickness 0.3))))');
    expect([[20, 10], [20.4, 10], [23, 10]].map(([x, y]) => inked(silk, x, y))).toEqual([false, true, false]);
  });
  it('a drawn curve runs through both its ends, and a text box is reported', () => {
    const { silk, report } = layersOf(kicadDesign(board('(gr_curve (pts (xy 2 10) (xy 2 2) (xy 12 2) (xy 12 10)) (stroke (width 0.4)) (layer "F.SilkS")) (gr_text_box "words" (start 20 5) (end 30 9) (layer "F.SilkS"))')));
    expect([[2, 10], [12, 10], [7, 16], [7, 10]].map(([x, y]) => inked(silk!, x, y))).toEqual([true, true, true, false]);
    expect(report.skipped.join()).toContain('Text boxes');
  });
  it('a turn past all sense is no turn', () => expect(silkOf(`(footprint "R:R" (layer "F.Cu") (at 5 5) (fp_text user "I" (at 0 0 1e300) (layer "F.SilkS")))`).length).toBe(1));
  it('a pad with no height leaves the others their corners, and the board saves and opens', () => {
    const { device } = buildDevice(kicadDesign(board('(footprint "R:R" (layer "F.Cu") (at 5 5) (property "Reference" "R1") (pad "1" smd rect (at 0 0) (size 1) (layers "F.Cu")) (pad "2" smd roundrect (at 3 0) (size 2 1) (roundrect_rratio 0.25) (layers "F.Cu" "F.Mask")))')), demoDevice());
    expect([...boardArt(device.art)!.face!.padCornersMm!]).toEqual([0.25]);
    expect(() => sceneFromJson(sceneToJson(device))).not.toThrow();
  });
});

describe('a KiCad antenna\'s pad drawn off its hole', () => {
  it('stands where its copper is, for the solve as for the drawing', () => {
    const design = kicadDesign(`(kicad_pcb (version 20240108) (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
      (gr_line (start 0 0) (end 20 0) (layer "Edge.Cuts")) (gr_line (start 20 0) (end 20 20) (layer "Edge.Cuts")) (gr_line (start 20 20) (end 0 20) (layer "Edge.Cuts")) (gr_line (start 0 20) (end 0 0) (layer "Edge.Cuts"))
      (footprint "RF_Antenna:Chip_Antenna" (layer "F.Cu") (at 10 10 90) (property "Reference" "ANT1") (property "Value" "2.4GHz antenna")
        (pad "1" thru_hole oval (at 1 0 90) (size 2 1) (drill 0.6 (offset 0.5 0)) (layers "*.Cu" "*.Mask") (net 1 "RF"))))`);
    const pad = design.antennas[0].pads![0], drawn = boardArt(buildDevice(design, demoDevice()).device.art)!.pads;
    expect([pad.x - design.outline!.x0, pad.y - design.outline!.y0].map((v) => +v.toFixed(3))).toEqual([...drawn.slice(0, 2)].map((v) => +v.toFixed(3)));
  });
});

describe('ODB++ symbols', () => {
  it('the job\'s own symbol is not taken for a standard one with a name like it', () => {
    const files = new Map(Object.entries({
      'matrix/matrix': 'LAYER {\nROW=1\nCONTEXT=BOARD\nTYPE=SIGNAL\nNAME=TOP\n}\n', 'misc/info': 'UNITS=MM\n',
      'steps/pcb/profile': 'UNITS=MM\nS P 0\nOB 0 0 I\nOS 20 0\nOS 20 20\nOS 0 20\nOS 0 0\nOE\nSE\n',
      'steps/pcb/layers/top/features': 'UNITS=MM\n$0 s8000_fid\n$1 s2000\nP 10 10 0 P 0 0\nP 3 3 1 P 0 0\n',
      'symbols/s8000_fid/features': 'UNITS=MM\n$0 r1000\nP 0 0 0 P 0 0\n',
    }).map(([path, text]) => [path, new TextEncoder().encode(text)]));
    const { copper } = layersOf(odbDesign(files, 'job'));
    expect([[10, 10], [12, 12], [3.9, 3.9]].map(([x, y]) => inked(copper!, x, y))).toEqual([true, false, true]);
  });
});

describe('Gerber shapes', () => {
  const head = '%FSLAX36Y36*%\n%MOMM*%\n';
  it('a clear polarity shape cuts what was drawn before it, not after', () => {
    const { ink } = readGerber(`${head}%ADD10C,4*%\n%ADD11C,2*%\n%ADD12C,1*%\nD10*\nX0Y0D03*\n%LPC*%\nD11*\nX0Y0D03*\n%LPD*%\nD12*\nX0Y0D03*\nM02*\n`);
    expect([0, 0.8, 1.5, 2.5].map((x) => inked(ink.runs, x, 0))).toEqual([true, false, true, false]);
  });
  it('a macro\'s square-cornered outline is a pad, so a fallback mask opens over it', () => {
    const { ink } = readGerber(`${head}%AMRect*4,1,4,-1,-0.5,1,-0.5,1,0.5,-1,0.5,-1,-0.5,0*%\n%ADD10Rect*%\nD10*\nX5000000Y0D03*\nM02*\n`);
    expect(ink.runs[0].pads.slice(0, 4)).toEqual([5, 0, 2, 1]);
    expect(ink.runs[0].polygons).toEqual([]);
  });
  it('a flash that is no rectangle is a pad all the same, and a filled region is not', () => {
    const { ink } = readGerber(`${head}%ADD10P,2X8*%\nD10*\nX0Y0D03*\nG36*\nX5000000Y0D02*\nX7000000Y0D01*\nX7000000Y2000000D01*\nX5000000Y0D01*\nG37*\nM02*\n`);
    expect(ink.runs.map((run) => [!!run.arePads, run.polygons.length])).toEqual([[true, 1], [false, 1]]);
  });
  it('step and repeat lays the shape down at every step', () => {
    const { ink } = readGerber(`${head}%ADD10C,1*%\n%SRX3Y2I5J4*%\nD10*\nX0Y0D03*\n%SR*%\nM02*\n`);
    expect([[0, 0], [5, 0], [10, 4], [15, 0], [2.5, 0]].map(([x, y]) => inked(ink.runs, x, y))).toEqual([true, true, true, false, false]);
  });
});

describe('slots', () => {
  const slots = (text: string) => readDrill(`M48\nMETRIC\nT1C1.0\n%\nT1\n${text}\nM30\n`, 'a.drl').slots;
  it('Excellon G85 and routed slots run from end to end', () => {
    expect(slots('X1.0Y2.0G85X4.0Y2.0')).toEqual([1, 2, 4, 2, 1]);
    expect(slots('G00X1.0Y2.0\nM15\nG01X4.0Y2.0\nG01X4.0Y5.0\nM16')).toEqual([1, 2, 4, 2, 1, 4, 2, 4, 5, 1]);
  });
  it('a routed path goes round its arcs, and a code stays on until the next', () => {
    const round = slots('G00X0.0Y0.0\nM15\nG01X4.0Y0.0\nG03X4.0Y2.0I0.0J1.0\nG01X0.0Y2.0\nX0.0Y0.0\nM16\nG05\nX9.0Y9.0');
    const run = [{ clear: false, strokes: round, pads: [], polygons: [] }];
    expect([[2, 0], [5, 1], [4, 1], [2, 2], [0, 1], [9, 9]].map(([x, y]) => inked(run, x, y))).toEqual([true, true, false, true, true, false]);
    for (const code of ['G03X4.0Y2.0A1.0', 'G02X4.0Y2.0A1.0']) {
      const cut = [{ clear: false, strokes: slots(`G00X4.0Y0.0\n${code}`), pads: [], polygons: [] }];
      expect([inked(cut, 5, 1), inked(cut, 3, 1)], code).toEqual([code.startsWith('G03'), code.startsWith('G02')]);
    }
  });
  it('once the tool is lifted out, places are holes again', () => {
    const { holes, slots: cuts } = readDrill('M48\nMETRIC\nT1C1.0\n%\nT1\nG00X1.0Y1.0\nM15\nG01X2.0Y1.0\nM16\nX8.0Y8.0\nM30\n', 'a.drl');
    expect([holes.slice(-4), cuts]).toEqual([[8, 8, 1, 1], [1, 1, 2, 1, 1]]);
  });
  it('a plain hole is no slot', () => expect(slots('X1.0Y2.0')).toEqual([]));
});

describe('ink', () => {
  const square = (x: number, y: number, half: number) => [x - half, y - half, x + half, y - half, x + half, y + half, x - half, y + half];
  it('an outline with holes leaves them open, whichever way they turn', () => {
    const hole = square(0, 0, 1), turned = [hole[0], hole[1], hole[6], hole[7], hole[4], hole[5], hole[2], hole[3]];
    for (const h of [hole, turned]) {
      const runs = [{ clear: false, strokes: [], pads: [], polygons: [withHoles(square(0, 0, 3), [h])] }];
      expect([inked(runs, 0.2, 0.1), inked(runs, 2, 0.1)]).toEqual([false, true]);
    }
  });
  it('a mirrored, turned shape lands where a flipped part\'s does', () => {
    const part = new InkBuilder(), board = new InkBuilder();
    part.pad(3, 1, 1, 0.4, 0, 0);
    board.place(part.runs, 10, 10, Math.PI / 2, true);
    expect(board.runs[0].pads.slice(0, 2).map((v) => +v.toFixed(6))).toEqual([9, 7]);
  });
  it('a pour\'s island is found, a thin cut parts it, and the part its own via reaches stays', () => {
    const fill = new InkBuilder(), own = new InkBuilder();
    fill.polygon(square(0, 0, 5));
    fill.stroke(-6, 0, 6, 0, 0.01, true);
    own.pad(0, -3, 0.6, 0.6, 0, Infinity);
    const island = [{ clear: false, strokes: islandsOf(fill.runs, own.runs, [-5, -5, 5, 5], 0.2)!, pads: [], polygons: [] }];
    expect([inked(island, 0, 3), inked(island, 4.9, 4.9), inked(island, 0, -3), inked(island, 4.9, -0.5)]).toEqual([true, true, false, false]);
  });
  it('an outline grown keeps its shape, round inner corners too', () => {
    const el = [0, 0, 4, 0, 4, 1, 1, 1, 1, 4, 0, 4];
    for (const points of [el, [4, 0, 4, 1, 1, 1, 1, 4, 0, 4, 0, 0].reverse().flatMap((_, i, all) => (i % 2 ? [] : [all[i + 1], all[i]]))]) {
      const run = [{ clear: false, strokes: [], pads: [], polygons: [grownOutline(points, 0.2)] }];
      expect([[-0.15, 2], [4.15, 0.5], [1.15, 1.15], [1.3, 1.3], [0.5, 0.5], [1.1, 2], [-0.3, 2]].map(([x, y]) => inked(run, x, y))).toEqual([true, true, true, false, true, true, false]);
    }
  });
  it('a hole with no size, or no place, is left out', () => {
    const face = new FaceBuilder();
    face.hole(1, 1, 0); face.hole(NaN, 1, 1); face.hole(1, 1, 0.5);
    expect(face.holes).toEqual([1, 1, 1, 1, 0.5]);
  });
});

describe('a saved scene keeps the board\'s face', () => {
  const { device } = buildDevice(eagleDesign(readFileSync(fx('boards/eagle/esp32-thing.brd'), 'utf8')), demoDevice());
  const saved = sceneToJson(device), before = boardArt(device.art)!.face!;
  it('shape for shape', () => {
    const after = boardArt(sceneFromJson(saved).device.art)!.face!;
    expect(after.silk!.length).toBe(before.silk!.length);
    expect(after.holes.length).toBe(before.holes.length);
    const { lengthMm, widthMm } = device.board;
    for (const layer of ['silk', 'maskOpenings', 'copper'] as const) expect(compare(before[layer]!, after[layer]!, lengthMm, widthMm).differ, layer).toBeLessThan(0.002);
  });
  it.each([
    ['a stroke cut short', (face: any) => face.silk[0].strokes.pop()],
    ['words for numbers', (face: any) => { face.holes[0] = 'x'; }],
    ['no polarity', (face: any) => { delete face.copper[0].clear; }],
    ['a layer missing', (face: any) => { delete face.maskOpenings; }],
  ])('%s is refused', (_, damage) => {
    const file = JSON.parse(saved);
    damage(file.art.face);
    expect(() => sceneFromJson(JSON.stringify(file))).toThrow(/bad board face/);
  });
});

describe('a layer with more lines than one saved list holds', () => {
  it('saves and opens, every line kept', () => {
    const lines = Array.from({ length: 410_000 }, (_, k) => k), id = 'too-many-lines', strokes = new Float32Array(lines.flatMap((k) => [k % 40, 1, k % 40, 2, 0.1])), none = new Float32Array(0);
    registerBoardArt(id, { traces: none, vias: none, pads: none, pours: [], face: { silk: [{ clear: false, strokes, pads: none, polygons: [] }], maskOpenings: null, copper: null, moreCopper: null, padCornersMm: null, holes: none } });
    const silk = boardArt(sceneFromJson(sceneToJson({ ...demoDevice(), art: id })).device.art)!.face!.silk!;
    expect(silk.length).toBe(2);
    const holes = strokes.slice(), vias = new Float32Array(4 * 410_000).fill(1);
    registerBoardArt(id, { traces: none, vias, pads: none, pours: [], face: { silk: null, maskOpenings: null, copper: null, moreCopper: null, padCornersMm: null, holes } });
    expect(boardArt(sceneFromJson(sceneToJson({ ...demoDevice(), art: id })).device.art)!.face!.holes.length).toBe(holes.length);
    expect(Buffer.concat(silk.map((run) => Buffer.from(run.strokes.buffer))).equals(Buffer.from(strokes.buffer))).toBe(true);
  });
});

describe('what the report says of the face', () => {
  const kicad = (items: string) => buildDevice(kicadDesign(`(kicad_pcb (version 20240108) (general (thickness 1.6)) (gr_rect (start 0 0) (end 40 20) (stroke (width 0.1)) (fill none) (layer "Edge.Cuts")) ${items})`), demoDevice());
  it('lettering on a board with no copper yet is drawn, as it says', () => {
    const { device, report } = kicad('(gr_text "HI" (at 20 10) (layer "F.SilkS"))');
    expect(report.read.join()).toMatch(/Board face: .*silkscreen/);
    expect(boardArt(device.art)!.face!.silk!.length).toBe(1);
    expect(device.antennaPour).toBeNull();
    expect(kicad('').device.art).toBeUndefined();
  });
  it('real mounting holes stay real on a board with no copper, and a line past all sense is left out', () => {
    const hole = (x: number, y: number) => `(footprint "MountingHole:MountingHole_3.2mm" (layer "F.Cu") (at ${x} ${y}) (property "Reference" "H${x}${y}") (pad "" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Mask")))`;
    const { device } = kicad(`${hole(3, 17)}${hole(37, 17)}${hole(3, 3)}${hole(37, 3)} (gr_text "HI" (at 20 10) (layer "F.SilkS")) (gr_line (start 1 1) (end 1e39 1) (stroke (width 0.1)) (layer "F.SilkS"))`);
    expect(device.screws).toHaveLength(4);
    expect(sceneFromJson(sceneToJson(device)).device.screws).toEqual(device.screws);
  });
  it('a chip not fitted is named, whether or not it is drawn', () => {
    const chip = (ref: string, value: string, more = '') => `(footprint "Package_SO:SOIC-8" (layer "F.Cu") (at ${ref === 'U5' ? 10 : 30} 10) ${more} (property "Reference" "${ref}") (property "Value" "${value}") (pad "1" smd rect (at -2 0) (size 1 1) (layers "F.Cu")) (pad "2" smd rect (at 2 0) (size 1 1) (layers "F.Cu")))`;
    const { device, report } = kicad(chip('U5', 'DNP') + chip('U6', 'LM358', '(attr smd dnp)'));
    expect(device.parts.map((p) => p.id)).toEqual(['U5', 'U6']);
    expect(report.guessed.join('\n')).toMatch(/Not fitted, by the file: U5\. Not drawn[\s\S]*Marked not fitted in the file: U6\. Drawn/);
  });
  it('names what a file has, and what is made up for one without', () => {
    const own = layersOf(eagleDesign(readFileSync(fx('boards/eagle/esp32-thing.brd'), 'utf8'))).report;
    expect(own.read.join('\n')).toMatch(/Board face: .*silkscreen.*mask openings.*holes/);
    const bare = layersOf(gerberSetDesign(unpack(bytes('boards/kicad-exports/StickHub-gerbers.zip'), 'StickHub')!, 'StickHub')).report;
    expect(bare.guessed.join('\n')).toMatch(/Silkscreen: none in the file[\s\S]*Solder mask: no mask layer/);
  });
});

describe('the heading\'s card', () => {
  const diamond: Array<[number, number]> = [[100, 0], [200, 100], [100, 200], [0, 100]];
  it('shows when the device\'s outline reaches the heading, not when only its bounding box does', () => {
    expect(outlineMeetsBox(diamond, [0, 0, 30, 30])).toBe(false);
    expect(outlineMeetsBox(diamond, [0, 0, 60, 60])).toBe(true);
    expect(outlineMeetsBox(diamond, [90, 90, 110, 110])).toBe(true);
    expect(outlineMeetsBox(diamond, [-50, -50, 300, 300])).toBe(true);
  });
});
