/**
 * The plain Device view, where a visit starts: what the thing is, in words anyone gets, with its parts labeled
 * on the model and one first move. No solve is drawn here; the other views add them one at a time.
 */
import { useLayoutEffect, useRef } from 'react';
import { pinToPart } from './scene3d';
import { BLOWS } from './case_air';
import { deviceStore, useDevice } from './state';
import { antennaBoxMm, isSampleCase, showsRadio, surroundingsOf, type Part } from './device';
import { deviceHeadline } from './headline';
import { creditOf, demoNameOf, isMadeUpSensor } from './demo_board';
import { mainPartId } from './tag_layout';

/** What each kind of part does, in plain words. */
const ROLE: Partial<Record<Part['kind'], string>> = {
  // The board runs from USB; a coin cell can't feed a Wi-Fi radio (hundreds of mA), it keeps the clock while unplugged.
  battery: 'keeps the clock when unplugged',
  regulator: 'turns 5 V into 3.3 V',
  chip: 'measures and talks Wi-Fi',
  connector: 'charges it',
};
/** Plainer names for the demo's parts. */
const NAME: Record<string, string> = { reg: 'Power regulator', usb: 'USB-C port', mcu: 'Radio chip', bat: 'Coin cell' };

/** required: a label that wins a crowded spot and shows on a small screen too (the main chip, the antenna, the case). */
function Tag({ target, name, role, required }: { target: string; name: string; role?: string; required?: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (el.current ? pinToPart(el.current, target) : undefined), [target]);
  return (
    <div ref={el} className="device-tag" data-target={target} data-required={required ? '1' : undefined}>
      <span className="device-tag-leader" aria-hidden="true" />
      <span className="device-tag-dot" aria-hidden="true" />
      <span className="device-tag-text"><b>{name}</b>{role && <small>{role}</small>}</span>
    </div>
  );
}

/** An imported board can carry a hundred parts: tag only the ones that run hottest, then the biggest. */
const IMPORTED_TAGS = 5;
/** Tagged parts' centers stay at least this far apart, mm, so their labels don't overlap. */
const TAG_CLEARANCE_MM = 12;
function taggedParts(parts: Part[], madeUp: boolean): Part[] {
  const solid = parts.filter((p) => p.kind !== 'mesh');
  if (madeUp) return solid;
  // Parts close together would stack their tags on each other, so a tag goes only to a part clear of those already tagged.
  const tagged: Part[] = [];
  const center = (p: Part) => [p.xMm + p.wMm / 2, p.yMm + p.dMm / 2];
  for (const p of [...solid].sort((a, b) => b.watts - a.watts || b.wMm * b.dMm - a.wMm * a.dMm)) {
    if (tagged.length === IMPORTED_TAGS) break;
    const [x, y] = center(p);
    if (tagged.every((q) => { const [qx, qy] = center(q); return Math.hypot(x - qx, y - qy) >= TAG_CLEARANCE_MM; })) tagged.push(p);
  }
  return tagged;
}

/** The credit the license of the board on the bench asks for, with links to its source and license; nothing for a person's own board. */
export function BoardCredit({ className }: { className: string }) {
  const credit = useDevice((s) => creditOf(s.device));
  return credit && (
    <p className={className}>
      {credit.line} <a href={credit.sourceUrl} target="_blank" rel="noopener noreferrer">Source</a>{' '}
      <a href={credit.licenseUrl} target="_blank" rel="noopener noreferrer">License</a>
    </p>
  );
}

/** First-run pointers: the demo says the bench takes your own board; your board says it takes your own case. */
export function DeviceIntro({ withTitle, onBring }: { withTitle: boolean; onBring: () => void }) {
  const d = useDevice((s) => s.device);
  const caseShown = useDevice((s) => s.caseShown);
  // The made-up sensor's parts have known roles; a real demo board is tagged as any imported board is.
  const madeUp = isMadeUpSensor(d);
  const demoName = demoNameOf(d);
  const surroundings = surroundingsOf(d);
  const mainPart = mainPartId(d.parts);
  return (
    <div className="device-intro">
      {withTitle && (
        <div className="device-intro-head">
          <h1 className="bench-title device-intro-title">{deviceHeadline(demoName, surroundings, { sampleCase: isSampleCase(d), fan: !!d.fan })}</h1>
          <p className="device-intro-line">
            {madeUp ? 'It measures, then sends the readings over Wi-Fi from its antenna. ' : ''}
            {/* A board with no antenna has no Signal view to speak of. */}
            Each view shows one thing at work: {showsRadio(d) ? 'heat, signal, airflow, bending.' : 'heat, airflow, bending.'}
          </p>
          <div className="device-intro-actions">
            <button type="button" className="device-intro-go" onClick={() => deviceStore.setLens('heat')}>See where it runs hot</button>
            {demoName && <button type="button" className="device-intro-go quiet" onClick={onBring}>Try your own board</button>}
            {!demoName && !d.enclosure && <button type="button" className="device-intro-go quiet" onClick={onBring}>Add its case</button>}
          </div>
          {d.fan && !d.fan.directionKnown && (
            <div className="device-intro-ask" role="group" aria-label="Which way the fan blows">
              <p>Your board has a fan. Which way does it blow?</p>
              {(['in', 'out'] as const).map((way) => (
                <button key={way} type="button" className="device-intro-go quiet" onClick={() => deviceStore.apply({ kind: 'set_fan', fan: { ...d.fan!, blows: way, directionKnown: true } }, `Fan blowing ${BLOWS[way].toLowerCase()}`)}>{BLOWS[way]}</button>
              ))}
            </div>
          )}
          <p className="device-intro-hint">
            {surroundings === 'starter_box'
              ? 'Starter box (not your case). Open a KiCad, Eagle or Gerber file, or drop it anywhere here. Its case can follow as an STL or OBJ.'
              : surroundings === 'own_case' && isSampleCase(d)
                ? `In a sample case made for this demo, not yours${d.fan ? `, with a ${d.fan.sizeMm} mm fan on its side` : ''}. Pick Open air in the Case bar of the heat or air view, or drop your own STL or OBJ case.`
                : surroundings === 'own_case' && d.enclosure
                ? `Inside your case (${d.enclosure.label}). The Case button up top ${caseShown ? 'hides' : 'shows'} it.`
                : 'In open room air. Drop an STL or OBJ case to fit it round the board.'}
          </p>
          <BoardCredit className="device-intro-credit" />
        </div>
      )}
      {/* The demo's sample case is named on the case itself, so it never reads as the person's own. */}
      {surroundings === 'own_case' && isSampleCase(d) && caseShown && <Tag target="case" name="Sample case" role="made for this demo" required />}
      {/* What a part does is only known on the demo; on an imported board a role by kind would be a guess. The part that
          draws the most power (the main chip) is always labeled. */}
      {taggedParts(d.parts, madeUp).map((p) => <Tag key={p.id} target={p.id} name={madeUp ? NAME[p.id] ?? p.label : p.label} role={madeUp ? ROLE[p.kind] : undefined} required={p.id === mainPart} />)}
      {antennaBoxMm(d) && <Tag target="antenna" name="Antenna" role="sends the signal" required />}
      {surroundings === 'starter_box' && d.inlet && caseShown && <Tag target="inlet" name="Air vents" role="let air through" />}
    </div>
  );
}
