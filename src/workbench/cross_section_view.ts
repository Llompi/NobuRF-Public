/**
 * The Line view's "2D FEM cross-section" panel: runs the cross-section solve
 * (cross_section.ts) in a worker whenever the project changes while the view
 * is open, drops a running solve the moment the project changes under it,
 * and shows the numbers, the mesh error bar and a picture of the mode beside
 * the FDTD line fit.
 */
import { MAGNITUDE_SCALE, srgbLut } from '../viewer/colormap';
import { escapeHtml } from '../ui/format';
import { formatErrorBar, formatLoss, formatPercent, percentDifference, rowAt, zPiComparison, type CrossSectionReport, type CrossSectionStep, type CutChoice, type SectionPicture } from './cross_section';
import type { CrossSectionReply, CrossSectionRequest } from './cross_section_worker';
import type { LineFromFields } from './line_analysis';
import type { Project } from '../project/schema';

const LUT = srgbLut(MAGNITUDE_SCALE);
/** Raster width the worker samples the picture at, px: sharp at twice the panel's width. */
const PICTURE_WIDTH_PX = 640;
/** Wait this long after the last edit before solving: typing a value is several edits. */
const DEBOUNCE_MS = 600;
const STEP_WORDS: Record<CrossSectionStep, string> = {
  mesh: 'Cutting the section and meshing it',
  solve: 'Solving the modes at each frequency',
  check: 'Solving again on a mesh twice as fine, for the error bar',
  picture: 'Drawing the mode',
};
const STEP_ORDER: CrossSectionStep[] = ['mesh', 'solve', 'check', 'picture'];

export interface CrossSectionElements {
  status: HTMLElement;
  picture: HTMLCanvasElement;
  caption: HTMLElement;
  table: HTMLTableElement;
  facts: HTMLElement;
  notes: HTMLElement;
}

type Shown =
  | { kind: 'idle' }
  | { kind: 'running'; step: CrossSectionStep; startedMs: number }
  | { kind: 'done'; report: CrossSectionReport; picture: SectionPicture; solveMs: number }
  | { kind: 'error'; message: string };

export class CrossSectionPanel {
  /** The project and cut the shown (or running) solve is for. */
  private key = '';
  private worker: Worker | null = null;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private shown: Shown = { kind: 'idle' };
  private fit: LineFromFields[] | null = null;

  constructor(private readonly el: CrossSectionElements) {}

