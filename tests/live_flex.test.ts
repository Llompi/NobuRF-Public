import { describe, expect, it } from 'vitest';
import { flexuralRigidity, solveFlex, type Plate } from '../src/live/physics/flex';

describe('board flex (Kirchhoff plate)', () => {
  it('a simply supported square plate under uniform pressure deflects 0.00406 q a⁴ / D at its center (Timoshenko)', () => {
    const n = 41, a = 100; // mm
    const pinned = new Uint8Array(n * n);
    for (let i = 0; i < n; i++) { pinned[i] = 1; pinned[(n - 1) * n + i] = 1; pinned[i * n] = 1; pinned[i * n + n - 1] = 1; }
    const plate: Plate = { nx: n, ny: n, dMm: a / (n - 1), hMm: 1.6, eGPa: 22, nu: 0.3, pinned };
    const q = 1000;
    const w = solveFlex(plate, new Float64Array(n * n).fill(q));
    const center = w[((n - 1) / 2) * n + (n - 1) / 2];
    const timoshenko = (0.00406 * q * (a * 1e-3) ** 4) / flexuralRigidity(plate) * 1e3;
    expect(Math.abs(center / timoshenko - 1)).toBeLessThan(0.05);
  }, 30000);
});
