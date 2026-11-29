/**
 * Transmission-line cross sections built from rectangles (a PCB stackup cut
 * across its traces, a rectangular waveguide), meshed and solved for their
 * guided modes with port_modes.ts, with the line quantities an engineer
 * reads: eps_eff, loss, and Z0 from the conductors' voltage and current.
 *
 * The box is a perfect conductor on all four sides, as a waveguide port's
 * boundary is; make it large enough (side walls at least five strip widths
 * or substrate heights away) that it does not touch the fringing field.
 *
 * The mesh is structured: grid lines through every rectangle edge, graded
 * geometrically from FINE at conductor edges (where the field is singular)
 * up to MAX, each cell split into two triangles with alternating diagonals.
 * Thick conductors are holes; zero-thickness conductors are PEC edges.
 *
 * Impedance (all three are reported; they agree for a TEM line and part for
 * a dispersive one):
 *   Z_PI = 2 P / sum |I_k|^2   (power-current; per line for an even or odd pair mode)
 *   Z_PV = |V|^2 / (2 P*)      (power-voltage)
 *   Z_VI = V / I
 * V is the line integral of E from the conductor straight down to the next
 * ground below it (the sum of the edge unknowns on that grid line), I the
 * conductor's current from the residual of the E_z equations on it
 * (currentOn).
 */
import { combineModes, curlInTriangle, ETA0, fieldInTriangle, solvePortModes, type PortMode, type PortModes, type TriMesh2d } from './port_modes';

type C = [number, number];

const C0_MM_PER_NS = 299.792458;

export interface Rect { x0: number; y0: number; x1: number; y1: number }

export interface Dielectric extends Rect {
  epsR: number;
  tanDelta?: number;
  muR?: number;
  /**
   * A frequency-dependent material: eps_r and tan_delta at each solve
   * frequency, in place of the two constants (which still size the mesh).
   * A function, so it does not survive JSON.
   */
  materialAtGHz?: (fGHz: number) => { epsR: number; tanDelta: number };
}

export interface Conductor extends Rect {
  name: string;
  /** A ground: carries return current, never a line's signal conductor. Conductors touching the box are grounds too. */
  ground?: boolean;
  /** Conductivity for the conductor-loss perturbation, S/m; absent: lossless. */
  conductivitySPerM?: number;
}

export interface LineSection {
  /** The PEC box is [0, widthMm] x [0, heightMm]. */
  widthMm: number;
  heightMm: number;
  /** Painted in order over air. */
  dielectrics: Dielectric[];
  /** Perfect conductors; a rectangle with zero height (or width) is a zero-thickness strip. */
  conductors: Conductor[];
  /** Conductivity of the box walls for the conductor loss, S/m (a real waveguide); absent: lossless walls (a port box). */
  wallConductivitySPerM?: number;
}

export interface MeshSettings {
  /** Cell size at conductor edges, mm. Default: the smallest feature / 250 (the field is singular there; see docs/fem.md for the convergence study). */
  fineMm?: number;
  /** Largest cell, mm. Default: the shorter of a twentieth of the shortest wavelength in the section and a twentieth of the shorter box side. */
  maxMm?: number;
  /** Cell-to-cell growth away from an edge. Default 1.2. */
  growth?: number;
  /** Halve every size this many times (mesh convergence studies). Default 0. */
  refine?: number;
}

export interface GridMesh {
  mesh: TriMesh2d;
  /** Index into the section's dielectrics of each triangle's material; -1 for air. */
  triangleDielectric: Int32Array;
  xLines: number[];
  yLines: number[];
  /** Node id of grid point (i, j). */
  node(i: number, j: number): number;
}

const EPS = 1e-9;

