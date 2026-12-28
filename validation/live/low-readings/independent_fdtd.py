"""Solve a NobuRF project file with a separate FDTD solver, written for docs/research/live-enclosure/LOW-READINGS.md.

It reads the same copper, vias and port as NobuRF and shares none of its code: its own mesh, copper rule, absorbing
layers and port. Two meshes: "edges" (for plain shapes) puts lines a third of a cell inside and two thirds outside each
straight copper edge, which is where a thin edge's field sits; "even" (for real boards) spaces lines evenly over the
board and calls a mesh edge copper only where all of it lies in copper, so narrow gaps stay open.

  gcc -O3 -march=native -ffast-math -fopenmp -shared -fPIC yee.c -o yee.so -lm
  python3 independent_fdtd.py project.json [--mesh edges|even] [--cell 0.2] [--eps 1] [--threads 4] [--out result.json]
"""
import argparse, ctypes, json, math, time
from pathlib import Path
import numpy as np
from matplotlib.path import Path as Outline

HERE = Path(__file__).resolve().parent
C0, EPS0, BAND_GHZ = 299792458.0, 8.8541878128e-12, (2.4, 2.4835)
AIR_MM, LARGEST_CELL_MM, GROWTH, PML_CELLS, LONGEST_NS, STOP_DB = 30.0, 3.0, 1.35, 8, 14.0, -45.0
FR4 = {'eps_r': 4.4, 'tan_delta': 0.02}
mm = lambda text: float(str(text).split()[0])
points = lambda polygon: np.array([[mm(x), mm(y)] for x, y in polygon])

def grade(lines, low, high):
    """Mesh lines through `lines`, growing coarser in wide gaps and out to low and high."""
    gaps = np.diff(lines); out = [lines[0]]
    for n, (a, gap) in enumerate(zip(lines, gaps)):
        left = out[-1] - out[-2] if len(out) > 1 else gaps[0]
        right = gaps[n + 1] if n + 1 < len(gaps) else gap
        if gap <= 1.5 * max(left, right):
            count = max(1, round(gap / max(left, right))); out += list(a + np.arange(1, count + 1) * gap / count); continue
        from_left, from_right, rest = [], [], gap
        while rest > 0:
            if left <= right: left = min(left * GROWTH, LARGEST_CELL_MM); from_left.append(left); rest -= left
            else: right = min(right * GROWTH, LARGEST_CELL_MM); from_right.append(right); rest -= right
        steps = np.array(from_left + from_right[::-1]); out += list(a + np.cumsum(steps * gap / steps.sum()))
    before, step, x = [], out[1] - out[0], out[0]
    while x > low: step = min(step * GROWTH, LARGEST_CELL_MM); x -= step; before.append(x)
    step, x = out[-1] - out[-2], out[-1]
    while x < high: step = min(step * GROWTH, LARGEST_CELL_MM); x += step; out.append(x)
    return np.array(before[::-1] + out)

class Copper:
    """The copper of each layer, as drawn: shapes added and cut in order."""
    def __init__(self, project):
        self.layers = {name: [(s['op'], points(s['polygon']), [points(h) for h in s.get('holes', [])]) for s in shapes] for name, shapes in project['geometry'].items()}
    def at(self, layer, x, y):
        xy = np.c_[np.ravel(x), np.ravel(y)]; on = np.zeros(len(xy), bool)
        for op, polygon, holes in self.layers[layer]:
            inside = Outline(polygon).contains_points(xy)
            for hole in holes: inside &= ~Outline(hole).contains_points(xy)
            on = on | inside if op == 'add' else on & ~inside
        return on.reshape(np.shape(x))
    def straight_edges(self, axis):
        """Where copper starts (+1) or ends (-1) across a straight edge square to this axis."""
        found = set()
        for layer, shapes in self.layers.items():
            for _, polygon, holes in shapes:
                for ring in [polygon] + holes:
                    for a, b in zip(ring, np.roll(ring, -1, axis=0)):
                        if abs(a[axis] - b[axis]) > 1e-6 or abs(a[1 - axis] - b[1 - axis]) < 0.2: continue
                        along = a[1 - axis] + (b[1 - axis] - a[1 - axis]) * np.linspace(.05, .95, 9); side = {}
                        for step in (-1e-3, 1e-3):
                            across = np.full(9, a[axis] + step); side[step] = self.at(layer, *((across, along) if axis == 0 else (along, across)))
                        if (side[-1e-3] & ~side[1e-3]).any(): found.add((round(float(a[axis]), 4), -1))
                        if (side[1e-3] & ~side[-1e-3]).any(): found.add((round(float(a[axis]), 4), 1))
        return found

