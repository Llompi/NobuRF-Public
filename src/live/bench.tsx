/**
 * The device bench: the whole window is the device in 3D with its physics
 * running; the model's answer is laid over it (lens, pinned callouts, moves,
 * readings), composed with OpenUI from benchLibrary. Taps on next-step chips
 * come back through the Renderer's onAction as the next ask.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Renderer } from '@openuidev/react-lang';
import { DeviceScene, enableTilt, tiltNeedsTap } from './device/scene3d';
import { benchLibrary, BENCH_PROMPT_OPTIONS } from './device/library';
import { composeBenchOffline } from './device/offline';
import { deviceStore, useDevice, type Lens } from './device/state';
import { askModel, byoKey, type Turn } from './model_client';
import { KeyPanel } from './keys';
import { importKicad } from './device/kicad';
import { importMesh, MESH_EXTENSIONS } from './device/meshes';
import { isPhone, SHEET_ID, usePhone } from './device/phone';
import helixMark from '../ui/assets/helix-mark.webp';

/** The looks: pop charge (default), studio (dark), blueprint, liquid glass, electric glass. */
const THEMES = { studio: 'Studio', pop: 'Pop charge', blueprint: 'Blueprint', glass: 'Liquid glass', electric: 'Electric glass' } as const;
type Theme = keyof typeof THEMES;
const initialTheme = (() => { const t = new URLSearchParams(location.search).get('theme'); return t && t in THEMES ? (t as Theme) : 'pop'; })();
/** Each lens's signature color, which the interface picks up (rgb triplet for CSS). */
const LENS_RGB: Record<Lens, string> = { all: '150 200 255', radio: '95 208 239', heat: '255 120 150', air: '122 214 234', flex: '180 110 230' };

const LENS_LABEL: Record<Lens, string> = { all: 'All', radio: 'Radio', heat: 'Heat', air: 'Air', flex: 'Flex' };
const EXAMPLES = ['Show me everything', 'What runs hot?', 'Where does the air go?', 'What if I press the case?', 'Is the antenna in band?'];

/** What the device looks like now, in words the model can act on. */
// Dev builds expose the store, so browser checks can read the physics.
if (import.meta.env.DEV) (window as unknown as { deviceStore: typeof deviceStore }).deviceStore = deviceStore;

function deviceContext(): string {
  const { device: d, readings: r, antennaGHz, log } = deviceStore.get();
  const parts = d.parts.map((p) => `${p.id} at (${p.xMm.toFixed(0)}, ${p.yMm.toFixed(0)}) mm${r ? ` ${r.partTempC[p.id].toFixed(1)} °C` : ''}`).join('; ');
  return `(Device now: board ${d.board.thicknessMm} mm, ${d.board.copperLayers} copper layers; ${parts}; air in ${d.inletMps} m/s; ${d.hasAntenna === false ? 'no antenna on this board' : `antenna best match ${antennaGHz.toFixed(3)} GHz`}; ${d.press ? `press ${d.press.newtons} N at (${d.press.xMm.toFixed(0)}, ${d.press.yMm.toFixed(0)})` : 'no press'}; moves so far: ${log.map((e) => e.label).join(', ') || 'none'})${isPhone() ? '\n(Screen: a phone in portrait. Pin one or two callouts at most, keep each text to six words, and give at most three NextSteps.)' : ''}`;
}

/** The device's parts, hottest first, for the keyword screens. */
function hottestParts() {
  const { device, readings } = deviceStore.get();
  return [...device.parts].sort((a, b) => (readings?.partTempC[b.id] ?? b.watts) - (readings?.partTempC[a.id] ?? a.watts));
}

const ACCEPT = ['.kicad_pcb', ...MESH_EXTENSIONS.map((e) => `.${e}`)].join(',');

/** Load a dropped or picked file onto the bench: a KiCad board replaces the board, a solid joins it as a part. */
async function importFile(file: File): Promise<string[]> {
  const ext = file.name.split('.').pop()!.toLowerCase();
  if (ext === 'kicad_pcb') {
    const { device, notes } = importKicad(await file.text(), deviceStore.get().device);
    deviceStore.load({ ...device, name: device.name ?? file.name.replace(/\.kicad_pcb$/, '') }, `Loaded ${file.name}`);
    return notes;
  }
  if (MESH_EXTENSIONS.includes(ext)) {
    const { device, partId, notes } = await importMesh(file, deviceStore.get().device);
    deviceStore.load(device, `Added ${file.name}`);
    deviceStore.select(partId);
    return notes;
  }
  throw new Error(`NobuRF Live reads KiCad boards (.kicad_pcb) and solids (${MESH_EXTENSIONS.map((e) => `.${e}`).join(', ')}), not .${ext}`);
}

