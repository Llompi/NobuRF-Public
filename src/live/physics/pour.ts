/**
 * Copper on the patch's own layer near the patch (a stitched ground pour), as a
 * quasi-static correction to the cavity estimate in patch_estimate.ts.
 *
 * Nothing here is fitted. Two 2D electrostatic cross-sections of the board are
 * solved on the spot (finite volumes, conjugate gradients, a few ms each):
 *
 * - Across the radiating edges (the x-z plane): the patch at 1 V, the ground
 *   plane and the pour at 0 V. The capacitance the pour adds at the patch's
 *   ends is an open-end capacitance, which a transmission line reads as extra
 *   length: dL = dC_end / C_line (the open-end rule behind Hammerstad's length
 *   extension; Gupta, Garg, Bahl and Bhartia, Microstrip Lines and Slotlines,
 *   2nd ed., sec. 3.5.1). C_line is the patch's capacitance per length from
 *   the other cross-section, so both come from the same solver.
 * - Across the non-radiating edges (the y-z plane), with the substrate and
 *   with air only: the pour beside the patch changes the line's capacitance
 *   and its air capacitance, so the effective permittivity C / C_air moves
 *   (quasi-TEM; Pozar, Microwave Engineering, 4th ed., sec. 3.8).
 *
 * The patch's frequency then scales as
 *   f_pour / f = sqrt(eps_eff / eps_eff_pour) * Le / (Le + dL_ends),
 * applied on top of the cavity estimate, which keeps its own validated
 * no-pour answer. A pour pulls the resonance down mostly through the
 * substrate near the gap (fades over about one substrate height) plus a slow
 * air-side tail (fades as about h / gap), which a single exponential would miss.
 *
 * The cost side: over a ground plane a patch radiates like the horizontal
 * dipole moment of the charges in its own plane (their image in the ground
 * plane is below). The pour's induced charge sits in that same plane with the
 * opposite sign, so it cancels part of the moment; its size and centroid come
 * from the same 2D solves. Radiated power falls as the moment squared while
 * the stored energy grows, so the radiation Q rises, the bandwidth narrows
 * and more of the power goes into the substrate's loss (pourCost). What this leaves out: the pour's effect on
 * the feed's match, and a floating (unstitched) pour, which resonates on its
 * own. How far it lands from the full NobuRF solver is not stated here: it is
 * computed by scripts/validate/live_pour.ts and checked by tests/live_pour.test.ts.
 */

const EPS0 = 8.8541878128e-12;

/** Copper reaching out from the patch on one side: how far back it starts (gap) and how wide it is, mm. */
export interface PourSide { gapMm: number; widthMm: number }

export interface PourLayout {
  /** Facing the two radiating edges (x = 0 and x = L). */
  left: PourSide | null; right: PourSide | null;
  /** Facing the two non-radiating edges (y = 0 and y = W). */
  bottom: PourSide | null; top: PourSide | null;
}

/** Grid of the 2D solves: cells per substrate height at the copper edges, and growth away from them. */
export interface Resolution { perH: number; growth: number; far: number }
export const DEFAULT_RESOLUTION: Resolution = { perH: 6, growth: 1.6, far: 2 };

/** One cross-section: a strip at 1 V from a to b at height h, grounded copper strips beside it, ground plane at z = 0. */
interface Section {
  stripMm: [number, number];
  pours: Array<[number, number]>;
  /** Strips meshed as if they were copper but left out (a no-pour solve compared with a pour solve gets the same grid, so their difference is the pour's, not the grid's). */
  ghosts?: Array<[number, number]>;
  /** The strip's potential: 1 V all over (a line's cross-section), or the TM10 mode's cos(pi x / L) from +1 V at one
   *  end to -1 V at the other (a cut along the patch's resonant length). */
  profile?: 'uniform' | 'tm10';
  hMm: number;
  epsR: number;
}

/** Gaps between the strip and each grounded strip beside it, mm. */
function gapsBetween([a, b]: [number, number], pours: Array<[number, number]>): number[] {
  return pours.map(([p, q]) => (q <= a ? a - q : p - b)).filter((g) => g > 0);
}

