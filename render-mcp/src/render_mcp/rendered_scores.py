"""The scores behind recent renders, keyed by an opaque ``score_id`` (MCP Apps plan, APP-1).

``render_to_pdf`` and ``render_to_image`` may read their score from a path, which the Score
Viewer page cannot do. Each successful render remembers the score it read with the ``measures``
and ``parts`` it was given, and returns a random ``score_id``; the app-only ``get_score_xml``
answers with that score cut as it was rendered. Ids are never paths, live for a fixed TTL from the
render, and the table keeps few entries because a score may be large. No MCP imports.
"""

from __future__ import annotations

import secrets
import time
from dataclasses import dataclass
from typing import Callable, Optional, Sequence

from sheet_music_mcp_core.errors import ProcessingError
from sheet_music_mcp_core.expiring import EntryNotFound, ExpiringTable

DEFAULT_TTL_SECONDS = 3600
DEFAULT_MAX_ENTRIES = 8


@dataclass(frozen=True)
class RenderedScore:
    musicxml: str
    measures: Optional[tuple[int, ...]] = None
    parts: Optional[tuple[str, ...]] = None


class RenderedScores:
    def __init__(
        self,
        max_entries: int = DEFAULT_MAX_ENTRIES,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._scores: ExpiringTable[str, RenderedScore] = ExpiringTable(
            ttl_seconds=ttl_seconds, max_entries=max_entries, clock=clock
        )

    def remember(
        self,
        musicxml: str,
        measures: Optional[Sequence[int]] = None,
        parts: Optional[Sequence[str]] = None,
    ) -> str:
        score_id = secrets.token_urlsafe(16)
        self._scores.set(
            score_id,
            RenderedScore(
                musicxml,
                tuple(measures) if measures is not None else None,
                tuple(parts) if parts is not None else None,
            ),
        )
        return score_id

    def get(self, score_id: object) -> RenderedScore:
        """The score for ``score_id``; ProcessingError (INVALID_PARAMETER) if unknown or expired."""
        if not isinstance(score_id, str):
            raise ProcessingError("score_id must be a string", "INVALID_PARAMETER")
        try:
            return self._scores.get(score_id)
        except EntryNotFound:
            raise ProcessingError(
                "Unknown or expired score_id",
                "INVALID_PARAMETER",
                hint="Render the score again to get a new score_id.",
            ) from None
