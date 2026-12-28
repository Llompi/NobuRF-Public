/**
 * Your boards on screen: the Boards button and its list (open, rename,
 * download, delete), the welcome card a returning visit opens on, and the
 * "since last time" card that shows what moved against the baseline.
 */
import { useEffect, useRef, useState } from 'react';
import { ago, changeText, compare, type BoardMeta, type Snapshot } from './boards';
import { dismissWelcome, downloadBoard, mark, openBoard, remove, rename, clearError, useBoards, type BaselineKind } from './board_session';
import { deviceStore } from './state';
import { usePhoneEitherWayUp } from './phone';
import { putPanelAway } from './dock';

/** Board top view: outline, antenna, parts tinted by their last temperature (cool blue to hot pink). */
export function BoardThumb({ m, size = 64 }: { m: BoardMeta; size?: number }) {
  const o = m.outline, pad = 3, s = (size - 2 * pad) / Math.max(o.lengthMm, o.widthMm);
  const h = o.widthMm * s + 2 * pad;
  const temps = Object.values(m.last?.parts ?? {}).map((p) => p.c);
  const lo = Math.min(25, ...temps), hi = Math.max(lo + 10, ...temps);
  const tint = (id: string) => {
    const c = m.last?.parts[id]?.c;
    if (c === undefined) return '#c7cfe0';
    const t = Math.min(1, Math.max(0, (c - lo) / (hi - lo)));
    return `rgb(${Math.round(120 + 135 * t)} ${Math.round(170 - 78 * t)} ${Math.round(230 - 90 * t)})`;
  };
  // y up on the board, down on screen.
  const Y = (y: number, d: number) => pad + (o.widthMm - y - d) * s;
  return (
    <svg className="board-thumb" width={size} height={h} viewBox={`0 0 ${size} ${h}`} aria-hidden="true">
      <rect x={pad} y={pad} width={o.lengthMm * s} height={o.widthMm * s} rx="2" className="board-thumb-pcb" />
      {o.antenna && <rect x={pad + o.antenna.x * s} y={Y(o.antenna.y, o.antenna.w)} width={o.antenna.l * s} height={o.antenna.w * s} className="board-thumb-ant" />}
      {o.parts.map((p) => <rect key={p.id} x={pad + Math.max(0, p.x) * s} y={Y(p.y, p.d)} width={Math.max(1.5, p.w * s)} height={Math.max(1.5, p.d * s)} rx="0.8" fill={tint(p.id)} className="board-thumb-part" />)}
    </svg>
  );
}

