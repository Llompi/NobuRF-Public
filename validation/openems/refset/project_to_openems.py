"""Solve a NobuRF project file with openEMS at one level of a mesh ladder, and write
the result where the textbook exam can read it.

The project file is the one `noburf solve` reads. This script draws the same
structure in CSXCAD: the board outline, each dielectric layer as a slab inside
it, each copper layer as zero-thickness PEC polygons, and each lumped port as
an openEMS lumped port in one vertical column of cells at the port's (x, y),
of the port's reference impedance. Its own mesh replaces the project's (see
`mesh_lines`); the drawn geometry, the materials, the air around the board and
the frequency grid are the project's.

Only what this script can draw faithfully is accepted. Anything else (cut
shapes, vias, solids, coax or SMA ports, components, lossy copper,
dispersive materials, a bare tan_delta unless the caller says NobuRF drew it
as a constant conductivity, ports other than 50 ohm, more than one layer per
`between`) stops it with an error naming the field, so a reference never
silently describes a different structure.

Every port is excited in turn, so an N-port costs N openEMS runs. The
Touchstone file is written in NobuRF's own format ("# GHz S RI R 50", two-port
order S11 S21 S12 S22), so scripts/textbook_exam/network.py reads it unchanged.

    python3 project_to_openems.py examples/textbook/kit-ro50-thru.json --level 2 --out /tmp/x
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

C0 = 299_792_458.0
EPS0 = 8.8541878128e-12
PML_CELLS = 8
END_CRITERIA_DB = 60  # energy decay before openEMS stops; NobuRF's exam stops at 50 dB


class Unsupported(ValueError):
    """The project uses something this script cannot draw exactly."""


def length_mm(text: str | float) -> float:
    if isinstance(text, (int, float)):
        return float(text)
    parts = text.split() if isinstance(text, str) else []
    if len(parts) != 2:
        raise Unsupported(f'length {text!r}: only "<number> <unit>" is drawn (resolve expressions first)')
    value, unit = parts
    try:
        number = float(value)
    except ValueError:
        raise Unsupported(f'length {text!r}: only "<number> <unit>" is drawn (resolve expressions first)') from None
    scale = {'mm': 1.0, 'um': 1e-3, 'mil': 0.0254, 'cm': 10.0}
    if unit not in scale:
        raise Unsupported(f'length {text!r}: unit {unit!r} is not handled')
    return number * scale[unit]


def polygon_mm(points: list) -> np.ndarray:
    return np.array([[length_mm(x), length_mm(y)] for x, y in points])


# ----------------------------------------------------------------------------- structure

@dataclass
class Layer:
    name: str
    kind: str        # 'copper' or 'dielectric'
    z0: float        # mm
    z1: float        # mm (equal to z0 for copper)
    eps_r: float = 1.0
    tan_delta: float = 0.0


@dataclass
class Port:
    pid: str
    x: float
    y: float
    z0: float
    z1: float
    r_ohm: float


@dataclass
class Structure:
    name: str
    layers: list[Layer]
    outline: np.ndarray
    copper: dict[str, list[np.ndarray]]   # layer name -> polygons
    ports: list[Port]
    margin_mm: dict[str, float]           # xy, below, above: air between the board and the PML
    cell_mm: float
    edge_mm: float
    dielectric_cells: int
    growth: float
    f_ghz: np.ndarray
    loss_reference_ghz: float


KNOWN_TOP_LEVEL = {'noburf_project', 'name', 'variables', 'materials', 'stackup', 'board', 'geometry', 'ports',
                   'boundaries', 'mesh', 'analysis', 'outputs'}


def read_structure(project: dict, lossy_as_conductivity: bool = False) -> Structure:
    """The parts of a NobuRF project this script draws, or Unsupported naming what it cannot."""
    extra = set(project) - KNOWN_TOP_LEVEL
    if extra:
        raise Unsupported(f'$.{sorted(extra)[0]} is not drawn by the openEMS reference')
    if project.get('variables'):
        raise Unsupported('$.variables: resolve variables before converting')
    materials = project['materials']
    layers: list[Layer] = []
    z = 0.0
    for n, entry in enumerate(project['stackup']):
        path = f'$.stackup[{n}]'
        if entry['type'] == 'copper':
            if entry.get('material') != 'pec':
                raise Unsupported(f'{path}: copper material {entry.get("material")!r}; only "pec" is drawn')
            layers.append(Layer(entry['name'], 'copper', z, z))
        elif entry['type'] == 'dielectric':
            if entry.get('material') not in materials:
                raise Unsupported(f'{path}.material {entry.get("material")!r} is not in $.materials')
            m = materials[entry['material']]
            extra_keys = set(m) - {'eps_r', 'tan_delta'}
            if extra_keys:
                raise Unsupported(f'$.materials.{entry["material"]}.{sorted(extra_keys)[0]} is not drawn')
            if m.get('tan_delta', 0.0) > 0 and not lossy_as_conductivity:
                raise Unsupported(f'$.materials.{entry["material"]}: a bare tan_delta is the Djordjevic-Sarkar model in '
                                  'NobuRF since #96; only the constant conductivity it was before is drawn')
            t = length_mm(entry['thickness'])
            layers.append(Layer(entry['name'], 'dielectric', z, z + t, m['eps_r'], m.get('tan_delta', 0.0)))
            z += t
        else:
            raise Unsupported(f'{path}.type {entry["type"]!r}')
    by_name = {l.name: l for l in layers}

    copper: dict[str, list[np.ndarray]] = {}
    for layer_name, shapes in project['geometry'].items():
        if by_name.get(layer_name) is None or by_name[layer_name].kind != 'copper':
            raise Unsupported(f'$.geometry.{layer_name}: not a copper layer of the stackup')
        polys = []
        for k, shape in enumerate(shapes):
            path = f'$.geometry.{layer_name}[{k}]'
            if shape.get('op') != 'add' or set(shape) - {'id', 'op', 'polygon'}:
                raise Unsupported(f'{path}: only op "add" with a polygon is drawn')
            poly = polygon_mm(shape['polygon'])
            for v0, v1 in zip(poly, np.roll(poly, -1, axis=0)):
                if abs(v0[0] - v1[0]) > 1e-9 and abs(v0[1] - v1[1]) > 1e-9:
                    raise Unsupported(f'{path}: an edge from {v0.tolist()} to {v1.tolist()} is not parallel to x or y; '
                                      'the mesh rule needs axis-aligned copper')
            polys.append(poly)
        copper[layer_name] = polys

    ports = []
    for k, p in enumerate(project['ports']):
        path = f'$.ports[{k}]'
        if set(p) - {'id', 'x', 'y', 'between', 'reference_impedance_ohm'}:
            raise Unsupported(f'{path}: only a lumped port (id, x, y, between, reference_impedance_ohm) is drawn')
        a, b = (by_name[n] for n in p['between'])
        lo, hi = sorted((a.z0, b.z0))
        between = [l for l in layers if l.kind == 'dielectric' and lo <= l.z0 and l.z1 <= hi]
        if len(between) != 1:
            raise Unsupported(f'{path}.between spans {len(between)} dielectric layers; one is drawn')
        if float(p['reference_impedance_ohm']) != 50:
            raise Unsupported(f'{path}.reference_impedance_ohm: only 50 ohm ports are written to Touchstone')
        ports.append(Port(p['id'], length_mm(p['x']), length_mm(p['y']), lo, hi, float(p['reference_impedance_ohm'])))

    for face, b in project['boundaries'].items():
        if b.get('type') != 'pml' or b.get('cells', PML_CELLS) != PML_CELLS:
            raise Unsupported(f'$.boundaries.{face}: only a {PML_CELLS}-cell pml is drawn')

    mesh, analysis = project['mesh'], project['analysis']
    if set(mesh) - {'cell', 'air_margin_cells', 'graded'} or 'graded' not in mesh:
        raise Unsupported('$.mesh: a graded mesh (cell, air_margin_cells, graded) is expected')
    g = mesh['graded']
    cell = length_mm(mesh['cell'])
    margin = {k: v * cell for k, v in mesh['air_margin_cells'].items()}
    f = np.linspace(analysis['f_min_ghz'], analysis['f_max_ghz'], analysis['n_freq'])
    return Structure(project['name'], layers, polygon_mm(project['board']['outline']), copper, ports, margin, cell,
                     length_mm(g['edge_cell']), int(g['dielectric_cells']), float(g.get('max_growth', 1.3)), f,
                     float(analysis.get('loss_reference_ghz', (f[0] + f[-1]) / 2)))


# ----------------------------------------------------------------------------- mesh

def graded_lines(fixed: list[float], lo: float, hi: float, seeds: list[tuple[float, float]], coarse: float,
                 ratio: float) -> np.ndarray:
    """Lines through every fixed coordinate, with cells no larger than
    h(x) = min(coarse, c + (ratio - 1) |x - p|) over the (p, c) seeds (validation/openems/microstrip_openems.py)."""
    def h(x: np.ndarray) -> np.ndarray:
        out = np.full_like(x, coarse)
        for p, c in seeds:
            out = np.minimum(out, c + (ratio - 1) * np.abs(x - p))
        return out

    stops = sorted(set(round(v, 9) for v in list(fixed) + [lo, hi] if lo <= v <= hi))
    lines = [stops[0]]
    for a, b in zip(stops[:-1], stops[1:]):
        xs = np.linspace(a, b, 4001)
        density = 1 / h(xs)
        cum = np.concatenate([[0.0], np.cumsum((density[1:] + density[:-1]) / 2 * np.diff(xs))])
        n = max(1, int(np.ceil(cum[-1] - 1e-6)))
        lines += list(np.interp(np.linspace(0, cum[-1], n + 1), cum, xs)[1:])
    return np.array(lines)


def inside(polys: list[np.ndarray], x: float, y: float) -> bool:
    for p in polys:
        xs, ys = p[:, 0], p[:, 1]
        j, hit = len(p) - 1, False
        for i in range(len(p)):
            if (ys[i] > y) != (ys[j] > y) and x < (xs[j] - xs[i]) * (y - ys[i]) / (ys[j] - ys[i]) + xs[i]:
                hit = not hit
            j = i
        if hit:
            return True
    return False


def copper_edges(polys: list[np.ndarray], axis: int, e: float) -> list[float]:
    """Mesh lines for every copper edge normal to `axis` (0 = x, 1 = y).

    openEMS's usual rule puts lines a third of the edge cell inside the copper and two thirds outside,
    which centers the edge singularity between them. It needs a side. Each edge is split at every vertex
    of the layer's copper that lies along it, and each piece is classed by which side holds copper: one
    side, both (a T-junction where another shape meets the edge) or neither. Pieces with copper on both
    sides or neither are not edges and say nothing. If the remaining pieces all have copper on the same
    side, the thirds rule applies, so a line with a stub on it is meshed like the same line without one;
    if they disagree (a step between two widths seen from both sides), one line goes on the edge itself.
    Edges must be axis-aligned (read_structure refuses others).
    """
    other = 1 - axis
    breaks = sorted({float(v[other]) for p in polys for v in p})
    delta = e * 1e-3
    lines: list[float] = []
    for p in polys:
        for a, b in zip(p, np.roll(p, -1, axis=0)):
            if abs(a[axis] - b[axis]) > 1e-9:
                continue  # parallel to this axis
            c = float(a[axis])
            lo, hi = sorted((float(a[other]), float(b[other])))
            cuts = [lo] + [v for v in breaks if lo < v < hi] + [hi]
            sides = set()
            for s0, s1 in zip(cuts[:-1], cuts[1:]):
                s = (s0 + s1) / 2
                pt_plus = (c + delta, s) if axis == 0 else (s, c + delta)
                pt_minus = (c - delta, s) if axis == 0 else (s, c - delta)
                plus, minus = inside(polys, *pt_plus), inside(polys, *pt_minus)
                if plus != minus:
                    sides.add(1 if plus else -1)
            if len(sides) == 1:
                inward = sides.pop()
                lines += [c + inward * e / 3, c - inward * 2 * e / 3]
            elif sides:
                lines.append(c)
    return lines


@dataclass
class Level:
    k: int
    edge_mm: float
    dielectric_cells: int
    max_cell_mm: float


def level(s: Structure, k: int) -> Level:
    """Level k of the ladder: the project's own edge cell and substrate cells refined k times.

    The largest cell stays the project's (it sets the air cells far from copper, where the fields are
    smooth), capped at a twentieth of the shortest wavelength in the densest dielectric.
    """
    eps_max = max(l.eps_r for l in s.layers)
    lam_min = C0 / (s.f_ghz[-1] * 1e9) * 1e3 / np.sqrt(eps_max)
    return Level(k, s.edge_mm / k, s.dielectric_cells * k, min(s.cell_mm, lam_min / 20))


def mesh_lines(s: Structure, lv: Level) -> dict[str, np.ndarray]:
    e = lv.edge_mm
    pml = PML_CELLS * lv.max_cell_mm
    out: dict[str, np.ndarray] = {}
    for axis, name in ((0, 'x'), (1, 'y')):
        b_lo, b_hi = s.outline[:, axis].min(), s.outline[:, axis].max()
        lo, hi = b_lo - s.margin_mm['xy'] - pml, b_hi + s.margin_mm['xy'] + pml
        fixed = [b_lo, b_hi] + [p.x if axis == 0 else p.y for p in s.ports]
        for polys in s.copper.values():  # each layer on its own: copper on another layer is not this edge's side
            fixed += copper_edges(polys, axis, e)
        seeds = [(v, e) for v in fixed]
        out[name] = graded_lines(fixed, lo, hi, seeds, lv.max_cell_mm, s.growth)
    z_lines: list[float] = []
    seeds_z = []
    for l in s.layers:
        if l.kind == 'dielectric':
            z_lines += list(np.linspace(l.z0, l.z1, lv.dielectric_cells + 1))
            dz = (l.z1 - l.z0) / lv.dielectric_cells
            seeds_z += [(l.z0, dz), (l.z1, dz)]
    z_bot, z_top = s.layers[0].z0, s.layers[-1].z1
    lo, hi = z_bot - s.margin_mm['below'] - pml, z_top + s.margin_mm['above'] + pml
    out['z'] = graded_lines(z_lines, lo, hi, seeds_z, lv.max_cell_mm, s.growth)
    return out


# ----------------------------------------------------------------------------- solve

def converter_sha() -> str:
    """This file's hash: a result drawn by an older version of the converter is not reused."""
    return hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


