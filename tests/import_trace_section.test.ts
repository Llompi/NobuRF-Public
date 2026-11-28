import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ImportError } from '../src/import/geometry';
import { findNets } from '../src/import/nets';
import { sectionAlongTraces } from '../src/import/trace_section';
import { rasterise } from '../src/project/rasterise';
import type { Vec2 } from '../src/project/resolve';
import { parseProject, type CopperShape, type Project } from '../src/project/schema';

const mm = (v: number) => `${v} mm`;
const shape = (id: string, polygon: Vec2[], op: 'add' | 'cut' = 'add'): CopperShape => ({ id, op, polygon: polygon.map(([x, y]) => [mm(x), mm(y)]) });
/** A trace of width w from a to b along x or y, as an importer writes a straight track: its own rectangle. */
const track = (id: string, [ax, ay]: Vec2, [bx, by]: Vec2, w = 0.5): CopperShape => shape(id, [
  [Math.min(ax, bx) - w / 2, Math.min(ay, by) - w / 2], [Math.max(ax, bx) + w / 2, Math.min(ay, by) - w / 2],
  [Math.max(ax, bx) + w / 2, Math.max(ay, by) + w / 2], [Math.min(ax, bx) - w / 2, Math.max(ay, by) + w / 2],
]);
const pad = (id: string, [x, y]: Vec2, size = 1.2) => track(id, [x, y], [x, y], size);

/**
 * A 40 x 30 mm three-layer board, the way an import leaves one: every track segment its own shape, no net names.
 * top (0.2 mm above gnd): the signal from a pad at (5, 5) along y = 5 and up x = 20 to a via at (20, 10) that
 * takes it to bot, where it ends at a pad at (25, 10); a short neighbor wholly near it; a trace crossing up
 * through the signal's area at x = 15; a long trace at y = 27 far away. gnd: a whole plane, stitched by a via to a
 * ground pad on top at (6, 9). bot (1 mm below gnd): the end of the signal, and a trace crossing under it at x = 12.
 */
function board(): Project {
  const outline: Vec2[] = [[0, 0], [40, 0], [40, 30], [0, 30]];
  return parseProject({
    ...JSON.parse(readFileSync('examples/diff-pair-detour.json', 'utf8')),
    name: 'trace-section-board',
    stackup: [
      { type: 'copper', name: 'bot', material: 'copper' },
      { type: 'dielectric', name: 'core', material: 'FR-4', thickness: '1 mm' },
      { type: 'copper', name: 'gnd', material: 'copper' },
      { type: 'dielectric', name: 'prepreg', material: 'FR-4', thickness: '0.2 mm' },
      { type: 'copper', name: 'top', material: 'copper' },
    ],
    board: { outline: outline.map(([x, y]) => [mm(x), mm(y)]) },
    geometry: {
      top: [
        pad('sig_pad', [5, 5]), track('sig_a', [5, 5], [20, 5]), track('sig_b', [20, 5], [20, 10]), pad('sig_via_pad', [20, 10], 0.8),
        track('near', [8, 7], [12, 7]),
        track('cross', [15, 7], [15, 25]),
        track('long', [2, 27], [38, 27]),
        pad('gnd_pad', [6, 9]),
      ],
      gnd: [shape('plane', outline)],
      bot: [pad('sig_via_pad_b', [20, 10], 0.8), track('sig_c', [20, 10], [25, 10]), pad('sig_end', [25, 10]), track('under', [12, 0.5], [12, 28])],
    },
    vias: [
      { id: 'sig_via', x: '20 mm', y: '10 mm', drill: '0.3 mm', between: ['top', 'bot'], antipad: '0.7 mm' },
      { id: 'stitch', x: '6 mm', y: '9 mm', drill: '0.3 mm', between: ['top', 'gnd'] },
      { id: 'cross_via', x: '15 mm', y: '8 mm', drill: '0.3 mm', between: ['top', 'bot'], antipad: '0.7 mm' },
    ],
    ports: [
      { id: 'p1', x: '5 mm', y: '5 mm', between: ['gnd', 'top'], reference_impedance_ohm: 50 },
      { id: 'p_cross', x: '15 mm', y: '10 mm', between: ['gnd', 'top'], reference_impedance_ohm: 50 },
    ],
    mesh: { cell: '0.2 mm', air_margin_cells: { xy: 2, below: 2, above: 4 } },
    outputs: { zin_at_ghz: [5] },
  });
}

const ids = (shapes: CopperShape[]) => shapes.map((s) => s.id);

