"""
Writes scene.json for blender_scene.py: the log-periodic board's copper (from the example project) and NobuRF's
realized gain over the whole sphere at each far-field frequency (from validation/lpda/r1/far_field.json).

    python3 site/figures/lpda_render/prepare_scene.py <scene.json>
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
from build_lpda_figures import (BOARD_LENGTH_MM, BOARD_WIDTH_MM, CORE_THICKNESS_MM, EXAMPLE_DIRECTORY,  # noqa: E402
                                RESULTS_DIRECTORY, resolved_copper_mm)
from compare_with_measurement import realized_gain_offset_db  # noqa: E402


def realized_gain_grid_dbi(entry):
    offset_db = realized_gain_offset_db(entry)
    return [[round(directivity + offset_db, 2) for directivity in row] for row in entry["pattern"]["directivity_dbi"]]


def main(scene_path):
    project = json.loads((EXAMPLE_DIRECTORY / "abdulhameed2022-lpda.json").read_text())
    far_field = json.loads((RESULTS_DIRECTORY / "far_field.json").read_text())
    first = far_field["frequencies"][0]["pattern"]
    scene = {
        "board_mm": [BOARD_WIDTH_MM, BOARD_LENGTH_MM, CORE_THICKNESS_MM],
        "copper_mm": resolved_copper_mm(project),
        "theta_deg": first["theta_deg"],
        "phi_deg": first["phi_deg"],
        "patterns": [{"f_ghz": entry["f_ghz"], "realized_gain_dbi": realized_gain_grid_dbi(entry)} for entry in far_field["frequencies"]],
    }
    Path(scene_path).write_text(json.dumps(scene))
    print(f"wrote {scene_path}: {len(scene['patterns'])} frequencies")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: prepare_scene.py <scene.json>")
    main(sys.argv[1])
