/**
 * Live 0.3.1 laptop check, point 5 (docs/research/live-enclosure/LAPTOP-BATCH-RESULTS.md): with the 30 mm fan put on
 * the left vent of the ESP32 Thing's video case, the Heat legend read 25 to 74 °C, above the 72 °C the board had
 * settled at without the fan, while U2 and U3 read about 54 °C.
 *
 * The scale's top holds while you stay in the view, on purpose (heat_scale.ts), so the fan reads as cooler colors on
 * the scale the board had before it, and the legend says the hottest now under it. What the hold must not keep is the
 * bump right after the fan goes on: the case's air starts again, and for a few paints the board's peak rises 2 to 6 °C
 * before the moving air cools it. These run the repo's own sims on the demo board in that case, stepped and painted as
 * the scene does (its air steps a frame in the Heat view, a paint every third frame), and read the legend's top from
 * the scene's own hold, next to the hold before this fix (ed40a84d), emulated here.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { heatHoldFor, heldHeatTop, hottestNowNote, PEAK_KEPT_STEPS, type HeatScaleHold } from '../src/live/device/heat_scale';
import { openFiles } from '../src/live/device/open_file';
import { deviceStore } from '../src/live/device/state';
import { esp32ThingCase, stlFile } from './fixtures/live/enclosure/realistic_cases';

const SCENE = readFileSync(new URL('../src/live/device/scene3d.tsx', import.meta.url), 'utf8');
/** The scene's frame loop, as written. */
const LOOP = SCENE.slice(SCENE.indexOf('const loop = (now: number) => {'), SCENE.indexOf('raf = requestAnimationFrame(loop);\n    return () =>'));

/** The board's hottest cell now, as the scene paints it. */
function boardPeakC(): number {
  const b = deviceStore.sim.fields().board;
  let peak = -Infinity;
  for (let k = 0; k < b.nx * b.ny; k++) peak = Math.max(peak, b.tempC[k]);
  return peak;
}

/** The hold the scene had before this fix (ed40a84d), once settled: the top is the highest peak painted since. */
const oldHeldTop = (hold: { hi: number }, peakC: number) => (hold.hi = Math.max(peakC, hold.hi));

interface Paint { topC: number; oldTopC: number; peakC: number; note: string }

/** Run the scene's loop for this many frames in the Heat view, with airSteps and heatSweeps a frame (a full-speed
 *  desktop: 6 and 12; a phone: 3 and 12; the slowest machine: 1 and 2), and at each paint the legend's top, the old
 *  hold's top, the board's peak and the note under the legend. */
function frames(count: number, airSteps: number, heatSweeps: number, hold: HeatScaleHold, old: { hi: number }, clock: { airSteps: number }) {
  const paints: Paint[] = [];
  for (let frame = 1; frame <= count; frame++) {
    deviceStore.sim.tick(airSteps, heatSweeps, 4);
    clock.airSteps += airSteps;
    if (frame % 3 !== 0) continue;
    const d = deviceStore.get().device, peakC = boardPeakC();
    const topC = heldHeatTop(hold, peakC, `${d.airC}|${d.sunWm2 ?? 0}`, clock.airSteps);
    paints.push({ topC, oldTopC: oldHeldTop(old, peakC), peakC, note: hottestNowNote(topC, peakC) });
  }
  return paints;
}

const say = (label: string, paints: Paint[]) => {
  const every = Math.max(1, Math.floor(paints.length / 8));
  console.log(`${label}: ${paints.filter((_, i) => i < 6 || i % every === 0).map((p) => `legend top ${p.topC.toFixed(1)}, old ${p.oldTopC.toFixed(1)} (board ${p.peakC.toFixed(1)})${p.note ? ` "${p.note}"` : ''}`).join(', ')}`);
};

