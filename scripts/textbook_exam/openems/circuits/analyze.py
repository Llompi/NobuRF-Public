"""Grade-free summary of the openEMS circuit runs written by circuit_openems.py.

From each run's port voltages and currents at the reference planes (one
excitation per port) it forms Z = V I^-1, then:
  match   Gamma_in at port 1 for a 50 ohm source with port 2 loaded by --load
          (Chebyshev, binomial): outermost |Gamma| <= 0.1 band edges and their
          midpoint, |Gamma| at 3 GHz, every local minimum of |Gamma|;
  lpf     |S21| with 50 ohm at both ports: -3 dB cutoff, -3 dB below the
          passband level (max |S21| under 1.5 GHz), attenuation at 4 GHz;
  coupler 50 ohm S of the 4-port: S11 and S41 nulls, |S21| and |S31| at 3 GHz,
          phase of S21 relative to S31;
  peak    |S21| (50 ohm) peak frequency and level.
Each run also reports reciprocity (max |Z12 - Z21| / |Z12|) and each port
line's extracted Z0 at mid band. No book values are used here.
"""
import json
import sys
from pathlib import Path

import numpy as np


def parabolic(f, y, i):
    """Vertex of the parabola through samples i-1, i, i+1."""
    if i <= 0 or i >= len(y) - 1:
        return float(f[i]), float(y[i])
    a, b, c = y[i - 1], y[i], y[i + 1]
    den = a - 2 * b + c
    p = 0.5 * (a - c) / den if den else 0.0
    return float(f[i] + p * (f[1] - f[0])), float(b - 0.25 * (a - c) * p)


def crossings(f, y, level):
    """Interpolated frequencies where y crosses level."""
    out = []
    for i in range(len(f) - 1):
        if (y[i] - level) * (y[i + 1] - level) < 0:
            out.append(float(f[i] + (level - y[i]) * (f[i + 1] - f[i]) / (y[i + 1] - y[i])))
    return out


def local_minima(f, y, max_value=None):
    out = []
    for i in range(1, len(y) - 1):
        if y[i] < y[i - 1] and y[i] <= y[i + 1] and (max_value is None or y[i] < max_value):
            fx, yx = parabolic(f, y, i)
            out.append((round(fx, 4), round(yx, 4)))  # f is already in GHz
    return out


def s_matrix(Z, zref):
    """S for real reference impedances zref (power waves)."""
    n = Z.shape[-1]
    R = np.diag(zref)
    Rs = np.diag(np.sqrt(zref))
    Ri = np.diag(1 / np.sqrt(zref))
    return np.array([Ri @ (z - R) @ np.linalg.inv(z + R) @ Rs for z in Z])


