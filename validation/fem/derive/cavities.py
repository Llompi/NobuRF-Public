"""3D eigenmode references (FEM stage 3): closed cavities, exact spectra and Q."""
from __future__ import annotations

import math

import mpmath as mp
import numpy as np
from scipy import integrate, optimize, special

from common import C0, ETA0, MU0, ghz_from_k_per_mm, k_per_mm_from_ghz, surface_resistance, twice
from waveguides import _slab_dispersion

mp.mp.dps = 30


def _spectrum(entries, count):
    """Expand degeneracies, keep at least `count` modes, never split a degenerate group.

    Returns (values, bound): bound sits halfway to the next distinct frequency, so
    `complete_below` counts exactly the listed modes.
    """
    entries.sort(key=lambda e: (e[1], e[0]))
    out = []
    for label, f, f_alt, deg in entries:
        for _ in range(deg):
            out.append({"label": label, **twice(label, f, f_alt, 1e-10, "mpmath 30 digits")})
    keep = count
    while keep < len(out) and abs(out[keep]["value"] - out[keep - 1]["value"]) <= 1e-9 * out[keep - 1]["value"]:
        keep += 1
    if keep >= len(out):
        raise RuntimeError("enumerate more modes: the next distinct frequency is unknown")
    bound = (out[keep - 1]["value"] + out[keep]["value"]) / 2
    # The bound must sit at least two default bands (2 x 0.5 %) from the modes on either side,
    # so a correct solver at its default mesh cannot fail the completeness count.
    margin = min(bound / out[keep - 1]["value"] - 1, 1 - bound / out[keep]["value"])
    if margin < 1e-2:
        raise RuntimeError(f"completeness bound {bound} only {margin:.2%} from a mode: list more modes")
    return out[:keep], bound


def rect_cavity_entries(a, b, d, nmax=6):
    entries = []
    for m in range(nmax):
        for n in range(nmax):
            for p in range(nmax):
                f = C0 / 2 * math.sqrt((m / a) ** 2 + (n / b) ** 2 + (p / d) ** 2) * 1e3 / 1e9
                f_alt = float(mp.mpf(C0) / 2 * mp.sqrt((mp.mpf(m) / a) ** 2 + (mp.mpf(n) / b) ** 2 + (mp.mpf(p) / d) ** 2) * 1000 / 1e9)
                # TE_mnp (to z): p >= 1, (m, n) != (0, 0). TM_mnp: m, n >= 1, p >= 0.
                if p >= 1 and (m, n) != (0, 0):
                    entries.append((f"TE{m}{n}{p}", f, f_alt, 1))
                if m >= 1 and n >= 1:
                    entries.append((f"TM{m}{n}{p}", f, f_alt, 1))
    return entries


def case_rect_cavity() -> dict:
    a, b, d = 22.86, 10.16, 30.0
    values, bound = _spectrum(rect_cavity_entries(a, b, d), 12)
    return {
        "id": "E01-rect-cavity",
        "stage": "eigen3d",
        "kind": "exact",
        "title": "PEC rectangular cavity 22.86 x 10.16 x 30 mm (WR-90 section): lowest 12 resonances",
        "problem": {"cavity": {"shape": "box", "x_mm": a, "y_mm": b, "z_mm": d}, "walls": "PEC", "fill": {"eps_r": 1.0}},
        "quantities": [{"name": "resonance_spectrum_GHz", "kind": "spectrum", "units": "GHz", "values": values,
                        "note": "TE/TM labels relative to z; equal frequencies appear once per independent mode."}],
        "complete_below": {"f_GHz": bound, "count": len(values)},
        "null_space": "With lowest-order edge elements and PEC walls, the zero eigenvalue has multiplicity equal to the number of interior mesh vertices (discrete gradients). Report them separately; none may appear above 1e-6 of the first physical eigenvalue.",
        "band": "straight_exact",
        "spurious_check": True,
        "sources": ["Pozar 4th ed. sec. 6.3 (rectangular cavity resonant frequencies)", "Jin, The Finite Element Method in Electromagnetics, 3rd ed., ch. 8 (3D eigenproblems; null space of edge elements)"],
    }


