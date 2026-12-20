"""
Writes abdulhameed2022-lpda.json: the printed log-periodic biconical dipole array of
Abdulhameed and Kubik, "Design a Compact Printed Log-Periodic Biconical Dipole Array Antenna
for EMC Measurements", Electronics 11(18):2877, 2022, https://doi.org/10.3390/electronics11182877 (CC BY).

    python3 examples/lpda/build_abdulhameed2022.py

Every dimension comes from the paper's Table 1, its text and Figure 10. Three things the paper
does not give are read off Figure 10a and listed in README.md (neck width, where dipole 1 sits,
where the port sits). Nothing here was changed to move a result toward the measurement.

Coordinates: x across the board, y along the boom, origin at the board's center. The feed end,
with the short dipoles, is at +y. Dipole n has one arm on the top copper and one on the bottom
copper, on opposite sides of the boom; the side alternates from one dipole to the next.
"""
import json
from pathlib import Path

OUTPUT_PATH = Path(__file__).parent / "abdulhameed2022-lpda.json"

BOARD_WIDTH_MM = 160.0
BOARD_LENGTH_MM = 170.0
CORE_THICKNESS_MM = 1.58
TOP_BOOM_WIDTH_MM = 3.5
BOTTOM_BOOM_WIDTH_MM = 5.0

# Table 1, dipoles 1 (longest) to 12 (the extra dipole beside the feed). Arm length L is measured
# from the boom's edge; W is the arm's full width; d is the length of its taper from the neck to W.
# R is the center-to-center spacing from dipole n to dipole n + 1. Dipole 12 is a plain rectangle.
ARM_LENGTH_MM = [77.5, 65, 60, 55, 50, 45, 40, 31.8, 27.5, 21.2, 15, 10]
ARM_WIDTH_MM = [13, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 5]
SPACING_TO_NEXT_MM = [20, 19, 19, 17, 13.7, 12, 12, 12, 12, 12, 12]
TAPER_LENGTH_MM = [20, 30, 27.5, 13.75, 11.25, 11.25, 11.25, 5, 5, 5, 5, None]

# Not in the paper, read off Figure 10a (see README.md).
NECK_WIDTH_MM = 3.0
DIPOLE_1_CENTER_FROM_BOTTOM_EDGE_MM = ARM_WIDTH_MM[0] / 2  # dipole 1's outer edge on the board edge
PORT_FROM_TOP_EDGE_MM = 1.0


def mm(value):
    return f"{value:.4f} mm"


def arm_polygon(boom_half_width_mm, center_y_mm, length_mm, width_mm, taper_length_mm, side):
    """One arm reaching from the boom's center out to +x (side 1) or -x (side -1)."""
    edge_x = boom_half_width_mm
    tip_x = edge_x + length_mm
    half_width = width_mm / 2
    if taper_length_mm is None:
        outline = [(0, -half_width), (tip_x, -half_width), (tip_x, half_width), (0, half_width)]
        return [[mm(side * x), mm(center_y_mm + y)] for x, y in outline]
    taper_end_x = edge_x + taper_length_mm
    # The neck's corners follow the neck_w variable, so a reader can try another neck width in the workbench.
    neck_corner = lambda x, below: [mm(side * x), f"{center_y_mm:.4f} mm {'-' if below else '+'} neck_w / 2"]
    return [neck_corner(0, True), neck_corner(edge_x, True),
            [mm(side * taper_end_x), mm(center_y_mm - half_width)], [mm(side * tip_x), mm(center_y_mm - half_width)],
            [mm(side * tip_x), mm(center_y_mm + half_width)], [mm(side * taper_end_x), mm(center_y_mm + half_width)],
            neck_corner(edge_x, False), neck_corner(0, False)]


def centered_rectangle(width_mm, length_mm):
    half_width, half_length = width_mm / 2, length_mm / 2
    return [[mm(x), mm(y)] for x, y in
            [(-half_width, -half_length), (half_width, -half_length), (half_width, half_length), (-half_width, half_length)]]


def dipole_centers_y_mm():
    centers = [-BOARD_LENGTH_MM / 2 + DIPOLE_1_CENTER_FROM_BOTTOM_EDGE_MM]
    for spacing in SPACING_TO_NEXT_MM:
        centers.append(centers[-1] + spacing)
    return centers


