/**
 * How the board sits (open air, your imported case, or the labeled starter box), how the case vents,
 * where the device stands, and any fan driving the air.
 */
import { useState } from 'react';
import {
  airSpeedInMps,
  caseOpenings,
  FAN_HELD_BACK_SHARE,
  FAN_RATING_WORDS,
  FAN_SIZES_MM,
  fanFastestMps,
  fanFreeAirCfm,
  fanInCaseCfm,
  fanGrilleNote,
  fanOpeningNote,
  fanShareOf,
  NEW_FAN,
  OPEN_AIR_SUN_ABSORBED,
  openAirSunW,
  openingWords,
  ownCaseRefusal,
  ownCaseSealed,
  readingsAllSealed,
  sealedReadingNote,
  SETTING_LABEL,
  settingOf,
  SIDE_WORD,
  surroundingsChange,
  surroundingsLabels,
  surroundingsOf,
  VENTING_LABEL,
  ventingNotes,
  ventingOf,
  type CaseOpening,
  type CaseWall,
  type Fan,
  type Setting,
  type Surroundings,
  type Venting,
} from './device';
import { deviceStore, useDevice } from './state';

function Pick<T extends string>({ label, options, value, onPick }: { label: string; options: Record<T, string>; value: T; onPick: (v: T) => void }) {
  return (
    <div className="case-air-row">
      <span className="case-air-label">{label}</span>
      <div className="pi-modes" role="radiogroup" aria-label={label}>
        {(Object.keys(options) as T[]).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? 'on' : ''} onClick={() => { if (value !== k) onPick(k); }}>{options[k]}</button>
        ))}
      </div>
    </div>
  );
}

/** The fan's picks: its size (or none), which end's vent it sits over, and which way it blows. */
const FAN_PICK: Record<string, string> = { none: 'None', ...Object.fromEntries(FAN_SIZES_MM.map((s) => [String(s), `${s} mm`])) };
const ON_VENT: Record<Fan['onVent'], string> = { inlet: 'Left vent', outlet: 'Right vent' };
const WALL_LABEL: Record<CaseWall, string> = { xMin: 'Left', xMax: 'Right', yMin: 'Front', yMax: 'Back' };
export const BLOWS: Record<Fan['blows'], string> = { in: 'Into the case', out: 'Out of the case' };

/**
 * Rough airflow in words: a fan's free-air rating, what it moves through a small case, and less where the starter box's
 * far vent is small for it. In your case fanOpeningNote says what holds the fan back, so share is 1 there.
 */
const fanAirflowWords = (sizeMm: number, share: number) =>
  `A ${sizeMm} mm fan is rated about ${fanFreeAirCfm(sizeMm).toFixed(0)} CFM in free air (${FAN_RATING_WORDS}); through a small case it moves about ${fanInCaseCfm(sizeMm).toFixed(0)}.`
  + (share < FAN_HELD_BACK_SHARE ? ` This case's far vent is small for it, so it moves about ${(fanInCaseCfm(sizeMm) * share).toFixed(1)} CFM here.` : '');
/** When the air solve put air faster than the fan can push, the note says why the fastest air shows at the fan's limit. */
const atLimitWords = (sizeMm: number) =>
  ` The air solve is a flat slice, so it squeezes air beside parts that real air would also go over: the fastest air shows at this fan's limit, about ${fanFastestMps(sizeMm).toFixed(1)} m/s.`;

const openingLabel = (o: CaseOpening) => `${WALL_LABEL[o.wall]} (${Math.round(o.widthMm)} mm)`;
/** Which way an open-air fan sends the air: across the board from its side, or drawn across toward it. */
const BLOWS_OPEN_AIR: Record<Fan['blows'], string> = { in: 'Across the board', out: 'Draws air toward it' };