def openems_version() -> str:
    try:
        import openEMS
        return getattr(openEMS, '__version__', 'unknown')
    except ImportError:
        return 'missing'


def build_and_run(s: Structure, lv: Level, excite: int, sim_path: str, threads: int):
    from CSXCAD import ContinuousStructure
    from openEMS import openEMS

    f_max = s.f_ghz[-1] * 1e9
    fdtd = openEMS(NrTS=2_000_000, EndCriteria=10 ** (-END_CRITERIA_DB / 10))
    fdtd.SetGaussExcite(f_max / 2, f_max / 2)
    fdtd.SetBoundaryCond([f'PML_{PML_CELLS}'] * 6)
    csx = ContinuousStructure()
    fdtd.SetCSX(csx)
    grid = csx.GetGrid()
    grid.SetDeltaUnit(1e-3)
    lines = mesh_lines(s, lv)
    for a in 'xyz':
        grid.SetLines(a, lines[a])

    for l in s.layers:
        if l.kind != 'dielectric':
            continue
        kappa = 2 * np.pi * s.loss_reference_ghz * 1e9 * EPS0 * l.eps_r * l.tan_delta
        mat = csx.AddMaterial(l.name, epsilon=l.eps_r, kappa=kappa)
        mat.AddLinPoly(points=s.outline.T, norm_dir='z', elevation=l.z0, length=l.z1 - l.z0, priority=1)
    pec = csx.AddMetal('pec')
    by_name = {l.name: l for l in s.layers}
    for layer_name, polys in s.copper.items():
        for p in polys:
            pec.AddPolygon(points=p.T, norm_dir='z', elevation=by_name[layer_name].z0, priority=10)
    ports = []
    for n, p in enumerate(s.ports):
        ports.append(fdtd.AddLumpedPort(n + 1, p.r_ohm, [p.x, p.y, p.z0], [p.x, p.y, p.z1], 'z',
                                        excite=1.0 if n == excite else 0.0, priority=5))
    t0 = time.time()
    fdtd.Run(sim_path, cleanup=True, verbose=0, numThreads=threads)
    wall = time.time() - t0
    f = s.f_ghz * 1e9
    for port in ports:
        port.CalcPort(sim_path, f)  # a lumped port's reference impedance is its own R
    cells = int(np.prod([len(lines[a]) - 1 for a in 'xyz']))
    return ports, wall, cells, lines


