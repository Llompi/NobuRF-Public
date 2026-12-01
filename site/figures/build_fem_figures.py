"""
Draws the two figures of site/fem-validation/index.html as inline SVG and writes them between the
<!-- figure:NAME --> and <!-- /figure:NAME --> markers of that page.

    python3 site/figures/build_fem_figures.py

Figure 1, stripline Z0 error against unknowns, reads docs/validation/data/fem_convergence.json
(written by scripts/validate/fem_convergence.ts). Figure 2, FDTD eps_eff against cell size on the
workbench line template, reads scripts/lab/fdtd_fem_gap_data/fdtd_s*.json (written by
scripts/lab/fdtd_fem_gap_fdtd.ts). Each figure is drawn wide for desktop and narrow for phones; the
page shows one with a media query and styles the marks with its own CSS classes, so both follow
light and dark mode.
"""
import json
import math
import re
from pathlib import Path

REPOSITORY = Path(__file__).parents[2]
PAGE_PATH = REPOSITORY / "site/fem-validation/index.html"
CONVERGENCE_PATH = REPOSITORY / "docs/validation/data/fem_convergence.json"
FDTD_GAP_DIRECTORY = REPOSITORY / "scripts/lab/fdtd_fem_gap_data"

# The like-for-like FEM reference of docs/fem.md section 4.5 at 2.45 GHz: the FDTD's own 23 mm board in
# an open box, the same material model, refine 1.
FEM_REFERENCE_EPS_EFF = 3.390
FDTD_CELL_SCALES = ["1", "0.707", "0.5", "0.354"]
FDTD_FIT_GHZ = 2.45
WORKBENCH_FIT_MARGIN_MM = 0
WIDER_FIT_MARGIN_MM = 4

LAYOUTS = {
    "wide": {"width": 720, "height": 420, "left": 84, "right": 200, "top": 30, "bottom": 70},
    "narrow": {"width": 420, "height": 460, "left": 66, "right": 20, "top": 30, "bottom": 176},
}


def minus(text):
    return text.replace("-", "−")


def number(value, digits):
    return minus(f"{value:.{digits}f}")


class Frame:
    """Maps data to the plot area of one layout."""

    def __init__(self, layout, x_range, y_range, x_log=False, y_log=False):
        self.layout = layout
        self.x_range, self.y_range = x_range, y_range
        self.x_log, self.y_log = x_log, y_log
        self.x0 = layout["left"]
        self.x1 = layout["width"] - layout["right"]
        self.y0 = layout["height"] - layout["bottom"]
        self.y1 = layout["top"]

    def _fraction(self, value, value_range, logarithmic):
        low, high = value_range
        if logarithmic:
            return (math.log10(value) - math.log10(low)) / (math.log10(high) - math.log10(low))
        return (value - low) / (high - low)

    def x(self, value):
        return self.x0 + (self.x1 - self.x0) * self._fraction(value, self.x_range, self.x_log)

    def y(self, value):
        return self.y0 + (self.y1 - self.y0) * self._fraction(value, self.y_range, self.y_log)


def svg_open(name, layout_name, title):
    layout = LAYOUTS[layout_name]
    title_id = f"{name}-title-{layout_name}"
    return [
        f'<svg class="plot plot-{layout_name}" viewBox="0 0 {layout["width"]} {layout["height"]}" role="img" aria-labelledby="{title_id}">',
        f'<title id="{title_id}">{title}</title>',
    ]


def axes(frame, x_ticks, y_ticks, x_label, y_label):
    parts = []
    for value, text in y_ticks:
        y = frame.y(value)
        parts.append(f'<line class="grid" x1="{frame.x0}" x2="{frame.x1}" y1="{y:.1f}" y2="{y:.1f}"/>')
        parts.append(f'<text class="tick" x="{frame.x0 - 10}" y="{y + 5:.1f}" text-anchor="end">{text}</text>')
    for value, text in x_ticks:
        x = frame.x(value)
        parts.append(f'<line class="axis" x1="{x:.1f}" x2="{x:.1f}" y1="{frame.y0}" y2="{frame.y0 + 6}"/>')
        parts.append(f'<text class="tick" x="{x:.1f}" y="{frame.y0 + 26}" text-anchor="middle">{text}</text>')
    parts.append(f'<line class="axis" x1="{frame.x0}" x2="{frame.x1}" y1="{frame.y0}" y2="{frame.y0}"/>')
    parts.append(f'<text class="axis-label" x="{(frame.x0 + frame.x1) / 2:.1f}" y="{frame.y0 + 54}" text-anchor="middle">{x_label}</text>')
    parts.append(f'<text class="axis-label" x="{frame.x0}" y="{frame.y1 - 12}" text-anchor="start">{y_label}</text>')
    return parts


