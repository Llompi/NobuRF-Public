"""2D cross-section references (FEM stage 1: port-mode solver).

Each function returns one case dict. Geometry in mm, frequency in GHz.
"""
from __future__ import annotations

import math

import mpmath as mp
import numpy as np
from scipy import optimize, special, sparse
from scipy.sparse import linalg as splinalg

from laplace_microstrip import skfem_stripline_z0
from common import C0, ETA0, MU0, ghz_from_k_per_mm, k_per_mm_from_ghz, surface_resistance, twice

mp.mp.dps = 30


def rect_cutoffs(a_mm: float, b_mm: float, count: int) -> list[tuple[str, float]]:
    modes = []
    for m in range(0, 12):
        for n in range(0, 12):
            if m == 0 and n == 0:
                continue
            fc = C0 / 2 * math.sqrt((m / (a_mm * 1e-3)) ** 2 + (n / (b_mm * 1e-3)) ** 2) / 1e9
            modes.append((f"TE{m}{n}", fc))
            if m >= 1 and n >= 1:
                modes.append((f"TM{m}{n}", fc))
    modes.sort(key=lambda t: (t[1], t[0]))
    return modes[:count]


def case_wr90_empty() -> dict:
    a, b = 22.86, 10.16
    modes = rect_cutoffs(a, b, 8)
    values = []
    for label, fc in modes:
        m, n = int(label[2]), int(label[3])
        # Second means: mpmath at 30 digits from the wavenumber form kc^2 = (m pi/a)^2 + (n pi/b)^2.
        kc = mp.sqrt((m * mp.pi / a) ** 2 + (n * mp.pi / b) ** 2)
        alt = float(kc * 1e3 * C0 / (2 * mp.pi) / 1e9)
        values.append({"label": label, **twice(label, fc, alt, 1e-12, "mpmath 30-digit kc")})
    f = 10.0
    k0 = k_per_mm_from_ghz(f)
    beta = math.sqrt(k0 ** 2 - (math.pi / a) ** 2)
    beta_alt = float(mp.sqrt((2 * mp.pi * f * 1e9 / C0 / 1e3) ** 2 - (mp.pi / a) ** 2))
    return {
        "id": "M01-wr90-empty",
        "stage": "modes2d",
        "kind": "exact",
        "title": "Empty WR-90: first eight cutoffs and TE10 beta at 10 GHz",
        "problem": {
            "cross_section": {"shape": "rectangle", "a_mm": a, "b_mm": b},
            "walls": "PEC", "fill": {"eps_r": 1.0, "mu_r": 1.0},
        },
        "quantities": [
            {"name": "cutoff_spectrum_GHz", "kind": "spectrum", "units": "GHz", "values": values,
             "note": "Degenerate TE/TM pairs listed twice; a solver must return both."},
            {"name": "beta_TE10_at_10GHz", "units": "rad/mm", "f_GHz": f, **twice("beta", beta, beta_alt, 1e-12, "mpmath 30-digit")},
        ],
        "complete_below": {"f_GHz": (values[-1]["value"] + rect_cutoffs(a, b, 9)[8][1]) / 2, "count": len(values),
                           "note": "Halfway between the last listed cutoff and the next one; any extra mode below it is spurious."},
        "spurious_check": True,
        "band": "straight_exact",
        "sources": ["Pozar, Microwave Engineering, 4th ed., sec. 3.3 (rectangular waveguide TE/TM cutoff)", "WR-90 inner size 22.86 x 10.16 mm (EIA standard)"],
    }