def lines_at_edges(copper, axis, low, high, cell):
    wanted = sorted([low, high] + [at + way * cell * part for at, way in copper.straight_edges(axis) for part in (1 / 3, -2 / 3)])
    merged = [[wanted[0]]]
    for at in wanted[1:]:
        if at - np.mean(merged[-1]) < 0.45 * cell: merged[-1].append(at)
        else: merged.append([at])
    return [float(np.mean(group)) for group in merged]

def lines_even(low, high, cell):
    count = round((high - low) / cell); return list(low + (high - low) * np.arange(-3, count + 4) / count)

def edge_average(values, widths, across):
    """The mean of the cells round each mesh edge, weighted by their widths along the two axes across it."""
    for axis in across:
        w = widths[axis].reshape([-1 if d == axis else 1 for d in range(3)]); pad = [(1, 1) if d == axis else (0, 0) for d in range(3)]
        total, weight = np.pad(values * w, pad), np.pad(np.broadcast_to(w, values.shape), pad)
        after, before = [tuple(part if d == axis else slice(None) for d in range(3)) for part in (slice(1, None), slice(None, -1))]
        values = (total[after] + total[before]) / (weight[after] + weight[before])
    return values

def absorber(widths, dt, nodes):
    b, c = np.zeros(nodes, np.float32), np.zeros(nodes, np.float32); b_half, c_half = b.copy(), c.copy(); n = len(widths)
    for shift, b_out, c_out, count in ((0, b, c, n + 1), (0.5, b_half, c_half, n)):
        for i in range(count):
            p = i + shift; depth = max(PML_CELLS - p, p - (n - PML_CELLS), 0) / PML_CELLS
            if depth <= 0: continue
            sigma = 0.8 * 4 / (377 * (widths[0] if p < n / 2 else widths[-1])) * depth ** 3; alpha = 0.02 * (1 - depth)
            b_out[i] = math.exp(-(sigma + alpha) * dt / EPS0); c_out[i] = sigma / (sigma + alpha) * (b_out[i] - 1)
    return b, c, b_half, c_half

