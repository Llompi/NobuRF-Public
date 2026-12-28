/**
 * The heat view's trace check: each named trace's current against what its copper takes for a 10 °C rise, with the
 * width it would need where it runs over; and the radio view's flags for a trace that acts like a transmission line.
 */
import { fmtA } from './catalog';
import { groundGapAssumed } from './device';
import { usePhone } from './phone';
import { useDevice } from './state';
import { TRACE_RISE_LIMIT_C, traceCapacityA, traceCurrent, traceRiseC, traceWidthNeededMm } from './trace_current';
import { groundGapMm, RF_MATCH_OHMS, traceSignal } from './trace_signal';

export function TraceCheck() {
  const d = useDevice((s) => s.device);
  const phone = usePhone();
  const rows = (d.traces ?? []).flatMap((t) => { const c = traceCurrent(d, t); return c ? [{ t, c }] : []; });
  if (!rows.length) return null;
  const overCount = rows.filter(({ t, c }) => traceRiseC(t, c.amps) > TRACE_RISE_LIMIT_C).length;
  // Folded to one line unless a trace runs over, so the list doesn't cover the board. On an upright phone it stays
  // folded (its line says how many run over): its sections open only when the person opens them (dock.ts).
  return (
    <details className="trace-check" open={overCount > 0 && !phone}>
      <summary>Trace current: {overCount ? `${overCount} over the ${TRACE_RISE_LIMIT_C} °C limit` : `all within the ${TRACE_RISE_LIMIT_C} °C limit`}</summary>
      <ul>
        {rows.map(({ t, c }) => {
          const rise = traceRiseC(t, c.amps), over = rise > TRACE_RISE_LIMIT_C;
          return (
            <li key={t.id} className={over ? 'over' : undefined}>
              <b>{t.label}:</b> {fmtA(c.amps)} of the {fmtA(traceCapacityA(t))} its {t.wMm.toFixed(2)} mm of copper takes at a {TRACE_RISE_LIMIT_C} °C rise; {rise < 0.1 ? 'it barely warms' : `it warms about ${rise.toFixed(1)} °C`}.
              {over && ` Over the ${TRACE_RISE_LIMIT_C} °C limit: about ${traceWidthNeededMm(t, c.amps).toFixed(1)} mm wide would carry it.`}
              {c.guessed && ' Rests on a guessed power.'}
            </li>
          );
        })}
      </ul>
      <p className="case-air-note">Copper's limit from IPC-2221's chart for outer-layer traces. Its successor, IPC-2152, usually allows more on a board with copper planes, so this errs safe.</p>
    </details>
  );
}

/** The radio view's trace flags: a trace long enough to act like a transmission line, and the impedance its width gives. */
export function TraceSignalCheck() {
  const d = useDevice((s) => s.device);
  const rows = (d.traces ?? []).flatMap((t) => { const s = traceSignal(d, t); return s ? [{ t, s }] : []; });
  if (!rows.length) return null;
  const gapMm = groundGapMm(d);
  const lines = rows.filter(({ s }) => s.transmissionLine).length;
  return (
    <details className="trace-check">
      <summary>Signal traces: {lines ? `${lines} act${lines === 1 ? 's' : ''} like a transmission line` : 'none long enough to matter'}</summary>
      <ul>
        {rows.map(({ t, s }) => {
          const off = Math.abs(s.ohms - RF_MATCH_OHMS) > 0.2 * RF_MATCH_OHMS;
          return (
            <li key={t.id} className={s.transmissionLine && off ? 'over' : undefined}>
              <b>{t.label}:</b> {s.lengthMm.toFixed(0)} mm long, {s.transmissionLine ? `${(s.lengthMm / s.wavelengthMm).toFixed(2)} of a wavelength at ${s.ghz.toFixed(2)} GHz, so it acts like a transmission line` : 'short next to its wavelength, so its length barely matters'}.
              {` At ${t.wMm.toFixed(2)} mm wide, ${groundGapAssumed(d) ? `an assumed ${gapMm.toFixed(1)} mm` : `${gapMm.toFixed(1)} mm`} over its ground, it is about ${s.ohms.toFixed(0)} Ω`}
              {!off ? `, close to the ${RF_MATCH_OHMS} Ω the radio expects.` : s.transmissionLine ? `; ${RF_MATCH_OHMS} Ω would want about ${s.width50Mm.toFixed(2)} mm, so some of the signal bounces back.` : `, though at this length the mismatch hardly matters.`}
            </li>
          );
        })}
      </ul>
      <p className="case-air-note">The power lines carry DC, so their length doesn't matter this way. Impedance from the standard microstrip formula: rough, a few ohms either way on a real board.</p>
    </details>
  );
}
