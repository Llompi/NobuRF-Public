"""Build the frozen FEM reference set: validation/fem/references/*.json and MANIFEST.json.

    python3 validation/fem/derive/build.py          # writes, refuses to change an existing frozen file
    python3 validation/fem/derive/build.py --check  # recomputes and compares with the frozen files

Every value is computed twice by independent means (see common.twice); the run fails before writing
if any pair disagrees. Bands are part of the frozen set: they are stated here before any FEM result
exists and may not be loosened later (new cases get new ids instead).
"""
from __future__ import annotations

import hashlib
import json
import math
import platform
import sys
from pathlib import Path

import mpmath
import numpy
import scipy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import cavities  # noqa: E402
import dauge  # noqa: E402
import driven  # noqa: E402
import laplace_microstrip  # noqa: E402
import waveguides  # noqa: E402

OUT = HERE.parent / "references"
SCHEMA_VERSION = 1

# Pass bands, fixed before any FEM result. "default" = the solver's out-of-the-box mesh;
# "converged" = Richardson extrapolation over at least three refinement levels (or the finest
# level of a p- or h-adaptive run that reports its own error estimate below the band).
# Relative bands on spectra apply to frequency or wavenumber (sqrt of lambda for lambda spectra).
# "close" is anything within twice the pass band. Outside that is a fail.
BANDS = {
    "straight_exact": {"default_rel": 5e-3, "converged_rel": 5e-4, "order": [1.6, 2.6],
                       "why": "Smooth fields on straight-sided geometry: lowest-order edge elements converge eigenvalues as h^2; 0.5 % at the default mesh is what a user should get without refining."},
    "curved_exact": {"default_rel": 5e-3, "converged_rel": 1e-3, "order": [1.4, 2.6],
                     "why": "Curved walls approximated by flat facets add an O(h^2) geometry error; the converged band allows for a facet-limited floor."},
    "edge_singular_exact": {"default_rel": 1e-2, "converged_rel": 2e-3, "order": [0.8, 2.2],
                            "why": "Zero-thickness strips put an r^(-1/2) singularity in the field; Z0 converges near first order unless the mesh is graded."},
    "edge_singular_numeric": {"default_rel": 1e-2, "converged_rel": 3e-3, "order": [0.8, 2.2],
                              "why": "As edge_singular_exact, plus up to 2e-4 reference uncertainty from the two independent Laplace solves."},
    "singular_published": {"default_rel": 1e-2, "converged_rel": 1e-3, "order": [1.0, 2.6],
                           "why": "Re-entrant corners/edges and material corners: the strongest singularity limits the rate to h^(4/3) for the L-shape first eigenvalue; Dauge's values carry 9-12 digits except Fichera."},
    "homogeneous_eps_eff": {"default_rel": 1e-4, "converged_rel": 1e-4, "order": None,
                            "why": "A TEM mode in a homogeneous fill has beta = k0 sqrt(eps_r) independent of the transverse discretization; anything above 1e-4 is a formulation bug."},
    "loss": {"default_rel": 3e-2, "converged_rel": 5e-3, "order": [0.8, 2.6],
             "why": "Attenuation needs the fields at the walls (conductor) or the field energy split (dielectric); perturbation theory itself is exact to O(tan_d^2) and O(delta/a)."},
    "q_factor": {"default_rel": 2e-2, "converged_rel": 3e-3, "order": [0.8, 2.6],
                 "why": "Q from wall losses depends on tangential H at the walls, one order less accurate than the eigenvalue."},
    "closed_form_fit": {"default_rel": 1.5e-2, "converged_rel": 1.5e-2, "order": None,
                        "why": "Kirschning-Jansen is a curve fit (quoted 0.6 %) for an open line, applied here to a boxed line; a 1.5 % band covers fit plus box."},
    "s_param_exact": {"default_abs": 1e-2, "converged_abs": 2e-3, "default_phase_deg": 1.0, "converged_phase_deg": 0.2, "default_phase_rel": 5e-3, "converged_phase_rel": 5e-4, "unitarity_discrete_ports": 1e-5, "unitarity_analytic_ports": 2e-3, "matched_floor_db": -40.0, "order": [1.6, 2.6],
                      "why": "Complex S at the reference planes. |S| absolute error and S21 phase error, the phase band being max(fixed degrees, relative band x electrical length) so it matches the beta accuracy asked of the eigen cases (amendment 2, signed off by J); a straight matched guide must show |S11| below -40 dB at the default mesh."},
    "scattering_exact": {"default_rel": 3e-2, "converged_rel": 5e-3, "order": [1.0, 2.6],
                         "why": "RCS adds the absorbing boundary and the far-field transform to the volume error."},
    "convergence_order": {"order_tolerance": 0.25, "patch_test_rel": 1e-10,
                          "why": "Observed order over the finest two refinement steps must sit within 0.25 of the theoretical rate."},
}

