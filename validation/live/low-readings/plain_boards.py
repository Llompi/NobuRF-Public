"""Two copied 2.4 GHz antennas on plain boards, one thing changed at a time, solved with independent_fdtd.py.

  python3 plain_boards.py [--threads 4]     writes results/plain-boards.json and prints a row per board
  python3 plain_boards.py --write DIR       writes TI's two dongle boards as NobuRF project files, to solve with NobuRF

TI's antenna is the copper of KiCad's Texas_SWRA117D_2.4GHz_Right. SparkFun's is the polygon of the ESP32 Thing's
TRACE_ANTENNA_2.4GHZ_25.7MM_TUNED package. y runs from the antenna into the ground on both.
"""
import argparse, json
from multiprocessing import Pool
from pathlib import Path
from independent_fdtd import solve

TI = [(2.45,-2.51),(4.45,-2.51),(4.45,-5.15),(7.15,-5.15),(7.15,-2.51),(9.15,-2.51),(9.15,-5.15),(11.85,-5.15),(11.85,-0.71),(11.35,-0.71),(11.35,-4.65),(9.65,-4.65),(9.65,-2.01),(6.65,-2.01),(6.65,-4.65),(4.95,-4.65),(4.95,-2.01),(1.95,-2.01),(1.95,-4.65),(0.25,-4.65),(0.25,0.25),(-0.25,0.25),(-0.25,-4.65),(-1.65,-4.65),(-1.65,0.25),(-2.55,0.25),(-2.55,-5.15),(2.45,-5.15)]
SPARKFUN = [(-0.23,0),(-0.23,2.28),(-0.73,2.69),(-3.88,2.69),(-3.88,3.9),(-2.88,3.9),(-2.88,4.7),(-8.68,4.7),(-8.68,2.03),(-0.68,2.03),(-0.68,0),(-1.68,0),(-1.68,0.7),(-2.88,0.7),(-2.88,0),(-3.88,0),(-3.88,0.74),(-10.86,0.74),(-10.86,6.91),(13.831,6.91),(13.831,5.7),(-1.68,5.7),(-1.68,3.9),(-0.68,3.9),(-0.68,3.29),(0.23,2.53),(0.23,0)]
mm = lambda v: f'{round(v, 4)} mm'
polygon = lambda points: [[mm(x), mm(y)] for x, y in points]
box = lambda x0, y0, x1, y1: [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
add = lambda name, points: {'id': name, 'op': 'add', 'polygon': polygon(points)}
cut = lambda name, points: {'id': name, 'op': 'cut', 'polygon': polygon(points)}

def project(name, thickness, eps_r, outline, bottom, top, vias, port):
    cells = {1.0: 4, 1.6: 6}[thickness]; pml = {'type': 'pml', 'cells': 8}; air = round(12.3 / (thickness / cells))
    return {'noburf_project': 1, 'name': name, 'variables': {}, 'materials': {'core': {'eps_r': eps_r, 'tan_delta': 0.02}},
            'stackup': [{'type': 'copper', 'name': 'bottom', 'material': 'pec'}, {'type': 'dielectric', 'name': 'core', 'material': 'core', 'thickness': mm(thickness)}, {'type': 'copper', 'name': 'top', 'material': 'pec'}],
            'board': {'outline': polygon(outline)}, 'geometry': {'bottom': bottom, 'top': top},
            'ports': [{'id': 'feed', 'x': mm(port[0]), 'y': mm(port[1]), 'between': ['bottom', 'top'], 'reference_impedance_ohm': 50}],
            'vias': [{'id': f'via-{n}', 'x': mm(x), 'y': mm(y), 'drill': '0.3 mm', 'between': ['bottom', 'top']} for n, (x, y) in enumerate(vias)],
            'boundaries': {face: pml for face in ('x_min', 'x_max', 'y_min', 'y_max', 'z_min', 'z_max')}, 'mesh': {'cell': mm(thickness / cells), 'air_margin_cells': {'xy': air, 'below': air, 'above': air}, 'conformal': True},
            'analysis': {'f_min_ghz': 1.464, 'f_max_ghz': 3.416, 'n_freq': 201, 'loss_reference_ghz': 2.44, 'stop': {'energy_decay_db': 40, 'max_steps': 60000}}, 'outputs': {'zin_at_ghz': [2.44]}}

def ti(name, thickness=1.0, eps_r=4.5, beside=0.4, beyond=0.2, ground=44.0, port_y=0.0):
    x0, x1, y0 = -2.55 - beside, 11.85 + beside, -5.15 - beyond
    top = [add('antenna', TI), add('ground', box(x0, .25, x1, ground)), cut('feed-gap', box(-.75, .25, .75, .75)), add('antenna-again', TI), add('short', box(-2.55, 0, -1.65, .6))]
    vias = [(x, y / 10) for y in range(15, round(ground * 10) - 5, 25) for x in (-3.5, -2.1, 1.4, 3.5, 5.8, 8.1, 10.4, 12.6) if x0 + .3 < x < x1 - .3]
    return project(name, thickness, eps_r, box(x0, y0, x1, ground), [add('ground', box(x0, -.6, x1, ground))], top, vias, (0, port_y))

def sparkfun(name, thickness=1.6, eps_r=4.4, feed_line=4.8, ground=51.6):
    x0, x1, edge = -11.176, 14.224, .2; far = edge - ground
    top = [add('ground', box(x0 + .5, far, x1 - .5, edge)), cut('feed-gap', box(-.6, -feed_line - .6, .6, edge)), add('antenna', SPARKFUN), add('short-1', box(-1.68, -.3, -.68, .3)), add('short-2', box(-3.88, -.3, -2.88, .3)), add('feed-line', box(-.23, -feed_line - .23, .23, .1))]
    vias = [(x, -.6 - 2.5 * k) for k in range(20) if -.6 - 2.5 * k > far + .5 for x in (-10, -7, -4, -1.2, 1.2, 4, 7, 10, 13)]
    return project(name, thickness, eps_r, box(x0, far - .5, x1, 7.49), [add('ground', box(x0 + .5, far, x1 - .5, edge))], top, vias, (0, -feed_line))

BOARDS = [
    ti('TI, dongle: 1.0 mm, 44 mm ground, board edge close round the antenna'), ti('TI, dongle but 1.6 mm', 1.6), ti('TI, 1.4 mm more board beside, 0.65 mm beyond', beside=1.4, beyond=.85),
    ti('TI, 30 mm ground', ground=30.0), ti('TI, 60 mm ground', ground=60.0), ti('TI, 1.6 mm and 20 mm ground', 1.6, ground=20.0), ti('TI, eps_r 4.2', eps_r=4.2),
    sparkfun('SparkFun, fed at the antenna pad', feed_line=0.0), sparkfun('SparkFun, fed 4.8 mm back, where C8 sits'), sparkfun('SparkFun, fed at C8, eps_r 4.8', eps_r=4.8),
    sparkfun('SparkFun, fed at C8, 43 mm ground', ground=43.0), sparkfun('SparkFun, fed at C8, 60 mm ground', ground=60.0),
]

def solved(board): return board['name'], solve(board, threads=1)[0]
if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('--threads', type=int, default=4); ap.add_argument('--write'); a = ap.parse_args()
    if a.write:
        # NobuRF takes a port only where copper runs a cell either way through its mesh node: 0.28 mm up the feed leg on the 1.6 mm mesh.
        for file, board in {'ti-dongle-1mm': ti('ti-dongle-1mm'), 'ti-dongle-1p6mm': ti('ti-dongle-1p6mm', 1.6, port_y=-.28)}.items(): (Path(a.write) / f'{file}.json').write_text(json.dumps(board, indent=1) + '\n')
    else:
        with Pool(a.threads) as pool: rows = dict(pool.imap(solved, BOARDS))
        for name, row in rows.items(): print(f"{name:75s} {row['best_ghz']:.2f} GHz {row['best_db']:6.1f} dB, matched {row['matched_ghz']}, 2.40 to 2.48 GHz {row['in_band_db']}")
        (Path(__file__).parent / 'results' / 'plain-boards.json').write_text(json.dumps(rows, indent=1) + '\n')
