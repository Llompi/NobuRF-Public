"""
Turns one frequency of solve_field_volume.ts's output into what blender_fields.py draws, following the
near-field look of NobuRF Live's near-field view (src/live/device/near_field_view.ts, from commit ab589a9):

  - shells: surfaces of equal strength of Ex, the field along the dipoles, the polarization the antenna radiates
    (it carries most of |E| from about 40 mm above the board; nearer the copper Ey and Ez are as strong), at PHASES points through one
    RF cycle, two levels for plus (drawn orange) and two for minus (teal), on a square-root squashed scale;
  - arrows: E on a sheet ARROW_HEIGHT_MM above the top copper, one per ARROW_STEP_MM, at the same phases.

    python3 site/figures/lpda_render/prepare_fields.py <field-volume dir> <GHz> <fields.json>

The field at phase p is Re(E e^{j 2 pi p}); every value is divided by the 99.5th percentile of |E| in the air
above the board and square-rooted with its sign kept, so the levels sit where the field is still clear of
the copper and nothing scales up over the cycle: the shells move, they do not grow.
"""
import json
import sys
from pathlib import Path

import numpy as np
from skimage.measure import marching_cubes

sys.path.insert(0, str(Path(__file__).parent.parent))
from build_lpda_figures import BOARD_LENGTH_MM, BOARD_WIDTH_MM  # noqa: E402

PHASES = 36
SHELL_LEVELS = (0.4, 0.58)  # squashed levels: the outer one catches the wave leaving the board, the inner one the strong field near it
SMALLEST_SHELL_TRIANGLES = 300  # drop specks of shell smaller than this, which read as noise
ARROW_HEIGHT_MM, ARROW_STEP_MM, ARROW_FLOOR = 4.0, 5.0, 0.12  # as NobuRF Live's arrow sheet
SCALE_PERCENTILE = 99.5


def read_volume(directory, frequency_ghz):
    meta = json.loads((Path(directory) / "field-volume.json").read_text())
    frequencies = [round(f, 6) for f in meta["frequencies_ghz"]]
    if round(frequency_ghz, 6) not in frequencies:
        raise ValueError(f"{directory} holds {frequencies} GHz, not {frequency_ghz}")
    shape = (len(meta["z_mm"]), len(meta["y_mm"]), len(meta["x_mm"]))
    raw = np.fromfile(Path(directory) / "field-volume.f32", dtype=np.float32)
    per_component = 2 * shape[0] * shape[1] * shape[2]
    if raw.size != len(frequencies) * 3 * per_component:
        raise ValueError(f"field-volume.f32 holds {raw.size} values, the json describes {len(frequencies) * 3 * per_component}")
    start = frequencies.index(round(frequency_ghz, 6)) * 3 * per_component
    phasors = [raw[start + c * per_component: start + (c + 1) * per_component].reshape(2, *shape) for c in range(3)]
    e = np.stack([p[0] + 1j * p[1] for p in phasors])  # component, z, y, x
    return meta, e, [np.asarray(meta[f"{axis}_mm"]) for axis in ("x", "y", "z")]


def at_phase(phasor, phase):
    """Re(phasor e^{j 2 pi phase}), the solver's e^{+j w t} convention."""
    return (phasor * np.exp(2j * np.pi * phase)).real


def squash(values, scale):
    return np.sign(values) * np.sqrt(np.minimum(np.abs(values) / scale, 1.0))


def without_specks(faces, vertex_count):
    """The faces of the surface's connected pieces that have at least SMALLEST_SHELL_TRIANGLES triangles."""
    parent = np.arange(vertex_count)

    def root(v):
        while parent[v] != v:
            parent[v] = parent[parent[v]]
            v = parent[v]
        return v

    for a, b, c in faces:
        for u, w in ((a, b), (b, c)):
            ru, rw = root(u), root(w)
            if ru != rw:
                parent[ru] = rw
    piece = np.array([root(a) for a in faces[:, 0]])
    pieces, counts = np.unique(piece, return_counts=True)
    return faces[np.isin(piece, pieces[counts >= SMALLEST_SHELL_TRIANGLES])]


