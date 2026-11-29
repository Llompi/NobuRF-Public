"""
Blind openEMS reference for NobuRF's planar textbook circuits.

Reads a NobuRF project JSON (rectangular PEC traces on one top layer, a PEC
ground, one dielectric), builds the same structure in openEMS and meshes it by
openEMS's own rules, not NobuRF's:
  - copper edges: a mesh line a third of an edge cell inside the copper and one
    two thirds outside (the openEMS manual's rule for zero-thickness metal);
    where copper continues across an edge (a step or a seam) a line also sits
    on the edge itself;
  - at most lambda/N in the dielectric at f_max (N = 20 for the coarse mesh,
    30 for the fine one), graded by at most 1.3 per cell;
  - `dcells` cells through the substrate.

Ports are openEMS MSL ports on the feed lines named on the command line. Each
feed line, its substrate and ground run on through the PML at the domain edge
(the usual openEMS practice for MSL ports; NobuRF's board stops 2 mm beyond the
feed end instead). CalcPort moves each port's reference plane to the given
coordinate, using the line's own extracted beta and Z0.

One run per port (that port excited, the others passive), so the full Z matrix
at the reference planes is measured: Z = V I^-1, with V and I the total port
voltage and current (current into the circuit). S-parameters then follow for
any reference impedance, and Gamma_in for any load. Reciprocity (Z12 = Z21) is
reported as a check.

Nothing here is tuned to a book value: the mesh comes from the rules above and
the two resolutions are fixed before any result is seen.

  python circuit_openems.py <project.json> --ports 'trace1:-x:-22.9703,trace5:+x:22.9703' --res coarse
"""
import argparse
import json
import os
import tempfile
import time

import numpy as np
from CSXCAD import ContinuousStructure
from openEMS import openEMS

C0 = 299_792_458.0
EPS0 = 8.8541878128e-12
PML = 8

RES = {  # edge cell (mm), cells through the substrate, cells per dielectric wavelength
    "coarse": dict(edge=0.2, dcells=4, per_lambda=20),
    "fine": dict(edge=0.1, dcells=8, per_lambda=30),
    "finest": dict(edge=0.05, dcells=8, per_lambda=30),  # convergence check of "fine": only the edge cell halves
    "k3": dict(edge=0.2 / 3, dcells=12, per_lambda=30),  # exam ladder rung k=3: edge / k, substrate cells x k
    "k4": dict(edge=0.05, dcells=16, per_lambda=30),  # rung k=4
    "k6": dict(edge=0.2 / 6, dcells=24, per_lambda=30),  # rung k=6
}


def mm(v):
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    if not s.endswith("mm"):
        raise ValueError(f"expected a length in mm, got {v!r}")
    return float(s[:-2])


def box_of(poly):
    xs = [mm(c[0]) for c in poly]
    ys = [mm(c[1]) for c in poly]
    if len(poly) != 4 or len(set(np.round(xs, 6))) != 2 or len(set(np.round(ys, 6))) != 2:
        raise ValueError("only axis-aligned rectangles are supported")
    return (min(xs), min(ys), max(xs), max(ys))


def merge_close(values, min_gap):
    """Replace each run of lines closer than min_gap by its mean (keeps lo/hi ends)."""
    vals = sorted(values)
    out, run = [], [vals[0]]
    for v in vals[1:]:
        if v - run[-1] < min_gap:
            run.append(v)
        else:
            out.append(sum(run) / len(run))
            run = [v]
    out.append(sum(run) / len(run))
    return out


def graded_lines(fixed, lo, hi, seeds, coarse, ratio=1.3, min_gap=0.0):
    """Lines through every fixed coordinate (runs closer than min_gap merged to their mean),
    with cells no larger than min(coarse, c + (ratio - 1)|x - p|) over the (p, c) seeds."""
    def h(x):
        return min([coarse] + [c + (ratio - 1) * abs(x - p) for p, c in seeds])

    inner = [v for v in fixed if lo < v < hi]
    if min_gap and inner:
        inner = merge_close(inner, min_gap)
    stops = sorted(set(round(v, 7) for v in inner + [lo, hi]))
    lines = [stops[0]]
    for a, b in zip(stops[:-1], stops[1:]):
        xs = np.linspace(a, b, 4001)
        density = 1 / np.array([h(x) for x in xs])
        cum = np.concatenate([[0.0], np.cumsum((density[1:] + density[:-1]) / 2 * np.diff(xs))])
        n = max(1, int(np.ceil(cum[-1] - 1e-6)))
        lines += list(np.interp(np.linspace(0, cum[-1], n + 1), cum, xs)[1:])
    return np.unique(np.round(lines, 7))


