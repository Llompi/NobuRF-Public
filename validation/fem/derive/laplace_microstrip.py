"""Quasi-static boxed microstrip: two independent 2D Laplace solvers.

Primary: node finite differences (finite-volume link weights) on a uniform grid
with the strip edges on nodes, capacitance from the discrete field energy,
Richardson-extrapolated over four grids with the fitted order.
Secondary: scikit-fem P2 Lagrange elements on a tensor mesh graded toward the
strip edges (a different discretization and a different code), also
extrapolated.

Box: PEC on all four walls. Width 5 W centered on the strip, height 8 h.
Zero-thickness strip at y = h, substrate 0 < y < h.
q = C / eps0 (per unit length); eps_eff = q / q_air, Z0 = eta0 / sqrt(q q_air).
"""
from __future__ import annotations

import math

import numpy as np
from scipy import sparse
from scipy.sparse import linalg as splinalg

from common import ETA0

W, H_SUB, EPS_R = 3.91, 1.27, 2.2  # Pozar Ex. 3.7 line (4th ed.), the textbook-exam line
BOX_W, BOX_H = 5 * W, 8 * H_SUB


def fd_q(eps_r: float, level: int) -> float:
    m = 20 * level  # cells across the strip half width
    n = 13 * level  # cells across the substrate height
    dx = (W / 2) / m
    dy = H_SUB / n
    nx = round(BOX_W / dx)
    ny = round(BOX_H / dy)
    x = -BOX_W / 2 + dx * np.arange(nx + 1)
    # Cell permittivity: cell (i, j) spans y in [j dy, (j+1) dy].
    eps_cell = np.where((np.arange(ny) + 0.5) * dy < H_SUB, eps_r, 1.0)
    idx = -np.ones((nx + 1, ny + 1), dtype=np.int64)
    fixed = np.zeros((nx + 1, ny + 1))
    strip_j = n  # the strip sits on node row n, y = h
    strip_i = np.where(np.abs(x) <= W / 2 + 1e-9)[0]
    is_fixed = np.zeros((nx + 1, ny + 1), dtype=bool)
    is_fixed[0, :] = is_fixed[-1, :] = True
    is_fixed[:, 0] = is_fixed[:, -1] = True
    is_fixed[strip_i, strip_j] = True
    fixed[strip_i, strip_j] = 1.0
    free = np.argwhere(~is_fixed)
    idx[free[:, 0], free[:, 1]] = np.arange(len(free))
    # Link weights. Horizontal link (i,j)-(i+1,j): eps averaged over cells (j-1) and j, weight (dy/dx).
    def eps_h(j):
        lo = eps_cell[j - 1] if j - 1 >= 0 else 0.0
        hi = eps_cell[j] if j < ny else 0.0
        cnt = (j - 1 >= 0) + (j < ny)
        return (lo + hi) / cnt
    eh = np.array([eps_h(j) for j in range(ny + 1)])  # horizontal links on row j
    ev = eps_cell  # vertical link (i,j)-(i,j+1) lies in cell row j, averaged over two columns: same eps
    rhs = np.zeros(len(free))
    wx, wy = dy / dx, dx / dy
    # Vectorized assembly would be faster; loops over links are fine up to level 8 with numpy arrays below.
    I, J = np.meshgrid(np.arange(nx), np.arange(ny + 1), indexing="ij")
    wH = (eh[J] * wx).ravel()
    I2, J2 = np.meshgrid(np.arange(nx + 1), np.arange(ny), indexing="ij")
    wV = (ev[J2] * wy).ravel()
    links = [(I.ravel(), J.ravel(), I.ravel() + 1, J.ravel(), wH), (I2.ravel(), J2.ravel(), I2.ravel(), J2.ravel() + 1, wV)]
    R, Cc, V = [], [], []
    for i1, j1, i2, j2, w in links:
        a, b = idx[i1, j1], idx[i2, j2]
        fa, fb = fixed[i1, j1], fixed[i2, j2]
        ma, mb = a >= 0, b >= 0
        R += [a[ma], b[mb], a[ma & mb], b[ma & mb]]
        Cc += [a[ma], b[mb], b[ma & mb], a[ma & mb]]
        V += [w[ma], w[mb], -w[ma & mb], -w[ma & mb]]
        np.add.at(rhs, a[ma & ~mb], w[ma & ~mb] * fb[ma & ~mb])
        np.add.at(rhs, b[mb & ~ma], w[mb & ~ma] * fa[mb & ~ma])
    A = sparse.csc_matrix((np.concatenate(V), (np.concatenate(R), np.concatenate(Cc))), shape=(len(free), len(free)))
    u = splinalg.spsolve(A, rhs)
    phi = fixed.copy()
    phi[free[:, 0], free[:, 1]] = u
    energy = 0.0
    for i1, j1, i2, j2, w in links:
        energy += float(np.sum(w * (phi[i1, j1] - phi[i2, j2]) ** 2))
    return energy  # = q for V = 1


