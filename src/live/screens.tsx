/**
 * The task screens: each answers one kind of question with its own layout,
 * not another copy of the dashboard. What moves the tuning, whether a band is
 * covered and what would cover it, how far board tolerances push it, and the
 * next questions as chips. All numbers come from the estimate (analysis.ts).
 */
import { useEffect, useMemo, useState } from 'react';
import { useTriggerAction } from '@openuidev/react-lang';
import { coverage, DIMENSION_LABEL, fixesFor, MATCH_DB, radiationEfficiency, sensitivities, toleranceCorners, type Fix } from './analysis';
import { patchModel, sweep, type PatchModel } from './patch_estimate';
import { clampGeometry, live, useLive, type Dimension } from './store';
import { EstimateTag } from './views';

// ------------------------------------------------------------------ S11 chart

interface Curve { model: PatchModel; className: string; key: string }

function S11Chart({ lo, hi, curves, band, label }: { lo: number; hi: number; curves: Curve[]; band?: [number, number] | null; label: string }) {
  const W = 460, H = 190, padL = 34, padB = 22, padT = 8, padR = 14, yMin = -30;
  const x = (f: number) => padL + ((f - lo) / (hi - lo)) * (W - padL - padR);
  const y = (db: number) => padT + (Math.max(yMin, Math.min(0, db)) / yMin) * (H - padT - padB);
  const lines = useMemo(() => curves.map((c) => {
    const sw = sweep(c.model, lo, hi, 181);
    return { key: c.key, className: c.className, points: Array.from(sw.fGHz, (f, i) => `${x(f).toFixed(1)},${y(sw.s11Db[i]).toFixed(1)}`).join(' ') };
  }), [curves, lo, hi]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={label}>
      {band && <rect x={x(Math.max(lo, band[0]))} width={Math.max(0, x(Math.min(hi, band[1])) - x(Math.max(lo, band[0])))} y={padT} height={H - padT - padB} className="band" />}
      {[0, -10, -20, -30].map((d) => (
        <g key={d}><line x1={padL} x2={W - padR} y1={y(d)} y2={y(d)} className={d === MATCH_DB ? 'grid match-line' : 'grid'} /><text x={padL - 6} y={y(d) + 4} className="axis" textAnchor="end">{d}</text></g>
      ))}
      {[lo, (lo + hi) / 2, hi].map((f) => <text key={f} x={x(f)} y={H - 6} className="axis" textAnchor="middle">{f.toFixed(2)} GHz</text>)}
      {lines.map((l) => <polyline key={l.key} points={l.points} className={`trace ${l.className}`} />)}
    </svg>
  );
}

function Panel({ title, children, note, className }: { title: string; children: React.ReactNode; note?: React.ReactNode; className?: string }) {
  return (
    <section className={`panel ${className ?? ''}`}>
      <header><h2>{title}</h2><EstimateTag /></header>
      {children}
      {note && <p className="panel-note">{note}</p>}
    </section>
  );
}

