/**
 * Off unless the address carries agent=<key>: then the tab lets your own AI drive it
 * through the NobuRF Live MCP server on this machine (drive.ts,
 * docs/live-agent.md). The server makes the key and your AI gives you the
 * address with it (link_address.ts reads it). Without a key nothing more loads.
 */
import { readAgentLink } from './link_address';

const { key, port } = readAgentLink(location.href);
if (key !== null) void import('./drive').then((m) => m.start(port, key));
