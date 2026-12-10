"""Published Maxwell eigenvalue benchmarks (M. Dauge, IRMAR Rennes) plus exact square/annular-sector cases.

Dauge's values are copied verbatim from https://perso.univ-rennes1.fr/monique.dauge/benchmax.html
(last modified 31 Aug 2004, fetched 2026-11-29) and its results page benchmax/resultsDauge.html.
Problem: curl curl u = lambda u (eps = mu = 1) with n x u = 0 on the boundary; in 2D the nonzero
eigenvalues are the Neumann Laplace eigenvalues. Read as a waveguide cutoff problem with lengths in
mm, lambda = kc^2 in mm^-2 for the TE family (in-plane E, Hz scalar, Neumann) and the TM family
(Ez scalar, Dirichlet).

Cross-checks made here, independently of Dauge: scikit-fem P2 Lagrange solves of the scalar
Neumann/Dirichlet problems on meshes graded toward the singular corner, and the semi-analytic
Bessel cross product for the annular sector.
"""
from __future__ import annotations

import math

import mpmath as mp
import numpy as np
from scipy import optimize, special
from scipy.sparse import linalg as splinalg

from common import twice

DAUGE_URL = "https://perso.univ-rennes1.fr/monique.dauge/benchmax.html"
DAUGE_RESULTS_URL = "https://perso.univ-rennes1.fr/monique.dauge/benchmax/resultsDauge.html"

L_NEUMANN = [0.147562182408e01, 0.353403136678e01, 0.986960440109e01, 0.986960440109e01, 0.113894793979e02]
# Dirichlet L-shape values read off Dauge's 3DomA decomposition (DA_k + NJ0, NJ0 = 0).
L_DIRICHLET = [0.963972384472e01, 0.151972519265e02, 0.197392088022e02]
RING_NEUMANN = [0.255920253252e01, 0.986016708642e01, 0.999151611335e01, 0.127920163189e02, 0.211832931832e02]
CHECKER_EPS05 = [0.3317548763415e01, 0.3366324157260e01, 0.6186389562488e01, 0.1392632333103e02, 0.1508299096123e02,
                 0.1577886590819e02, 0.1864329693686e02, 0.2579753111031e02, 0.2985240067684e02, 0.3053785871253e02]
THICK_L = [(0.963972384472e01, "DA1+NJ0"), (0.113452262252e02, "NA1+DJ1"), (0.134036357679e02, "NA2+DJ1"), (0.151972519265e02, "DA2+NJ0"),
           (0.195093282458e02, "DA1+NJ1"), (0.197392088022e02, "DA3+NJ0"), (0.197392088022e02, "NA3+DJ1"), (0.197392088022e02, "NA4+DJ1"),
           (0.212590837990e02, "NA5+DJ1")]
# Fichera corner: Rennes/Melina computed values with their own count of reliable digits (no reference on benchmax.html).
FICHERA = [(3.31380523357e00, 1), (5.88634994607e00, 3), (5.88634994619e00, 3), (1.06945143272e01, 4), (1.06945143276e01, 4),
           (1.07005804029e01, 2), (1.23345495948e01, 3), (1.23345495949e01, 3)]


