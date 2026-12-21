"""Notation differences between two notes that already match in pitch and duration. No MCP imports.

The operation of such a pair is the first entry of ``attribute_changes`` (lyrics first, as the
most visible to singers); all of them are listed on the NoteDiff.
"""

from __future__ import annotations

from comparer_mcp.models import NoteInfo

LYRIC_CHANGE = "LYRIC_CHANGE"
TIE_CHANGE = "TIE_CHANGE"
ARTICULATION_CHANGE = "ARTICULATION_CHANGE"
SPELLING = "SPELLING"
ATTRIBUTE_OPERATIONS = (LYRIC_CHANGE, TIE_CHANGE, ARTICULATION_CHANGE, SPELLING)


def attribute_changes(reference: NoteInfo, target: NoteInfo) -> list[str]:
    """The attribute operations that differ, in ATTRIBUTE_OPERATIONS order.

    Articulations compare as sets (order is not musical); ``ignore_articulations`` has already
    emptied both lists. Spelling compares the written pitch names of notes with equal MIDI numbers.
    """
    changes = []
    if reference.lyrics != target.lyrics:
        changes.append(LYRIC_CHANGE)
    if reference.tie != target.tie:
        changes.append(TIE_CHANGE)
    if sorted(reference.articulations) != sorted(target.articulations):
        changes.append(ARTICULATION_CHANGE)
    if reference.pitch != target.pitch:
        changes.append(SPELLING)
    return changes
