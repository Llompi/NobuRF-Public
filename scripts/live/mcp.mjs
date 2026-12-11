// Starts the NobuRF Live MCP server (server/live_mcp.ts) with TypeScript loaded in code, so an MCP
// client can launch it from any working directory and on Windows paths:
//   node <repo>/scripts/live/mcp.mjs
// Setup for Claude Desktop, Claude Code and others: docs/live-agent.md.
import { register } from 'tsx/esm/api';

register();
const { runMain } = await import('../../server/live_mcp.ts');
await runMain();