RING_DOWN_DB = -40  # a run whose port voltage has not fallen this far below its peak is not an answer


def solve(project: dict, k: int, out_dir: Path, threads: int = 0, lossy_as_conductivity: bool = False) -> dict:
    """openEMS S-parameters of the project at ladder level k into out_dir/sparams.sNp and out_dir/result.json."""
    s = read_structure(project, lossy_as_conductivity)
    lv = level(s, k)
    n = len(s.ports)
    smat = np.zeros((len(s.f_ghz), n, n), complex)
    runs = []
    for j in range(n):
        sim_path = tempfile.mkdtemp(prefix=f'oems_{s.name}_L{k}_p{j + 1}_')
        try:
            ports, wall, cells, lines = build_and_run(s, lv, j, sim_path, threads)
            inc = ports[j].uf_inc
            for i in range(n):
                smat[:, i, j] = ports[i].uf_ref / inc
            energy = ring_down(ports[j])
            if energy['tail_db'] > RING_DOWN_DB:
                raise RuntimeError(f'{s.name} L{k} port {j + 1}: rang down only to {energy["tail_db"]} dB')
        finally:
            shutil.rmtree(sim_path, ignore_errors=True)
        runs.append({'excited_port': s.ports[j].pid, 'wall_s': round(wall, 1), 'cells': cells, **energy})
    out_dir.mkdir(parents=True, exist_ok=True)
    write_touchstone(out_dir / f'sparams.s{n}p', s, smat, k)
    text = json.dumps(project, indent=2) + '\n'
    result = {
        'solver': 'openEMS', 'openems_version': openems_version(), 'project': s.name,
        'loss_model': 'conductivity at loss_reference_ghz' if any(l.tan_delta for l in s.layers) else 'lossless',
        'provenance': {'project_sha256': hashlib.sha256(text.encode()).hexdigest(), 'converter_sha256': converter_sha()},
        'level': {'k': k, 'edge_mm': lv.edge_mm, 'dielectric_cells': lv.dielectric_cells, 'max_cell_mm': lv.max_cell_mm,
                  'growth': s.growth, 'end_criteria_db': END_CRITERIA_DB, 'pml_cells': PML_CELLS,
                  'lines': {a: len(v) for a, v in mesh_lines(s, lv).items()}},
        'runs': runs, 'solve_ms': int(1000 * sum(r['wall_s'] for r in runs)),
    }
    (out_dir / 'result.json').write_text(json.dumps(result, indent=2) + '\n')
    return result


