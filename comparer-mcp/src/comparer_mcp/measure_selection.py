"""``options.measures`` as a filter over measure identities (docs/conventions.md, Measure Ranges).

A measure is in the range when its bar number (``MeasureRef.bar``: the leading integer of its
printed number, 0 for a pickup) is within ``[start, end]``; a suffixed measure ("12a") is in the
range of its bar. Unlike the other servers' ``measures`` the scores are not cut, and a range
outside one score is not an error (the other score may have those bars). A range whose bars come
from more than one numbering run (numbers that restart) is ambiguous and rejected, as
``MeasureIndex.positions`` does. No MCP imports.
"""

from __future__ import annotations

from typing import Optional

from sheet_music_mcp_core.measure_index import MeasureIndex, MeasureRangeError, MeasureRef


class MeasureRange:
    """``[start, end]`` of bar numbers, or every measure when built from None."""

    def __init__(self, bounds: Optional[tuple[int, int]]):
        self._bounds = bounds

    @property
    def bounds(self) -> Optional[tuple[int, int]]:
        return self._bounds

    def check(self, index: MeasureIndex) -> None:
        """Raise MeasureRangeError (INVALID_PARAMETER) when the range is ambiguous in ``index``."""
        if self._bounds is None:
            return
        start, end = self._bounds
        runs = sorted({ref.run for ref in index if start <= ref.bar <= end})
        if len(runs) > 1:
            listed = ", ".join(str(run) for run in runs)
            raise MeasureRangeError(
                f"Measures {start}-{end} occur in more than one numbering run (runs {listed}).",
                hint="Measure numbers restart in this score. Ask for numbers printed in one run only.",
            )

    def contains_bar(self, bar: int) -> bool:
        if self._bounds is None:
            return True
        start, end = self._bounds
        return start <= bar <= end

    def contains(self, reference: Optional[MeasureRef], target: Optional[MeasureRef]) -> bool:
        """A compared pair is in range by its reference measure; a target-only measure by its own."""
        anchor = reference if reference is not None else target
        return anchor is not None and self.contains_bar(anchor.bar)
