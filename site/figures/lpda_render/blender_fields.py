"""
Renders the log-periodic board with NobuRF's near field over it, in the look of NobuRF Live's near-field view
(src/live/device/near_field_view.ts, from commit ab589a9): see-through shells of equal field strength rising off the board for wide
shots, arrows on a sheet just above the copper for close ones, and the far-field beam as a faint outline.

    blender -b -P site/figures/lpda_render/blender_fields.py -- <scene.json> <fields.json> <out dir> <width> <samples> wide|close [<phase> ...]

scene.json from prepare_scene.py (board, copper, far-field patterns); fields.json from prepare_fields.py (one
frequency's shells and arrows through an RF cycle). Writes <shot>-<phase>.png for each phase index asked for,
or for every phase. The shells and arrows move through the cycle in place; nothing grows over time.
"""
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).parent))
from blender_scene import MM, add_board, add_lights_and_camera, add_lobe, add_mesh, clear_scene, faint_glow_material  # noqa: E402

PLUS_COLOR, MINUS_COLOR = (1.0, 0.36, 0.05), (0.02, 0.62, 0.58)  # as NobuRF Live: orange for plus, teal for minus
OUTER_SHELL_ALPHA, INNER_SHELL_ALPHA = 0.35, 0.7  # the inner (stronger) shell reads more solid than the outer one
WARM_STOPS = [(0.0, (0.024, 0.001, 0.001)), (0.25, (0.32, 0.006, 0.004)), (0.5, (0.85, 0.09, 0.009)),
              (0.75, (1.0, 0.40, 0.056)), (1.0, (1.0, 0.89, 0.60))]  # NobuRF Live's warm arrow ramp, linear color
CAMERAS = {  # location and look-at point, Blender units (0.1 mm)
    "wide": ((21.0, -23.0, 19.0), (0.0, -1.5, 1.0)),
    "close": ((9.5, -13.0, 6.5), (0.0, -1.0, 0.0)),
}


def warm(x):
    x = min(1.0, max(0.0, x))
    for (x0, c0), (x1, c1) in zip(WARM_STOPS, WARM_STOPS[1:]):
        if x <= x1:
            u = (x - x0) / (x1 - x0)
            return tuple(a + (b - a) * u for a, b in zip(c0, c1))
    return WARM_STOPS[-1][1]


def to_scene(x_mm, y_mm, z_mm, board_top_mm):
    return (x_mm * MM, y_mm * MM, (z_mm - board_top_mm) * MM)


def add_shells(fields, phase):
    vertices, faces, colors = [], [], []
    for surface in fields["shells"][phase]:
        points = surface["vertices"]
        offset = len(vertices)
        color = PLUS_COLOR if surface["sign"] > 0 else MINUS_COLOR
        alpha = INNER_SHELL_ALPHA if surface["level"] == max(fields["shell_levels"]) else OUTER_SHELL_ALPHA
        for n in range(0, len(points), 3):
            point = points[n:n + 3]
            vertices.append(to_scene(*point, fields["board_top_mm"]))
            colors.append((*color, alpha))
        triangles = surface["faces"]
        faces += [[offset + triangles[n], offset + triangles[n + 1], offset + triangles[n + 2]] for n in range(0, len(triangles), 3)]
    if not faces:
        raise ValueError(f"phase {phase} has no shell surface at all")
    shells = add_mesh("shells", vertices, faces, faint_glow_material("Shells", "shell_color", base_alpha=0.45, rim_alpha=1.0, strength=1.6))
    layer = shells.data.color_attributes.new("shell_color", "FLOAT_COLOR", "POINT")
    for index, color in enumerate(colors):
        layer.data[index].color = color
    for polygon in shells.data.polygons:
        polygon.use_smooth = True


def add_arrows(fields, phase):
    """One cone per sheet point, pointing along E at this phase, longer and warmer where the field is stronger."""
    arrows = fields["arrows"]
    height = arrows["height_mm"] + fields["board_top_mm"]
    segments = 10
    base_ring = [(math.cos(2 * math.pi * s / segments), math.sin(2 * math.pi * s / segments)) for s in range(segments)]
    vertices, faces, colors = [], [], []
    for (x_mm, y_mm), (strength, *direction) in zip(arrows["positions_mm"], arrows["frames"][phase]):
        if strength < arrows["floor"]:
            continue
        size = 0.3 + 1.0 * strength
        length, radius = 3.4 * size * MM, 0.75 * size * MM
        axis = Vector(direction).normalized()
        rotation = axis.to_track_quat("Z", "Y").to_matrix()
        centre = Vector(to_scene(x_mm, y_mm, height, fields["board_top_mm"])) - axis * (length / 2)
        offset = len(vertices)
        for cx, cy in base_ring:
            vertices.append(tuple(centre + rotation @ Vector((cx * radius, cy * radius, 0.0))))
        vertices.append(tuple(centre + axis * length))
        vertices.append(tuple(centre))
        tip, bottom = offset + segments, offset + segments + 1
        for s in range(segments):
            a, b = offset + s, offset + (s + 1) % segments
            faces += [[a, b, tip], [b, a, bottom]]
        colors += [(*warm(strength), 1.0)] * (segments + 2)
    mat = bpy.data.materials.new("Arrows")
    mat.use_nodes = True
    principled = mat.node_tree.nodes["Principled BSDF"]
    attribute = mat.node_tree.nodes.new("ShaderNodeAttribute")
    attribute.attribute_name = "arrow_color"
    mat.node_tree.links.new(attribute.outputs["Color"], principled.inputs["Base Color"])
    mat.node_tree.links.new(attribute.outputs["Color"], principled.inputs["Emission Color"])
    principled.inputs["Emission Strength"].default_value = 1.2
    principled.inputs["Roughness"].default_value = 0.45
    mesh = add_mesh("arrows", vertices, faces, mat)
    layer = mesh.data.color_attributes.new("arrow_color", "FLOAT_COLOR", "POINT")
    for index, color in enumerate(colors):
        layer.data[index].color = color


def aim_camera(shot):
    location, target = CAMERAS[shot]
    camera = bpy.context.scene.camera
    camera.location = location
    camera.rotation_euler = (Vector(target) - Vector(location)).to_track_quat("-Z", "Y").to_euler()


def main():
    arguments = sys.argv[sys.argv.index("--") + 1:]
    scene_path, fields_path, output_directory = arguments[0], arguments[1], Path(arguments[2])
    width, samples, shot = int(arguments[3]), int(arguments[4]), arguments[5]
    if shot not in CAMERAS:
        raise ValueError(f"shot {shot!r}: expected one of {sorted(CAMERAS)}")
    scene = json.loads(Path(scene_path).read_text())
    fields = json.loads(Path(fields_path).read_text())
    phases = [int(value) for value in arguments[6:]] or list(range(fields["phases"]))
    patterns = [p for p in scene["patterns"] if abs(p["f_ghz"] - fields["frequency_ghz"]) < 1e-6]
    if len(patterns) != 1:
        raise ValueError(f"scene.json has no far-field pattern at {fields['frequency_ghz']} GHz")
    output_directory.mkdir(parents=True, exist_ok=True)
    for phase in phases:
        clear_scene()
        add_board(scene)
        if shot == "wide":
            add_shells(fields, phase)
            add_lobe(scene, patterns[0])
        else:
            add_arrows(fields, phase)
        add_lights_and_camera(width, samples)
        aim_camera(shot)
        bpy.context.scene.render.filepath = str(output_directory / f"{shot}-{phase:02d}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
