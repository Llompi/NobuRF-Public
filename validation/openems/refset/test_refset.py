"""Checks of the parts of the reference set that need no openEMS: the convergence rules and the mesh.

    python3 validation/openems/refset/test_refset.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import project_to_openems as p2o  # noqa: E402
import rules  # noqa: E402

REPO = HERE.parents[2]


def test_too_few_levels_never_converge() -> None:
    # L1 never counts: three levels with only two finer than L1 cannot converge.
    v = rules.arbitrate({1: 2.0, 2: 2.1, 3: 2.1001}, 2.0, True, 2.1)
    assert not v.converged and v.settled == 'not converged'


def test_converged_and_agrees() -> None:
    # 2 % pass tolerance on ~2.18 GHz: threshold 0.25 x 2 % x 2.18 = 0.0109 GHz.
    v = rules.arbitrate({1: 2.10, 2: 2.170, 3: 2.178, 4: 2.180}, 2.0, True, 2.177)
    assert v.converged and v.settled == 'agrees', v


def test_converged_and_differs() -> None:
    v = rules.arbitrate({1: 2.10, 2: 2.170, 3: 2.178, 4: 2.180}, 2.0, True, 2.10)
    assert v.converged and v.settled == 'differs', v


def test_last_step_too_large() -> None:
    v = rules.arbitrate({2: 2.0, 3: 2.1, 4: 2.2}, 2.0, True, 2.2)
    assert not v.converged


def test_growing_step_is_not_converged() -> None:
    v = rules.arbitrate({2: 3.0, 3: 3.001, 4: 3.006}, 2.0, True, 3.0)
    assert not v.converged


def test_slow_convergence_is_caught_by_richardson() -> None:
    # First order (q = 50.5 - 1/k) with a 1 % tolerance: threshold 0.126 ohm. The last step (0.083) passes,
    # but the finest value is still 0.25 ohm from the limit, which Richardson finds.
    v = rules.arbitrate({2: 50.0, 3: 50.1667, 4: 50.25}, 1.0, True, 50.25)
    assert not v.converged and 'error estimate' in v.note, v
    assert abs(v.extrapolated - 50.5) < 0.01


def test_missing_reading_above_the_lowest_level() -> None:
    v = rules.arbitrate({1: 2.0, 2: 2.1, 3: None, 4: 2.1}, 2.0, True, 2.1)
    assert not v.converged and 'L3' in v.note


def test_constant_reading_proves_nothing() -> None:
    v = rules.arbitrate({2: 3.0, 3: 3.0, 4: 3.0}, 2.0, True, 3.0)
    assert not v.converged


def test_no_tolerance_is_not_arbitrable() -> None:
    assert rules.arbitrate({2: 1.0, 3: 1.0, 4: 1.0}, None, False, 1.0).settled == 'not arbitrable'


def test_absolute_tolerance() -> None:
    # 0.5 dB graded row: threshold 0.125 dB, independent of the value.
    v = rules.arbitrate({2: -3.6, 3: -3.52, 4: -3.50}, 0.5, False, -3.5)
    assert v.converged and v.settled == 'agrees', v


def test_lossy_substrate_needs_the_conductivity_flag() -> None:
    project = json.loads((REPO / 'examples' / 'textbook' / 'kit-fr4-50-thru.json').read_text())
    try:
        p2o.read_structure(project)
    except p2o.Unsupported as e:
        assert 'Djordjevic' in str(e)
    else:
        raise AssertionError('a bare tan_delta was accepted without the flag')
    assert p2o.read_structure(project, lossy_as_conductivity=True).layers[1].tan_delta == 0.02


def test_mesh_lines_bracket_strip_edges_by_thirds() -> None:
    project = json.loads((REPO / 'examples' / 'textbook' / 'kit-ex37-thru.json').read_text())
    s = p2o.read_structure(project)
    for k in (1, 2, 4):
        lv = p2o.level(s, k)
        y = p2o.mesh_lines(s, lv)['y']
        w2 = 1.9565
        for target in (w2 - lv.edge_mm / 3, w2 + 2 * lv.edge_mm / 3, -w2 + lv.edge_mm / 3, -w2 - 2 * lv.edge_mm / 3):
            assert np.min(np.abs(y - target)) < 1e-6, (k, target)
        near = y[np.abs(y - w2) < 3 * lv.edge_mm]
        assert np.max(np.diff(near)) <= lv.edge_mm * 1.3 ** 2 + 1e-9
        z = p2o.mesh_lines(s, lv)['z']
        assert np.sum((z > 1e-9) & (z < 1.27 - 1e-9)) == lv.dielectric_cells - 1


def test_unsupported_shapes_fail_fast() -> None:
    project = json.loads((REPO / 'examples' / 'textbook' / 'kit-ex37-thru.json').read_text())
    project['geometry']['top'][0]['op'] = 'cut'
    try:
        p2o.read_structure(project)
    except p2o.Unsupported as e:
        assert 'geometry.top[0]' in str(e)
    else:
        raise AssertionError('a cut shape was accepted')


def test_t_junction_edge_is_meshed_like_the_plain_line() -> None:
    # The notch's main line has a stub on its top edge; that edge must get the same thirds lines as the
    # calibration kit's plain 50 ohm line, so the DUT feed and the TRL kits are meshed alike.
    notch = p2o.read_structure(json.loads((REPO / 'examples' / 'textbook' / 'pozar-open-stub-notch.json').read_text()))
    kit = p2o.read_structure(json.loads((REPO / 'examples' / 'textbook' / 'kit-ro50-thru.json').read_text()))
    e = p2o.level(kit, 1).edge_mm
    half_w = kit.copper['top'][0][:, 1].max()
    kit_lines = sorted(v for v in p2o.copper_edges(kit.copper['top'], 1, e) if abs(abs(v) - half_w) < e)
    notch_lines = sorted(v for v in p2o.copper_edges(notch.copper['top'], 1, e) if abs(abs(v) - half_w) < e)
    assert len(kit_lines) == 4, kit_lines
    assert len(notch_lines) == 4 and np.allclose(notch_lines, kit_lines, atol=1e-9), (kit_lines, notch_lines)
    # The whole y-mesh across the strip, at every ladder level.
    for k in (1, 2, 3, 4, 6):
        yk = p2o.mesh_lines(kit, p2o.level(kit, k))['y']
        yn = p2o.mesh_lines(notch, p2o.level(notch, k))['y']
        inner = lambda y: y[np.abs(y) <= half_w + 2 * p2o.level(kit, k).edge_mm / 3 + 1e-9]
        assert len(inner(yk)) == len(inner(yn)) and np.allclose(inner(yk), inner(yn), atol=1e-6), k


# sha256 of validation/openems/refset/rules.py at 20dd88a: the rule the exam's arbitrated rows cite
# (docs/textbook-exam.md, "Rows openEMS arbitrates"). Changing rules.py must change this on purpose,
# together with a change-log entry in docs/openems-refs.md and the exam's text.
RULES_SHA256_20DD88A = '0f74c84920546ef9940b31da7aae7e1376858b23fc809cb6e95dd3efa394189c'


def test_rules_are_pinned() -> None:
    import hashlib
    assert hashlib.sha256((HERE / 'rules.py').read_bytes()).hexdigest() == RULES_SHA256_20DD88A


def test_slanted_copper_fails_fast() -> None:
    project = json.loads((REPO / 'examples' / 'textbook' / 'kit-ex37-thru.json').read_text())
    project['geometry']['top'][0]['polygon'][1][1] = '-1.0 mm'
    try:
        p2o.read_structure(project)
    except p2o.Unsupported as e:
        assert 'not parallel' in str(e)
    else:
        raise AssertionError('a slanted edge was accepted')


def test_bad_length_and_material_fail_fast() -> None:
    project = json.loads((REPO / 'examples' / 'textbook' / 'kit-ex37-thru.json').read_text())
    project['stackup'][1]['thickness'] = 'h + 1 mm'
    try:
        p2o.read_structure(project)
    except p2o.Unsupported:
        pass
    else:
        raise AssertionError('an expression length was accepted')
    project = json.loads((REPO / 'examples' / 'textbook' / 'kit-ex37-thru.json').read_text())
    project['stackup'][1]['material'] = 'nope'
    try:
        p2o.read_structure(project)
    except p2o.Unsupported as e:
        assert 'nope' in str(e)
    else:
        raise AssertionError('an unknown material was accepted')


if __name__ == '__main__':
    for name, fn in sorted(globals().items()):
        if name.startswith('test_'):
            fn()
            print('ok', name)
