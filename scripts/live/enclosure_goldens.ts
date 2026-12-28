/**
 * Captures the 0.3.0 starter box's results, so 0.3.1's labeled starter box can be held to them
 * (tests/live_enclosure_acceptance.test.ts, check S1). Run once on the 0.3.0 code: `tsx scripts/live/enclosure_goldens.ts`.
 * Never regenerate it on 0.3.1 code: that would hold the new code to itself.
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { DeviceSim, demoDevice, withVenting, type Device } from '../../src/live/device/device';
import { applyMove } from '../../src/live/device/moves';
import { importKicad } from '../../src/live/device/kicad';

const TICKS = 1500, FLOW_STEPS = 20, HEAT_SWEEPS = 40;

const withFan = (d: Device) => applyMove(d, { kind: 'fan' } as never) as Device;
const kicadBoard = (file: string, base: Device) =>
  importKicad(readFileSync(new URL(`../../tests/fixtures/live/kicad/${file}`, import.meta.url), 'utf8'), base).device;

export const STARTER_BOX_SCENARIOS: Record<string, () => Device> = {
  demo_few_vents: () => demoDevice(),
  demo_open: () => withVenting(demoDevice(), 'open'),
  demo_sealed: () => withVenting(demoDevice(), 'sealed'),
  demo_fan: () => withFan(demoDevice()),
  pic_programmer_fan: () => kicadBoard('pic_programmer.kicad_pcb', withFan(demoDevice())),
};

function settle(d: Device) {
  const sim = new DeviceSim(d);
  for (let n = 0; n < TICKS; n++) sim.tick(FLOW_STEPS, HEAT_SWEEPS);
  const r = sim.readings(), air = sim.fields().air;
  let speedSum = 0, open = 0;
  for (let k = 0; k < air.speed.length; k++) if (!air.solid[k]) { speedSum += air.speed[k]; open++; }
  const round = (v: number, places = 4) => Number(v.toFixed(places));
  return {
    partTempC: Object.fromEntries(Object.entries(r.partTempC).map(([id, c]) => [id, round(c)])),
    hottestC: round(r.hottest.c),
    caseAirC: round(r.caseAirC),
    airPeakMps: round(r.airPeakMps),
    airMeanMps: round(open ? speedSum / open : 0),
  };
}

const commit = execSync('git rev-parse --short HEAD').toString().trim();
const out = { capturedFrom: commit, ticks: TICKS, flowSteps: FLOW_STEPS, heatSweeps: HEAT_SWEEPS, scenarios: Object.fromEntries(Object.entries(STARTER_BOX_SCENARIOS).map(([name, make]) => [name, settle(make())])) };
writeFileSync(new URL('../../tests/fixtures/live/enclosure/starter_box_0.3.0.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
