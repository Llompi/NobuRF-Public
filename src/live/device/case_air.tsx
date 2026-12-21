/**
 * How the case vents and where the device stands, picked in the heat and air views: the two things that most change
 * how warm a small board in a printed case runs.
 */
import { FAN_SIZES_MM, fanFastestMps, fanFreeAirCfm, fanInCaseCfm, fanShareOf, NEW_FAN, SETTING_LABEL, settingOf, VENTING_LABEL, ventingOf, type Fan, type Setting, type Venting } from './device';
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
export const BLOWS: Record<Fan['blows'], string> = { in: 'Into the case', out: 'Out of the case' };

/** Below this share of its in-case air, the fan's note says the case holds it back. */
const HELD_BACK = 0.95;
/** Rough airflow in words: a fan's free-air rating, what it moves through a small case, and less where this case's far vent is small for it. */
const fanAirflowWords = (sizeMm: number, share: number) =>
  `A ${sizeMm} mm fan is rated about ${fanFreeAirCfm(sizeMm).toFixed(0)} CFM in free air; through a small case it moves about ${fanInCaseCfm(sizeMm).toFixed(0)}.`
  + (share < HELD_BACK ? ` This case's far vent is small for it, so it moves about ${(fanInCaseCfm(sizeMm) * share).toFixed(1)} CFM here.` : '');
/** When the air solve put air faster than the fan can push, the note says why the fastest air shows at the fan's limit. */
const atLimitWords = (sizeMm: number) =>
  ` The air solve is a flat slice, so it squeezes air beside parts that real air would also go over: the fastest air shows at this fan's limit, about ${fanFastestMps(sizeMm).toFixed(1)} m/s.`;

function FanPicks() {
  const fan = useDevice((s) => s.device.fan ?? null);
  const share = useDevice((s) => fanShareOf(s.device));
  const atLimit = useDevice((s) => s.shownReadings?.airPeakAtFanLimit === true);
  const setFan = (next: Fan | null, label: string) => deviceStore.apply({ kind: 'set_fan', fan: next }, label);
  const sizeKey = fan && FAN_SIZES_MM.includes(fan.sizeMm as (typeof FAN_SIZES_MM)[number]) ? String(fan.sizeMm) : fan ? '' : 'none';
  return (
    <>
      <Pick label="Fan" options={FAN_PICK} value={sizeKey}
        onPick={(k) => setFan(k === 'none' ? null : { ...(fan ?? NEW_FAN), sizeMm: Number(k) }, k === 'none' ? 'No fan' : `${k} mm fan`)} />
      {fan && <Pick<Fan['onVent']> label="On" options={ON_VENT} value={fan.onVent} onPick={(v) => setFan({ ...fan, onVent: v }, `Fan on the ${ON_VENT[v].toLowerCase()}`)} />}
      {fan && <Pick<Fan['blows']> label="Blows" options={BLOWS} value={fan.blows} onPick={(v) => setFan({ ...fan, blows: v, directionKnown: true }, `Fan blowing ${BLOWS[v].toLowerCase()}`)} />}
      {fan && <p className="case-air-note">{fanAirflowWords(fan.sizeMm, share)}{atLimit ? atLimitWords(fan.sizeMm) : ''}{fan.directionKnown ? '' : ' Which way it blows is a guess until you pick.'}</p>}
    </>
  );
}

/** Where the device stands, in a word for the folded picks' line. */
const PLACE_WORD: Record<Setting, string> = { indoors: 'indoors', outdoors: 'outside in the sun' };

export function CaseAirPicks() {
  const d = useDevice((s) => s.device);
  const insideC = useDevice((s) => s.shownReadings?.caseAirC);
  const venting = ventingOf(d), setting = settingOf(d);
  // Folded to one line that says how the case is set, so the picks never cover the board or the notes; a tap opens them.
  return (
    <details className="case-air">
      <summary>Case<small>{[VENTING_LABEL[venting], PLACE_WORD[setting], d.fan ? `${d.fan.sizeMm} mm fan` : 'no fan'].join(' · ')}</small></summary>
      <div className="case-air-rows">
        <Pick<Venting> label="Case" options={VENTING_LABEL} value={venting}
          onPick={(v) => deviceStore.apply({ kind: 'set_venting', venting: v }, `Case: ${VENTING_LABEL[v].toLowerCase()}`)} />
        <Pick<Setting> label="Where" options={SETTING_LABEL} value={setting}
          onPick={(v) => deviceStore.apply({ kind: 'set_setting', setting: v }, SETTING_LABEL[v])} />
        <FanPicks />
        <p className="case-air-note">
          {venting === 'sealed' ? 'Holes as small as a mic or button hole move no air, so a case with only those is sealed. ' : ''}
          {insideC !== undefined && `${venting === 'sealed' ? 'Air inside the case' : 'Air coming in'}: about ${Math.round(insideC)} °C ${setting === 'outdoors' ? `in ${Math.round(d.airC)} °C air, sun on the lid` : `in a ${Math.round(d.airC)} °C room`}.`}
        </p>
      </div>
    </details>
  );
}