/** Lines from a to b through every breakpoint, sized by `size(c)`, never coarser than it. */
function gradedLines(breaks: number[], size: (c: number) => number): number[] {
  const sorted = [...new Set(breaks.map((b) => Math.round(b * 1e9) / 1e9))].sort((p, q) => p - q);
  const lines = [sorted[0]];
  for (let n = 1; n < sorted.length; n++) {
    const [a, b] = [sorted[n - 1], sorted[n]];
    // Samples spaced at an eighth of the local size, so the integral of 1/size resolves the finest cells
    // next to a singular edge; uniform samples spread that 1/fine peak over the whole interval and made the
    // cell count grow as 1/fine instead of log(1/fine).
    const at = [a];
    while (at[at.length - 1] < b) at.push(Math.min(b, at[at.length - 1] + Math.min(size(at[at.length - 1]), size(Math.min(b, at[at.length - 1] + size(at[at.length - 1]) / 8))) / 8));
    const cumulative = [0];
    for (let s = 1; s < at.length; s++) cumulative.push(cumulative[s - 1] + ((at[s] - at[s - 1]) * (1 / size(at[s - 1]) + 1 / size(at[s]))) / 2);
    const total = cumulative[at.length - 1];
    const cells = Math.max(1, Math.ceil(total - 1e-9));
    let s = 0;
    for (let m = 1; m < cells; m++) {
      const target = (total * m) / cells;
      while (cumulative[s + 1] < target) s++;
      const frac = (target - cumulative[s]) / (cumulative[s + 1] - cumulative[s]);
      lines.push(at[s] + (at[s + 1] - at[s]) * frac);
    }
    lines.push(b);
  }
  return lines;
}

function clampRect(r: Rect, w: number, h: number): Rect {
  return { x0: Math.max(0, Math.min(r.x0, r.x1)), x1: Math.min(w, Math.max(r.x0, r.x1)), y0: Math.max(0, Math.min(r.y0, r.y1)), y1: Math.min(h, Math.max(r.y0, r.y1)) };
}

const inside = (r: Rect, x: number, y: number) => x >= r.x0 - EPS && x <= r.x1 + EPS && y >= r.y0 - EPS && y <= r.y1 + EPS;
const touchesBox = (r: Rect, s: LineSection) => r.x0 <= EPS || r.y0 <= EPS || r.x1 >= s.widthMm - EPS || r.y1 >= s.heightMm - EPS;

export function validateSection(s: LineSection): void {
  if (!(s.widthMm > 0 && s.heightMm > 0)) throw new Error('the cross-section box needs a positive width and height');
  for (const d of s.dielectrics) {
    if (!(d.epsR >= 1)) throw new Error(`dielectric eps_r ${d.epsR} must be at least 1`);
    if ((d.tanDelta ?? 0) < 0) throw new Error('tan_delta must not be negative');
    if ((d.muR ?? 1) <= 0) throw new Error('mu_r must be positive');
  }
  for (const c of s.conductors) {
    const r = clampRect(c, s.widthMm, s.heightMm);
    if (r.x1 - r.x0 < -EPS || r.y1 - r.y0 < -EPS || (r.x1 - r.x0 <= EPS && r.y1 - r.y0 <= EPS)) throw new Error(`conductor ${c.name} lies outside the box or is a point`);
  }
}

