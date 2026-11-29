"""Loads rules.py only if it is the file the exam's arbitrated rows cite: rules.py at commit 20dd88a.

docs/textbook-exam.md ("Rows openEMS arbitrates") and docs/openems-refs.md cite that revision, and the
repository's CI runs no Python, so the pin is checked here, every time the rules are loaded, rather than only
by a test. The module is compiled from the very bytes that were hashed, so a stale or planted __pycache__ file
cannot stand in for them. The pin is on exact bytes with LF line endings (.gitattributes keeps Git for Windows
from converting the file to CRLF). Changing rules.py must change RULES_SHA256_20DD88A on purpose, together
with a change-log entry in docs/openems-refs.md and the exam's text.

    from pinned_rules import rules
"""
from __future__ import annotations

import hashlib
import sys
import types
from pathlib import Path

RULES_SHA256_20DD88A = '0f74c84920546ef9940b31da7aae7e1376858b23fc809cb6e95dd3efa394189c'
RULES_PATH = Path(__file__).resolve().parent / 'rules.py'

_source = RULES_PATH.read_bytes()
_found = hashlib.sha256(_source).hexdigest()
if _found != RULES_SHA256_20DD88A:
    raise SystemExit(f'{RULES_PATH} is not the rules.py of 20dd88a that the exam cites '
                     f'(sha256 {_found}, pinned {RULES_SHA256_20DD88A}; a CRLF checkout also differs)')

rules = types.ModuleType('rules')
rules.__file__ = str(RULES_PATH)
sys.modules['rules'] = rules  # registered before running, as an import would (dataclasses look it up)
exec(compile(_source, str(RULES_PATH), 'exec'), rules.__dict__)
