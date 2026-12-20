"""
Draws the figures of the log-periodic guide (site/log-periodic-antenna/index.html) as inline SVG and writes them
between its <!-- figure:NAME --> and <!-- /figure:NAME --> markers.

    python3 site/figures/build_lpda_figures.py

Inputs: the project file and the paper's measured data in examples/lpda/, and NobuRF's solve of that project in
validation/lpda/r1/ (s11.s1p as written by `noburf solve`, and gain.csv from examples/lpda/compare_with_measurement.py
--csv). The SVG uses the page's colors through currentColor and CSS variables, so it follows light and dark.
"""
import json
import re
import sys
from pathlib import Path

from build_figures import minus

FIGURES_DIRECTORY = Path(__file__).parent
REPOSITORY = FIGURES_DIRECTORY.parents[1]
EXAMPLE_DIRECTORY = REPOSITORY / "examples/lpda"
RESULTS_DIRECTORY = REPOSITORY / "validation/lpda/r1"
PAGE_PATH = REPOSITORY / "site/log-periodic-antenna/index.html"

sys.path.insert(0, str(EXAMPLE_DIRECTORY))
from build_abdulhameed2022 import (ARM_LENGTH_MM, BOARD_LENGTH_MM, BOARD_WIDTH_MM, BOTTOM_BOOM_WIDTH_MM,  # noqa: E402
                                   CORE_THICKNESS_MM, TOP_BOOM_WIDTH_MM)
from compare_with_measurement import TRACE_STEP_GHZ, read_reference_csv, read_touchstone_s11_db  # noqa: E402

NOBURF_STYLE = 'style="stroke:var(--accent)" stroke-width="2.25" fill="none"'
NOBURF_DOT_STYLE = 'style="fill:var(--accent)"'
NOBURF_HOLLOW_STYLE = 'style="stroke:var(--accent);fill:var(--page)" stroke-width="2"'
MEASURED_STYLE = 'stroke="currentColor" stroke-width="1.5" fill="none"'
MEASURED_DOT_STYLE = 'fill="currentColor"'
CST_STYLE = 'style="stroke:var(--ink-muted)" stroke-width="1.25" stroke-dasharray="5 3" fill="none"'
COPPER_TOP = "#b88a3c"
COPPER_BOTTOM = "#2b8fb0"


class Chart:
    """A line chart in a 640 x 340 viewBox with frequency across and a value up."""

    def __init__(self, x_range, y_range, x_ticks, y_ticks, y_label):
        self.left, self.right, self.top, self.bottom = 64, 624, 16, 296
        self.x_range, self.y_range = x_range, y_range
        self.parts = []
        for tick in y_ticks:
            y = self.y(tick)
            self.parts.append(f'<line x1="{self.left}" x2="{self.right}" y1="{y:.1f}" y2="{y:.1f}" style="stroke:var(--rule)"/>')
            self.parts.append(f'<text x="{self.left - 8}" y="{y + 5:.1f}" text-anchor="end" class="label-muted">{minus(f"{tick:g}")}</text>')
        for tick in x_ticks:
            x = self.x(tick)
            self.parts.append(f'<text x="{x:.1f}" y="{self.bottom + 22}" text-anchor="middle" class="label-muted">{tick:g}</text>')
        self.parts.append(f'<line x1="{self.left}" x2="{self.right}" y1="{self.bottom}" y2="{self.bottom}" stroke="currentColor"/>')
        self.parts.append(f'<text x="{(self.left + self.right) / 2}" y="{self.bottom + 42}" text-anchor="middle" class="label-muted">Frequency (GHz)</text>')
        self.parts.append(f'<text x="16" y="{(self.top + self.bottom) / 2}" text-anchor="middle" class="label-muted" '
                          f'transform="rotate(-90 16 {(self.top + self.bottom) / 2})">{y_label}</text>')

    def x(self, value):
        low, high = self.x_range
        return self.left + (value - low) / (high - low) * (self.right - self.left)

    def y(self, value):
        low, high = self.y_range
        if not low <= value <= high:
            raise ValueError(f"{value} lies outside the chart's range {low} to {high}")
        return self.bottom - (value - low) / (high - low) * (self.bottom - self.top)

    def line(self, points, style):
        joined = " ".join(f"{self.x(x_value):.1f},{self.y(y_value):.1f}" for x_value, y_value in points)
        self.parts.append(f'<polyline points="{joined}" {style}/>')

    def smooth_line(self, points, style):
        """A Catmull-Rom curve through every point, drawn as cubic Beziers. Only for traced data on a coarse grid,
        where straight segments between hand-read points look more jagged than the plot they came from."""
        pixels = [(self.x(x_value), self.y(y_value)) for x_value, y_value in points]
        commands = [f"M{pixels[0][0]:.1f},{pixels[0][1]:.1f}"]
        for index in range(len(pixels) - 1):
            before = pixels[max(index - 1, 0)]
            start, end = pixels[index], pixels[index + 1]
            after = pixels[min(index + 2, len(pixels) - 1)]
            first_control = (start[0] + (end[0] - before[0]) / 6, start[1] + (end[1] - before[1]) / 6)
            second_control = (end[0] - (after[0] - start[0]) / 6, end[1] - (after[1] - start[1]) / 6)
            commands.append(f"C{first_control[0]:.1f},{first_control[1]:.1f} {second_control[0]:.1f},{second_control[1]:.1f} {end[0]:.1f},{end[1]:.1f}")
        self.parts.append(f'<path d="{" ".join(commands)}" {style}/>')

    def markers(self, points, style, radius=3.2):
        for x_value, y_value in points:
            self.parts.append(f'<circle cx="{self.x(x_value):.1f}" cy="{self.y(y_value):.1f}" r="{radius}" {style}/>')

    def legend(self, entries, x, y):
        """entries: (label, line style or None, marker style or None); the key is a short line, a dot, or both."""
        for index, (label, line_style, marker_style) in enumerate(entries):
            row_y = y + index * 22
            if line_style:
                self.parts.append(f'<line x1="{x}" x2="{x + 30}" y1="{row_y - 5}" y2="{row_y - 5}" {line_style}/>')
            if marker_style:
                self.parts.append(f'<circle cx="{x + 15}" cy="{row_y - 5}" r="3.2" {marker_style}/>')
            self.parts.append(f'<text x="{x + 38}" y="{row_y}">{label}</text>')

    def svg(self, title_id, title, description):
        return svg_document(350, title_id, title, description, self.parts)