def richardson(levels, values):
    """Fit q(h) = q_inf + A h^p over the last three levels (h halves each time)."""
    q1, q2, q3 = values[-3:]
    r = (q1 - q2) / (q2 - q3)
    p = math.log(r) / math.log(2)
    q_inf = q3 + (q3 - q2) / (2 ** p - 1)
    return q_inf, p


def fd_reference(levels=(1, 2, 4, 8)):
    out = {}
    for name, er in (("q", EPS_R), ("q_air", 1.0)):
        vals = [fd_q(er, lv) for lv in levels]
        out[name] = (richardson(levels, vals), vals)
    return out


def skfem_q(eps_r: float, refine: int) -> float:
    from skfem import Basis, ElementTriP2, MeshTri, BilinearForm, asm, condense, solve
    from skfem.helpers import dot, grad

    def graded(lo, hi, pts, fine, coarse):
        pts = sorted(set([lo, hi] + pts))
        out = [lo]
        for a, b in zip(pts[:-1], pts[1:]):
            # Geometric grading from both ends toward the middle of each segment.
            seg = []
            s, d = 0.0, fine
            half = (b - a) / 2
            while s + d < half:
                s += d
                seg.append(s)
                d = min(d * 1.25, coarse)
            left = [a + v for v in seg]
            right = [b - v for v in reversed(seg)]
            out += left + right + [b]
        return np.array(sorted(set(np.round(out, 12))))
    fine = 0.02 / 2 ** refine
    coarse = 0.4 / 2 ** refine
    xs = graded(-BOX_W / 2, BOX_W / 2, [-W / 2, 0.0, W / 2], fine, coarse)
    ys = graded(0.0, BOX_H, [H_SUB], fine, coarse)
    mesh = MeshTri.init_tensor(xs, ys)
    basis = Basis(mesh, ElementTriP2())
    eps_fun = lambda w: np.where(w.x[1] < H_SUB, eps_r, 1.0)

    @BilinearForm
    def lap(u, v, w):
        return eps_fun(w) * dot(grad(u), grad(v))

    A = asm(lap, basis)
    dofs_x = basis.doflocs[0]
    dofs_y = basis.doflocs[1]
    on_wall = (np.abs(dofs_x + BOX_W / 2) < 1e-9) | (np.abs(dofs_x - BOX_W / 2) < 1e-9) | (dofs_y < 1e-9) | (np.abs(dofs_y - BOX_H) < 1e-9)
    on_strip = (np.abs(dofs_y - H_SUB) < 1e-9) & (np.abs(dofs_x) <= W / 2 + 1e-9)
    x = np.zeros(basis.N)
    x[on_strip] = 1.0
    D = np.where(on_wall | on_strip)[0]
    x = solve(*condense(A, x=x, D=D))
    return float(x @ (A @ x))


def skfem_reference(refines=(0, 1, 2)):
    out = {}
    for name, er in (("q", EPS_R), ("q_air", 1.0)):
        vals = [skfem_q(er, r) for r in refines]
        out[name] = (richardson(refines, vals), vals)
    return out


def kirschning_jansen(u, eps_r, eps_static, f_ghz, h_mm):
    """Kirschning and Jansen, Electronics Letters 18(6), 1982: dispersion of eps_eff (fn = f[GHz] h[mm])."""
    fn = f_ghz * h_mm
    p1 = 0.27488 + (0.6315 + 0.525 / (1 + 0.0157 * fn) ** 20) * u - 0.065683 * math.exp(-8.7513 * u)
    p2 = 0.33622 * (1 - math.exp(-0.03442 * eps_r))
    p3 = 0.0363 * math.exp(-4.6 * u) * (1 - math.exp(-((fn / 38.7) ** 4.97)))
    p4 = 1 + 2.751 * (1 - math.exp(-((eps_r / 15.916) ** 8)))
    p = p1 * p2 * ((0.1844 + p3 * p4) * fn) ** 1.5763
    return eps_r - (eps_r - eps_static) / (1 + p)