def case_circular() -> dict:
    r = 10.0
    entries = []
    for n in range(0, 6):
        for k, (xp, x) in enumerate(zip(special.jnp_zeros(n, 4), special.jn_zeros(n, 4)), start=1):
            deg = 1 if n == 0 else 2
            xp_alt = float(mp.besseljzero(n, k, derivative=1)) if not (n == 0) else float(mp.besseljzero(1, k))
            # J0' = -J1, so TE0m roots are J1 zeros; scipy's jnp_zeros(0, k) already skips x = 0.
            x_alt = float(mp.besseljzero(n, k))
            entries.append((f"TE{n}{k}", xp, xp_alt, deg))
            entries.append((f"TM{n}{k}", x, x_alt, deg))
    entries.sort(key=lambda e: e[1])
    values = []
    for label, x, x_alt, deg in entries:
        fc = ghz_from_k_per_mm(x / r)
        fc_alt = ghz_from_k_per_mm(x_alt / r)
        for _ in range(deg):
            values.append({"label": label, **twice(label, fc, fc_alt, 1e-10, "mpmath besseljzero")})
        if len(values) >= 10:
            break
    next_cutoff = sorted(ghz_from_k_per_mm(e[1] / r) for e in entries)
    next_cutoff = min(f for f in next_cutoff if f > values[9]["value"] * (1 + 1e-9))
    values = values[:10]
    return {
        "id": "M02-circular-empty",
        "stage": "modes2d",
        "kind": "exact",
        "title": "Empty circular guide, radius 10 mm: first ten cutoffs (curved wall)",
        "problem": {"cross_section": {"shape": "circle", "radius_mm": r}, "walls": "PEC", "fill": {"eps_r": 1.0}},
        "quantities": [{"name": "cutoff_spectrum_GHz", "kind": "spectrum", "units": "GHz", "values": values,
                        "note": "n >= 1 modes are doubly degenerate (cos and sin); TE01 and TM11 share x = 3.8317."}],
        "complete_below": {"f_GHz": (values[-1]["value"] + next_cutoff) / 2, "count": len(values)},
        "spurious_check": True,
        "band": "curved_exact",
        "sources": ["Pozar 4th ed. sec. 3.4, Tables 3.3 and 3.4 (Bessel zeros p_nm, p'_nm)", "Abramowitz and Stegun, Table 9.5"],
    }


def coax_te11_root(c: float) -> float:
    """Smallest x = kc*a with J1'(x)Y1'(cx) - J1'(cx)Y1'(x) = 0, c = b/a."""
    f = lambda x: special.jvp(1, x) * special.yvp(1, c * x) - special.jvp(1, c * x) * special.yvp(1, x)
    guess = 2 / (1 + c)
    xs = np.linspace(0.3 * guess, 2.0 * guess, 4000)
    vals = f(xs)
    idx = np.where(np.sign(vals[:-1]) != np.sign(vals[1:]))[0][0]
    return optimize.brentq(f, xs[idx], xs[idx + 1], xtol=1e-15)


def coax_te11_root_mp(c: float, guess: float) -> float:
    f = lambda x: mp.diff(lambda t: mp.besselj(1, t), x) * mp.diff(lambda t: mp.bessely(1, t), c * x) \
        - mp.diff(lambda t: mp.besselj(1, t), c * x) * mp.diff(lambda t: mp.bessely(1, t), x)
    return float(mp.findroot(f, guess))