/** The structured triangle mesh of a section at the highest frequency it will be solved at. */
export function meshSection(s: LineSection, maxFrequencyGHz: number, settings: MeshSettings = {}): GridMesh {
  validateSection(s);
  const [w, h] = [s.widthMm, s.heightMm];
  const conductors = s.conductors.map((c) => ({ ...c, ...clampRect(c, w, h) }));
  // A dielectric wholly outside the box clamps to an empty rectangle: leave it out, or its edges would widen the mesh.
  const dielectrics = s.dielectrics.map((d, index) => ({ ...d, ...clampRect(d, w, h), index })).filter((d) => d.x1 > d.x0 + EPS && d.y1 > d.y0 + EPS);
  const features: number[] = [w, h];
  for (const c of conductors) {
    if (c.x1 - c.x0 > EPS && c.x1 - c.x0 < w - EPS) features.push(c.x1 - c.x0);
    if (c.y1 - c.y0 > 0.1) features.push(c.y1 - c.y0); // copper foil thickness is resolved by its own lines
  }
  for (const d of dielectrics) features.push(d.y1 - d.y0, d.x1 - d.x0);
  // Gaps between conductors side by side.
  for (const a of conductors) for (const b of conductors) {
    if (a !== b && b.x0 > a.x1 + EPS && Math.min(a.y1, b.y1) >= Math.max(a.y0, b.y0) - EPS) features.push(b.x0 - a.x1);
  }
  const refine = 2 ** (settings.refine ?? 0);
  const epsMuMax = Math.max(1, ...dielectrics.map((d) => d.epsR * (d.muR ?? 1)));
  const wavelength = C0_MM_PER_NS / maxFrequencyGHz / Math.sqrt(epsMuMax);
  const fine = (settings.fineMm ?? Math.min(...features.filter((f) => f > EPS)) / 250) / refine;
  const max = Math.max(fine, (settings.maxMm ?? Math.min(wavelength / 20, Math.min(w, h) / 20)) / refine);
  // Refining scales the whole size function by 1/refine (fine, max and the grading slope alike), so refine 1 halves every cell: a true h-refinement.
  const slope = ((settings.growth ?? 1.2) - 1) / refine;
  const singular = (axis: 'x' | 'y') => {
    const out: number[] = [];
    const limit = axis === 'x' ? w : h;
    for (const c of conductors) for (const v of axis === 'x' ? [c.x0, c.x1] : [c.y0, c.y1]) if (v > EPS && v < limit - EPS) out.push(v);
    return out;
  };
  const sizeAlong = (points: number[]) => (c: number) => {
    let d = Infinity;
    for (const p of points) d = Math.min(d, Math.abs(c - p));
    return Math.min(max, fine + slope * d);
  };
  const xLines = gradedLines([0, w, ...conductors.flatMap((c) => [c.x0, c.x1]), ...dielectrics.flatMap((d) => [d.x0, d.x1])], sizeAlong(singular('x')));
  const yLines = gradedLines([0, h, ...conductors.flatMap((c) => [c.y0, c.y1]), ...dielectrics.flatMap((d) => [d.y0, d.y1])], sizeAlong(singular('y')));
  const nx = xLines.length;
  const ny = yLines.length;
  const node = (i: number, j: number) => j * nx + i;
  const xMm = new Float64Array(nx * ny);
  const yMm = new Float64Array(nx * ny);
  const pecNode = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = node(i, j);
    xMm[k] = xLines[i];
    yMm[k] = yLines[j];
    if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) pecNode[k] = 1;
    for (const c of conductors) if (inside(c, xLines[i], yLines[j])) pecNode[k] = 1;
  }
  const triangles: number[] = [];
  const epsRe: number[] = [];
  const epsIm: number[] = [];
  const muR: number[] = [];
  const triangleDielectric: number[] = [];
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const cx = (xLines[i] + xLines[i + 1]) / 2;
    const cy = (yLines[j] + yLines[j + 1]) / 2;
    if (conductors.some((c) => c.x1 - c.x0 > EPS && c.y1 - c.y0 > EPS && inside(c, cx, cy))) continue;
    let material = { epsR: 1, tanDelta: 0, muR: 1 };
    let which = -1;
    for (const d of dielectrics) {
      if (cx > d.x0 && cx < d.x1 && cy > d.y0 && cy < d.y1) [material, which] = [{ epsR: d.epsR, tanDelta: d.tanDelta ?? 0, muR: d.muR ?? 1 }, d.index];
    }
    const [a, b, c, d] = [node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)];
    const cells = (i + j) % 2 === 0 ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]];
    for (const tri of cells) {
      triangles.push(...tri);
      epsRe.push(material.epsR);
      epsIm.push(-material.epsR * material.tanDelta);
      muR.push(material.muR);
      triangleDielectric.push(which);
    }
  }
  const pecEdges: number[] = [];
  // A strip edge inside a thick conductor's hole is not in the mesh: leave it out.
  const inHole = (x: number, y: number) => conductors.some((c) => c.x1 - c.x0 > EPS && c.y1 - c.y0 > EPS && x > c.x0 + EPS && x < c.x1 - EPS && y > c.y0 + EPS && y < c.y1 - EPS);
  for (const c of conductors) {
    if (c.y1 - c.y0 <= EPS) {
      const j = yLines.findIndex((y) => Math.abs(y - c.y0) < EPS);
      for (let i = 0; i + 1 < nx; i++) if (xLines[i] >= c.x0 - EPS && xLines[i + 1] <= c.x1 + EPS && !inHole((xLines[i] + xLines[i + 1]) / 2, c.y0)) pecEdges.push(node(i, j), node(i + 1, j));
    } else if (c.x1 - c.x0 <= EPS) {
      const i = xLines.findIndex((x) => Math.abs(x - c.x0) < EPS);
      for (let j = 0; j + 1 < ny; j++) if (yLines[j] >= c.y0 - EPS && yLines[j + 1] <= c.y1 + EPS && !inHole(c.x0, (yLines[j] + yLines[j + 1]) / 2)) pecEdges.push(node(i, j), node(i, j + 1));
    }
  }
  return {
    mesh: {
      xMm, yMm, triangles: Int32Array.from(triangles), epsRe: Float64Array.from(epsRe), epsIm: Float64Array.from(epsIm),
      muR: Float64Array.from(muR), pecNode, pecEdges: Int32Array.from(pecEdges),
    },
    triangleDielectric: Int32Array.from(triangleDielectric),
    xLines, yLines, node,
  };
}

