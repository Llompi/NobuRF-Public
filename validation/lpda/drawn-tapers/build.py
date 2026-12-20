"""
Writes project.json: the example with the taper lengths read off the paper's Figure 10a in place of Table 1's,
for the dipoles where the two disagree, on the 3 mm mesh of validation/lpda/coarse-3mm so the two compare directly.

    python3 validation/lpda/drawn-tapers/build.py

Figure 10a is drawn at about 6.73 px/mm (the 160 mm board edge to edge). Measured from the drawing, from the boom
edge to where each arm reaches its full width: dipole 1 20.5 mm (Table 1: 20), 3 27.5 (27.5), 4 20.8 (13.75),
5 18.1 (11.25), 7 11.4 (11.25), 8 12.6 (5), 9 12.8 (5), 10 12.5 (5), 11 7.9 (5). Dipoles 2 and 6 are hidden by
the drawing's arrows and keep Table 1. The drawing also shows every W near 8 mm, where Table 1 gives 10 and 13,
so it is not fully to scale; this run only asks how much the taper reading matters.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parents[2] / "examples/lpda"))
import build_abdulhameed2022 as generator  # noqa: E402

DRAWN_TAPER_LENGTH_MM = {4: 20.8, 5: 18.1, 8: 12.6, 9: 12.8, 10: 12.5, 11: 7.9}  # dipole number: length

taper_lengths = list(generator.TAPER_LENGTH_MM)
for dipole_number, length_mm in DRAWN_TAPER_LENGTH_MM.items():
    taper_lengths[dipole_number - 1] = length_mm
generator.TAPER_LENGTH_MM = taper_lengths

coarse = json.loads((HERE.parent / "coarse-3mm/project.json").read_text())
project = generator.build_project()
project["name"] = "abdulhameed2022-lpda-drawn-tapers"
project["mesh"] = coarse["mesh"]
project["analysis"] = coarse["analysis"]
project["outputs"] = coarse["outputs"]
(HERE / "project.json").write_text(json.dumps(project, indent=2) + "\n")
print(f"wrote {HERE / 'project.json'}")
