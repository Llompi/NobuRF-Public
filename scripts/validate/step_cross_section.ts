/**
 * Local refinement at crowded copper edges, checked on the solver's own
 * cross-section (rasterise.ts, LOCAL_REFINE_LEVELS).
 *
 * A stepped microstrip line is a chain of uniform sections. Each section's
 * quasi-static Z0 on the FDTD mesh is the Z0 of the discrete 5-point
 * problem on the (y, z) mesh lines through it: the graded mesh is a tensor
 * product, so those lines include the edge lines of every other section.
 * This script solves that problem (electric only: C with the substrate, C0
 * without, Z0 = eta0 / sqrt(C C0), eps averaged onto each edge as rasterise
 * does; the strip's nodes are the ends of the y edges rasterise makes PEC)
 * on the lines rasterise actually builds, for:
 *   base   no local refinement (edges too close to correct keep their drawn line);
 *   auto   the default: edge_cell / 2 around those edges only;
 *   half   edge_cell / 2 everywhere (what a user did by hand before);
 * and compares each section with a reference: the same section alone, on a
 * mesh 16 times finer (8 times finer printed too, as a convergence check).
 * It reads no FDTD result and grades nothing: the reference is the same
 * discrete model, converged.
 *
 * Cases: the two repo transformers (Pozar Ex. 5.6 binomial and Ex. 5.7
 * Chebyshev, default 0.2 mm edge cell), then random stepped lines from a
 * fixed seed list (widths, steps of 0.03 to 0.25 mm per side, substrates and
 * edge cells drawn at random; generated before any result was seen).
 *
 *   npx tsx scripts/validate/step_cross_section.ts [--random N] [--json out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { paint, rasterise } from '../../src/project/rasterise';
import { resolveProject } from '../../src/project/resolve';
import { parseProject } from '../../src/project/schema';
import { scaledMeshJson } from '../../src/verify/convergence';

const ETA0 = 376.730313668;
/** The box's side walls sit this far inside the board's edge (the ground plane ends there). */
const BOX_INSET_MM = 0.5;
const BOX_ABOVE_MM = 4;

/** Quasi-static Z0 of the discrete cross-section: potential 1 on strip nodes, 0 on the box (ground at z = 0). */
function crossSectionZ0(y: number[], z: number[], onStrip: boolean[], kStrip: number, epsBelow: number): number {
  const capacitance = (epsSub: number) => {
    const [ny, nz] = [y.length, z.length];
    const id = (j: number, k: number) => j + ny * k;
    const eps = (k: number) => (z[k + 1] <= z[kStrip] + 1e-9 ? epsSub : 1); // cell k spans z[k]..z[k+1]
    const hy = (j: number) => y[j + 1] - y[j];
    const hz = (k: number) => z[k + 1] - z[k];
    // Conductance of the y edge (j, k)-(j+1, k) and the z edge (j, k)-(j, k+1).
    const gy = (j: number, k: number) => ((k > 0 ? eps(k - 1) * hz(k - 1) / 2 : 0) + (k < nz - 1 ? eps(k) * hz(k) / 2 : 0)) / hy(j);
    const gz = (j: number, k: number) => eps(k) * ((j > 0 ? hy(j - 1) / 2 : 0) + (j < ny - 1 ? hy(j) / 2 : 0)) / hz(k);
    const phi = new Float64Array(ny * nz);
    const fixed = new Uint8Array(ny * nz);
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
      if (k === 0 || k === nz - 1 || j === 0 || j === ny - 1) fixed[id(j, k)] = 1;
      if (k === kStrip && onStrip[j]) [fixed[id(j, k)], phi[id(j, k)]] = [1, 1];
    }
    const GY = new Float64Array(ny * nz);
    const GZ = new Float64Array(ny * nz);
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
      if (j < ny - 1) GY[id(j, k)] = gy(j, k);
      if (k < nz - 1) GZ[id(j, k)] = gz(j, k);
    }
    const apply = (v: Float64Array, out: Float64Array) => {
      for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) {
        const c = id(j, k);
        if (fixed[c]) { out[c] = 0; continue; }
        out[c] = GY[c - 1] * (v[c] - v[c - 1]) + GY[c] * (v[c] - v[c + 1]) + GZ[c - ny] * (v[c] - v[c - ny]) + GZ[c] * (v[c] - v[c + ny]);
      }
    };
    const r = new Float64Array(ny * nz);
    apply(phi, r);
    for (let c = 0; c < r.length; c++) r[c] = fixed[c] ? 0 : -r[c];
    const p = Float64Array.from(r);
    const q = new Float64Array(ny * nz);
    let rr = r.reduce((sum, v) => sum + v * v, 0);
    const start = rr;
    for (let it = 0; it < 200 * (ny + nz) && rr > 1e-26 * start; it++) {
      apply(p, q);
      let pq = 0;
      for (let c = 0; c < p.length; c++) if (!fixed[c]) pq += p[c] * q[c];
      const alpha = rr / pq;
      let next = 0;
      for (let c = 0; c < p.length; c++) {
        if (fixed[c]) continue;
        phi[c] += alpha * p[c];
        r[c] -= alpha * q[c];
        next += r[c] * r[c];
      }
      for (let c = 0; c < p.length; c++) p[c] = fixed[c] ? 0 : r[c] + (next / rr) * p[c];
      rr = next;
    }
    let energy = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
      const c = id(j, k);
      if (j < ny - 1) energy += GY[c] * (phi[c + 1] - phi[c]) ** 2;
      if (k < nz - 1) energy += GZ[c] * (phi[c + ny] - phi[c]) ** 2;
    }
    return energy;
  };
  return ETA0 / Math.sqrt(capacitance(epsBelow) * capacitance(1));
}

