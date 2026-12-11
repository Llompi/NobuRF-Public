import { describe, expect, it } from 'vitest';
import { demoDevice, DeviceSim, type Device } from '../src/live/device/device';
import { applyMove } from '../src/live/device/moves';
import { alternativesFor, CATALOG, catalogPart, citesOf, powerOf, railLoadW, USB_V } from '../src/live/device/catalog';

const settle = (d: Device) => { const s = new DeviceSim(d); for (let i = 0; i < 120; i++) s.tick(20, 40); return s.readings(); };
const swap = (d: Device, part: string, catalogId: string, mode?: string) => applyMove(d, { kind: 'swap_part', part, catalogId, mode });
const part = (d: Device, id: string) => d.parts.find((p) => p.id === id)!;

describe('parts catalog', () => {
  it('every number a part brings has a source: a datasheet link and where in it', () => {
    for (const c of CATALOG) {
      const cites = citesOf(c);
      expect(cites.length).toBeGreaterThan(0);
      for (const x of cites) { expect(x.url).toMatch(/^https:\/\//); expect(x.where.length).toBeGreaterThan(3); expect(x.doc.length).toBeGreaterThan(3); }
      if (c.modes) for (const m of c.modes) expect(m.cite.url).toMatch(/^https:/);
      if (c.regulator) { expect(c.regulator.iqCite.url).toMatch(/^https:/); if (c.regulator.type === 'buck') expect(c.regulator.efficiencyCite?.url).toMatch(/^https:/); }
    }
  });

  it('a size the datasheet does not give is kept from the part it replaces, never made up', () => {
    const d = demoDevice();
    const usb = part(d, 'usb'), mcu = part(d, 'mcu');
    const c = catalogPart('usb4105')!;
    expect(c.body).toBeUndefined();
    const s = part(swap(d, 'usb', 'usb4105'), 'usb');
    expect([s.wMm, s.dMm, s.heightMm]).toEqual([usb.wMm, usb.dMm, usb.heightMm]);
    expect(catalogPart('esp32-c3')!.heightMm).toBeUndefined();
    expect(part(swap(d, 'mcu', 'esp32-c3'), 'mcu').heightMm).toBe(mcu.heightMm);
  });

  it('a swap keeps the part id, so its traces stay wired, and takes the datasheet size', () => {
    const d = swap(demoDevice(), 'reg', 'ams1117-3.3');
    const reg = part(d, 'reg');
    expect(reg.catalogId).toBe('ams1117-3.3');
    expect([reg.wMm, reg.dMm, reg.heightMm]).toEqual([6.5, 3.5, 1.8]);
    expect(d.traces?.some((t) => t.from === 'reg' || t.to === 'reg')).toBe(true);
  });

  it('the linear regulator burns the 1.7 V drop times what the chips draw, plus its quiescent current', () => {
    const d = swap(demoDevice(), 'reg', 'ams1117-3.3');
    // The demo radio chip is not from the catalog: it draws the 0.6 W set on it from the 3.3 V rail.
    const loadA = 0.6 / 3.3;
    expect(part(d, 'reg').watts).toBeCloseTo((USB_V - 3.3) * loadA + USB_V * 0.005, 3);
  });

  it('an ESP32-C3 sending makes the regulator hotter than listening, and the chip follows its mode', () => {
    const tx = swap(swap(demoDevice(), 'reg', 'ams1117-3.3'), 'mcu', 'esp32-c3', 'tx');
    const rx = applyMove(tx, { kind: 'set_mode', part: 'mcu', mode: 'rx' });
    expect(railLoadW(tx)).toBeCloseTo(3.3 * 0.335, 6);
    expect(part(tx, 'mcu').watts).toBeCloseTo(3.3 * 0.335 - 0.1259, 3);
    expect(part(tx, 'reg').watts).toBeGreaterThan(part(rx, 'reg').watts * 3);
    expect(part(rx, 'mcu').watts).toBeCloseTo(3.3 * 0.084, 3);
  });

  it('a buck in place of the linear regulator cuts its heat, and the board shows it', () => {
    const ldo = swap(swap(demoDevice(), 'mcu', 'esp32-c3', 'tx'), 'reg', 'ams1117-3.3');
    const buck = swap(ldo, 'reg', 'tlv62569');
    expect(part(buck, 'reg').watts).toBeLessThan(part(ldo, 'reg').watts / 5);
    expect(settle(buck).partTempC.reg).toBeLessThan(settle(ldo).partTempC.reg - 5);
  });

  it('a Bluetooth chip in place of Wi-Fi draws a small fraction of the power', () => {
    const wifi = swap(demoDevice(), 'mcu', 'esp32-c3', 'tx');
    const ble = swap(wifi, 'mcu', 'nrf52840', 'tx8');
    expect(part(ble, 'mcu').watts).toBeLessThan(part(wifi, 'mcu').watts / 10);
  });

  it('the USB connector contact loss is worked out, and stays in the milliwatts', () => {
    const d = swap(swap(swap(demoDevice(), 'mcu', 'esp32-c3', 'tx'), 'reg', 'ams1117-3.3'), 'usb', 'usb4105');
    const w = powerOf(d, part(d, 'usb'))!.watts;
    expect(w).toBeGreaterThan(0);
    expect(w).toBeLessThan(0.01);
  });

  it('a catalog part ignores a hand-set power, and a hand-set chip still moves the catalog regulator', () => {
    const d = swap(demoDevice(), 'reg', 'ams1117-3.3');
    expect(applyMove(d, { kind: 'set_power', part: 'reg', watts: 3 })).toEqual(d);
    expect(part(applyMove(d, { kind: 'set_power', part: 'mcu', watts: 1.2 }), 'reg').watts).toBeGreaterThan(part(d, 'reg').watts);
  });

  it('adds a part from the library at a free spot, and offers swaps of the same kind', () => {
    const d = applyMove(demoDevice(), { kind: 'add_part', catalogId: 'nrf52840' });
    const added = d.parts.find((p) => p.catalogId === 'nrf52840')!;
    expect(added.id).toBe('radio');
    expect(alternativesFor(part(demoDevice(), 'reg')).map((c) => c.id)).toEqual(['ams1117-3.3', 'tlv62569']);
    expect(alternativesFor(added).map((c) => c.id)).not.toContain('nrf52840');
  });

  it('figures built on assumed numbers say so: a radio under the demo regulator, a library regulator under the demo chip', () => {
    const radio = swap(demoDevice(), 'mcu', 'nrf52840');
    expect(powerOf(radio, part(radio, 'mcu'))!.caveats.join(' ')).toMatch(/regulator's power is assumed and does not follow this radio/);
    const ldo = swap(demoDevice(), 'reg', 'ams1117-3.3');
    expect(powerOf(ldo, part(ldo, 'reg'))!.caveats.join(' ')).toMatch(/Radio chip 0.60 W, assumed/);
    const both = swap(ldo, 'mcu', 'esp32-c3');
    expect(powerOf(both, part(both, 'reg'))!.caveats.join(' ')).not.toMatch(/assumed/);
  });

  it('refuses a swap across kinds or into a mode the part does not have', () => {
    const d = demoDevice();
    expect(swap(d, 'bat', 'ams1117-3.3')).toEqual(d);
    expect(swap(d, 'mcu', 'esp32-c3', 'bogus')).toEqual(d);
  });

  it('a part with no datasheet size is only added when one of its kind is on the board to copy', () => {
    const noUsb = { ...demoDevice(), parts: demoDevice().parts.filter((p) => p.id !== 'usb'), traces: [] };
    expect(applyMove(noUsb, { kind: 'add_part', catalogId: 'usb4105' })).toEqual(noUsb);
    expect(applyMove(demoDevice(), { kind: 'add_part', catalogId: 'usb4105' }).parts.length).toBe(5);
  });

  it('the coin cell only says the connector powers the board when there is one; a second connector carries nothing', () => {
    const cell = swap(demoDevice(), 'bat', 'cr2032');
    expect(powerOf(cell, part(cell, 'bat'))!.how).toMatch(/runs from its connector/);
    const bare = { ...cell, parts: cell.parts.filter((p) => p.id !== 'usb'), traces: [] };
    expect(powerOf(bare, part(bare, 'bat'))!.how).toMatch(/No supply/);
    const two = applyMove(swap(swap(demoDevice(), 'usb', 'usb4105'), 'mcu', 'esp32-c3'), { kind: 'add_part', catalogId: 'usb4105' });
    const second = two.parts.find((p) => p.id === 'connector')!;
    expect(second.watts).toBe(0);
    expect(part(two, 'usb').watts).toBeGreaterThan(0);
  });
});