function FanPicks({ surroundings, openings }: { surroundings: Surroundings; openings: CaseOpening[] }) {
  const fan = useDevice((s) => s.device.fan ?? null);
  const share = useDevice((s) => fanShareOf(s.device));
  const heldBack = useDevice((s) => fanOpeningNote(s.device));
  const grille = useDevice((s) => fanGrilleNote(s.device));
  // A fan over every opening of your case moves no air: its grille note says so, in place of the airflow words.
  const coversAll = useDevice((s) => surroundingsOf(s.device) === 'own_case' && !!s.device.fan && ownCaseSealed(s.device));
  const speedMps = useDevice((s) => airSpeedInMps(s.device));
  const atLimit = useDevice((s) => s.shownReadings?.airPeakAtFanLimit === true);
  const setFan = (next: Fan | null, label: string) => deviceStore.apply({ kind: 'set_fan', fan: next }, label);
  const sizeKey = fan && FAN_SIZES_MM.includes(fan.sizeMm as (typeof FAN_SIZES_MM)[number]) ? String(fan.sizeMm) : fan ? '' : 'none';
  if (surroundings === 'own_case' && openings.length < 2) {
    return <p className="case-air-note">At least two side-wall openings are needed to run a fan.</p>;
  }
  const openingOptions = Object.fromEntries(openings.map((o, i) => [String(i), openingLabel(o)]));
  const guessed = fan && !fan.directionKnown ? ' Which way it blows is a guess until you pick.' : '';
  return (
    <>
      <Pick label="Fan" options={FAN_PICK} value={sizeKey}
        onPick={(k) => {
          if (k === 'none') { setFan(null, 'No fan'); return; }
          const base: Fan = fan ?? (surroundings === 'open_air'
            ? { ...NEW_FAN, fromSide: 'xMin' }
            : surroundings === 'own_case'
              ? { ...NEW_FAN, onOpening: 0 }
              : NEW_FAN);
          setFan({ ...base, sizeMm: Number(k) }, `${k} mm fan`);
        }} />
      {fan && surroundings === 'starter_box' && (
        <Pick<Fan['onVent']> label="On" options={ON_VENT} value={fan.onVent}
          onPick={(v) => setFan({ ...fan, onVent: v }, `Fan on the ${ON_VENT[v].toLowerCase()}`)} />
      )}
      {fan && surroundings === 'own_case' && (
        <Pick label="On" options={openingOptions} value={String(fan.onOpening)}
          onPick={(v) => setFan({ ...fan, onOpening: Number(v) }, `Fan on the ${openingWords(openings[Number(v)])}`)} />
      )}
      {fan && surroundings === 'open_air' && (
        <Pick<CaseWall> label="From" options={WALL_LABEL} value={fan.fromSide!}
          onPick={(v) => setFan({ ...fan, fromSide: v }, `Fan at the ${SIDE_WORD[v]} edge`)} />
      )}
      {fan && (
        <Pick<Fan['blows']> label="Blows" options={surroundings === 'open_air' ? BLOWS_OPEN_AIR : BLOWS} value={fan.blows}
          onPick={(v) => setFan({ ...fan, blows: v, directionKnown: true }, surroundings === 'open_air' ? `Fan: ${BLOWS_OPEN_AIR[v].toLowerCase()}` : `Fan blowing ${BLOWS[v].toLowerCase()}`)} />
      )}
      {fan && surroundings === 'open_air' && (
        <p className="case-air-note">{fan.blows === 'in'
          ? `Blows room air across the board from its ${SIDE_WORD[fan.fromSide!]} edge, about ${speedMps.toFixed(1)} m/s, modeled as a uniform breeze along that whole edge.`
          : `Draws room air across the board toward its ${SIDE_WORD[fan.fromSide!]} edge, about ${speedMps.toFixed(1)} m/s, modeled as a uniform breeze coming in along the whole far edge.`}
          {' Open air uses a more damped flow solve than the cases do.'}{guessed}</p>
      )}
      {fan && surroundings !== 'open_air' && (
        <p className="case-air-note">{coversAll ? grille : `${fanAirflowWords(fan.sizeMm, surroundings === 'own_case' ? 1 : share)}${grille ? ` ${grille}` : ''}${heldBack ? ` ${heldBack}` : ''}`}{atLimit ? atLimitWords(fan.sizeMm) : ''}{guessed}</p>
      )}
    </>
  );
}

/**
 * The starter box runs 0.3.0's model unchanged (S1), which on a long board can read a few vents as warmer than sealed,
 * or a bigger fan as warmer than a smaller one (round 5 review B, P2-1): its note says so, until a later release fixes it.
 */
const STARTER_BOX_ROUGH_WORDS = "Its vents and fan are a rough guide: it is 0.3.0's model, and on a long board it can read vents, or a bigger fan, as warmer.";

/** Where the device stands, in a word for the folded picks' line. */
const PLACE_WORD: Record<Setting, string> = { indoors: 'indoors', outdoors: 'outside in the sun' };

/** The board (by deviceStore generation) whose Case bar was left open, if any. The view's heading the bar sits in is
 *  drawn afresh whenever a screen's cards come and go, so the bar comes back as it was left; a new board or Start over
 *  starts it folded. */
let caseBarLeftOpenFor: number | null = null;
/** The Case bar opened or folded (its toggle event). */
export function caseBarToggled(open: boolean): void { caseBarLeftOpenFor = open ? deviceStore.get().generation : null; }