describe('findNets', () => {
  it('joins overlapping track segments and follows a via to the next layer, but not through its antipad', () => {
    const doc = board();
    const nets = findNets(doc);
    const net = (layer: string, id: string) => nets.shapeNet[layer][doc.geometry[layer].findIndex((s) => s.id === id)];
    const signal = net('top', 'sig_pad');
    expect(['sig_a', 'sig_b', 'sig_via_pad'].map((id) => net('top', id))).toEqual([signal, signal, signal]);
    expect(['sig_via_pad_b', 'sig_c', 'sig_end'].map((id) => net('bot', id))).toEqual([signal, signal, signal]);
    // The plane is ground, with the stitched pad; the signal via's antipad keeps it off the plane.
    expect(net('top', 'gnd_pad')).toBe(net('gnd', 'plane'));
    expect(net('gnd', 'plane')).not.toBe(signal);
    expect(new Set(['near', 'cross', 'long'].map((id) => net('top', id))).size).toBe(3);
    expect(nets.netAt('top', [10, 5])).toBe(signal);
    expect(nets.netAt('top', [10, 15])).toBeNull();
  });

  it('keeps a trace off the pour it was cut out of, and joins shapes whose leftovers still overlap', () => {
    const doc = board();
    // A pour, a clearance cut through it, and a trace drawn inside the clearance: the pour is not under the trace.
    doc.geometry.top = [shape('pour', [[0, 0], [10, 0], [10, 4], [0, 4]]), shape('clear', [[0, 1.5], [10, 1.5], [10, 2.5], [0, 2.5]], 'cut'), track('trace', [1, 2], [9, 2])];
    let nets = findNets(doc);
    expect(nets.shapeNet.top[0]).not.toBe(nets.shapeNet.top[2]);
    expect(nets.shapeNet.top[1]).toBe(-1);
    expect(nets.netAt('top', [5, 2])).toBe(nets.shapeNet.top[2]);
    expect(nets.netAt('top', [5, 1.6])).toBeNull();
    // A cut across part of two overlapping tracks leaves them overlapping beyond it: one net.
    doc.geometry.top = [track('a', [0, 1], [4, 1]), shape('gap', [[1.5, 0], [3.5, 0], [3.5, 2], [1.5, 2]], 'cut'), track('b', [3, 1], [6, 1])];
    nets = findNets(doc);
    expect(nets.shapeNet.top[0]).toBe(nets.shapeNet.top[2]);
  });
});

describe('findNets, shared copper inside cuts', () => {
  it('joins a track to the pour it crosses between two clearance holes', () => {
    const doc = board();
    // The track's ends sit in holes cut in the pour; between them, x 3 .. 7, it lies on pour copper.
    doc.geometry.top = [
      shape('pour', [[0, 0], [10, 0], [10, 10], [0, 10]]),
      shape('hole1', [[1, 4], [3, 4], [3, 6], [1, 6]], 'cut'), shape('hole2', [[7, 4], [9, 4], [9, 6], [7, 6]], 'cut'),
      track('t', [2, 5], [8, 5]),
    ];
    const nets = findNets(doc);
    expect(nets.shapeNet.top[3]).toBe(nets.shapeNet.top[0]);
  });
});

