"""Driven 3D references (FEM stage 4): exact two-port S-parameters, Mie scattering, manufactured solutions.

Time convention e^{+j omega t} (as Pozar). S-parameters are power-normalized modal waves at the stated
reference planes. A solver on e^{-i omega t} must conjugate before grading; magnitudes are convention-free.
"""
from __future__ import annotations

import cmath
import math

import mpmath as mp
import numpy as np
from scipy import special

from common import C0, ETA0, MU0, k_per_mm_from_ghz, twice, twice_complex

mp.mp.dps = 30
FREQS = [8.0, 9.0, 10.0, 11.0, 12.0]


def _slab_s(z1, z2, beta1, beta2, l, l1, l2):
    """Closed form: single section of impedance z2, length l, between lines z1; reference planes l1, l2 outside it."""
    g = (z2 - z1) / (z2 + z1)
    p = cmath.exp(-1j * beta2 * l)
    s11 = g * (1 - p * p) / (1 - g * g * p * p)
    s21 = p * (1 - g * g) / (1 - g * g * p * p)
    return s11 * cmath.exp(-2j * beta1 * l1), s21 * cmath.exp(-1j * beta1 * (l1 + l2))


def _abcd_s(sections, z_ref):
    """Second means: cascade ABCD of line sections [(z, beta, length)], convert to S with reference z_ref."""
    m = np.identity(2, dtype=complex)
    for z, beta, length in sections:
        c, s = cmath.cos(beta * length), cmath.sin(beta * length)
        m = m @ np.array([[c, 1j * z * s], [1j * s / z, c]])
    a, b, c, d = m[0, 0], m[0, 1], m[1, 0], m[1, 1]
    den = a + b / z_ref + c * z_ref + d
    return (a + b / z_ref - c * z_ref - d) / den, 2 / den


def _te10(f_ghz, eps, a_mm):
    k0 = k_per_mm_from_ghz(f_ghz)
    beta = cmath.sqrt(k0 * k0 * eps - (math.pi / a_mm) ** 2)
    if beta.imag > 0:
        beta = -beta  # decaying for e^{-j beta z}
    omega = 2 * math.pi * f_ghz * 1e9
    return beta, omega * MU0 / (beta * 1e3)  # wave impedance (ohm), beta in rad/mm


def _two_port_case(cid, title, problem, make, sources, electrical_length, lossless, stage="driven3d"):
    rows = []
    for f in FREQS:
        (s11, s21), (a11, a21) = make(f)
        if lossless:
            assert abs(abs(s11) ** 2 + abs(s21) ** 2 - 1) < 1e-12, (cid, f)
        rows.append({"f_GHz": f,
                     "S11": twice_complex(f"{cid} S11 {f}", s11, a11, 1e-12, "ABCD cascade of line sections"),
                     "S21": twice_complex(f"{cid} S21 {f}", s21, a21, 1e-12, "ABCD cascade of line sections"),
                     "abs_S11": abs(s11), "abs_S21": abs(s21),
                     "electrical_length_deg": electrical_length(f)})
    return {"id": cid, "stage": stage, "kind": "exact", "title": title, "problem": problem, "lossless": lossless,
            "quantities": [{"name": "s_parameters", "kind": "sweep", "units": "1", "rows": rows,
                            "note": "S22 = S11 and S12 = S21 by symmetry and reciprocity; graded too."}],
            "band": "s_param_exact", "sources": sources}


def case_wr90_empty():
    a, length = 22.86, 60.0
    def make(f):
        beta, z = _te10(f, 1.0, a)
        s21 = cmath.exp(-1j * beta * length)
        return (0j, s21), _abcd_s([(z, beta, length)], z)
    return _two_port_case("D01-wr90-straight", "Empty WR-90, 60 mm between wave ports: S11 = 0, S21 = exp(-j beta L)",
                          {"guide": {"shape": "rectangle", "a_mm": a, "b_mm": 10.16, "length_mm": length},
                           "ports": "TE10 wave ports at z = 0 and z = 60 mm, reference planes on the ports"}, make,
                          ["Pozar 4th ed. sec. 3.3 (TE10 propagation)"],
                          lambda f: math.degrees(_te10(f, 1.0, a)[0].real * length), True)