export function CaseAirPicks() {
  const [openWhenDrawn] = useState(() => caseBarLeftOpenFor === deviceStore.get().generation);
  const d = useDevice((s) => s.device);
  const shownReadings = useDevice((s) => s.shownReadings);
  const insideC = shownReadings?.caseAirC;
  const surroundings = surroundingsOf(d);
  const venting = ventingOf(d);
  const setting = settingOf(d);
  const openings = caseOpenings(d);
  const sunW = openAirSunW(d);
  // Your case is offered only when the board sits inside it with air round it: a solid block stands as the starter box
  // sized to it, and a case whose lid or walls the board runs into isn't one the board sits in.
  // The demo's sample case is called that, never "Your case".
  const labels = surroundingsLabels(d);
  const surroundingsOptions = !ownCaseRefusal(d)
    ? ({ open_air: labels.open_air, own_case: labels.own_case, starter_box: labels.starter_box } as Record<Surroundings, string>)
    : ({ open_air: labels.open_air, starter_box: labels.starter_box } as Record<Surroundings, string>);
  // What happened to the fan goes in the move's own words, so the move list says it.
  const pickSurroundings = (v: Surroundings) => deviceStore.apply({ kind: 'set_surroundings', surroundings: v }, [labels[v], ...surroundingsChange(d, v).notes].join('. '));
  const summaryParts = surroundings === 'starter_box'
    ? [labels.starter_box, VENTING_LABEL[venting], PLACE_WORD[setting], d.fan ? `${d.fan.sizeMm} mm fan` : 'no fan']
    : surroundings === 'open_air'
      ? [labels.open_air, PLACE_WORD[setting], d.fan ? `${d.fan.sizeMm} mm fan` : 'still room']
      : [labels.own_case, `${openings.length} ${openings.length === 1 ? 'opening' : 'openings'}`, PLACE_WORD[setting], d.fan ? `${d.fan.sizeMm} mm fan` : 'no fan'];

  // Folded to one line that says how the surroundings are set, so the picks never cover the board or the notes; a tap opens them.
  return (
    <details className="case-air" open={openWhenDrawn} onToggle={(e) => caseBarToggled(e.currentTarget.open)}>
      <summary>Case<small>{summaryParts.join(' · ')}</small></summary>
      <div className="case-air-rows">
        <Pick<Surroundings> label="Space" options={surroundingsOptions} value={surroundings}
          onPick={pickSurroundings} />
        {surroundings === 'starter_box' && (
          <Pick<Venting> label="Case" options={VENTING_LABEL} value={venting}
            onPick={(v) => deviceStore.apply({ kind: 'set_venting', venting: v }, [`Case: ${VENTING_LABEL[v].toLowerCase()}`, ...ventingNotes(d, v)].join('. '))} />
        )}
        <Pick<Setting> label="Where" options={SETTING_LABEL} value={setting}
          onPick={(v) => deviceStore.apply({ kind: 'set_setting', setting: v }, SETTING_LABEL[v])} />
        {surroundings === 'own_case' && (
          <p className="case-air-note">
            {openings.length === 0
              ? 'No side-wall openings found at board height, so this case is sealed.'
              : `Openings found: ${openings.map((o) => `${WALL_LABEL[o.wall]} at ${Math.round(o.centerMm)} mm (${Math.round(o.widthMm)} mm wide)`).join(', ')}.`}
            {shownReadings?.sealedReadingShown ? ` ${sealedReadingNote(d, shownReadings)}` : ''}
          </p>
        )}
        <FanPicks surroundings={surroundings} openings={openings} />
        <p className="case-air-note">
          {surroundings === 'starter_box' && (d.enclosure ? `Starter box sized to ${d.enclosure.label} (not your case's own openings). ` : 'Starter box (not your case). ')}
          {surroundings === 'starter_box' && venting === 'sealed' ? 'Holes as small as a mic or button hole move no air, so a case with only those is sealed. ' : ''}
          {surroundings === 'starter_box' ? `${STARTER_BOX_ROUGH_WORDS} ` : ''}
          {surroundings === 'open_air'
            ? (d.fan ? `Room air: about ${Math.round(d.airC)} °C blowing across the board.` : `Still room air: about ${Math.round(d.airC)} °C with natural convection and radiation.`)
              + (sunW > 0 ? ` The sun falls on the board itself: its top face takes in about ${sunW.toFixed(1)} W (${Math.round(d.sunWm2 ?? 0)} W/m², ${Math.round(OPEN_AIR_SUN_ABSORBED * 100)} % absorbed).` : '')
            : insideC !== undefined && `${(surroundings === 'starter_box' ? venting === 'sealed' : ownCaseSealed(d) || (shownReadings !== null && readingsAllSealed(d, shownReadings))) ? 'Air inside the case' : 'Air coming in'}: about ${Math.round(insideC)} °C ${setting === 'outdoors' ? `in ${Math.round(d.airC)} °C air, sun on the lid` : `in a ${Math.round(d.airC)} °C room`}.`}
        </p>
      </div>
    </details>
  );
}
