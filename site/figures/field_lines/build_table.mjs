/**
 * Turns the solved plane (solve_dipole_field_lines.ts) into the small table that site/assets/field-lines.<hash>.js draws from.
 *
 *   node site/figures/field_lines/build_table.mjs <dir with dipole-plane.json>
 *
 * Writes the table into site/assets/field-lines.<hash>.js and prints how closely the lines follow the solved E field. It holds
 * psi = rho H_phi / j on one quarter of the plane, with the traveling wave exp(-j k r) divided out so a sample
 * every eighth of a wavelength is enough, scaled so the strongest value is 127.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LIGHT_MM_GHZ = 299.792458;
const SAMPLES_PER_WAVELENGTH = 8;
/** As far as the page shows, along the dipole and away from it, in wavelengths. */
const REACH = { axial: 2.5, rho: 4.5 };
const ASSETS = new URL('../../assets/', import.meta.url);

const plane = JSON.parse(readFileSync(join(process.argv[2], 'dipole-plane.json'), 'utf8'));
const { x_mm: x, y_mm: y } = plane;
const nx = x.length;
const wavelengthMm = LIGHT_MM_GHZ / plane.frequency_ghz;
const k = (2 * Math.PI) / wavelengthMm;
const midpoints = (lines) => lines.map((v, n) => (n + 1 < lines.length ? (v + lines[n + 1]) / 2 : v));
const [xHalf, yHalf] = [midpoints(x), midpoints(y)];

const cellBelow = (lines, at) => {
  let n = 0;
  while (n < lines.length - 2 && lines[n + 1] <= at) n++;
  return [n, (at - lines[n]) / (lines[n + 1] - lines[n])];
};
const sample = (values, xLines, yLines, xMm, yMm) => {
  const [i, u] = cellBelow(xLines, xMm);
  const [j, v] = cellBelow(yLines, yMm);
  const at = (a, b) => values[a + nx * b];
  return (1 - v) * ((1 - u) * at(i, j) + u * at(i + 1, j)) + v * ((1 - u) * at(i, j + 1) + u * at(i + 1, j + 1));
};
/** psi at (axial, rho), averaged over the four mirrored quarters. Hz changes sign across the axis; rho keeps psi even. */
const psi = (axialMm, rhoMm) => {
  let hRe = 0, hIm = 0;
  for (const a of [axialMm, -axialMm]) for (const side of [1, -1]) {
    hRe += (side * sample(plane.hz.re, xHalf, yHalf, a, side * rhoMm)) / 4;
    hIm += (side * sample(plane.hz.im, xHalf, yHalf, a, side * rhoMm)) / 4;
  }
  return [rhoMm * hIm, -rhoMm * hRe]; // times 1 / j
};

const count = (lines, reach) => {
  const solved = Math.min(-lines[1], lines[lines.length - 3]) / wavelengthMm;
  if (solved < reach) throw new Error(`the solve reaches ${solved.toFixed(2)} wavelengths, the page needs ${reach}`);
  return reach * SAMPLES_PER_WAVELENGTH + 1;
};
const [axialCount, rhoCount] = [count(x, REACH.axial), count(y, REACH.rho)];
const samples = [];
for (let r = 0; r < rhoCount; r++) for (let a = 0; a < axialCount; a++) {
  const [axialMm, rhoMm] = [(a * wavelengthMm) / SAMPLES_PER_WAVELENGTH, (r * wavelengthMm) / SAMPLES_PER_WAVELENGTH];
  const [re, im] = psi(axialMm, rhoMm);
  const phase = k * Math.hypot(axialMm, rhoMm);
  samples.push(re * Math.cos(phase) - im * Math.sin(phase), re * Math.sin(phase) + im * Math.cos(phase));
}
const largest = samples.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
const bytes = Int8Array.from(samples, (v) => Math.round((127 * v) / largest));

// E should run along the contours of psi. Compare directions where E is not near zero, over one period.
const errorsDeg = [];
for (let t = 0; t < 12; t++) {
  const [cosine, sine] = [Math.cos((2 * Math.PI * t) / 12), Math.sin((2 * Math.PI * t) / 12)];
  const now = (part) => (axial, rho, lines) => sample(plane[part].re, ...lines, axial, rho) * cosine - sample(plane[part].im, ...lines, axial, rho) * sine;
  const vectors = [];
  for (let axial = -200; axial <= 200; axial += 12.5) for (let rho = 40; rho <= 380; rho += 12.5) {
    const ex = now('ex')(axial, rho, [xHalf, y]), ey = now('ey')(axial, rho, [x, yHalf]);
    const step = 3;
    const value = (a, r) => { const [re, im] = psi(a, r); return re * cosine - im * sine; };
    const gx = value(axial + step, rho) - value(axial - step, rho), gy = value(axial, rho + step) - value(axial, rho - step);
    vectors.push({ size: Math.hypot(ex, ey) * rho, off: Math.abs((ex * gx + ey * gy) / (Math.hypot(ex, ey) * Math.hypot(gx, gy))) });
  }
  const strongest = Math.max(...vectors.map((v) => v.size));
  for (const v of vectors) if (v.size > 0.1 * strongest) errorsDeg.push((Math.asin(Math.min(1, v.off)) * 180) / Math.PI);
}
errorsDeg.sort((a, b) => a - b);
const percentile = (p) => errorsDeg[Math.floor(p * (errorsDeg.length - 1))].toFixed(1);
const table = JSON.stringify({ samplesPerWavelength: SAMPLES_PER_WAVELENGTH, axialCount, rhoCount, psi: Buffer.from(bytes.buffer).toString('base64') });
const drawingCode = readdirSync(ASSETS).filter((name) => /^field-lines\.[0-9a-f]{8}\.js$/.test(name));
if (drawingCode.length !== 1) throw new Error(`expected one site/assets/field-lines.<hash>.js, found ${drawingCode.length}`);
const code = readFileSync(new URL(drawingCode[0], ASSETS), 'utf8');
const tableLine = /^const TABLE = .*;$/m;
if (!tableLine.test(code)) throw new Error(`no TABLE line in site/assets/${drawingCode[0]}`);
const updatedCode = code.replace(tableLine, () => `const TABLE = ${table};`);
const named = `field-lines.${createHash('sha256').update(updatedCode).digest('hex').slice(0, 8)}.js`;
writeFileSync(new URL(named, ASSETS), updatedCode);
if (named !== drawingCode[0]) {
  rmSync(new URL(drawingCode[0], ASSETS));
  console.log(`renamed ${drawingCode[0]} to ${named}: update site/index.html`);
}
console.log(`table ${axialCount} x ${rhoCount}; lines against solved E: median ${percentile(0.5)} deg, 95 % within ${percentile(0.95)} deg (${errorsDeg.length} points)`);