def case_coax() -> dict:
    a, b, eps_r, tan_d = 1.0, 2.3, 2.1, 2e-4
    z0 = ETA0 / (2 * math.pi * math.sqrt(eps_r)) * math.log(b / a)
    # Second means: capacitance per length from the numerically integrated field energy of V = 1 (scipy quad).
    from scipy import integrate
    eps = eps_r / (ETA0 * C0)
    e_r = lambda rho: 1 / (rho * math.log(b / a))
    cap = integrate.quad(lambda rho: eps * e_r(rho) ** 2 * 2 * math.pi * rho, a, b, epsabs=1e-30, epsrel=1e-14)[0]  # = C V^2, lengths cancel
    z0_alt = math.sqrt(eps_r) / (C0 * cap)
    x = coax_te11_root(b / a)
    x_alt = coax_te11_root_mp(b / a, x)
    fc = ghz_from_k_per_mm(x / a / math.sqrt(eps_r))
    fc_alt = ghz_from_k_per_mm(x_alt / a / math.sqrt(eps_r))
    f = 10.0
    k0 = k_per_mm_from_ghz(f)
    # Homogeneous lossy fill: gamma = j k0 sqrt(eps_r (1 - j tan_d)) exactly for TEM.
    gamma = 1j * k0 * np.sqrt(eps_r * (1 - 1j * tan_d))
    alpha_d = gamma.real * 1e3  # Np/m
    alpha_d_small = k0 * 1e3 * math.sqrt(eps_r) * tan_d / 2  # first-order form (alpha_d = k tan_d / 2, Pozar 4th ed. sec. 2.7)
    rs = surface_resistance(f * 1e9)
    eta = ETA0 / math.sqrt(eps_r)
    alpha_c = rs / (2 * eta * math.log(b / a)) * (1 / (a * 1e-3) + 1 / (b * 1e-3))
    # Second means for alpha_c: P_loss / (2 P) with numerically integrated surface current on both conductors.
    i0 = 1.0
    hphi = lambda rho_m: i0 / (2 * math.pi * rho_m)
    from scipy import integrate as _int
    ring = lambda rho_m: _int.quad(lambda phi: hphi(rho_m) ** 2 * rho_m, 0, 2 * math.pi, epsrel=1e-14)[0]
    p_loss = rs / 2 * (ring(a * 1e-3) + ring(b * 1e-3))
    # Power flow from the numerically integrated Poynting vector E_rho H_phi over the cross-section.
    p_flow = 0.5 * _int.quad(lambda rho: (eta * hphi(rho)) * hphi(rho) * 2 * math.pi * rho, a * 1e-3, b * 1e-3, epsrel=1e-14)[0]
    alpha_c_alt = p_loss / (2 * p_flow)
    return {
        "id": "M03-coax-ptfe",
        "stage": "modes2d",
        "kind": "exact",
        "title": "Coax a 1.0 / b 2.3 mm, eps_r 2.1, tan_d 2e-4: Z0, eps_eff, TE11 cutoff, losses at 10 GHz",
        "problem": {"cross_section": {"shape": "coax", "inner_radius_mm": a, "outer_radius_mm": b},
                    "walls": "PEC (lossless) for Z0/eps_eff/cutoff; copper sigma 5.8e7 S/m for alpha_c",
                    "fill": {"eps_r": eps_r, "tan_delta": tan_d}},
        "quantities": [
            {"name": "Z0_ohm", "units": "ohm", **twice("Z0", z0, z0_alt, 1e-12, "field-energy capacitance by numerical quadrature")},
            {"name": "eps_eff", "units": "1", **twice("eps_eff", eps_r, eps_r, 0, "homogeneous fill: exactly eps_r"), "band_override": "homogeneous_eps_eff"},
            {"name": "fc_TE11_GHz", "units": "GHz", **twice("TE11", fc, fc_alt, 1e-9, "mpmath findroot on Bessel cross product")},
            {"name": "alpha_d_Np_per_m_at_10GHz", "units": "Np/m", "f_GHz": f, **twice("alpha_d", alpha_d, alpha_d_small, 1e-4, "first-order k tan_d / 2")},
            {"name": "alpha_c_Np_per_m_at_10GHz", "units": "Np/m", "f_GHz": f, **twice("alpha_c", alpha_c, alpha_c_alt, 1e-12, "numerical wall-loss and Poynting quadratures"), "band_override": "loss"},
        ],
        "band": "curved_exact",
        "sources": ["Pozar 4th ed. sec. 2.2 and 2.7 (coax Z0; alpha_c = Rs/(2 eta ln(b/a)) (1/a + 1/b)) and sec. 3.5 (coax TE11 from the Bessel cross product)",
                    "Marcuvitz, Waveguide Handbook (1951), sec. 2.4 (coaxial higher modes)"],
    }


def _slab_dispersion(k0: float, beta: float, a: float, t: float, eps_r: float) -> float:
    """Pole-free TE_m0 dispersion for a slab eps_r in 0<x<t, air in t<x<a (Pozar sec. 3.3 partially loaded guide).

    kd cos(kd t) sin(ka L)/ka + sin(kd t) cos(ka L) = 0, L = a - t, with sin(ka L)/ka and cos(ka L)
    written as even power series in ka so that ka^2 < 0 (evanescent air) needs no branch.
    """
    kd = math.sqrt(eps_r * k0 * k0 - beta * beta)
    ka2 = k0 * k0 - beta * beta
    big_l = a - t
    if ka2 >= 0:
        ka = math.sqrt(ka2)
        s = big_l if ka == 0 else math.sin(ka * big_l) / ka
        c = math.cos(ka * big_l)
    else:
        kk = math.sqrt(-ka2)
        s = math.sinh(kk * big_l) / kk
        c = math.cosh(kk * big_l)
    return kd * math.cos(kd * t) * s + math.sin(kd * t) * c


