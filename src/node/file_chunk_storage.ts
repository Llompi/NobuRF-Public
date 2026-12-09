/** ChunkStorage (src/fem/chunk_store.ts) in a file, for an out-of-core factor in Node. */
import { closeSync, openSync, readSync, rmSync, writeSync } from 'node:fs';
import type { ChunkStorage } from '../fem/chunk_store';

export class FileChunkStorage implements ChunkStorage {
  private readonly fd: number;

  /** Create (or empty) the file at `path`; close() deletes it. */
  constructor(private readonly path: string) {
    this.fd = openSync(path, 'w+');
  }

  read(byteOffset: number, into: Float32Array): void {
    const bytes = new Uint8Array(into.buffer, into.byteOffset, into.byteLength);
    for (let done = 0; done < bytes.length;) {
      const got = readSync(this.fd, bytes, done, bytes.length - done, byteOffset + done);
      if (got === 0) throw new Error(`FileChunkStorage: ${this.path} ends at ${byteOffset + done}, before ${byteOffset + bytes.length}`);
      done += got;
    }
  }

  write(byteOffset: number, from: Float32Array): void {
    const bytes = new Uint8Array(from.buffer, from.byteOffset, from.byteLength);
    for (let done = 0; done < bytes.length;) done += writeSync(this.fd, bytes, done, bytes.length - done, byteOffset + done);
  }

  close(): void {
    closeSync(this.fd);
    rmSync(this.path, { force: true });
  }
}
