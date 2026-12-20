"""
Turns the workbench's Current-view captures (site/figures/data/lpda-anim/, from the laptop runs described in
validation/lpda/r2/current-capture.txt) into the guide's current-map animation: the board cropped from each
capture, labeled with its frequency, crossfading from one frequency to the next.

    python3 site/figures/lpda_render/make_current_video.py

Writes site/assets/guides/lpda-current.mp4 and lpda-current-poster.webp (the 1.2 GHz frame). Each capture's color
scale is set by its own frequency (red at that frequency's 98th percentile, blue 30 dB below), so the frames show
where the current flows, not how strong it is from one frequency to the next; the label says so.
"""
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
from build_lpda_figures import REPOSITORY  # noqa: E402

CAPTURE_DIRECTORY = REPOSITORY / "site/figures/data/lpda-anim"
OUTPUT_DIRECTORY = REPOSITORY / "site/assets/guides"
FREQUENCIES_GHZ = ["0.7", "0.8", "1.0", "1.2", "1.5", "2.0", "2.5", "3.0", "3.5", "4.0", "5.0", "6.0"]
POSTER_GHZ = "1.2"
# In the 3600 x 2000 captures: the board with the feed marker, and the color bar of the field legend.
BOARD_BOX = (1236, 410, 2240, 1490)
COLOR_BAR_BOX = (582, 1294, 1202, 1304)
VIDEO_WIDTH, VIDEO_HEIGHT = 1600, 1000
BACKGROUND = (29, 29, 29)  # the workbench's own dark background around the board
FRAMES_PER_SECOND = 30
HOLD_FRAMES, FADE_FRAMES = 30, 9
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REGULAR = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def board_and_color_bar(frequency_ghz):
    capture = Image.open(CAPTURE_DIRECTORY / f"lpda-current-{frequency_ghz}.webp").convert("RGB")
    if capture.size != (3600, 2000):
        raise ValueError(f"{frequency_ghz} GHz capture is {capture.size}, the boxes are for 3600 x 2000")
    board = capture.crop(BOARD_BOX)
    board_height = VIDEO_HEIGHT - 60
    return board.resize((round(board.width * board_height / board.height), board_height), Image.LANCZOS), capture.crop(COLOR_BAR_BOX)


def labeled_frame(board, color_bar, frequency_ghz):
    """The board picture on the left, the frequency and the color key on the right. Only the board crossfades
    between frequencies, so the label switches cleanly instead of showing two numbers at once."""
    frame = Image.new("RGB", (VIDEO_WIDTH, VIDEO_HEIGHT), BACKGROUND)
    frame.paste(board, (60, 30))
    text_x = 60 + board.width + 70
    draw = ImageDraw.Draw(frame)
    draw.text((text_x, 120), f"{float(frequency_ghz):g} GHz", fill=(255, 255, 255), font=ImageFont.truetype(FONT_BOLD, 76))
    draw.text((text_x, 230), "Current on the top copper", fill=(235, 196, 150), font=ImageFont.truetype(FONT_REGULAR, 34))
    bar_width = VIDEO_WIDTH - text_x - 70
    frame.paste(color_bar.resize((bar_width, 22), Image.LANCZOS), (text_x, 330))
    small = ImageFont.truetype(FONT_REGULAR, 24)
    draw.text((text_x, 364), "weak", fill=(170, 176, 186), font=small)
    draw.text((text_x + bar_width, 364), "strong", fill=(170, 176, 186), font=small, anchor="ra")
    for line_index, line in enumerate(("Each frequency sets its own colors,", "so compare where the current flows,",
                                       "not its strength between frequencies.")):
        if draw.textlength(line, font=small) > bar_width:
            raise ValueError(f"{line!r} is wider than the {bar_width} px text column")
        draw.text((text_x, 450 + line_index * 38), line, fill=(170, 176, 186), font=small)
    draw.text((text_x, VIDEO_HEIGHT - 80), "NobuRF workbench, Current view", fill=(130, 136, 146), font=ImageFont.truetype(FONT_REGULAR, 24))
    return frame


def main():
    captures = [board_and_color_bar(frequency_ghz) for frequency_ghz in FREQUENCIES_GHZ]
    poster_index = FREQUENCIES_GHZ.index(POSTER_GHZ)
    labeled_frame(*captures[poster_index], POSTER_GHZ).save(OUTPUT_DIRECTORY / "lpda-current-poster.webp", quality=82, method=6)
    with tempfile.TemporaryDirectory() as work_directory:
        work = Path(work_directory)
        count = 0
        for index, (board, color_bar) in enumerate(captures):
            next_index = (index + 1) % len(captures)  # the loop fades from 6 GHz back to 0.7
            next_board, next_color_bar = captures[next_index]
            held = labeled_frame(board, color_bar, FREQUENCIES_GHZ[index])
            sequence = [held] * HOLD_FRAMES
            for step in range(FADE_FRAMES):
                weight = (step + 1) / (FADE_FRAMES + 1)
                label_index, label_bar = (index, color_bar) if weight < 0.5 else (next_index, next_color_bar)
                sequence.append(labeled_frame(Image.blend(board, next_board, weight), label_bar, FREQUENCIES_GHZ[label_index]))
            for image in sequence:
                image.save(work / f"frame-{count:04d}.png")
                count += 1
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FRAMES_PER_SECOND), "-i", str(work / "frame-%04d.png"),
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "22", "-movflags", "+faststart",
                        str(OUTPUT_DIRECTORY / "lpda-current.mp4")], check=True)
    print(f"wrote lpda-current.mp4 ({count / FRAMES_PER_SECOND:.1f} s, {len(captures)} frequencies) and lpda-current-poster.webp")


if __name__ == "__main__":
    main()
