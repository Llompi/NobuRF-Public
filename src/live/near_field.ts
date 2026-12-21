/**
 * The field close to a patch antenna, for NobuRF Live's three near-field views (arrows, shells, field lines).
 *
 * An estimate from the patch's own model, not a field solve: a patch on its fundamental mode radiates from its two
 * edges across the resonant length, each acting as a slot (a line of magnetic current) over the ground. Each edge is
 * cut into short pieces, and the field of every piece (a magnetic dipole, near and far terms both) is summed.
 *
 * Coordinates are the board's, in mm: x along the board's length, y across it, z up from the board's top face.
 * Every value is a phasor stored as P and Q, so that at phase wt it reads P cos(wt) + Q sin(wt). Amplitudes are
 * squashed (|A| to the power AMPLITUDE_POWER, then scaled so the strongest point is 1), since a near field falls
 * off so fast that a linear scale shows one hot dot by the feed and nothing else.
 */

/** How NobuRF Live draws the field near the antenna: arrows on a sheet, shells in a box, or lines on a slice. */
export type NearFieldStyle = 'arrows' | 'shells' | 'lines';

/** Where the patch sits and what it resonates at. */
export interface NearFieldPatch {
  /** The patch's corner nearest the board's origin, mm. */
  xMm: number;
  yMm: number;
  /** Resonant length (along x) and width (along y), mm. */
  lMm: number;
  wMm: number;
  /** The frequency the patch resonates at, GHz. */
  fGHz: number;
}

/** E on a flat sheet above the copper: three phasor components at each node. */
export interface FieldSheet {
  nx: number;
  ny: number;
  x0Mm: number;
  y0Mm: number;
  stepMm: number;
  zMm: number;
  /** Per node: Ex P, Ex Q, Ey P, Ey Q, Ez P, Ez Q. */
  values: Float32Array;
}

/** One field component through a box above the board: a phasor at each node. */
export interface FieldVolume {
  nx: number;
  ny: number;
  nz: number;
  x0Mm: number;
  y0Mm: number;
  stepMm: number;
  /** Per node, x fastest then y then z: P, Q. */
  values: Float32Array;
}

/** A scalar whose contours are the electric field lines on an upright slice along x through the patch. */
export interface FieldLineSlice {
  nx: number;
  nz: number;
  x0Mm: number;
  stepMm: number;
  /** The slice's y on the board, mm (through the patch's middle). */
  yMm: number;
  /** Per node, x fastest then z: P, Q. */
  values: Float32Array;
}

const LIGHT_MM_PER_NS = 299.792458;
/** Pieces each radiating edge is cut into. */
const PIECES_PER_EDGE = 16;
/** Closest a field point counts as being to a piece, mm, so the field stays finite on the copper's edge. */
const NEAREST_MM = 1.5;
/** How hard amplitudes are squashed (1 is linear). */
const AMPLITUDE_POWER = 0.5;

function waveNumberPerMm(p: NearFieldPatch): number {
  if (!(p.fGHz > 0)) throw new Error(`near field: the patch's frequency must be positive, got ${p.fGHz} GHz`);
  return (2 * Math.PI * p.fGHz) / LIGHT_MM_PER_NS;
}

/** The pieces of both radiating edges: their x and the y of each piece's middle. */
function edgePieces(p: NearFieldPatch): { xMm: number; yMm: number; lengthMm: number }[] {
  const lengthMm = p.wMm / PIECES_PER_EDGE, pieces = [];
  for (const xMm of [p.xMm, p.xMm + p.lMm]) {
    for (let i = 0; i < PIECES_PER_EDGE; i++) pieces.push({ xMm, yMm: p.yMm + (i + 0.5) * lengthMm, lengthMm });
  }
  return pieces;
}

/**
 * E at one point, as phasors (re, im) for x, y and z. Each piece carries magnetic current along +y (both edges in
 * phase, as on the fundamental mode); its E is (y-hat cross r-hat) (1 + 1/(jkR)) e^(-jkR) / R times its length,
 * with the constant left out, since only the shape is drawn.
 */