export interface ConductorWave {
  name: string;
  /** Voltage to the ground below, V, and current along +z, A, for the mode at 1 W. */
  volts: C;
  amps: C;
}

export interface LineMode {
  frequencyGHz: number;
  betaPerMm: C;
  epsEff: number;
  attenuationDbPerMm: number;
  /** Signal conductors, in section order; empty for a hollow waveguide. */
  conductors: ConductorWave[];
  /** Per line for a single strip or an even/odd pair mode; null without signal conductors. */
  zPiOhm: C | null;
  /** Sum |V_k|^2 / (2 P*): per line, like zPiOhm. */
  zPvOhm: C | null;
  /** Complex power of the mode as solved (|P| = 1 W). */
  powerW: C;
  zViOhm: C | null;
  /** For two signal conductors: 'even' when they share the voltage's sign, 'odd' when opposite. */
  parity: 'even' | 'odd' | null;
  /**
   * Conductor loss by the perturbation method, dB/mm: P_loss / (2 P), with
   * P_loss = 1/2 Rs loop |J_s|^2 over every metal that has a conductivity.
   * Null when no metal has one. Add it to attenuationDbPerMm (dielectric loss)
   * for the total.
   */
  conductorLossDbPerMm: number | null;
  /** True when a lossy metal is a zero-thickness strip: its edge current is singular, so the loss grows without limit as the mesh refines. Give the strip its thickness. */
  conductorLossSingular: boolean;
  residual: number;
}

export interface LineSolution {
  modes: LineMode[];
  unknowns: number;
  cells: { x: number; y: number };
}

const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a: C, b: C): C => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
const abs2 = (a: C) => a[0] * a[0] + a[1] * a[1];

export interface LineSolveOptions {
  frequenciesGHz: number[];
  /** Modes per frequency. Default: the number of signal conductors, or 1. */
  count?: number;
  mesh?: MeshSettings;
}

export function signalConductors(s: LineSection): Conductor[] {
  return s.conductors.filter((c) => !c.ground && !touchesBox(clampRect(c, s.widthMm, s.heightMm), s));
}

/** Modes of the section at each frequency, with V, I and Z0 of its signal conductors. */
/** The mesh with each dispersive dielectric's eps_r and tan_delta at fGHz; the mesh itself when none is dispersive. */
function meshAt(s: LineSection, grid: GridMesh, fGHz: number): TriMesh2d {
  if (!s.dielectrics.some((d) => d.materialAtGHz)) return grid.mesh;
  const at = s.dielectrics.map((d) => (d.materialAtGHz ? d.materialAtGHz(fGHz) : { epsR: d.epsR, tanDelta: d.tanDelta ?? 0 }));
  for (const m of at) if (!(m.epsR >= 1) || !(m.tanDelta >= 0)) throw new Error(`a dielectric's model gives eps_r ${m.epsR}, tan_delta ${m.tanDelta} at ${fGHz} GHz`);
  const epsRe = Float64Array.from(grid.mesh.epsRe);
  const epsIm = Float64Array.from(grid.mesh.epsIm);
  grid.triangleDielectric.forEach((n, t) => {
    if (n < 0) return;
    epsRe[t] = at[n].epsR;
    epsIm[t] = -at[n].epsR * at[n].tanDelta;
  });
  return { ...grid.mesh, epsRe, epsIm };
}