/** Lines through every point, finest at the points, cells growing by `growth` up to `coarse`. */
function lines(points: number[], fine: number, coarse: number, growth = 1.25): number[] {
  const p = [...new Set(points.map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b);
  const out = [p[0]];
  for (let n = 1; n < p.length; n++) {
    const a = p[n - 1], b = p[n];
    const half: number[] = [];
    for (let w = fine, reach = 0; 2 * reach < b - a; w = Math.min(w * growth, coarse)) { half.push(w); reach += w; }
    const cells = [...half, ...[...half].reverse()];
    const scale = (b - a) / cells.reduce((s, w) => s + w, 0);
    for (let m = 0; m < cells.length - 1; m++) out.push(out[out.length - 1] + cells[m] * scale);
    out.push(b);
  }
  return out;
}

/**
 * Capacitance per length of the strip, F/m, from the field energy of a 2D
 * Laplace solve: nodes on a graded grid, the ground plane z = 0 and the lid at
 * Dirichlet 0, the side walls Neumann, eps per cell (substrate below h).
 * The lid and walls sit far away (many times the board's size), so the answer
 * is the open board's to well under the estimate's own error.
 */
export function sectionCapacitance(s: Section, res: Resolution = DEFAULT_RESOLUTION): number {
  return solveSection(s, res).capacitance;
}

/** A cross-section's solve: the strip's capacitance per length, F/m, and per grounded strip the charge it holds with the
 *  strip at 1 V (F/m, as a positive number) and where that charge sits on average (its centroid, mm). */
export interface SectionSolve {
  capacitance: number;
  pours: Array<{ charge: number; centroidMm: number }>;
  /** Horizontal dipole moment of the charge in the copper plane (strip and pours) about the strip's middle, F mm.
   *  (The substrate's horizontal polarization adds nothing here: along any row its E_x integrates to the potential
   *  difference between the cut's far ends, which is zero.) */
  momentFMm: number;
}

export function solveSection(s: Section, res: Resolution = DEFAULT_RESOLUTION): SectionSolve {
  const [a, b] = s.stripMm;
  const ends = [a, b, ...s.pours.flat(), ...(s.ghosts ?? []).flat()];
  const lo = Math.min(...ends), hi = Math.max(...ends);
  const span = hi - lo, far = Math.max(res.far * span, 20 * s.hMm);
  const gaps = gapsBetween([a, b], [...s.pours, ...(s.ghosts ?? [])]);
  const fine = Math.min(s.hMm, ...gaps) / res.perH, coarse = 4 * Math.max(s.hMm, span / 20);
  const xs = lines([lo - far, ...ends, hi + far], fine, coarse, res.growth);
  const zs = lines([0, s.hMm, s.hMm + far], fine, coarse, res.growth);
  const nx = xs.length, nz = zs.length;
  // Node state: fixed value or free. Copper is a sheet at z = h.
  // The copper's z line: the nearest one, since lines() rounds positions and an imported thickness may not land exactly.
  let kh = 0;
  for (let k = 1; k < nz; k++) if (Math.abs(zs[k] - s.hMm) < Math.abs(zs[kh] - s.hMm)) kh = k;
  const fixed = new Float64Array(nx * nz).fill(NaN);
  for (let i = 0; i < nx; i++) { fixed[i] = 0; fixed[(nz - 1) * nx + i] = 0; }
  const on = (x: number, [p, q]: [number, number]) => x >= p - 1e-9 && x <= q + 1e-9;
  for (let i = 0; i < nx; i++) {
    if (on(xs[i], s.stripMm)) fixed[kh * nx + i] = s.profile === 'tm10' ? Math.cos((Math.PI * (xs[i] - a)) / (b - a)) : 1;
    else if (s.pours.some((r) => on(xs[i], r))) fixed[kh * nx + i] = 0;
  }
  // Links: x-links in row k carry eps averaged over the cells above and below; z-links one cell's eps.
  const epsCell = (k: number) => (zs[k + 1] <= s.hMm + 1e-9 ? s.epsR : 1);
  const dual = (v: number[], i: number) => ((i > 0 ? v[i] - v[i - 1] : 0) + (i < v.length - 1 ? v[i + 1] - v[i] : 0)) / 2;
  const gx = new Float64Array(nx * nz), gz = new Float64Array(nx * nz); // conductance of the link to +x / +z
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const n = k * nx + i;
    if (i < nx - 1) {
      const below = k > 0 ? epsCell(k - 1) * (zs[k] - zs[k - 1]) / 2 : 0, above = k < nz - 1 ? epsCell(k) * (zs[k + 1] - zs[k]) / 2 : 0;
      gx[n] = (below + above) / (xs[i + 1] - xs[i]);
    }
    if (k < nz - 1) gz[n] = (epsCell(k) * dual(xs, i)) / (zs[k + 1] - zs[k]);
  }
  // Solve A v = 0 on the free nodes with the fixed ones as sources: Jacobi-preconditioned CG.
  // Free nodes never sit on the ground row or the lid, and a link off the grid's side has conductance 0,
  // so the five-point gather below never reads outside the arrays.
  const N = nx * nz;
  const v = new Float64Array(N);
  const idx: number[] = [];
  for (let n = 0; n < N; n++) { if (Number.isNaN(fixed[n])) idx.push(n); else v[n] = fixed[n]; }
  const freeIdx = Int32Array.from(idx);
  const diag = new Float64Array(N);
  for (const n of freeIdx) diag[n] = gx[n] + gx[n - 1] + gz[n] + gz[n - nx];
  const apply = (u: Float64Array, out: Float64Array) => {
    for (let m = 0; m < freeIdx.length; m++) {
      const n = freeIdx[m];
      out[n] = diag[n] * u[n] - gx[n] * u[n + 1] - gx[n - 1] * u[n - 1] - gz[n] * u[n + nx] - gz[n - nx] * u[n - nx];
    }
  };
  const r = new Float64Array(N), z = new Float64Array(N), p = new Float64Array(N), ap = new Float64Array(N);
  apply(v, r);
  let rz = 0, r0 = 0, iterations = 0;
  for (const n of freeIdx) { r[n] = -r[n]; z[n] = r[n] / diag[n]; p[n] = z[n]; rz += r[n] * z[n]; r0 += r[n] * r[n]; }
  const maxIt = 20 * (nx + nz);
  for (let it = 0; it < maxIt && rz > 0; it++) {
    apply(p, ap);
    let pap = 0;
    for (let m = 0; m < freeIdx.length; m++) { const n = freeIdx[m]; pap += p[n] * ap[n]; }
    const alpha = rz / pap;
    let rr = 0, rzNew = 0;
    for (let m = 0; m < freeIdx.length; m++) {
      const n = freeIdx[m];
      v[n] += alpha * p[n];
      const rn = (r[n] -= alpha * ap[n]);
      const zn = (z[n] = rn / diag[n]);
      rr += rn * rn;
      rzNew += rn * zn;
    }
    iterations = it;
    if (rr < 1e-14 * r0) break;
    const beta = rzNew / rz;
    rz = rzNew;
    for (let m = 0; m < freeIdx.length; m++) { const n = freeIdx[m]; p[n] = z[n] + beta * p[n]; }
  }
  // Field energy: C = sum over links of g * dV^2 (V = 1 on the strip), times eps0; lengths cancel (mm / mm).
  let q = 0;
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const n = k * nx + i;
    if (i < nx - 1) q += gx[n] * (v[n] - v[n + 1]) ** 2;
    if (k < nz - 1) q += gz[n] * (v[n] - v[n + nx]) ** 2;
  }
  if (DEBUG) console.log(`section ${nx}x${nz}, ${iterations} CG iterations`);
  // Charge on each copper node in the plane: the flux leaving it (Gauss). Per grounded strip its total (as a positive
  // number for a strip at +1 V) and centroid; over the whole plane, the dipole moment about the strip's middle.
  const nodeCharge = (i: number) => {
    const n = kh * nx + i;
    return gx[n] * (v[n] - v[n + 1]) + gx[n - 1] * (v[n] - v[n - 1]) + gz[n] * (v[n] - v[n + nx]) + gz[n - nx] * (v[n] - v[n - nx]);
  };
  const mid = (a + b) / 2;
  let momentFMm = 0;
  for (let i = 1; i < nx - 1; i++) if (!Number.isNaN(fixed[kh * nx + i])) momentFMm += nodeCharge(i) * (xs[i] - mid);
  const pours = s.pours.map((r) => {
    let charge = 0, moment = 0;
    for (let i = 0; i < nx; i++) {
      if (!on(xs[i], r)) continue;
      const flux = nodeCharge(i);
      charge -= flux;
      moment -= flux * xs[i];
    }
    return { charge: charge * EPS0, centroidMm: charge !== 0 ? moment / charge : (r[0] + r[1]) / 2 };
  });
  return { capacitance: q * EPS0, pours, momentFMm: momentFMm * EPS0 };
}
const DEBUG = typeof process !== 'undefined' && !!process.env?.POUR_DEBUG;