function fieldAt(pieces: ReturnType<typeof edgePieces>, k: number, x: number, y: number, z: number, out: Float64Array): void {
  out.fill(0);
  for (const piece of pieces) {
    const dx = x - piece.xMm, dy = y - piece.yMm, dz = z;
    const r = Math.max(NEAREST_MM, Math.hypot(dx, dy, dz));
    const ux = dx / r, uz = dz / r;
    // (1 + 1/(jkR)) e^(-jkR) / R = (e^(-jkR) / R) (1 - j/(kR))
    const c = Math.cos(k * r), s = -Math.sin(k * r), near = 1 / (k * r);
    const re = (c + s * near) / r, im = (s - c * near) / r;
    // y-hat cross u = (uz, 0, -ux)
    const wx = uz * piece.lengthMm, wz = -ux * piece.lengthMm;
    out[0] += re * wx; out[1] += im * wx;
    out[4] += re * wz; out[5] += im * wz;
  }
}

/** Turn (re, im) into the stored P, Q: re cos(wt) - im sin(wt). */
function storeComplex(values: Float32Array, at: number, re: number, im: number): void {
  values[at] = re;
  values[at + 1] = -im;
}

/** Squash every group of `width` numbers (one node's phasors) by its own amplitude, then scale the peak to 1. */
function squash(values: Float32Array, width: number): void {
  let peak = 0;
  const amplitudes = new Float32Array(values.length / width);
  for (let node = 0; node < amplitudes.length; node++) {
    let sum = 0;
    for (let c = 0; c < width; c++) sum += values[node * width + c] ** 2;
    amplitudes[node] = Math.sqrt(sum);
    peak = Math.max(peak, amplitudes[node]);
  }
  if (!(peak > 0)) throw new Error('near field: the field is zero everywhere');
  for (let node = 0; node < amplitudes.length; node++) {
    const a = amplitudes[node];
    if (a === 0) continue;
    const scale = (a / peak) ** AMPLITUDE_POWER / a;
    for (let c = 0; c < width; c++) values[node * width + c] *= scale;
  }
}

/** E on a sheet zMm above the board's top, over the rectangle from (x0, y0) to (x1, y1), one node per stepMm. */
export function fieldSheet(p: NearFieldPatch, x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number, zMm: number, stepMm: number): FieldSheet {
  const k = waveNumberPerMm(p), pieces = edgePieces(p);
  const nx = Math.floor((x1Mm - x0Mm) / stepMm) + 1, ny = Math.floor((y1Mm - y0Mm) / stepMm) + 1;
  const values = new Float32Array(nx * ny * 6), e = new Float64Array(6);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    fieldAt(pieces, k, x0Mm + i * stepMm, y0Mm + j * stepMm, zMm, e);
    const at = (j * nx + i) * 6;
    for (let c = 0; c < 3; c++) storeComplex(values, at + 2 * c, e[2 * c], e[2 * c + 1]);
  }
  squash(values, 6);
  return { nx, ny, x0Mm, y0Mm, stepMm, zMm, values };
}

/**
 * Ex, the component that becomes the radiated wave, through a box centered over the patch: halfWidthMm out from
 * the patch's middle in x and y, and from the board's top up to heightMm.
 */
export function fieldVolume(p: NearFieldPatch, halfWidthMm: number, heightMm: number, stepMm: number): FieldVolume {
  const k = waveNumberPerMm(p), pieces = edgePieces(p);
  const cx = p.xMm + p.lMm / 2, cy = p.yMm + p.wMm / 2;
  const n = Math.floor((2 * halfWidthMm) / stepMm) + 1, nz = Math.floor(heightMm / stepMm) + 1;
  const x0Mm = cx - halfWidthMm, y0Mm = cy - halfWidthMm;
  const values = new Float32Array(n * n * nz * 2), e = new Float64Array(6);
  for (let l = 0; l < nz; l++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    fieldAt(pieces, k, x0Mm + i * stepMm, y0Mm + j * stepMm, l * stepMm, e);
    storeComplex(values, ((l * n + j) * n + i) * 2, e[0], e[1]);
  }
  squash(values, 2);
  return { nx: n, ny: n, nz, x0Mm, y0Mm, stepMm, values };
}

