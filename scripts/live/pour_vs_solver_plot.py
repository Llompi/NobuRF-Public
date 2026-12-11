"""Plot validation/live/pour-vs-solver.json (written by scripts/live/pour_vs_solver.ts).

    python3 scripts/live/pour_vs_solver_plot.py   ->  validation/live/pour-vs-solver.svg
"""
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

root = Path(__file__).resolve().parents[2]
rows = json.loads((root / "validation/live/pour-vs-solver.json").read_text())["rows"]
fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4))
families = sorted({(r["id"].split("-")[0], r["sides"]) for r in rows if r["id"].count("-") == 1 or r["sides"] != "ring"})
marks = {"demo": "o", "thick": "s"}
for fam, sides in families:
    sel = sorted([r for r in rows if r["id"].startswith(fam) and r["sides"] == sides and not r["id"].endswith(("-fine", "-fence1"))], key=lambda r: r["gapOverH"])
    if not sel:
        continue
    label = f"{fam} patch, {'pour all round' if sides == 'ring' else 'beside long edges only'}"
    x = [r["gapOverH"] for r in sel]
    m = marks.get(fam, "^")
    a.plot(x, [r["solverShiftPct"] for r in sel], m + "-", color="#2b6cb0", label=f"solver: {label}")
    a.plot(x, [r["estimateShiftPct"] for r in sel], m + "--", color="#9b2c8c", label=f"estimate: {label}")
    q = [r for r in sel if r["solverQRatio"]]
    b.plot([r["gapOverH"] for r in q], [100 * (r["solverQRatio"] - 1) for r in q], m + "-", color="#2b6cb0")
    b.plot([r["gapOverH"] for r in q], [100 * (r["estimateQRatio"] - 1) for r in q], m + "--", color="#9b2c8c")
for ax in (a, b):
    ax.set_xscale("log")
    ax.set_xlabel("gap / substrate height")
    ax.grid(alpha=0.3)
    ax.axhline(0, color="#888", lw=0.8)
a.set_ylabel("resonance shift from the pour, %")
b.set_ylabel("loaded Q change from the pour, %")
a.legend(fontsize=7)
fig.suptitle("Stitched copper pour near a patch: Live estimate vs full NobuRF solver", fontsize=11)
fig.tight_layout()
fig.savefig(root / "validation/live/pour-vs-solver.svg")
print("wrote validation/live/pour-vs-solver.svg")