def case_wr90_slab(eps_r=2.56, tan_d=0.0, cid="D02-wr90-dielectric-slab"):
    a, length, z0, z1 = 22.86, 60.0, 25.0, 35.0
    eps = eps_r * (1 - 1j * tan_d)
    def make(f):
        b1, zz1 = _te10(f, 1.0, a)
        b2, zz2 = _te10(f, eps, a)
        closed = _slab_s(zz1, zz2, b1, b2, z1 - z0, z0, length - z1)
        abcd = _abcd_s([(zz1, b1, z0), (zz2, b2, z1 - z0), (zz1, b1, length - z1)], zz1)
        return closed, abcd
    lossy = f", tan_d {tan_d:g}" if tan_d else ""
    return _two_port_case(cid, f"WR-90 with a full cross-section eps_r {eps_r:g}{lossy} block, z 25..35 mm, ports at 0 and 60 mm",
                          {"guide": {"shape": "rectangle", "a_mm": a, "b_mm": 10.16, "length_mm": length},
                           "regions": [{"x_mm": [0, a], "y_mm": [0, 10.16], "z_mm": [z0, z1], "eps_r": eps_r, "tan_delta": tan_d}],
                           "ports": "TE10 wave ports at z = 0 and z = 60 mm, reference planes on the ports"}, make,
                          ["Pozar 4th ed. sec. 3.3 and 2.7: a full-section fill keeps the TE10 profile, so the transmission-line model with wave impedance omega mu / beta is exact"],
                          lambda f: math.degrees(_te10(f, 1.0, a)[0].real * (length - (z1 - z0)) + _te10(f, eps, a)[0].real * (z1 - z0)), tan_d == 0)


def case_coax_bead():
    a, b, eps_r, length, z0, z1 = 1.0, 2.3, 2.1, 60.0, 25.0, 35.0
    zc = ETA0 / (2 * math.pi) * math.log(b / a)
    def make(f):
        k0 = k_per_mm_from_ghz(f)
        closed = _slab_s(zc, zc / math.sqrt(eps_r), k0, k0 * math.sqrt(eps_r), z1 - z0, z0, length - z1)
        abcd = _abcd_s([(zc, k0, z0), (zc / math.sqrt(eps_r), k0 * math.sqrt(eps_r), z1 - z0), (zc, k0, length - z1)], zc)
        return closed, abcd
    case = _two_port_case("D03-coax-bead", "Air coax a 1.0 / b 2.3 mm with an eps_r 2.1 bead filling z 25..35 mm, TEM ports at 0 and 60 mm",
                          {"guide": {"shape": "coax", "inner_radius_mm": a, "outer_radius_mm": b, "length_mm": length},
                           "regions": [{"z_mm": [z0, z1], "radial_mm": [a, b], "eps_r": eps_r}],
                           "ports": "TEM wave ports (or coax lumped ports de-embedded to the planes), reference planes at z = 0 and 60 mm, Z_ref = line Z0"}, make,
                          ["Pozar 4th ed. sec. 2.2 (coax TEM); full-section fill couples TEM only to TEM"],
                          lambda f: math.degrees(k_per_mm_from_ghz(f) * (length - (z1 - z0) + math.sqrt(eps_r) * (z1 - z0))), True)
    return case


