/**
 * What a part is and why it matters here: the card a tap on a part brings up.
 * For a part from the curated library it shows the datasheet numbers with
 * their sources, how its heat on this board was worked out, and the parts it
 * can be swapped for; a tap on a swap or a mode re-runs the physics. A part
 * not from the library says where its power came from (assumed, set by you,
 * or from your AI with the datasheet it read) and offers library parts.
 */
import { useContext, useState } from 'react';
import { defineComponent } from '@openuidev/react-lang';
import { z } from 'zod/v4';
import { antennaShownAsCopper, blocksTheAir, type Device, type DeviceFields, type Part } from './device';
import { airNear, feedsAntenna, focusLens, gapToAntenna, inBand, NEAR_ANTENNA_MM, strainUnder } from './lens_read';
import { deviceStore, useDevice } from './state';
import { useRailPanel } from './drag_panel';
import { SHEET_ID } from './phone';
import { InPhoneSlot } from './phone_slot';
import { ScreenAwayContext, screenCards, usePutAway } from './screen_cards';
import { alternativesFor, catalogPart, citesOf, fmtW, powerOf, type CatalogPart, type Cite } from './catalog';
import { powerFromSentence } from './power_from';

export { strainUnder } from './lens_read';

/**
 * The line the card leads with in the lens you are looking through: the air
 * that reaches the part in Air, the strain under it in Flex, how it sits with
 * the antenna in Radio, its temperature in Heat (and All).
 */
export function lensLine(lens: string, d: Device, p: Part, tempC: number | undefined, f: { board: DeviceFields['board']; air: DeviceFields['air'] }, ghz: number): string | null {
  const L = focusLens(lens);
  if (L === 'air') {
    const v = airNear(p, f.air);
    return v < 0.05 ? 'Still air around it: the stream does not reach it' : `${v.toFixed(2)} m/s of air reaches it`;
  }
  if (L === 'flex') {
    const s = strainUnder(d, p, f.board.strainMicro, f.board.nx, f.board.ny, f.board.dMm);
    return d.press ? `${Math.round(s)} µε under it while pressed` : 'No press now: hold the board to bend it and read the strain here';
  }
  if (L === 'radio') {
    const copper = antennaShownAsCopper(d);
    if (copper) return `The antenna is ${copper.ref}, drawn in the board's own copper`;
    if (d.hasAntenna === false) return 'Live found no antenna on this board';
    const band = inBand(ghz) ? 'in band' : 'out of band';
    if (feedsAntenna(d, p)) return d.ownAntenna ? `Drives ${d.ownAntenna.ref}, your antenna; ${d.ownAntenna.unsolvableBecause ? 'it can\'t be solved from this file' : 'ask about it to open the panel that solves it'}` : `Drives the antenna, which tunes to ${ghz.toFixed(3)} GHz (${band})`;
    const gap = gapToAntenna(d, p);
    return gap < NEAR_ANTENNA_MM ? `${gap.toFixed(0)} mm from the antenna: close enough to pull its tuning` : `${gap.toFixed(0)} mm from the antenna: clear of it`;
  }
  return tempC !== undefined && Number.isFinite(tempC) && p.watts > 0 ? `Runs at ${tempC.toFixed(1)} °C` : null;
}

/** The short lines under the specs: what this part does to heat, air, bend and radio on this board now. */
export function whyItMatters(d: Device, p: Part, tempC: number | undefined, strainMicro: number, lens = 'all'): string[] {
  const out: string[] = [];
  if (tempC !== undefined && Number.isFinite(tempC) && p.watts > 0) out.push(`Runs at ${tempC.toFixed(1)} °C`);
  // Looking at heat, bend or radio, a line about the air is somebody else's story; Air and All carry it.
  if (!focusLens(lens) || lens === 'air') {
    if (blocksTheAir(p)) out.push(`Stands ${p.heightMm} mm tall, so it blocks the air`);
    else if (p.underside) out.push("On the board's underside, so it heats the board but stands clear of the air over the top");
  }
  if (d.press && strainMicro > 0) out.push(`${Math.round(strainMicro)} µε under it while pressed`);
  const c = catalogPart(p.catalogId);
  const mode = c?.modes?.find((m) => m.id === p.mode) ?? c?.modes?.[0];
  if (mode && Number.isFinite(mode.rfOutDbm) && feedsAntenna(d, p)) out.push(`Sends ${mode.rfOutDbm} dBm into the antenna`);
  if (c?.battery) {
    const radio = d.parts.map((x) => catalogPart(x.catalogId)?.modes?.find((m) => m.id === x.mode) ?? catalogPart(x.catalogId)?.modes?.[0]).filter(Boolean).sort((a, b) => b!.currentA - a!.currentA)[0];
    if (radio && radio.currentA > c.battery.pulseA) out.push(`Its pulse test is ${(c.battery.pulseA * 1000).toFixed(1)} mA; the radio here draws ${(radio.currentA * 1000).toFixed(radio.currentA < 0.1 ? 1 : 0)} mA`);
  }
  return out;
}

/** Citations grouped by document, each with the places in it that were read. */
function bySource(cites: Cite[]): Array<[Cite, string[]]> {
  const out = new Map<string, [Cite, string[]]>();
  for (const x of cites) { const e = out.get(x.url) ?? [x, []]; e[1].push(x.where); out.set(x.url, e); }
  return [...out.values()];
}

function Source({ url, title }: { url: string; title: string }) {
  return <a className="src" href={url} target="_blank" rel="noreferrer" title={title} aria-label={`Source: ${title}`}>↗</a>;
}

