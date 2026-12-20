"""
Compares a NobuRF solve of abdulhameed2022-lpda.json with the paper's measurement.

    python3 examples/lpda/compare_with_measurement.py <results directory> [--csv <gain.csv>]

Reads s11.s1p and far_field.json from the results directory and the measured data in this folder,
and prints the band below -10 dB, the S11 at a few frequencies, and the realized gain toward the
narrow end (+y, theta 90 phi 90) beside the measured gain. With --csv it also writes that gain, the peak
realized gain and how far the peak points off the boom, per far-field frequency, for site/figures/build_lpda_figures.py.
"""
import csv
import json
import math
import sys
from pathlib import Path

EXAMPLE_DIRECTORY = Path(__file__).parent
MATCH_LIMIT_DB = -10.0
SOLVE_STEP_GHZ = 0.02  # 0.4 to 6.6 GHz in 311 points
TRACE_STEP_GHZ = 0.05  # the measured CSV's grid
BORESIGHT_THETA_DEG = 90.0
BORESIGHT_PHI_DEG = 90.0  # +y, toward the feed end
BACK_PHI_DEG = 270.0  # -y, toward the longest dipole


def read_touchstone_s11_db(path):
    frequencies_ghz, s11_db = [], []
    for line in path.read_text().splitlines():
        if not line.strip() or line[0] in "!#":
            continue
        frequency_ghz, real_part, imaginary_part = (float(v) for v in line.split()[:3])
        frequencies_ghz.append(frequency_ghz)
        s11_db.append(20 * math.log10(math.hypot(real_part, imaginary_part)))
    return frequencies_ghz, s11_db


def read_reference_csv(path):
    with open(path) as handle:
        return list(csv.DictReader(line for line in handle if not line.startswith("#")))


def bands_below(frequencies_ghz, values_db, limit_db, largest_step_ghz):
    """The bands where values_db stays below limit_db. A step wider than largest_step_ghz, a gap in a trace,
    ends a band, since what the curve does inside the gap is unknown."""
    bands, start, previous = [], None, None
    for frequency_ghz, value_db in zip(frequencies_ghz, values_db):
        if start is not None and (value_db >= limit_db or frequency_ghz - previous > largest_step_ghz):
            bands.append((start, previous))
            start = None
        if value_db < limit_db and start is None:
            start = frequency_ghz
        previous = frequency_ghz
    if start is not None:
        bands.append((start, previous))
    return bands


def directivity_dbi(entry, theta_deg, phi_deg):
    pattern = entry["pattern"]
    return pattern["directivity_dbi"][pattern["theta_deg"].index(theta_deg)][pattern["phi_deg"].index(phi_deg)]


def realized_gain_offset_db(entry):
    """Realized gain minus directivity: the power lost to heat and to the port mismatch, in dB."""
    return 10 * math.log10(entry["efficiency"] * entry["mismatch_factor"])


def boresight_realized_gain_dbi(entry):
    return directivity_dbi(entry, BORESIGHT_THETA_DEG, BORESIGHT_PHI_DEG) + realized_gain_offset_db(entry)


def peak_angle_off_boom_deg(entry):
    """How far the strongest direction points away from +y, the boom toward the feed end."""
    theta, phi = math.radians(entry["peak_theta_deg"]), math.radians(entry["peak_phi_deg"])
    return math.degrees(math.acos(max(-1.0, min(1.0, math.sin(theta) * math.sin(phi)))))


def front_to_back_along_boom_db(entry):
    """+y over -y. far_field.json's own front_to_back_db compares the board's two faces, which a planar
    log-periodic radiates alike, so it says nothing about this antenna."""
    return directivity_dbi(entry, BORESIGHT_THETA_DEG, BORESIGHT_PHI_DEG) - directivity_dbi(entry, BORESIGHT_THETA_DEG, BACK_PHI_DEG)


def interpolate(xs, ys, x):
    """Linear interpolation of ys over increasing xs at x; x must lie within xs."""
    for (x0, y0), (x1, y1) in zip(zip(xs, ys), zip(xs[1:], ys[1:])):
        if x0 <= x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
    raise ValueError(f"{x} lies outside {xs[0]} to {xs[-1]}")