def slab_roots(k0: float, a: float, t: float, eps_r: float) -> list[float]:
    hi = k0 * math.sqrt(eps_r) * (1 - 1e-12)
    grid = np.linspace(0, hi, 200001)
    vals = np.array([_slab_dispersion(k0, bb, a, t, eps_r) for bb in grid])
    roots = []
    for i in np.where(np.sign(vals[:-1]) * np.sign(vals[1:]) < 0)[0]:
        roots.append(optimize.brentq(lambda bb: _slab_dispersion(k0, bb, a, t, eps_r), grid[i], grid[i + 1], xtol=1e-15))
    return sorted(roots, reverse=True)


def slab_fd_betas(k0: float, a: float, t: float, eps_r: float, n_cells: int) -> np.ndarray:
    """Second means: -Ey'' - eps(x) k0^2 Ey = -beta^2 Ey, Ey(0)=Ey(a)=0, central differences, interface on a node.

    Node at the interface takes the average eps (second order for a step in eps with continuous Ey, Ey').
    """
    h = a / n_cells
    x = np.linspace(0, a, n_cells + 1)[1:-1]
    eps = np.where(x < t - 1e-12, eps_r, 1.0)
    eps[np.abs(x - t) < 1e-9] = (eps_r + 1) / 2
    n = len(x)
    main = 2 / h ** 2 - eps * k0 ** 2
    off = -np.ones(n - 1) / h ** 2
    lap = sparse.diags([off, main, off], [-1, 0, 1]).toarray()
    w = np.linalg.eigvalsh(lap)
    beta2 = -w[w < 0]
    return np.sort(np.sqrt(beta2))[::-1]


def slab_fd_richardson(k0, a, t, eps_r, count):
    levels = [1200, 2400, 4800]
    seqs = [slab_fd_betas(k0, a, t, eps_r, n)[:count] for n in levels]
    # Second-order Richardson on the finest pair.
    return (4 * seqs[2] - seqs[1]) / 3


def case_slab_guide() -> dict:
    a, b, t, eps_r, f = 22.86, 5.08, 7.62, 2.25, 15.0
    k0 = k_per_mm_from_ghz(f)
    bound = C0 / (2 * b * 1e-3 * math.sqrt(eps_r)) / 1e9
    assert f < bound
    roots = slab_roots(k0, a, t, eps_r)
    fd = slab_fd_richardson(k0, a, t, eps_r, len(roots))
    values = [{"label": f"TE{m + 1}0", **twice(f"TE{m + 1}0", r, float(fd[m]), 2e-6, "1D finite-difference eigen, Richardson 1200/2400/4800 cells")}
              for m, r in enumerate(roots)]
    # Cutoffs (beta = 0): k0 from the same dispersion with beta = 0, scanning k0.
    def at_cutoff(kk):
        return _slab_dispersion(kk, 0.0, a, t, eps_r)
    kmax = k_per_mm_from_ghz(bound)
    ks = np.linspace(1e-6, kmax, 200001)
    vs = np.array([at_cutoff(k) for k in ks])
    cut = [optimize.brentq(at_cutoff, ks[i], ks[i + 1], xtol=1e-15) for i in np.where(np.sign(vs[:-1]) * np.sign(vs[1:]) < 0)[0]]
    cut_values = []
    for m, kc in enumerate(cut):
        # Second means: FD transverse eigen at beta=0 is a generalized problem -Ey'' = k0^2 eps Ey.
        n_cells = 4800
        h = a / n_cells
        x = np.linspace(0, a, n_cells + 1)[1:-1]
        eps = np.where(x < t - 1e-12, eps_r, 1.0)
        eps[np.abs(x - t) < 1e-9] = (eps_r + 1) / 2
        lap = sparse.diags([-np.ones(len(x) - 1), 2 * np.ones(len(x)), -np.ones(len(x) - 1)], [-1, 0, 1]) / h ** 2
        w = splinalg.eigsh(lap.tocsc(), k=m + 3, M=sparse.diags(eps).tocsc(), sigma=0, which="LM", return_eigenvectors=False)
        k_fd = math.sqrt(sorted(w)[m])
        cut_values.append({"label": f"TE{m + 1}0", **twice(f"cut TE{m + 1}0", ghz_from_k_per_mm(kc), ghz_from_k_per_mm(k_fd), 2e-6, "1D finite-difference generalized eigen, 4800 cells")})
    return {
        "id": "M04-slab-loaded-guide",
        "stage": "modes2d",
        "kind": "exact",
        "title": "Half-height WR-90 (22.86 x 5.08 mm) with a full-height eps_r 2.25 slab, 0 < x < 7.62 mm: all modes at 15 GHz and all cutoffs below 19.67 GHz",
        "problem": {"cross_section": {"shape": "rectangle", "a_mm": a, "b_mm": b,
                                      "regions": [{"x_mm": [0, t], "y_mm": [0, b], "eps_r": eps_r}]},
                    "walls": "PEC", "fill": {"eps_r": 1.0}},
        "quantities": [
            {"name": "beta_spectrum_at_15GHz", "kind": "spectrum", "units": "rad/mm", "f_GHz": f, "values": values,
             "order": "descending beta",
             "note": "Every propagating mode at 15 GHz. Modes with y variation cannot propagate below c/(2 b sqrt(eps_r_max)) = 19.67 GHz."},
            {"name": "cutoff_spectrum_GHz", "kind": "spectrum", "units": "GHz", "values": cut_values},
        ],
        "complete_below": {"f_GHz": bound, "count": len(cut_values),
                           "proof": "The guide is uniform in y, so modes separate into TE_m0 (Ey only) and LSE/LSM-to-x modes with ky = n pi / b, n >= 1. "
                                    "The Rayleigh quotient of the x problem gives k0^2 eps_r_max >= (n pi / b)^2 for those, so below 19.67 GHz only TE_m0 exist, and the scan finds all of them."},
        "band": "straight_exact",
        "spurious_check": True,
        "sources": ["Pozar 4th ed. sec. 3.3, 'TE_m0 modes of a partially loaded waveguide' (transverse resonance)",
                    "Lee, Sun and Cendes, 'Full-wave analysis of dielectric waveguides using tangential vector finite elements', IEEE T-MTT 39(8), 1991 (inhomogeneous guide as the spurious-mode test)"],
    }