const fmt = (v: number, digits = 1) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(digits)}`;

// -------------------------------------------------------------- what moves it

/** Ranked bars of how far each dimension moves the tuning; hover one to see its curves fan out on the chart and its edge light up on the patch. */
export function WhatMovesIt() {
  const g = useLive((s) => s.geometry);
  const model = useLive((s) => s.model);
  const highlight = useLive((s) => s.highlight);
  const rows = useMemo(() => sensitivities(g), [g]);
  const max = Math.max(...rows.map((r) => Math.abs(r.dfMHz)), 1e-9);
  const lead = rows[0];
  const fan = useMemo<Curve[]>(() => {
    const dim = highlight ?? lead.dimension;
    const step = rows.find((r) => r.dimension === dim)!.step;
    return [-10, -5, 5, 10].map((k) => ({ key: `${dim}${k}`, className: 'ghost', model: patchModel(clampGeometry({ ...g, [dim]: g[dim] + k * step })) }))
      .concat([{ key: 'now', className: 'estimate', model }]);
  }, [g, model, highlight, rows, lead]);
  const lo = model.f10GHz * 0.9, hi = model.f10GHz * 1.1;
  useEffect(() => () => live.setHighlight(null), []);
  return (
    <Panel title="What moves it" className="moves" note={<>Each bar is one step up of that dimension, everything else held. Hover a row to see ±5 and ±10 steps on the chart.</>}>
      <div className="moves-grid">
        <ul className="tornado" onPointerLeave={() => live.setHighlight(null)}>
          {rows.map((r) => (
            <li key={r.dimension} className={highlight === r.dimension ? 'on' : ''} onPointerEnter={() => live.setHighlight(r.dimension)} onFocus={() => live.setHighlight(r.dimension)} tabIndex={0}>
              <span className="t-label">{DIMENSION_LABEL[r.dimension]} <span className="t-step">{r.unit ? `+${r.step} ${r.unit}` : `+${r.step}`}</span></span>
              <span className="t-bar"><span className={r.dfMHz < 0 ? 'neg' : 'pos'} style={{ width: `${(Math.abs(r.dfMHz) / max) * 50}%` }} /></span>
              <span className="t-value number">{fmt(r.dfMHz)} MHz</span>
              <span className="t-sub number">{Math.abs(r.dMatchDb) >= 0.05 ? `match ${fmt(r.dMatchDb)} dB` : 'match unchanged'}</span>
            </li>
          ))}
        </ul>
        <S11Chart lo={lo} hi={hi} curves={fan} label={`Return loss as ${DIMENSION_LABEL[highlight ?? lead.dimension]} changes`} />
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------- spec

/** A band the patch must cover: pass or fail, and tap-to-apply changes that would cover it. */
export function Spec({ fMinGHz, fMaxGHz }: { fMinGHz: number; fMaxGHz: number }) {
  const g = useLive((s) => s.geometry);
  const model = useLive((s) => s.model);
  const ok = fMaxGHz > fMinGHz && fMinGHz > 0;
  useEffect(() => { if (ok) live.setBand([fMinGHz, fMaxGHz]); }, [ok, fMinGHz, fMaxGHz]);
  const cov = useMemo(() => (ok ? coverage(model, fMinGHz, fMaxGHz) : null), [ok, model, fMinGHz, fMaxGHz]);
  const [fixes, setFixes] = useState<{ key: string; list: Fix[] } | null>(null);
  const key = `${fMinGHz}|${fMaxGHz}|${g.epsR}|${g.hMm}|${g.wMm.toFixed(2)}`;
  useEffect(() => {
    if (!ok || cov?.pass) return;
    // The search re-sizes a dozen boards; let the screen paint first.
    const id = setTimeout(() => setFixes({ key, list: fixesFor(g, fMinGHz, fMaxGHz).slice(0, 3) }), 30);
    return () => clearTimeout(id);
  }, [key, ok, cov?.pass]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ok || !cov) return null;
  const fc = (fMinGHz + fMaxGHz) / 2, half = (fMaxGHz - fMinGHz) * 1.6;
  const eff = radiationEfficiency(model);
  return (
    <Panel title={`Must cover ${fMinGHz.toFixed(3)} to ${fMaxGHz.toFixed(3)} GHz`} className="spec"
      note={<>Covered means |S11| under {MATCH_DB} dB across the whole band. The estimate reads 2 to 5 % high on thin boards, so check the winner with the full solve.</>}>
      <div className="spec-head">
        <span className={cov.pass ? 'chip pass' : 'chip fail'}>{cov.pass ? 'Covers it' : 'Falls short'}</span>
        <span className="number">Matched {cov.matchedPct.toFixed(1)} % wide, needs {cov.neededPct.toFixed(1)} %. Covers {(cov.covered * 100).toFixed(0)} % of the band. Radiates {(eff * 100).toFixed(0)} % of the power it takes.</span>
      </div>
      <S11Chart lo={fc - half} hi={fc + half} band={[fMinGHz, fMaxGHz]} curves={[{ key: 'now', className: 'estimate', model }]} label={`Return loss against the band, ${cov.pass ? 'covered' : 'not covered'}`} />
      {!cov.pass && (
        <div className="fixes">
          <h3>What would cover it</h3>
          {fixes?.key !== key ? <p className="hint">Re-sizing the patch on six boards…</p> : (
            <div className="fix-cards">
              {fixes.list.map((f) => (
                <button key={f.label} type="button" className="fix" onClick={() => live.setGeometry(f.geometry)}>
                  <span className={f.coverage.pass ? 'chip pass' : 'chip fail'}>{f.coverage.pass ? 'Covers it' : `${(f.coverage.covered * 100).toFixed(0)} %`}</span>
                  <strong>{f.label}</strong>
                  <span className="number">{f.geometry.lMm.toFixed(1)} × {f.geometry.wMm.toFixed(1)} mm, {f.coverage.matchedPct.toFixed(1)} % wide</span>
                  <span className="number">Radiates {(f.efficiency * 100).toFixed(0)} %, area {fmt((f.areaRatio - 1) * 100, 0)} %</span>
                  <span className="apply">Apply</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

// ----------------------------------------------------------------- tolerance

/** The patch at the corners of the board's tolerances, against the band when there is one. */
export function Tolerance({ epsRSpread, etchMm }: { epsRSpread?: number; etchMm?: number }) {
  const g = useLive((s) => s.geometry);
  const model = useLive((s) => s.model);
  const band = useLive((s) => s.band);
  const dEps = epsRSpread && epsRSpread > 0 ? epsRSpread : 0.2;
  const etch = etchMm && etchMm >= 0 ? etchMm : 0.05;
  const corners = useMemo(() => toleranceCorners(g, dEps, etch), [g, dEps, etch]);
  const fs = corners.map((c) => c.model.f10GHz);
  const spreadMHz = ((Math.max(...fs) - Math.min(...fs)) / 2) * 1000;
  const covered = band ? corners.filter((c) => coverage(c.model, band[0], band[1], 601).pass).length : null;
  const lo = model.f10GHz * 0.9, hi = model.f10GHz * 1.1;
  return (
    <Panel title="Will a built board land in band" className="tolerance"
      note={<>Corners of εr ± {dEps} and copper etched ± {etch} mm on every edge. Gray: the corners. Blue: as drawn.</>}>
      <p className="tol-head number">Tuning moves <strong>± {spreadMHz.toFixed(0)} MHz</strong> across the corners{band ? <> and {covered} of 4 still cover the band.</> : '.'}</p>
      <S11Chart lo={lo} hi={hi} band={band} label={`Return loss at the tolerance corners, ±${spreadMHz.toFixed(0)} MHz`}
        curves={[...corners.map((c, i) => ({ key: `c${i}`, className: 'ghost', model: c.model })), { key: 'now', className: 'estimate', model }]} />
    </Panel>
  );
}

// --------------------------------------------------------- next steps, insight

/** Questions to ask next, as chips; tapping one asks it. */
export function NextSteps({ items }: { items: string[] }) {
  const trigger = useTriggerAction();
  const list = (items ?? []).filter((x) => typeof x === 'string' && x.trim()).slice(0, 4);
  if (!list.length) return null;
  return (
    <nav className="next-steps" aria-label="Ask next">
      {list.map((x) => <button key={x} type="button" onClick={() => void trigger(x)}>{x}</button>)}
    </nav>
  );
}

export type InsightTopic = 'current' | 'field' | 'feed' | 'tuning' | 'bandwidth' | 'loss' | 'pattern';

/**
 * One vetted sentence about the patch on screen, worded by the app with the
 * estimate's own numbers. The model picks the topic; it never writes the physics.
 */
export function Insight({ topic }: { topic: InsightTopic }) {
  const g = useLive((s) => s.geometry);
  const model = useLive((s) => s.model);
  const text = useMemo(() => insightText(topic, g, model), [topic, g, model]);
  return text ? <p className="insight">{text}</p> : null;
}

export function insightText(topic: InsightTopic, g: ReturnType<typeof live.get>['geometry'], model: PatchModel): string | null {
  const lambdaDmm = 299.792458 / model.f10GHz / Math.sqrt(model.epsEff);
  switch (topic) {
    case 'current':
      return `The current is strongest along the middle of the patch, halfway between the two ${g.wMm.toFixed(1)} mm radiating edges, and fades to almost nothing at them. A slot cut across that middle band would disturb the mode most.`;
    case 'field':
      return 'The field under the patch is strongest at the two radiating edges, with opposite signs, and zero along the middle. Those two edges are what radiate.';
    case 'feed':
      return `The probe sits ${g.feedXMm.toFixed(1)} mm in from a radiating edge. Moving it toward the middle lowers the resistance it sees; the estimate places it where that resistance is near 50 ohm.`;
    case 'tuning': {
      const s = sensitivities(g)[0];
      return `${DIMENSION_LABEL[s.dimension as Dimension]} moves the tuning most: ${fmt(s.dfMHz)} MHz for every ${s.step}${s.unit ? ` ${s.unit}` : ''} added. L is about half a wavelength in the board (${(lambdaDmm / 2).toFixed(1)} mm here, before the fringing edges).`;
    }
    case 'bandwidth':
      return `Bandwidth grows with board thickness and falls with permittivity. This patch has a total Q of ${model.qTotal.toFixed(0)}; a thicker or lower-permittivity board lowers it.`;
    case 'loss': {
      const eff = radiationEfficiency(model);
      return `About ${(eff * 100).toFixed(0)} % of the power the probe delivers leaves as radiation; the rest heats the board and copper.${g.tanDelta >= 0.01 ? ' On a lossy board like FR-4 that loss grows on thinner boards.' : ''}`;
    }
    case 'pattern':
      return 'The two radiating edges add up straight overhead, so the beam points broadside, away from the ground plane, with almost nothing behind it.';
    default:
      return null;
  }
}
