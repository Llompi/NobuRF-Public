/**
 * Off unless the URL has ?agent (or ?agent=<port>): then the tab lets your own
 * AI drive it through the NobuRF Live MCP server on this machine (drive.ts,
 * docs/live-agent.md). Without it nothing more loads.
 */
const param = new URLSearchParams(location.search).get('agent');
if (param !== null) void import('./drive').then((m) => m.start(Number(param) > 0 ? Number(param) : undefined));
