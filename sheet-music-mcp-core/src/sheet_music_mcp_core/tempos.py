"""Tempo maps of music21 scores in quarter notes per minute (docs/conventions.md, Shared Core
Library).

A metronome mark counts its beat unit (``referent``), so "dotted quarter = 60" is 90 quarter notes
per minute. Like ``parts``, music21 objects are duck-typed and never imported, so engines may use
this module without the MCP stack.
"""

from __future__ import annotations

__all__ = ["DEFAULT_QUARTER_BPM", "quarter_bpm", "tempo_map"]

DEFAULT_QUARTER_BPM = 120.0


def tempo_map(stream) -> list[tuple[float, float]]:
    """``[(offset in quarter lengths, quarter notes per minute), ...]`` for a score or part.

    Ordered by offset, starting at 0.0: 120 until the first mark when there is none at the start.
    Each entry is a change: a mark that leaves the tempo as it was adds none, and marks repeated
    in several parts at one offset count once (the first usable one wins). Marks without a
    usable number (text only, such as "Allegro") keep the tempo in force.
    """
    changes = [(0.0, DEFAULT_QUARTER_BPM)]
    for offset, bpm in _marks(stream):
        if offset <= 0.0:
            changes[0] = (0.0, bpm)
        elif bpm != changes[-1][1]:
            changes.append((offset, bpm))
    return changes


def quarter_bpm(mark) -> float | None:
    """A music21 ``MetronomeMark`` in quarter notes per minute, or None without a usable number.

    ``numberSounding`` (a MusicXML ``<sound tempo>``) is already in quarter notes; an explicit
    ``number`` is scaled by its referent. A number music21 implied from text is not used.
    """
    sounding = getattr(mark, "numberSounding", None)
    if sounding:
        return _positive(float(sounding))
    number = getattr(mark, "number", None)
    if not number or getattr(mark, "numberImplicit", False):
        return None
    referent = getattr(getattr(mark, "referent", None), "quarterLength", None) or 1.0
    return _positive(float(number) * float(referent))


def _marks(stream):
    """(offset, quarter bpm) of each usable mark, first per offset, in offset order."""
    seen: set[float] = set()
    for mark in stream.flatten().getElementsByClass("MetronomeMark"):
        offset = float(mark.offset)
        bpm = quarter_bpm(mark)
        if bpm is None or offset in seen:
            continue
        seen.add(offset)
        yield offset, bpm


def _positive(value: float) -> float | None:
    return value if value > 0 else None
