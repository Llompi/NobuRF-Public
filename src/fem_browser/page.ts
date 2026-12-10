/**
 * The large FEM page (fem-large.html): runs solve_worker.ts, shows its log
 * and passes, offers the same files `noburf fem` writes, and compares them
 * with the CLI's files for the same project.
 */
import patch5g8 from '../../examples/patch-5g8.json?raw';
import patch5g8Graded from '../../examples/patch-5g8-graded.json?raw';
import type { FemReport } from '../fem_report';
import type { FemRunRequest, FemWorkerReply } from './solve_worker';

const PROJECTS: Record<string, string> = { 'patch-5g8': patch5g8, 'patch-5g8-graded': patch5g8Graded };

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = element<HTMLFormElement>('setup');
const runButton = element<HTMLButtonElement>('run');
const stopButton = element<HTMLButtonElement>('stop');
const status = element<HTMLParagraphElement>('status');
const log = element<HTMLPreElement>('log');
const results = element<HTMLElement>('results');

let worker: Worker | null = null;
let browserReport: FemReport | null = null;
let started = 0;

function append(text: string): void {
  const seconds = ((performance.now() - started) / 1000).toFixed(1).padStart(7);
  log.textContent += `${seconds} s  ${text}\n`;
  log.scrollTop = log.scrollHeight;
}

function setState(state: 'idle' | 'running' | 'done' | 'failed', message: string): void {
  document.body.dataset.state = state;
  status.textContent = message;
  runButton.disabled = state === 'running';
  stopButton.disabled = state !== 'running';
  if (state !== 'running') { worker?.terminate(); worker = null; }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!crossOriginIsolated) {
    setState('failed', 'This page is not cross-origin isolated, so it cannot share memory with its workers. Serve it with the COOP and COEP headers (vite.config.ts does).');
    return;
  }
  const request: FemRunRequest = {
    projectText: PROJECTS[element<HTMLSelectElement>('project').value],
    order: 2,
    maxUnknowns: Number(element<HTMLInputElement>('max-unknowns').value),
    memoryGib: Number(element<HTMLInputElement>('memory-gib').value),
    float32Factor: element<HTMLInputElement>('float32-factor').checked,
    outOfCoreGib: element<HTMLInputElement>('out-of-core').checked ? Number(element<HTMLInputElement>('resident-gib').value) : null,
  };
  log.textContent = '';
  results.hidden = true;
  started = performance.now();
  setState('running', 'Solving…');
  worker = new Worker(new URL('./solve_worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (message: MessageEvent<FemWorkerReply>) => {
    const reply = message.data;
    if (reply.type === 'log') { append(reply.text); status.textContent = reply.text; return; }
    if (reply.type === 'error') { append(`error: ${reply.message}`); setState('failed', `Failed: ${reply.message}`); return; }
    showResult(reply.report, reply.seconds);
    setState('done', `Done in ${reply.seconds.toFixed(1)} s.`);
  };
  worker.onerror = (error) => { append(`worker error: ${error.message}`); setState('failed', `The solve stopped: ${error.message}`); };
  worker.postMessage(request);
});

stopButton.addEventListener('click', () => { append('stopped'); setState('idle', 'Stopped.'); });

type PassRow = { pass: number; unknowns: number; tets: number; delta_s: number | null; seconds: number };

function showResult(report: FemReport, seconds: number): void {
  browserReport = report;
  const json = report.json as { passes: PassRow[]; converged: boolean; mesh: { unknowns: number }; notes: string[]; factor_device: string };
  const body = element<HTMLTableElement>('passes').tBodies[0];
  body.replaceChildren(...json.passes.map((p) => {
    const row = document.createElement('tr');
    for (const value of [String(p.pass), p.unknowns.toLocaleString('en-US'), p.tets.toLocaleString('en-US'), p.delta_s === null ? '–' : p.delta_s.toFixed(4), p.seconds.toFixed(1)]) row.insertCell().textContent = value;
    return row;
  }));
  const notes = json.notes.length ? ` ${json.notes.join(' ')}` : '';
  element('summary').textContent = `${json.converged ? 'Converged' : 'Not converged'} on ${json.mesh.unknowns.toLocaleString('en-US')} unknowns in ${seconds.toFixed(1)} s, factor on ${json.factor_device}.${report.warnings.map((w) => ` Warning: ${w}.`).join('')}${notes}`;
  const touchstone = element<HTMLAnchorElement>('download-touchstone');
  const jsonLink = element<HTMLAnchorElement>('download-json');
  for (const link of [touchstone, jsonLink]) if (link.href.startsWith('blob:')) URL.revokeObjectURL(link.href);
  touchstone.hidden = !report.touchstone;
  if (report.touchstone) { touchstone.download = report.touchstone.fileName; touchstone.href = URL.createObjectURL(new Blob([report.touchstone.text], { type: 'text/plain' })); }
  jsonLink.href = URL.createObjectURL(new Blob([JSON.stringify(report.json, null, 2) + '\n'], { type: 'application/json' }));
  results.hidden = false;
}

/** Data rows of a Touchstone file as numbers (frequency first). */
function touchstoneRows(text: string): number[][] {
  return text.split('\n').map((line) => line.replace(/!.*/, '').trim()).filter((line) => line && !line.startsWith('#')).map((line) => line.split(/\s+/).map(Number));
}

element<HTMLInputElement>('cli-files').addEventListener('change', async (event) => {
  const out = element('comparison');
  if (!browserReport) { out.textContent = 'Solve here first.'; return; }
  const files = [...((event.target as HTMLInputElement).files ?? [])];
  const jsonFile = files.find((f) => f.name.endsWith('.json'));
  const touchstoneFile = files.find((f) => /\.s\d+p$/i.test(f.name));
  const lines: string[] = [];
  if (jsonFile) {
    const cli = JSON.parse(await jsonFile.text()) as { passes: PassRow[] };
    const here = (browserReport.json as { passes: PassRow[] }).passes;
    const same = cli.passes.length === here.length && cli.passes.every((p, k) => p.unknowns === here[k].unknowns && p.tets === here[k].tets);
    lines.push(same
      ? `Same mesh in every pass: ${here.map((p) => p.unknowns.toLocaleString('en-US')).join(', ')} unknowns.`
      : `Different meshes. CLI: ${cli.passes.map((p) => `${p.unknowns}/${p.tets}`).join(', ')}; here: ${here.map((p) => `${p.unknowns}/${p.tets}`).join(', ')} (unknowns/tets).`);
  }
  if (touchstoneFile && browserReport.touchstone) {
    const cli = touchstoneRows(await touchstoneFile.text());
    const here = touchstoneRows(browserReport.touchstone.text);
    if (cli.length !== here.length || cli.some((row, k) => row[0] !== here[k][0])) lines.push('The Touchstone files have different frequency points.');
    else {
      let largest = 0;
      cli.forEach((row, k) => row.slice(1).forEach((v, c) => { largest = Math.max(largest, Math.abs(v - here[k][c + 1])); }));
      lines.push(`Largest difference in any S parameter (real or imaginary part) over ${cli.length} frequencies: ${largest.toExponential(2)}.`);
    }
  }
  out.textContent = lines.join(' ') || 'Pick fem_result.json and the Touchstone file from the CLI run.';
});
