"""Ids in a score as Verovio may read them and the SVG may carry them.

Verovio copies the ``id`` of a measure, note, accidental or tie end into the SVG ``id`` of what it
draws, and a tie end's id into a ``class`` token (``id-<id>``), as written: quotes, markup, spaces
(extra class names such as ``measure``), page ids such as ``score``, hidden Unicode or thousands
of characters. It also builds XPath queries from tie ids, so a ``"`` in a tied id aborts the whole
process (before Verovio 6.5.0 a ``'`` in a part id did too).

``with_safe_ids`` rewrites the ids before Verovio reads the score:

- a drawn id (every ``id`` except those that name a part or an instrument) becomes
  ``ID_PREFIX`` plus its characters from ``[A-Za-z0-9_-]``, at most ``MAX_KEPT`` of them, made
  unique with ``-2``, ``-3``, ... Verovio's own ids have no such prefix, so they cannot collide;
- a part or instrument id is kept when it is already safe, so the ids a caller passes in
  ``parts`` and the ids the viewer reports stay valid; otherwise it is rewritten the same way,
  alike wherever it is named (``score-part`` and ``part``, ``score-instrument`` and the elements
  that refer to it). These ids are not drawn.

Verovio writes every reference in the SVG from these ids itself, so links stay consistent.
Pure: no Verovio, no MCP. Parsing goes through the core's safe parser.
"""

from __future__ import annotations

import string
import xml.etree.ElementTree as ET
from xml.etree.ElementTree import Element

from sheet_music_mcp_core.scores import parse_score

ID_PREFIX = "mx-"
MAX_KEPT = 32
# Prefix, kept characters and a uniqueness suffix ("-" and up to 12 digits).
MAX_ID_LENGTH = len(ID_PREFIX) + MAX_KEPT + 13

_SAFE = frozenset(string.ascii_letters + string.digits + "_-")
_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n'
# Elements whose id names a part or an instrument (an ID or a reference to one), not a drawn object.
_KEYED = frozenset(
    {
        "score-part",
        "part",
        "score-instrument",
        "instrument",
        "midi-instrument",
        "midi-device",
        "play",
        "instrument-change",
        "instrument-link",
    }
)


def _is_safe(value: str) -> bool:
    return 0 < len(value) <= MAX_KEPT and set(value) <= _SAFE


class _Allocator:
    """Unique safe ids; each stem remembers its next suffix, so duplicates cost no rescans."""

    def __init__(self) -> None:
        self.used: set[str] = set()
        self._next: dict[str, int] = {}

    def keep(self, value: str) -> str:
        self.used.add(value)
        return value

    def fresh(self, value: str) -> str:
        stem = ID_PREFIX + ("".join(c for c in value if c in _SAFE)[:MAX_KEPT] or "id")
        candidate, number = stem, self._next.get(stem, 1)
        while candidate in self.used:
            number += 1
            candidate = f"{stem}-{number}"
        self._next[stem] = number
        return self.keep(candidate)


def rewrite_ids(root: Element) -> dict[str, str]:
    """Rewrite the ids in ``root`` in place (see module doc); ``{score id: new id}`` for each change.

    A drawn id the score repeats maps to its first new id.
    """
    ids = _Allocator()
    changed: dict[str, str] = {}
    keyed: dict[str, str] = {}
    # Kept keys are claimed first, so no drawn or rewritten id can take one.
    for element in root.iter():
        value = element.get("id")
        if element.tag in _KEYED and value is not None and _is_safe(value):
            keyed[value] = ids.keep(value)
    for element in root.iter():
        value = element.get("id")
        if value is None:
            continue
        if element.tag in _KEYED:
            new = keyed.get(value)
            if new is None:
                new = keyed[value] = ids.fresh(value)
        else:
            new = ids.fresh(value)
        if new != value:
            element.set("id", new)
            changed.setdefault(value, new)
    return changed


def with_safe_ids(text: str) -> str:
    """``text`` with safe ids (see module doc); ``text`` itself when no id needs to change."""
    root = parse_score(text)
    if not rewrite_ids(root):
        return text
    return _DECLARATION + ET.tostring(root, encoding="unicode")
