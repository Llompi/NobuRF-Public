/**
 * "Check with NobuRF": the real field solve of the patch on screen, run in a
 * worker by the same code as the workbench (src/workbench/solve_client.ts).
 * When it finishes, the solved |S11| joins the chart and the readout says how
 * far the estimate's resonance was from the solved one.
 */
import { startSolve, SolveCancelled } from '../workbench/solve_client';
import { patchProject } from './patch_project';
import { resistancePeakGHz } from './patch_estimate';
import { geometryKey, live, useLive } from './store';

let running: { cancel(): void } | null = null;

/** The frequency of the largest Re Z_in in the solved band, as the estimate's peak is read. */
function solvedPeak(fGHz: ArrayLike<number>, zRe: ArrayLike<number>): number {
  let best = 0;
  for (let i = 1; i < fGHz.length; i++) if (zRe[i] > zRe[best]) best = i;
  return fGHz[best];
}

export function runCheck(): void {
  const { geometry, model } = live.get();
  const key = geometryKey(geometry);
  const estimatePeakGHz = resistancePeakGHz(model, model.f10GHz * 0.75, model.f10GHz * 1.25);
  const project = JSON.stringify(patchProject(geometry, estimatePeakGHz));
  running?.cancel();
  live.setCheck({ status: 'running', geometryKey: key, progress: 0, label: 'Meshing' });
  const t0 = performance.now();
  let solver = '';
  const run = startSolve(project, 'auto', 'off', false, {
    onStart(start) {
      solver = start.solver;
      live.setCheck({ status: 'running', geometryKey: key, progress: 0, label: `${start.solver}, ${(start.nx * start.ny * start.nz / 1e6).toFixed(1)} M cells` });
    },
    onProgress(p) {
      const progress = p.stage === 'solving' ? Math.min(0.97, p.step / Math.max(1, p.maxSteps)) : 0.98;
      live.setCheck({ status: 'running', geometryKey: key, progress, label: p.stage === 'solving' ? `Solving on ${solver}, step ${p.step.toLocaleString('en-US')} of up to ${p.maxSteps.toLocaleString('en-US')}` : 'Reading the result' });
    },
  });
  running = run;
  run.done.then((result) => {
    const spectrum = result.runs[0].spectrum;
    if (!spectrum.zRe) throw new Error('The solve returned no input impedance');
    live.setCheck({
      status: 'done', geometryKey: key, estimatePeakGHz,
      solvedPeakGHz: solvedPeak(spectrum.fGHz, spectrum.zRe),
      fGHz: Array.from(spectrum.fGHz), s11Db: Array.from(spectrum.s11Db),
      seconds: (performance.now() - t0) / 1000, solver: result.solver,
    });
  }).catch((error: Error) => {
    if (error instanceof SolveCancelled) return;
    live.setCheck({ status: 'error', geometryKey: key, message: error.message });
  }).finally(() => { if (running === run) running = null; });
}

export function CheckWithNobuRF() {
  const check = useLive((s) => s.check);
  const key = useLive((s) => geometryKey(s.geometry));
  const stale = check.status !== 'idle' && check.geometryKey !== key;
  return (
    <section className="panel check">
      <header><h2>Check with NobuRF</h2></header>
      {check.status === 'running' && !stale ? (
        <div className="check-run">
          <progress value={check.progress} max={1} aria-label="Solve progress" />
          <span>{check.label}</span>
          <button type="button" onClick={() => { running?.cancel(); live.setCheck({ status: 'idle' }); }}>Stop</button>
        </div>
      ) : (
        <button type="button" className="primary" onClick={runCheck}>{check.status === 'done' && !stale ? 'Solve again' : 'Run the full solve'}</button>
      )}
      {check.status === 'done' && (
        <p className={stale ? 'check-result stale' : 'check-result'}>
          {stale ? 'For the previous geometry: ' : ''}
          Solved resonance <strong className="number">{check.solvedPeakGHz.toFixed(3)} GHz</strong>, estimate{' '}
          <span className="number">{check.estimatePeakGHz.toFixed(3)} GHz</span> ({(((check.estimatePeakGHz - check.solvedPeakGHz) / check.solvedPeakGHz) * 100).toFixed(1)} % off).
          {' '}Full-wave FDTD, {check.solver}, {check.seconds.toFixed(0)} s.
        </p>
      )}
      {check.status === 'error' && <p className="check-result bad">The solve stopped: {check.message}</p>}
      {check.status === 'idle' && <p className="panel-note">Runs the field solver on this exact patch in your browser, then puts the solved curve on the chart.</p>}
    </section>
  );
}