def _skfem_eigs(kind: str, domain: str, n_eigs: int, refine: int, eps_fun=None):
    from skfem import Basis, BilinearForm, ElementTriP2, MeshTri, asm, condense
    from skfem.helpers import dot, grad

    def graded(lo, hi, center, h0, growth=1.18, hmax=0.05):
        pts = [center]
        for direction, end in ((1, hi), (-1, lo)):
            s, d = center, h0
            while (end - s) * direction > d:
                s += direction * d
                pts.append(s)
                d = min(d * growth, hmax)
            pts.append(end)
        return np.array(sorted(set(np.round(pts, 13))))

    h0 = 0.004 / 2 ** refine
    hmax = 0.06 / 2 ** refine
    xs = graded(-1, 1, 0.0, h0, hmax=hmax)
    mesh = MeshTri.init_tensor(xs, xs)
    if domain == "L":
        c = mesh.p[:, mesh.t].mean(axis=1)
        mesh = MeshTri(mesh.p, mesh.t[:, ~((c[0] > 0) & (c[1] < 0))]).remove_orphan_nodes() if hasattr(MeshTri, "remove_orphan_nodes") else MeshTri(mesh.p, mesh.t[:, ~((c[0] > 0) & (c[1] < 0))])
    basis = Basis(mesh, ElementTriP2())
    coef = (lambda w: 1.0) if eps_fun is None else eps_fun

    @BilinearForm
    def stiff(u, v, w):
        return coef(w) * dot(grad(u), grad(v))

    @BilinearForm
    def mass(u, v, w):
        return u * v

    K = asm(stiff, basis)
    M = asm(mass, basis)
    if kind == "dirichlet":
        D = basis.get_dofs().all()
        I = basis.complement_dofs(D)
        K, M = K[I][:, I], M[I][:, I]
    # Drop dofs not used by any element (orphans of the removed quadrant) to keep M nonsingular.
    used = np.asarray(M.diagonal()) > 0
    K, M = K[used][:, used], M[used][:, used]
    w = splinalg.eigsh(K.tocsc(), k=n_eigs + 1, M=M.tocsc(), sigma=-0.37, which="LM", return_eigenvectors=False)
    w = np.sort(w)
    if kind == "neumann":
        w = w[w > 1e-8]
    return w[:n_eigs]


def _finest(kind, domain, n, eps_fun=None):
    """Finest of two corner-graded levels, with the level-to-level change as a rough error estimate."""
    a = _skfem_eigs(kind, domain, n, 0, eps_fun)
    b = _skfem_eigs(kind, domain, n, 1, eps_fun)
    return b, np.abs(b - a)


def _sector_neumann(r1, r2, angle, count):
    """Annular sector r1 < r < r2, 0 < theta < angle, Neumann everywhere: u = R(r) cos(nu theta), nu = k pi / angle."""
    vals = []
    for k in range(0, 8):
        nu = k * math.pi / angle
        f = lambda x: special.jvp(nu, x * r1) * special.yvp(nu, x * r2) - special.jvp(nu, x * r2) * special.yvp(nu, x * r1)
        xs = np.linspace(1e-3, 12, 60000)
        v = f(xs)
        for i in np.where(np.sign(v[:-1]) * np.sign(v[1:]) < 0)[0][:6]:
            x = optimize.brentq(f, xs[i], xs[i + 1], xtol=1e-15)
            vals.append(x * x)
    return sorted(vals)[:count]


def _sector_neumann_mp(r1, r2, angle, guesses):
    out = []
    for lam in guesses:
        best = None
        for k in range(0, 8):
            nu = mp.mpf(k) * mp.pi / angle
            f = lambda x: mp.besselj(nu, x * r1, 1) * mp.bessely(nu, x * r2, 1) - mp.besselj(nu, x * r2, 1) * mp.bessely(nu, x * r1, 1)
            try:
                x = mp.findroot(f, math.sqrt(lam))
            except (ZeroDivisionError, ValueError):
                continue
            xr = float(mp.re(x))
            if abs(mp.im(x)) < 1e-20 and abs(xr ** 2 - lam) < 1e-6 * lam:
                best = xr ** 2
                break
        out.append(best)
    return out