def case_cube() -> dict:
    side = 100.0
    entries = []
    for m in range(5):
        for n in range(5):
            for p in range(5):
                nz = (m > 0) + (n > 0) + (p > 0)
                if nz < 2:
                    continue
                s = m * m + n * n + p * p
                f = C0 / (2 * side * 1e-3) * math.sqrt(s) / 1e9
                f_alt = float(mp.mpf(C0) / (2 * mp.mpf(side) / 1000) * mp.sqrt(s) / 1e9)
                entries.append((f"({m},{n},{p}) s={s}", f, f_alt, 2 if nz == 3 else 1))
    values, bound = _spectrum(entries, 24)
    return {
        "id": "E02-cube",
        "stage": "eigen3d",
        "kind": "exact",
        "title": "PEC cube, side 100 mm: lowest 24 resonances (high degeneracies: 3, 2, 6, 6, 3, 6 ...)",
        "problem": {"cavity": {"shape": "box", "x_mm": side, "y_mm": side, "z_mm": side}, "walls": "PEC", "fill": {"eps_r": 1.0}},
        "quantities": [{"name": "resonance_spectrum_GHz", "kind": "spectrum", "units": "GHz", "values": values,
                        "note": "k^2 side^2 / pi^2 = m^2 + n^2 + p^2 with at least two indices nonzero; two modes when all three are nonzero. A mesh that breaks the cube symmetry splits degenerate groups; grade by sorted position."}],
        "complete_below": {"f_GHz": bound, "count": len(values)},
        "band": "straight_exact",
        "spurious_check": True,
        "sources": ["Harrington, Time-Harmonic Electromagnetic Fields (1961), ch. 4 (rectangular cavity); same formula as E01"],
    }


def case_cylinder() -> dict:
    r, h = 10.0, 20.0
    entries = []
    for n in range(0, 5):
        xs = special.jn_zeros(n, 3)
        xps = special.jnp_zeros(n, 3)
        for k in range(3):
            x_alt = float(mp.besseljzero(n, k + 1))
            xp_alt = float(mp.besseljzero(n, k + 1, derivative=1)) if n > 0 else float(mp.besseljzero(1, k + 1))
            deg = 1 if n == 0 else 2
            for p in range(0, 4):
                kz = p * math.pi / h
                f = ghz_from_k_per_mm(math.hypot(xs[k] / r, kz))
                f_alt = ghz_from_k_per_mm(math.hypot(x_alt / r, kz))
                entries.append((f"TM{n}{k + 1}{p}", f, f_alt, deg))
                if p >= 1:
                    f = ghz_from_k_per_mm(math.hypot(xps[k] / r, kz))
                    f_alt = ghz_from_k_per_mm(math.hypot(xp_alt / r, kz))
                    entries.append((f"TE{n}{k + 1}{p}", f, f_alt, deg))
    values, bound = _spectrum(entries, 12)
    return {
        "id": "E03-cylinder-cavity",
        "stage": "eigen3d",
        "kind": "exact",
        "title": "PEC circular cylinder cavity, radius 10 mm, height 20 mm: lowest 12 resonances (curved wall)",
        "problem": {"cavity": {"shape": "cylinder", "radius_mm": r, "height_mm": h, "axis": "z"}, "walls": "PEC", "fill": {"eps_r": 1.0}},
        "quantities": [{"name": "resonance_spectrum_GHz", "kind": "spectrum", "units": "GHz", "values": values,
                        "note": "n >= 1 modes are doubly degenerate."}],
        "complete_below": {"f_GHz": bound, "count": len(values)},
        "band": "curved_exact",
        "spurious_check": True,
        "sources": ["Pozar 4th ed. sec. 6.4 (circular cavity, f = c/(2 pi) sqrt((p_nm/a)^2 + (l pi/d)^2))"],
    }


def _sph_roots(n, kind, count):
    """TE: j_n(x) = 0. TM: d/dx [x j_n(x)] = 0, i.e. j_n(x) + x j_n'(x) = 0."""
    if kind == "TE":
        f = lambda x: special.spherical_jn(n, x)
        g = lambda x: mp.sqrt(mp.pi / (2 * x)) * mp.besselj(n + mp.mpf(1) / 2, x)
    else:
        f = lambda x: special.spherical_jn(n, x) + x * special.spherical_jn(n, x, derivative=True)
        g = lambda x: mp.diff(lambda t: t * mp.sqrt(mp.pi / (2 * t)) * mp.besselj(n + mp.mpf(1) / 2, t), x)
    xs = np.linspace(0.5, 20, 40000)
    v = f(xs)
    roots = []
    for i in np.where(np.sign(v[:-1]) * np.sign(v[1:]) < 0)[0][:count]:
        x = optimize.brentq(f, xs[i], xs[i + 1], xtol=1e-15)
        roots.append((x, float(mp.findroot(g, x))))
    return roots