def stripline_z0(w: float, b: float, eps_r: float) -> tuple[float, float]:
    k = 1 / math.cosh(math.pi * w / (2 * b))
    kp = math.tanh(math.pi * w / (2 * b))
    z = ETA0 / (4 * math.sqrt(eps_r)) * special.ellipk(k * k) / special.ellipk(kp * kp)
    kk = mp.sech(mp.pi * w / (2 * b))
    kkp = mp.tanh(mp.pi * w / (2 * b))
    z_alt = float(ETA0 / (4 * mp.sqrt(eps_r)) * mp.ellipk(kk ** 2) / mp.ellipk(kkp ** 2))
    return z, z_alt


def coupled_stripline(w, s, b, eps_r):
    ke = math.tanh(math.pi * w / (2 * b)) * math.tanh(math.pi * (w + s) / (2 * b))
    ko = math.tanh(math.pi * w / (2 * b)) / math.tanh(math.pi * (w + s) / (2 * b))
    def z(kv):
        kvp = math.sqrt(1 - kv * kv)
        return ETA0 / (4 * math.sqrt(eps_r)) * special.ellipk(kvp * kvp) / special.ellipk(kv * kv)
    def z_mp(kv):
        kv = mp.mpf(kv)
        return float(ETA0 / (4 * mp.sqrt(eps_r)) * mp.ellipk(1 - kv ** 2) / mp.ellipk(kv ** 2))
    return (z(ke), z_mp(ke)), (z(ko), z_mp(ko))


def _agm_ellipk(m: float) -> float:
    """Third means for K(m): arithmetic-geometric mean, K = pi / (2 AGM(1, sqrt(1-m)))."""
    a, g = 1.0, math.sqrt(1 - m)
    for _ in range(60):
        a, g = (a + g) / 2, math.sqrt(a * g)
    return math.pi / (2 * a)


