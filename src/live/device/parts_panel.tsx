/**
 * Two icon buttons in the bench bar. Parts opens the curated library: each
 * part with its key number and source, put in place of the picked part (or
 * one of its kind) or added to the board. Save takes the work away three ways
 * (the scene as a file that loads back, a picture of each view, a short clip
 * of the view on screen), or the live readings as CSV or JSON.
 */
import { useEffect, useRef, useState } from 'react';
import { deviceStore, useDevice } from './state';
import { CATALOG, type CatalogPart, type Category } from './catalog';
import { creditTextOf } from './demo_board';
import { download, readingsCsv, readingsJson, SCENE_EXTENSION, sceneToJson } from './scene_file';
import type { Device } from './device';
import { CLIP_SECONDS, clipFileName, clipSupport, fileBase, VIEW_NAME, viewsZipName } from './take_away';
import { pictureViews, recordClip } from './capture';

const CATEGORY_LABEL: Record<Category, string> = { radio: 'Radios', regulator: 'Regulators', battery: 'Batteries', connector: 'Connectors' };
const KIND_OF: Record<Category, string> = { radio: 'chip', regulator: 'regulator', battery: 'battery', connector: 'connector' };

/** The part a library pick replaces: the picked part when it is of that kind, else the first of that kind on the board. */
export function swapTarget(d: Device, selected: string | null, c: CatalogPart): string | null {
  const sel = d.parts.find((p) => p.id === selected);
  if (sel && sel.kind === KIND_OF[c.category]) return sel.id;
  return d.parts.find((p) => p.kind === KIND_OF[c.category])?.id ?? null;
}

/** A popover that closes on a click outside it and on Escape. */
function usePopover(): [boolean, (open: boolean) => void, React.RefObject<HTMLDivElement | null>] {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc); };
  }, [open]);
  return [open, setOpen, box];
}