def case_sphere() -> dict:
    r = 10.0
    entries = []
    for n in range(1, 5):
        for kind in ("TM", "TE"):
            for k, (x, x_alt) in enumerate(_sph_roots(n, kind, 3), start=1):
                entries.append((f"{kind}{n}{k}", ghz_from_k_per_mm(x / r), ghz_from_k_per_mm(x_alt / r), 2 * n + 1))
    values, bound = _spectrum(entries, 35)
    return {
        "id": "E04-sphere-cavity",
        "stage": "eigen3d",
        "kind": "exact",
        "title": "PEC spherical cavity, radius 10 mm: lowest 35 resonances (doubly curved wall, (2n+1)-fold degeneracy)",
        "problem": {"cavity": {"shape": "sphere", "radius_mm": r}, "walls": "PEC", "fill": {"eps_r": 1.0}},
        "quantities": [{"name": "resonance_spectrum_GHz", "kind": "spectrum", "units": "GHz", "values": values,
                        "note": "TM_n1: x j_n(x) stationary (ka = 2.7437 for n = 1); TE_n1: j_n(ka) = 0 (4.4934 for n = 1). Each n has 2n + 1 modes."}],
        "complete_below": {"f_GHz": bound, "count": len(values)},
        "band": "curved_exact",
        "spurious_check": True,
        "sources": ["Harrington, Time-Harmonic Electromagnetic Fields (1961), ch. 6 (spherical cavity)",
                    "Dey and Mittra, 'A locally conformal FDTD algorithm for modeling 3D perfectly conducting objects', IEEE MGWL 7(9), 1997 (sphere cavity as the curved-PEC test)"],
    }


def case_slab_cavity() -> dict:
    a, b, d, t, eps_r = 22.86, 5.08, 30.0, 7.62, 2.25
    bound = C0 / (2 * b * 1e-3 * math.sqrt(eps_r)) / 1e9
    from scipy import sparse
    from scipy.sparse import linalg as splinalg
    entries = []
    kmax = k_per_mm_from_ghz(bound)
    for p in range(1, 20):
        beta = p * math.pi / d
        if beta / math.sqrt(eps_r) >= kmax:
            break
        fn = lambda k0: _slab_dispersion(k0, beta, a, t, eps_r)
        k_lo = beta / math.sqrt(eps_r) * (1 + 1e-12)
        ks = np.linspace(k_lo, kmax, 100001)
        vs = np.array([fn(k) for k in ks])
        roots = [optimize.brentq(fn, ks[i], ks[i + 1], xtol=1e-15) for i in np.where(np.sign(vs[:-1]) * np.sign(vs[1:]) < 0)[0]]
        # Second means: 1D FD generalized eigen  -Ey'' + beta^2 Ey = k0^2 eps(x) Ey, Richardson on 2400/4800 cells.
        fd_levels = []
        for n_cells in (2400, 4800):
            hh = a / n_cells
            x = np.linspace(0, a, n_cells + 1)[1:-1]
            eps = np.where(x < t - 1e-12, eps_r, 1.0)
            eps[np.abs(x - t) < 1e-9] = (eps_r + 1) / 2
            n = len(x)
            A = sparse.diags([-np.ones(n - 1), 2 * np.ones(n), -np.ones(n - 1)], [-1, 0, 1]) / hh ** 2 + beta ** 2 * sparse.identity(n)
            w = splinalg.eigsh(A.tocsc(), k=len(roots) + 2, M=sparse.diags(eps).tocsc(), sigma=0, which="LM", return_eigenvectors=False)
            fd_levels.append(np.sqrt(np.sort(w)[: len(roots)]))
        fd = (4 * fd_levels[1] - fd_levels[0]) / 3
        for m, (k0, kfd) in enumerate(zip(roots, fd), start=1):
            entries.append((f"TE{m}0{p}", ghz_from_k_per_mm(k0), ghz_from_k_per_mm(kfd), 1))
    entries.sort(key=lambda e: e[1])
    vals = []
    for label, f, f_alt, _ in entries:
        if f < bound:
            vals.append({"label": label, **twice(label, f, f_alt, 2e-6, "1D finite-difference generalized eigen, Richardson 2400/4800 cells")})
    return {
        "id": "E05-slab-loaded-cavity",
        "stage": "eigen3d",
        "kind": "exact",
        "title": "Cavity 22.86 x 5.08 x 30 mm with a full-height eps_r 2.25 slab (0 < x < 7.62 mm): every resonance below 19.67 GHz",
        "problem": {"cavity": {"shape": "box", "x_mm": a, "y_mm": b, "z_mm": d, "regions": [{"x_mm": [0, t], "y_mm": [0, b], "z_mm": [0, d], "eps_r": eps_r}]},
                    "walls": "PEC", "fill": {"eps_r": 1.0}},
        "quantities": [{"name": "resonance_spectrum_GHz", "kind": "spectrum", "units": "GHz", "values": vals}],
        "complete_below": {"f_GHz": bound, "count": len(vals),
                           "proof": "Uniform in y: modes with y variation have k0^2 eps_r_max >= (pi/b)^2 (Rayleigh quotient of the x problem), so below 19.67 GHz only TE_m0p (Ey only) exist; p >= 1 since Ey is tangential on the z walls."},
        "band": "straight_exact",
        "spurious_check": True,
        "sources": ["Pozar 4th ed. sec. 3.3 transverse resonance applied with beta = p pi / d (sec. 6.3)", "Jin, FEM in Electromagnetics, 3rd ed., ch. 8 (partially loaded cavity as the inhomogeneous eigen test)"],
    }


