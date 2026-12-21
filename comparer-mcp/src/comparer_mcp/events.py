"""Note events: what the aligner compares, one per sounding note, chord or rest of a voice.

A tie chain inside one measure (a half tied to a half) is one event with the summed duration,
so it matches a whole note. The chain keeps its outside ties: "stop" when it continues a chain
from the previous measure, "start" when it goes on into the next, "continue" for both. The
music21 objects stay reachable in ``elements`` so the annotator can color every one of them.

A gap in a voice (a ``<forward>``, which music21 leaves empty) becomes a rest event, so it equals
an explicit rest of the same length; ``fill_gaps`` does this up to the end of the measure.

No MCP imports; music21 objects are duck-typed.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Sequence

from music21 import note as note_mod

from comparer_mcp.pitches import pitch_keys

_INCOMING = ("stop", "continue")
_OUTGOING = ("start", "continue")
_EPSILON = 1e-6


def _tie_type(element) -> Optional[str]:
    tie = getattr(element, "tie", None)
    return tie.type if tie is not None else None


@dataclass(frozen=True)
class NoteEvent:
    """One note, chord or rest, or a tie chain of them inside a measure."""

    elements: tuple
    offset: float
    quarter_length: float

    @property
    def first(self):
        return self.elements[0]

    @property
    def is_rest(self) -> bool:
        return bool(self.first.isRest)

    @property
    def tie(self) -> Optional[str]:
        """The tie leaving or entering the chain from outside it, as for a single note."""
        incoming = _tie_type(self.first) in _INCOMING
        outgoing = _tie_type(self.elements[-1]) in _OUTGOING
        if incoming and outgoing:
            return "continue"
        if incoming:
            return "stop"
        if outgoing:
            return "start"
        return None


def single(element) -> NoteEvent:
    """``element`` alone as an event."""
    return NoteEvent((element,), float(element.offset), float(element.duration.quarterLength))


def _continues(chain: list, element) -> bool:
    last = chain[-1]
    if last.isRest or element.isRest:
        return False
    if _tie_type(last) not in _OUTGOING or _tie_type(element) not in _INCOMING:
        return False
    if pitch_keys(last) != pitch_keys(element):
        return False
    end = float(last.offset) + float(last.duration.quarterLength)
    return abs(float(element.offset) - end) < _EPSILON


def voice_events(elements: Sequence) -> list[NoteEvent]:
    """The events of one voice's notes and rests (in offset order), tie chains merged."""
    events: list[NoteEvent] = []
    chain: list = []
    for element in elements:
        if chain and _continues(chain, element):
            chain.append(element)
            continue
        if chain:
            events.append(_event(chain))
        chain = [element]
    if chain:
        events.append(_event(chain))
    return events


def _event(chain: list) -> NoteEvent:
    total = sum(float(element.duration.quarterLength) for element in chain)
    return NoteEvent(tuple(chain), float(chain[0].offset), total)


def fill_gaps(events: list[NoteEvent], end: float) -> list[NoteEvent]:
    """``events`` with a rest event in every gap before, between and after them up to ``end``.

    The rest is a new music21 Rest outside any stream (nothing to color in the score).
    """
    filled: list[NoteEvent] = []
    position = 0.0
    for event in events:
        if event.offset - position > _EPSILON:
            filled.append(_gap(position, event.offset))
        filled.append(event)
        position = max(position, event.offset + event.quarter_length)
    if end - position > _EPSILON:
        filled.append(_gap(position, end))
    return filled


def _gap(start: float, end: float) -> NoteEvent:
    return NoteEvent((note_mod.Rest(quarterLength=end - start),), start, end - start)