function Icon({ d }: { d: string }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
const CHIP = 'M8 8h8v8H8zM10 4v4m4-4v4m-4 8v4m4-4v4M4 10h4m-4 4h4m8-4h4m-4 4h4';
const SAVE = 'M12 4v11m0 0-4-4m4 4 4-4M5 19h14';
const CASE = 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8';

/** Shows or hides the case, the bench's box or the person's own, so the board and the air inside read plainly. */
export function CaseButton() {
  const shown = useDevice((s) => s.caseShown);
  const label = shown ? 'Hide the case' : 'Show the case';
  return (
    <div className="bench-tool">
      <button type="button" className="tool-btn case-toggle" aria-pressed={shown} title={label} onClick={() => deviceStore.setCaseShown(!shown)}>
        <Icon d={CASE} /><span className="visually-hidden">Case shown</span>
      </button>
    </div>
  );
}

export function PartsButton() {
  const [open, setOpen, box] = usePopover();
  const device = useDevice((s) => s.device);
  const selected = useDevice((s) => s.selected);
  const [note, setNote] = useState<string | null>(null);
  const place = (c: CatalogPart, add: boolean) => {
    const target = add ? null : swapTarget(device, selected, c);
    const done = target
      ? deviceStore.apply({ kind: 'swap_part', part: target, catalogId: c.id }, `Swapped in ${c.name}`)
      : deviceStore.apply({ kind: 'add_part', catalogId: c.id }, `Added ${c.name}`);
    const sizeless = (!c.body || !c.heightMm) && !device.parts.some((p) => p.kind === c.kind);
    setNote(done ? null : add && sizeless ? `Its datasheet gives no size, so it can only replace a part of its kind` : `No room on the board for ${c.name}`);
    if (done) { deviceStore.select(target ?? deviceStore.get().device.parts.at(-1)!.id); setOpen(false); }
  };
  return (
    <div className="bench-tool" ref={box}>
      <button type="button" className="tool-btn" aria-expanded={open} aria-controls="parts-library" title="Parts library" onClick={() => setOpen(!open)}>
        <Icon d={CHIP} /><span className="visually-hidden">Parts library</span>
      </button>
      {open && (
        <div id="parts-library" className="tool-pop parts-library" role="dialog" aria-label="Parts library">
          {(Object.keys(CATEGORY_LABEL) as Category[]).map((cat) => (
            <section key={cat}>
              <h3>{CATEGORY_LABEL[cat]}</h3>
              {CATALOG.filter((c) => c.category === cat).map((c) => {
                const target = swapTarget(device, selected, c);
                const onBoard = device.parts.some((p) => p.catalogId === c.id);
                return (
                  <div key={c.id} className={`lib-row${onBoard ? ' on' : ''}`}>
                    <div className="lib-name"><strong>{c.name}</strong><span>{c.specs[0].label} {c.specs[0].text}<a className="src" href={c.specs[0].cite.url} target="_blank" rel="noreferrer" title={`${c.specs[0].cite.doc}, ${c.specs[0].cite.where}`} aria-label={`Source: ${c.specs[0].cite.doc}`}>↗</a></span></div>
                    {target && <button type="button" className="fix" onClick={() => place(c, false)} disabled={device.parts.find((p) => p.id === target)?.catalogId === c.id}>Use</button>}
                    <button type="button" className="lib-add" onClick={() => place(c, true)} aria-label={`Add another ${c.name}`} title="Add another">+</button>
                  </div>
                );
              })}
            </section>
          ))}
          {note && <p className="bad" role="status">{note}</p>}
        </div>
      )}
    </div>
  );
}

/** Whether this browser can record a clip, checked once. */
const CLIP = clipSupport(typeof MediaRecorder === 'undefined' ? undefined : MediaRecorder, typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype);

export function SaveButton() {
  const [open, setOpen, box] = usePopover();
  /** What is being saved now (pictures and the clip take a few seconds), and what went wrong last. */
  const [working, setWorking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const save = (what: 'scene' | 'csv' | 'json') => {
    const { device: d, readings: r, antennaGHz } = deviceStore.get();
    const base = fileBase(d);
    if (what === 'scene') download(`${base}${SCENE_EXTENSION}`, sceneToJson(d, creditTextOf(d)), 'application/json');
    else if (r && what === 'csv') download(`${base}-readings.csv`, readingsCsv(d, r, antennaGHz), 'text/csv');
    else if (r) download(`${base}-readings.json`, readingsJson(d, r, antennaGHz), 'application/json');
    setOpen(false);
  };
  /** Pictures and the clip keep the menu open to show progress, and close it once the file is handed over. */
  const saveOverTime = async (what: 'images' | 'clip') => {
    const { device: d, lens } = deviceStore.get();
    setProblem(null);
    try {
      if (what === 'images') download(viewsZipName(d), await pictureViews((l) => setWorking(`Picturing the ${VIEW_NAME[l]} view`)), 'application/zip');
      else if (CLIP.ok) { setWorking(`Recording ${CLIP_SECONDS} seconds of this view`); download(clipFileName(d, lens), await recordClip(CLIP), 'video/webm'); }
      setOpen(false);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setWorking(null);
    }
  };
  const hasReadings = useDevice((s) => s.readings !== null);
  return (
    <div className="bench-tool" ref={box}>
      <button type="button" className="tool-btn" aria-expanded={open} aria-controls="save-menu" title="Save" onClick={() => setOpen(!open)}>
        <Icon d={SAVE} /><span className="visually-hidden">Save</span>
      </button>
      {open && (
        <div id="save-menu" className="tool-pop save-menu" role="menu" aria-label="Save">
          <button type="button" role="menuitem" disabled={!!working} onClick={() => save('scene')}>Scene <span>{SCENE_EXTENSION}, opens here again</span></button>
          <button type="button" role="menuitem" disabled={!!working} onClick={() => void saveOverTime('images')}>Images <span>each view as PNG, in a zip</span></button>
          {CLIP.ok
            ? <button type="button" role="menuitem" disabled={!!working} onClick={() => void saveOverTime('clip')}>Clip <span>{CLIP_SECONDS} s WebM of this view</span></button>
            : <p className="save-note">{CLIP.why}</p>}
          {working && <p className="save-note" role="status">{working}</p>}
          {problem && <p className="bad" role="alert">{problem}</p>}
          <hr />
          <button type="button" role="menuitem" disabled={!hasReadings || !!working} onClick={() => save('csv')}>Readings <span>CSV</span></button>
          <button type="button" role="menuitem" disabled={!hasReadings || !!working} onClick={() => save('json')}>Readings <span>JSON</span></button>
        </div>
      )}
    </div>
  );
}
