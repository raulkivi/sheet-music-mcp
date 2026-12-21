"""Beat positions without music21's per-note context search. No MCP imports.

``note.beat`` looks the time signature up through the note's sites for every note, which made a
300-bar SATB comparison spend most of its time there. ``BeatClock`` carries the time signature
forward measure by measure once and gives the same beats (1-based, fractions as floats). Without
any time signature a beat is one quarter note (music21 would say NaN, which is not valid JSON).
"""

from __future__ import annotations

from typing import Optional, Sequence


def time_signatures_in_force(measures: Sequence) -> list:
    """The time signature in force at each measure (carried forward), or None before the first."""
    current = None
    in_force = []
    for measure in measures:
        found = list(measure.getElementsByClass("TimeSignature"))
        if found:
            current = found[0]
        in_force.append(current)
    return in_force


def beat_at(time_signature, offset: float, padding: float = 0.0) -> float:
    """The beat of ``offset`` (quarter lengths from the start of the measure's written content)."""
    position = float(offset) + float(padding or 0.0)
    if time_signature is None:
        return position + 1.0
    bar = float(time_signature.barDuration.quarterLength)
    if bar > 0 and position >= bar:
        position = position % bar
    return float(time_signature.getBeatProportion(position))


class BeatClock:
    """Beats of the notes of one measure."""

    def __init__(self, measure, time_signature: Optional[object]):
        self._time_signature = time_signature
        self._padding = float(getattr(measure, "paddingLeft", 0.0) or 0.0)

    def beat(self, offset: float) -> float:
        return beat_at(self._time_signature, offset, self._padding)