def solve(project, mesh='edges', cell=0.3, eps_r=None, threads=4):
    copper, height, layer_z, cores = Copper(project), 0.0, {}, []
    for layer in project['stackup']:
        if layer['type'] == 'copper': layer_z[layer['name']] = height; continue
        material = project['materials'].get(layer['material'], FR4 if layer['material'] == 'FR-4' else None)
        if material is None: raise ValueError(f"no values for material {layer['material']}")
        thick = mm(layer['thickness']); cores.append((height, height + thick, eps_r or material['eps_r'], material['tan_delta'])); height += thick
    outline = points(project['board']['outline']); (x0, y0), (x1, y1) = outline.min(0), outline.max(0)
    lines = (lambda axis, low, high: lines_at_edges(copper, axis, low, high, cell)) if mesh == 'edges' else (lambda axis, low, high: lines_even(low, high, cell))
    zs = [0.0]
    for low, high, *_ in cores: n = max(2, round((high - low) / (cell if mesh == 'edges' else 0.4))); zs += list(low + (high - low) * np.arange(1, n + 1) / n)
    X, Y, Z = grade(lines(0, x0, x1), x0 - AIR_MM, x1 + AIR_MM), grade(lines(1, y0, y1), y0 - AIR_MM, y1 + AIR_MM), grade(zs, -AIR_MM, height + AIR_MM)
    widths = [np.diff(axis) * 1e-3 for axis in (X, Y, Z)]; dx, dy, dz = widths; nx, ny, nz = map(len, widths)
    dual = lambda w: np.r_[w[0], (w[1:] + w[:-1]) / 2, w[-1]]
    dt = 0.98 / (C0 * math.sqrt(sum(1 / w.min() ** 2 for w in widths)))

    # Dielectric: each mesh edge takes the mean of the cells round it. Material 0 is copper (its field stays zero).
    xc, yc, zc = [(axis[1:] + axis[:-1]) / 2 for axis in (X, Y, Z)]
    on_board = Outline(outline).contains_points(np.stack(np.meshgrid(xc, yc, indexing='ij'), -1).reshape(-1, 2)).reshape(nx, ny)
    eps, sigma = np.ones((nx, ny, nz)), np.zeros((nx, ny, nz))
    for low, high, er, tan_delta in cores:
        inside = on_board[:, :, None] & (zc > low) & (zc < high); eps[inside] = er; sigma[inside] = 2 * math.pi * 2.44e9 * EPS0 * er * tan_delta
    material_id, material = {}, [np.zeros((nx + 1, ny + 1, nz + 1), np.uint8) for _ in range(3)]
    for d, across in enumerate(((1, 2), (0, 2), (0, 1))):
        e, s = np.round(edge_average(eps, widths, across), 3), np.round(edge_average(sigma, widths, across), 6)
        pairs, which = np.unique(np.stack([e.ravel(), s.ravel()]), axis=1, return_inverse=True)
        ids = np.array([material_id.setdefault(tuple(pair), len(material_id) + 1) for pair in pairs.T])
        if len(material_id) > 255: raise ValueError('more than 255 materials')
        material[d][tuple(slice(0, n) for n in e.shape)] = ids[which.ravel()].reshape(e.shape)
    keep, curl = np.zeros(256, np.float32), np.zeros(256, np.float32); material_of = {i: pair for pair, i in material_id.items()}
    for i, (er, s) in material_of.items(): e = er * EPS0; keep[i] = (e / dt - s / 2) / (e / dt + s / 2); curl[i] = 1 / (e / dt + s / 2)

    # Copper: a mesh edge is copper where its ends and the points checked along it all lie in copper.
    NX, NY = np.meshgrid(X, Y, indexing='ij'); on_copper = {}; checks = (0.5,) if mesh == 'edges' else np.linspace(.15, .85, 5)
    plane = {name: int(np.abs(Z - z).argmin()) for name, z in layer_z.items()}
    for name in copper.layers:
        node = on_copper[name] = copper.at(name, NX, NY); k = plane[name]
        along_x, along_y = node[1:] & node[:-1], node[:, 1:] & node[:, :-1]
        for q in checks:
            along_x &= copper.at(name, NX[:-1] * (1 - q) + NX[1:] * q, NY[1:]); along_y &= copper.at(name, NX[:, 1:], NY[:, :-1] * (1 - q) + NY[:, 1:] * q)
        material[0][:-1, :, k][along_x] = 0; material[1][:, :-1, k][along_y] = 0
    def nearest_node(x, y, layers):
        away = np.where(np.logical_and.reduce([on_copper[name] for name in layers]), np.hypot(NX - x, NY - y), np.inf); node = np.unravel_index(away.argmin(), away.shape)
        if not np.isfinite(away[node]): raise ValueError(f'no copper on {layers}')
        return (*node, float(away[node]))
    for via in project.get('vias', []):
        i, j, _ = nearest_node(mm(via['x']), mm(via['y']), via['between']); low, high = sorted(plane[name] for name in via['between']); material[2][i, j, low:high] = 0

    # Port: a 50 ohm source shared by the mesh edges between its two layers, at the nearest node with copper on both.
    port = project['ports'][0]; i, j, port_moved = nearest_node(mm(port['x']), mm(port['y']), port['between'])
    low, high = sorted(plane[name] for name in port['between']); ks = np.arange(low, high); R = 50 / len(ks); area = dual(dx)[i] * dual(dy)[j]
    e = np.array([material_of[material[2][i, j, k]][0] for k in ks]) * EPS0; half = dz[ks] / (2 * R * area); lead = 1 / (e / dt + half)
    steps = int(LONGEST_NS * 1e-9 / dt); t = (np.arange(steps) + 0.5) * dt; width = 1 / (math.pi * 2.25e9)
    drive = np.exp(-((t - 4 * width) / width) ** 2) * np.cos(2 * math.pi * 2.4e9 * (t - 4 * width)); voltage = np.zeros(steps)

    f32 = lambda a: np.ascontiguousarray(a, np.float32); i32 = lambda a: np.ascontiguousarray(a, np.int32); most = max(nx, ny, nz) + 1
    pml = [f32(np.stack(parts)) for parts in zip(*(absorber(w, dt, most) for w in widths))]
    inputs = [*(f32(np.r_[1 / w, 0]) for w in widths), *(f32(1 / dual(w)) for w in widths), *material, keep, curl]
    ends = [i32(np.full(len(ks), i)), i32(np.full(len(ks), j)), i32(ks), f32((e / dt - half) * lead), f32(lead), f32(-lead / (R * area) / len(ks)), drive, f32(dz[ks]), voltage]
    ptr = lambda a: a.ctypes.data_as(ctypes.c_void_p); started = time.time()
    ran = ctypes.CDLL(str(HERE / 'yee.so')).run(nx, ny, nz, *map(ptr, inputs), ctypes.c_double(dt), steps, PML_CELLS, *map(ptr, pml), most, len(ks), *map(ptr, ends), 500, ctypes.c_double(STOP_DB), threads)
    if ran < 0 or not np.isfinite(voltage).all(): raise RuntimeError('the solve grew without bound')
    f = np.round(np.arange(1.46, 3.8, 0.01), 2); wave = np.exp(-2j * math.pi * np.outer(f * 1e9, t[:ran])); V, source = wave @ voltage[:ran], wave @ drive[:ran]
    z = 50 * V / (source - V); s11 = 20 * np.log10(np.abs((z - 50) / (z + 50))); best = int(s11.argmin()); in_band = s11[(f >= BAND_GHZ[0]) & (f <= BAND_GHZ[1] + 0.005)]
    matched = f[s11 <= -10]
    return dict(best_ghz=float(f[best]), best_db=round(float(s11[best]), 2), in_band_db=[round(float(in_band.min()), 1), round(float(in_band.max()), 1)],
                matched_ghz=[float(matched.min()), float(matched.max())] if len(matched) else None, reactance_zero_ghz=[round(float(f[n] - 0.01 * z.imag[n] / (z.imag[n + 1] - z.imag[n])), 3) for n in range(len(f) - 1) if z.imag[n] * z.imag[n + 1] < 0],
                port_moved_mm=round(port_moved, 3), cells=nx * ny * nz, steps=ran, rang_down=ran < steps, seconds=round(time.time() - started, 1)), dict(f_ghz=f.tolist(), s11_db=np.round(s11, 3).tolist(), z_re=np.round(z.real, 3).tolist(), z_im=np.round(z.imag, 3).tolist())

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('project'); ap.add_argument('--mesh', choices=['edges', 'even'], default='edges'); ap.add_argument('--cell', type=float); ap.add_argument('--eps', type=float, help='another eps_r for every core'); ap.add_argument('--threads', type=int, default=4); ap.add_argument('--out')
    a = ap.parse_args(); summary, sweep = solve(json.loads(Path(a.project).read_text()), a.mesh, a.cell or {'edges': 0.3, 'even': 0.2}[a.mesh], a.eps, a.threads)
    print(json.dumps(summary))
    if a.out: Path(a.out).write_text(json.dumps({**summary, 'sweep': sweep}) + '\n')