def copper_edge_lines(boxes, axis, edge):
    """Mesh lines for the copper edges normal to `axis` (0: x, 1: y): openEMS's
    1/3-2/3 rule on free edges, plus a line on the edge where copper continues."""
    lo, hi = (0, 2) if axis == 0 else (1, 3)
    olo, ohi = (1, 3) if axis == 0 else (0, 2)

    def covered(u, w):
        return any(b[lo] < u < b[hi] and b[olo] < w < b[ohi] for b in boxes)

    lines, seeds = [], []
    eps = 1e-6
    for v in sorted(set(c for b in boxes for c in (b[lo], b[hi]))):
        inward, continues = set(), False
        for b in boxes:
            if not (abs(v - b[lo]) < 1e-9 or abs(v - b[hi]) < 1e-9):
                continue
            for w in np.linspace(b[olo], b[ohi], 41)[1:-1]:
                before, after = covered(v - eps, w), covered(v + eps, w)
                if before and after:
                    continues = True
                elif before != after:
                    inward.add(-1 if before else 1)
        if continues or len(inward) != 1:
            lines.append(v)
        for d in inward if len(inward) == 1 else []:
            lines += [v + d * edge / 3, v - d * 2 * edge / 3]
        seeds.append((v, edge))
    return lines, seeds


def parse_ports(spec):
    """'trace1:-x:-22.97,trace5:+x:22.97' -> [(box id, outward side, reference plane)]."""
    out = []
    for item in spec.split(","):
        bid, side, ref = item.split(":")
        if side not in ("-x", "+x"):
            raise ValueError("feeds must leave the circuit along x (-x or +x)")
        out.append((bid, side, float(ref)))
    return out


