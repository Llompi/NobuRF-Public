/**
 * The power check after a board import: the parts that make heat, each with
 * its watts and where that number came from, a field to confirm or change it,
 * and one action that hands the lookup to the visitor's own AI. The page can't
 * start a request in the AI connected over MCP (the AI calls the page's tools,
 * not the other way round), so the action copies a prompt to paste into it;
 * the AI then sets each part's power through set_power with its source.
 */
import { useState, useSyncExternalStore } from 'react';
import { agentLink } from '../agent/port';
import type { Part } from './device';
import { aiPowerPrompt, POWER_ORIGIN_LABEL, powerCheckRows, type PowerCheckRow } from './power_from';
import { deviceStore, useDevice } from './state';

const MAX_WATTS = 10;
const wattsText = (watts: number) => String(Math.round(watts * 1000) / 1000);
const validWatts = (text: string) => text.trim() !== '' && Number(text) >= 0 && Number(text) <= MAX_WATTS;

/** A part's watts to confirm or change: Enter sets the number shown (an unchanged guess becomes yours; an AI's sourced figure stays as it is), leaving a changed field sets it, Escape puts it back. */
function WattsField({ part }: { part: Part }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? wattsText(part.watts);
  const commit = (confirmUnchanged: boolean) => {
    if (!validWatts(shown)) return;
    setDraft(null);
    const watts = Number(shown);
    const changed = wattsText(watts) !== wattsText(part.watts);
    // An unchanged number confirmed: a figure your AI sourced keeps its source; only a guess becomes yours.
    if (!changed && (!confirmUnchanged || part.powerFrom?.by === 'your_ai')) return;
    deviceStore.apply({ kind: 'set_power', part: part.id, watts }, `${part.label} at ${wattsText(watts)} W`);
  };
  return (
    <label className="pc-watts">
      <input
        type="number" inputMode="decimal" min={0} max={MAX_WATTS} step={0.01} value={shown}
        aria-label={`Watts for ${part.label}`} aria-invalid={!validWatts(shown)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commit(false)}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(true); else if (e.key === 'Escape') setDraft(null); }}
      />
      <span aria-hidden="true">W</span>
    </label>
  );
}

function Row({ row, part }: { row: PowerCheckRow; part: Part }) {
  return (
    <li className={`pc-row from-${row.origin}`}>
      <div className="pc-name">
        <strong>{row.label}</strong>
        <span className="pc-from"><span className="pc-dot" aria-hidden="true" />{POWER_ORIGIN_LABEL[row.origin]}</span>
        {row.source && <span className="pc-source">{row.source.doc}: {row.source.where}</span>}
      </div>
      {row.origin === 'library'
        ? <span className="pc-watts pc-fixed">{wattsText(row.watts)} <span>W</span></span>
        : <WattsField key={`${part.id}:${part.watts}`} part={part} />}
    </li>
  );
}

type AskState = { kind: 'idle' } | { kind: 'copied' } | { kind: 'copy_failed'; why: string; prompt: string };

export function PowerCheck({ onClose }: { onClose: () => void }) {
  const device = useDevice((s) => s.device);
  const link = useSyncExternalStore(agentLink.subscribe, agentLink.get);
  const [ask, setAsk] = useState<AskState>({ kind: 'idle' });
  const rows = powerCheckRows(device);
  if (!rows.length) return null;
  const prompt = aiPowerPrompt(device);
  const unsourced = rows.filter((row) => row.origin === 'assumed').length;
  const askMyAi = (text: string) => {
    if (!navigator.clipboard) { setAsk({ kind: 'copy_failed', why: 'this page has no clipboard access', prompt: text }); return; }
    navigator.clipboard.writeText(text).then(
      () => setAsk({ kind: 'copied' }),
      (e: unknown) => setAsk({ kind: 'copy_failed', why: e instanceof Error ? e.message : String(e), prompt: text }),
    );
  };
  return (
    <aside className="power-check" aria-label="Power check">
      <header className="pc-head">
        <h2>Power check</h2>
        <button type="button" className="callout-close" aria-label="Close the power check" onClick={onClose}>×</button>
      </header>
      <p className="pc-lead">
        {unsourced ? `${unsourced} of these ${rows.length} numbers ${unsourced === 1 ? 'is a guess' : 'are guesses'} from the part name.` : 'No number here is a guess.'}
        {' '}Change one, or press Enter on it to confirm it.
      </p>
      <ul className="pc-rows">
        {rows.map((row) => <Row key={row.id} row={row} part={device.parts.find((p) => p.id === row.id)!} />)}
      </ul>
      {prompt && (
        <div className="pc-ask">
          <button type="button" className="primary" onClick={() => askMyAi(prompt)}>Ask my AI for the real numbers</button>
          {ask.kind === 'idle' && (
            <p className="pc-note">
              {link.connected
                ? `Copies a prompt to paste into ${link.driver}.`
                : 'No AI is connected yet. Connect Claude or another AI to NobuRF Live first. The Live guide in the NobuRF repo shows how.'}
            </p>
          )}
          {ask.kind === 'copied' && (
            <p className="pc-note" role="status">
              {link.connected
                ? `Copied. Paste it into ${link.driver} to have it look up each datasheet and set the numbers here, with sources.`
                : 'Copied. Connect your AI, then paste it there.'}
            </p>
          )}
          {ask.kind === 'copy_failed' && (
            <>
              <p className="pc-note bad" role="alert">Could not copy ({ask.why}). Copy this text into your AI:</p>
              <textarea className="pc-prompt" readOnly value={ask.prompt} rows={6} onFocus={(e) => e.currentTarget.select()} />
            </>
          )}
        </div>
      )}
    </aside>
  );
}