def summary(npz, kind, load):
    d = np.load(npz)
    f, V, I, zc = d["f"], d["V"], d["I"], d["zc"]
    Z = np.array([V[k] @ np.linalg.inv(I[k]) for k in range(len(f))])
    n = Z.shape[-1]
    mid = len(f) // 2
    recip = max(float(np.max(np.abs(Z[:, i, j] - Z[:, j, i]) / np.abs(Z[:, i, j])))
                for i in range(n) for j in range(i + 1, n))
    out = dict(reciprocity_max_rel=round(recip, 5),
               port_line_z0_mid_band=[round(float(np.real(zc[mid, j])), 2) for j in range(n)],
               f_mid_ghz=round(float(f[mid]) / 1e9, 3))
    fg = f / 1e9
    if kind == "match":
        zin = Z[:, 0, 0] - Z[:, 0, 1] * Z[:, 1, 0] / (Z[:, 1, 1] + load)
        g = np.abs((zin - 50) / (zin + 50))
        inside = np.where(g <= 0.1)[0]
        if len(inside):
            lo_i, hi_i = inside[0], inside[-1]
            f_lo = crossings(fg[max(lo_i - 1, 0):lo_i + 1], g[max(lo_i - 1, 0):lo_i + 1], 0.1)
            f_hi = crossings(fg[hi_i:hi_i + 2], g[hi_i:hi_i + 2], 0.1)
            e_lo = f_lo[0] if f_lo else float(fg[lo_i])
            e_hi = f_hi[0] if f_hi else float(fg[hi_i])
            out.update(band_edges_ghz=[round(e_lo, 4), round(e_hi, 4)], band_mid_ghz=round((e_lo + e_hi) / 2, 4),
                       band_edges_at_sweep_limit=[bool(lo_i == 0), bool(hi_i == len(f) - 1)],
                       gaps_inside_band=bool(np.any(g[lo_i:hi_i + 1] > 0.1)))
        else:
            out.update(band_edges_ghz=None)
        out.update(gamma_at_3ghz=round(float(np.interp(3.0, fg, g)), 4), minima_ghz_gamma=local_minima(fg, g, 0.2),
                   load_ohm=load)
    elif kind in ("lpf", "peak"):
        S = s_matrix(Z, np.array([50.0] * n))
        s21 = 20 * np.log10(np.abs(S[:, 1, 0]))
        if kind == "lpf":
            pb = float(np.max(s21[fg <= 1.5]))
            out.update(passband_max_db=round(pb, 3), cutoff_3db_ghz=[round(x, 4) for x in crossings(fg, s21, -3.0)][:1],
                       cutoff_3db_below_passband_ghz=[round(x, 4) for x in crossings(fg, s21, pb - 3.0)][:1],
                       s21_at_4ghz_db=round(float(np.interp(4.0, fg, s21)), 3))
        else:
            i = int(np.argmax(s21))
            fp, sp = parabolic(fg, s21, i)
            out.update(s21_peak_ghz=round(fp, 4), s21_peak_db=round(sp, 3))
    elif kind == "coupler":
        S = s_matrix(Z, np.array([50.0] * n))
        db = lambda x: 20 * np.log10(np.abs(x))
        s11, s21, s31, s41 = (S[:, j, 0] for j in range(4))
        out.update(s11_minima=local_minima(fg, db(s11), -10), s41_minima=local_minima(fg, db(s41), -10),
                   s21_at_3ghz_db=round(float(np.interp(3.0, fg, db(s21))), 3),
                   s31_at_3ghz_db=round(float(np.interp(3.0, fg, db(s31))), 3),
                   s11_at_3ghz_db=round(float(np.interp(3.0, fg, db(s11))), 3),
                   s41_at_3ghz_db=round(float(np.interp(3.0, fg, db(s41))), 3),
                   phase_s21_minus_s31_at_3ghz_deg=round(float(np.interp(
                       3.0, fg, np.degrees(np.unwrap(np.angle(s21) - np.angle(s31))))), 3))
    return out


KINDS = {"pozar-ex5.7-chebyshev": ("match", 100.0), "pozar-ex5.6-binomial": ("match", 100.0),
         "pozar-ex8.6-stepped-lpf": ("lpf", 50.0), "pozar-7.5-branch-line": ("coupler", 50.0),
         "pozar-6.3-halfwave-resonator": ("peak", 50.0)}

if __name__ == "__main__":
    results = Path(sys.argv[1])
    table = {}
    for npz in sorted(results.glob("*.npz")):
        stem = npz.stem
        name, res = stem.rsplit("_", 1)
        kind, load = KINDS[name]
        meta = json.loads((results / f"{stem}_meta.json").read_text())
        row = dict(res=res, cells=meta["cells"], edge_mm=meta["edge"], dcells=meta["dcells"], coarse_mm=meta["coarse_mm"],
                   wall_s=meta["wall_s"], **summary(npz, kind, load))
        table.setdefault(name, []).append(row)
        print(name, json.dumps(row))
    (results / "summary.json").write_text(json.dumps(table, indent=1) + "\n")
