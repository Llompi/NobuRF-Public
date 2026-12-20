"""
Renders the log-periodic board with NobuRF's radiation pattern over it, in Blender (Cycles).

    blender -b -P site/figures/lpda_render/blender_scene.py -- <scene.json> <output directory> <width> <samples> [<GHz> ...]

scene.json comes from prepare_scene.py. One PNG per frequency, named beam-<GHz>.png; with no frequencies given,
every frequency in scene.json. The lobe's radius follows realized gain in dB on one fixed scale, so its size
can be compared from frame to frame: 0 at REFERENCE_FLOOR_DBI and LOBE_RADIUS_AT_TOP_OF_SCALE at TOP_OF_SCALE_DBI.
"""
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

MM = 0.1  # Blender units per millimeter
REFERENCE_FLOOR_DBI = -4.0
TOP_OF_SCALE_DBI = 10.0
LOBE_RADIUS_AT_TOP_OF_SCALE = 13.0  # Blender units; the board is 16 by 17
LOBE_CORE_ALPHA, LOBE_RIM_ALPHA = 0.025, 0.4  # a faint beam: the board shows through all but its outline
COPPER_THICKNESS = 0.006
# No two copper faces may share a plane, or Cycles draws black marks where they overlap: the boom stands a hair
# off the board, and the arms that overlap it start a hair further out and stop a hair short of its outer face.
COPPER_GAP = 0.0004


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, base_color, metallic=0.0, roughness=0.5, alpha=1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    principled = mat.node_tree.nodes["Principled BSDF"]
    principled.inputs["Base Color"].default_value = (*base_color, 1.0)
    principled.inputs["Metallic"].default_value = metallic
    principled.inputs["Roughness"].default_value = roughness
    principled.inputs["Alpha"].default_value = alpha
    if alpha < 1.0:
        mat.blend_method = "BLEND"
    return mat


def add_mesh(name, vertices, faces, mat):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def add_prism(name, polygon_mm, z_bottom, z_top, mat):
    """A flat polygon extruded between two heights (a copper shape or the board)."""
    ring = [(x * MM, y * MM) for x, y in polygon_mm]
    count = len(ring)
    vertices = [(x, y, z_bottom) for x, y in ring] + [(x, y, z_top) for x, y in ring]
    faces = [list(range(count))[::-1], list(range(count, 2 * count))]
    faces += [[i, (i + 1) % count, count + (i + 1) % count, count + i] for i in range(count)]
    return add_mesh(name, vertices, faces, mat)


def add_board(scene):
    width_mm, length_mm, thickness_mm = scene["board_mm"]
    half_w, half_l = width_mm / 2, length_mm / 2
    fr4 = material("FR-4", (0.10, 0.24, 0.20), roughness=0.5, alpha=0.62)
    copper = material("Copper", (0.96, 0.64, 0.38), metallic=0.85, roughness=0.32)
    thickness = thickness_mm * MM
    for layer in ("top", "bottom"):
        boom_ys = [y for _, y in scene["copper_mm"][layer][0]]
        if max(boom_ys) - min(boom_ys) < length_mm - 1e-6:
            raise ValueError(f"the first {layer} shape should be the boom, running the board's full length")
    add_prism("board", [(-half_w, -half_l), (half_w, -half_l), (half_w, half_l), (-half_w, half_l)], -thickness, 0.0, fr4)
    boom_span = (COPPER_GAP, COPPER_THICKNESS + 2 * COPPER_GAP)  # away from the board's face
    arm_span = (2 * COPPER_GAP, COPPER_THICKNESS + COPPER_GAP)
    for layer, face_z, outward in (("top", 0.0, 1.0), ("bottom", -thickness, -1.0)):
        for index, polygon in enumerate(scene["copper_mm"][layer]):
            near, far = boom_span if index == 0 else arm_span
            heights = sorted((face_z + outward * near, face_z + outward * far))
            add_prism(f"{layer}_{index}", polygon, *heights, copper)


def fraction_of_scale(gain_dbi):
    return min(1.0, max(0.0, (gain_dbi - REFERENCE_FLOOR_DBI) / (TOP_OF_SCALE_DBI - REFERENCE_FLOOR_DBI)))


def lobe_radius(gain_dbi):
    return fraction_of_scale(gain_dbi) * LOBE_RADIUS_AT_TOP_OF_SCALE


def gain_color(gain_dbi):
    """Dark red for low gain through orange to pale yellow at the top of the scale."""
    t = fraction_of_scale(gain_dbi)
    stops = [(0.0, (0.35, 0.02, 0.02)), (0.55, (0.85, 0.18, 0.04)), (0.8, (1.0, 0.55, 0.08)), (1.0, (1.0, 0.92, 0.55))]
    for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
        if t <= t1:
            u = (t - t0) / (t1 - t0)
            return tuple(a + (b - a) * u for a, b in zip(c0, c1))
    return stops[-1][1]