def rect_te101_q(a, b, d, f_hz, rs):
    """Pozar 4th ed. eq. 6.46 (TE10l with l = 1), lengths in m."""
    k = 2 * math.pi * f_hz / C0
    l = 1
    num = (k * a * d) ** 3 * b * ETA0
    den = 2 * math.pi ** 2 * rs * (2 * l ** 2 * a ** 3 * b + 2 * b * d ** 3 + l ** 2 * a ** 3 * d + a * d ** 3)
    return num / den


def rect_te101_q_numeric(a, b, d, f_hz, rs):
    """Second means: Q = omega W / P_c with TE101 fields integrated numerically over volume and walls."""
    omega = 2 * math.pi * f_hz
    # Ey = sin(pi x/a) sin(pi z/d); H from curl: Hx = -(1/(j w mu)) dEy/dz, Hz = (1/(j w mu)) dEy/dx
    ey = lambda x, z: math.sin(math.pi * x / a) * math.sin(math.pi * z / d)
    hx = lambda x, z: (math.pi / d) / (omega * MU0) * math.sin(math.pi * x / a) * math.cos(math.pi * z / d)
    hz = lambda x, z: (math.pi / a) / (omega * MU0) * math.cos(math.pi * x / a) * math.sin(math.pi * z / d)
    eps0 = 1 / (MU0 * C0 * C0)
    we = 0.25 * eps0 * b * integrate.dblquad(lambda z, x: ey(x, z) ** 2, 0, a, 0, d, epsabs=1e-14)[0]
    total = 2 * we  # at resonance W_e = W_m
    # Walls: y = 0, b (both H components tangential), x = 0, a (Hz tangential), z = 0, d (Hx tangential).
    py = 2 * integrate.dblquad(lambda z, x: hx(x, z) ** 2 + hz(x, z) ** 2, 0, a, 0, d, epsabs=1e-20)[0]
    px = 2 * b * integrate.quad(lambda z: hz(0.0, z) ** 2, 0, d, epsabs=1e-20)[0]
    pz = 2 * b * integrate.quad(lambda x: hx(x, 0.0) ** 2, 0, a, epsabs=1e-20)[0]
    pc = rs / 2 * (py + px + pz)
    return omega * total / pc


def cyl_tm010_q(r, h, rs):
    """Pozar-style closed form for TM010: Q_c = eta p01 / (2 Rs (1 + r/h)) (Pozar 4th ed., sec. 6.4 / Harrington)."""
    p01 = special.jn_zeros(0, 1)[0]
    return ETA0 * p01 / (2 * rs * (1 + r / h))


def cyl_tm010_q_numeric(r, h, f_hz, rs):
    p01 = special.jn_zeros(0, 1)[0]
    kc = p01 / r
    omega = 2 * math.pi * f_hz
    eps0 = 1 / (MU0 * C0 * C0)
    # Ez = J0(kc rho), H_phi = (j omega eps0 / kc) J1(kc rho) up to sign.
    w = 0.5 * eps0 * h * 2 * math.pi * integrate.quad(lambda rho: special.j0(kc * rho) ** 2 * rho, 0, r, epsabs=1e-20)[0]
    hphi = lambda rho: omega * eps0 / kc * special.j1(kc * rho)
    caps = 2 * 2 * math.pi * integrate.quad(lambda rho: hphi(rho) ** 2 * rho, 0, r, epsabs=1e-24)[0]
    side = hphi(r) ** 2 * 2 * math.pi * r * h
    pc = rs / 2 * (caps + side)
    return omega * w / pc