def build_project():
    centers = dipole_centers_y_mm()
    top_shapes = [{"id": "boom_top", "op": "add", "polygon": centered_rectangle(TOP_BOOM_WIDTH_MM, BOARD_LENGTH_MM)}]
    bottom_shapes = [{"id": "boom_bottom", "op": "add", "polygon": centered_rectangle(BOTTOM_BOOM_WIDTH_MM, BOARD_LENGTH_MM)}]
    for index, center_y in enumerate(centers):
        top_side = 1 if index % 2 == 0 else -1  # Figure 10a: dipole 1's top arm points to +x
        dimensions = (ARM_LENGTH_MM[index], ARM_WIDTH_MM[index], TAPER_LENGTH_MM[index])
        top_shapes.append({"id": f"dipole_{index + 1}_top", "op": "add",
                           "polygon": arm_polygon(TOP_BOOM_WIDTH_MM / 2, center_y, *dimensions, top_side)})
        bottom_shapes.append({"id": f"dipole_{index + 1}_bottom", "op": "add",
                              "polygon": arm_polygon(BOTTOM_BOOM_WIDTH_MM / 2, center_y, *dimensions, -top_side)})

    copper_reach_y = max(abs(c) + w / 2 for c, w in zip(centers, ARM_WIDTH_MM))
    if copper_reach_y > BOARD_LENGTH_MM / 2:
        raise ValueError(f"the dipoles reach y = {copper_reach_y:.2f} mm, past the board's edge at {BOARD_LENGTH_MM / 2} mm")
    copper_reach_x = max(TOP_BOOM_WIDTH_MM, BOTTOM_BOOM_WIDTH_MM) / 2 + max(ARM_LENGTH_MM)
    if copper_reach_x > BOARD_WIDTH_MM / 2:
        raise ValueError(f"the arms reach x = {copper_reach_x:.2f} mm, past the board's edge at {BOARD_WIDTH_MM / 2} mm")

    far_field_ghz = [0.7, 1.0, 1.2, 1.5, 2.0, 2.4, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.25, 5.5, 6.0]
    return {
        "noburf_project": 1,
        "name": "abdulhameed2022-lpda",
        "variables": {"neck_w": {"value": mm(NECK_WIDTH_MM), "min": "1 mm", "max": "5 mm"}},
        "materials": {"fr4_paper": {"eps_r": 4.3, "tan_delta": 0.025}},
        "stackup": [
            {"type": "copper", "name": "bottom", "material": "copper"},
            {"type": "dielectric", "name": "core", "material": "fr4_paper", "thickness": mm(CORE_THICKNESS_MM)},
            {"type": "copper", "name": "top", "material": "copper"},
        ],
        "board": {"outline": centered_rectangle(BOARD_WIDTH_MM, BOARD_LENGTH_MM)},
        "geometry": {"bottom": bottom_shapes, "top": top_shapes},
        "ports": [{"id": "feed", "x": mm(0), "y": mm(BOARD_LENGTH_MM / 2 - PORT_FROM_TOP_EDGE_MM), "between": ["bottom", "top"],
                   "reference_impedance_ohm": 50}],
        "boundaries": {face: {"type": "pml", "cells": 8} for face in ["x_min", "x_max", "y_min", "y_max", "z_min", "z_max"]},
        "mesh": {
            "cell": "2 mm",
            "air_margin_cells": {"xy": 18, "below": 18, "above": 18},
            "graded": {"edge_cell": "0.5 mm", "dielectric_cells": 3, "max_growth": 1.3},
            "conformal": True,
        },
        "analysis": {"f_min_ghz": 0.4, "f_max_ghz": 6.6, "n_freq": 311, "loss_reference_ghz": 1.0,
                     "stop": {"energy_decay_db": 50, "max_steps": 120000}},
        "outputs": {"zin_at_ghz": [0.7, 1.5, 3.0, 5.0], "far_field_ghz": far_field_ghz},
    }


if __name__ == "__main__":
    OUTPUT_PATH.write_text(json.dumps(build_project(), indent=2) + "\n")
    print(f"wrote {OUTPUT_PATH}")