def case_square() -> dict:
    neu = sorted(m * m + n * n for m in range(6) for n in range(6) if m * m + n * n > 0)[:10]
    dir_ = sorted(m * m + n * n for m in range(1, 6) for n in range(1, 6))
    union = sorted(neu + [d for d in dir_ if d <= neu[-1]])
    nxt = min([v for v in sorted(set(neu + dir_)) if v > neu[-1]] + [neu[-1] + 1])
    union_full = sorted([v for v in (sorted(m * m + n * n for m in range(8) for n in range(8) if m * m + n * n > 0)) if v <= neu[-1]] +
                        [d for d in dir_ if d <= neu[-1]])
    return {
        "id": "M09-square-pi",
        "stage": "modes2d",
        "kind": "exact",
        "title": "Square [0, pi]^2 mm (Dauge's 2D warm-up): TE cutoffs kc^2 = m^2 + n^2, and the TE+TM union",
        "problem": {"cross_section": {"shape": "rectangle", "a_mm": math.pi, "b_mm": math.pi}, "walls": "PEC", "fill": {"eps_r": 1.0}, "solve": "cutoff (beta = 0)"},
        "quantities": [
            {"name": "te_kc2_spectrum_per_mm2", "kind": "spectrum", "units": "mm^-2",
             "values": [{"label": "TE", "value": float(v), "cross_check": {"method": "integer m^2 + n^2", "value": float(v), "rel_diff": 0.0}} for v in neu]},
            {"name": "union_kc2_spectrum_per_mm2", "kind": "spectrum", "units": "mm^-2",
             "values": [{"label": "TE/TM", "value": float(v), "cross_check": {"method": "integer m^2 + n^2", "value": float(v), "rel_diff": 0.0}} for v in union_full],
             "note": "Use this list if the solver returns TE and TM cutoffs together."},
        ],
        "complete_below": {"kc2_per_mm2": (neu[-1] + nxt) / 2, "count_te": len(neu), "count_union": len(union_full)},
        "band": "straight_exact",
        "spurious_check": True,
        "sources": [DAUGE_URL],
    }


def case_lshape() -> dict:
    neu_sk, neu_d = _finest("neumann", "L", 5)
    dir_sk, dir_d = _finest("dirichlet", "L", 3)
    te = [{"label": f"TE{i + 1}", **twice(f"L N{i + 1}", v, float(neu_sk[i]), 2e-4, "scikit-fem P2, corner-graded mesh")} for i, v in enumerate(L_NEUMANN)]
    tm = [{"label": f"TM{i + 1}", **twice(f"L D{i + 1}", v, float(dir_sk[i]), 2e-4, "scikit-fem P2, corner-graded mesh")} for i, v in enumerate(L_DIRICHLET)]
    union = sorted(te + [t for t in tm if t["value"] <= L_NEUMANN[-1]], key=lambda e: e["value"])
    return {
        "id": "M10-lshape-dauge",
        "stage": "modes2d",
        "kind": "published",
        "title": "Dauge 2DomA L-shape (re-entrant corner, singular field): TE cutoffs (Neumann) and the TE+TM union below 11.39",
        "problem": {"cross_section": {"shape": "polygon", "vertices_mm": [[0, 0], [1, 0], [1, 1], [-1, 1], [-1, -1], [0, -1]]},
                    "walls": "PEC", "fill": {"eps_r": 1.0}, "solve": "cutoff (beta = 0)"},
        "quantities": [
            {"name": "te_kc2_spectrum_per_mm2", "kind": "spectrum", "units": "mm^-2", "values": te,
             "note": "Dauge: at least 11 correct digits. Eigenvalue 1 has an r^(-1/3) field singularity, so its convergence rate is h^(4/3), not h^2."},
            {"name": "tm_kc2_spectrum_per_mm2", "kind": "spectrum", "units": "mm^-2", "values": tm},
            {"name": "union_kc2_spectrum_per_mm2", "kind": "spectrum", "units": "mm^-2", "values": union},
        ],
        "complete_below": {"kc2_per_mm2": 12.0, "count_te": 5, "count_union": len(union)},
        "convergence_order_expected": {"te_1": [1.1, 1.6], "te_5": [1.1, 2.4], "others": [1.6, 2.4],
                                       "note": "Dauge: eigenvectors 1 and 5 carry the unbounded corner singularity (asymptotic rate 4/3); for 5 its coefficient is small, so about 2 is seen on practical meshes."},
        "band": "singular_published",
        "spurious_check": True,
        "sources": [DAUGE_URL, DAUGE_RESULTS_URL, "Fox, Henrici and Moler, SIAM J. Numer. Anal. 4(1), 1967 (L-shape Dirichlet 9.6397238440)"],
    }