  /**
   * The project the view now shows. A different one than the last solve's
   * drops that solve at once; a new solve starts (after a short pause for
   * typing) only while the view is open.
   */
  update(project: Project | null, cut: CutChoice, viewOpen: boolean): void {
    const key = project && cut.ok ? JSON.stringify([project, cut]) : `unavailable:${cut.ok ? '' : cut.reason}`;
    if (key !== this.key) {
      this.stop();
      this.key = key;
      if (!project || !cut.ok) {
        this.shown = { kind: 'error', message: cut.ok ? 'The project needs a fix before its cross-section can be solved.' : cut.reason };
        return this.render();
      }
      this.shown = { kind: 'idle' };
      this.render();
    }
    if (!viewOpen && this.debounce) {
      // Left the tab before the pause ended: start nothing nobody is looking at.
      clearTimeout(this.debounce);
      this.debounce = null;
    }
    if (!viewOpen || !project || !cut.ok || this.shown.kind !== 'idle' || this.debounce) return;
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.start(project, cut);
    }, DEBOUNCE_MS);
  }

  /** The FDTD line fit to compare with, row by row; null when there is none to trust. */
  setFdtdFit(fit: LineFromFields[] | null): void {
    this.fit = fit;
    if (this.shown.kind === 'done') this.render();
  }

  private start(project: Project, cut: Extract<CutChoice, { ok: true }>): void {
    const worker = new Worker(new URL('./cross_section_worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    this.shown = { kind: 'running', step: 'mesh', startedMs: performance.now() };
    this.ticker = setInterval(() => this.renderStatus(), 1000);
    worker.onmessage = (event: MessageEvent<CrossSectionReply>) => {
      if (this.worker !== worker) return;
      const reply = event.data;
      if (reply.type === 'step') {
        if (this.shown.kind === 'running') this.shown.step = reply.step;
        return this.renderStatus();
      }
      this.stop();
      this.shown = reply.type === 'done' ? { kind: 'done', report: reply.report, picture: reply.picture, solveMs: reply.solveMs } : { kind: 'error', message: reply.message };
      this.render();
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      this.stop();
      this.shown = { kind: 'error', message: event.message || 'The cross-section solver stopped unexpectedly.' };
      this.render();
    };
    const request: CrossSectionRequest = { projectText: JSON.stringify(project), cut, pictureWidthPx: PICTURE_WIDTH_PX };
    worker.postMessage(request);
    this.render();
  }

  /** Ends a running or pending solve; what it would have shown is dropped. */
  private stop(): void {
    this.worker?.terminate();
    this.worker = null;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = null;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  private renderStatus(): void {
    const s = this.shown;
    if (s.kind !== 'running') return;
    const seconds = Math.round((performance.now() - s.startedMs) / 1000);
    const n = STEP_ORDER.indexOf(s.step) + 1;
    this.el.status.innerHTML = `<p class="fem-running"><span class="fem-spinner" aria-hidden="true"></span>${escapeHtml(STEP_WORDS[s.step])}, step ${n} of ${STEP_ORDER.length}, ${seconds} s</p>` +
      '<p class="note">The 2D solve runs in the background and takes a few minutes; the rest of the workbench stays usable.</p>';
  }

  private render(): void {
    const s = this.shown;
    const done = s.kind === 'done';
    this.el.picture.hidden = !done;
    this.el.caption.hidden = !done;
    this.el.table.hidden = !done;
    if (s.kind === 'running') this.renderStatus();
    else if (s.kind === 'error') this.el.status.innerHTML = `<p class="note">${escapeHtml(s.message)}</p>`;
    else if (s.kind === 'idle') this.el.status.innerHTML = '<p class="note">Starting the 2D solve.</p>';
    else this.el.status.innerHTML = '';
    if (!done) {
      this.el.facts.innerHTML = '';
      this.el.notes.innerHTML = '';
      return;
    }
    drawPicture(this.el.picture, s.picture);
    this.el.caption.textContent = `|E| of the ${s.picture.parity === 'odd' ? 'odd (differential) mode' : 'mode'} at ${s.picture.frequencyGHz} GHz, ` +
      `${(s.picture.window.x1 - s.picture.window.x0).toFixed(1)} mm across. Copper in white, dielectric edges dashed.`;
    this.el.table.innerHTML = s.report.kind === 'line' ? lineTable(s.report, this.fit) : pairTable(s.report);
    this.el.facts.innerHTML = factsHtml(s.report, s.solveMs);
    // The facts say why there is no conductor loss in the workbench's words; the section's own note says it for the command line.
    const notes = s.report.notes.filter((n) => !(s.report.conductorLoss === 'singular' && n.startsWith('Conductor loss is not reported for zero-thickness')));
    // The notes are shared with the command line, in ASCII: a minus before a number is a true minus here.
    this.el.notes.innerHTML = notes.map((n) => `<p class="note">${escapeHtml(n.replace(/(^|[\s(])-(?=\d)/g, '$1\u2212'))}</p>`).join('');
  }
}

const ohm = (z: number) => `${z.toFixed(1)} Ω`;
const lossCell = (row: { dielectricLossDbPerMm: number }) => formatLoss(row.dielectricLossDbPerMm);

function lineTable(report: CrossSectionReport, fit: LineFromFields[] | null): string {
  const copper = report.rows.some((r) => r.conductorLossDbPerMm !== null);
  const compare = fit !== null && report.rows.some((r) => rowAt(fit, r.fGHz));
  const head = '<thead>' +
    `<tr><th rowspan="2" scope="col">f, GHz</th><th colspan="${copper ? 4 : 3}" scope="colgroup">2D FEM cross-section</th>${compare ? '<th colspan="2" scope="colgroup">FDTD line fit</th>' : ''}</tr>` +
    `<tr><th scope="col">εeff</th><th scope="col">Z0</th><th scope="col">Dielectric loss, dB/mm</th>${copper ? '<th scope="col">Conductor loss, dB/mm</th>' : ''}` +
    `${compare ? '<th scope="col">εeff</th><th scope="col">Z0</th>' : ''}</tr></thead>`;
  const body = report.rows.map((r) => {
    const f = compare ? rowAt(fit!, r.fGHz) : undefined;
    const fdtd = !compare ? '' : f
      ? `<td class="fdtd">${f.epsEff.toFixed(3)} <span class="delta">${escapeHtml(formatPercent(percentDifference(f.epsEff, r.epsEff)))}</span></td>` +
        `<td class="fdtd">${ohm(f.z0)} <span class="delta">${escapeHtml(formatPercent(percentDifference(f.z0, r.z0Ohm)))}</span></td>`
      : '<td class="fdtd">–</td><td class="fdtd">–</td>';
    return `<tr><th scope="row">${r.fGHz}</th><td>${r.epsEff.toFixed(3)}</td><td>${ohm(r.z0Ohm)}</td><td>${lossCell(r)}</td>` +
      `${copper ? `<td>${r.conductorLossDbPerMm === null ? '–' : formatLoss(r.conductorLossDbPerMm)}</td>` : ''}${fdtd}</tr>`;
  }).join('');
  return head + `<tbody>${body}</tbody>`;
}

function pairTable(report: CrossSectionReport): string {
  const head = '<thead><tr><th scope="col">f, GHz</th><th scope="col">Zdiff</th><th scope="col">Zcomm</th>' +
    '<th scope="col">εeff odd / even</th><th scope="col">Dielectric loss odd / even, dB/mm</th></tr></thead>';
  const body = report.pairs.map((p) => {
    const at = report.rows.filter((r) => r.fGHz === p.fGHz);
    const [odd, even] = [at.find((r) => r.parity === 'odd')!, at.find((r) => r.parity === 'even')!];
    return `<tr><th scope="row">${p.fGHz}</th><td>${ohm(p.zDiffOhm)}</td><td>${ohm(p.zCommOhm)}</td>` +
      `<td>${odd.epsEff.toFixed(3)} / ${even.epsEff.toFixed(3)}</td><td>${lossCell(odd)} / ${lossCell(even)}</td></tr>`;
  }).join('');
  return head + `<tbody>${body}</tbody>`;
}

function factsHtml(report: CrossSectionReport, solveMs: number): string {
  const rows: Array<[string, string]> = [];
  const bar = report.errorBar;
  if (bar) {
    const parts = [`εeff ${formatErrorBar(bar.epsEff, 4)}`];
    if (bar.z0Ohm) parts.push(`Z0 ${formatErrorBar(bar.z0Ohm, 2, ' Ω')}`);
    if (bar.zDiffOhm) parts.push(`Zdiff ${formatErrorBar(bar.zDiffOhm, 2, ' Ω')}`);
    if (bar.zCommOhm) parts.push(`Zcomm ${formatErrorBar(bar.zCommOhm, 2, ' Ω')}`);
    rows.push(['Mesh error bar', `${parts.join(', ')}. Twice what halving every cell moves them, checked at ${bar.checkedAtGHz.join(', ')} GHz. Mesh only: not the material models or the copper.`]);
  } else {
    rows.push(['Mesh error bar', `None: ${report.errorBarProblem}.`]);
  }
  if (report.conductorLoss === 'singular') {
    rows.push(['Conductor loss', 'Not shown: the copper is a zero-thickness sheet, as the FDTD solve draws it, and a sheet\'s edge current makes its loss grow without limit as the mesh refines.']);
  } else if (report.conductorLoss === 'lossless') {
    rows.push(['Conductor loss', 'None: the copper has no conductivity in this project.']);
  }
  const { cells, unknowns, finerCells, finerUnknowns } = report.mesh;
  const check = finerCells && finerUnknowns !== null ? `; check mesh ${finerCells.x} × ${finerCells.y}, ${finerUnknowns.toLocaleString('en-US')} unknowns` : '; no check mesh';
  rows.push(['Mesh', `${cells.x} × ${cells.y} cells, ${unknowns.toLocaleString('en-US')} unknowns${check}. Solved in ${(solveMs / 1000).toFixed(0)} s.`]);
  if (report.kind === 'line') {
    rows.push(['Z0', 'Z_VI = V / I, the FDTD line fit\'s definition: V from the strip straight down to ground, I on the strip.']);
    // A quasi-TEM line has no one Z0: the power-current definition is as fair, and reads a little apart.
    rows.push(['Z_PI = 2P / |I|²', `Power-current definition: ${zPiComparison(report.rows)}.`]);
  } else {
    rows.push(['Z0', 'Per line from the power-current impedance Z_PI = 2P / |I|²: Zdiff = 2 Z_odd, Zcomm = Z_even / 2.']);
  }
  return rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('');
}

/** The section's |E| raster, with the copper on top in white and the dielectric edges dashed. */
function drawPicture(canvas: HTMLCanvasElement, p: SectionPicture): void {
  canvas.width = p.widthPx;
  canvas.height = p.heightPx;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(p.widthPx, p.heightPx);
  for (let n = 0; n < p.magnitude.length; n++) {
    const v = p.magnitude[n];
    const o = 4 * n;
    if (!Number.isFinite(v)) {
      image.data.set([232, 234, 238, 255], o); // inside thick copper
      continue;
    }
    const lut = 3 * Math.round(Math.min(1, Math.max(0, v)) * 255);
    image.data.set([LUT[lut], LUT[lut + 1], LUT[lut + 2], 255], o);
  }
  ctx.putImageData(image, 0, 0);
  const { x0, x1, y0, y1 } = p.window;
  const toX = (mm: number) => ((mm - x0) / (x1 - x0)) * p.widthPx;
  const toY = (mm: number) => ((y1 - mm) / (y1 - y0)) * p.heightPx;
  const px = p.widthPx / 320; // line widths in panel pixels
  ctx.save();
  ctx.strokeStyle = 'rgb(255 255 255 / 0.7)';
  ctx.lineWidth = 1 * px;
  ctx.setLineDash([4 * px, 3 * px]);
  for (const d of p.dielectrics) {
    for (const y of [d.y0, d.y1]) {
      if (y <= y0 || y >= y1) continue;
      ctx.beginPath();
      ctx.moveTo(0, toY(y));
      ctx.lineTo(p.widthPx, toY(y));
      ctx.stroke();
    }
  }
  ctx.restore();
  ctx.fillStyle = 'rgb(232 234 238)';
  for (const c of p.conductors) {
    // Zero-thickness copper is drawn 2 panel pixels thick, so it reads as a strip.
    const [left, right] = [toX(Math.max(c.x0, x0)), toX(Math.min(c.x1, x1))];
    if (right <= 0 || left >= p.widthPx) continue;
    const [top, bottom] = [toY(c.y1), toY(c.y0)];
    const thick = Math.max(bottom - top, 2 * px);
    ctx.fillRect(left, Math.min(top, bottom - thick / 2), right - left, thick);
  }
  // A 1 mm scale bar, top right, in the air above the board, where nothing else is drawn.
  const barPx = toX(x0 + 1) - toX(x0);
  if (barPx > 8 && barPx < p.widthPx / 2) {
    const [right, base] = [p.widthPx - 10 * px, 24 * px];
    ctx.fillStyle = 'rgb(255 255 255 / 0.9)';
    ctx.fillRect(right - barPx, base, barPx, 2 * px);
    ctx.font = `${11 * px}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('1 mm', right - barPx / 2, base - 4 * px);
  }
}
