"""The FEM guide's progress figure: the progress bar at four moments of one solve, stacked.

The first crop is from the guide's progress still (1440x900 viewport); the others are frames of the
same solve, recorded at 1440x810 for the FEM videos. Both at DPR 2. The progress text at each moment is in
bench/fem/workbench-ooc-2026-12-05/in-tab-gpu-else-cpu-progress.tsv.

usage: python3 fem_progress.py <shots dir> <frames dir> <out.webp>
"""
import sys

from PIL import Image

shots, frames, out = sys.argv[1:4]
crops = [Image.open(f'{shots}/3-progress.png').crop((528, 1544, 2224, 1620))]  # pass 0 at 23 s
for f in ['00275', '00300', '00390']:  # pass 1 at 3:26, pass 2 at 9:45, pass 3 stops at 32:31
    crops.append(Image.open(f'{frames}/{f}.jpg').crop((528, 1360, 2224, 1436)))
gap = 12
img = Image.new('RGB', (crops[0].width, sum(c.height for c in crops) + gap * (len(crops) - 1)), (20, 20, 19))
y = 0
for c in crops:
    img.paste(c, (0, y))
    y += c.height + gap
img.save(out, quality=90)
