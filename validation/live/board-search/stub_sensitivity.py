# How much the open feed-line stub at Live's port could move the nRF52832 and Thing Dev readings once their parts
# are applied. Live puts the port at the antenna's feed pad, and the front copper toward the chip stays in the solve
# as an open stub (the parts that join it to the chip are left out). On the board that copper runs in series from
# the antenna to the first part. So: take the solved Z as antenna || open stub, take the stub off, put the same
# length back in series, then apply the parts (as match_network.ts does). The line's Z0 isn't known from the file
# (a pour runs 0.2 mm off one side), so a range is swept, eps_eff 3.0. A sensitivity, not a correction.
#   python3 -I validation/live/board-search/stub_sensitivity.py <dir holding nrf52832_live.out.json and thingdev_live.out.json>
import json, math, sys
runs = sys.argv[1]
C_MM_GHZ = 299.792458
EPS_EFF = 3.0
def par(a, b): return a * b / (a + b)
def z_open(z0, bl): return -1j * z0 / math.tan(bl)
def tline(zl, z0, bl): t = math.tan(bl); return z0 * (zl + 1j * z0 * t) / (z0 + 1j * zl * t)
cases = {
    # stubMm: routed length from the port to the first part's pad, from the board file; solvedStubMm: what the
    # solve may hold (Thing Dev: 1.1 mm if the 0.18 mm gap of paste jumper SJ3 stays open in the mesh, 5.6 if not).
    'nrf52832': dict(out='nrf52832_live.out.json', stubMm=7.7, solvedStubMm=(7.7,), chain=lambda z, w: par(1 / (1j * w * 0.8e-12), z + 1j * w * 3.9e-9), zs=None),
    'thingdev': dict(out='thingdev_live.out.json', stubMm=5.6, solvedStubMm=(1.1, 5.6), chain=lambda z, w: z + 1 / (1j * w * 5.6e-12), zs=39 + 6j),
}
for name, c in cases.items():
    d = json.load(open(f"{runs}/{c['out']}"))
    zs = c['zs'] if c['zs'] is not None else c['chain'](50, 2 * math.pi * 2.44e9).conjugate()  # nRF: what Nordic's network shows the chip with 50 ohm
    for z0 in (50, 70, 90):
        for solved in c['solvedStubMm']:
            rows = []
            for g, zr, zi in zip(d['fGHz'], d['zRe'], d['zIm']):
                beta = 2 * math.pi * g * math.sqrt(EPS_EFF) / C_MM_GHZ  # rad per mm
                zant = 1 / (1 / complex(zr, zi) - 1 / z_open(z0, beta * solved))
                zin = c['chain'](tline(zant, z0, beta * c['stubMm']), 2 * math.pi * g * 1e9)
                rows.append((g, 20 * math.log10(abs((zin - zs.conjugate()) / (zin + zs)))))
            best = min(rows, key=lambda r: r[1]); band = [r[1] for r in rows if 2.4 <= r[0] <= 2.4835]
            print(f'{name} Z0 {z0} ohm, stub in the solve {solved} mm: best {best[1]:.1f} dB at {best[0]:.3f} GHz, band {min(band):.1f} to {max(band):.1f} dB')
