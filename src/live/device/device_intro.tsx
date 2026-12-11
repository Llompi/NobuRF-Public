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
      {d.parts.filter((p) => p.kind !== 'mesh').map((p) => <Tag key={p.id} target={p.id} name={NAME[p.id] && demo ? NAME[p.id] : p.label} role={ROLE[p.kind]} />)}
      {d.hasAntenna !== false && <Tag target="antenna" name="Antenna" role="sends the signal" />}
      {d.inlet && <Tag target="inlet" name="Air vents" role="let air through" />}
    </div>
  );
}