def case_ring() -> dict:
    mine = _sector_neumann(2.0, 3.0, math.pi / 4, 5)
    mine_mp = _sector_neumann_mp(2.0, 3.0, math.pi / 4, mine)
    vals = []
    for i, d in enumerate(RING_NEUMANN):
        assert abs(mine[i] - d) / d < 1e-10, (mine[i], d)
        assert mine_mp[i] is not None and abs(mine_mp[i] - d) / d < 1e-10
        vals.append({"label": f"TE{i + 1}", **twice(f"ring {i + 1}", d, mine[i], 1e-10, "Bessel cross-product roots (scipy), also mpmath")})
    return {
        "id": "M11-ring-sector-dauge",
        "stage": "modes2d",
        "kind": "published",
        "title": "Dauge 2DomC annular sector (radii 2 and 3 mm, 45 degrees): TE cutoffs, curved walls, smooth field",
        "problem": {"cross_section": {"shape": "annular_sector", "inner_radius_mm": 2.0, "outer_radius_mm": 3.0, "angle_deg": [0, 45]},
                    "walls": "PEC", "fill": {"eps_r": 1.0}, "solve": "cutoff (beta = 0), TE family"},
        "quantities": [{"name": "te_kc2_spectrum_per_mm2", "kind": "spectrum", "units": "mm^-2", "values": vals,
                        "note": "Dauge: 12 correct digits. TM family not listed; grade TE family only."}],
        "complete_below": {"kc2_per_mm2": (RING_NEUMANN[-1] + _sector_neumann(2.0, 3.0, math.pi / 4, 6)[5]) / 2, "count_te": 5,
                           "note": "Halfway to the 6th Neumann eigenvalue 21.4635 (nu = 8, second radial root), computed here; Dauge lists five."},
        "spurious_check": True,
        "band": "curved_exact",
        "sources": [DAUGE_URL],
    }


def case_checker() -> dict:
    eps_fun = lambda w: np.where(w.x[0] * w.x[1] > 0, 1.0 / 0.5, 1.0)
    sk, _ = _finest("neumann", "square", 10, eps_fun)
    vals = [{"label": f"TE{i + 1}", **twice(f"checker {i + 1}", v, float(sk[i]), 5e-4, "scikit-fem P2 of -div(eps^-1 grad Hz) = lambda Hz, center-graded")} for i, v in enumerate(CHECKER_EPS05)]
    return {
        "id": "M12-checkerboard-dauge",
        "stage": "modes2d",
        "kind": "published",
        "title": "Dauge 2DomE checkerboard [-1, 1]^2 mm, eps 0.5 in two opposite quadrants, 1 in the others: TE cutoffs (material corner singularity)",
        "problem": {"cross_section": {"shape": "rectangle", "x_mm": [-1, 1], "y_mm": [-1, 1],
                                      "regions": [{"x_mm": [0, 1], "y_mm": [0, 1], "eps_r": 0.5}, {"x_mm": [-1, 0], "y_mm": [-1, 0], "eps_r": 0.5}]},
                    "walls": "PEC", "solve": "cutoff (beta = 0), TE family: curl curl E = lambda eps E with E in-plane"},
        "quantities": [{"name": "te_lambda_spectrum", "kind": "spectrum", "units": "mm^-2", "values": vals,
                        "note": "Dauge: 12 correct digits; minimal singularity exponent 0.7837. eps_r < 1 is unphysical for a real board but a valid numerical test; the spectrum is the same whichever diagonal pair holds 0.5."}],
        "complete_below": {"lambda_per_mm2": 31.4, "count_te": 10, "note": "The 11th eigenvalue is about 32.24 (independent P2 check)."},
        "spurious_check": True,
        "band": "singular_published",
        "sources": [DAUGE_URL],
    }


