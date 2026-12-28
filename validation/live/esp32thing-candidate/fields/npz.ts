// A numpy .npz writer: each array as a .npy (format 1.0) in a zip, stored without compression, so numpy.load reads it.
import { writeFileSync } from 'node:fs';
import { zipSync } from 'fflate';

export type NpyArray =
  | { dtype: '<c8'; shape: number[]; data: Float32Array } // complex64: re, im interleaved
  | { dtype: '<f4'; shape: number[]; data: Float32Array }
  | { dtype: '<f8'; shape: number[]; data: Float64Array }
  | { dtype: '|b1'; shape: number[]; data: Uint8Array };

const valuesPerElement = (dtype: NpyArray['dtype']) => (dtype === '<c8' ? 2 : 1);

function npy(array: NpyArray): Uint8Array {
  const count = array.shape.reduce((a, b) => a * b, 1);
  if (array.data.length !== count * valuesPerElement(array.dtype)) {
    throw new Error(`npy: ${array.data.length} values for shape (${array.shape.join(', ')}) of ${array.dtype}`);
  }
  const shape = array.shape.length === 1 ? `(${array.shape[0]},)` : `(${array.shape.join(', ')})`;
  let header = `{'descr': '${array.dtype}', 'fortran_order': False, 'shape': ${shape}, }`;
  // Magic (6), version (2) and length (2) come first; the whole header ends in a newline on a 64-byte boundary.
  header += ' '.repeat(64 - ((10 + header.length + 1) % 64)) + '\n';
  const out = new Uint8Array(10 + header.length + array.data.byteLength);
  out.set([0x93, ...Buffer.from('NUMPY'), 1, 0, header.length & 0xff, header.length >> 8]);
  out.set(Buffer.from(header, 'latin1'), 10);
  out.set(new Uint8Array(array.data.buffer, array.data.byteOffset, array.data.byteLength), 10 + header.length);
  return out;
}

/** Writes `arrays` to `path` as an .npz; numbers become 0-d float64 arrays. */
export function writeNpz(path: string, arrays: Record<string, NpyArray | number>): void {
  const files = Object.fromEntries(Object.entries(arrays).map(([name, a]) => [
    `${name}.npy`,
    [npy(typeof a === 'number' ? { dtype: '<f8', shape: [], data: Float64Array.of(a) } : a), { level: 0 }] as [Uint8Array, { level: 0 }],
  ]));
  writeFileSync(path, zipSync(files));
}
