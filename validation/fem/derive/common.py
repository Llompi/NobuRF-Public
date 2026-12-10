"""Shared constants and helpers for the FEM reference derivations.

Every reference value is computed twice by methods that share no code path
(for example a scipy root finder and an mpmath root finder, or a closed form
and a numerical field integral). `twice` records both and fails fast when
they disagree by more than the stated tolerance, so a typo in one derivation
cannot reach the frozen reference file.
"""
from __future__ import annotations

import math

C0 = 299_792_458.0  # m/s, exact (SI)
MU0 = 1.25663706212e-6  # H/m, CODATA 2018
EPS0 = 1.0 / (MU0 * C0 * C0)
ETA0 = MU0 * C0  # ohm
SIGMA_COPPER = 5.8e7  # S/m, annealed copper as used across NobuRF validation


def surface_resistance(frequency_hz: float, sigma: float = SIGMA_COPPER) -> float:
    """Rs = sqrt(omega mu0 / (2 sigma)), good conductor (Pozar 4th ed. sec. 1.7)."""
    return math.sqrt(2 * math.pi * frequency_hz * MU0 / (2 * sigma))


def ghz_from_k_per_mm(k_per_mm: float) -> float:
    """Frequency in GHz for a free-space wavenumber given in 1/mm."""
    return k_per_mm * 1e3 * C0 / (2 * math.pi) / 1e9


def k_per_mm_from_ghz(f_ghz: float) -> float:
    return 2 * math.pi * f_ghz * 1e9 / C0 / 1e3


class DerivationMismatch(RuntimeError):
    pass


def twice(label: str, primary: float, secondary: float, rel_tol: float, secondary_method: str) -> dict:
    """Record a value with its independent cross-check; raise if they disagree."""
    denom = max(abs(primary), 1e-300)
    rel = abs(primary - secondary) / denom
    if not math.isfinite(primary) or not math.isfinite(secondary) or rel > rel_tol:
        raise DerivationMismatch(f"{label}: primary {primary!r} vs {secondary_method} {secondary!r} (rel {rel:.3e} > {rel_tol:.1e})")
    return {"value": primary, "cross_check": {"method": secondary_method, "value": secondary, "rel_diff": rel}}


def twice_complex(label: str, primary: complex, secondary: complex, abs_tol: float, secondary_method: str) -> dict:
    diff = abs(primary - secondary)
    if diff > abs_tol:
        raise DerivationMismatch(f"{label}: primary {primary!r} vs {secondary_method} {secondary!r} (|diff| {diff:.3e} > {abs_tol:.1e})")
    return {"value": [primary.real, primary.imag], "cross_check": {"method": secondary_method, "value": [secondary.real, secondary.imag], "abs_diff": diff}}
