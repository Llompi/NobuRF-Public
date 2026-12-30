import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { madeUpSensorOnBench } from './live_made_up_sensor';
import { WebSocket } from 'ws';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiveMcp, livePageUrl, liveToken, originAllowed, tokenMatches } from '../server/live_mcp';
import { runTool, ToolError, type AgentEnv } from '../src/live/agent/actions';
import { benchPort } from '../src/live/agent/port';
import { driverName, TOOLS } from '../src/live/agent/protocol';
import { settingOf, ventingOf } from '../src/live/device/device';
import { deviceStore } from '../src/live/device/state';
import { gestures, type Gesture } from '../src/live/device/gestures';
import { RADIO_BAND } from '../src/live/device/moves';

/** A page-less env: the cursor goes nowhere, frames are short ticks, nothing on screen. */
function env(over: Partial<AgentEnv> = {}): AgentEnv & { pointed: string[] } {
  const pointed: string[] = [];
  return {
    pointed,
    point: async (t) => { pointed.push(t); },
    pointEl: async () => false,
    click() {},
    hold() {},
    frame: () => new Promise((r) => setTimeout(r, 16)),
    settle: async () => true,
    aborted: () => false,
    cardLanguage: () => 'root = Bench(...)',
    checkScreen: (p) => (p.startsWith('root = Bench(') ? [] : ['no root']),
    fixButton: () => null,
    lensButton: () => null,
    screenTitle: () => null,
    ...over,
  };
}

const heard: Gesture[] = [];
gestures.on((g) => heard.push(g));
const part = (id: string) => deviceStore.get().device.parts.find((p) => p.id === id)!;

