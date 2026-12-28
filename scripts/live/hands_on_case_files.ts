/**
 * Writes the case files for the 0.3.1 hands-on check (docs/research/live-enclosure/HANDS-ON.md) as ASCII STL, which
 * names no unit: every realistic case in millimeters, plus the vented demo case drawn in centimeters and in inches, and
 * the case for Live's up-front board (the SparkFun ESP32 Thing) that the 0.3.1 video drops, in millimeters and drawn
 * in centimeters for the one-tap unit shot.
 * Usage: npx tsx scripts/live/hands_on_case_files.ts <output folder>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { esp32ThingCase, realisticCases, ventedShelledBox, type Triangle } from '../../tests/fixtures/live/enclosure/realistic_cases';

const outputFolder = process.argv[2];
if (!outputFolder) throw new Error('Give the output folder: npx tsx scripts/live/hands_on_case_files.ts <folder>');
mkdirSync(outputFolder, { recursive: true });

function asciiStl(name: string, triangles: Triangle[]): string {
  const facets = triangles.map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`);
  return `solid ${name}\n${facets.join('\n')}\nendsolid ${name}\n`;
}

function scaled(triangles: Triangle[], factor: number): Triangle[] {
  return triangles.map((triangle) => triangle.map((point) => point.map((value) => value * factor)) as Triangle);
}

const filesToWrite: { fileName: string; triangles: Triangle[] }[] = realisticCases().map((realisticCase) => ({
  fileName: `mm-${realisticCase.name.replace(/[^A-Za-z0-9]+/g, '-')}.stl`,
  triangles: realisticCase.triangles,
}));
filesToWrite.push({ fileName: 'guess-vented-demo-case-drawn-in-cm.stl', triangles: scaled(ventedShelledBox(), 1 / 10) });
filesToWrite.push({ fileName: 'guess-vented-demo-case-drawn-in-inches.stl', triangles: scaled(ventedShelledBox(), 1 / 25.4) });
filesToWrite.push({ fileName: 'video-esp32-thing-case.stl', triangles: esp32ThingCase() });
filesToWrite.push({ fileName: 'video-esp32-thing-case-drawn-in-cm.stl', triangles: scaled(esp32ThingCase(), 1 / 10) });

for (const { fileName, triangles } of filesToWrite) {
  writeFileSync(join(outputFolder, fileName), asciiStl(fileName, triangles));
  console.log(`${fileName}: ${triangles.length} triangles`);
}
