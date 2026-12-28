import { describe, expect, it } from 'vitest';
import { readMcpLine } from '../src/design/mcp_stdio';

const invalid = (id: number | string | null) => ({ reply: { id, error: { code: -32600, message: expect.stringMatching(/^invalid request: /) } } });

describe('MCP stdio line reader', () => {
  it('passes a request on as it came', () => {
    const req = { jsonrpc: '2.0', id: 'a', method: 'tools/call', params: { name: 'brief', arguments: {} } };
    expect(readMcpLine(JSON.stringify(req))).toEqual({ request: req });
  });

  it('skips a notification and a client answer to a request', () => {
    expect(readMcpLine('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toBeNull();
    expect(readMcpLine('{"jsonrpc":"2.0","id":1,"result":{}}')).toBeNull();
    expect(readMcpLine('{"jsonrpc":"2.0","id":1,"error":{"code":-1,"message":"no"}}')).toBeNull();
  });

  it('still answers a request with a null id, as before (JSON-RPC allows it)', () => {
    expect(readMcpLine('{"jsonrpc":"2.0","id":null,"method":"tools/list"}')).toEqual({ request: { jsonrpc: '2.0', id: null, method: 'tools/list' } });
  });

  it('answers text that is not JSON with a parse error', () => {
    expect(readMcpLine('{not json')).toEqual({ reply: { id: null, error: { code: -32700, message: 'parse error' } } });
  });

  it('answers valid JSON that is not a request object with an invalid-request error instead of throwing', () => {
    for (const line of ['null', '[]', '[{"id":1,"method":"ping"}]', '42', '"ping"', 'true']) expect(readMcpLine(line)).toEqual(invalid(null));
  });

  it('checks the id and the method before anything reads them', () => {
    expect(readMcpLine('{"id":{"x":1},"method":"ping"}')).toEqual(invalid(null));
    expect(readMcpLine('{"id":true,"method":"ping"}')).toEqual(invalid(null));
    expect(readMcpLine('{"id":3}')).toEqual(invalid(3));
    expect(readMcpLine('{"id":"x","method":["tools/list"]}')).toEqual(invalid('x'));
  });
});