describe('Live 0.3.1 laptop check, point 5: the Heat legend holds the settled top across the fan, not the bump after it', () => {
  beforeAll(async () => {
    deviceStore.reset();
    deviceStore.setLens('heat');
    const [opened] = await openFiles([stlFile('video esp32 thing case', esp32ThingCase())]);
    expect(opened.error).toBeUndefined();
  }, 120_000);

  it.each([
    { name: 'a full-speed desktop (6 air steps and 12 heat sweeps a frame)', airSteps: 6, heatSweeps: 12 },
    { name: 'a phone (3 air steps and 12 heat sweeps a frame)', airSteps: 3, heatSweeps: 12 },
    { name: 'the slowest machine (1 air step and 2 heat sweeps a frame)', airSteps: 1, heatSweeps: 2 },
  ])('on $name, the legend keeps the case\'s settled top once the fan is on, after a moment, and says the hottest now', ({ airSteps, heatSweeps }) => {
    if (deviceStore.get().device.fan) deviceStore.undo();
    // The case alone, settled at full speed (it heats from open air's 46 °C to about 72 °C), the legend's top following.
    const hold = heatHoldFor(null, 'heat', deviceStore.get().generation), old = { hi: -Infinity }, clock = { airSteps: 0 };
    const caseRise = frames(1500, 6, 12, hold, old, clock);
    const settledC = caseRise.at(-1)!.peakC;
    say('Case, no fan', caseRise);
    expect(deviceStore.get().device.fan ?? null).toBeNull();
    expect(settledC).toBeGreaterThan(70);
    // While the board heats, the top follows it up: nothing drawn runs past the scale's end, and no note shows.
    for (const p of caseRise) expect(p.topC).toBeGreaterThanOrEqual(p.peakC);
    expect(caseRise.at(-1)!.note).toBe('');
    const keptTopC = hold.top;
    expect(Math.abs(keptTopC - settledC)).toBeLessThan(0.2);

    deviceStore.apply({ kind: 'fan' });
    expect(deviceStore.get().device.fan).toMatchObject({ onOpening: 0, blows: 'in', sizeMm: 30 });
    const fanned = frames((6 / airSteps) * 450, airSteps, heatSweeps, hold, old, clock);
    say('Fan on', fanned);
    // The board's peak bumps above where it had settled for a moment, then the air cools it to about 54 °C.
    expect(Math.max(...fanned.map((p) => p.peakC))).toBeGreaterThan(settledC + 1);
    expect(fanned.at(-1)!.peakC).toBeLessThan(settledC - 15);
    // The scale follows the bump while it lasts (nothing drawn runs past its end), then, after a moment, keeps the
    // case's settled top through the rest: the fan reads as cooler colors on the scale the board had.
    for (const p of fanned) expect(p.topC).toBeGreaterThanOrEqual(p.peakC);
    const bumpPaints = fanned.findIndex((p) => p.peakC < keptTopC);
    expect(bumpPaints * 3 * airSteps, 'the air steps the bump lasts').toBeLessThan(PEAK_KEPT_STEPS);
    const afterBump = fanned.slice(bumpPaints);
    for (const p of afterBump) expect(p.topC).toBe(keptTopC);
    // The hold before this fix fails that: it kept the bump's peak as the top, so the legend read 74 °C or more.
    expect(afterBump.every((p) => p.oldTopC === keptTopC), 'the old hold keeps the settled top').toBe(false);
    expect(afterBump.at(-1)!.oldTopC).toBeGreaterThan(keptTopC + 2);
    // Under the held 72 °C top, the legend names the board's hottest now.
    expect(fanned.at(-1)!.note).toBe(`Hottest now ${fanned.at(-1)!.peakC.toFixed(0)} °C`);
    expect(fanned.at(-1)!.note).toMatch(/^Hottest now 5\d °C$/);
  }, 300_000);
});

