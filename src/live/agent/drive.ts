/**
 * The Live tab's end of "your own AI drives NobuRF Live" (loaded by link.ts
 * only when the URL asks for it). The tab connects to the NobuRF Live MCP
 * server on this machine (127.0.0.1 only), shows who is driving, and runs each
 * tool call with a drawn cursor that goes to what it touches before it acts,
 * so the person watches every step. Stop disconnects and stays disconnected.
 */
import { createParser } from '@openuidev/react-lang';
import { pinToPart } from '../device/scene3d';
import { benchLibrary, BENCH_PROMPT_OPTIONS } from '../device/library';
import { MOVE_LABEL, type MoveKind } from '../device/moves';
import { deviceStore } from '../device/state';
import { runTool, ToolError, type AgentEnv } from './actions';
import { AGENT_PORT, driverName, PROTOCOL_VERSION, TOOL_NAMES, type FromTab, type ToServerTab, type ToolName } from './protocol';
import './agent.css';

/**
 * Resolves once the live solves have settled after a change: three fresh
 * readings in a row agree (hottest spot within 0.5 °C, peak strain within
 * 2 %, air within 0.15 m/s), or after maxMs. Counts readings as they arrive,
 * not clock ticks, so a slow GPU waits longer instead of reporting early.
 * False when they had not settled by then.
 */
export function settled(maxMs = 6000): Promise<boolean> {
  return new Promise((resolve) => {
    const seen: Array<{ c: number; s: number; a: number }> = [];
    let last = deviceStore.get().readings;
    const done = (ok: boolean) => { off(); clearTimeout(timer); resolve(ok); };
    const off = deviceStore.subscribe(() => {
      const r = deviceStore.get().readings;
      if (!r || r === last) return;
      last = r;
      seen.push({ c: r.hottest.c, s: r.maxStrainMicro, a: r.airPeakMps });
      const k = seen.slice(-3);
      if (k.length === 3 && k.every((x) => Math.abs(x.c - k[2].c) < 0.5 && Math.abs(x.s - k[2].s) <= Math.max(10, k[2].s * 0.02) && Math.abs(x.a - k[2].a) < 0.15)) done(true);
    });
    const timer = setTimeout(() => done(false), maxMs);
  });
}

const SAY: Partial<Record<ToolName, string>> = {
  look: 'Looking at the board', move_part: 'Moving a part', press: 'Pressing the board', release_press: 'Letting go',
  reroute_trace: 'Rerouting a trace', make_move: 'Making a move', set_power: 'Setting power', set_lens: 'Changing the lens',
  point_at: 'Pointing at a part', ask_bench: 'Asking the bench', card_language: 'Reading the card language',
  show_screen: 'Composing the screen', undo: 'Taking back a change', start_over: 'Starting over',
};

