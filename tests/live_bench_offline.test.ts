import { describe, expect, it } from 'vitest';
import { composeBenchOffline } from '../src/live/device/offline';

describe('bench offline screens', () => {
  it('keeps the demo ids on the demo board', () => {
    expect(composeBenchOffline('What runs hot?')).toContain('Callout("reg"');
  });
  it("swaps in an imported board's hottest parts and drops callouts it cannot place", () => {
    const p = composeBenchOffline('What runs hot?', [{ id: 'U2', label: 'U2 AMS1117-3.3' }]);
    expect(p).toContain('Callout("U2", "Hottest: U2 AMS1117-3.3"');
    expect(p).not.toMatch(/"mcu"|c2/);
  });
});