def polyline(frame, points, css_class):
    path = " ".join(f"{'M' if index == 0 else 'L'}{frame.x(x):.1f} {frame.y(y):.1f}" for index, (x, y) in enumerate(points))
    return f'<path class="{css_class}" d="{path}"/>'


def markers(frame, points, css_class):
    return [f'<circle class="{css_class}" cx="{frame.x(x):.1f}" cy="{frame.y(y):.1f}" r="5"/>' for x, y in points]


def legend(layout_name, frame, entries):
    """Entries are (line class, marker class or None, text). Wide: a column right of the plot. Narrow: rows below."""
    parts = []
    for index, (line_class, marker_class, text) in enumerate(entries):
        if layout_name == "wide":
            x, y = frame.x1 + 18, frame.y1 + 20 + 30 * index
        else:
            x, y = frame.x0, frame.y0 + 78 + 24 * index
        parts.append(f'<line class="{line_class}" x1="{x}" x2="{x + 26}" y1="{y}" y2="{y}"/>')
        if marker_class:
            parts.append(f'<circle class="{marker_class}" cx="{x + 13}" cy="{y}" r="5"/>')
        parts.append(f'<text class="legend-text" x="{x + 36}" y="{y + 5}">{text}</text>')
    return parts


def convergence_figure(layout_name):
    data = json.loads(CONVERGENCE_PATH.read_text())
    lines = data["lines"]
    frame = Frame(LAYOUTS[layout_name], (2e4, 1e6), (0.03, 0.6), x_log=True, y_log=True)
    description = "; ".join(
        f"W/b {line['widthOverSpacing']:g}: " + ", ".join(f"{abs(run['errorPct']):.3f} % at {run['unknowns']:,} unknowns" for run in line["runs"])
        for line in lines
    )
    parts = svg_open("z0-convergence", layout_name, f"Stripline Z0 error against Cohn's exact value, falling as the mesh is refined. {description}.")
    x_ticks = [(2e4, "20k"), (1e5, "100k"), (1e6, "1M")]
    if layout_name == "wide":
        x_ticks = [(2e4, "20k"), (5e4, "50k"), (1e5, "100k"), (2e5, "200k"), (5e5, "500k"), (1e6, "1M")]
    parts += axes(frame, x_ticks, [(0.05, "0.05 %"), (0.1, "0.1 %"), (0.2, "0.2 %"), (0.5, "0.5 %")],
                  "Unknowns in the mesh", "Z0 error against Cohn's formula (reads low)")
    entries = []
    for index, line in enumerate(lines):
        points = [(run["unknowns"], abs(run["errorPct"])) for run in line["runs"]]
        parts.append(polyline(frame, points, f"series series-{index + 1}"))
        parts += markers(frame, points, f"marker marker-{index + 1}")
        entries.append((f"series series-{index + 1}", f"marker marker-{index + 1}", f"W/b {line['widthOverSpacing']:g}"))
    # A guide slope: the error halving cell size cuts by 2^1.5 is a line of slope -0.75 on these axes.
    # Drawn over one refinement, clear of the data, up and to the right.
    start_unknowns, start_error = 2.2e5, 0.45
    parts.append(polyline(frame, [(start_unknowns, start_error), (start_unknowns * 4, start_error / 2 ** 1.5)], "guide"))
    guide_x, guide_y = frame.x(start_unknowns * 2), frame.y(start_error / 2 ** 0.75)
    parts.append(f'<text class="guide-text" x="{guide_x + 8:.1f}" y="{guide_y - 6:.1f}">order 1.5</text>')
    parts += legend(layout_name, frame, entries)
    parts.append("</svg>")
    return parts


def fdtd_fit(scale, margin_mm):
    run = json.loads((FDTD_GAP_DIRECTORY / f"fdtd_s{scale}.json").read_text())
    fit = next(entry for entry in run["margins"] if entry["extraMarginMm"] == margin_mm)["fit"]
    return next(row["epsEff"] for row in fit if abs(row["fGHz"] - FDTD_FIT_GHZ) < 1e-9)


