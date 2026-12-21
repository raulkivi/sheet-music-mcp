"""``get_pdf`` results by score, so one score is rendered and written once (REN-9).

The Score Viewer asks for a PDF each time its user presses "Download PDF"; every call wrote a
new file. ``ReusedPdfs`` remembers the id of each score's PDF and hands it out again while the
store still serves it unchanged: an expired, evicted, deleted or replaced file means a new
render. Dropping an entry never deletes a file; the core's retention sweep does that.

No MCP imports.
"""

from __future__ import annotations

import hashlib
from collections import OrderedDict
from dataclasses import dataclass

from sheet_music_mcp_core.artifacts import ArtifactStore
from sheet_music_mcp_core.errors import ProcessingError

DEFAULT_MAX_ENTRIES = 32


@dataclass(frozen=True)
class ReusedPdf:
    pdf_id: str
    page_count: int


class ReusedPdfs:
    def __init__(self, max_entries: int = DEFAULT_MAX_ENTRIES):
        self._entries: OrderedDict[str, ReusedPdf] = OrderedDict()
        self._max_entries = max_entries

    def lookup(self, store: ArtifactStore, musicxml: str) -> ReusedPdf | None:
        """The live PDF of ``musicxml`` in ``store``, or None if it must be rendered."""
        key = _key(musicxml)
        entry = self._entries.get(key)
        if entry is None:
            return None
        try:
            store.read_chunk(entry.pdf_id, 0, 1)  # raises if expired, evicted, gone or replaced
        except ProcessingError:
            del self._entries[key]
            return None
        self._entries.move_to_end(key)
        return entry

    def remember(self, musicxml: str, pdf_id: str, page_count: int) -> None:
        self._entries[_key(musicxml)] = ReusedPdf(pdf_id, page_count)
        self._entries.move_to_end(_key(musicxml))
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)


def _key(musicxml: str) -> str:
    return hashlib.sha256(musicxml.encode("utf-8", "surrogatepass")).hexdigest()
