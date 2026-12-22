/**
 * NobuRF Live: ask for a patch antenna in words; the answer is a screen the
 * model composes from NobuRF's components (OpenUI Lang, drawn by OpenUI's
 * Renderer). Shaping the patch redraws the estimate at once; the real solve
 * runs only when asked.
 */
import { Component, StrictMode, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Renderer } from '@openuidev/react-lang';
import { liveLibrary } from './library';
import { composeOffline } from './offline';
import { askModel, byoKey, type Turn } from './model_client';
import { KeyPanel } from './keys';
import { BenchApp } from './bench';
import { live } from './store';
import helixMark from '../ui/assets/helix-mark.webp';


const EXAMPLES = [
  '2.4 GHz patch on FR-4. Where does the current flow?',
  'Show me the radiation pattern of a 5.8 GHz patch on Rogers 4003',
  'Which edges radiate on a 10 GHz patch on 0.787 mm duroid?',
];

/** The ask as the model sees it: the words, plus the patch now on screen, which dragging may have changed. */
function askWithContext(ask: string, hasScreen: boolean): string {
  if (!hasScreen) return ask;
  const { geometry: g, targetGHz } = live.get();
  return `${ask}\n\n(Patch on screen: lengthMm ${g.lMm.toFixed(2)}, widthMm ${g.wMm.toFixed(2)}, heightMm ${g.hMm}, epsR ${g.epsR}, tanDelta ${g.tanDelta}, feedInsetMm ${g.feedXMm.toFixed(2)}${targetGHz ? `, targetGHz ${targetGHz}` : ''})`;
}

/** Writes an offline answer in small pieces, so it streams through the Renderer like a model's. */
async function trickle(text: string, onText: (t: string) => void): Promise<void> {
  for (let i = 24; i < text.length + 24; i += 24) {
    onText(text.slice(0, i));
    await new Promise((r) => setTimeout(r, 16));
  }
}

function App() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [response, setResponse] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [mode, setMode] = useState<'model' | 'key' | 'offline' | null>(null);
  const [keyed, setKeyed] = useState(byoKey.has());
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);

  async function submit(text: string) {
    const words = text.trim();
    if (!words || streaming) return;
    setError(null);
    setStreaming(true);
    const user: Turn = { role: 'user', content: askWithContext(words, response !== null) };
    const history = [...turns, user];
    let answer = '';
    try {
      const reply = await askModel(history);
      if (!reply) {
        setMode('offline');
        const { geometry, targetGHz } = live.get();
        answer = composeOffline(words, geometry, targetGHz);
        await trickle(answer, setResponse);
      } else {
        setMode(reply.via === 'your key' ? 'key' : 'model');
        for await (const piece of reply.text) {
          answer += piece;
          setResponse(answer);
        }
      }
      setTurns([...history, { role: 'assistant', content: answer }]);
      setAsk('');
    } catch (e) {
      // Keep the person moving: show the keyword screen, and say why the model didn't compose it.
      setError(`The model did not answer (${(e as Error).message}), so this screen was picked from keywords instead.`);
      setMode('offline');
      const { geometry, targetGHz } = live.get();
      answer = composeOffline(words, geometry, targetGHz);
      setResponse(answer);
      setTurns([...history, { role: 'assistant', content: answer }]);
    } finally {
      setStreaming(false);
    }
  }

  const onSubmit = (e: FormEvent) => { e.preventDefault(); void submit(ask); };

  return (
    <>
      <header className="live-bar">
        <h1 className="wordmark"><img src={helixMark} width="13" height="19" alt="" /><span className="wordmark-name">Nobu<b className="wordmark-rf">RF</b></span> <span>Live</span><small className="prealpha" title="Early preview: rough estimates, changing fast">Pre-alpha</small></h1>
        <p className="live-tagline">Shape a patch antenna by eye. Estimates redraw as you drag; the full solve runs when you ask</p>
        <a className="source-link" href="https://github.com/Llompi/NobuRF-Public#noburf-live" target="_blank" rel="noopener">Source</a>
      </header>
      <main className="live-main">
        <form className="ask" onSubmit={onSubmit}>
          <label htmlFor="ask" className="visually-hidden">Describe the antenna</label>
          <textarea
            id="ask" ref={input} rows={2} value={ask} placeholder="Describe the patch you want, or ask about the one on screen"
            onChange={(e) => setAsk(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(ask); } }}
          />
          <button type="submit" className="primary" disabled={streaming || !ask.trim()}>{streaming ? 'Composing' : 'Show me'}</button>
        </form>
        {response === null && (
          <div className="examples">
            {EXAMPLES.map((x) => <button key={x} type="button" onClick={() => { setAsk(x); void submit(x); }}>{x}</button>)}
          </div>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <KeyPanel keyed={keyed} onChange={setKeyed} />
        {mode === 'offline' && <p className="mode-note">No model is connected, so this screen was picked from keywords in your ask. The views and the solve are the same. Add a model key above to let a model compose it.</p>}
        {mode === 'key' && <p className="mode-note">Composed by {byoKey.model()} through {byoKey.provider().label}, with your key.</p>}
        <div className="screen" aria-busy={streaming}>
          {response !== null && <Renderer response={response} library={liveLibrary} isStreaming={streaming} />}
        </div>
      </main>
    </>
  );
}