def svg_document(height, title_id, title, description, parts):
    return (f'<svg viewBox="0 0 640 {height}" role="img" aria-labelledby="{title_id}-title {title_id}-desc">\n'
            f'  <title id="{title_id}-title">{title}</title>\n  <desc id="{title_id}-desc">{description}</desc>\n  '
            + "\n  ".join(parts) + "\n</svg>")


def runs_without_gaps(points):
    """Split traced points where the trace has a gap, so no curve is drawn where nothing was traced."""
    runs = [[points[0]]]
    for before, after in zip(points, points[1:]):
        if after[0] - before[0] > TRACE_STEP_GHZ * 1.5:
            runs.append([])
        runs[-1].append(after)
    return runs


def s11_figure():
    frequencies_ghz, noburf_db = read_touchstone_s11_db(RESULTS_DIRECTORY / "s11.s1p")
    traced = read_reference_csv(EXAMPLE_DIRECTORY / "measured-s11-abdulhameed2022.csv")
    measured = [(float(r["f_ghz"]), float(r["measured_s11_db"])) for r in traced if r["measured_s11_db"]]
    chart = Chart((0.5, 6.5), (-40, 0), [1, 2, 3, 4, 5, 6], [0, -10, -20, -30, -40], "|S11| (dB)")
    limit_y = chart.y(-10)
    chart.parts.append(f'<rect x="{chart.left}" y="{limit_y:.1f}" width="{chart.right - chart.left}" height="{chart.bottom - limit_y:.1f}" '
                       f'fill="currentColor" fill-opacity="0.04"/>')
    chart.parts.append(f'<line x1="{chart.left}" x2="{chart.right}" y1="{limit_y:.1f}" y2="{limit_y:.1f}" stroke="currentColor" stroke-width="1"/>')
    for run in runs_without_gaps([(float(r["f_ghz"]), float(r["cst_s11_db"])) for r in traced if r["cst_s11_db"]]):
        if len(run) > 1:  # the CST curve has no dots, so a lone point would draw nothing either way
            chart.smooth_line(run, CST_STYLE)
    for run in runs_without_gaps(measured):
        if len(run) > 1:  # a lone traced point shows as its dot alone
            chart.smooth_line(run, MEASURED_STYLE)
    chart.markers(measured, MEASURED_DOT_STYLE, radius=1.6)
    chart.line([(f, v) for f, v in zip(frequencies_ghz, noburf_db) if 0.5 <= f <= 6.5], NOBURF_STYLE)
    chart.legend([("NobuRF, this guide's solve", NOBURF_STYLE, None), ("Real prototype, measured", MEASURED_STYLE, None),
                  ("Authors' simulation, CST", CST_STYLE, None)],
                 x=chart.x(3.0), y=chart.y(-32))
    return chart.svg("lpda-s11", "Reflection of the log-periodic antenna: NobuRF, the real prototype and the authors' CST model",
                     "S11 in dB from 0.5 to 6.5 GHz: NobuRF's solve as a thick line, the real prototype's measurement as small dots "
                     "joined by a smooth line, and the authors' CST model dashed, with the -10 dB line that marks the working band shaded below.")