export function solveLineSection(s: LineSection, options: LineSolveOptions): LineSolution {
  const grid = meshSection(s, Math.max(...options.frequenciesGHz), options.mesh);
  const signals = signalConductors(s);
  const count = options.count ?? Math.max(1, signals.length);
  const out: LineMode[] = [];
  let unknowns = 0;
  const metals = lossyMetals(s, grid);
  for (const f of options.frequenciesGHz) {
    const mesh = meshAt(s, grid, f);
    const solved = solvePortModes(mesh, { frequencyHz: f * 1e9, count });
    unknowns = solved.topology.unknowns;
    if (signals.length === 2) splitDegeneratePairs(s, grid, mesh, solved, signals);
    for (const mode of solved.modes) {
      const waves = signals.map((c): ConductorWave => ({
        name: c.name,
        volts: voltageBelow(s, grid, solved.topology.edgeOf, mode, c),
        amps: currentOn(grid, solved, mode, (k) => grid.mesh.pecNode[k] === 1 && inside(clampRect(c, s.widthMm, s.heightMm), grid.mesh.xMm[k], grid.mesh.yMm[k])),
      }));
      let parity: LineMode['parity'] = null;
      if (waves.length === 2) {
        const [v1, v2] = [waves[0].volts, waves[1].volts];
        parity = v1[0] * v2[0] + v1[1] * v2[1] >= 0 ? 'even' : 'odd';
      }
      // Phase: first conductor's voltage real and positive (P, Z unchanged).
      if (waves.length > 0 && abs2(waves[0].volts) > 0) {
        const v = waves[0].volts;
        const m = Math.sqrt(abs2(v));
        const rot: C = [v[0] / m, -v[1] / m];
        for (const wv of waves) { wv.volts = cmul(wv.volts, rot); wv.amps = cmul(wv.amps, rot); }
      }
      const p = mode.powerW;
      const sumI2 = waves.reduce((t, wv) => t + abs2(wv.amps), 0);
      out.push({
        frequencyGHz: f, betaPerMm: mode.betaPerMm, epsEff: mode.epsEff, attenuationDbPerMm: mode.attenuationDbPerMm,
        conductors: waves,
        zPiOhm: waves.length ? [(2 * p[0]) / sumI2, (2 * p[1]) / sumI2] : null,
        zPvOhm: waves.length ? cdiv([waves.reduce((t, wv) => t + abs2(wv.volts), 0), 0], [2 * p[0], -2 * p[1]]) : null,
        powerW: p,
        zViOhm: waves.length ? cdiv(waves[0].volts, waves[0].amps) : null,
        parity, residual: mode.residual,
        conductorLossDbPerMm: metals.length ? (conductorLossNpPerMm(grid, solved, mode, metals, f * 1e9) * 20) / Math.LN10 : null,
        conductorLossSingular: metals.some((m) => m.singular),
      });
    }
  }
  return { modes: out, unknowns, cells: { x: grid.xLines.length - 1, y: grid.yLines.length - 1 } };
}

/**
 * Two modes whose betas agree this closely are one degenerate pair. TEM lines in one dielectric are exactly
 * degenerate, but rounding splits them by about 1e-8 at a million unknowns; 1e-6 leaves room above that. Modes of
 * two distinct lines are rarely this close, and when they are (identical lines far apart) even and odd is the
 * right split anyway.
 */
const DEGENERATE_BETA = 1e-6;

/**
 * Two signal lines in one homogeneous dielectric (stripline, coax pairs) carry two TEM modes with the same beta,
 * and the eigensolver returns an arbitrary mix of them. Recombine each such pair into the mode with equal line
 * voltages (even) and the one with opposite voltages (odd), the pair a symmetric line's Zdiff and Zcomm are
 * defined on. In place, keeping the order.
 */