def faint_glow_material(name, color_attribute, base_alpha, rim_alpha, strength=1.0):
    """Emissive and see-through, colored by a vertex color attribute: most of the surface lets the board show
    through, and only its rim, where the surface turns away from the camera, glows clearly. The near-field
    look's faint beam, not a solid blob."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    attribute = nodes.new("ShaderNodeAttribute")
    attribute.attribute_name = color_attribute
    emission = nodes.new("ShaderNodeEmission")
    emission.inputs["Strength"].default_value = strength
    links.new(attribute.outputs["Color"], emission.inputs["Color"])
    rim = nodes.new("ShaderNodeLayerWeight")
    rim.inputs["Blend"].default_value = 0.12
    opacity = nodes.new("ShaderNodeMapRange")
    opacity.inputs["To Min"].default_value = base_alpha
    opacity.inputs["To Max"].default_value = rim_alpha
    links.new(rim.outputs["Facing"], opacity.inputs["Value"])
    per_vertex = nodes.new("ShaderNodeMath")  # the attribute's alpha fades the surface out where it should end
    per_vertex.operation = "MULTIPLY"
    links.new(opacity.outputs["Result"], per_vertex.inputs[0])
    links.new(attribute.outputs["Alpha"], per_vertex.inputs[1])
    mix = nodes.new("ShaderNodeMixShader")
    links.new(per_vertex.outputs["Value"], mix.inputs["Fac"])
    links.new(nodes.new("ShaderNodeBsdfTransparent").outputs["BSDF"], mix.inputs[1])
    links.new(emission.outputs["Emission"], mix.inputs[2])
    output = nodes.new("ShaderNodeOutputMaterial")
    links.new(mix.outputs["Shader"], output.inputs["Surface"])
    mat.blend_method = "BLEND"
    return mat


def add_lobe(scene, pattern):
    thetas = [math.radians(t) for t in scene["theta_deg"]]
    phis = [math.radians(p) for p in scene["phi_deg"]]
    gains = pattern["realized_gain_dbi"]
    vertices, colors = [], []
    for i, theta in enumerate(thetas):
        for j, phi in enumerate(phis):
            radius = lobe_radius(gains[i][j])
            vertices.append((radius * math.sin(theta) * math.cos(phi), radius * math.sin(theta) * math.sin(phi), radius * math.cos(theta)))
            colors.append(gain_color(gains[i][j]))
    columns = len(phis)
    faces = [[i * columns + j, i * columns + (j + 1) % columns, (i + 1) * columns + (j + 1) % columns, (i + 1) * columns + j]
             for i in range(len(thetas) - 1) for j in range(columns)]
    lobe = add_mesh("lobe", vertices, faces, faint_glow_material("Lobe", "gain_color", base_alpha=LOBE_CORE_ALPHA, rim_alpha=LOBE_RIM_ALPHA))
    color_layer = lobe.data.color_attributes.new("gain_color", "FLOAT_COLOR", "POINT")
    for index, color in enumerate(colors):
        color_layer.data[index].color = (*color, 1.0)
    for polygon in lobe.data.polygons:
        polygon.use_smooth = True
    return lobe


def add_lights_and_camera(width, samples):
    world = bpy.data.worlds.new("World")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.03, 0.033, 0.042, 1.0)
    bpy.context.scene.world = world
    for name, location, energy, size in (("key", (-14, -10, 18), 3200, 10), ("top", (0, 0, 22), 2200, 24), ("rim", (16, 14, 10), 1400, 8), ("fill", (12, -18, 6), 600, 12)):
        light = bpy.data.lights.new(name, "AREA")
        light.energy, light.size = energy, size
        obj = bpy.data.objects.new(name, light)
        obj.location = location
        obj.rotation_euler = (Vector((0, 0, 0)) - Vector(location)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.collection.objects.link(obj)
    camera = bpy.data.cameras.new("camera")
    camera.lens = 42
    camera_obj = bpy.data.objects.new("camera", camera)
    camera_obj.location = (21.0, -23.0, 19.0)
    camera_obj.rotation_euler = (Vector((0, -1.5, 1.0)) - camera_obj.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(camera_obj)
    render_scene = bpy.context.scene
    render_scene.camera = camera_obj
    render_scene.render.engine = "CYCLES"
    render_scene.cycles.device = "CPU"
    render_scene.cycles.samples = samples
    render_scene.cycles.use_denoising = False  # this Blender build has no OpenImageDenoise; render large and scale down instead
    render_scene.render.resolution_x = width
    render_scene.render.resolution_y = width * 10 // 16
    render_scene.render.film_transparent = False
    render_scene.view_settings.view_transform = "AgX"


def main():
    arguments = sys.argv[sys.argv.index("--") + 1:]
    scene_path, output_directory, width, samples = arguments[0], Path(arguments[1]), int(arguments[2]), int(arguments[3])
    wanted = [float(value) for value in arguments[4:]]
    scene = json.loads(Path(scene_path).read_text())
    patterns = [p for p in scene["patterns"] if not wanted or any(abs(p["f_ghz"] - w) < 1e-6 for w in wanted)]
    if wanted and len(patterns) != len(wanted):
        raise ValueError(f"asked for {wanted} GHz, scene.json has {[p['f_ghz'] for p in scene['patterns']]}")
    output_directory.mkdir(parents=True, exist_ok=True)
    for pattern in patterns:
        clear_scene()
        add_board(scene)
        add_lobe(scene, pattern)
        add_lights_and_camera(width, samples)
        bpy.context.scene.render.filepath = str(output_directory / f"beam-{pattern['f_ghz']:g}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