def straight_line_fit(points):
    count = len(points)
    mean_x = sum(x for x, _ in points) / count
    mean_y = sum(y for _, y in points) / count
    slope = sum((x - mean_x) * (y - mean_y) for x, y in points) / sum((x - mean_x) ** 2 for x, _ in points)
    return mean_y - slope * mean_x, slope


def fdtd_figure(layout_name):
    workbench = [(float(scale), fdtd_fit(scale, WORKBENCH_FIT_MARGIN_MM)) for scale in FDTD_CELL_SCALES]
    wider = [(float(scale), fdtd_fit(scale, WIDER_FIT_MARGIN_MM)) for scale in FDTD_CELL_SCALES]
    intercept, slope = straight_line_fit(wider)
    frame = Frame(LAYOUTS[layout_name], (0, 1.05), (3.380, 3.425))
    description = (
        "FDTD with the workbench's fit: " + ", ".join(f"{eps:.4f} at {scale:g}" for scale, eps in workbench)
        + ". FDTD with the fit 4 mm further from the ports: " + ", ".join(f"{eps:.4f} at {scale:g}" for scale, eps in wider)
        + f". A straight line through the second set reaches {intercept:.4f} at zero cell size. Cross-section solver: {FEM_REFERENCE_EPS_EFF:.3f}."
    )
    parts = svg_open("fdtd-onto-fem", layout_name, f"Effective permittivity of the workbench line at 2.45 GHz against FDTD cell size. {description}")
    parts += axes(frame, [(0, "0"), (0.354, "0.35"), (0.5, "0.5"), (0.707, "0.71"), (1, "1")],
                  [(value, f"{value:.3f}") for value in (3.38, 3.39, 3.40, 3.41, 3.42)],
                  "FDTD cell size, relative to the template's mesh", "εeff at 2.45 GHz")
    fem_y = frame.y(FEM_REFERENCE_EPS_EFF)
    parts.append(f'<line class="reference" x1="{frame.x0}" x2="{frame.x1}" y1="{fem_y:.1f}" y2="{fem_y:.1f}"/>')
    parts.append(f'<text class="reference-text" x="{frame.x(0.55):.1f}" y="{fem_y + 22:.1f}">cross-section, {FEM_REFERENCE_EPS_EFF:.3f}</text>')
    parts.append(polyline(frame, [(0, intercept), (wider[-1][0], intercept + slope * wider[-1][0])], "guide"))
    parts.append(polyline(frame, workbench, "series series-1"))
    parts += markers(frame, workbench, "marker marker-1")
    parts.append(polyline(frame, wider, "series series-2"))
    parts += markers(frame, wider, "marker marker-2")
    parts += legend(layout_name, frame, [
        ("series series-1", "marker marker-1", "FDTD, workbench fit"),
        ("series series-2", "marker marker-2", "FDTD, fit 4 mm in"),
        ("guide", None, "straight-line fit"),
        ("reference", None, "cross-section"),
    ])
    parts.append("</svg>")
    return parts, intercept


def convergence_rows():
    """The table under Figure 1, so its numbers can be read without the plot."""
    rows = []
    for line in json.loads(CONVERGENCE_PATH.read_text())["lines"]:
        cells = "".join(f"<td>{number(run['errorPct'], 3)}&nbsp;%</td>" for run in line["runs"])
        rows.append(f"<tr><th scope=\"row\">{line['widthOverSpacing']:g}</th>{cells}<td>{line['observedOrder']:.1f}</td></tr>")
    return rows


def write_between(page, marker, lines):
    block = "\n".join([f"<!-- {marker} -->", *lines, f"<!-- /{marker} -->"])
    pattern = re.compile(rf"<!-- {re.escape(marker)} -->.*?<!-- /{re.escape(marker)} -->", re.S)
    if not pattern.search(page):
        raise SystemExit(f"{PAGE_PATH} has no <!-- {marker} --> markers")
    return pattern.sub(lambda _: block, page)


def main():
    page = PAGE_PATH.read_text()
    page = write_between(page, "figure:z0-convergence", convergence_figure("wide") + convergence_figure("narrow"))
    page = write_between(page, "table:z0-convergence", convergence_rows())
    wide, intercept = fdtd_figure("wide")
    narrow, _ = fdtd_figure("narrow")
    page = write_between(page, "figure:fdtd-onto-fem", wide + narrow)
    PAGE_PATH.write_text(page)
    print(f"wrote {PAGE_PATH}; FDTD straight-line fit reaches {intercept:.4f} at zero cell size")


if __name__ == "__main__":
    main()
