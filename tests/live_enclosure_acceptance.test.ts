/**
 * Live 0.3.1 enclosures: the acceptance checks of docs/research/live-enclosure/PREREGISTRATION.md (S1 to S11).
 * FROZEN: written before any build code. Its SHA-256 is in docs/research/live-enclosure/FROZEN.sha256; a change to
 * this file, the preregistration or the 0.3.0 baseline fixture fails the run, whoever makes it.
 *
 * The contract these checks hold the build to (names in src/live/device/device.ts unless said otherwise):
 * - `type Surroundings = 'open_air' | 'starter_box' | 'own_case'`; `Device.surroundings?: Surroundings`;
 *   `surroundingsOf(d)` reads it, absent = 'starter_box' (a 0.3.0 scene); `SURROUNDINGS_LABEL`.
 * - `withSurroundings(d, s)`: throws for 'own_case' when the device has no enclosure. caseMarginMm, inlet, outlet and
 *   inletMps keep their 0.3.0 meaning for the starter box; open air never changes them.
 * - `caseOpenings(d): CaseOpening[]`, `CaseOpening { wall: 'xMin' | 'xMax' | 'yMin' | 'yMax'; centerMm; widthMm }`
 *   in board mm (centerMm runs along the wall: y on an x wall, x on a y wall). The starter box reports its two vents;
 *   open air reports none.
 * - `Fan.onOpening?: number` (own case: index into caseOpenings) and `Fan.fromSide?: CaseOpening['wall']` (open air:
 *   blows across from that side), applied by `withFan(d, fan)`, which sets inletMps as 0.3.0 does.
 * - `DeviceSim.openingFlows(): Array<CaseOpening & { inM3s: number }>` (own case; + into the case).
 * - `DeviceSim.heatBooks(): { partsW: number; lossesW: Record<string, number> }`: where the parts' heat leaves the
 *   model, every route named; with air moving, one route is `carriedOutByAir`.
 * - `DeviceSim.meanTopFilmWm2K()`: the area-weighted mean film coefficient of the board's top face.
 * - meshes.ts `importMesh` returns an 'own_case' device for a case; scene_file.ts saves `surroundings`;
 *   agent `set_case` takes `surroundings`, and the agent's snapshot reports `case.surroundings`.
 * Case files here are z-up STL in mm, centered on the board: file x = board x − length/2, file y = board y − width/2.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import * as device from '../src/live/device/device';
import { DeviceSim, demoDevice, NEW_FAN, withVenting, type Device } from '../src/live/device/device';
import { applyMove } from '../src/live/device/moves';
import { importKicad } from '../src/live/device/kicad';
import { importMesh } from '../src/live/device/meshes';
import { sceneFromJson, sceneToJson } from '../src/live/device/scene_file';
import { runTool, snapshot, type AgentEnv } from '../src/live/agent/actions';
import { deviceStore } from '../src/live/device/state';

// The 0.3.1 names, read loosely so this file runs (and fails by name) before they exist.
type Wall = 'xMin' | 'xMax' | 'yMin' | 'yMax';
type Opening = { wall: Wall; centerMm: number; widthMm: number };
type Surroundings = 'open_air' | 'starter_box' | 'own_case';
const api = device as unknown as {
  surroundingsOf: (d: Device) => Surroundings;
  withSurroundings: (d: Device, s: Surroundings) => Device;
  SURROUNDINGS_LABEL: Record<Surroundings, string>;
  caseOpenings: (d: Device) => Opening[];
  withFan: (d: Device, fan: object | null) => Device;
};
type Sim031 = DeviceSim & {
  openingFlows: () => Array<Opening & { inM3s: number }>;
  heatBooks: () => { partsW: number; lossesW: Record<string, number> };
  meanTopFilmWm2K: () => number;
};
const sim031 = (d: Device) => new DeviceSim(d) as Sim031;

const baseline = JSON.parse(readFileSync(new URL('./fixtures/live/enclosure/starter_box_0.3.0.json', import.meta.url), 'utf8')) as {
  ticks: number; flowSteps: number; heatSweeps: number;
  scenarios: Record<string, { partTempC: Record<string, number>; hottestC: number; caseAirC: number; airPeakMps: number; airMeanMps: number }>;
};
const kicad = (file: string, base: Device) => importKicad(readFileSync(new URL(`./fixtures/live/kicad/${file}`, import.meta.url), 'utf8'), base);
const demoFanned = () => applyMove(demoDevice(), { kind: 'fan' } as never) as Device;
const settle = (d: Device, ticks = baseline.ticks) => { const sim = sim031(d); for (let n = 0; n < ticks; n++) sim.tick(baseline.flowSteps, baseline.heatSweeps); return sim; };
const relErr = (got: number, want: number) => Math.abs(got - want) / Math.max(Math.abs(want), 1e-9);

// ---- case files -------------------------------------------------------------------------------------------------

type Box = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];

/** Closed cuboids as one ASCII STL. Touching cuboids are what many exported cases look like (a soup, not one shell). */
function stl(name: string, boxes: Box[]): File {
  const tri = (a: number[], b: number[], c: number[]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`;
  const facets: string[] = [];
  for (const [x0, y0, z0, x1, y1, z1] of boxes) {
    const p = (i: number, j: number, k: number) => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
    const quads = [[p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
      [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]];
    for (const [a, b, c, d] of quads) facets.push(tri(a, b, c), tri(a, c, d));
  }
  return new File([`solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`], `${name}.stl`);
}

/** A slot cut through one wall, full wall height: from..to along that wall, in file mm. */
interface Slot { wall: Wall; from: number; to: number }
/** A hole in the lid only: x0..x1, y0..y1 in file mm. */
type LidHole = [number, number, number, number];

/**
 * A hollow case round the demo board (90 x 56 mm) whose inside matches the starter box's air grid: 6 mm of air round
 * the board, 2 mm walls, the starter box's 18.5 mm height. swapXY lays it along the file's y instead (turned 90°).
 */
function demoCase(name: string, slots: Slot[] = [], lidHoles: LidHole[] = [], swapXY = false): File {
  const t = 2, ix = 51, iy = 34, ox = ix + t, oy = iy + t, h = 18.5;
  const boxes: Box[] = [[-ox, -oy, 0, ox, oy, t]];
  // Lid, with any holes cut out (split into strips round each hole).
  if (!lidHoles.length) boxes.push([-ox, -oy, h - t, ox, oy, h]);
  else {
    const [hx0, hy0, hx1, hy1] = lidHoles[0];
    boxes.push([-ox, -oy, h - t, hx0, oy, h], [hx1, -oy, h - t, ox, oy, h], [hx0, -oy, h - t, hx1, hy0, h], [hx0, hy1, h - t, hx1, oy, h]);
  }
  const wall = (w: Wall): Box[] => {
    // [along0, along1] and the wall's fixed band, as a cuboid builder.
    const run = w === 'xMin' || w === 'xMax' ? [-oy, oy] : [-ix, ix];
    const make = (a0: number, a1: number): Box => (w === 'xMin' ? [-ox, a0, t, -ix, a1, h - t] : w === 'xMax' ? [ix, a0, t, ox, a1, h - t]
      : w === 'yMin' ? [a0, -oy, t, a1, -iy, h - t] : [a0, iy, t, a1, oy, h - t]);
    const cuts = slots.filter((s) => s.wall === w).sort((a, b) => a.from - b.from);
    const out: Box[] = [];
    let at = run[0];
    for (const c of cuts) { out.push(make(at, c.from)); at = c.to; }
    out.push(make(at, run[1]));
    return out;
  };
  boxes.push(...wall('xMin'), ...wall('xMax'), ...wall('yMin'), ...wall('yMax'));
  return stl(name, swapXY ? boxes.map(([x0, y0, z0, x1, y1, z1]) => [y0, x0, z0, y1, x1, z1] as Box) : boxes);
}

/** The demo's 0.3.0 vents as slots: inlet y 18-38 on the left end, outlet y 14-34 on the right (file y = board y − 28). */
const DEMO_VENT_SLOTS: Slot[] = [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -14, to: 6 }];

const ownCase = async (file: File, base = demoDevice()) => {
  const r = await importMesh(file, base);
  expect(api.surroundingsOf(r.device)).toBe('own_case');
  return r;
};
const openingOn = (d: Device, wall: Wall) => api.caseOpenings(d).findIndex((o) => o.wall === wall);

/** Mean air speed over cells inside the case (caseMarginMm round the board), m/s, and the cell count of the whole grid. */
function insideAir(sim: DeviceSim, d: Device) {
  const a = sim.fields().air, m = d.caseMarginMm;
  let sum = 0, n = 0;
  for (let j = 0; j < a.ny; j++) for (let i = 0; i < a.nx; i++) {
    const x = a.originMm[0] + (i + 0.5) * a.dMm, y = a.originMm[1] + (j + 0.5) * a.dMm, k = j * a.nx + i;
    if (x < -m || x > d.board.lengthMm + m || y < -m || y > d.board.widthMm + m || a.solid[k]) continue;
    sum += a.speed[k]; n++;
  }
  return { meanMps: n ? sum / n : 0, cells: a.nx * a.ny };
}

// ---- S1: the starter box is unchanged ------------------------------------------------------------------------------

describe('S1 the labeled starter box gives 0.3.0 results', () => {
  const scenarios: Record<string, () => Device> = {
    demo_few_vents: () => demoDevice(),
    demo_open: () => withVenting(demoDevice(), 'open'),
    demo_sealed: () => withVenting(demoDevice(), 'sealed'),
    demo_fan: () => demoFanned(),
    pic_programmer_fan: () => ({ ...kicad('pic_programmer.kicad_pcb', demoFanned()).device, surroundings: 'starter_box' } as Device),
  };
  it.each(Object.keys(scenarios))('%s', (name) => {
    const d = scenarios[name]();
    expect(api.surroundingsOf(d)).toBe('starter_box');
    const sim = settle(d), r = sim.readings(), want = baseline.scenarios[name];
    for (const [id, c] of Object.entries(want.partTempC)) expect(Math.abs(r.partTempC[id] - c), id).toBeLessThan(0.05);
    expect(Math.abs(r.hottest.c - want.hottestC)).toBeLessThan(0.05);
    expect(Math.abs(r.caseAirC - want.caseAirC)).toBeLessThan(0.01);
    if (want.airPeakMps === 0) expect(r.airPeakMps).toBe(0);
    else expect(relErr(r.airPeakMps, want.airPeakMps)).toBeLessThan(0.01);
    if (want.airMeanMps > 0) expect(relErr(insideAir(sim, d).meanMps, want.airMeanMps)).toBeLessThan(0.01);
  }, 120_000);
});

// ---- S2: an imported box with the same vents behaves like the starter box -----------------------------------------

describe('S2 an imported box built like the starter box behaves like it', () => {
  it('finds the two vents where the starter box has them', async () => {
    const { device: d } = await ownCase(demoCase('starter-twin', DEMO_VENT_SLOTS));
    const openings = api.caseOpenings(d);
    expect(openings).toHaveLength(2);
    const left = openings.find((o) => o.wall === 'xMin')!, right = openings.find((o) => o.wall === 'xMax')!;
    expect(Math.abs(left.centerMm - 28)).toBeLessThanOrEqual(2);
    expect(Math.abs(left.widthMm - 20)).toBeLessThanOrEqual(2);
    expect(Math.abs(right.centerMm - 24)).toBeLessThanOrEqual(2);
    expect(Math.abs(right.widthMm - 20)).toBeLessThanOrEqual(2);
  });

  it('with the demo fan on the left opening: parts within 1 °C, peak and mean air within 10 % of the starter box', async () => {
    const { device: cased } = await ownCase(demoCase('starter-twin', DEMO_VENT_SLOTS));
    const d = api.withFan(cased, { ...demoFanned().fan!, onOpening: openingOn(cased, 'xMin') });
    const sim = settle(d), r = sim.readings(), want = baseline.scenarios.demo_fan;
    for (const [id, c] of Object.entries(want.partTempC)) expect(Math.abs(r.partTempC[id] - c), id).toBeLessThan(1);
    expect(relErr(r.airPeakMps, want.airPeakMps)).toBeLessThan(0.1);
    expect(relErr(insideAir(sim, d).meanMps, want.airMeanMps)).toBeLessThan(0.1);
  }, 120_000);

  it('with no fan (the natural draft): parts within 1 °C of the starter box', async () => {
    const { device: d } = await ownCase(demoCase('starter-twin', DEMO_VENT_SLOTS));
    const r = settle(d).readings(), want = baseline.scenarios.demo_few_vents;
    for (const [id, c] of Object.entries(want.partTempC)) expect(Math.abs(r.partTempC[id] - c), id).toBeLessThan(1);
  }, 120_000);
});

// ---- S3: openings are found right ------------------------------------------------------------------------------------

describe('S3 openings are found from the case shape', () => {
  it('a sealed hollow case has none, and no air moves', async () => {
    const { device: d } = await ownCase(demoCase('sealed'));
    expect(api.caseOpenings(d)).toEqual([]);
    const sim = sim031(d);
    for (let n = 0; n < 20; n++) sim.tick();
    expect(sim.readings().airPeakMps).toBe(0);
  });

  it('a 10 mm slot in a long wall is one opening on that wall, in place', async () => {
    // Board x 25-35 is file x −20 to −10.
    const { device: d } = await ownCase(demoCase('slot', [{ wall: 'yMax', from: -20, to: -10 }]));
    const openings = api.caseOpenings(d);
    expect(openings).toHaveLength(1);
    expect(openings[0].wall).toBe('yMax');
    expect(Math.abs(openings[0].centerMm - 30)).toBeLessThanOrEqual(2);
    expect(Math.abs(openings[0].widthMm - 10)).toBeLessThanOrEqual(2);
  });

  it('a slot in each wall is four openings, one on each wall', async () => {
    const { device: d } = await ownCase(demoCase('four', [
      { wall: 'xMin', from: -5, to: 5 }, { wall: 'xMax', from: -5, to: 5 }, { wall: 'yMin', from: -5, to: 5 }, { wall: 'yMax', from: 10, to: 20 },
    ]));
    expect(api.caseOpenings(d).map((o) => o.wall).sort()).toEqual(['xMax', 'xMin', 'yMax', 'yMin']);
  });

  it('a 1 mm hole is too small to move air, and the import says so', async () => {
    const r = await ownCase(demoCase('pinhole', [{ wall: 'xMin', from: -0.5, to: 0.5 }]));
    expect(api.caseOpenings(r.device)).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/too small/i);
  });

  it('a hole only in the lid is no side opening, and the import says the lid and floor are not read', async () => {
    const r = await ownCase(demoCase('lid-vent', [], [[-10, -10, 10, 10]]));
    expect(api.caseOpenings(r.device)).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/lid|floor/i);
  });

  it('the same slotted case turned 90° in its file still has the slot on a long wall, the same size', async () => {
    const { device: d } = await ownCase(demoCase('slot-turned', [{ wall: 'yMax', from: -20, to: -10 }], [], true));
    const openings = api.caseOpenings(d);
    expect(openings).toHaveLength(1);
    expect(['yMin', 'yMax']).toContain(openings[0].wall);
    // Turned either way round: x 30 or its mirror, 60.
    expect(Math.min(Math.abs(openings[0].centerMm - 30), Math.abs(openings[0].centerMm - 60))).toBeLessThanOrEqual(2);
    expect(Math.abs(openings[0].widthMm - 10)).toBeLessThanOrEqual(2);
  });
});

// ---- S4 and S5: mass and energy kept ------------------------------------------------------------------------------

const threeOpeningCase = () => demoCase('three', [{ wall: 'xMin', from: -10, to: 10 }, { wall: 'xMax', from: -14, to: 6 }, { wall: 'yMax', from: 10, to: 22 }]);
const fannedOwnCase = async () => {
  const { device: cased } = await ownCase(threeOpeningCase());
  return api.withFan(cased, { ...NEW_FAN, sizeMm: 40, blows: 'in', directionKnown: true, onOpening: openingOn(cased, 'xMin') });
};
const openAirDemo = () => api.withSurroundings(demoDevice(), 'open_air');
const fanAcross = (d: Device) => api.withFan(d, { ...NEW_FAN, sizeMm: 40, blows: 'in', directionKnown: true, fromSide: 'xMin' });

describe('S4 air in equals air out (own case, a fan in on one opening, two more open)', () => {
  it('volume flow in = the flows out, within 2 %', async () => {
    const sim = settle(await fannedOwnCase());
    const flows = sim.openingFlows();
    expect(flows).toHaveLength(3);
    const inM3s = flows.filter((f) => f.inM3s > 0).reduce((s, f) => s + f.inM3s, 0);
    const outM3s = -flows.filter((f) => f.inM3s < 0).reduce((s, f) => s + f.inM3s, 0);
    expect(inM3s).toBeGreaterThan(0);
    expect(relErr(outM3s, inM3s)).toBeLessThan(0.02);
  }, 120_000);
});

describe('S5 heat in equals heat out', () => {
  const books = (sim: Sim031, d: Device) => {
    const b = sim.heatBooks();
    expect(b.partsW).toBeCloseTo(d.parts.reduce((w, p) => w + p.watts, 0), 9);
    expect(b.lossesW.carriedOutByAir).toBeGreaterThan(0);
    const out = Object.values(b.lossesW).reduce((s, w) => s + w, 0);
    expect(relErr(out, b.partsW)).toBeLessThan(0.01);
  };
  it('own case with a fan', async () => { const d = await fannedOwnCase(); books(settle(d), d); }, 120_000);
  it('open air with a fan across', () => { const d = fanAcross(openAirDemo()); books(settle(d), d); }, 120_000);
});

// ---- S6, S7, S8: open air ---------------------------------------------------------------------------------------------

describe('S6 open air with a fan across and nothing tall: no walls the person cannot see', () => {
  const flat = () => fanAcross({ ...openAirDemo(), parts: demoDevice().parts.map((p) => ({ ...p, heightMm: 1 })) });
  it('air over the board within 2 % of the set speed, and the film coefficient within 3 % of the flat plate', () => {
    const d = flat(), sim = settle(d), a = sim.fields().air;
    expect(api.surroundingsOf(d)).toBe('open_air');
    expect(d.inletMps).toBeGreaterThan(0);
    for (let j = 0; j < a.ny; j++) for (let i = 0; i < a.nx; i++) {
      const x = a.originMm[0] + (i + 0.5) * a.dMm, y = a.originMm[1] + (j + 0.5) * a.dMm;
      if (x < 0 || x > d.board.lengthMm || y < 0 || y > d.board.widthMm) continue;
      expect(relErr(a.speed[j * a.nx + i], d.inletMps), `cell at ${x.toFixed(1)}, ${y.toFixed(1)} mm`).toBeLessThan(0.02);
    }
    // Laminar flat plate, mean over the plate: h = 0.664 Re^½ Pr^⅓ k/L, for air 3.9 √(V/L).
    expect(relErr(sim.meanTopFilmWm2K(), 3.9 * Math.sqrt(d.inletMps / (d.board.lengthMm * 1e-3)))).toBeLessThan(0.03);
  }, 120_000);
});

/** Steady ΔT of a lumped horizontal plate losing P watts from both faces to still air and by radiation, K. */
function lumpedStillAirDeltaK(watts: number, lengthM: number, widthM: number, roomC: number): number {
  const A = lengthM * widthM, L = A / (2 * (lengthM + widthM)), sigma = 5.670e-8, eps = 0.9, g = 9.81;
  const k = 0.0263, nu = 1.589e-5, alpha = 2.25e-5; // air near 300 K
  const lossW = (dT: number) => {
    const Tinf = roomC + 273.15, Ts = Tinf + dT, beta = 2 / (Ts + Tinf);
    const Ra = Math.max(1e4, (g * beta * dT * L ** 3) / (nu * alpha));
    const hUp = (0.54 * Ra ** 0.25 * k) / L, hDown = (0.27 * Ra ** 0.25 * k) / L;
    const hRad = eps * sigma * (Ts * Ts + Tinf * Tinf) * (Ts + Tinf);
    return A * dT * (hUp + hDown + 2 * hRad);
  };
  let lo = 0, hi = 500;
  for (let n = 0; n < 100; n++) { const mid = (lo + hi) / 2; if (lossW(mid) > watts) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}

describe('S7 open air in a still room: the board settles where the plate correlations say', () => {
  it('one 1 W part on the demo board: mean board rise within 10 % of the lumped plate', () => {
    const base = openAirDemo();
    const d: Device = { ...base, traces: [], parts: base.parts.map((p) => ({ ...p, watts: p.id === 'mcu' ? 1 : 0 })) };
    const sim = settle(d), t = sim.fields().board.tempC;
    const meanRise = t.reduce((s, v) => s + v, 0) / t.length - d.airC;
    const want = lumpedStillAirDeltaK(1, d.board.lengthMm * 1e-3, d.board.widthMm * 1e-3, d.airC);
    expect(relErr(meanRise, want)).toBeLessThan(0.1);
  }, 120_000);
});

describe('S8 the order the physics must keep (demo board)', () => {
  it('sealed starter box > open air, still room > open air, fan across', () => {
    const hot = (d: Device) => settle(d).readings().hottest.c;
    const sealed = hot(withVenting(demoDevice(), 'sealed')), still = hot(openAirDemo()), blown = hot(fanAcross(openAirDemo()));
    expect(sealed).toBeGreaterThan(still);
    expect(still).toBeGreaterThan(blown);
  }, 180_000);
});

// ---- S9: defaults, labels, files, the agent -------------------------------------------------------------------------

function agentEnv(): AgentEnv {
  return {
    point: async () => {}, pointEl: async () => false, click() {}, hold() {},
    frame: () => new Promise((r) => setTimeout(r, 16)), settle: async () => true, aborted: () => false,
    cardLanguage: () => 'root = Bench(...)', checkScreen: () => [], fixButton: () => null, lensButton: () => null, screenTitle: () => null,
  } as unknown as AgentEnv;
}

describe('S9 defaults, labels, scene files and the agent', () => {
  beforeEach(() => deviceStore.reset());

  it('a board dropped in with no case of its own starts in open air; the demo is the labeled starter box', () => {
    expect(api.surroundingsOf(kicad('ecc83-pp.kicad_pcb', demoDevice()).device)).toBe('open_air');
    expect(api.surroundingsOf(demoDevice())).toBe('starter_box');
    expect(api.SURROUNDINGS_LABEL.starter_box).toMatch(/starter box/i);
    expect(api.SURROUNDINGS_LABEL.open_air).toMatch(/open air/i);
    expect(api.SURROUNDINGS_LABEL.open_air).not.toMatch(/starter/i);
    expect(api.SURROUNDINGS_LABEL.own_case).not.toMatch(/starter/i);
  });

  it('each choice survives save and reload; a 0.3.0 file (no surroundings) opens as the starter box', async () => {
    const { device: cased } = await ownCase(demoCase('saved', DEMO_VENT_SLOTS));
    for (const d of [demoDevice(), openAirDemo(), cased]) expect(api.surroundingsOf(sceneFromJson(sceneToJson(d)).device)).toBe(api.surroundingsOf(d));
    const old = JSON.parse(sceneToJson(openAirDemo()));
    delete old.device.surroundings;
    expect(api.surroundingsOf(sceneFromJson(JSON.stringify(old)).device)).toBe('starter_box');
  });

  it('the agent reads and sets the surroundings, and is refused own case with no case', async () => {
    await runTool('set_case', { surroundings: 'open_air' }, agentEnv());
    expect(api.surroundingsOf(deviceStore.get().device)).toBe('open_air');
    expect((snapshot().case as { surroundings?: string }).surroundings).toBe('open_air');
    await expect(runTool('set_case', { surroundings: 'own_case' }, agentEnv())).rejects.toThrow(/case/i);
  }, 10_000);
});

// ---- S10: fail fast, no silent swap to the box ------------------------------------------------------------------------

describe('S10 nothing falls back to the starter box without saying so', () => {
  it('own case cannot be picked without a case', () => {
    expect(() => api.withSurroundings(openAirDemo(), 'own_case')).toThrow(/case/i);
  });

  it('a new board the case does not reach round goes to open air and says why', async () => {
    const { device: cased } = await ownCase(demoCase('small', DEMO_VENT_SLOTS));
    const r = kicad('pic_programmer.kicad_pcb', cased); // 160 x 99 mm: the 106 x 72 mm case can't hold it
    expect(api.surroundingsOf(r.device)).toBe('open_air');
    expect(r.notes.join(' ')).toMatch(/open air/i);
  });

  it('a scene file whose case shape is missing opens in open air and says so', async () => {
    const { device: cased } = await ownCase(demoCase('lost', DEMO_VENT_SLOTS));
    const file = JSON.parse(sceneToJson(cased));
    delete file.enclosureMesh;
    const back = sceneFromJson(JSON.stringify(file));
    expect(api.surroundingsOf(back.device)).toBe('open_air');
    expect(back.notes.join(' ')).toMatch(/open air/i);
  });
});

// ---- S11: what it costs ----------------------------------------------------------------------------------------------

describe('S11 the own-case solve costs at most 1.6 × the starter box', () => {
  it('cells and time for 100 ticks, best of two, in the same run', async () => {
    const { device: cased } = await ownCase(demoCase('cost', DEMO_VENT_SLOTS));
    const own = api.withFan(cased, { ...demoFanned().fan!, onOpening: openingOn(cased, 'xMin') }), box = demoFanned();
    const timed = (d: Device) => {
      let best = Infinity, cells = 0;
      for (let run = 0; run < 2; run++) {
        const sim = sim031(d), t0 = performance.now();
        for (let n = 0; n < 100; n++) sim.tick(baseline.flowSteps, baseline.heatSweeps);
        best = Math.min(best, performance.now() - t0);
        cells = insideAir(sim, d).cells;
      }
      return { best, cells };
    };
    const b = timed(box), o = timed(own);
    expect(o.cells).toBeLessThanOrEqual(1.6 * b.cells);
    expect(o.best).toBeLessThanOrEqual(1.6 * b.best);
  }, 120_000);
});