describe('The note under the Heat legend: the hottest now, while the scale\'s top is held above it', () => {
  it('shows once the top is more than 2 °C above the board\'s peak, in whole °C', () => {
    expect(hottestNowNote(72.0, 54.2)).toBe('Hottest now 54 °C');
    expect(hottestNowNote(72.0, 69.6)).toBe('Hottest now 70 °C');
    expect(hottestNowNote(72.0, 70.0)).toBe('');
    expect(hottestNowNote(72.0, 72.0)).toBe('');
    // A top that follows the board (rising, or a bump above the kept top) says nothing more.
    expect(hottestNowNote(74.6, 74.6)).toBe('');
  });

  it('the scene writes it into the legend\'s note slot in the Heat and All views, from the held top and the peak it painted', () => {
    expect(LOOP).toMatch(/if \(lensShown === 'heat' \|\| lensShown === 'all'\) \{ lo = [^\n]*; hi = `\$\{scale\.hi\.toFixed\(0\)\} °C`; note = scale\.heatNote; \}/);
    expect(SCENE).toMatch(/const peakNow = hi;\n\s*if \(heat\) hi = heldHeatTop\(/);
    expect(SCENE).toContain('scale.lo = lo; scale.hi = lo + span; if (heat) scale.heatNote = hottestNowNote(hi, peakNow);');
    expect(LOOP).toContain('legendNote.current.textContent = note;');
  });
});

describe('The Heat scale starts afresh on another view or another board', () => {
  /** A hold set by a board settled at 72 °C in the Heat view, now cooled to 54.2 °C under it. */
  const settledHold = (generation: number) => {
    const hold = heatHoldFor(null, 'heat', generation);
    for (let step = 0; step <= 2 * PEAK_KEPT_STEPS; step += 18) heldHeatTop(hold, 72, '25|0', step);
    expect(heldHeatTop(hold, 54.2, '25|0', 2 * PEAK_KEPT_STEPS + 18)).toBe(72);
    return hold;
  };

  it('keeps the same hold while the view and the board stay', () => {
    const hold = settledHold(0);
    expect(heatHoldFor(hold, 'heat', 0)).toBe(hold);
  });

  it('back in Heat after another view, with nothing painted under it (reduced motion), it reads the cooler board', () => {
    let hold = settledHold(0);
    // Before this fix the hold reset only when heat was painted under another view, so with no cross-fade (reduced
    // motion) the old top came back with the view: the same hold, painted again.
    expect(heldHeatTop(hold, 54.2, '25|0', 400)).toBe(72);
    // Now the loop asks every frame: one frame in Radio, then Heat again.
    hold = heatHoldFor(hold, 'radio', 0);
    hold = heatHoldFor(hold, 'heat', 0);
    expect(heldHeatTop(hold, 54.2, '25|0', 418)).toBe(54.2);
  });

  it('after Start over or a new board loaded in Heat (a new generation), it reads that board', () => {
    const hold = heatHoldFor(settledHold(3), 'heat', 4);
    expect(heldHeatTop(hold, 41.5, '25|0', 400)).toBe(41.5);
  });

  it('the scene\'s loop asks for the hold every frame, with the view on show and the store\'s generation, before painting', () => {
    const ask = LOOP.indexOf('const heatHold = heatHoldFor(scaleHold.heat, lensShown, deviceStore.get().generation);');
    expect(ask).toBeGreaterThan(LOOP.indexOf('if (lensNow !== lensShown) {'));
    expect(ask).toBeLessThan(LOOP.indexOf('paint(fields, mix)'));
    expect(LOOP).toContain('if (heatHold !== scaleHold.heat) { scaleHold.heat = heatHold; scaleHold.flex.key = \'\'; }');
  });
});

describe('The scene counts the air\'s steps the heat hold reads', () => {
  it('the loop adds each frame\'s air steps, the same number it hands the sims, to airStepsRun, and the paint reads it', () => {
    expect(LOOP).toMatch(/const airSteps = Math\.max\(1, [^\n]*\);\n\s*deviceStore\.sim\.tick\(airSteps, [^\n]*\);\n\s*airStepsRun \+= airSteps;/);
    expect(SCENE.match(/airStepsRun \+=/g)).toHaveLength(1);
    expect(SCENE).toContain('let airStepsRun = 0;');
    expect(SCENE).toContain('heldHeatTop(scaleHold.heat, hi, `${d.airC}|${d.sunWm2 ?? 0}`, airStepsRun)');
  });

  it('the hold needs the count to move: with a stuck count it keeps nothing, and the top falls with the board', () => {
    const run = (stepsPerPaint: number) => {
      const hold = heatHoldFor(null, 'heat', 0);
      let step = 0;
      // The board heats from 41 to 72 °C and stays there, then a fan cools it to 54 °C.
      for (let peak = 41; peak <= 72; peak++) heldHeatTop(hold, peak, '25|0', (step += stepsPerPaint));
      for (let paint = 0; paint < 20; paint++) heldHeatTop(hold, 72, '25|0', (step += stepsPerPaint));
      return heldHeatTop(hold, 54, '25|0', (step += stepsPerPaint));
    };
    expect(run(18)).toBe(72);
    expect(run(0)).toBe(54);
  });
});
