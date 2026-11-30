"""
Draws the two figures of site/fem-3d/index.html as inline SVG and writes them between the
<!-- figure:NAME --> and <!-- /figure:NAME --> markers of that page.

    python3 site/figures/build_fem_3d_figures.py

Both figures show the edge-fed 5.8 GHz patch (examples/patch-5g8-graded.json) with a port as wide as
its feed line: the 3D FEM result (docs/validation/data/fem_driven_patch_sheet_port.s1p, written by
`noburf fem`) against openEMS at 0.25 mm with its own edge rule and with mesh lines on the copper
edges (docs/validation/data/openems_baseline_strip_r0.25_thirds.csv and _r0.25.csv).
Figure 1 is Re Z_in around the patch's resonance, Figure 2 is |S11| in dB. The plot helpers and
layouts are the ones of build_fem_figures.py.
"""
import csv
import math
from pathlib import Path

from build_fem_figures import LAYOUTS, Frame, axes, legend, polyline, svg_open, write_between

REPOSITORY = Path(__file__).parents[2]
PAGE_PATH = REPOSITORY / "site/fem-3d/index.html"
DATA = REPOSITORY / "docs/validation/data"
REFERENCE_OHM = 50
BAND_GHZ = (4.5, 6.5)


def read_touchstone_one_port(path):
    """(GHz, Z_in, |S11| dB) from a one-port Touchstone file in GHz and real/imaginary S."""
    points = []
    for line in path.read_text().splitlines():
        if not line.strip() or line.startswith(("!", "#")):
            continue
        ghz, real, imaginary = map(float, line.split())
        s11 = complex(real, imaginary)
        points.append((ghz, REFERENCE_OHM * (1 + s11) / (1 - s11), 20 * math.log10(abs(s11))))
    return points


def read_openems(path):
    with path.open() as file:
        return [(float(row["f_ghz"]), complex(float(row["zin_re"]), float(row["zin_im"])), float(row["s11_db"]))
                for row in csv.DictReader(file)]


SERIES = [
    ("3D FEM", read_touchstone_one_port(DATA / "fem_driven_patch_sheet_port.s1p")),
    ("openEMS, edge rule", read_openems(DATA / "openems_baseline_strip_r0.25_thirds.csv")),
    ("openEMS, on edges", read_openems(DATA / "openems_baseline_strip_r0.25.csv")),
]


def in_band(points):
    return [point for point in points if BAND_GHZ[0] - 1e-9 <= point[0] <= BAND_GHZ[1] + 1e-9]


def peak_of_real_part(points):
    """The resonance: the largest Re Z_in in the band (the band ends below the next peak near 7.2 GHz)."""
    return max(in_band(points), key=lambda point: point[1].real)


def dip(points):
    return min(in_band(points), key=lambda point: point[2])


def frequency_ticks(layout_name):
    step = 0.5 if layout_name == "wide" else 1.0
    count = round((BAND_GHZ[1] - BAND_GHZ[0]) / step)
    return [(BAND_GHZ[0] + step * index, f"{BAND_GHZ[0] + step * index:g}") for index in range(count + 1)]


def figure(name, layout_name, title, y_range, y_ticks, y_label, value):
    frame = Frame(LAYOUTS[layout_name], BAND_GHZ, y_range)
    parts = svg_open(name, layout_name, title)
    parts += axes(frame, frequency_ticks(layout_name), y_ticks, "Frequency (GHz)", y_label)
    entries = []
    for index, (label, points) in enumerate(SERIES):
        css = f"series series-{index + 1}"
        parts.append(polyline(frame, [(ghz, value(point)) for point in in_band(points) for ghz in [point[0]]], css))
        entries.append((css, None, label))
    parts += legend(layout_name, frame, entries)
    parts.append("</svg>")
    return parts


def describe(summary):
    return "; ".join(f"{label}: {text}" for label, text in summary)


def resistance_figure(layout_name):
    summary = [(label, f"peak {peak_of_real_part(points)[1].real:.0f} Ω at {peak_of_real_part(points)[0]:.3f} GHz")
               for label, points in SERIES]
    title = f"Input resistance of the edge-fed patch from 4.5 to 6.5 GHz, port as wide as the feed. {describe(summary)}."
    return figure("patch-resistance", layout_name, title, (0, 600),
                  [(value, f"{value}") for value in (0, 200, 400, 600)],
                  "Input resistance, Re Zin (Ω)", lambda point: point[1].real)


def return_loss_figure(layout_name):
    summary = [(label, f"dip {dip(points)[2]:.1f} dB".replace("-", "−") + f" at {dip(points)[0]:.3f} GHz") for label, points in SERIES]
    title = f"|S11| of the edge-fed patch from 4.5 to 6.5 GHz, port as wide as the feed. {describe(summary)}."
    return figure("patch-s11", layout_name, title, (-6, 0),
                  [(value, f"{value}".replace("-", "−")) for value in (-6, -4, -2, 0)],
                  "|S11| (dB)", lambda point: point[2])


def main():
    page = PAGE_PATH.read_text()
    page = write_between(page, "figure:patch-resistance", resistance_figure("wide") + resistance_figure("narrow"))
    page = write_between(page, "figure:patch-s11", return_loss_figure("wide") + return_loss_figure("narrow"))
    PAGE_PATH.write_text(page)
    for label, points in SERIES:
        peak, low = peak_of_real_part(points), dip(points)
        print(f"{label}: Re Z_in peak {peak[1].real:.0f} ohm at {peak[0]:.3f} GHz, dip {low[2]:.2f} dB at {low[0]:.3f} GHz")


if __name__ == "__main__":
    main()
