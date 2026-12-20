"""
Turns blender_fields.py's frames into the guide's near-field animation: the wide shot (shells rising off the
board, the faint beam behind them) for CYCLES_PER_SHOT RF cycles, a short crossfade, then the close shot
(arrows just above the copper) for as many. One RF cycle takes CYCLE_SECONDS on screen, as in NobuRF Live.

    python3 site/figures/lpda_render/make_field_video.py <frames directory> <GHz> <hero.png>

Writes site/assets/guides/lpda-field.mp4 and lpda-field-poster.webp (the wide shot's first frame), and
lpda-render.webp, the guide's top picture at twice its 800 x 500 size, from hero.png: the same wide shot
rendered larger (blender_fields.py at 1600 px).
"""
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
from build_lpda_figures import REPOSITORY  # noqa: E402

OUTPUT_DIRECTORY = REPOSITORY / "site/assets/guides"
VIDEO_WIDTH, VIDEO_HEIGHT = 1280, 800
CYCLE_SECONDS = 1.8  # NobuRF Live's near-field view's CYCLE_SECONDS (src/live/device/near_field_view.ts, from commit ab589a9)
CYCLES_PER_SHOT = 2
FADE_FRAMES = 8
SHOT_LABELS = {
    "wide": "Shells: the field along the dipoles, orange plus and teal minus",
    "close": "Arrows: which way the field points just above the copper, and how hard",
}
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REGULAR = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def shot_frames(frames_directory, shot):
    paths = sorted(frames_directory.glob(f"{shot}-*.png"))
    if not paths:
        raise FileNotFoundError(f"no {shot}-NN.png frames in {frames_directory}")
    return [Image.open(path).convert("RGB") for path in paths]


def labeled(image, frequency_ghz, shot):
    frame = image.resize((VIDEO_WIDTH, VIDEO_HEIGHT), Image.LANCZOS)
    draw = ImageDraw.Draw(frame)
    draw.text((48, 40), f"{frequency_ghz:g} GHz near field", fill=(255, 255, 255), font=ImageFont.truetype(FONT_BOLD, 46))
    draw.text((50, 100), SHOT_LABELS[shot], fill=(235, 196, 150), font=ImageFont.truetype(FONT_REGULAR, 24))
    draw.text((50, VIDEO_HEIGHT - 52), "NobuRF solve of this board, one RF cycle every 1.8 s",
              fill=(170, 176, 186), font=ImageFont.truetype(FONT_REGULAR, 20))
    return frame


def main(frames_directory, frequency_ghz, hero_path):
    wide, close = shot_frames(frames_directory, "wide"), shot_frames(frames_directory, "close")
    if len(wide) != len(close):
        raise ValueError(f"{len(wide)} wide frames but {len(close)} close ones; both shots need the same phases")
    frames_per_second = len(wide) / CYCLE_SECONDS
    hero = Image.open(hero_path).convert("RGB")
    if hero.size != (1600, 1000):
        raise ValueError(f"{hero_path} is {hero.size}; the top picture needs 1600 x 1000, twice its 800 x 500 on the page")
    hero.save(OUTPUT_DIRECTORY / "lpda-render.webp", quality=84, method=6)
    labeled(wide[0], frequency_ghz, "wide").save(OUTPUT_DIRECTORY / "lpda-field-poster.webp", quality=82, method=6)
    wide_labeled = [labeled(image, frequency_ghz, "wide") for image in wide]
    close_labeled = [labeled(image, frequency_ghz, "close") for image in close]
    sequence = wide_labeled * CYCLES_PER_SHOT
    sequence += [Image.blend(wide_labeled[n], close_labeled[n], (n + 1) / (FADE_FRAMES + 1)) for n in range(FADE_FRAMES)]
    sequence += close_labeled[FADE_FRAMES:] + close_labeled * (CYCLES_PER_SHOT - 1)
    with tempfile.TemporaryDirectory() as work_directory:
        work = Path(work_directory)
        for index, image in enumerate(sequence):
            image.save(work / f"frame-{index:04d}.png")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", f"{frames_per_second:.4f}", "-i", str(work / "frame-%04d.png"),
                        "-c:v", "libx264", "-r", f"{frames_per_second:.4f}", "-pix_fmt", "yuv420p", "-crf", "22", "-movflags", "+faststart",
                        str(OUTPUT_DIRECTORY / "lpda-field.mp4")], check=True)
    print(f"wrote lpda-field.mp4 ({len(sequence) / frames_per_second:.1f} s), lpda-field-poster.webp and lpda-render.webp")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: make_field_video.py <frames directory> <GHz> <hero.png>")
    main(Path(sys.argv[1]), float(sys.argv[2]), sys.argv[3])