def main(results_directory, gain_csv_path=None):
    frequencies_ghz, s11_db = read_touchstone_s11_db(results_directory / "s11.s1p")
    print("NobuRF S11 below -10 dB:", ", ".join(f"{a:.2f} to {b:.2f} GHz" for a, b in bands_below(frequencies_ghz, s11_db, MATCH_LIMIT_DB, SOLVE_STEP_GHZ * 1.5)))
    measured_rows = [r for r in read_reference_csv(EXAMPLE_DIRECTORY / "measured-s11-abdulhameed2022.csv") if r["measured_s11_db"]]
    measured_f = [float(r["f_ghz"]) for r in measured_rows]
    measured_db = [float(r["measured_s11_db"]) for r in measured_rows]
    print("Measured S11 below -10 dB (traced; a gap in the trace ends a band):", ", ".join(f"{a:.2f} to {b:.2f} GHz" for a, b in bands_below(measured_f, measured_db, MATCH_LIMIT_DB, TRACE_STEP_GHZ * 1.5)))
    worst_in_band = max((v, f) for f, v in zip(frequencies_ghz, s11_db) if 0.7 <= f <= 6.0)
    print(f"NobuRF worst S11 from 0.7 to 6 GHz: {worst_in_band[0]:.1f} dB at {worst_in_band[1]:.2f} GHz")
    # Average distance from the measured trace, over the traced points from 0.75 to 6 GHz where the CST curve was traced too.
    both = [r for r in measured_rows if r["cst_s11_db"] and 0.75 <= float(r["f_ghz"]) <= 6.0]
    noburf_at = [interpolate(frequencies_ghz, s11_db, float(r["f_ghz"])) for r in both]
    noburf_distance = sum(abs(v - float(r["measured_s11_db"])) for v, r in zip(noburf_at, both)) / len(both)
    cst_distance = sum(abs(float(r["cst_s11_db"]) - float(r["measured_s11_db"])) for r in both) / len(both)
    print(f"Mean |S11| distance from the measured trace, 0.75 to 6 GHz ({len(both)} traced points): NobuRF {noburf_distance:.1f} dB, CST {cst_distance:.1f} dB")

    far_field = json.loads((results_directory / "far_field.json").read_text())
    if "caveat" in far_field:
        print("far field caveat:", far_field["caveat"])
    measured_gain = {round(float(r["f_ghz"]), 3): float(r["measured_realized_gain_dbi"]) for r in read_reference_csv(EXAMPLE_DIRECTORY / "measured-gain-abdulhameed2022.csv")}
    gain_rows = []
    print("f GHz | realized gain to +y, NobuRF | measured | peak realized gain, NobuRF (theta, phi) | front to back along the boom | efficiency")
    for entry in far_field["frequencies"]:
        frequency_ghz = round(entry["f_ghz"], 3)
        measured = measured_gain.get(frequency_ghz)
        realized_gain_dbi = boresight_realized_gain_dbi(entry)
        print(f"{frequency_ghz:5.2f} | {realized_gain_dbi:6.2f} dBi | {measured if measured is not None else '-':>5} | "
              f"{entry['peak_realised_gain_dbi']:6.2f} dBi ({entry['peak_theta_deg']:.0f}, {entry['peak_phi_deg']:.0f}) | "
              f"{front_to_back_along_boom_db(entry):5.1f} dB | {100 * entry['efficiency']:.0f} %")
        gain_rows.append([frequency_ghz, round(realized_gain_dbi, 2), round(entry['peak_realised_gain_dbi'], 2), round(peak_angle_off_boom_deg(entry))])
    if gain_csv_path is not None:
        with open(gain_csv_path, "w", newline="") as handle:
            writer = csv.writer(handle, lineterminator="\n")
            writer.writerow(["f_ghz", "realized_gain_to_feed_end_dbi", "peak_realized_gain_dbi", "peak_angle_off_boom_deg"])
            writer.writerows(gain_rows)


if __name__ == "__main__":
    arguments = sys.argv[1:]
    if len(arguments) == 3 and arguments[1] == "--csv":
        main(Path(arguments[0]), Path(arguments[2]))
    elif len(arguments) == 1:
        main(Path(arguments[0]))
    else:
        sys.exit("usage: compare_with_measurement.py <results directory> [--csv <gain.csv>]")
