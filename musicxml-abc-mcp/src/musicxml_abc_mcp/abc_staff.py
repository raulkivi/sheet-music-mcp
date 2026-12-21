"""One staff of a multi-staff part in ``apply_abc_edit``.

``musicxml_to_abc`` exports each staff of a multi-staff part as its own tune (``P2-Staff1``), so
an edit of that tune replaces only that staff: the new notes get the staff number, and the other
staves' notes and directions are kept, placed after a ``<backup>`` at their own onsets.

No MCP imports: plain ElementTree.
"""

from __future__ import annotations

import copy
import re
from fractions import Fraction
from xml.etree.ElementTree import Element

__all__ = ["STAFF_ID", "on_staff", "staff_of", "with_other_staves"]

# music21's ID for one staff of a multi-staff part, as musicxml_to_abc reports it
STAFF_ID = re.compile(r"^(?P<part>.+)-Staff(?P<staff>\d+)$")
_INTEGER = re.compile(r"[+-]?\d{1,9}")
# Children of <note> that follow <staff>, and of <direction> that follow it (schema order).
_AFTER_STAFF_IN_NOTE = ("beam", "notations", "lyric", "play", "listen")
_AFTER_STAFF_IN_DIRECTION = ("sound", "listening")


def staff_of(element: Element) -> str:
    """The staff number an element is on ("1" when it names none)."""
    return (element.findtext("staff") or "1").strip()


def on_staff(element: Element, staff: str | None) -> bool:
    """True when ``element`` belongs to ``staff`` (always when no staff is chosen)."""
    return staff is None or staff_of(element) == staff


def with_other_staves(content: list[Element], original: Element, staff: str, scale: int) -> list[Element]:
    """``content`` (the edited staff, in the new divisions) put on ``staff``, followed by the
    other staves' notes and directions from ``original``; ``scale`` turns the original
    durations into the new divisions."""
    for child in content:
        _set_staff(child, staff)
    end = _end_position(content)
    kept = _other_staves(original, staff, scale)
    if not kept:
        return content
    merged = list(content)
    position = end
    for onset, element in kept:
        if element.tag == "note" and element.find("chord") is not None:
            merged.append(element)
            continue
        if onset != position:
            merged.append(_move(onset - position))
            position = onset
        merged.append(element)
        if element.tag == "note" and element.find("grace") is None:
            position += _int(element.findtext("duration")) or 0
    return merged


def _other_staves(original: Element, staff: str, scale: int) -> list[tuple[int, Element]]:
    """(onset in the new divisions, copy) of every note and direction on another staff."""
    kept = []
    position = 0
    for child in original:
        duration = _int(child.findtext("duration")) or 0
        if child.tag == "note":
            chord = child.find("chord") is not None
            if staff_of(child) != staff:
                kept.append((position * scale if not chord else -1, _scaled(child, scale)))
            if not chord and child.find("grace") is None:
                position += duration
        elif child.tag == "backup":
            position -= duration
        elif child.tag == "forward":
            position += duration
        elif child.tag == "direction" and staff_of(child) != staff:  # no <staff>: staff 1
            kept.append((position * scale, _scaled(child, scale)))
    return kept


def _end_position(content: list[Element]) -> int:
    position = 0
    for child in content:
        duration = _int(child.findtext("duration")) or 0
        if child.tag == "note" and child.find("chord") is None and child.find("grace") is None:
            position += duration
        elif child.tag == "forward":
            position += duration
        elif child.tag == "backup":
            position -= duration
    return position


def _move(step: int) -> Element:
    element = Element("backup" if step < 0 else "forward")
    duration = Element("duration")
    duration.text = str(abs(step))
    element.append(duration)
    return element


def _scaled(element: Element, scale: int) -> Element:
    found = copy.deepcopy(element)
    if scale != 1:
        for value in found.iter():
            if value.tag in ("duration", "offset") and (number := _int(value.text)) is not None:
                value.text = str(number * scale)
    return found


def _set_staff(element: Element, staff: str) -> None:
    if element.tag not in ("note", "direction", "forward"):
        return
    existing = element.find("staff")
    if existing is not None:
        existing.text = staff
        return
    value = Element("staff")
    value.text = staff
    following = {"note": _AFTER_STAFF_IN_NOTE, "direction": _AFTER_STAFF_IN_DIRECTION}.get(element.tag, ())
    index = next((i for i, child in enumerate(element) if child.tag in following), len(element))
    element.insert(index, value)


def _int(text: str | None) -> int | None:
    if text is None or not (match := _INTEGER.fullmatch(text.strip())):
        return None
    return int(Fraction(match.group()))