def ring_down(port) -> dict:
    """How far the excited port's voltage had rung down when openEMS stopped: the largest |u| over the last
    5 % of the record against the largest |u| overall. NrTS is set far beyond any of these runs, so openEMS
    stops on its energy criterion; this records the evidence instead of assuming it."""
    t = np.asarray(port.u_data.ui_time[0])
    u = np.abs(np.asarray(port.u_data.ui_val[0]))
    tail = u[int(0.95 * len(u)):]
    return {'t_end_ns': round(float(t[-1]) * 1e9, 3), 'tail_db': round(float(20 * np.log10(tail.max() / u.max())), 1)}


def write_touchstone(path: Path, s: Structure, smat: np.ndarray, k: int) -> None:
    n = smat.shape[1]
    lines = [f'! openEMS {s.name} at ladder level {k}: ports ' + ', '.join(f'{i + 1} "{p.pid}"' for i, p in enumerate(s.ports)),
             '# GHz S RI R 50']
    for fk, m in zip(s.f_ghz, smat):
        order = [m[0, 0], m[1, 0], m[0, 1], m[1, 1]] if n == 2 else list(m.reshape(-1))
        lines.append(f'{fk:.6f} ' + ' '.join(f'{v.real:.9e} {v.imag:.9e}' for v in order))
    path.write_text('\n'.join(lines) + '\n')


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('project', type=Path)
    parser.add_argument('--level', type=int, default=1)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--threads', type=int, default=0)
    parser.add_argument('--dry', action='store_true', help='print the mesh and exit')
    a = parser.parse_args()
    project = json.loads(a.project.read_text())
    if a.dry:
        s = read_structure(project)
        lv = level(s, a.level)
        lines = mesh_lines(s, lv)
        print(lv, {k: len(v) for k, v in lines.items()}, 'cells', np.prod([len(v) - 1 for v in lines.values()]))
        return
    print(json.dumps(solve(project, a.level, a.out, a.threads), indent=1))


if __name__ == '__main__':
    main()
