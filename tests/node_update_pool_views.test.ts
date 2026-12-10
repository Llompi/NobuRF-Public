import { describe, expect, it } from 'vitest';
import { describeViews, rebuildViews } from '../src/fem/update_protocol';

describe('shared views posted to workers', () => {
  it('rebuild with the same buffer, offset and length (V8 wraps a received view over 4 GB)', () => {
    const floats = new Float64Array(new SharedArrayBuffer(8 * 10), 8 * 3, 5);
    const ints = new Int32Array(new SharedArrayBuffer(4 * 6), 4, 0);
    const { floats: [f], ints: [i] } = rebuildViews(structuredClone(describeViews([floats], [ints])));
    expect([f.byteOffset, f.length, i.byteOffset, i.length]).toEqual([24, 5, 4, 0]);
    f[0] = 7; // the same memory, not a copy
    expect(floats[0]).toBe(7);
  });

  it('keep a float32 view float32 (a factor stored in float32)', () => {
    const single = new Float32Array(new SharedArrayBuffer(4 * 8), 4 * 2, 6);
    const { floats: [f] } = rebuildViews(structuredClone(describeViews([single], [])));
    expect(f).toBeInstanceOf(Float32Array);
    expect([f.byteOffset, f.length]).toEqual([8, 6]);
  });
});