/**
 * Whether this browser can draw the board. The device bench's scene (src/live/device/scene3d.tsx) needs WebGL 2,
 * because the three.js in use dropped WebGL 1. The probe's context is released at once, so it never counts against
 * the browser's limit on live contexts, and the answer is worked out once per page.
 */
function probeWebGl2(): boolean {
  const context = document.createElement('canvas').getContext('webgl2');
  context?.getExtension('WEBGL_lose_context')?.loseContext();
  return context !== null;
}
const canDrawWebGl = probeWebGl2();

/**
 * What a visitor sees when Live can't run here, in place of an empty page: what happened, in plain words, and
 * a way on. Without it, a browser without WebGL (or any error while the page starts) left only the grid paper.
 */
function CannotStart({ heading, reason }: { heading: string; reason: string }) {
  return (
    <main className="cannot-start" role="alert">
      <div className="cannot-start-card">
        <p className="wordmark"><img src={helixMark} width="13" height="19" alt="" /><span className="wordmark-name">Nobu<b className="wordmark-rf">RF</b></span> <span>Live</span></p>
        <h1>{heading}</h1>
        <p>{reason}</p>
        <div className="cannot-start-actions">
          <button type="button" className="primary" onClick={() => location.reload()}>Try again</button>
          <a href="../">Back to NobuRF.com</a>
        </div>
      </div>
    </main>
  );
}

const COULD_NOT_START = "NobuRF Live couldn't start in this browser";
const NO_WEBGL = 'Live draws the board in 3D with WebGL 2, and this browser has it turned off, blocked or missing. It is often blocked on work computers and in some private windows. An up-to-date Chrome, Edge, Firefox or Safari has it.';

/** Catches an error anywhere in the page, while it starts or later, and says so instead of leaving the page blank. */
class StartGuard extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('[live] the page stopped:', error); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return canDrawWebGl
      ? <CannotStart heading="NobuRF Live stopped" reason={`Something went wrong and the page stopped: ${error.message}`} />
      : <CannotStart heading={COULD_NOT_START} reason={NO_WEBGL} />;
  }
}

// The device bench is the page; ?patch opens the patch antenna studio on its own.
const patchOnly = new URLSearchParams(location.search).has('patch');
if (!patchOnly) document.body.classList.add('bench-page');
const page = patchOnly ? <App /> : canDrawWebGl ? <BenchApp /> : <CannotStart heading={COULD_NOT_START} reason={NO_WEBGL} />;
createRoot(document.getElementById('root')!).render(<StrictMode><StartGuard>{page}</StartGuard></StrictMode>);