BEAM_ON_BOOM_LIMIT_DEG = 20  # a peak within this angle of +y counts as the beam pointing along the boom


def gain_figure():
    measured = [(float(r["f_ghz"]), float(r["measured_realized_gain_dbi"])) for r in read_reference_csv(EXAMPLE_DIRECTORY / "measured-gain-abdulhameed2022.csv")]
    noburf_rows = [(float(r["f_ghz"]), float(r["realized_gain_to_feed_end_dbi"]), float(r["peak_realized_gain_dbi"]), int(r["peak_angle_off_boom_deg"]))
                   for r in read_reference_csv(RESULTS_DIRECTORY / "gain.csv")]
    chart = Chart((0.5, 6.5), (-6, 12), [1, 2, 3, 4, 5, 6], [-6, -3, 0, 3, 6, 9, 12], "Realized gain (dBi)")
    along_boom = [(frequency_ghz, gain_dbi) for frequency_ghz, gain_dbi, _, _ in noburf_rows]
    for frequency_ghz, gain_dbi, peak_dbi, angle_off_boom_deg in noburf_rows:
        if angle_off_boom_deg <= BEAM_ON_BOOM_LIMIT_DEG:
            continue
        x = chart.x(frequency_ghz)
        chart.parts.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{chart.y(gain_dbi):.1f}" y2="{chart.y(peak_dbi):.1f}" '
                           f'style="stroke:var(--accent)" stroke-width="1" stroke-dasharray="2 3"/>')
        chart.markers([(frequency_ghz, peak_dbi)], NOBURF_HOLLOW_STYLE)
        # The angle goes under its hollow dot, on the dotted line, unless the along-boom dot is too close below.
        if peak_dbi - gain_dbi > 2.5:
            label_position = f'x="{x:.1f}" y="{chart.y(peak_dbi) + 20:.1f}" text-anchor="middle"'
        else:
            label_position = f'x="{x + 8:.1f}" y="{chart.y(peak_dbi) + 4:.1f}" text-anchor="start"'
        chart.parts.append(f'<text {label_position} class="label-muted" '
                           f'style="font-size:12px;paint-order:stroke;stroke:var(--page);stroke-width:4px">{angle_off_boom_deg}°</text>')
    chart.smooth_line(measured, MEASURED_STYLE)
    chart.markers(measured, MEASURED_DOT_STYLE, radius=2.4)
    chart.line(along_boom, NOBURF_STYLE)
    chart.markers(along_boom, NOBURF_DOT_STYLE)
    chart.legend([("Real prototype, measured along the boom", MEASURED_STYLE, MEASURED_DOT_STYLE),
                  ("NobuRF, along the boom", NOBURF_STYLE, NOBURF_DOT_STYLE),
                  ("NobuRF, where its beam tilts: strongest gain, angle off the boom", None, NOBURF_HOLLOW_STYLE)],
                 x=chart.x(0.65), y=chart.y(11.3))
    return chart.svg("lpda-gain", "Realized gain along the boom, NobuRF against the real prototype",
                     "Realized gain in dBi from 0.7 to 6 GHz. A thick line with dots: NobuRF's gain along the boom. "
                     "Black dots joined by a smooth line: the real prototype's measured gain along the boom. "
                     "The two run together from 1 to 2.5 GHz. At 3 GHz and from 4 GHz up NobuRF's beam tilts off the boom, "
                     "so its gain along the boom drops; there a hollow dot shows its strongest gain, labeled with the tilt in degrees.")


