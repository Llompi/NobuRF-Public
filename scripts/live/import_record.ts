/**
 * Open one board file the way a drop on the bench does and record what the import gave: size, layers, parts, screws,
 * the antenna, and the read, guessed and left-out lines. Shared by the board corpus runners.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { openFiles } from '../../src/live/device/open_file';
import { deviceStore } from '../../src/live/device/state';

const round2 = (v: number) => Math.round(v * 100) / 100;

export async function recordImport(path: string, label: string) {
  const file = new File([readFileSync(path)], basename(path));
  const started = performance.now();
  const [one] = await openFiles([file]);
  const ms = Math.round(performance.now() - started);
  if (!one.opened) return { file: label, ms, error: one.error };
  const d = deviceStore.get().device;
  return {
    file: label, ms,
    boardMm: [d.board.lengthMm, d.board.widthMm, d.board.thicknessMm].map(round2),
    copperLayers: d.board.copperLayers, parts: d.parts.length, screws: d.screws.length,
    antenna: d.hasAntenna ? { found: true, patchAtMm: [round2(d.antenna.xMm), round2(d.antenna.yMm)] } : { found: false },
    read: one.opened.report.read, guessed: one.opened.report.guessed, skipped: one.opened.report.skipped,
  };
}