def _mie_scipy(x, m):
    nmax = int(x + 4 * x ** (1 / 3) + 6)
    n = np.arange(1, nmax + 1)
    psi = lambda n, z: z * special.spherical_jn(n, z)
    dpsi = lambda n, z: special.spherical_jn(n, z) + z * special.spherical_jn(n, z, derivative=True)
    xi = lambda n, z: z * (special.spherical_jn(n, z) + 1j * special.spherical_yn(n, z))
    dxi = lambda n, z: (special.spherical_jn(n, z) + 1j * special.spherical_yn(n, z)) + z * (special.spherical_jn(n, z, True) + 1j * special.spherical_yn(n, z, True))
    if m is None:  # PEC
        an = dpsi(n, x) / dxi(n, x)
        bn = psi(n, x) / xi(n, x)
    else:
        mx = m * x
        an = (m * psi(n, mx) * dpsi(n, x) - psi(n, x) * dpsi(n, mx)) / (m * psi(n, mx) * dxi(n, x) - xi(n, x) * dpsi(n, mx))
        bn = (psi(n, mx) * dpsi(n, x) - m * psi(n, x) * dpsi(n, mx)) / (psi(n, mx) * dxi(n, x) - m * xi(n, x) * dpsi(n, mx))
    qb = abs(np.sum((2 * n + 1) * (-1.0) ** n * (an - bn))) ** 2 / x ** 2
    qs = 2 / x ** 2 * np.sum((2 * n + 1) * (np.abs(an) ** 2 + np.abs(bn) ** 2))
    qe = 2 / x ** 2 * np.sum((2 * n + 1) * (an + bn).real)
    assert abs(qe - qs) < 1e-10 * qs, (x, m, qe, qs)  # optical theorem: lossless sphere, extinction = scattering
    return qb, qs


def _mie_mp(x, m):
    x = mp.mpf(x)
    nmax = int(x + 4 * x ** (mp.mpf(1) / 3) + 12)
    jn = lambda n, z: mp.sqrt(mp.pi / (2 * z)) * mp.besselj(n + mp.mpf(1) / 2, z)
    yn = lambda n, z: mp.sqrt(mp.pi / (2 * z)) * mp.bessely(n + mp.mpf(1) / 2, z)
    psi = lambda n, z: z * jn(n, z)
    xi = lambda n, z: z * (jn(n, z) + 1j * yn(n, z))
    d = lambda f, n, z: mp.diff(lambda t: f(n, t), z)
    sb, ss = 0, 0
    for n in range(1, nmax + 1):
        if m is None:
            an = d(psi, n, x) / d(xi, n, x)
            bn = psi(n, x) / xi(n, x)
        else:
            mx = m * x
            an = (m * psi(n, mx) * d(psi, n, x) - psi(n, x) * d(psi, n, mx)) / (m * psi(n, mx) * d(xi, n, x) - xi(n, x) * d(psi, n, mx))
            bn = (psi(n, mx) * d(psi, n, x) - m * psi(n, x) * d(psi, n, mx)) / (psi(n, mx) * d(xi, n, x) - m * xi(n, x) * d(psi, n, mx))
        sb += (2 * n + 1) * (-1) ** n * (an - bn)
        ss += (2 * n + 1) * (abs(an) ** 2 + abs(bn) ** 2)
    return float(abs(sb) ** 2 / x ** 2), float(2 * ss / x ** 2)


def case_mie():
    radius = 10.0
    rows = []
    for label, m in (("PEC", None), ("eps_r 4", 2.0)):
        for ka in ([0.5, 1.0, 2.0, 3.0] if m is None else [0.5, 1.0, 2.0]):
            qb, qs = _mie_scipy(ka, m)
            qb2, qs2 = _mie_mp(ka, m)
            f = ka / radius * 1e3 * C0 / (2 * math.pi) / 1e9
            rows.append({"sphere": label, "ka": ka, "f_GHz": f,
                         "sigma_back_over_pi_a2": twice(f"{label} back {ka}", qb, qb2, 1e-9, "mpmath Mie series"),
                         "sigma_total_over_pi_a2": twice(f"{label} sca {ka}", qs, qs2, 1e-9, "mpmath Mie series")})
    return {"id": "D04-mie-sphere", "stage": "driven3d", "kind": "exact",
            "title": "Plane wave on a sphere of radius 10 mm (PEC, and lossless eps_r 4): backscatter and total scattering cross sections",
            "problem": {"scatterer": {"shape": "sphere", "radius_mm": radius}, "excitation": "x-polarized plane wave along +z", "boundary": "absorbing (PML/ABC) far enough out"},
            "quantities": [{"name": "rcs", "kind": "sweep", "rows": rows, "units": "1 (sigma / (pi a^2))"}],
            "requires": "plane-wave (scattered or total-field) excitation and far-field transform",
            "band": "scattering_exact",
            "sources": ["Bohren and Huffman, Absorption and Scattering of Light by Small Particles (1983), ch. 4 (a_n, b_n, Q_sca, Q_b)",
                        "Balanis, Advanced Engineering Electromagnetics, 2nd ed., sec. 11.8 (PEC sphere RCS)"]}


