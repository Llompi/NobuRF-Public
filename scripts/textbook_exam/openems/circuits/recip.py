"""Reciprocity of each run, in the S-parameters (50 ohm) rather than Z: |S21| vs |S12| in dB, and the
largest |S21 - S12| relative to max(|S21|, |S12|) where |S21| > -40 dB, with where it happens."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from analyze import s_matrix  # noqa: E402

for npz in sorted(Path(sys.argv[1]).glob("*.npz")):
    d = np.load(npz)
    f, V, I = d["f"] / 1e9, d["V"], d["I"]
    Z = np.array([V[k] @ np.linalg.inv(I[k]) for k in range(len(f))])
    S = s_matrix(Z, np.array([50.0] * Z.shape[-1]))
    worst = []
    zrel = []
    for i in range(Z.shape[-1]):
        for j in range(i + 1, Z.shape[-1]):
            a, b = S[:, i, j], S[:, j, i]
            m = np.maximum(np.abs(a), np.abs(b))
            ok = 20 * np.log10(m) > -40
            r = np.abs(a - b) / m
            k = int(np.argmax(np.where(ok, r, 0)))
            worst.append((f"S{i+1}{j+1}/S{j+1}{i+1}", round(float(r[k]), 4), round(float(f[k]), 3)))
            zr = np.abs(Z[:, i, j] - Z[:, j, i]) / np.abs(Z[:, i, j])
            kz = int(np.argmax(zr))
            zrel.append((round(float(zr[kz]), 3), round(float(f[kz]), 3), round(float(abs(Z[kz, i, j])), 3)))
    print(npz.stem, "S worst (pair, rel, GHz):", worst, "| Z worst (rel, GHz, |Zij|):", zrel)
