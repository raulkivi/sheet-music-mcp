"""The time limit of one comparison. No MCP imports.

A thread cannot be stopped from outside, so the comparison asks: it calls ``check`` between its
steps and in every loop whose length depends on the scores. Parsing one score (music21) is a
single step that is not interrupted; the size limit of score files bounds it.
"""

from __future__ import annotations

import logging
import math
import os
import time
from typing import Callable, Mapping, Optional

from sheet_music_mcp_core.errors import ProcessingError

logger = logging.getLogger(__name__)

MAX_SECONDS_ENV = "COMPARER_MAX_SECONDS"
DEFAULT_MAX_SECONDS = 300.0

# Raises when the work should stop; returns otherwise.
Check = Callable[[], None]


def no_limit() -> None:
    """The check of work without a time limit."""


def max_seconds(environ: Optional[Mapping[str, str]] = None) -> float:
    """``COMPARER_MAX_SECONDS``; the default when unset or, with a warning, not a positive number."""
    raw = (os.environ if environ is None else environ).get(MAX_SECONDS_ENV, "").strip()
    if not raw:
        return DEFAULT_MAX_SECONDS
    try:
        seconds = float(raw)
    except ValueError:
        seconds = math.nan
    if not (math.isfinite(seconds) and seconds > 0):
        logger.warning("Ignoring %s=%r: not a positive number of seconds", MAX_SECONDS_ENV, raw)
        return DEFAULT_MAX_SECONDS
    return seconds


class Deadline:
    """Starts when created; ``check`` raises PROCESSING_FAILED once ``seconds`` have passed."""

    def __init__(self, seconds: float, clock: Callable[[], float] = time.monotonic):
        self._seconds = seconds
        self._clock = clock
        self._end = clock() + seconds

    def check(self) -> None:
        if self._clock() > self._end:
            raise ProcessingError(
                f"The comparison took longer than {self._seconds:g} seconds and was stopped.",
                "PROCESSING_FAILED",
                hint=f"Compare one part at a time with options.parts, or raise {MAX_SECONDS_ENV}.",
            )