def case_thick_l() -> dict:
    neu, _ = _finest("neumann", "L", 5)
    dirc, _ = _finest("dirichlet", "L", 3)
    pi2 = math.pi ** 2
    parts = {"DA1": dirc[0], "DA2": dirc[1], "DA3": dirc[2], "NA1": neu[0], "NA2": neu[1], "NA3": neu[2], "NA4": neu[3], "NA5": neu[4], "NJ0": 0.0, "NJ1": pi2, "DJ1": pi2}
    vals = []
    for v, dec in THICK_L:
        a, b = dec.split("+")
        vals.append({"label": dec, **twice(dec, v, float(parts[a] + parts[b]), 2e-4, "sum of scikit-fem 2D L-shape eigenvalue and exact 1D interval eigenvalue")})
    return {
        "id": "E07-thick-l-dauge",
        "stage": "eigen3d",
        "kind": "published",
        "title": "Dauge 3DomA thick L (L-shape x [0, 1] mm): lowest nine Maxwell eigenvalues, re-entrant edge",
        "problem": {"cavity": {"shape": "prism", "base_vertices_mm": [[0, 0], [1, 0], [1, 1], [-1, 1], [-1, -1], [0, -1]], "z_mm": [0, 1]},
                    "walls": "PEC", "fill": {"eps_r": 1.0}, "solve": "curl curl E = lambda E, lambda = k^2 in mm^-2"},
        "quantities": [{"name": "lambda_spectrum_per_mm2", "kind": "spectrum", "units": "mm^-2", "values": vals,
                        "note": "Values are sums of 2D L-shape and 1D interval eigenvalues (tensor product). The 19.739 triple is exactly 2 pi^2."}],
        "complete_below": {"lambda_per_mm2": 21.85, "count": 9, "note": "Next eigenvalue NA6 + pi^2 = 12.574 + 9.870 = 22.44."},
        "band": "singular_published",
        "spurious_check": True,
        "sources": [DAUGE_URL],
    }


def case_fichera() -> dict:
    vals, informative = [], []
    for i, (v, digits) in enumerate(FICHERA, start=1):
        # Half a unit in the last reliable significant digit, relative to the value; it applies to lambda,
        # and the grader halves it because it grades sqrt(lambda).
        rel = 0.5 * 10 ** (math.floor(math.log10(v)) + 1 - digits) / v
        entry = {"label": f"lambda {i}, {digits} reliable digits", "value": v, "uncertainty_rel": rel,
                 "cross_check": {"method": "none available; published computed value with its stated reliable digits", "value": v, "rel_diff": 0.0}}
        (informative if digits < 2 else vals).append(entry)
    return {
        "id": "E08-fichera-dauge",
        "stage": "eigen3d",
        "kind": "published-low-precision",
        "title": "Fichera corner ([-1, 1]^3 minus [-1, 0]^3 mm): Maxwell eigenvalues 2-8 with 2 to 4 reliable digits",
        "problem": {"cavity": {"shape": "fichera", "cube_mm": [[-1, 1], [-1, 1], [-1, 1]], "removed_octant_mm": [[-1, 0], [-1, 0], [-1, 0]]},
                    "walls": "PEC", "fill": {"eps_r": 1.0}, "solve": "curl curl E = lambda E"},
        "quantities": [{"name": "lambda_spectrum_2_to_8_per_mm2", "kind": "spectrum", "units": "mm^-2", "values": vals, "skip_lowest": 1,
                        "note": "Grade the 2nd to 8th eigenvalues (the solver's lowest is skipped). Band per value = max(class band, stated uncertainty, halved for sqrt grading). Dauge marks the 6th as possibly part of a triple with the 4th and 5th."}],
        "informative": {"lambda_1": informative, "note": "Dauge gives 1 reliable digit and conjectures 3.2...; not graded."},
        "band": "singular_published",
        "sources": [DAUGE_RESULTS_URL + " (Rennes/Melina computed values; benchmax.html lists no Fichera reference)"],
    }


def all_cases():
    return [case_square(), case_lshape(), case_ring(), case_checker(), case_thick_l(), case_fichera()]


if __name__ == "__main__":
    for c in all_cases():
        print(c["id"])
        for q in c["quantities"]:
            print("  ", q["name"], [(round(v["value"], 6), "%.1e" % v["cross_check"]["rel_diff"]) for v in q["values"]])