function splitDegeneratePairs(s: LineSection, grid: GridMesh, mesh: TriMesh2d, solved: PortModes, signals: Conductor[]): void {
  const modes = solved.modes;
  const volts = (m: PortMode) => signals.map((c) => voltageBelow(s, grid, solved.topology.edgeOf, m, c));
  for (let i = 0; i + 1 < modes.length; i++) {
    const [a, b] = [modes[i].betaPerMm, modes[i + 1].betaPerMm];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > DEGENERATE_BETA * Math.hypot(a[0], a[1])) continue;
    const [va, vb] = [volts(modes[i]), volts(modes[i + 1])];
    const diff = (v: C[]): C => [v[0][0] - v[1][0], v[0][1] - v[1][1]];
    const sum = (v: C[]): C => [v[0][0] + v[1][0], v[0][1] + v[1][1]];
    const neg = (c: C): C => [-c[0], -c[1]];
    // even: d_b m_a - d_a m_b has V1 - V2 = 0; odd: s_b m_a - s_a m_b has V1 + V2 = 0.
    const [da, db, sa, sb] = [diff(va), diff(vb), sum(va), sum(vb)];
    if (abs2(da) + abs2(db) === 0 || abs2(sa) + abs2(sb) === 0) continue;
    const even = combineModes(mesh, solved.topology, solved.k0PerMm, [[db, modes[i]], [neg(da), modes[i + 1]]]);
    const odd = combineModes(mesh, solved.topology, solved.k0PerMm, [[sb, modes[i]], [neg(sa), modes[i + 1]]]);
    [modes[i], modes[i + 1]] = [even, odd];
    i++;
  }
}

const nearestLine = (lines: number[], v: number) => {
  let best = 0;
  for (let k = 1; k < lines.length; k++) if (Math.abs(lines[k] - v) < Math.abs(lines[best] - v)) best = k;
  return best;
};

/** V = phi_conductor - phi_ground = line integral of E from the conductor's bottom straight down to the first PEC node. */
function voltageBelow(s: LineSection, grid: GridMesh, edgeOf: (a: number, b: number) => number, mode: PortMode, c: Conductor): C {
  const r = clampRect(c, s.widthMm, s.heightMm);
  const i = nearestLine(grid.xLines, (r.x0 + r.x1) / 2);
  let j = nearestLine(grid.yLines, r.y0);
  const v: C = [0, 0];
  for (;;) {
    const [a, b] = [grid.node(i, j), grid.node(i, j - 1)];
    const e = edgeOf(a, b);
    if (e < 0) throw new Error(`no mesh edge below conductor ${c.name}`);
    // Edge unknowns run from the lower node id to the higher; this step runs from a (higher) to b.
    v[0] -= mode.edgeVolts.re[e];
    v[1] -= mode.edgeVolts.im[e];
    j--;
    if (grid.mesh.pecNode[grid.node(i, j)]) {
      const other = s.conductors.find((o) => o !== c && !o.ground && !touchesBox(clampRect(o, s.widthMm, s.heightMm), s) && inside(clampRect(o, s.widthMm, s.heightMm), grid.xLines[i], grid.yLines[j]));
      if (other) throw new Error(`the voltage path below ${c.name} ends on signal conductor ${other.name}, not on a ground`);
      return v;
    }
  }
}

/**
 * I along +z on a conductor, from the residual of the nodal (E_z) equations at
 * its nodes, the consistent-flux method: those rows were left out as PEC, and
 * what they would have missed is the boundary term, the surface current
 * weighted by L_k. Summed over the conductor's nodes (where the L_k add up to
 * 1) it is the conductor's whole current:
 *   I = -(beta / (k0 eta0)) sum_k [ int (1/mu_r) grad L_k . (E_t + grad u) - k0^2 eps_r L_k u dA ].
 * It converges like the field energy, unlike H sampled on a loop near the
 * singular strip edges.
 */