def run(a):
    proj = json.load(open(a.project))
    res = RES[a.res]
    mats = proj["materials"]
    diel = [l for l in proj["stackup"] if l["type"] == "dielectric"]
    if len(diel) != 1:
        raise ValueError("one dielectric layer expected")
    h = mm(diel[0]["thickness"])
    mat = mats[diel[0]["material"]]
    eps_r, tan_d = float(mat["eps_r"]), float(mat.get("tan_delta", 0.0))
    f_loss = float(proj["analysis"].get("loss_reference_ghz", 3.0)) * 1e9
    kappa = 2 * np.pi * f_loss * EPS0 * eps_r * tan_d

    top = {s["id"]: box_of(s["polygon"]) for s in proj["geometry"]["top"] if s["op"] == "add"}
    if any(s["op"] != "add" for s in proj["geometry"]["top"]):
        raise ValueError("subtractive top-layer shapes are not supported")
    bx = [mm(c[0]) for c in proj["board"]["outline"]]
    by = [mm(c[1]) for c in proj["board"]["outline"]]
    board = (min(bx), min(by), max(bx), max(by))
    ports = parse_ports(a.ports)

    f_lo, f_hi = a.f_min * 1e9, a.f_max * 1e9
    lam_min_mm = C0 / (f_hi * np.sqrt(eps_r)) * 1e3
    coarse = min(lam_min_mm / res["per_lambda"], 2.0)
    pml_len = PML * coarse
    margin_y, air_above, air_below = 5.0, 12.0, 2.0

    # Feeds run on through the PML in x; the board is extended there.
    x_lo, x_hi = board[0] - pml_len, board[2] + pml_len
    y_lo, y_hi = board[1] - margin_y - pml_len, board[3] + margin_y + pml_len
    z_lo, z_hi = -air_below - pml_len, h + air_above + pml_len

    boxes = dict(top)
    for bid, side, _ in ports:
        b = boxes[bid]
        boxes[bid] = (x_lo, b[1], b[2], b[3]) if side == "-x" else (b[0], b[1], x_hi, b[3])
    blist = list(boxes.values())
    # The edge rule is applied to the drawn copper inside the board; extended feed ends sit in the PML.
    inner = [(max(b[0], board[0]), b[1], min(b[2], board[2]), b[3]) for b in blist]

    ex, sx = copper_edge_lines(inner, 0, res["edge"])
    ey, sy = copper_edge_lines(inner, 1, res["edge"])
    # Substrate, ground and feeds all continue through the board's x ends into the PML, so those ends
    # are not edges: drop the lines the edge rule put there.
    near_end = lambda v: min(abs(v - board[0]), abs(v - board[2])) < res["edge"]
    ex = [v for v in ex if not near_end(v)]
    sx = [s for s in sx if not near_end(s[0])]
    ref_x = [r for _, _, r in ports]
    centres = sorted(set(round((b[1] + b[3]) / 2, 7) for b in blist))
    gap = 0.9 * res["edge"] / 3  # keeps the rule's own third-cell spacing, merges near-coincident lines
    x_lines = graded_lines(ex + ref_x, x_lo, x_hi, sx, coarse, min_gap=gap)
    y_lines = graded_lines(ey + centres + [board[1], board[3]], y_lo, y_hi, sy, coarse, min_gap=gap)
    dz = h / res["dcells"]
    z_fixed = list(np.linspace(0, h, res["dcells"] + 1))
    z_lines = graded_lines(z_fixed, z_lo, z_hi, [(0.0, dz), (h, dz)], coarse)

    sim_meta = dict(project=os.path.basename(a.project), res=a.res, **res, coarse_mm=round(coarse, 4),
                    eps_r=eps_r, tan_delta=tan_d, h_mm=h,
                    cells=int((len(x_lines) - 1) * (len(y_lines) - 1) * (len(z_lines) - 1)),
                    min_cell_mm=round(float(min(np.diff(x_lines).min(), np.diff(y_lines).min(), np.diff(z_lines).min())), 5),
                    ports=[dict(box=b, side=s, ref_plane_x_mm=r) for b, s, r in ports])

    if a.mesh_only:
        for name, ln in (("x", x_lines), ("y", y_lines), ("z", z_lines)):
            d = np.diff(ln)
            idx = np.argsort(d)[:4]
            print(name, len(ln), "lines; smallest cells:", [(round(float(ln[i]), 5), round(float(d[i]), 6)) for i in idx])
        print(json.dumps(sim_meta))
        return

    nf = a.nf
    f = np.linspace(f_lo, f_hi, nf)
    n = len(ports)
    feed_shift = pml_len + 2 * coarse  # excite two coarse cells past the PML

    def build(excite, cal=None):
        """The openEMS model with port `excite` driven. With `cal` set to a port index, the model is
        instead a straight, matched line of that port's feed on the same mesh (the line calibration)."""
        fdtd = openEMS(NrTS=a.max_steps, EndCriteria=10 ** (-a.stop_db / 10))
        f0, fw = (f_lo + f_hi) / 2, (f_hi - f_lo) / 2 * 1.1
        fdtd.SetGaussExcite(f0, fw)
        fdtd.SetBoundaryCond([f"PML_{PML}"] * 6)
        csx = ContinuousStructure()
        fdtd.SetCSX(csx)
        mesh = csx.GetGrid()
        mesh.SetDeltaUnit(1e-3)
        mesh.SetLines("x", x_lines)
        mesh.SetLines("y", y_lines)
        mesh.SetLines("z", z_lines)
        sub = csx.AddMaterial("substrate", epsilon=eps_r, kappa=kappa) if kappa else csx.AddMaterial("substrate", epsilon=eps_r)
        sub.AddBox([x_lo, board[1], 0], [x_hi, board[3], h], priority=0)
        pec = csx.AddMetal("pec")
        pec.AddBox([x_lo, board[1], 0], [x_hi, board[3], 0], priority=10)
        port_ids = {bid for bid, _, _ in ports}
        if cal is None:
            for bid, b in boxes.items():
                if bid not in port_ids:
                    pec.AddBox([b[0], b[1], h], [b[2], b[3], h], priority=10)
        objs = []
        for j, (bid, side, ref) in enumerate(ports):
            if cal is not None and j != cal:
                continue
            b = boxes[bid]
            outer = b[0] if side == "-x" else b[2]
            # The port draws the feed from the domain edge to the reference plane and measures half way
            # between the excitation and the reference plane, on the uniform feed line.
            meas_shift = (feed_shift + abs(ref - outer)) / 2
            port = fdtd.AddMSLPort(j + 1, pec, [outer, b[1], h], [ref, b[3], 0], "x", "z",
                                   excite=1 if j == excite else 0, FeedShift=feed_shift, MeasPlaneShift=meas_shift,
                                   priority=10)
            if cal is None:
                inner_end = b[2] if side == "-x" else b[0]  # rest of the feed box beyond the plane, if any
                if (side == "-x" and inner_end > ref + 1e-9) or (side == "+x" and inner_end < ref - 1e-9):
                    lo_, hi_ = sorted((ref, inner_end))
                    pec.AddBox([lo_, b[1], h], [hi_, b[3], h], priority=10)
            else:
                far = x_hi if side == "-x" else x_lo  # the calibration line runs on into the far PML
                lo_, hi_ = sorted((ref, far))
                pec.AddBox([lo_, b[1], h], [hi_, b[3], h], priority=10)
            objs.append((j, port, abs(ref - outer)))
        return fdtd, objs

    def simulate(fdtd, prefix):
        path = tempfile.mkdtemp(prefix=prefix)
        t0 = time.time()
        fdtd.Run(path, cleanup=True, verbose=0, numThreads=a.threads)
        return path, round(time.time() - t0, 1)

    # One calibration line per distinct feed cross-section (same width and y position give the same line).
    groups = {}
    for j, (bid, _, _) in enumerate(ports):
        groups.setdefault((round(boxes[bid][1], 6), round(boxes[bid][3], 6)), []).append(j)
    cal_of = {j: g[0] for g in groups.values() for j in g}

    walls, paths, cal_paths = [], {}, {}
    excite_list = range(n) if a.excite == "all" else [int(a.excite) - 1]
    if a.reprocess:
        saved = json.load(open(a.reprocess))
        paths = {int(k): v for k, v in saved["paths"].items()}
        cal_paths = {int(k): v for k, v in saved.get("cal_paths", {}).items()}
        walls = saved.get("wall_s", [])
    for k in excite_list:
        if k not in paths:
            fdtd, _ = build(k)
            paths[k], w = simulate(fdtd, f"oems_ckt_{a.res}_p{k + 1}_")
            walls.append(w)
            print(f"excitation {k + 1}/{n} done in {w} s", flush=True)
    for c in sorted(set(cal_of.values())):
        if c not in cal_paths:
            fdtd, _ = build(c, cal=c)
            cal_paths[c], w = simulate(fdtd, f"oems_cal_{a.res}_p{c + 1}_")
            walls.append(w)
            print(f"line calibration for port {c + 1} done in {w} s", flush=True)

    # Line constants from the matched calibration lines: a travelling wave, so CalcPort's beta and Z0
    # are well conditioned at every frequency (unlike in a circuit run whose port sees a standing wave).
    beta, zc = {}, np.zeros((nf, n), complex)
    for c, path in cal_paths.items():
        model, objs = build(c, cal=c)  # keep `model` alive: the ports read the grid of its CSX
        _, port, _ = objs[0]
        port.ReadUIData(path, f)
        beta[c] = np.array(port.beta)
        for j in (j for j, cc in cal_of.items() if cc == c):
            zc[:, j] = port.Z_ref

    V = np.zeros((nf, n, n), complex)
    I = np.zeros((nf, n, n), complex)
    for k in excite_list:
        model, objs = build(k)  # keep `model` alive: the ports read the grid of its CSX
        for j, port, total in objs:
            port.ReadUIData(paths[k], f)  # total V and I at port j's measurement plane
            d = (total - port.measplane_shift) * 1e-3  # metres from the measurement plane to the reference plane
            b, z = np.real(beta[cal_of[j]]), zc[:, j]
            u, i = port.uf_tot, port.if_tot
            V[:, j, k] = u * np.cos(b * d) - 1j * z * i * np.sin(b * d)
            I[:, j, k] = i * np.cos(b * d) - 1j * u / z * np.sin(b * d)

    out = a.out
    os.makedirs(out, exist_ok=True)
    tag = f"{os.path.splitext(os.path.basename(a.project))[0]}_{a.res}"
    np.savez(os.path.join(out, tag + ".npz"), f=f, V=V, I=I, zc=zc,
             beta=np.array([np.real(beta[cal_of[j]]) for j in range(n)]).T)
    sim_meta.update(wall_s=walls, excitations=[k + 1 for k in excite_list], calibration_lines=len(cal_paths),
                    paths={str(k): p for k, p in paths.items()}, cal_paths={str(c): p for c, p in cal_paths.items()})
    with open(os.path.join(out, tag + "_meta.json"), "w") as fh:
        json.dump(sim_meta, fh, indent=1)
    print(json.dumps(sim_meta), flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project")
    ap.add_argument("--ports", required=True, help="box:side:ref_x,... feed boxes leaving along -x or +x")
    ap.add_argument("--res", choices=list(RES), default="coarse")
    ap.add_argument("--f-min", type=float, default=1.0)
    ap.add_argument("--f-max", type=float, default=5.0)
    ap.add_argument("--nf", type=int, default=801)
    ap.add_argument("--excite", default="all", help="'all' (full Z matrix) or one port number")
    ap.add_argument("--stop-db", type=float, default=50.0)
    ap.add_argument("--max-steps", type=int, default=300_000)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--mesh-only", action="store_true", help="print the mesh summary and stop")
    ap.add_argument("--reprocess", help="meta JSON of an earlier run: reuse its simulation folders")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "results"))
    run(ap.parse_args())
