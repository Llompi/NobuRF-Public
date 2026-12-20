"""Writes the guide cards' thumbnails: site/assets/guides/thumbs/<guide>.webp, 640 x 400 (drawn at 320 x 200).

Each thumbnail is cut from the guide's own result picture: the box below picks the part that reads
at card size (the plot, not the numbers beside it), then the cut is trimmed to 16:10 about its center, or fitted.
The openEMS comparison has no screenshot, so its thumbnail comes from the landing page's Figure 2,
captured as a PNG (the `#accuracy figure .plate` element at 1440 px wide, DPR 2, light theme).

    python3 scripts/guides/thumbs.py --figure-2 <figure-2.png>     # all seven
    python3 scripts/guides/thumbs.py pcb-emissions                 # just one
"""
import argparse
import sys
from pathlib import Path

from PIL import Image

SITE = Path(__file__).resolve().parents[2] / "site"
THUMB_SIZE = (640, 400)

# guide directory -> (source image, crop box as fractions of the source: left, top, right, bottom, fit).
# fit=False trims the cut to 16:10; fit=True keeps all of it and fills the sides with the picture's own
# background color, for plots whose labels would be cut.
THUMB_SOURCES = {
    "2-4-ghz-pcb-antenna": ("assets/guides/patch-result.webp", (0.0, 0.12, 0.555, 1.0, False)),
    "pcb-simulation": ("assets/guides/line-result.webp", (0.0, 0.0, 0.6, 0.62, True)),
    "crop-pcb-section": ("assets/guides/folio-result-current.webp", (0.0, 0.0, 1.0, 1.0, False)),
    "trace-section": ("assets/guides/trace-result.webp", (0.0, 0.0, 1.0, 1.0, False)),
    "pcb-emissions": ("assets/guides/emis-result.webp", (0.0, 0.0, 0.6, 1.0, True)),
    "solve-with-fem": ("assets/guides/fem-line-mesh.webp", (0.04, 0.0, 0.96, 1.0, False)),
    "log-periodic-antenna": ("assets/guides/lpda-render.webp", (0.12, 0.1, 0.9, 0.9, False)),
    "noburf-vs-openems": (None, (0.01, 0.01, 0.37, 0.99, True)),
}


def trim_to_aspect(image: Image.Image, aspect: float) -> Image.Image:
    width, height = image.size
    if width / height > aspect:
        keep = round(height * aspect)
        left = (width - keep) // 2
        return image.crop((left, 0, left + keep, height))
    keep = round(width / aspect)
    top = (height - keep) // 2
    return image.crop((0, top, width, top + keep))


def fit_with_background(image: Image.Image, size: tuple[int, int]) -> Image.Image:
    scale = min(size[0] / image.width, size[1] / image.height)
    scaled = image.resize((round(image.width * scale), round(image.height * scale)), Image.LANCZOS)
    canvas = Image.new("RGB", size, image.getpixel((image.width // 2, image.height - 1)))
    canvas.paste(scaled, ((size[0] - scaled.width) // 2, (size[1] - scaled.height) // 2))
    return canvas


def main() -> None:
    parser = argparse.ArgumentParser(description="Draw the guide cards' thumbnails.")
    parser.add_argument("guides", nargs="*", help="guides to redraw (default: all)")
    parser.add_argument("--figure-2", type=Path, help="the landing page's Figure 2 PNG, needed for noburf-vs-openems")
    args = parser.parse_args()
    guides = args.guides or list(THUMB_SOURCES)
    unknown = [guide for guide in guides if guide not in THUMB_SOURCES]
    if unknown:
        sys.exit(f"unknown guide(s): {', '.join(unknown)}")
    if "noburf-vs-openems" in guides and args.figure_2 is None:
        sys.exit("noburf-vs-openems needs --figure-2 <png>; name the other guides to redraw only those")
    out_dir = SITE / "assets/guides/thumbs"
    out_dir.mkdir(parents=True, exist_ok=True)
    for guide in guides:
        source, box = THUMB_SOURCES[guide]
        image = Image.open(args.figure_2 if source is None else SITE / source)
        image = image.convert("RGB")
        width, height = image.size
        left, top, right, bottom, fit = box
        image = image.crop((round(left * width), round(top * height), round(right * width), round(bottom * height)))
        if fit:
            image = fit_with_background(image, THUMB_SIZE)
        else:
            image = trim_to_aspect(image, THUMB_SIZE[0] / THUMB_SIZE[1]).resize(THUMB_SIZE, Image.LANCZOS)
        image.save(out_dir / f"{guide}.webp", quality=82, method=6)
        print(out_dir / f"{guide}.webp")


if __name__ == "__main__":
    main()
