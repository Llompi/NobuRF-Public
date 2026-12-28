"""The feed probe's two-port at each mesh, and whether the cut can stand in for the feed on the whole board.

Per level (core<N>/s.json from solve_cpu.ts), at 2.0, 2.44 and 3.0 GHz: the feed's capacitance seen at C8 with pad
ANT open and at pad ANT with C8 open (from Z11 and Z22), and its image impedance and electrical length seen from C8.
A converged feed keeps these as the mesh gets finer.

The cut check: the a619b4bd laptop run (a619b4bd-sweep.csv, from origin/claude/live-0.3.1-esp32thing-gpu, the whole
board at 0.267 mm fed at pad ANT; its project is Live's core6 project with only the port moved) less the 0.267 mm probe
seen at pad ANT, put back behind the probe's two-port, should give what the whole board reads fed at C8 at 0.267 mm
(the laptop's core6 run: 2.801 GHz, -8.88 dB) if the feed and the antenna meet at one node. It doesn't, so the probe's
numbers say how the feed itself converges, not by how much it moves the antenna's reading.

    python3 summarise.py      (writes summary.json)
"""
import json
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
Z0 = 50.0
AT_GHZ = (2.0, 2.44, 3.0)


def z_matrix(folder):
    s = json.loads((folder / 's.json').read_text())
    f = np.array(s['fGHz'])
    S = np.zeros((len(f), 2, 2), complex)
    for i in range(2):
        for j in range(2):
            S[:, i, j] = np.array(s['re'][i][j]) + 1j * np.array(s['im'][i][j])
    eye = np.eye(2)
    return f, np.array([Z0 * (eye + m) @ np.linalg.inv(eye - m) for m in S]), s


def best(f, db):
    b = int(np.argmin(db))
    fb = f[b]
    if 0 < b < len(f) - 1 and db[b - 1] - 2 * db[b] + db[b + 1] > 0:
        fb += 0.5 * (db[b - 1] - db[b + 1]) / (db[b - 1] - 2 * db[b] + db[b + 1]) * (f[1] - f[0])
    return round(float(fb), 4), round(float(db[b]), 2)


levels = []
for folder in sorted(HERE.glob('core*/'), key=lambda p: int(p.name[4:])):
    if not (folder / 's.json').exists():
        continue
    f, Z, s = z_matrix(folder)
    row = {'coreCells': int(folder.name[4:]), 'cellMm': round(1.6 / int(folder.name[4:]), 4), 'grid': [s['grid'][k] for k in ('nx', 'ny', 'nz')],
           'steps': [r['steps'] for r in s['runs']], 'decayDb': [round(r['energyDecayDb'], 1) for r in s['runs']], 'cpuSeconds': s['seconds'], 'at': {}}
    for ghz in AT_GHZ:
        k = int(np.argmin(np.abs(f - ghz)))
        z, w = Z[k], 2 * np.pi * f[k] * 1e9
        open_end, shorted = z[0, 0], z[0, 0] - z[0, 1] * z[1, 0] / z[1, 1]
        row['at'][f'{ghz:g}'] = {
            'capacitanceAtC8Pf': round(float(-1 / (w * open_end.imag) * 1e12), 4),
            'capacitanceAtAntPf': round(float(-1 / (w * z[1, 1].imag) * 1e12), 4),
            'imageOhm': round(float(np.sqrt(open_end * shorted).real), 2),
            'lengthDeg': round(float(np.degrees(np.arctanh(np.sqrt(shorted / open_end)).imag)), 2),
        }
    levels.append(row)
    a = row['at']['2.44']
    print(f"core{row['coreCells']} ({row['cellMm']} mm): at 2.44 GHz C at C8 {a['capacitanceAtC8Pf']} pF, at ANT {a['capacitanceAtAntPf']} pF, "
          f"image {a['imageOhm']} ohm, {a['lengthDeg']} deg; {row['steps']} steps, {row['cpuSeconds']:.0f} s")

sweep = np.loadtxt(HERE / 'a619b4bd-sweep.csv', delimiter=',', skiprows=1)
f6, Z6, _ = z_matrix(HERE / 'core6')
assert np.allclose(f6, sweep[:, 0], atol=1e-4)
z_antenna = 1 / (1 / (sweep[:, 1] + 1j * sweep[:, 2]) - 1 / Z6[:, 1, 1])
zin = Z6[:, 0, 0] - Z6[:, 0, 1] * Z6[:, 1, 0] / (Z6[:, 1, 1] + z_antenna)
cut = best(f6, 20 * np.log10(np.abs((zin - Z0) / (zin + Z0))))
print(f'cut check at 0.267 mm: {cut[0]} GHz, {cut[1]} dB, against the whole board fed at C8: 2.801 GHz, -8.88 dB')
(HERE / 'summary.json').write_text(json.dumps({'levels': levels, 'cutCheck': {'predictedAtC8': cut, 'wholeBoardAtC8': [2.801, -8.88]}}, indent=1) + '\n')