def hammerstad_jensen(u, eps_r):
    a = 1 + math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) / 49 + math.log(1 + (u / 18.1) ** 3) / 18.7
    b = 0.564 * ((eps_r - 0.9) / (eps_r + 3)) ** 0.053
    ee = (eps_r + 1) / 2 + (eps_r - 1) / 2 * (1 + 10 / u) ** (-a * b)
    fu = 6 + (2 * math.pi - 6) * math.exp(-((30.666 / u) ** 0.7528))
    z_air = ETA0 / (2 * math.pi) * math.log(fu / u + math.sqrt(1 + (2 / u) ** 2))
    return ee, z_air / math.sqrt(ee)


def case_microstrip() -> dict:
    from common import twice
    fd = fd_reference((1, 2, 4, 8))
    sk = skfem_reference((0, 1, 2))
    (q, p_q), (qa, p_qa) = fd["q"][0], fd["q_air"][0]
    (q2, _), (qa2, _) = sk["q"][0], sk["q_air"][0]
    ee, ee2 = q / qa, q2 / qa2
    z0, z02 = ETA0 / math.sqrt(q * qa), ETA0 / math.sqrt(q2 * qa2)
    hj_ee, hj_z = hammerstad_jensen(W / H_SUB, EPS_R)
    disp = []
    for f in (5.0, 10.0, 20.0):
        kj = kirschning_jansen(W / H_SUB, EPS_R, ee, f, H_SUB)
        disp.append({"name": f"eps_eff_at_{f:g}GHz", "units": "1", "f_GHz": f, "value": kj,
                     "cross_check": {"method": "none: Kirschning-Jansen is a fit (quoted 0.6 % to 60 GHz) applied to the boxed static value", "value": kj, "rel_diff": 0.0},
                     "band_override": "closed_form_fit"})
    return {
        "id": "M08-microstrip-boxed",
        "stage": "modes2d",
        "kind": "independent-numeric",
        "title": "Boxed microstrip, Pozar Ex. 3.7 line (W 3.91, h 1.27 mm, eps_r 2.2), box 5W x 8h: quasi-static eps_eff and Z0",
        "problem": {"cross_section": {"shape": "microstrip", "strip_width_mm": W, "substrate_height_mm": H_SUB, "strip_thickness_mm": 0,
                                      "box_width_mm": BOX_W, "box_height_mm": BOX_H, "strip_centered": True},
                    "walls": "PEC on all four box walls", "fill": {"substrate_eps_r": EPS_R, "above": 1.0},
                    "frequency_GHz": "quasi-static values: solve at 0.1 GHz or below (dispersion < 1e-4 by Kirschning-Jansen)"},
        "quantities": [
            {"name": "eps_eff_static", "units": "1", **twice("eps_eff", ee, ee2, 2e-4, "scikit-fem P2 Lagrange on graded mesh, extrapolated")},
            {"name": "Z0_ohm_static", "units": "ohm", **twice("Z0", z0, z02, 2e-4, "scikit-fem P2 Lagrange on graded mesh, extrapolated")},
        ],
        "informative": {"kirschning_jansen_dispersion": disp,
                        "dispersion_note": "Not graded: the 19.55 x 10.16 mm box is multimode above about 7.7 GHz and Kirschning-Jansen is an open-line fit. Report the quasi-TEM eps_eff at 5/10/20 GHz beside it for information.",
                        "hammerstad_jensen_open": {"eps_eff": hj_ee, "Z0_ohm": hj_z, "note": "open line, no box; the box lowers eps_eff and Z0"},
                        "fd_levels_q": fd["q"][1], "fd_order_q": p_q, "fd_levels_q_air": fd["q_air"][1], "fd_order_q_air": p_qa},
        "band": "edge_singular_numeric",
        "sources": ["Two independent 2D Laplace solves made for this suite (validation/fem/derive/laplace_microstrip.py)",
                    "Hammerstad and Jensen, IEEE MTT-S Digest 1980, pp. 407-409 (open-line comparison only)",
                    "Kirschning and Jansen, Electronics Letters 18(6), 1982, pp. 272-273"],
    }