const pourStrips = (a: number, b: number, lo: PourSide | null, hi: PourSide | null): Array<[number, number]> => [
  ...(lo && lo.widthMm > 0 ? [[a - lo.gapMm - lo.widthMm, a - lo.gapMm] as [number, number]] : []),
  ...(hi && hi.widthMm > 0 ? [[b + hi.gapMm, b + hi.gapMm + hi.widthMm] as [number, number]] : []),
];

export interface PourEffect {
  /** f with the pour over f without it (1 = no change). */
  factor: number;
  /** Extra length the pour adds at the two radiating edges together, mm. */
  dLendsMm: number;
  /** eps_eff with the pour over eps_eff without it. */
  epsEffRatio: number;
  /**
   * Stored energy with the pour over without it, at the same voltage on the radiating edges: the line's capacitance
   * per length times its effective length. The pour holds this extra energy near the patch without radiating it.
   */
  storedEnergyRatio: number;
  /**
   * The radiating dipole moment with the pour over without it, at the same edge voltage. Over a ground plane, the
   * patch radiates like the horizontal dipole of the charges in its own plane with their image below; the pour's
   * induced charge lies in that same plane with the opposite sign, so it cancels part of the moment, and the
   * radiated power falls as its square.
   */
  momentRatio: number;
}

