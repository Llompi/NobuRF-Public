/**
 * Off unless the URL has ?agent=<key>: then the tab lets your own AI drive it
 * through the NobuRF Live MCP server on this machine (drive.ts,
 * docs/live-agent.md). The server makes the key and your AI gives you the
 * address with it; &port=<n> when the server is not on the default port.
 * Without ?agent nothing more loads.
 */
const q = new URLSearchParams(location.search);
const key = q.get('agent');
if (key !== null) void import('./drive').then((m) => m.start(Number(q.get('port')) > 0 ? Number(q.get('port')) : undefined, key));
