import { describe, expect, it } from 'vitest';
import { boxMesh, facesWhere, lines } from '../src/fem/box_mesh';
import { C0_MM_PER_S, DrivenSystem, ETA0_OHM, type PortDef, type SurfaceTerm } from '../src/fem/driven';
import { isotropic } from '../src/fem/nedelec_tet';
import { onSlitSide, slitSheets } from '../src/fem/sheet_slit';

/**
 * A triplate line: perfect plates at z = 0 and z = 2H, a lossy zero-thickness
 * sheet at z = H between them, magnetic walls on the sides (the natural
 * boundary), so the TEM mode is exact. The sheet carries half the current on
 * each face, and each half sees the surface resistance once:
 * alpha = Rs / (2 eta0 H) (each half-line is a parallel-plate line with one
 * lossy plate). A one-sided surface term on the shared face gives twice that
 * (audit F4, Dec 4 2026).
 */
const W = 4, H = 1, L = 30, RS = 1, F = 10e9;
const tol = 1e-9;

function triplate(split: boolean) {
  const mesh = boxMesh(lines(0, W, 2), lines(0, L, 30), lines(0, 2 * H, 4));
  const sheet = facesWhere(mesh, (_x, _y, z) => Math.abs(z - H) < tol);
  const slit = split ? slitSheets(mesh.nodes, mesh.tets, [sheet]) : null;
  const nodes = slit ? slit.nodes : mesh.nodes;
  const tets = slit ? slit.tets : mesh.tets;
  const side = (faces: Int32Array) => (slit ? onSlitSide(slit, faces) : faces);
  const facesOn = (inside: (x: number, y: number, z: number) => boolean) => {
    const f = facesWhere(mesh, inside);
    const out: number[] = [];
    for (let k = 0; k < f.length / 3; k++) out.push(...side(f.slice(3 * k, 3 * k + 3)));
    return Int32Array.from(out);
  };
  const plates = Int32Array.from([...facesWhere(mesh, (_x, _y, z) => Math.abs(z) < tol), ...facesWhere(mesh, (_x, _y, z) => Math.abs(z - 2 * H) < tol)]);
  const tetCount = tets.length / 4;
  const eps = new Float64Array(6 * tetCount), nu = new Float64Array(6 * tetCount);
  for (let t = 0; t < tetCount; t++) { eps.set(isotropic(1), 6 * t); nu.set(isotropic(1), 6 * t); }
  const k0 = (2 * Math.PI * F) / C0_MM_PER_S;
  // j k0 eta0 / Zs with Zs = (1 + j) Rs.
  const d = 2 * RS * RS;
  const coefficient = (): [number, number] => [k0 * ETA0_OHM * (RS / d), k0 * ETA0_OHM * (RS / d)];
  const surfaces: SurfaceTerm[] = slit
    ? [{ faces: slit.sheets[0], coefficient }, { faces: Int32Array.from(slit.sheets[0], (n) => slit.below[n]), coefficient }]
    : [{ faces: sheet, coefficient }];
  const z0 = (ETA0_OHM * H) / W;
  // Each half-line driven from the sheet toward its plate: both ports push current the same way along the sheet.
  const port = (y: number, low: boolean, id: string): PortDef => ({
    kind: 'sheet', id, referenceOhm: z0, widthMm: W, direction: [0, 0, low ? -1 : 1],
    faces: facesOn((_x, yy, z) => Math.abs(yy - y) < tol && (low ? z <= H + tol : z >= H - tol)),
  });
  const ports = [port(0, true, 'a-low'), port(0, false, 'a-high'), port(L, true, 'b-low'), port(L, false, 'b-high')];
  return new DrivenSystem({ mesh: { nodes, tets }, order: 2, pec: { faces: plates }, materials: () => ({ eps, nu }), surfaces, ports });
}

/** |S21| of the even (triplate) mode from the four-port S: both half-lines driven together at each end. */
function evenTransmission(system: DrivenSystem): number {
  const s = system.solve(F).s;
  let re = 0, im = 0;
  for (const j of [2, 3]) for (const i of [0, 1]) { re += s[j][i]![0] / 2; im += s[j][i]![1] / 2; }
  return Math.hypot(re, im);
}

describe('copper loss on a zero-thickness sheet with current on both faces', () => {
  it('a sheet split into two faces loses Rs (|J_top|^2 + |J_bottom|^2): the triplate attenuation', () => {
    const alpha = -Math.log(evenTransmission(triplate(true))) / L;
    const exact = RS / (2 * ETA0_OHM * H);
    console.log(`triplate: alpha ${alpha.toExponential(4)} Np/mm, exact ${exact.toExponential(4)}`);
    expect(Math.abs(alpha / exact - 1)).toBeLessThan(0.03);
  });

  it('refuses a surface term on a face two tets share, which would lose Rs |J_top + J_bottom|^2', () => {
    expect(() => triplate(false)).toThrow(/split the mesh there/);
  });
});

describe('a project with lossy copper (buildFemModel)', () => {
  it('splits every lossy sheet, gives both faces a term, and stays passive', async () => {
    const { readFileSync } = await import('node:fs');
    const { parseProject } = await import('../src/project/schema');
    const { buildFemModel } = await import('../src/fem/project_driven');
    const json = JSON.parse(readFileSync('examples/patch-5g8-graded.json', 'utf8'));
    for (const layer of json.stackup) if (layer.type === 'copper') layer.material = 'copper';
    json.ports[0].width = 'feed_w';
    json.ports[0].across = 'x';
    const project = parseProject(json);
    const coarse = { boardSizeMm: 2, edgeSizeMm: 1, airSizeMm: 4, pmlThicknessMm: { x_min: 3, x_max: 3, y_min: 3, y_max: 3, z_min: 3, z_max: 3 }, pmlLayers: 2 };
    const model = buildFemModel(project, coarse, 1);
    // Two copper layers, two sides each.
    expect(model.system.setup.surfaces.length).toBe(4);
    const [top, bottom] = model.system.setup.surfaces;
    expect(top.faces.length).toBe(bottom.faces.length);
    expect(Array.from(top.faces).some((n, k) => n !== bottom.faces[k])).toBe(true);
    const s11 = model.system.solve(5e9).s[0][0]!;
    expect(Math.hypot(...s11)).toBeLessThan(1);
  });
});

describe('thin foils (audit F9)', () => {
  it('notes a foil under three skin depths at the lowest frequency, and not a thick one', async () => {
    const { thinFoilNote } = await import('../src/fem/media');
    const foil = (thicknessMm: number) => ({ type: 'copper' as const, name: 'top', conductivitySPerM: 5.8e7, thicknessMm, roughness: null, solid: null, path: '$.stackup[0]' });
    // Copper at 1 GHz: delta = 2.09 um, so 3 delta = 6.3 um.
    expect(thinFoilNote(foil(0.005), 1e9)).toMatch(/under 3 skin depths \(0\.00209 mm/);
    expect(thinFoilNote(foil(0.035), 1e9)).toBeNull();
    expect(thinFoilNote({ ...foil(0.001), conductivitySPerM: null }, 1e9)).toBeNull();
  });
});