function currentOn(grid: GridMesh, solved: ReturnType<typeof solvePortModes>, mode: PortMode, onConductor: (node: number) => boolean): C {
  const sum: C = [0, 0];
  solved.topology.elements.forEach((_, t) => {
    for (let k = 0; k < 3; k++) {
      if (!onConductor(grid.mesh.triangles[3 * t + k])) continue;
      const r = nodeResidual(grid.mesh, solved, mode, t, k);
      sum[0] += r[0];
      sum[1] += r[1];
    }
  });
  return cmul(currentPerResidual(solved, mode), sum);
}

/** Current (A) per volt of nodal residual: -beta / (k0 eta0). */
const currentPerResidual = (solved: ReturnType<typeof solvePortModes>, mode: PortMode): C => cdiv(mode.betaPerMm, [-solved.k0PerMm * ETA0, 0]);

/** Triangle t's part of the nodal residual at its local node k: int (1/mu_r) grad L_k . (E_t + grad u) - k0^2 eps_r L_k u dA. */
function nodeResidual(mesh: TriMesh2d, solved: ReturnType<typeof solvePortModes>, mode: PortMode, t: number, k: number): C {
  const el = solved.topology.elements[t];
  const k0 = solved.k0PerMm;
  const mu = mesh.muR[t];
  const [gx, gy] = el.grad[k];
  const out: C = [0, 0];
  for (const q of MIDPOINTS) {
    const [vx, vy] = fieldInTriangle(mesh, solved.topology, mode, t, q).etPlusGradU;
    out[0] += (el.area / 3 / mu) * (gx * vx[0] + gy * vy[0]);
    out[1] += (el.area / 3 / mu) * (gx * vx[1] + gy * vy[1]);
  }
  // int L_k u = sum_l u_l A (1 + delta_kl) / 12
  const lu: C = [0, 0];
  for (let l = 0; l < 3; l++) {
    const w = (el.area * (k === l ? 2 : 1)) / 12;
    lu[0] += w * mode.nodeU.re[mesh.triangles[3 * t + l]];
    lu[1] += w * mode.nodeU.im[mesh.triangles[3 * t + l]];
  }
  const term = cmul([mesh.epsRe[t], mesh.epsIm[t]], lu);
  out[0] -= k0 * k0 * term[0];
  out[1] -= k0 * k0 * term[1];
  return out;
}

interface LossyMetal {
  /** Whether a node lies on this metal, and whether an edge (by its midpoint) does. */
  onNode(k: number): boolean;
  onPoint(x: number, y: number): boolean;
  conductivitySPerM: number;
  /** A zero-thickness strip, whose two faces carry separate currents: 'y' for a horizontal strip (faces above and below), 'x' for a vertical one. */
  zeroThickness: 'x' | 'y' | null;
  /** A zero-thickness strip inside the box: its edges carry a singular current. */
  singular: boolean;
}

function lossyMetals(s: LineSection, grid: GridMesh): LossyMetal[] {
  const metals: LossyMetal[] = [];
  const { mesh } = grid;
  for (const c of s.conductors) {
    if (!c.conductivitySPerM) continue;
    const r = clampRect(c, s.widthMm, s.heightMm);
    const zeroThickness = r.y1 - r.y0 <= EPS ? 'y' : r.x1 - r.x0 <= EPS ? 'x' : null;
    metals.push({
      onNode: (k) => mesh.pecNode[k] === 1 && inside(r, mesh.xMm[k], mesh.yMm[k]),
      onPoint: (x, y) => inside(r, x, y),
      conductivitySPerM: c.conductivitySPerM, zeroThickness, singular: zeroThickness !== null && !touchesBox(r, s),
    });
  }
  if (s.wallConductivitySPerM) {
    const onWall = (x: number, y: number) => x <= EPS || y <= EPS || x >= s.widthMm - EPS || y >= s.heightMm - EPS;
    metals.push({ onNode: (k) => onWall(mesh.xMm[k], mesh.yMm[k]), onPoint: onWall, conductivitySPerM: s.wallConductivitySPerM, zeroThickness: null, singular: false });
  }
  return metals;
}