/**
 * The field lines on an upright slice along x through the patch's middle, halfWidthMm either side of it and heightMm
 * up. In that slice each edge is a line of magnetic current across it, whose E circles it; E is then the curl of
 * H0(kr) along the edge (the outgoing Hankel function), so the contours of that sum are the field lines.
 */
export function fieldLineSlice(p: NearFieldPatch, halfWidthMm: number, heightMm: number, stepMm: number): FieldLineSlice {
  const k = waveNumberPerMm(p);
  const cx = p.xMm + p.lMm / 2, x0Mm = cx - halfWidthMm;
  const nx = Math.floor((2 * halfWidthMm) / stepMm) + 1, nz = Math.floor(heightMm / stepMm) + 1;
  const values = new Float32Array(nx * nz * 2);
  let peak = 0;
  for (let l = 0; l < nz; l++) for (let i = 0; i < nx; i++) {
    let re = 0, im = 0;
    for (const edgeX of [p.xMm, p.xMm + p.lMm]) {
      const kr = k * Math.max(NEAREST_MM, Math.hypot(x0Mm + i * stepMm - edgeX, l * stepMm));
      // H0 of the second kind: J0 - j Y0 (outgoing with e^(jwt))
      re += besselJ0(kr);
      im -= besselY0(kr);
    }
    storeComplex(values, (l * nx + i) * 2, re, im);
    peak = Math.max(peak, Math.hypot(re, im));
  }
  if (!(peak > 0)) throw new Error('near field: the field-line slice is zero everywhere');
  for (let v = 0; v < values.length; v++) values[v] /= peak;
  return { nx, nz, x0Mm, stepMm, yMm: p.yMm + p.wMm / 2, values };
}

/** Bessel J0, to about 1e-8 (Numerical Recipes' rational fits). */
export function besselJ0(x: number): number {
  const ax = Math.abs(x);
  if (ax < 8) {
    const y = x * x;
    const a = 57568490574.0 + y * (-13362590354.0 + y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 + y * -184.9052456))));
    const b = 57568490411.0 + y * (1029532985.0 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y))));
    return a / b;
  }
  const z = 8 / ax, y = z * z, xx = ax - 0.785398164;
  const a = 1 + y * (-0.1098628627e-2 + y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)));
  const b = -0.1562499995e-1 + y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934935152e-7)));
  return Math.sqrt(0.636619772 / ax) * (Math.cos(xx) * a - z * Math.sin(xx) * b);
}

/** Bessel Y0 for x > 0, to about 1e-8 (Numerical Recipes' rational fits). */
export function besselY0(x: number): number {
  if (!(x > 0)) throw new Error(`besselY0 needs x > 0, got ${x}`);
  if (x < 8) {
    const y = x * x;
    const a = -2957821389.0 + y * (7062834065.0 + y * (-512359803.6 + y * (10879881.29 + y * (-86327.92757 + y * 228.4622733))));
    const b = 40076544269.0 + y * (745249964.8 + y * (7189466.438 + y * (47447.2647 + y * (226.1030244 + y))));
    return a / b + 0.636619772 * besselJ0(x) * Math.log(x);
  }
  const z = 8 / x, y = z * z, xx = x - 0.785398164;
  const a = 1 + y * (-0.1098628627e-2 + y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)));
  const b = -0.1562499995e-1 + y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934935152e-7)));
  return Math.sqrt(0.636619772 / x) * (Math.sin(xx) * a + z * Math.cos(xx) * b);
}