def _check_mms_norms():
    from scipy import integrate
    e2 = integrate.dblquad(lambda y, x: math.sin(math.pi * y) ** 2 + math.sin(math.pi * x) ** 2, 0, 1, 0, 1)[0]
    c2 = integrate.dblquad(lambda y, x: (math.pi * math.cos(math.pi * x) - math.pi * math.cos(math.pi * y)) ** 2, 0, 1, 0, 1)[0]
    e3 = integrate.tplquad(lambda z, y, x: (math.sin(math.pi * y) * math.sin(math.pi * z)) ** 2 + (math.sin(math.pi * z) * math.sin(math.pi * x)) ** 2
                           + (math.sin(math.pi * x) * math.sin(math.pi * y)) ** 2, 0, 1, 0, 1, 0, 1)[0]
    assert abs(e2 - 1) < 1e-10 and abs(c2 - math.pi ** 2) < 1e-9 and abs(e3 - 0.75) < 1e-10, (e2, c2, e3)


def case_manufactured():
    """Specification, not a frozen number: the field, the source and the expected rates."""
    _check_mms_norms()
    return {
        "id": "X01-manufactured-solutions",
        "stage": "any",
        "kind": "manufactured",
        "title": "Manufactured solutions for curl curl E - k^2 E = f with PEC walls: 2D and 3D, expected convergence orders",
        "problem": {
            "2d": {"domain_mm": [[0, 1], [0, 1]], "E_exact": "(sin(pi y), sin(pi x))", "curl_curl_E": "pi^2 E", "k2_per_mm2": 1.0,
                   "f": "(pi^2 - 1) E_exact", "boundary": "n x E = 0 holds exactly on all four walls",
                   "norms_exact": {"L2_E_squared": 1.0, "L2_curlE_squared": math.pi ** 2}},
            "3d": {"domain_mm": [[0, 1], [0, 1], [0, 1]], "E_exact": "(sin(pi y) sin(pi z), sin(pi z) sin(pi x), sin(pi x) sin(pi y))",
                   "div_E": 0, "curl_curl_E": "2 pi^2 E", "k2_per_mm2": 1.0, "f": "(2 pi^2 - 1) E_exact", "boundary": "n x E = 0 holds exactly on all six faces",
                   "norms_exact": {"L2_E_squared": 0.75}},
        },
        "quantities": [
            {"name": "order_L2_E", "expected_lowest_order_nedelec": 1.0, "expected_second_order_nedelec": 2.0, "note": "second order = Nedelec first kind, degree 2 (second kind degree 1 has curl rate 1)"},
            {"name": "order_L2_curlE", "expected_lowest_order_nedelec": 1.0, "expected_second_order_nedelec": 2.0, "note": "second order = Nedelec first kind, degree 2 (second kind degree 1 has curl rate 1)"},
            {"name": "patch_test", "expected": "Unit cube [0, 1]^3 mm, natural boundary (no PEC walls), k^2 = 1 mm^-2 (not an eigenvalue: the natural-BC spectrum is 0 and pi^2 (m^2 + n^2 + p^2) >= pi^2), source f = -(1, 2, 3); the constant field E = (1, 2, 3) must be reproduced on any tetrahedral mesh to round-off (relative L2 error < 1e-10)."},
        ],
        "band": "convergence_order",
        "sources": ["Monk, Finite Element Methods for Maxwell's Equations (2003), Thm. 5.41 / ch. 6 (Nedelec interpolation and Galerkin error rates)",
                    "Roache, 'Code verification by the method of manufactured solutions', J. Fluids Eng. 124(1), 2002"],
    }


def all_cases():
    return [case_wr90_empty(), case_wr90_slab(), case_wr90_slab(2.56, 0.01, "D02b-wr90-lossy-slab"), case_coax_bead(), case_mie(), case_manufactured()]


if __name__ == "__main__":
    for c in all_cases():
        print(c["id"])
        for q in c["quantities"]:
            for r in q.get("rows", [])[:3]:
                print("  ", {k: (v["value"] if isinstance(v, dict) else v) for k, v in r.items()})