type Json = Record<string, any>;

/** Z0 of the section through x0 on the mesh rasterise builds for `json`. */
function sectionZ0(json: Json, x0: number, refine = true): number {
  const project = parseProject(json);
  const { model } = rasterise(project, { refineCrowdedEdges: refine });
  const r = resolveProject(project);
  const hMm = r.stackup.filter((l) => l.type === 'dielectric').reduce((sum, l) => sum + (l as { thicknessMm: number }).thicknessMm, 0);
  const epsR = (r.stackup.find((l) => l.type === 'dielectric') as { epsR: number }).epsR;
  const ys = r.boardOutline.map((p) => p[1]);
  const [y0, y1] = [Math.min(...ys) + BOX_INSET_MM, Math.max(...ys) - BOX_INSET_MM];
  const box = (lines: ArrayLike<number>, lo: number, hi: number) => [lo, ...Array.from(lines).filter((v) => v > lo + 1e-6 && v < hi - 1e-6), hi];
  const y = box(model.mesh.y, y0, y1);
  const z = box(model.mesh.z, 0, hMm + BOX_ABOVE_MM);
  const kStrip = z.findIndex((v) => Math.abs(v - hMm) < 1e-9);
  if (kStrip < 0) throw new Error('no z line on the strip');
  // rasterise makes a y edge of the copper plane PEC when its midpoint is copper; a node at either
  // end of one is at the strip's potential (the strip is one piece in these sections).
  const shapes = r.copper.top;
  const pec = y.slice(1).map((v, j) => paint(shapes, x0, (y[j] + v) / 2));
  return crossSectionZ0(y, z, y.map((_, j) => (j > 0 && pec[j - 1]) || (j < pec.length && pec[j])), kStrip, epsR);
}

/** The project cut down to one section of width w (a short straight line), for the reference. */
function alone(json: Json, w: number): Json {
  const out = structuredClone(json);
  const half = Math.max(...json.board.outline.map((p: string[]) => Math.abs(parseFloat(p[1]))));
  out.board.outline = [[-1, -half], [1, -half], [1, half], [-1, half]].map(([x, y]) => [`${x} mm`, `${y} mm`]);
  for (const name of Object.keys(out.geometry)) {
    if (name === 'top') out.geometry.top = [{ id: 'strip', op: 'add', polygon: [[-0.8, -w / 2], [0.8, -w / 2], [0.8, w / 2], [-0.8, w / 2]].map(([x, y]) => [`${x} mm`, `${y} mm`]) }];
    else out.geometry[name] = [{ id: `${name}1`, op: 'add', polygon: out.board.outline }];
  }
  out.ports = [{ ...json.ports[0], x: "-0.8 mm", y: "0 mm" }];
  return out;
}

interface Section { x0: number; w: number }

/** Sections of a top layer made of axis-aligned rectangles centred on y = 0. */
function sectionsOf(json: Json): Section[] {
  return (json.geometry.top as Array<{ polygon: string[][] }>).map(({ polygon }) => {
    const xs = polygon.map((p) => parseFloat(p[0]));
    const ys = polygon.map((p) => parseFloat(p[1]));
    return { x0: (Math.min(...xs) + Math.max(...xs)) / 2, w: Math.max(...ys) - Math.min(...ys) };
  });
}

