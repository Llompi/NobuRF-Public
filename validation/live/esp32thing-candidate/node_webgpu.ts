// Gives Node the navigator.gpu a browser page has, from Dawn (the `webgpu` package src/node/gpu_device.ts uses), so
// Live's own solve code (src/workbench/solve.ts, Fdtd3D.create) runs unchanged outside the browser on the same WGSL.
// Scripts that use it run under the ?raw import hooks:
//   node --import tsx --import ./src/node/register_raw_imports.mjs <script.ts> ...
import { create, globals } from 'webgpu';

/**
 * Kept for the life of the process: dawn.node polls the instance for finished GPU work but doesn't keep it alive
 * (src/node/gpu_device.ts says what goes wrong otherwise).
 */
let dawn: GPU | null = null;

/** Installs navigator.gpu and returns the adapter a solve will get, or throws when there is none. */
export async function installNodeWebGpu(): Promise<string> {
  Object.assign(globalThis, globals); // GPUBufferUsage, GPUMapMode and friends, as browser globals
  dawn ??= create([]);
  Object.defineProperty(globalThis.navigator, 'gpu', { value: dawn, configurable: true });
  const adapter = await dawn.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('Dawn found no WebGPU adapter: on the laptop, check the NVIDIA driver (and that Node runs on the NVIDIA GPU in Windows graphics settings).');
  const info = adapter.info;
  return [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') || 'unnamed adapter';
}