def length_mm(text, neck_w_mm=None):
    """A length from the project file in mm. The generator writes every length as "<number> mm" or
    "<number> mm + neck_w / 2" and its minus form, and nothing else."""
    match = re.fullmatch(r"(-?[0-9.]+) mm(?: ([+-]) neck_w / 2)?", text)
    if not match:
        raise ValueError(f"unexpected length {text!r}")
    number, sign = float(match[1]), match[2]
    if sign is None:
        return number
    if neck_w_mm is None:
        raise ValueError(f"{text!r} needs neck_w")
    return number + (neck_w_mm / 2 if sign == "+" else -neck_w_mm / 2)


def resolved_copper_mm(project):
    """Each copper layer's shapes as lists of (x, y) in mm."""
    neck_w_mm = length_mm(project["variables"]["neck_w"]["value"])
    return {layer: [[(length_mm(x, neck_w_mm), length_mm(y, neck_w_mm)) for x, y in shape["polygon"]] for shape in shapes]
            for layer, shapes in project["geometry"].items()}


def geometry_figure():
    project = json.loads((EXAMPLE_DIRECTORY / "abdulhameed2022-lpda.json").read_text())
    copper_mm = resolved_copper_mm(project)
    scale = 2.0  # px per mm, drawn with +y (the feed end) up
    def point(x_mm, y_mm):
        return f"{(x_mm + BOARD_WIDTH_MM / 2) * scale + 20:.1f},{(BOARD_LENGTH_MM / 2 - y_mm) * scale + 20:.1f}"

    parts = [f'<rect x="20" y="20" width="{BOARD_WIDTH_MM * scale}" height="{BOARD_LENGTH_MM * scale}" fill="currentColor" fill-opacity="0.08" stroke="currentColor" stroke-opacity="0.4"/>']
    for layer, color, opacity in (("bottom", COPPER_BOTTOM, 0.9), ("top", COPPER_TOP, 0.95)):
        for polygon in copper_mm[layer]:
            parts.append(f'<polygon points="{" ".join(point(x, y) for x, y in polygon)}" fill="{color}" fill-opacity="{opacity}"/>')
    port = project["ports"][0]
    px, py = point(length_mm(port["x"]), length_mm(port["y"])).split(",")
    parts.append(f'<circle cx="{px}" cy="{py}" r="5" fill="none" stroke="currentColor" stroke-width="2"/>')
    label_x = 20 + BOARD_WIDTH_MM * scale + 24
    parts += [
        f'<text x="{label_x}" y="40">Feed: the coax goes on here</text>',
        f'<text x="{label_x}" y="62" class="label-muted">short dipoles, high frequencies</text>',
        f'<text x="{label_x}" y="320">Longest dipole: 2 × {ARM_LENGTH_MM[0]:g} mm</text>',
        f'<text x="{label_x}" y="342" class="label-muted">sets the lowest frequency</text>',
        f'<rect x="{label_x}" y="150" width="18" height="12" fill="{COPPER_TOP}"/><text x="{label_x + 26}" y="161">Top copper, {TOP_BOOM_WIDTH_MM:g} mm boom</text>',
        f'<rect x="{label_x}" y="176" width="18" height="12" fill="{COPPER_BOTTOM}"/><text x="{label_x + 26}" y="187">Bottom copper, {BOTTOM_BOOM_WIDTH_MM:g} mm boom</text>',
        f'<text x="{label_x}" y="216" class="label-muted">FR-4, {CORE_THICKNESS_MM:g} mm, {BOARD_WIDTH_MM:g} × {BOARD_LENGTH_MM:g} mm</text>',
    ]
    return svg_document(380, "lpda-geometry", "The printed log-periodic antenna",
                        "Top view of the board: a vertical boom down the middle with twelve bow-tie arms on each copper layer, "
                        "top copper in gold and bottom copper in blue, longest at the bottom and shortest at the top beside the feed, "
                        "alternating left and right between the two layers.", parts)


def write_figure(page_text, name, svg):
    pattern = re.compile(rf"(<!-- figure:{name} -->\n)(.*?)(\s*<!-- /figure:{name} -->)", re.S)
    page_text, count = pattern.subn(lambda m: m.group(1) + svg + m.group(3), page_text)
    if count != 1:
        raise ValueError(f"expected one pair of <!-- figure:{name} --> markers in {PAGE_PATH}, found {count}")
    return page_text


if __name__ == "__main__":
    page = PAGE_PATH.read_text()
    for name, build in (("lpda-geometry", geometry_figure), ("lpda-s11", s11_figure), ("lpda-gain", gain_figure)):
        page = write_figure(page, name, build())
    PAGE_PATH.write_text(page)
    print(f"wrote 3 figures into {PAGE_PATH}")
