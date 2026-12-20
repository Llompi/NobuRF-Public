"""
Turns the Blender frames from blender_scene.py into the guide's beam animation: one frame per far-field
frequency, each labeled with the frequency and where the beam points, held for HOLD_SECONDS.

    python3 site/figures/lpda_render/make_beam_video.py <frames directory>

Writes site/assets/guides/lpda-beam.mp4 and lpda-beam-poster.webp (the 1.2 GHz frame).
The labels come from gain.csv in the results directory of build_lpda_figures.py, the same numbers as the guide's Figure 2.
"""
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
from build_lpda_figures import BEAM_ON_BOOM_LIMIT_DEG, REPOSITORY, RESULTS_DIRECTORY, read_reference_csv  # noqa: E402

OUTPUT_DIRECTORY = REPOSITORY / "site/assets/guides"
VIDEO_WIDTH, VIDEO_HEIGHT = 1280, 800
HOLD_SECONDS = 1.2
POSTER_GHZ = 1.2
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REGULAR = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def frame_label(row):
    angle = int(row["peak_angle_off_boom_deg"])
    if angle <= BEAM_ON_BOOM_LIMIT_DEG:
        return f"along the boom, {float(row['realized_gain_to_feed_end_dbi']):.1f} dBi"
    return f"tilted {angle}° off the boom, {float(row['peak_realized_gain_dbi']):.1f} dBi at its peak"


def labeled_frame(frame_path, frequency_ghz, label):
    image = Image.open(frame_path).convert("RGB").resize((VIDEO_WIDTH, VIDEO_HEIGHT), Image.LANCZOS)
    draw = ImageDraw.Draw(image)
    draw.text((48, 40), f"{frequency_ghz:g} GHz", fill=(255, 255, 255), font=ImageFont.truetype(FONT_BOLD, 52))
    draw.text((50, 104), f"Beam {label}", fill=(235, 196, 150), font=ImageFont.truetype(FONT_REGULAR, 26))
    draw.text((50, VIDEO_HEIGHT - 52), "NobuRF solve, realized gain, one size scale for every frequency",
              fill=(170, 176, 186), font=ImageFont.truetype(FONT_REGULAR, 20))
    return image


def main(frames_directory):
    rows = read_reference_csv(RESULTS_DIRECTORY / "gain.csv")
    with tempfile.TemporaryDirectory() as work_directory:
        work = Path(work_directory)
        for index, row in enumerate(rows):
            frequency_ghz = float(row["f_ghz"])
            frame_path = frames_directory / f"beam-{frequency_ghz:g}.png"
            if not frame_path.exists():
                raise FileNotFoundError(f"no Blender frame for {frequency_ghz:g} GHz: {frame_path}")
            image = labeled_frame(frame_path, frequency_ghz, frame_label(row))
            image.save(work / f"frame-{index:02d}.png")
            if abs(frequency_ghz - POSTER_GHZ) < 1e-9:
                image.save(OUTPUT_DIRECTORY / "lpda-beam-poster.webp", quality=82, method=6)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", f"1/{HOLD_SECONDS}", "-i", str(work / "frame-%02d.png"),
                        "-c:v", "libx264", "-r", "30", "-pix_fmt", "yuv420p", "-crf", "22", "-movflags", "+faststart",
                        str(OUTPUT_DIRECTORY / "lpda-beam.mp4")], check=True)
    print(f"wrote lpda-beam.mp4 from {len(rows)} frames and lpda-beam-poster.webp")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: make_beam_video.py <frames directory>")
    main(Path(sys.argv[1]))