async function trickle(text: string, onText: (t: string) => void): Promise<void> {
  for (let i = 18; i < text.length + 18; i += 18) {
    onText(text.slice(0, i));
    await new Promise((r) => setTimeout(r, 14));
  }
}

export function BenchApp() {
  const prompt = useMemo(() => benchLibrary.prompt(BENCH_PROMPT_OPTIONS), []);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [response, setResponse] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState('');
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyed, setKeyed] = useState(byoKey.has());
  const lens = useDevice((s) => s.lens);
  const phone = usePhone();
  const [menuOpen, setMenuOpen] = useState(false);
  const [tilting, setTilting] = useState(false);
  // On a phone, tilting it turns the view a little (Android straight away; iOS asks after a tap in the menu).
  useEffect(() => { if (phone && !tiltNeedsTap) void enableTilt().then(setTilting); }, [phone]);
  const sheet = useRef<HTMLDivElement>(null);
  const theme = initialTheme;
  useEffect(() => {
    for (const t of Object.keys(THEMES)) document.body.classList.toggle(`theme-${t}`, t === theme);
  }, [theme]);
  const busy = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<{ title: string; notes: string[]; bad?: boolean } | null>(null);

  // On a phone, the card in the middle of the sheet lights up its part's tag.
  useEffect(() => {
    const el = sheet.current;
    if (!phone || !el) return;
    const sync = () => {
      const mid = el.scrollLeft + el.clientWidth / 2;
      let best: string | null = null, gap = Infinity;
      for (const c of Array.from(el.children) as HTMLElement[]) {
        const g = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid);
        if (g < gap) { gap = g; best = c.dataset.target ?? null; }
      }
      for (const pin of Array.from(document.querySelectorAll<HTMLElement>('.callout[data-target]'))) pin.classList.toggle('active', pin.dataset.target === best);
      for (const c of Array.from(el.children) as HTMLElement[]) c.classList.toggle('in-view', c.dataset.target === best && best !== null);
    };
    const mo = new MutationObserver(() => { el.classList.toggle('empty', el.children.length === 0); sync(); });
    mo.observe(el, { childList: true });
    el.addEventListener('scroll', sync, { passive: true });
    sync();
    return () => { mo.disconnect(); el.removeEventListener('scroll', sync); };
  }, [phone]);

  async function take(files: FileList | null) {
    for (const f of Array.from(files ?? [])) {
      try {
        const notes = await importFile(f);
        // A new board makes the old screen and conversation about a device that is gone: start the talk afresh.
        if (/\.kicad_pcb$/i.test(f.name)) { setResponse(null); setTurns([]); }
        setToast({ title: f.name, notes });
      }
      catch (e) { setToast({ title: f.name, notes: [(e as Error).message], bad: true }); }
    }
  }
  useEffect(() => {
    let depth = 0;
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const enter = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { depth++; setDragging(true); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const drop = (e: DragEvent) => { e.preventDefault(); depth = 0; setDragging(false); void take(e.dataTransfer?.files ?? null); };
    window.addEventListener('dragover', over); window.addEventListener('dragenter', enter); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragenter', enter); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(text: string) {
    const words = text.trim();
    if (!words || busy.current) return;
    busy.current = true;
    setError(null);
    setStreaming(true);
    setAsk('');
    let history: Turn[] = turns;
    let answer = '';
    try {
      history = [...turns, { role: 'user' as const, content: `${words}\n\n${deviceContext()}` }];
      const reply = await askModel(history, prompt);
      if (!reply) {
        setOffline(true);
        answer = composeBenchOffline(words, hottestParts());
        await trickle(answer, setResponse);
      } else {
        setOffline(false);
        for await (const piece of reply.text) { answer += piece; setResponse(answer); }
      }
    } catch (e) {
      setError(`The model did not answer (${(e as Error).message}), so this screen was picked from keywords instead.`);
      setOffline(true);
      answer = composeBenchOffline(words, hottestParts());
      setResponse(answer);
    } finally {
      // Keep turns paired: if the ask never made it into the history, its answer stays out too.
      if (history !== turns) setTurns([...history, { role: 'assistant' as const, content: answer }].slice(-8));
      setStreaming(false);
      busy.current = false;
    }
  }

  const onSubmit = (e: FormEvent) => { e.preventDefault(); void submit(ask); };

  return (
    <div className="bench-app" style={{ ['--lens-rgb' as string]: LENS_RGB[lens] }} data-lens={lens}>
      <DeviceScene />
      <div className="bench-vignette" aria-hidden="true" />
      <header className="bench-bar">
        <h1 className="wordmark"><img src={helixMark} width="13" height="19" alt="" />NobuRF <span>Live</span></h1>
        <nav className="lens-switch" aria-label="Lens">
          {(Object.keys(LENS_LABEL) as Lens[]).map((l) => (
            <button key={l} type="button" className={`lens-${l}${lens === l ? ' on' : ''}`} aria-pressed={lens === l} onClick={() => deviceStore.setLens(l)}>
              <span className="lens-dot" aria-hidden="true" />{LENS_LABEL[l]}
            </button>
          ))}
        </nav>
        <button type="button" className="menu-toggle" aria-expanded={menuOpen} aria-controls="bench-menu" onClick={() => setMenuOpen((o) => !o)}><span className="visually-hidden">Menu</span><span aria-hidden="true">⋯</span></button>
        <div id="bench-menu" className={`bench-menu${menuOpen ? ' open' : ''}`} onClick={(e) => { if ((e.target as HTMLElement).closest('button')) setMenuOpen(false); }}>
        <label className="theme-pick"><span className="visually-hidden">Look</span>
          <select value={theme} onChange={(e) => { const url = new URL(location.href); url.searchParams.set('theme', e.target.value); location.href = url.toString(); }}>
            {(Object.keys(THEMES) as Theme[]).map((t) => <option key={t} value={t}>{THEMES[t]}</option>)}
          </select>
        </label>
        <button type="button" className="bring" onClick={() => picker.current?.click()}>Bring your own board or solid</button>
        <input ref={picker} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { void take(e.target.files); e.target.value = ''; }} />
        {phone && tiltNeedsTap && !tilting && <button type="button" className="menu-key" onClick={() => void enableTilt().then(setTilting)}>Tilt the phone to look around</button>}
        {phone && <button type="button" className="menu-key" onClick={() => setKeyOpen(true)}>{keyed ? `Model: ${byoKey.model()}` : 'Screens come from keywords. Add a model key'}</button>}
        <button type="button" className="link reset" onClick={() => { deviceStore.reset(); setResponse(null); setTurns([]); }}>Start over</button>
        </div>
      </header>
      {phone && <div id={SHEET_ID} ref={sheet} className="bench-sheet empty" aria-label="Cards" />}
      <div className="bench-layer">
        {response !== null && (
          <Renderer
            response={response} library={benchLibrary} isStreaming={streaming}
            onAction={(e) => { if (e.humanFriendlyMessage) void submit(e.humanFriendlyMessage); }}
          />
        )}
      </div>
      {dragging && <div className="drop-veil"><p>Drop a KiCad board (.kicad_pcb) or a solid from Fusion or Blender (STL, OBJ, glTF, 3MF, PLY)</p></div>}
      {toast && (
        <aside className={`import-toast${toast.bad ? ' bad' : ''}`} role="status">
          <strong>{toast.title}</strong>
          {toast.notes.map((n) => <span key={n}>{n}</span>)}
          <button type="button" className="link" onClick={() => setToast(null)}>Dismiss</button>
        </aside>
      )}
      <footer className="bench-ask">
        {response === null && (
          <div className="examples">{EXAMPLES.map((x) => <button key={x} type="button" onClick={() => void submit(x)}>{x}</button>)}</div>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <form className="ask-bar" onSubmit={onSubmit}>
          <label htmlFor="ask" className="visually-hidden">Ask about the device</label>
          <input id="ask" value={ask} autoComplete="off" placeholder="Ask about the device, or tell it what to change" onChange={(e) => setAsk(e.target.value)} />
          <button type="submit" className="primary" disabled={streaming || !ask.trim()}>{streaming ? 'Composing' : 'Ask'}</button>
          <button type="button" className={`key-toggle${keyed ? ' on' : ''}`} onClick={() => setKeyOpen((o) => !o)} aria-expanded={keyOpen}>
            {keyed ? byoKey.model() : offline || !keyed ? 'Model' : ''}
          </button>
        </form>
        {offline && !keyed && response !== null && <p className="mode-note">Picked from keywords in your ask. Add a model key to have a model compose the screen.</p>}
        {keyOpen && <div className="key-pop"><KeyPanel keyed={keyed} onChange={(k) => { setKeyed(k); if (k) setKeyOpen(false); }} /></div>}
      </footer>
    </div>
  );
}
