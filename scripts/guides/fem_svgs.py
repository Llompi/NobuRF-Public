"""Inline SVGs for the FEM guide (pasted into site/solve-with-fem/index.html): the board seen from the top, and S11 of the tab vs the 1.43M solve vs ideal lines.
Data: bench/fem/workbench-ooc-2026-12-05/in-tab-on-disk.s2p, the five S11 values of the 1.43M-unknown `noburf fem`
solve (16 threads, 5 passes; the release's evidence run, copied into `cli` below),
ideal lines from Hammerstad-Jensen (same formulas as the README's comparison.png).
usage: python3 scripts/guides/fem_svgs.py <repo root> <out dir>  -> board.svg, chart.svg"""
import cmath, math, sys

REPO = sys.argv[1]
OUT = sys.argv[2]

# --- data -------------------------------------------------------------------
tab = []
for line in open(f'{REPO}/bench/fem/workbench-ooc-2026-12-05/in-tab-on-disk.s2p'):
    if line[0] in '!#' or not line.strip():
        continue
    v = [float(x) for x in line.split()]
    tab.append((v[0], 20 * math.log10(abs(complex(v[1], v[2])))))
cli = [(2.5, -3.81), (2.75, -3.75), (3.0, -3.76), (3.25, -3.83), (3.5, -3.99)]

h, er, c0 = 0.813e-3, 3.55, 299792458.0
def hj(w):
    u = w / h
    a = 1 + math.log((u**4 + (u / 52) ** 2) / (u**4 + 0.432)) / 49 + math.log(1 + (u / 18.1) ** 3) / 18.7
    b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053
    ee = (er + 1) / 2 + (er - 1) / 2 * (1 + 10 / u) ** (-a * b)
    f = 6 + (2 * math.pi - 6) * math.exp(-((30.666 / u) ** 0.7528))
    z = 60 / math.sqrt(ee) * math.log(f / u + math.sqrt(1 + (2 / u) ** 2))
    return z, ee
z2, e2 = hj(5.5676e-3)
L = 14.3202e-3
ideal = []
for i in range(41):
    f = 2.5e9 + i * 25e6
    bl = 2 * math.pi * f * math.sqrt(e2) / c0 * L
    A, B, C, D = math.cos(bl), 1j * z2 * math.sin(bl), 1j * math.sin(bl) / z2, math.cos(bl)
    z0 = 50
    s11 = (A + B / z0 - C * z0 - D) / (A + B / z0 + C * z0 + D)
    ideal.append((f / 1e9, 20 * math.log10(abs(s11))))
print('section', round(z2, 2), 'ohm, eeff', round(e2, 3), 'ideal at 3 GHz', round(ideal[20][1], 3), 'tab at 3', [t for t in tab if abs(t[0] - 3) < 1e-6])

# --- chart ------------------------------------------------------------------
W, H = 600, 330
x0, x1, y0, y1 = 78, 470, 30, 280  # plot box
fmin, fmax, dbmax, dbmin = 2.5, 3.5, -3.4, -4.7
X = lambda f: x0 + (f - fmin) / (fmax - fmin) * (x1 - x0)
Y = lambda d: y0 + (dbmax - d) / (dbmax - dbmin) * (y1 - y0)
path = lambda pts: 'M' + ' L'.join(f'{X(f):.1f} {Y(d):.1f}' for f, d in pts)
s = []
s.append(f'<svg viewBox="0 0 {W} {H}" role="img" aria-labelledby="s11-title s11-desc" class="chart">')
s.append('<title id="s11-title">S11 of the wide-section line, 2.5 to 3.5 GHz</title>')
s.append('<desc id="s11-desc">Three curves. FEM in a tab at 425,000 unknowns runs from −4.2 dB at 2.5 GHz to −4.6 dB at 3.5 GHz. '
         'FEM at 1.43 million unknowns, five points, runs from −3.8 dB to −4.0 dB, −3.76 dB at 3 GHz. '
         'Ideal transmission lines run from −3.7 dB to −3.5 dB at 3 GHz and back to −3.7 dB. The tab sits 0.4 dB below the larger solve at 2.5 GHz and 0.65 dB below at 3.5 GHz, 0.6 dB at 3 GHz.</desc>')
for d in [-3.5, -3.75, -4.0, -4.25, -4.5]:
    s.append(f'<line x1="{x0}" x2="{x1}" y1="{Y(d):.1f}" y2="{Y(d):.1f}" class="grid"/>')
for d in [-3.5, -4.0, -4.5]:
    s.append(f'<text x="{x0 - 8}" y="{Y(d) + 5:.1f}" text-anchor="end" class="tick">{d:g}</text>'.replace('>-', '>−'))
for f in [2.5, 2.75, 3.0, 3.25, 3.5]:
    s.append(f'<text x="{X(f):.1f}" y="{y1 + 22}" text-anchor="middle" class="tick">{f:g}</text>')