def shells(ex, scale, x_mm, y_mm, z_mm, phase):
    """Each level's surface as {"sign", "level", "vertices" (mm, flat), "faces" (flat)}; marching cubes on the
    node grid, then node indices to mm by interpolating the (graded) node coordinates."""
    field = squash(at_phase(ex, phase), scale)
    surfaces = []
    for sign in (1, -1):
        for level in SHELL_LEVELS:
            if (sign * field).max() <= level:
                continue
            vertices, faces, _, _ = marching_cubes(sign * field, level=level)
            faces = without_specks(faces, len(vertices))
            mm = np.column_stack([np.interp(vertices[:, 2], np.arange(len(x_mm)), x_mm),
                                  np.interp(vertices[:, 1], np.arange(len(y_mm)), y_mm),
                                  np.interp(vertices[:, 0], np.arange(len(z_mm)), z_mm)])
            surfaces.append({"sign": sign, "level": level, "vertices": np.round(mm, 2).ravel().tolist(), "faces": faces.ravel().tolist()})
    return surfaces


def arrow_sheet(e, scale, x_mm, y_mm, z_mm, board_top_mm, board_half_width_mm, board_half_length_mm):
    """Arrow positions over the board and, per phase, each arrow's E (squashed length, unit direction)."""
    k = int(np.argmin(np.abs(z_mm - (board_top_mm + ARROW_HEIGHT_MM))))
    xs = np.arange(-board_half_width_mm, board_half_width_mm + 1e-9, ARROW_STEP_MM)
    ys = np.arange(-board_half_length_mm, board_half_length_mm + 1e-9, ARROW_STEP_MM)
    ix = [int(np.argmin(np.abs(x_mm - x))) for x in xs]
    iy = [int(np.argmin(np.abs(y_mm - y))) for y in ys]
    plane = e[:, k][:, iy][:, :, ix]  # component, y, x
    frames = []
    for phase in np.arange(PHASES) / PHASES:
        vector = at_phase(plane, phase)
        strength = np.minimum(np.linalg.norm(vector, axis=0) / scale, 1.0) ** 0.5
        direction = vector / np.maximum(np.linalg.norm(vector, axis=0), 1e-30)
        frames.append([[round(float(strength[j, i]), 3), *(round(float(c), 3) for c in direction[:, j, i])]
                       for j in range(len(iy)) for i in range(len(ix))])
    return {"height_mm": round(float(z_mm[k] - board_top_mm), 2), "floor": ARROW_FLOOR,
            "positions_mm": [[round(float(x_mm[i]), 2), round(float(y_mm[j]), 2)] for j in iy for i in ix], "frames": frames}


def main(directory, frequency_ghz, out_path):
    meta, e, (x_mm, y_mm, z_mm) = read_volume(directory, frequency_ghz)
    board_top_mm = meta["board_top_z_mm"]
    above = z_mm > board_top_mm + ARROW_HEIGHT_MM / 2
    scale = float(np.percentile(np.linalg.norm(np.abs(e[:, above]), axis=0), SCALE_PERCENTILE))
    out = {
        "frequency_ghz": frequency_ghz, "board_top_mm": board_top_mm, "phases": PHASES,
        "shell_levels": list(SHELL_LEVELS),
        "shells": [shells(e[0], scale, x_mm, y_mm, z_mm, phase) for phase in np.arange(PHASES) / PHASES],
        "arrows": arrow_sheet(e, scale, x_mm, y_mm, z_mm, board_top_mm, BOARD_WIDTH_MM / 2, BOARD_LENGTH_MM / 2),
        "source": {"project": meta["project"], "steps": meta["steps"], "energy_decay_db": meta["energy_decay_db"], "solver": meta["solver"]},
    }
    Path(out_path).write_text(json.dumps(out))
    triangles = sum(len(s["faces"]) // 3 for frame in out["shells"] for s in frame)
    print(f"wrote {out_path}: {PHASES} phases, {triangles // PHASES} shell triangles per phase, {len(out['arrows']['positions_mm'])} arrows")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: prepare_fields.py <field-volume dir> <GHz> <fields.json>")
    main(sys.argv[1], float(sys.argv[2]), sys.argv[3])