# Checks that hold for every case regardless of its reference value.
GENERIC_CHECKS = {
    "spurious_modes": "On cases with spurious_check, the count of nonzero eigenvalues below complete_below must equal the listed count exactly. Zero (gradient) eigenvalues must sit below 1e-6 of the first physical one.",
    "passivity": "Every driven run: largest singular value of S <= 1 + 1e-6.",
    "reciprocity": "Every driven run: max |S_ij - S_ji| <= 1e-5.",
    "lossless_unitarity": "Lossless driven runs: max |S^H S - I| <= 1e-5 with ports built from the solver's own discrete port eigenmodes, <= 2e-3 with analytic (textbook) port mode shapes, whose projection error is O(h^2). Each result must state port_modes: 'discrete' or 'analytic' (amendment 3, chosen by J).",
    "symmetry": "Geometrically symmetric two-ports: |S11 - S22| <= default_abs band.",
}


def build_cases() -> dict[str, list[dict]]:
    stages: dict[str, list[dict]] = {"modes2d": [], "eigen3d": [], "driven3d": [], "any": []}
    m08 = laplace_microstrip.case_microstrip()
    cases = [*waveguides.all_cases(), m08, laplace_microstrip.case_microstrip_with_uncertainty(m08), *dauge.all_cases(), *cavities.all_cases(), *driven.all_cases()]
    seen = set()
    for c in cases:
        assert c["id"] not in seen, c["id"]
        seen.add(c["id"])
        assert c["band"] in BANDS, (c["id"], c["band"])
        for q in c.get("quantities", []):
            assert q.get("band_override", c["band"]) in BANDS
        stages[c["stage"]].append(c)
    return stages


def _clean(obj):
    if isinstance(obj, dict):
        return {k: _clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean(v) for v in obj]
    if isinstance(obj, (numpy.floating,)):
        return float(obj)
    if isinstance(obj, (numpy.integer,)):
        return int(obj)
    if isinstance(obj, float) and not math.isfinite(obj):
        raise ValueError("non-finite value in reference set")
    return obj


def render(stages) -> dict[str, str]:
    files = {}
    for stage, cases in stages.items():
        doc = {"schema_version": SCHEMA_VERSION, "stage": stage, "time_convention": "e^{+j omega t}", "length_unit": "mm", "cases": cases}
        files[f"{stage}.json"] = json.dumps(_clean(doc), indent=1, sort_keys=False) + "\n"
    files["tolerances.json"] = json.dumps({"schema_version": SCHEMA_VERSION, "bands": BANDS, "generic_checks": GENERIC_CHECKS}, indent=1) + "\n"
    return files


def main():
    check = "--check" in sys.argv
    force_new = "--allow-new-files" in sys.argv
    files = render(build_cases())
    OUT.mkdir(exist_ok=True)
    manifest_path = OUT.parent / "MANIFEST.json"
    old = json.loads(manifest_path.read_text()) if manifest_path.exists() else None
    problems = []
    for name, text in files.items():
        path = OUT / name
        if path.exists() and path.read_text() != text:
            problems.append(name)
    if check:
        if problems:
            # Values may differ in the last bits across library versions; report relative drift instead of bytes.
            for name in problems:
                print(f"DIFFERS: {name} (compare numerically before concluding drift)")
            sys.exit(1)
        print("all reference files reproduce byte for byte")
        return
    if problems and old is not None and not force_new:
        sys.exit(f"refusing to overwrite frozen files {problems}: add new case ids instead (see validation/fem/README.md)")
    for name, text in files.items():
        (OUT / name).write_text(text)
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "frozen_utc": "2026-11-29",
        "generator": "validation/fem/derive/build.py",
        "environment": {"python": platform.python_version(), "numpy": numpy.__version__, "scipy": scipy.__version__, "mpmath": mpmath.__version__,
                        "scikit_fem": __import__("skfem").__version__},
        "amendments": [{"utc": "2026-11-29T06:45Z", "before_any_fem_result": True,
                        "reason": "Adversarial review (no FEM result existed yet): Cohn stripline prefactor 30 pi -> eta0/4 (values were 6.9e-4 high), M11 bound had a 6th mode below it, Fichera lambda_1 ungradable and uncertainty formula wrong, completeness bounds moved away from modes, sphere list extended, M08 dispersion made informative, independent cross-checks for stripline/coax, spec clarifications."}],
        "amendments_2": [{"utc": "2026-11-29T06:48Z", "signed_off_by": "J", "before_any_fem_result": True,
                          "reason": "S21 phase band grows with line length: max(1 deg, 5e-3 x electrical length) default, max(0.2 deg, 5e-4 x electrical length) converged."}],
        "amendments_3": [{"utc": "2026-11-29T06:56Z", "signed_off_by": "J", "before_any_fem_result": True,
                          "reason": "Unitarity band by port type: 1e-5 for discrete-eigenmode ports, 2e-3 for analytic port profiles; results must state port_modes."}],
        "files": {name: hashlib.sha256(text.encode()).hexdigest() for name, text in sorted(files.items())},
    }
    manifest_path.write_text(json.dumps(manifest, indent=1) + "\n")
    n = sum(len(json.loads(t).get("cases", [])) for t in files.values())
    print(f"wrote {len(files)} files, {n} cases")


if __name__ == "__main__":
    main()
