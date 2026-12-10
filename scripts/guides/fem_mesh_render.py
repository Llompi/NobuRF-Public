"""The FEM guide's mesh pictures, step 2: from fem_mesh_dump.ts's JSON, draw the triangles of the board's top plane
(the faces of the tet mesh that lie on the copper layer), copper filled and the rest as wire, in perspective.
Writes fem-line-mesh.webp (pass 2) and fem-line-mesh-passes.webp (passes 0, 1, 2, labeled), for the page at half size.
usage: python3 scripts/guides/fem_mesh_render.py <dump dir> <out dir>"""
import json, sys
import numpy as np
from PIL import Image, ImageDraw

src, out = sys.argv[1], sys.argv[2]
W, H = 2120, 1325
CROP = (225, 371, 1921, 1219)  # the board, 1696 x 848
SS = 3
ZTOP, BX, BY = 0.813, 19.1601, 8.7838
rects = [(-17.1601, -7.1601, -0.9093, 0.9093), (-7.1601, 7.1601, -2.7838, 2.7838), (7.1601, 17.1601, -0.9093, 0.9093)]

def on_copper(x, y):
    return any(a - 1e-6 <= x <= b + 1e-6 and c - 1e-6 <= y <= d + 1e-6 for a, b, c, d in rects)

# camera: look at the board center from front-left above
eye = np.array([-19.0, -36.0, 27.0]); target = np.array([0.5, 2.6, 0.0]); up = np.array([0, 0, 1.0])
f = target - eye; f /= np.linalg.norm(f); r = np.cross(f, up); r /= np.linalg.norm(r); u = np.cross(r, f)
FOV = 40
def proj(p):
    v = p - eye
    x, y, z = v @ r, v @ u, v @ f
    s = (H * SS / 2) / np.tan(np.radians(FOV / 2))
    return np.stack([W * SS / 2 + s * x / z, H * SS / 2 - s * y / z], -1)

def render(pass_):
    d = json.load(open(f'{src}/pass{pass_}.json'))
    n = np.array(d['nodes']).reshape(-1, 3); t = np.array(d['tets']).reshape(-1, 4)
    top = np.abs(n[:, 2] - ZTOP) < 1e-6
    faces = set()
    for a, b, c in [(0, 1, 2), (0, 1, 3), (0, 2, 3), (1, 2, 3)]:
        tri = t[:, [a, b, c]]
        ok = top[tri].all(1)
        for row in np.sort(tri[ok], 1):
            faces.add(tuple(row))
    faces = np.array(sorted(faces))
    cen = n[faces].mean(1)
    inboard = (np.abs(cen[:, 0]) < BX) & (np.abs(cen[:, 1]) < BY)
    faces, cen = faces[inboard], cen[inboard]
    cu = np.array([on_copper(x, y) for x, y, _ in cen])
    img = Image.new('RGB', (W * SS, H * SS), (17, 17, 16))
    dr = ImageDraw.Draw(img)
    # substrate slab: top face and the two visible sides
    corners = lambda z: [np.array(p + (z,)) for p in [(-BX, -BY), (BX, -BY), (BX, BY), (-BX, BY)]]
    T, B = corners(ZTOP), corners(0.0)
    side_front = [T[0], T[1], B[1], B[0]]; side_left = [T[3], T[0], B[0], B[3]]
    for poly, col in [(side_front, (120, 98, 60)), (side_left, (96, 78, 48))]:
        dr.polygon([tuple(proj(p)) for p in poly], fill=col)
    dr.polygon([tuple(proj(p)) for p in T], fill=(46, 44, 40))
    lw = 2 * SS // 2 + 1
    for tri, c in zip(faces, cu):
        pts = [tuple(p) for p in proj(n[tri])]
        if c:
            dr.polygon(pts, fill=(196, 150, 72), outline=(110, 74, 24), width=lw)
        else:
            dr.polygon(pts, outline=(120, 215, 240), width=lw)
    print(pass_, len(faces), 'top-plane triangles on the board,', int(cu.sum()), 'on copper')
    return img.resize((W, H), Image.LANCZOS).crop(CROP), d['unknowns']

from PIL import ImageFont
font = ImageFont.truetype('/usr/share/fonts/opentype/inter/Inter-SemiBold.otf', 30)
panels = [render(p) for p in (0, 1, 2)]
panels[2][0].save(f'{out}/fem-line-mesh.webp', quality=90)
gap = 24
sheet = Image.new('RGB', (1696, 3 * 848 + 2 * gap), (17, 17, 16))
for k, (img, unknowns) in enumerate(panels):
    ImageDraw.Draw(img).text((36, 30), f'Pass {k}: {unknowns:,} unknowns', font=font, fill=(232, 232, 232))
    sheet.paste(img, (0, k * (848 + gap)))
sheet.save(f'{out}/fem-line-mesh-passes.webp', quality=88)