def case_microstrip_with_uncertainty(frozen_m08: dict) -> dict:
    """M08b (added 2026-11-29 after the first modes2d run): M08 with its reference uncertainty stated.

    M08 asks for quasi-static values solved at 0.1 GHz or below and allows dispersion < 1e-4 there,
    and its two Laplace references differ by 2e-6 (eps_eff) and 8e-6 (Z0). The case recorded no
    uncertainty, so the order row measured the allowance itself. M08b states uncertainty_rel = 1e-4
    (the case's own dispersion allowance, which also covers the reference spread). Values unchanged.
    M08 stays in the set with its original grade.
    """
    import copy
    c = copy.deepcopy(frozen_m08)
    c["id"] = "M08b-microstrip-boxed-uncertainty"
    c["title"] = frozen_m08["title"] + ", with stated reference uncertainty 1e-4"
    for q in c["quantities"]:
        q["uncertainty_rel"] = 1e-4
    c["added"] = {"utc": "2026-11-29T10:30Z", "after_first_results": True, "replaces_grade_of": None,
                  "reason": "M08 stated a dispersion allowance of 1e-4 at its solve frequency but no reference uncertainty; the order row then measured that allowance. Values unchanged."}
    return c


if __name__ == "__main__":
    import time
    t = time.time()
    fd = fd_reference((1, 2, 4))
    print("fd", fd, time.time() - t)
    t = time.time()
    sk = skfem_reference((0, 1, 2))
    print("skfem", sk, time.time() - t)
    for tag, r in (("fd", fd), ("sk", sk)):
        q, qa = r["q"][0][0], r["q_air"][0][0]
        print(tag, "eps_eff", q / qa, "Z0", ETA0 / math.sqrt(q * qa))


def skfem_strip_capacitance(strips, potentials, box_x, box_h, strip_y, refine):
    """Generic zero-thickness strips in a PEC box, homogeneous air: returns field energy x^T A x (= sum C V^2 / eps0)."""
    from skfem import Basis, BilinearForm, ElementTriP2, MeshTri, asm, condense, solve
    from skfem.helpers import dot, grad

    def graded(lo, hi, pts, fine, coarse):
        pts = sorted(set([lo, hi] + list(pts)))
        out = [lo]
        for a, b in zip(pts[:-1], pts[1:]):
            seg, s, d = [], 0.0, fine
            while s + d < (b - a) / 2:
                s += d
                seg.append(s)
                d = min(d * 1.25, coarse)
            out += [a + v for v in seg] + [b - v for v in reversed(seg)] + [b]
        return np.array(sorted(set(np.round(out, 12))))

    fine, coarse = 0.02 / 2 ** refine, 0.3 / 2 ** refine
    edges = [e for (xc, w) in strips for e in (xc - w / 2, xc + w / 2)]
    xs = graded(-box_x, box_x, edges + [0.0], fine, coarse)
    ys = graded(0.0, box_h, [strip_y], fine, coarse)
    basis = Basis(MeshTri.init_tensor(xs, ys), ElementTriP2())

    @BilinearForm
    def lap(u, v, w):
        return dot(grad(u), grad(v))

    A = asm(lap, basis)
    dx, dy = basis.doflocs
    wall = (np.abs(np.abs(dx) - box_x) < 1e-9) | (dy < 1e-9) | (np.abs(dy - box_h) < 1e-9)
    x = np.zeros(basis.N)
    fixed = wall.copy()
    for (xc, w), v in zip(strips, potentials):
        on = (np.abs(dy - strip_y) < 1e-9) & (np.abs(dx - xc) <= w / 2 + 1e-9)
        x[on] = v
        fixed |= on
    x = solve(*condense(A, x=x, D=np.where(fixed)[0]))
    return float(x @ (A @ x))


def skfem_stripline_z0(strips, potentials, b, eps_r):
    """Z0 per strip of a centered stripline mode by P2 Laplace + Richardson: Z0 = eta0 / (sqrt(eps_r) q), q = energy / sum V^2."""
    vals = [skfem_strip_capacitance(strips, potentials, 5 * b, b, b / 2, r) / sum(v * v for v in potentials) for r in (0, 1, 2)]
    (q, _p) = richardson((0, 1, 2), vals)
    return ETA0 / (math.sqrt(eps_r) * q)