def case_stripline() -> dict:
    b, eps_r = 3.16, 2.2
    w = 2.60  # near 50 ohm for b = 3.16 mm, eps_r 2.2 (zero thickness)
    z, z_alt = stripline_z0(w, b, eps_r)
    assert abs(z - z_alt) < 1e-10 * z  # mpmath re-evaluation of the same formula
    k = 1 / math.cosh(math.pi * w / (2 * b)); kp = math.tanh(math.pi * w / (2 * b))
    z_agm = ETA0 / (4 * math.sqrt(eps_r)) * _agm_ellipk(k * k) / _agm_ellipk(kp * kp)
    assert abs(z_agm - z) / z < 1e-12
    w2 = 0.70
    zz, zz_alt = stripline_z0(w2, b, eps_r)
    return {
        "id": "M05-stripline-cohn",
        "stage": "modes2d",
        "kind": "exact",
        "title": "Centered zero-thickness stripline, b 3.16 mm, eps_r 2.2: Z0 for W 2.60 and 0.70 mm",
        "problem": {"cross_section": {"shape": "stripline", "ground_spacing_b_mm": b, "strip_thickness_mm": 0,
                                      "strip_widths_mm": [w, w2], "side_walls": "PEC at x = +-5 b or farther (side-wall effect below 1e-5 relative)"},
                    "fill": {"eps_r": eps_r}, "frequency_GHz": 1.0},
        "quantities": [
            {"name": "Z0_ohm_W2.60", "units": "ohm", **twice("Z0 W2.60", z, skfem_stripline_z0([(0.0, w)], [1.0], b, eps_r), 2e-5, "scikit-fem P2 Laplace in a PEC box, side walls at +-5 b, edge-graded, Richardson")},
            {"name": "Z0_ohm_W0.70", "units": "ohm", **twice("Z0 W0.70", zz, skfem_stripline_z0([(0.0, w2)], [1.0], b, eps_r), 2e-5, "scikit-fem P2 Laplace in a PEC box, side walls at +-5 b, edge-graded, Richardson")},
            {"name": "eps_eff", "units": "1", "value": eps_r, "cross_check": {"method": "homogeneous TEM: exactly eps_r", "value": eps_r, "rel_diff": 0.0}, "band_override": "homogeneous_eps_eff"},
        ],
        "band": "edge_singular_exact",
        "sources": ["S. B. Cohn, 'Characteristic impedance of the shielded-strip transmission line', IRE Trans. MTT 2(2), 1954, pp. 52-57 (exact conformal map, zero thickness): Z0 = eta0 / (4 sqrt(eps_r)) K(k)/K(k'); textbooks round eta0/4 to 30 pi, which is 6.9e-4 high",
                    "Pozar 4th ed. sec. 3.7 (stripline)"],
    }


def case_coupled_stripline() -> dict:
    b, eps_r, w, s = 3.16, 2.2, 1.50, 0.50
    (ze, ze_alt), (zo, zo_alt) = coupled_stripline(w, s, b, eps_r)
    assert abs(ze - ze_alt) < 1e-10 * ze and abs(zo - zo_alt) < 1e-10 * zo  # mpmath re-evaluation of the same formula
    pair = [(-(w + s) / 2, w), ((w + s) / 2, w)]
    return {
        "id": "M06-coupled-stripline-cohn",
        "stage": "modes2d",
        "kind": "exact",
        "title": "Edge-coupled zero-thickness stripline, b 3.16, W 1.50, S 0.50 mm, eps_r 2.2: Z0e and Z0o",
        "problem": {"cross_section": {"shape": "coupled_stripline", "ground_spacing_b_mm": b, "strip_width_mm": w, "gap_mm": s,
                                      "strip_thickness_mm": 0, "strip_y": "midway between the grounds, y = b/2",
                                      "side_walls": "PEC at x = +-5 b or farther from the pair's center line"},
                    "fill": {"eps_r": eps_r}, "frequency_GHz": 1.0},
        "quantities": [
            {"name": "Z0e_ohm", "units": "ohm", **twice("Z0e", ze, skfem_stripline_z0(pair, [1.0, 1.0], b, eps_r), 2e-5, "scikit-fem P2 Laplace, both strips at +1 V")},
            {"name": "Z0o_ohm", "units": "ohm", **twice("Z0o", zo, skfem_stripline_z0(pair, [1.0, -1.0], b, eps_r), 2e-5, "scikit-fem P2 Laplace, strips at +1 / -1 V")},
        ],
        "band": "edge_singular_exact",
        "sources": ["S. B. Cohn, 'Shielded coupled-strip transmission line', IRE Trans. MTT 3(5), 1955, pp. 29-38 (k_e = tanh(pi W/2b) tanh(pi (W+S)/2b), k_o = tanh(pi W/2b) coth(pi (W+S)/2b))",
                    "Pozar 4th ed. sec. 7.6 (coupled line theory)"],
    }


