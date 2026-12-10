/// <reference lib="webworker" />
/**
 * ChunkStorage (src/fem/chunk_store.ts) in the browser's Origin Private File
 * System, through a sync access handle (dedicated workers only): the disk
 * behind an out-of-core factor in a tab.
 */
import type { ChunkStorage } from '../fem/chunk_store';

/** The parts of FileSystemSyncAccessHandle used here (the project's DOM types predate it). */
interface SyncAccessHandle {
  read(buffer: ArrayBufferView, options: { at: number }): number;
  write(buffer: ArrayBufferView, options: { at: number }): number;
  truncate(size: number): void;
  close(): void;
}

const FILE_NAME = 'fem-factor.bin';

/** A write the browser cut short: the disk or the site's storage quota is full. */
export class StorageFullError extends Error {
  override name = 'StorageFullError';
}

export class OpfsChunkStorage implements ChunkStorage {
  private constructor(private readonly handle: SyncAccessHandle) {}

  /** Open (and empty) the factor file; throws when the browser has no sync access handles, or another solve holds the file. */
  static async open(name = FILE_NAME): Promise<OpfsChunkStorage> {
    const root = await navigator.storage.getDirectory();
    const file = await root.getFileHandle(name, { create: true }) as FileSystemFileHandle & { createSyncAccessHandle?: () => Promise<SyncAccessHandle> };
    if (!file.createSyncAccessHandle) throw new Error('this browser has no Origin Private File System sync access, which the out-of-core factor needs');
    const handle = await file.createSyncAccessHandle();
    handle.truncate(0);
    return new OpfsChunkStorage(handle);
  }

  read(byteOffset: number, into: Float32Array): void {
    const got = this.handle.read(into, { at: byteOffset });
    if (got !== into.byteLength) throw new Error(`out-of-core factor: read ${got} of ${into.byteLength} bytes at ${byteOffset} from the browser's file storage`);
  }

  write(byteOffset: number, from: Float32Array): void {
    const put = this.handle.write(from, { at: byteOffset });
    if (put !== from.byteLength) throw new StorageFullError(`out-of-core factor: wrote ${put} of ${from.byteLength} bytes at ${byteOffset} to the browser's file storage (is the disk or the site's quota full?)`);
  }

  /** Empty the file and release it. */
  close(): void {
    this.handle.truncate(0);
    this.handle.close();
  }
}
