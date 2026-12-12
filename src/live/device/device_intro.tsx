/**
 * The plain Device view, where a visit starts: what the thing is, in words anyone gets, with its parts labeled
 * on the model and one first move. No solve is drawn here; the other views add them one at a time.
 */
import { useLayoutEffect, useRef } from 'react';
import { pinToPart } from './scene3d';
import { deviceStore, useDevice } from './state';
import type { Part } from './device';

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

function Tag({ target, name, role }: { target: string; name: string; role?: string }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (el.current ? pinToPart(el.current, target) : undefined), [target]);
  return (
    <div ref={el} className="device-tag" data-target={target}>
      <span className="device-tag-dot" aria-hidden="true" />
      <span className="device-tag-text"><b>{name}</b>{role && <small>{role}</small>}</span>
    </div>
  );
}

/** Whether the board on the bench is the demo sensor (its parts by id), so the headline can name it. */
const isDemo = (parts: Part[]) => ['mcu', 'reg', 'bat'].every((id) => parts.some((p) => p.id === id));

/** An imported board can carry a hundred parts: tag only the ones that run hottest, then the biggest. */
const IMPORTED_TAGS = 5;
function taggedParts(parts: Part[], demo: boolean): Part[] {
  const solid = parts.filter((p) => p.kind !== 'mesh');
  if (demo) return solid;
  return [...solid].sort((a, b) => b.watts - a.watts || b.wMm * b.dMm - a.wMm * a.dMm).slice(0, IMPORTED_TAGS);
}

export function DeviceIntro({ withTitle }: { withTitle: boolean }) {
  const d = useDevice((s) => s.device);
  const demo = isDemo(d.parts);
  return (
    <div className="device-intro">
      {withTitle && (
        <div className="device-intro-head">
          <h1 className="bench-title device-intro-title">{demo ? 'A wireless sensor in its case' : 'Your board in its case'}</h1>
          <p className="device-intro-line">
            {demo ? 'It measures, then sends the readings over Wi-Fi from its antenna. ' : ''}
            Each view shows one thing at work: heat, signal, airflow, bending.
          </p>
          <button type="button" className="device-intro-go" onClick={() => deviceStore.setLens('heat')}>See where it runs hot</button>
        </div>
      )}
      {/* What a part does is only known on the demo; on an imported board a role by kind would be a guess. */}
      {taggedParts(d.parts, demo).map((p) => <Tag key={p.id} target={p.id} name={demo ? NAME[p.id] ?? p.label : p.label} role={demo ? ROLE[p.kind] : undefined} />)}
      {d.hasAntenna !== false && <Tag target="antenna" name="Antenna" role="sends the signal" />}
      {d.inlet && <Tag target="inlet" name="Air vents" role="let air through" />}
    </div>
  );
}