const cache = new Map<string, PourEffect>();
const sections = new Map<string, SectionSolve>();

/**
 * How a pour moves the patch's TM10 resonance. leMm is the cavity estimate's
 * effective length (patch plus its own fringing), which the pour's extra end
 * length is added to.
 */
export function pourEffect(patch: { lMm: number; wMm: number; hMm: number; epsR: number }, leMm: number, pour: PourLayout, res: Resolution = DEFAULT_RESOLUTION): PourEffect {
  const key = JSON.stringify([patch.lMm, patch.wMm, patch.hMm, patch.epsR, leMm, pour, res]);
  const hit = cache.get(key);
  if (hit) return hit;
  const { lMm: L, wMm: W, hMm: h, epsR } = patch;
  const ends = pourStrips(0, L, pour.left, pour.right);
  const sides = pourStrips(0, W, pour.bottom, pour.top);
  let dLendsMm = 0, epsEffRatio = 1, lineCapRatio = 1;
  const lineSection: Section = { stripMm: [0, W], pours: [], hMm: h, epsR, ghosts: sides };
  const solve = (sec: Section) => {
    const k = JSON.stringify([sec, res]);
    let c = sections.get(k);
    if (c === undefined) { c = solveSection(sec, res); if (sections.size > 400) sections.clear(); sections.set(k, c); }
    return c;
  };
  const cap = (sec: Section) => solve(sec).capacitance;
  const cLinePerM = cap(lineSection);
  const Wm = W * 1e-3;
  // The TM10 mode's horizontal dipole moment of the charge in the patch's plane, at 1 V on the edges (F m). Over a
  // ground plane the patch radiates like this moment and its image; the pour's charge lies in the same plane with
  // the opposite sign, so it takes part of the moment away. From a cut along the resonant length (per meter of
  // width, the mode's cos(pi x / L) potential) plus the line's own side fringes, which carry the same profile.
  const shape = (2 * (L * 1e-3) ** 2) / Math.PI ** 2; // integral of |cos(pi x / L)| (x - L/2) over the patch, m^2
  const cPlate = (EPS0 * epsR * W) / h; // the cut's own parallel-plate share of the line's capacitance, F/m
  const along: Section = { stripMm: [0, L], pours: [], hMm: h, epsR, profile: 'tm10', ghosts: ends };
  const cut0 = solve(along);
  const p0 = Wm * Math.abs(cut0.momentFMm) * 1e-3 + (cLinePerM - cPlate) * shape;
  let p1 = p0;
  if (ends.length) {
    const cut1 = solve({ ...along, pours: ends, ghosts: [] });
    // The mode's extra end energy over the line's capacitance per meter of length per meter of width: extra length.
    dLendsMm = ((cut1.capacitance - cut0.capacitance) / (cLinePerM / Wm)) * 1e3;
    p1 += Wm * (Math.abs(cut1.momentFMm) - Math.abs(cut0.momentFMm)) * 1e-3;
  }
  if (sides.length) {
    const air = (sec: Section) => cap({ ...sec, epsR: 1 });
    const withPour: Section = { ...lineSection, pours: sides, ghosts: [] };
    const solved = solve(withPour);
    lineCapRatio = solved.capacitance / cLinePerM;
    epsEffRatio = lineCapRatio / (air(withPour) / air(lineSection));
    // Beside the long edges the pour holds charge following the mode's profile too, opposite to the patch's.
    const sideCharge = solved.pours.reduce((t, q) => t + q.charge, 0);
    p1 += (solved.capacitance - cLinePerM - sideCharge) * shape;
  }
  const factor = Math.sqrt(1 / epsEffRatio) * (leMm / (leMm + dLendsMm));
  const out = { factor, dLendsMm, epsEffRatio, storedEnergyRatio: lineCapRatio * ((leMm + dLendsMm) / leMm), momentRatio: p1 / p0 };
  if (cache.size > 200) cache.clear();
  cache.set(key, out);
  return out;
}