s.append(f'<text x="{x1}" y="{y1 + 44}" text-anchor="end" class="label-muted">GHz</text>')
s.append(f'<text x="{x0 - 8}" y="{y0 - 8}" text-anchor="end" class="label-muted">S11, dB</text>')
s.append(f'<line x1="{X(3):.1f}" x2="{X(3):.1f}" y1="{y0}" y2="{y1}" class="grid"/>')
s.append(f'<path d="{path(ideal)}" class="s-ideal"/>')
s.append(f'<path d="{path(cli)}" class="s-cli"/>')
for f, d in cli:
    s.append(f'<circle cx="{X(f):.1f}" cy="{Y(d):.1f}" r="4.5" class="m-cli"/>')
s.append(f'<path d="{path(tab)}" class="s-tab"/>')
# direct labels at the right end
lab = [(ideal[-1][1], 'Ideal lines'), (cli[-1][1], '1.43M unknowns'), (tab[-1][1], 'Tab, 425k')]
for d, text in lab:
    s.append(f'<text x="{x1 + 10}" y="{Y(d) + 5:.1f}">{text}</text>')
# the gap at 3 GHz
yt, yc = Y([t for t in tab if abs(t[0] - 3) < 1e-6][0][1]), Y(-3.76)
s.append(f'<line x1="{X(3) + 10:.1f}" x2="{X(3) + 10:.1f}" y1="{yc + 6:.1f}" y2="{yt - 6:.1f}" class="gap"/>')
s.append(f'<text x="{X(3) + 18:.1f}" y="{(yc + yt) / 2 + 5:.1f}" class="label-muted">0.6 dB</text>')
s.append('</svg>')
chart = '\n'.join(s)

# --- board, top view ----------------------------------------------------------
BW, BH = 560, 320
sc = 13.6  # px per mm
cx, cy = BW / 2, 140
R = lambda x, y, w, hh, cls: f'<rect x="{cx + x * sc:.1f}" y="{cy - (y + hh) * sc:.1f}" width="{w * sc:.1f}" height="{hh * sc:.1f}" class="{cls}"/>'
b = [f'<svg viewBox="0 0 {BW} {BH}" role="img" aria-labelledby="board-title board-desc">',
     '<title id="board-title">The wide-section line from above</title>',
     '<desc id="board-desc">A 38.3 by 17.6 mm board. A 1.82 mm wide, 50 ohm line runs 10 mm from port 1 on the left, widens to a 5.57 mm wide, 14.3 mm long section of about 22 ohms, narrows again and runs 10 mm to port 2 on the right. Ground covers the whole back.</desc>',
     R(-19.16, -8.78, 38.32, 17.57, 'sub'),
     R(-17.16, -0.909, 10, 1.819, 'cu'), R(-7.16, -2.784, 14.32, 5.568, 'cu'), R(7.16, -0.909, 10, 1.819, 'cu')]
for px, name in [(-17.16, '1'), (17.16, '2')]:
    b.append(f'<line x1="{cx + px * sc:.1f}" x2="{cx + px * sc:.1f}" y1="{cy - 0.909 * sc:.1f}" y2="{cy + 0.909 * sc:.1f}" class="port"/>')
    b.append(f'<text x="{cx + px * sc + (-10 if name == "1" else 10):.1f}" y="{cy + 5:.1f}" text-anchor="{"end" if name == "1" else "start"}" style="font-weight:600">{name}</text>')
dim = lambda x1_, x2_, y, text: (f'<line x1="{cx + x1_ * sc:.1f}" x2="{cx + x2_ * sc:.1f}" y1="{y}" y2="{y}" class="dim"/>'
                                   f'<line x1="{cx + x1_ * sc:.1f}" x2="{cx + x1_ * sc:.1f}" y1="{y - 5}" y2="{y + 5}" class="dim"/>'
                                   f'<line x1="{cx + x2_ * sc:.1f}" x2="{cx + x2_ * sc:.1f}" y1="{y - 5}" y2="{y + 5}" class="dim"/>'
                                   f'<text x="{cx + (x1_ + x2_) / 2 * sc:.1f}" y="{y + 32}" text-anchor="middle" class="label-muted">{text}</text>')
b.append(dim(-7.16, 7.16, cy + 8.78 * sc + 16, '14.3 mm, about 22 Ω'))
b.append(f'<text x="{cx - 16.6 * sc:.1f}" y="{cy + 0.909 * sc + 26:.1f}" class="label-muted">1.82 mm<tspan x="{cx - 16.6 * sc:.1f}" dy="26">50 Ω</tspan></text>')
b.append(f'<text x="{cx:.1f}" y="{cy - 3.7 * sc:.1f}" text-anchor="middle" class="label-muted">5.57 mm wide</text>')
b.append('</svg>')
board = '\n'.join(b)
open(f'{OUT}/chart.svg', 'w').write(chart)
open(f'{OUT}/board.svg', 'w').write(board)
