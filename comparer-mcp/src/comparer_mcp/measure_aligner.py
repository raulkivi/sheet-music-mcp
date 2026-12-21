"""Which reference measure is compared with which target measure. No MCP imports.

Measures are identified by position (0-based written order in their part), never by printed
number: numbers can repeat ("1" and "1a", two measures numbered "2") or be absent.
"""

from __future__ import annotations

from typing import NamedTuple, Optional


class MeasurePair(NamedTuple):
    """Positions of one aligned pair; None on the side that has no counterpart."""

    reference: Optional[int]
    target: Optional[int]


def pair_by_position(reference_count: int, target_count: int) -> list[MeasurePair]:
    """The i-th reference measure with the i-th target measure; the longer part's tail unpaired."""
    common = min(reference_count, target_count)
    pairs = [MeasurePair(i, i) for i in range(common)]
    pairs.extend(MeasurePair(i, None) for i in range(common, reference_count))
    pairs.extend(MeasurePair(None, j) for j in range(common, target_count))
    return pairs