/** Hottest part temperature at each visit, as a tiny line: is this board getting cooler over time. */
function VisitLine({ m }: { m: BoardMeta }) {
  const pts = [...m.visits, ...(m.last && m.visits.at(-1)?.atMs !== m.last.atMs ? [m.last] : [])].map((v) => Math.max(...Object.values(v.parts).map((p) => p.c), v.hottestC));
  if (pts.length < 2) return null;
  const lo = Math.min(...pts), hi = Math.max(lo + 1, ...pts), W = 54, H = 16;
  const d = pts.map((v, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * W).toFixed(1)} ${(H - 2 - ((v - lo) / (hi - lo)) * (H - 4)).toFixed(1)}`).join('');
  return (
    <span className="visit-line" title={`Hottest part at each visit: ${pts.map((v) => `${v.toFixed(0)} °C`).join(', ')}`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      {pts.length} visits
    </span>
  );
}

const hottestOf = (s: Snapshot | null) => (s ? Math.max(s.hottestC, ...Object.values(s.parts).map((p) => p.c)) : null);

function BoardRow({ m, here, close }: { m: BoardMeta; here: boolean; close: () => void }) {
  const [naming, setNaming] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const renameBtn = useRef<HTMLButtonElement>(null);
  // Back from renaming, focus returns to the Rename button rather than falling to the page.
  const doneNaming = () => { setNaming(false); requestAnimationFrame(() => renameBtn.current?.focus()); };
  const hot = hottestOf(m.last);
  return (
    <li className={`board-row${here ? ' here' : ''}`}>
      <button type="button" className="board-open" disabled={here} onClick={() => { void openBoard(m.id); close(); }} aria-label={here ? `${m.name}, on the bench` : `Open ${m.name}`}>
        <BoardThumb m={m} />
      </button>
      <div className="board-text">
        {naming
          ? <input className="board-name-input" defaultValue={m.name} autoFocus aria-label="Board name" maxLength={80}
            onBlur={(e) => { if (naming) void rename(m.id, e.target.value); setNaming(false); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { void rename(m.id, (e.target as HTMLInputElement).value); doneNaming(); } if (e.key === 'Escape') { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); doneNaming(); } }} />
          : <strong onDoubleClick={() => setNaming(true)}>{m.name}</strong>}
        <span>{here ? 'On the bench' : `Opened ${ago(m.openedAt)}`}{hot !== null && ` · hottest ${hot.toFixed(0)} °C`}</span>
        <VisitLine m={m} />
      </div>
      <div className="board-actions">
        {confirm
          ? <><button type="button" className="danger" onClick={() => { void remove(m.id); setConfirm(false); }}>Delete</button><button type="button" onClick={() => setConfirm(false)}>Keep</button></>
          : <>
            <button type="button" ref={renameBtn} onClick={() => setNaming(true)} title="Rename" aria-label={`Rename ${m.name}`}>Rename</button>
            <button type="button" onClick={() => void downloadBoard(m.id)} title="Download as a file that opens in Live anywhere" aria-label={`Download ${m.name}`}>File</button>
            <button type="button" onClick={() => setConfirm(true)} title="Delete from this browser" aria-label={`Delete ${m.name}`}>Delete</button>
          </>}
      </div>
    </li>
  );
}

function Icon({ d }: { d: string }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
const STACK = 'M12 4 3 8.5l9 4.5 9-4.5L12 4Zm-9 8.5 9 4.5 9-4.5';

/** The Boards button: every board kept in this browser, newest first. onBring opens the file picker; onDemo starts over. */
export function BoardsButton({ onBring, onDemo }: { onBring: () => void; onDemo: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const boards = useBoards((s) => s.boards);
  const here = useBoards((s) => s.currentId);
  const lasting = useBoards((s) => s.lasting);
  const ready = useBoards((s) => s.ready);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // Focus moves into the list when it opens, and back to the button when Escape closes it.
    box.current?.querySelector<HTMLElement>('.boards-pop button:not(:disabled)')?.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); toggle.current?.focus(); } };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="bench-tool" ref={box}>
      <button type="button" ref={toggle} className="tool-btn boards-btn" aria-expanded={open} aria-controls={open ? 'boards-list' : undefined} title="Your boards" onClick={() => setOpen(!open)}>
        <Icon d={STACK} /><span className="visually-hidden">Your boards</span>
        {boards.length > 0 && <span className="tool-count" aria-hidden="true">{boards.length}</span>}
      </button>
      {open && (
        <div id="boards-list" className="tool-pop boards-pop" role="dialog" aria-label="Your boards">
          <h3>Your boards</h3>
          <p className="boards-where">{lasting ? 'Kept in this browser as you work. Nothing leaves your computer.' : ready ? 'This browser keeps boards only until the tab closes. Download a file to keep one.' : 'Reading your boards'}</p>
          {boards.length === 0 && ready && <p className="boards-empty">Change the demo or bring your own board, and it shows up here</p>}
          <ul className="boards-list">{boards.map((m) => <BoardRow key={m.id} m={m} here={m.id === here} close={() => setOpen(false)} />)}</ul>
          <div className="boards-foot">
            <button type="button" onClick={() => { onBring(); setOpen(false); }}>Open a board file</button>
            <button type="button" onClick={() => { onDemo(); setOpen(false); }}>New from the demo</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A returning visit: your last board is back on the bench as you left it; the rest are a tap away. */
export function WelcomeBack({ onDemo }: { onDemo: () => void }) {
  const boards = useBoards((s) => s.boards);
  const here = useBoards((s) => s.currentId);
  const m = boards.find((b) => b.id === here);
  if (!m) return null;
  const others = boards.filter((b) => b.id !== here).slice(0, 4);
  const hot = hottestOf(m.last);
  return (
    <div className="device-intro-head welcome-back">
      <p className="welcome-kicker">Welcome back</p>
      <h1 className="bench-title device-intro-title">{m.name}</h1>
      <p className="device-intro-line">
        As you left it {ago(m.savedAt)}{hot !== null ? `, hottest part at ${hot.toFixed(0)} °C` : ''}. Change anything and Live shows what moved since then
      </p>
      <div className="welcome-actions">
        <button type="button" className="device-intro-go" onClick={() => { dismissWelcome(); deviceStore.setLens('heat'); }}>Pick up where I left off</button>
        <button type="button" className="link" onClick={() => { dismissWelcome(); onDemo(); }}>Start from the demo</button>
      </div>
      {others.length > 0 && (
        <div className="welcome-others" role="group" aria-label="Your other boards">
          {others.map((b) => (
            <button key={b.id} type="button" className="welcome-board" onClick={() => void openBoard(b.id, true)}>
              <BoardThumb m={b} size={52} /><span><b>{b.name}</b><small>{ago(b.openedAt)}</small></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const SINCE: Record<BaselineKind, string> = { visit: 'Since your last visit', opened: 'Since you opened it', mark: 'Since your mark' };

/** What moved since the baseline: each reading that changed, from and to. Hidden while nothing has. */
export function SinceCard() {
  const baseline = useBoards((s) => s.baseline);
  const now = useBoards((s) => s.now);
  const error = useBoards((s) => s.error);
  // On a phone the card can be put away to its chip like the other panels, so the dock can empty.
  const phone = usePhoneEitherWayUp();
  if (error) return <aside className="since-card bad" role="alert"><span>{error}</span><button type="button" className="link" onClick={clearError}>Dismiss</button></aside>;
  if (!baseline || !now) return null;
  const { changes, added, removed } = compare(baseline.snap, now);
  if (!changes.length && !added.length && !removed.length) return null;
  return (
    <aside className="since-card" aria-label="What moved">
      {phone && <button type="button" className="callout-close" aria-label="Put this away" onClick={(e) => putPanelAway(e.currentTarget.parentElement!)}>×</button>}
      <header><strong>{SINCE[baseline.kind]}</strong><span>{ago(baseline.snap.atMs)}</span></header>
      <ul>
        {changes.slice(0, 5).map((c) => (
          <li key={c.key} aria-label={changeText(c)}>
            <span className="since-what">{c.label}</span>
            <span className="since-from">{c.from.toFixed(c.digits)}</span>
            <span className={`since-arrow ${c.to > c.from ? 'up' : 'down'}`} aria-hidden="true">{c.to > c.from ? '▲' : '▼'}</span>
            <span className="since-to">{c.to.toFixed(c.digits)} <small>{c.unit}</small></span>
          </li>
        ))}
        {added.length > 0 && <li className="since-note">Added {added.join(', ')}</li>}
        {removed.length > 0 && <li className="since-note">Removed {removed.join(', ')}</li>}
      </ul>
      <button type="button" className="link since-mark" onClick={mark} title="Compare from the board as it is now">Compare from here</button>
    </aside>
  );
}