describe('agent tools on the device', () => {
  beforeEach(() => { madeUpSensorOnBench(); heard.length = 0; });

  it('every listed tool has an object schema, and drivers get friendly names', () => {
    for (const t of TOOLS) expect(t.inputSchema.type).toBe('object');
    expect(driverName('claude-ai')).toBe('Claude');
    expect(driverName('claude-code')).toBe('Claude Code');
    expect(driverName('')).toBe('Your AI');
  });

  it('move_part glides the part to a clear spot, points at it first, and asks the bench as a drag does', async () => {
    const e = env();
    const out = await runTool('move_part', { part: 'reg', xMm: 72, yMm: 44 }, e) as { did: string };
    expect(part('reg')).toMatchObject({ xMm: 72, yMm: 44 });
    expect(e.pointed).toEqual(['reg']);
    expect(heard).toEqual([{ kind: 'drag', id: 'reg', fromMm: [60, 34], toMm: [72, 44] }]);
    expect(out.did).toMatch(/Moved reg/);
    // Z takes the whole drag back in one step, as it does a drag by hand.
    expect(deviceStore.undo()).toBe(true);
    expect(part('reg')).toMatchObject({ xMm: 60, yMm: 34 });
  }, 10_000);

  it('move_part refuses a spot on the antenna and names the parts when the id is wrong', async () => {
    await expect(runTool('move_part', { part: 'reg', xMm: 10, yMm: 20 }, env())).rejects.toThrow(/does not fit/);
    await expect(runTool('move_part', { part: 'cpu', xMm: 70, yMm: 40 }, env())).rejects.toThrow(/parts: mcu, reg, bat, usb/);
    expect(part('reg')).toMatchObject({ xMm: 60, yMm: 34 });
    expect(heard).toEqual([]);
  });

  it('Stop mid-drag stops the part where it is, and a hand that grabs the part wins over the AI', async () => {
    let stop = false;
    const stopping = runTool('move_part', { part: 'reg', xMm: 72, yMm: 44 }, env({ aborted: () => stop }));
    setTimeout(() => { stop = true; }, 300);
    await expect(stopping).rejects.toThrow(/pressed Stop/);
    const halfway = part('reg');
    expect(halfway.xMm).toBeGreaterThan(60);
    expect(halfway.xMm).toBeLessThan(72);
    madeUpSensorOnBench();
    const fighting = runTool('move_part', { part: 'reg', xMm: 72, yMm: 44 }, env());
    setTimeout(() => deviceStore.update((dev) => ({ ...dev, parts: dev.parts.map((q) => (q.id === 'reg' ? { ...q, xMm: 30, yMm: 44 } : q)) })), 300);
    await expect(fighting).rejects.toThrow(/moved the regulator by hand/);
    expect(part('reg')).toMatchObject({ xMm: 30, yMm: 44 });
    expect(heard).toEqual([]);
  }, 10_000);

  it('quiet changes say what happened instead of asking the bench', async () => {
    const said: string[] = [];
    const off = gestures.onSay((t) => said.push(t));
    await runTool('move_part', { part: 'reg', xMm: 72, yMm: 44, quiet: true }, env());
    off();
    expect(heard).toEqual([]);
    expect(said).toEqual(['Moved the regulator 16 mm']);
  }, 10_000);

  it('press loads the board where asked, clamps the force, and a screw then needs the press', async () => {
    await expect(runTool('make_move', { move: 'add_screw' }, env())).rejects.toThrow(/press the board first/);
    await runTool('press', { xMm: 50, yMm: 28, newtons: 500 }, env());
    expect(deviceStore.get().device.press).toEqual({ xMm: 50, yMm: 28, newtons: 60 });
    expect(heard.at(-1)).toMatchObject({ kind: 'press', xMm: 50, yMm: 28 });
    await expect(runTool('press', { xMm: 500, yMm: 28 }, env())).rejects.toThrow(/off the board/);
    const screws = deviceStore.get().device.screws.length;
    await runTool('make_move', { move: 'add_screw' }, env());
    expect(deviceStore.get().device.screws.length).toBe(screws + 1);
    await runTool('release_press', {}, env());
    expect(deviceStore.get().device.press).toBeNull();
  }, 10_000);

  it('the thicker board detunes the antenna and the retune brings it back in band, reported before and after', async () => {
    const thick = await runTool('make_move', { move: 'thicker_board' }, env()) as { changed: string[] };
    expect(deviceStore.get().antennaGHz).toBeLessThan(RADIO_BAND[0]);
    expect(thick.changed.join(' ')).toMatch(/Antenna 2\.41\d? → 2\.3\d+ GHz \(out of band\)/);
    const tune = await runTool('make_move', { move: 'retune_antenna' }, env()) as { changed: string[] };
    const ghz = deviceStore.get().antennaGHz;
    expect(ghz).toBeGreaterThanOrEqual(RADIO_BAND[0]);
    expect(ghz).toBeLessThanOrEqual(RADIO_BAND[1]);
    expect(tune.changed.join(' ')).toMatch(/\(in band\)/);
    const again = await runTool('make_move', { move: 'retune_antenna' }, env()) as { did: string };
    expect(again.did).toMatch(/already made/);
  });

  it('a card button that offers the move is tapped instead of making the move behind the screen', async () => {
    let tapped = 0;
    const button = { click: () => { tapped++; deviceStore.apply({ kind: 'fan' }); } } as unknown as HTMLButtonElement;
    await runTool('make_move', { move: 'fan' }, env({ fixButton: () => button, pointEl: async () => true }));
    expect(tapped).toBe(1);
    expect(deviceStore.get().device.fan).toMatchObject({ onVent: 'inlet', blows: 'in', sizeMm: 30 });
  });

  it('reroute_trace redraws the trace through the new bends, on the board only', async () => {
    await runTool('reroute_trace', { trace: 'reg-mcu', bends: [[44, 46]] }, env());
    expect(deviceStore.get().device.traces!.find((t) => t.id === 'reg-mcu')!.bends).toEqual([[44, 46]]);
    expect(heard.at(-1)).toMatchObject({ kind: 'reroute', id: 'reg-mcu' });
    await expect(runTool('reroute_trace', { trace: 'reg-mcu', bends: [[44, 99]] }, env())).rejects.toThrow(/off the board/);
    await expect(runTool('reroute_trace', { trace: 'nope', bends: [] }, env())).rejects.toThrow(/traces: bat-reg/);
  }, 10_000);

  it('set_fan puts a fan on, turns it round, and takes it off', async () => {
    await runTool('set_fan', { size_mm: 40, on: 'outlet' }, env());
    expect(deviceStore.get().device.fan).toEqual({ onVent: 'outlet', blows: 'in', sizeMm: 40, directionKnown: true });
    await runTool('set_fan', { blows: 'out' }, env());
    expect(deviceStore.get().device.fan?.blows).toBe('out');
    expect(await runTool('set_fan', { blows: 'out' }, env())).toMatchObject({ changed: [] });
    await expect(runTool('set_fan', { size_mm: 33 }, env())).rejects.toThrow(/size_mm must be 0 \(no fan\) or one of 25, 30, 40, 50/);
    await runTool('set_fan', { size_mm: 0 }, env());
    expect(deviceStore.get().device.fan).toBeNull();
  }, 10_000);

  it('set_case seals the case and takes it outside, and says when nothing changes', async () => {
    await runTool('set_case', { venting: 'sealed', setting: 'outdoors' }, env());
    const d = deviceStore.get().device;
    expect([ventingOf(d), settingOf(d)]).toEqual(['sealed', 'outdoors']);
    expect(await runTool('set_case', { venting: 'sealed' }, env())).toMatchObject({ changed: [] });
    await expect(runTool('set_case', { venting: 'toString' }, env())).rejects.toThrow(/venting must be one of sealed, vents, open/);
    await expect(runTool('set_case', {}, env())).rejects.toThrow(/give surroundings, venting, setting/);
  }, 10_000);

  it('set_lens, set_power and point_at reach the store and the bench the way a hand does', async () => {
    await runTool('set_lens', { lens: 'air' }, env());
    expect(deviceStore.get().lens).toBe('air');
    await expect(runTool('set_lens', { lens: 'xray' }, env())).rejects.toThrow(ToolError);
    await runTool('set_power', { part: 'mcu', watts: 1.5 }, env());
    expect(part('mcu').watts).toBe(1.5);
    await runTool('point_at', { target: 'antenna' }, env());
    expect(heard.at(-1)).toEqual({ kind: 'tap', id: 'antenna' });
    await expect(runTool('point_at', { target: 'moon' }, env())).rejects.toThrow(/nothing called "moon"/);
  });

  it('show_screen refuses a program the parser rejects and hands a good one to the bench', async () => {
    const shown: string[] = [];
    const off = benchPort.register({ ask: async () => {}, show: (p) => shown.push(p), clear() {}, screen: () => shown.at(-1) ?? null, busy: () => false, showFileNote() {} });
    await expect(runTool('show_screen', { program: 'hello' }, env())).rejects.toThrow(/not a valid bench screen/);
    const program = 'root = Bench("Mine", "heat", [r])\nr = Readings()';
    const out = await runTool('show_screen', { program }, env()) as { screen: string };
    expect(shown).toEqual([program]);
    expect(out.screen).toBe(program);
    expect((await runTool('look', {}, env()) as { screen: string }).screen).toBe(program);
    off();
  });

  it('look reports the device as data with every part and trace by id', async () => {
    const s = await runTool('look', {}, env()) as { parts: Array<{ id: string }>; traces: Array<{ id: string }>; antenna: { inBand: boolean } };
    expect(s.parts.map((p) => p.id)).toEqual(['mcu', 'reg', 'bat', 'usb']);
    expect(s.traces.map((t) => t.id)).toEqual(['bat-reg', 'usb-reg', 'reg-mcu', 'feed']);
    expect(s.antenna.inBand).toBe(true);
  });
});