/** What a pour costs the patch: the loaded Q, bandwidth and radiation efficiency, without and with it. */
export interface PourCost {
  qRad: [number, number];
  qTotal: [number, number];
  /** Bandwidth where a matched patch stays under VSWR 2 (S11 under about -9.5 dB), MHz: f / (Q sqrt 2). */
  bandwidthMHz: [number, number];
  /** Radiated power over accepted power. */
  efficiency: [number, number];
}

/**
 * From the cavity estimate's Q (patch_estimate.ts) and the pour's effect: Q_rad = omega W / P_rad, with the stored
 * energy W up by storedEnergyRatio and P_rad down by momentRatio squared; the frequency's own small move is carried
 * as Q_rad going with the wavelength (Jackson and Alexopoulos 1991).
 */
export function pourCost(m: { qRad: number; qCopper: number; qDielectric: number; f10GHz: number }, e: PourEffect): PourCost {
  const qRad: [number, number] = [m.qRad, (m.qRad * e.storedEnergyRatio) / (e.momentRatio ** 2 * e.factor)];
  const total = (qr: number) => 1 / (1 / qr + 1 / m.qCopper + 1 / m.qDielectric);
  const qTotal: [number, number] = [total(qRad[0]), total(qRad[1])];
  const f: [number, number] = [m.f10GHz, m.f10GHz * e.factor];
  return {
    qRad, qTotal,
    bandwidthMHz: [0, 1].map((k) => (1000 * f[k]) / (qTotal[k] * Math.SQRT2)) as [number, number],
    efficiency: [0, 1].map((k) => qTotal[k] / qRad[k]) as [number, number],
  };
}