/**
 * Conductor loss, Np/mm, by perturbation: alpha_c = P_loss / (2 P), with
 * P_loss = 1/2 Rs (sum |J_k|^2 w_k + loop |H_z|^2 dl). J_k is the longitudinal surface current at node k on one
 * face of a metal, from that face's triangles' nodal residual (the
 * consistent flux, as for the total current) divided by w_k = int L_k dl over
 * the face's edges at k. A zero-thickness strip's two faces are kept apart,
 * since its loss is |J_top|^2 + |J_bottom|^2, not |J_top + J_bottom|^2.
 * The transverse current is |H_z| of the triangle on each metal edge (H_z is
 * constant per triangle for first-order edge elements).
 * Rs = sqrt(omega mu0 / (2 sigma)), smooth metal.
 */
function conductorLossNpPerMm(grid: GridMesh, solved: ReturnType<typeof solvePortModes>, mode: PortMode, metals: LossyMetal[], frequencyHz: number): number {
  const { mesh } = grid;
  const perResidual = currentPerResidual(solved, mode);
  let lossW = 0;
  for (const metal of metals) {
    const rs = Math.sqrt((2 * Math.PI * frequencyHz * 4e-7 * Math.PI) / (2 * metal.conductivitySPerM));
    const faces = new Map<number, { r: C; w: number }>();
    solved.topology.elements.forEach((_, t) => {
      const nodes = [mesh.triangles[3 * t], mesh.triangles[3 * t + 1], mesh.triangles[3 * t + 2]];
      const cx = (mesh.xMm[nodes[0]] + mesh.xMm[nodes[1]] + mesh.xMm[nodes[2]]) / 3;
      const cy = (mesh.yMm[nodes[0]] + mesh.yMm[nodes[1]] + mesh.yMm[nodes[2]]) / 3;
      for (let k = 0; k < 3; k++) {
        const node = nodes[k];
        if (!metal.onNode(node)) continue;
        const side = metal.zeroThickness === 'y' ? Number(cy > mesh.yMm[node]) : metal.zeroThickness === 'x' ? Number(cx > mesh.xMm[node]) : 0;
        const key = 2 * node + side;
        const face = faces.get(key) ?? { r: [0, 0] as C, w: 0 };
        const r = nodeResidual(mesh, solved, mode, t, k);
        face.r[0] += r[0];
        face.r[1] += r[1];
        for (const other of [nodes[(k + 1) % 3], nodes[(k + 2) % 3]]) {
          const mx = (mesh.xMm[node] + mesh.xMm[other]) / 2;
          const my = (mesh.yMm[node] + mesh.yMm[other]) / 2;
          if (metal.onNode(other) && metal.onPoint(mx, my)) face.w += Math.hypot(mesh.xMm[other] - mesh.xMm[node], mesh.yMm[other] - mesh.yMm[node]) / 2;
        }
        faces.set(key, face);
      }
      // The transverse surface current, from H_z, on this triangle's edges that lie on the metal.
      for (let e = 0; e < 3; e++) {
        const [a, b] = [nodes[e], nodes[(e + 1) % 3]];
        if (!metal.onNode(a) || !metal.onNode(b) || !metal.onPoint((mesh.xMm[a] + mesh.xMm[b]) / 2, (mesh.yMm[a] + mesh.yMm[b]) / 2)) continue;
        const hz = Math.sqrt(abs2(curlInTriangle(solved.topology, mode, t))) / (solved.k0PerMm * ETA0 * mesh.muR[t]);
        lossW += 0.5 * rs * hz * hz * Math.hypot(mesh.xMm[b] - mesh.xMm[a], mesh.yMm[b] - mesh.yMm[a]);
      }
    });
    for (const { r, w } of faces.values()) {
      if (w <= 0) continue;
      const j = cmul(perResidual, r);
      lossW += (0.5 * rs * abs2(j)) / w;
    }
  }
  return lossW / (2 * mode.powerW[0]);
}

const MIDPOINTS: Array<[number, number, number]> = [[0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]];

/** Exact guided wavelength in mm, for display. */
export function guidedWavelengthMm(m: Pick<LineMode, 'betaPerMm'>): number {
  return (2 * Math.PI) / m.betaPerMm[0];
}