describe('sectionAlongTraces', () => {
  it('keeps the picked net whole on both layers, cuts the plane a margin beyond it and removes what the edge would chop', () => {
    const doc = board();
    const { doc: out, summary } = sectionAlongTraces(doc, [{ layer: 'top', at: [10, 5] }]);
    // Five times the 0.2 mm to the plane is 1 mm, the least margin anyway.
    expect(summary.marginMm).toBe(1);
    expect(summary.rect).toEqual({ x0: 3.4, y0: 3.4, x1: 26.6, y1: 11.6 });
    expect(summary.nets).toEqual({ picked: 1, reference: 1, keptInside: 1, removed: 2 });
    // The signal is untouched, shape for shape; the neighbor wholly inside stays; the crossings go, nothing chopped.
    expect(ids(out.geometry.top)).toEqual(['sig_pad', 'sig_a', 'sig_b', 'sig_via_pad', 'near', 'gnd_pad']);
    expect(out.geometry.top.slice(0, 4)).toEqual(doc.geometry.top.slice(0, 4));
    expect(ids(out.geometry.bot)).toEqual(['sig_via_pad_b', 'sig_c', 'sig_end']);
    expect([...out.geometry.gnd[0].polygon].sort()).toEqual([['26.6 mm', '11.6 mm'], ['26.6 mm', '3.4 mm'], ['3.4 mm', '11.6 mm'], ['3.4 mm', '3.4 mm']]);
    expect(out.vias!.map((v) => v.id)).toEqual(['sig_via', 'stitch']);
    expect(out.ports.map((p) => p.id)).toEqual(['p1']);
    expect(summary.removed).toEqual(expect.arrayContaining([{ kind: 'via', id: 'cross_via' }, { kind: 'port', id: 'p_cross' }]));
    expect(() => rasterise(parseProject(out))).not.toThrow();
  });

  it('takes a given margin, and several picks of one net count once', () => {
    const { summary } = sectionAlongTraces(board(), [{ layer: 'top', at: [10, 5] }, { layer: 'bot', at: [23, 10] }], 3);
    expect(summary.nets.picked).toBe(1);
    expect(summary.rect).toEqual({ x0: 1.4, y0: 1.4, x1: 28.6, y1: 13.6 });
  });

  it('keeps a second picked net whole even where it runs far from the first', () => {
    const { doc: out, summary } = sectionAlongTraces(board(), [{ layer: 'top', at: [10, 5] }, { layer: 'top', at: [15, 20] }]);
    expect(summary.nets.picked).toBe(2);
    expect(ids(out.geometry.top)).toContain('cross');
    expect(out.geometry.top.find((s) => s.id === 'cross')).toEqual(board().geometry.top.find((s) => s.id === 'cross'));
  });

  it('takes the margin from the plane below, not from a stitched ground pour beside the trace', () => {
    const doc = board();
    // A top pour with a clearance around a trace, stitched to a bottom plane 1.2 mm down (gnd layer left bare).
    doc.geometry.top = [shape('pour', [[0, 0], [40, 0], [40, 30], [0, 30]]), shape('clear', [[0, 14], [40, 14], [40, 16], [0, 16]], 'cut'), track('sig', [10, 15], [30, 15])];
    doc.geometry.gnd = [];
    doc.geometry.bot = [shape('plane', [[0, 0], [40, 0], [40, 30], [0, 30]])];
    doc.vias = [{ id: 'stitch', x: '5 mm', y: '5 mm', drill: '0.3 mm', between: ['top', 'bot'] }];
    doc.ports = [{ id: 'p', x: '10 mm', y: '15 mm', between: ['bot', 'top'], reference_impedance_ohm: 50 }];
    const { summary } = sectionAlongTraces(doc, [{ layer: 'top', at: [20, 15] }]);
    expect(summary.nets.reference).toBe(1);
    expect(summary.marginMm).toBeCloseTo(6, 9);
  });

  it('removes an edge connector on a net the cut removes, and keeps the one on the picked trace', () => {
    const doc = board();
    doc.geometry.top = [track('sig', [30, 10], [40, 10]), track('other', [5, 14], [40, 14])];
    doc.vias = [];
    doc.ports = [
      { kind: 'sma_edge', id: 'p_sig', edge: 'x_max', y: '10 mm', between: ['top', 'gnd'], reference_impedance_ohm: 50 },
      { kind: 'sma_edge', id: 'p_other', edge: 'x_max', y: '14 mm', between: ['top', 'gnd'], reference_impedance_ohm: 50 },
    ];
    const { doc: out } = sectionAlongTraces(doc, [{ layer: 'top', at: [35, 10] }], 2);
    expect(out.ports.map((p) => p.id)).toEqual(['p_sig']);
  });

  it('keeps a picked net whole through a via that has no pad, even with no margin', () => {
    const doc = board();
    doc.geometry.top = [track('a', [10, 10], [20, 10], 0.3)];
    doc.geometry.bot = [track('b', [20, 10], [30, 10], 0.3)];
    doc.vias = [{ id: 'v', x: '20 mm', y: '10 mm', drill: '0.4 mm', between: ['top', 'bot'], antipad: '0.8 mm' }];
    doc.ports = [];
    const { doc: out } = sectionAlongTraces(doc, [{ layer: 'top', at: [15, 10] }], 0);
    expect(out.vias!.map((v) => v.id)).toEqual(['v']);
    expect(ids(out.geometry.bot)).toEqual(['b']);
  });

  it('refuses a pick on bare laminate, and a pick that keeps the whole board', () => {
    expect(() => sectionAlongTraces(board(), [{ layer: 'top', at: [30, 10] }])).toThrow(/no copper on layer "top"/);
    expect(() => sectionAlongTraces(board(), [{ layer: 'gnd', at: [30, 10] }])).toThrow(ImportError);
  });
});