/**
 * The datasheet your AI says it read, as text: the link is there to copy or open by hand, never opened or fetched by
 * the page, since NobuRF has not checked it.
 */
export function AiSource({ source }: { source: Cite }) {
  return (
    <p className="pi-ai-source">
      <span className="pi-ai-source-doc">{source.doc}: {source.where}</span>
      <span className="pi-ai-source-url">{source.url}</span>
    </p>
  );
}

export function PartInfoPanel({ part: id }: { part: string }) {
  const device = useDevice((s) => s.device);
  const temp = useDevice((s) => s.shownReadings?.partTempC[id]);
  const lens = useDevice((s) => s.lens);
  const ghz = useDevice((s) => s.antennaGHz);
  useDevice((s) => s.shownReadings);
  const [showSources, setShowSources] = useState(false);
  // A library part's other parts stay folded until asked for: picking a part is the designer's call, so the card doesn't offer one.
  const [showOthers, setShowOthers] = useState(false);
  const rail = useRailPanel(id);
  const p = device.parts.find((x) => x.id === id);
  // × puts the card away with the pinned card on the same part, whose pin stays on the board (screen_cards.ts). A screen
  // made in another view steps its cards back, this one with them, until that view returns.
  const gone = usePutAway().has(id);
  const away = useContext(ScreenAwayContext);
  if (!p || gone || away) return null;
  const fields = deviceStore.sim.fields(), f = fields.board;
  const strain = strainUnder(device, p, f.strainMicro, f.nx, f.ny, f.dMm);
  const c = catalogPart(p.catalogId);
  const work = powerOf(device, p);
  const alts = alternativesFor(p);
  // The lens you are in leads the card; the other lines follow below without saying the same thing twice.
  const lead = lensLine(lens, device, p, temp, fields, ghz);
  const swap = (to: CatalogPart) => deviceStore.apply({ kind: 'swap_part', part: id, catalogId: to.id }, `Swapped in ${to.name}`);
  return (
    <section className="rail-panel part-info" data-target={id} aria-label={`About ${c?.name ?? p.label}`} {...rail.panelProps}>
      <button type="button" className="callout-close" aria-label="Dismiss this card" onClick={() => screenCards.putAway(id, 'cards')}>×</button>
      <h2>{c ? c.maker : 'Part'}</h2>
      <p className="pi-name">{c?.name ?? p.label}</p>
      {lead && <p className="pi-lead">{lead}</p>}
      {c && <p className="pi-what">{c.what}</p>}
      {c ? (
        <dl className="pi-specs">
          {c.specs.slice(0, 3).map((s) => <div key={s.label}><dt>{s.label}</dt><dd>{s.text}<Source url={s.cite.url} title={`${s.cite.doc}, ${s.cite.where}`} /></dd></div>)}
        </dl>
      ) : (
        <>
          <p className="pi-what">{p.watts > 0 || p.powerFrom ? `${fmtW(p.watts)} ${powerFromSentence(p)}.` : 'No datasheet behind it.'}{alts.length > 0 && ' Pick a catalog part:'}</p>
          {p.powerFrom?.by === 'your_ai' && <AiSource source={p.powerFrom.source} />}
        </>
      )}
      {c?.modes && (
        <div className="pi-modes" role="radiogroup" aria-label="Mode">
          {c.modes.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={(p.mode ?? c.modes![0].id) === m.id} className={(p.mode ?? c.modes![0].id) === m.id ? 'on' : ''}
              onClick={() => deviceStore.apply({ kind: 'set_mode', part: id, mode: m.id }, `${c.name}: ${m.label.toLowerCase()}`)}>{m.label}</button>
          ))}
        </div>
      )}
      {work && (
        <p className="pi-power"><span className="big">{fmtW(work.watts)}</span> <span className="unit">heat</span><span className="pi-how">{work.how}</span>{work.caveats.map((x) => <span key={x} className="pi-caveat">{x}</span>)}</p>
      )}
      {(() => { const rest = whyItMatters(device, p, temp, strain, lens).filter((l) => l !== lead); return rest.length > 0 && <ul className="pi-why">{rest.map((l) => <li key={l}>{l}</li>)}</ul>; })()}
      {alts.length > 0 && c && !showOthers && (
        <button type="button" className="link pi-others-toggle" aria-expanded={false} onClick={() => setShowOthers(true)}>Check another part</button>
      )}
      {alts.length > 0 && (!c || showOthers) && (
        <div className="pi-swaps" aria-label="Swap for">
          {alts.map((a) => <button key={a.id} type="button" className="fix" onClick={() => swap(a)}>{a.name}</button>)}
        </div>
      )}
      {c && (
        <>
          <button type="button" className="link pi-sources-toggle" aria-expanded={showSources} onClick={() => setShowSources((s) => !s)}>Sources</button>
          {showSources && <ul className="pi-sources">{bySource(citesOf(c)).map(([x, wheres]) => <li key={x.url}><a href={x.url} target="_blank" rel="noreferrer">{x.doc}</a>: {wheres.join('; ')}</li>)}</ul>}
        </>
      )}
    </section>
  );
}

export const PartInfo = defineComponent({
  name: 'PartInfo',
  description: 'Card about one part: what it is, its datasheet numbers with sources, the heat it makes on this board and how that was worked out, and parts from the library it can be swapped for (a tap swaps and the physics re-runs). Use it when the ask is about one part (a tap on it), in place of Readings. part: the part id.',
  props: z.object({ part: z.string() }),
  component: ({ props }) => <InPhoneSlot id={SHEET_ID} sidewaysToo><PartInfoPanel part={props.part} /></InPhoneSlot>,
});