def case_wr90_lossy_filled() -> dict:
    a, b, eps_r, tan_d, f = 22.86, 10.16, 2.56, 1e-3, 10.0
    k0 = k_per_mm_from_ghz(f)
    kc = math.pi / a
    gamma = np.sqrt(kc ** 2 - k0 ** 2 * eps_r * (1 - 1j * tan_d) + 0j)
    # Second means: perturbation alpha_d = k^2 tan_d / (2 beta) (Pozar eq. 3.29) and beta from the lossless guide.
    beta0 = math.sqrt(k0 ** 2 * eps_r - kc ** 2)
    alpha_pert = k0 ** 2 * eps_r * tan_d / (2 * beta0)
    rs = surface_resistance(f * 1e9)
    k_m = k0 * 1e3 * math.sqrt(eps_r)
    beta_m = beta0 * 1e3
    eta = ETA0 / math.sqrt(eps_r)
    a_m, b_m = a * 1e-3, b * 1e-3
    alpha_c = rs / (a_m ** 3 * b_m * beta_m * k_m * eta) * (2 * b_m * math.pi ** 2 + a_m ** 3 * k_m ** 2)
    # Second means for alpha_c: numerical wall-loss integral of TE10 fields normalized to unit power.
    omega = 2 * math.pi * f * 1e9
    mu = MU0
    xs = np.linspace(0, a_m, 20001)
    # TE10 with A=1: Hz = cos(pi x/a), Hx = j beta a/pi sin(pi x/a), Ey = -j omega mu a/pi sin(pi x/a)
    hz = np.cos(np.pi * xs / a_m)
    hx = beta_m * a_m / math.pi * np.sin(np.pi * xs / a_m)
    p_flow = 0.5 * np.trapezoid((omega * mu * a_m / math.pi) * np.sin(np.pi * xs / a_m) * hx, xs) * b_m
    p_side = 2 * (rs / 2) * b_m * 1.0  # |Hz|^2 = 1 at x = 0 and x = a, over height b
    p_broad = 2 * (rs / 2) * np.trapezoid(hz ** 2 + hx ** 2, xs)
    alpha_c_alt = (p_side + p_broad) / (2 * p_flow)
    return {
        "id": "M07-wr90-lossy-fill",
        "stage": "modes2d",
        "kind": "exact",
        "title": "WR-90 filled with eps_r 2.56, tan_d 1e-3, copper walls: complex gamma, alpha_d, alpha_c at 10 GHz",
        "problem": {"cross_section": {"shape": "rectangle", "a_mm": a, "b_mm": b}, "walls": "PEC for gamma; copper 5.8e7 S/m for alpha_c",
                    "fill": {"eps_r": eps_r, "tan_delta": tan_d}, "frequency_GHz": f},
        "quantities": [
            {"name": "beta_TE10_rad_per_mm", "units": "rad/mm", **twice("beta", float(gamma.imag), beta0, 1e-6, "lossless beta (tan_d^2 term)")},
            {"name": "alpha_d_TE10_Np_per_m", "units": "Np/m", **twice("alpha_d", float(gamma.real) * 1e3, alpha_pert * 1e3, 1e-5, "perturbation k^2 tan_d/(2 beta)"), "band_override": "loss"},
            {"name": "alpha_c_TE10_Np_per_m", "units": "Np/m", **twice("alpha_c", alpha_c, float(alpha_c_alt), 1e-6, "numerical wall-loss integral"), "band_override": "loss"},
        ],
        "band": "straight_exact",
        "sources": ["Pozar 4th ed. sec. 3.3: gamma for a lossy fill (eq. 3.29 form for alpha_d) and eq. 3.96 for TE10 alpha_c"],
    }


def all_cases() -> list[dict]:
    return [case_wr90_empty(), case_circular(), case_coax(), case_slab_guide(), case_stripline(), case_coupled_stripline(), case_wr90_lossy_filled()]


if __name__ == "__main__":
    import json
    for c in all_cases():
        print(json.dumps(c, indent=1)[:1500])