const KEY = 'k3yForTheLiveTab_0123456789';

describe('the MCP server', () => {
  const servers: Array<ReturnType<typeof createLiveMcp>> = [];
  afterAll(async () => { for (const s of servers) await s.close(); });
  const start = async () => {
    const s = createLiveMcp({ port: 0, token: KEY, waitForTabMs: 200, callTimeoutMs: 2000, log: () => {} });
    servers.push(s);
    return { s, port: await s.ready };
  };
  /** A stand-in tab; got collects what the server sends it from the first message on. */
  const tab = (port: number, origin = 'http://localhost:5173', key = KEY) => new Promise<WebSocket & { got: Array<Record<string, unknown>> }>((resolve, reject) => {
    const ws = Object.assign(new WebSocket(`ws://127.0.0.1:${port}/live?key=${key}`, { origin }), { got: [] as Array<Record<string, unknown>> });
    ws.on('message', (d) => ws.got.push(JSON.parse(String(d))));
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
  const tick = () => new Promise((r) => setTimeout(r, 50));

  it('allows this machine and noburf.com as the page, and no other site', () => {
    expect(originAllowed('http://localhost:5173')).toBe(true);
    expect(originAllowed('http://127.0.0.1:4173')).toBe(true);
    expect(originAllowed('http://localhost:3000')).toBe(false);
    expect(originAllowed('http://localhost:3000', ['http://localhost:3000'])).toBe(true);
    expect(originAllowed('https://noburf.com')).toBe(true);
    expect(originAllowed('https://evil.example')).toBe(false);
    expect(originAllowed('https://noburf.com.evil.example')).toBe(false);
    expect(originAllowed('https://localhost.evil.example')).toBe(false);
  });

  it('only a tab that brings the key connects, even from an allowed dev-server page', async () => {
    const { s, port } = await start();
    await expect(tab(port, 'http://localhost:5173', '')).rejects.toThrow(/401/);
    await expect(tab(port, 'http://localhost:5173', 'k3yForTheLiveTab_012345678X')).rejects.toThrow(/401/);
    await expect(tab(port, 'http://localhost:5173', 'short')).rejects.toThrow(/401/);
    expect(s.tabConnected()).toBe(false);
    const ws = await tab(port);
    expect(s.tabConnected()).toBe(true);
    ws.close();
    expect(tokenMatches(`/live?key=${KEY}`, KEY)).toBe(true);
    expect(tokenMatches('/live', KEY)).toBe(false);
    expect(() => createLiveMcp({ token: 'weak', log: () => {} })).toThrow(/key/);
  });

  it('keeps one key per machine in a file only its owner can read, and puts it in the page address', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'noburf-live-')), 'sub', 'live-agent-token');
    const a = liveToken(file);
    expect(a).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(liveToken(file)).toBe(a);
    expect(readFileSync(file, 'utf8').trim()).toBe(a);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(livePageUrl(a)).toBe(`http://localhost:5173/live.html#agent=${a}`);
    expect(livePageUrl(a, 9000)).toBe(`http://localhost:5173/live.html#agent=${a}&port=9000`);
  });

  it('lists the tools and says how to open the page when no tab is connected', async () => {
    const { s } = await start();
    const list = await s.handle({ id: 1, method: 'tools/list' }) as { tools: unknown[] };
    expect(list.tools).toHaveLength(TOOLS.length);
    const r = await s.handle({ id: 2, method: 'tools/call', params: { name: 'look', arguments: {} } }) as { isError: boolean; content: Array<{ text: string }> };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain(`live.html#agent=${KEY}`);
  });

  it('relays a call to the tab and its answer back, tells the tab who drives, and refuses a page from another site', async () => {
    const { s, port } = await start();
    await expect(tab(port, 'https://evil.example')).rejects.toThrow(/401/);
    await s.handle({ id: 1, method: 'initialize', params: { clientInfo: { name: 'claude-ai' } } });
    const ws = await tab(port);
    const got = ws.got;
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.type === 'call') ws.send(JSON.stringify(m.tool === 'look' ? { type: 'reply', id: m.id, ok: true, result: { parts: [] } } : { type: 'reply', id: m.id, ok: false, error: 'nope' }));
    });
    await tick();
    expect(got[0]).toMatchObject({ type: 'hello', client: 'claude-ai' });
    const ok = await s.handle({ id: 2, method: 'tools/call', params: { name: 'look', arguments: {} } }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(ok.isError).toBeUndefined();
    expect(JSON.parse(ok.content[0].text)).toEqual({ parts: [] });
    const bad = await s.handle({ id: 3, method: 'tools/call', params: { name: 'undo', arguments: {} } }) as { isError: boolean; content: Array<{ text: string }> };
    expect(bad).toMatchObject({ isError: true, content: [{ text: 'nope' }] });
    ws.close();
  });

  it('a newer tab takes over and the older one is told why', async () => {
    const { s, port } = await start();
    const first = await tab(port);
    const firstGot = first.got;
    const second = await tab(port);
    await tick();
    expect(firstGot.some((m) => m.type === 'bye')).toBe(true);
    expect(s.tabConnected()).toBe(true);
    second.close();
  });

  it('a call running on a tab that gets replaced fails at once, and junk from a tab is ignored', async () => {
    const { s, port } = await start();
    const first = await tab(port);
    first.send('null'); first.send('42');
    const pending = s.handle({ id: 1, method: 'tools/call', params: { name: 'look', arguments: {} } });
    await tick();
    const second = await tab(port);
    const r = await pending as { isError: boolean; content: Array<{ text: string }> };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/replaced/);
    second.close();
  });

  it('answers initialize with a version it speaks', async () => {
    const { s } = await start();
    expect(await s.handle({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })).toMatchObject({ protocolVersion: '2024-11-05' });
    expect(await s.handle({ id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).toMatchObject({ protocolVersion: '2025-11-25' });
  });

  it('tells a connected AI the real page address to open', async () => {
    const { s } = await start();
    const r = await s.handle({ id: 1, method: 'initialize', params: {} }) as { instructions: string };
    expect(r.instructions).toContain(livePageUrl(KEY, 0));
    expect(r.instructions).not.toContain('${');
  });

  it('a tab that closes during a call fails the call instead of hanging', async () => {
    const { s, port } = await start();
    const ws = await tab(port);
    ws.on('message', (d) => { if (JSON.parse(String(d)).type === 'call') ws.close(); });
    const r = await s.handle({ id: 1, method: 'tools/call', params: { name: 'look', arguments: {} } }) as { isError: boolean; content: Array<{ text: string }> };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/closed, reloaded or was replaced/);
  });
});
