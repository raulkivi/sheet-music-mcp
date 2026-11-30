"""Allowlisted metadata published for recognition results and jobs."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any


def _nonnegative_integer(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


_FIELDS = {
    "engine": lambda value: (
        isinstance(value, str) and value in {"oemer", "audiveris"}
    ),
    "staves_detected": _nonnegative_integer,
    "measures": _nonnegative_integer,
    "processing_time_ms": _nonnegative_integer,
    "page_count": lambda value: _nonnegative_integer(value) and value >= 1,
    "staff_systems_estimate": _nonnegative_integer,
}


def public_recognition_metadata(value: object) -> dict[str, Any]:
    """Return only known, correctly typed recognition metadata."""
    if not isinstance(value, Mapping):
        return {}
    return {
        key: value[key]
        for key, valid in _FIELDS.items()
        if key in value and valid(value[key])
    }
