import { describe, expect, it } from 'vitest';
import { readAgentLink } from '../src/live/agent/link_address';

const KEY = 'Xk2abcdefghijklmnopqrs';

describe('Live agent link address', () => {
  it('reads the key and port after the #, where the browser never sends them to a server', () => {
    expect(readAgentLink(`http://localhost:5173/live.html#agent=${KEY}&port=9000`)).toEqual({ key: KEY, port: 9000 });
    expect(readAgentLink(`https://noburf.com/live/?demo=1#agent=${KEY}`)).toEqual({ key: KEY, port: undefined });
  });

  it('still reads an older ?agent= address, so bookmarks keep working', () => {
    expect(readAgentLink(`http://localhost:5173/live.html?agent=${KEY}&port=9000`)).toEqual({ key: KEY, port: 9000 });
  });

  it('prefers the key after the # when an address carries both', () => {
    expect(readAgentLink(`http://localhost:5173/live.html?agent=old#agent=${KEY}`)).toEqual({ key: KEY, port: undefined });
  });

  it('stays off without a key, and passes an empty key on so the page can say the address has none', () => {
    expect(readAgentLink('http://localhost:5173/live.html#view')).toEqual({ key: null, port: undefined });
    expect(readAgentLink('http://localhost:5173/live.html#agent=')).toEqual({ key: '', port: undefined });
  });
});
