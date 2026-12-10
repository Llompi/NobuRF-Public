/**
 * Stretched-coordinate perfectly matched layer for the frequency-domain FEM
 * (uniaxial PML; J. Jin, The Finite Element Method in Electromagnetics, 3rd
 * ed., sec. 9.6): outside the inner box, each axis u past its face is
 * stretched by s_u = 1 - j a_u, a_u = a_max (depth / thickness)^2, and the
 * medium becomes eps Lambda and mu Lambda with
 *
 *   Lambda = diag(s_y s_z / s_x, s_x s_z / s_y, s_x s_y / s_z),
 *
 * so nu = mu^-1 becomes Lambda^-1 / mu. A plane wave at angle theta to the
 * layer's normal crosses it and back attenuated by exp(-2 k cos(theta) d
 * a_max / 3): the stretch acts on the normal wavenumber only, so the layer
 * reflects R0^cos(theta) and stops absorbing at grazing incidence
 * (tests/fem_pml.test.ts: R0^0.35 = 8e-3 at 70 degrees). a_max is set from
 * the reflection R0 wanted at normal incidence for the wavenumber in the
 * layer's medium, so the attenuation per wavelength is the same at every
 * frequency. A perfect conductor backs the layer.
 */
import type { DiagonalTensor } from './nedelec_tet';

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

/** Theoretical round-trip reflection of the layer at normal incidence. The discretization adds its own; 1e-6 is a common choice. */
export const PML_TARGET_REFLECTION = 1e-6;

/**
 * Stretch factors [s_x, s_y, s_z] as [re, im] pairs at a point, for a medium
 * of wavenumber k (per mm). Inside the inner box every s is 1.
 */
export function stretchAt(point: [number, number, number], inner: Box, outer: Box, k: number, out: Float64Array, targetReflection = PML_TARGET_REFLECTION): Float64Array {
  for (let axis = 0; axis < 3; axis++) {
    const u = point[axis];
    let depth = 0;
    let thickness = 0;
    if (u < inner.min[axis]) { depth = inner.min[axis] - u; thickness = inner.min[axis] - outer.min[axis]; }
    else if (u > inner.max[axis]) { depth = u - inner.max[axis]; thickness = outer.max[axis] - inner.max[axis]; }
    out[2 * axis] = 1;
    out[2 * axis + 1] = 0;
    if (depth > 0 && thickness > 0) {
      // exp(-2 k a_max d / 3) = R
      const aMax = (3 * Math.log(1 / targetReflection)) / (2 * k * thickness);
      out[2 * axis + 1] = -aMax * (depth / thickness) ** 2;
    }
  }
  return out;
}

type C = [number, number];
const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const div = (a: C, b: C): C => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};

/**
 * eps and nu tensors of an isotropic medium (eps, mu complex) seen through
 * the stretch s: eps Lambda and Lambda^-1 / mu.
 */
export function stretchedMedium(eps: C, mu: C, s: Float64Array, epsOut: DiagonalTensor, nuOut: DiagonalTensor): void {
  const sx: C = [s[0], s[1]], sy: C = [s[2], s[3]], sz: C = [s[4], s[5]];
  const lambda: C[] = [div(mul(sy, sz), sx), div(mul(sx, sz), sy), div(mul(sx, sy), sz)];
  for (let axis = 0; axis < 3; axis++) {
    const e = mul(eps, lambda[axis]);
    const n = div([1, 0], mul(mu, lambda[axis]));
    epsOut[2 * axis] = e[0];
    epsOut[2 * axis + 1] = e[1];
    nuOut[2 * axis] = n[0];
    nuOut[2 * axis + 1] = n[1];
  }
}