def case_q() -> dict:
    a, b, d = 22.86e-3, 10.16e-3, 30.0e-3
    f101 = C0 / 2 * math.sqrt(1 / a ** 2 + 1 / d ** 2)
    rs = surface_resistance(f101)
    q_rect = rect_te101_q(a, b, d, f101, rs)
    q_rect_n = rect_te101_q_numeric(a, b, d, f101, rs)
    r, h = 10e-3, 20e-3
    f010 = C0 * special.jn_zeros(0, 1)[0] / (2 * math.pi * r)
    rs2 = surface_resistance(f010)
    q_cyl = cyl_tm010_q(r, h, rs2)
    q_cyl_n = cyl_tm010_q_numeric(r, h, f010, rs2)
    tan_d, eps_r = 1e-3, 2.25
    # Fully filled with a lossy dielectric: Q_d = 1 / tan_d exactly; conductor Q unchanged at the scaled frequency
    # only for the same fields, so report Q_d alone for that sub-case.
    return {
        "id": "E06-cavity-q",
        "stage": "eigen3d",
        "kind": "exact",
        "title": "Unloaded Q: copper WR-90 TE101 cavity (22.86 x 10.16 x 30 mm), copper cylinder TM010 (r 10, h 20 mm), and dielectric Q",
        "problem": {"cases": [
            {"name": "rect_TE101_Qc", "cavity": {"shape": "box", "x_mm": 22.86, "y_mm": 10.16, "z_mm": 30.0}, "walls": "copper sigma 5.8e7 S/m (surface impedance)", "fill": {"eps_r": 1.0}},
            {"name": "cyl_TM010_Qc", "cavity": {"shape": "cylinder", "radius_mm": 10.0, "height_mm": 20.0}, "walls": "copper sigma 5.8e7 S/m", "fill": {"eps_r": 1.0}},
            {"name": "rect_TE101_Qd", "cavity": {"shape": "box", "x_mm": 22.86, "y_mm": 10.16, "z_mm": 30.0}, "walls": "PEC", "fill": {"eps_r": eps_r, "tan_delta": tan_d}},
        ]},
        "quantities": [
            {"name": "f_TE101_GHz", "units": "GHz", **twice("f101", f101 / 1e9, float(mp.mpf(C0) / 2 * mp.sqrt(1 / mp.mpf(a) ** 2 + 1 / mp.mpf(d) ** 2) / 1e9), 1e-12, "mpmath 30 digits")},
            {"name": "Qc_rect_TE101", "units": "1", **twice("Qc rect", q_rect, q_rect_n, 1e-8, "numerical volume and wall integrals of the TE101 field"), "band_override": "q_factor"},
            {"name": "Qc_cyl_TM010", "units": "1", **twice("Qc cyl", q_cyl, q_cyl_n, 1e-8, "numerical volume and wall integrals of the TM010 field"), "band_override": "q_factor"},
            {"name": "Qd_filled", "units": "1", "value": 1 / tan_d, "cross_check": {"method": "exact for a fully filled cavity (Pozar eq. 6.48)", "value": 1 / tan_d, "rel_diff": 0.0}, "band_override": "q_factor"},
        ],
        "band": "straight_exact",
        "sources": ["Pozar 4th ed. sec. 6.3, eqs. 6.46 (Qc of TE10l) and 6.48 (Qd = 1/tan_d)", "Pozar 4th ed. sec. 6.4 (circular cavity Q)"],
    }


def all_cases():
    return [case_rect_cavity(), case_cube(), case_cylinder(), case_sphere(), case_slab_cavity(), case_q()]


if __name__ == "__main__":
    for c in all_cases():
        print(c["id"])
        for q in c["quantities"]:
            if "values" in q:
                print("  ", q["name"], [(v["label"], round(v["value"], 6)) for v in q["values"]])
            else:
                print("  ", q["name"], q["value"], q["cross_check"].get("rel_diff"))
        if "complete_below" in c:
            print("   complete", c["complete_below"]["f_GHz"], c["complete_below"]["count"])
