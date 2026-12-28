/**
 * The agent link in the Live tab's address (link.ts), read apart from the page so it can be tested.
 *
 * The server's address puts the key after the # (live.html#agent=<key>&port=<n>), so the browser never
 * sends it to a server: it stays out of server logs and Referer headers. Older addresses put it in the
 * query (live.html?agent=<key>), and bookmarks of those still work.
 */
export interface AgentLink {
  /** The key the address brought ('' when it names none); null when there is no agent link (agent mode off). */
  key: string | null;
  /** The MCP server's port when the address named one; undefined for the default. */
  port: number | undefined;
}

export function readAgentLink(href: string): AgentLink {
  const url = new URL(href);
  const fromHash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const params = fromHash.has('agent') ? fromHash : url.searchParams;
  const port = Number(params.get('port'));
  return { key: params.get('agent'), port: port > 0 ? port : undefined };
}