export function start(port: number = AGENT_PORT, key = '') {
  const el = (tag: string, cls: string, html = '') => { const e = document.createElement(tag); e.className = cls; e.innerHTML = html; return e; };

  // Who is driving, what it is doing, and a way to stop it.
  const badge = el('aside', 'agent-badge');
  badge.setAttribute('role', 'status');
  badge.innerHTML = '<span class="agent-dot" aria-hidden="true"></span><span class="agent-who"></span><span class="agent-doing"></span><button type="button" class="agent-stop">Stop</button>';
  const who = badge.querySelector<HTMLElement>('.agent-who')!, doing = badge.querySelector<HTMLElement>('.agent-doing')!, stopBtn = badge.querySelector<HTMLButtonElement>('.agent-stop')!;

  // The drawn cursor: an arrow with the driver's name, pinned to what it points at.
  const layer = el('div', 'agent-layer');
  layer.setAttribute('aria-hidden', 'true');
  const cursor = el('div', 'agent-cursor', '<svg width="30" height="34" viewBox="0 0 30 34"><path d="M3 2 L3 27 L9.5 21 L14 31.5 L18.5 29.5 L14 19.5 L23 19.5 Z" fill="currentColor" stroke="white" stroke-width="2.2" stroke-linejoin="round"/></svg><span class="agent-tag"></span>');
  const tag = cursor.querySelector<HTMLElement>('.agent-tag')!;
  layer.appendChild(cursor);
  const mount = () => { document.body.append(layer, badge); };
  if (document.body) mount(); else addEventListener('DOMContentLoaded', mount);

  let unpin: (() => void) | null = null;
  let shown = false;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const frame = () => new Promise<void>((r) => { const t = setTimeout(r, 50); requestAnimationFrame(() => { clearTimeout(t); r(); }); });
  /** Gliding time: the cursor's CSS transition. */
  const GLIDE_MS = 650;
  const appear = async () => {
    if (shown) return;
    // The first time it shows, it lands where it points instead of flying in from the corner.
    cursor.classList.add('agent-instant');
    await frame(); await frame();
    cursor.classList.remove('agent-instant');
    cursor.classList.add('agent-on');
    shown = true;
  };
  const env: AgentEnv = {
    async point(target) {
      unpin?.();
      cursor.style.visibility = '';
      unpin = pinToPart(cursor, target);
      await appear();
      await sleep(GLIDE_MS + 100);
    },
    async pointEl(target) {
      const r = target?.getBoundingClientRect();
      if (!r || r.width === 0) return false;
      unpin?.(); unpin = null;
      cursor.style.visibility = 'visible';
      cursor.style.transform = `translate(${Math.round(r.left + r.width * 0.55)}px, ${Math.round(r.top + r.height * 0.6)}px)`;
      await appear();
      await sleep(GLIDE_MS + 100);
      return true;
    },
    click() {
      cursor.classList.add('agent-down');
      const ring = el('span', 'agent-ring');
      cursor.appendChild(ring);
      setTimeout(() => { cursor.classList.remove('agent-down'); ring.remove(); }, 650);
    },
    hold(on) { cursor.classList.toggle('agent-holding', on); },
    frame,
    settle: () => settled(),
    aborted: () => false,
    cardLanguage: () => benchLibrary.prompt(BENCH_PROMPT_OPTIONS),
    checkScreen(program) {
      const res = parser.parse(program);
      const errors = res.meta.errors.filter((e) => e.severity !== 'warning').map((e) => `${e.statementId ?? e.component}: ${e.message}`);
      if (!res.root) errors.unshift('no root: the program must start with root = Bench(title, lens, [children])');
      else if (res.root.typeName !== 'Bench') errors.unshift(`the root must be a Bench, not ${res.root.typeName}`);
      if (res.meta.unresolved.length) errors.push(`used but never defined: ${res.meta.unresolved.join(', ')}`);
      return errors;
    },
    fixButton(move: MoveKind) {
      const label = MOVE_LABEL[move];
      return Array.from(document.querySelectorAll<HTMLButtonElement>('.callout .fix:not(:disabled), .bench-sheet .fix:not(:disabled)'))
        .find((b) => b.textContent === label && b.getBoundingClientRect().width > 0) ?? null;
    },
    lensButton: (lens) => document.querySelector(`.lens-switch .lens-${lens}`),
    screenTitle: () => document.querySelector('.bench-title'),
  };
  // Between calls the cursor fades where it stopped, so it never points at a card that has gone; the next call glides on from there.
  let idleTimer = 0;
  const busyCursor = () => { clearTimeout(idleTimer); cursor.classList.remove('agent-idle'); };
  const idleCursor = () => { clearTimeout(idleTimer); idleTimer = window.setTimeout(() => cursor.classList.add('agent-idle'), 2500); };
  const parser = createParser(benchLibrary.toJSONSchema(), 'Bench');

  let ws: WebSocket | null = null;
  /** Off until the person presses Connect: they pressed Stop, or another tab took over. */
  let stopped = false;
  /** The call now running is to stop (Stop pressed, or its socket closed). */
  let abort = false;
  let driver = 'Your AI';
  let queue = Promise.resolve();
  const set = (state: 'waiting' | 'on' | 'busy' | 'off', what = '') => {
    badge.dataset.state = state;
    who.textContent = state === 'waiting' ? 'Waiting for your AI' : state === 'off' ? 'Your AI is disconnected' : `${driver} is driving`;
    doing.textContent = what;
    stopBtn.textContent = state === 'off' ? 'Connect' : 'Stop';
    tag.textContent = driver;
  };
  set('waiting', `MCP server on port ${port}`);
  env.aborted = () => abort;
  /** Tools that need the solves running, which a background tab pauses. */
  const LIVE_ONLY = new Set<string>(['move_part', 'press', 'release_press', 'reroute_trace', 'make_move', 'set_power', 'point_at', 'ask_bench', 'show_screen', 'undo']);

  const connect = () => {
    if (stopped) return;
    const sock = new WebSocket(`ws://127.0.0.1:${port}/live?key=${encodeURIComponent(key)}`);
    ws = sock;
    // Replies go back on the socket the call came in on, never on a newer one.
    const send = (m: FromTab) => { if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(m)); };
    sock.onopen = () => send({ type: 'ready', page: 'live', version: PROTOCOL_VERSION });
    sock.onmessage = (ev) => {
      let m: ToServerTab;
      try { m = JSON.parse(String(ev.data)); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'hello') { driver = driverName(m.client); set('on'); }
      // Another tab took over: stay off (no tug of war between two tabs) until the person presses Connect here.
      else if (m.type === 'bye') { stopped = true; abort = true; set('off', m.reason); }
      else if (m.type === 'call') {
        const { id, tool, args } = m;
        queue = queue.then(async () => {
          if (ws !== sock || stopped) { send({ type: 'reply', id, ok: false, error: 'stopped: the person pressed Stop' }); return; }
          abort = false;
          set('busy', SAY[tool] ?? tool);
          busyCursor();
          try {
            if (!TOOL_NAMES.has(tool)) throw new ToolError(`unknown tool ${tool}`);
            if (document.hidden && LIVE_ONLY.has(tool)) throw new ToolError('the NobuRF Live tab is in the background, which pauses its live solves: ask the person to bring it to the front, then try again');
            send({ type: 'reply', id, ok: true, result: await runTool(tool, args ?? {}, env) });
          } catch (e) {
            send({ type: 'reply', id, ok: false, error: e instanceof ToolError ? e.message : `the page hit an error: ${(e as Error).message}` });
          } finally {
            idleCursor();
            if (ws === sock && sock.readyState === WebSocket.OPEN) set('on');
          }
        });
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      abort = true;
      unpin?.(); unpin = null;
      cursor.classList.remove('agent-on'); shown = false;
      if (stopped) { if (badge.dataset.state !== 'off') set('off'); return; }
      set('waiting', `MCP server on port ${port}`);
      setTimeout(connect, 2000);
    };
  };
  // An address without the server's key cannot connect: say where to get it instead of knocking on the door.
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(key)) {
    set('off', 'This address has no key: ask your AI for its NobuRF Live link');
    stopBtn.hidden = true;
    return;
  }
  stopBtn.addEventListener('click', () => {
    if (stopped) { stopped = false; set('waiting', `MCP server on port ${port}`); connect(); return; }
    stopped = true;
    abort = true;
    ws?.close();
    set('off');
  });
  connect();
}