/** Seeded PRNG (mulberry32), so the random cases are fixed by their seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random three-section stepped line on the template's stackup. */
function randomCase(template: Json, seed: number): Json {
  const rand = prng(seed);
  const pick = (lo: number, hi: number) => lo + (hi - lo) * rand();
  const json = structuredClone(template);
  json.name = `random-step-${seed}`;
  const epsR = +pick(2.2, 10.2).toFixed(2);
  const h = +pick(0.25, 1.6).toFixed(3);
  const edge = [0.15, 0.2, 0.25][Math.floor(rand() * 3)];
  json.materials.substrate.eps_r = epsR;
  json.stackup.find((l: Json) => l.type === 'dielectric').thickness = `${h} mm`;
  json.mesh.graded.edge_cell = `${edge} mm`;
  const widths = [+pick(0.4, 3).toFixed(3)];
  for (let n = 1; n < 3; n++) {
    const step = pick(0.03, 0.25) * (rand() < 0.5 ? -1 : 1);
    widths.push(+Math.max(0.3, widths[n - 1] + 2 * step).toFixed(3));
  }
  const length = 6;
  const x = (n: number) => -1.5 * length + n * length;
  json.geometry.top = widths.map((w, n) => ({
    id: `s${n + 1}`, op: 'add',
    polygon: [[x(n), -w / 2], [x(n + 1), -w / 2], [x(n + 1), w / 2], [x(n), w / 2]].map(([u, v]) => [`${+u.toFixed(4)} mm`, `${+v.toFixed(4)} mm`]),
  }));
  const halfY = +(Math.max(...widths) / 2 + 5).toFixed(3);
  const halfX = 1.5 * length + 2;
  json.board.outline = [[-halfX, -halfY], [halfX, -halfY], [halfX, halfY], [-halfX, halfY]].map(([u, v]) => [`${u} mm`, `${v} mm`]);
  json.geometry.gnd = [{ id: 'ground1', op: 'add', polygon: json.board.outline }];
  json.ports = [{ ...template.ports[0], x: `${x(0)} mm` }, { ...template.ports[1], x: `${x(3)} mm` }];
  return json;
}

function main(): void {
  const args = process.argv.slice(2);
  const randomCount = args.includes('--random') ? Number(args[args.indexOf('--random') + 1]) : 12;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
  const load = (name: string) => JSON.parse(readFileSync(new URL(`../../examples/textbook/${name}.json`, import.meta.url), 'utf8'));
  const binomial = load('pozar-ex5.6-binomial');
  const cases: Array<{ name: string; json: Json }> = [
    { name: 'pozar-ex5.6-binomial', json: binomial },
    { name: 'pozar-ex5.7-chebyshev', json: load('pozar-ex5.7-chebyshev') },
    ...Array.from({ length: randomCount }, (_, n) => ({ name: `random-${n + 1}`, json: randomCase(binomial, 1000 + n) })),
  ];
  const rows: Json[] = [];
  console.log('Z0 error of each section vs the same section alone on a 16x finer mesh, %');
  console.log('case                     edge  W mm    ref ohm   fine/8   base     auto     half');
  for (const { name, json } of cases) {
    const edge = parseFloat(json.mesh.graded.edge_cell);
    for (const { x0, w } of sectionsOf(json)) {
      const ref = sectionZ0(scaledMeshJson(alone(json, w), 1 / 16), 0);
      const err = (z: number) => (z / ref - 1) * 100;
      const row = {
        case: name, edgeCellMm: edge, widthMm: w, refOhm: ref,
        fine8: err(sectionZ0(scaledMeshJson(alone(json, w), 1 / 8), 0)),
        base: err(sectionZ0(json, x0, false)), auto: err(sectionZ0(json, x0)), half: err(sectionZ0(scaledMeshJson(json, 0.5), x0, false)),
      };
      rows.push(row);
      const f = (v: number) => v.toFixed(3).padStart(7);
      console.log(`${name.padEnd(24)} ${edge.toFixed(2)}  ${w.toFixed(3).padStart(6)}  ${ref.toFixed(3).padStart(8)}  ${f(row.fine8)}  ${f(row.base)}  ${f(row.auto)}  ${f(row.half)}`);
    }
  }
  const rms = (key: string) => Math.sqrt(rows.reduce((s, r) => s + r[key] ** 2, 0) / rows.length);
  const worst = (key: string) => Math.max(...rows.map((r) => Math.abs(r[key])));
  console.log(`rms   base ${rms('base').toFixed(3)}  auto ${rms('auto').toFixed(3)}  half ${rms('half').toFixed(3)} %`);
  console.log(`worst base ${worst('base').toFixed(3)}  auto ${worst('auto').toFixed(3)}  half ${worst('half').toFixed(3)} %`);
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}

main();
