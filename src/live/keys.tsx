/** The bring-your-own-key panel shared by the Live pages. */
import { useState } from 'react';
import { byoKey, providerForKey, PROVIDERS, type Provider } from './model_client';

/**
 * Bring your own key (OpenUI Gateway or OpenRouter). Kept for this tab, or on
 * this device when the visitor asks, and sent only to that provider
 * (model_client.ts); the page has no server of its own.
 */
export function KeyPanel({ keyed, onChange }: { keyed: boolean; onChange(keyed: boolean): void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [via, setVia] = useState<Provider>('gateway');
  const [modelId, setModelId] = useState<string>(PROVIDERS.gateway.defaultModel);
  const [remember, setRemember] = useState(false);
  if (keyed) {
    return (
      <p className="key-state">Using your {byoKey.provider().label} key ({byoKey.model()}), {byoKey.remembered() ? 'remembered on this device' : 'kept for this tab'}.{' '}
        <button type="button" className="link" onClick={() => { byoKey.forget(); onChange(false); }}>Forget it</button>
      </p>
    );
  }
  if (!open) return <p className="key-state"><button type="button" className="link" onClick={() => setOpen(true)}>Use your own model key</button> to have a model compose the screens</p>;
  const p = PROVIDERS[via];
  return (
    <form className="key-form" autoComplete="off" onSubmit={(e) => { e.preventDefault(); byoKey.set(value, via, modelId, remember); setValue(''); onChange(byoKey.has()); }}>
      <label><span>Provider</span>
        <select value={via} onChange={(e) => { const next = e.target.value as Provider; setVia(next); setModelId(PROVIDERS[next].defaultModel); }}>
          {(Object.keys(PROVIDERS) as Provider[]).map((k) => <option key={k} value={k}>{PROVIDERS[k].label}</option>)}
        </select>
      </label>
      <label><span>Key</span>
        <input type="text" className="key-input" autoComplete="off" data-1p-ignore="" data-lpignore="true" data-bwignore="" spellCheck={false} autoCapitalize="off" autoCorrect="off" value={value} onChange={(e) => {
          setValue(e.target.value);
          // A key sent to the wrong provider leaves the browser for nothing: follow the key's own prefix.
          const owner = providerForKey(e.target.value);
          if (owner && owner !== via) { setVia(owner); setModelId(PROVIDERS[owner].defaultModel); }
        }} placeholder="Paste a key" />
      </label>
      <label><span>Model</span>
        <input type="text" spellCheck={false} value={modelId} onChange={(e) => setModelId(e.target.value)} />
      </label>
      <button type="submit" className="primary" disabled={!value.trim()}>Use key</button>
      <label className="key-remember"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember on this device</label>
      <p className="panel-note">
        The key goes only to {p.label} ({p.host}). It stays for this tab, through reloads, and closing the tab forgets it; tick Remember to keep it in this browser until you press Forget.
        Anyone using this browser profile could read a remembered key, so set a spending limit on it.
        Get a key at <a href={p.keysAt} target="_blank" rel="noopener">{p.keysAt.replace('https://', '')}</a>
        {via === 'openrouter' ? ', and set a credit limit on it there.' : ' (the free plan has 3,000 calls a month). The default model is free, and free models may use request data for training.'}
      </p>
    </form>
  );
}

