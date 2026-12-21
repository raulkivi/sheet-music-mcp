"""Sounding pitches of music21 notes (docs/conventions.md, Shared Core Library).

A MusicXML ``<transpose>`` becomes the ``transposition`` interval (written to sounding) of a
music21 ``Instrument`` in the part, one per change, so the interval in force at a note is found
through the note's context. An octave clef alone (treble 8vb) needs no shift: MusicXML already
writes such notes at their sounding octave. Like ``parts``, music21 objects are duck-typed and
never imported, so engines may use this module without the MCP stack.
"""

from __future__ import annotations

import copy

__all__ = ["sounding_pitches", "transposition_at"]


def transposition_at(element):
    """The written-to-sounding interval of the instrument in force at ``element``, or None.

    None when no instrument is in force or it does not transpose.
    """
    instrument = element.getContextByClass("Instrument")
    return getattr(instrument, "transposition", None) if instrument is not None else None


def sounding_pitches(element) -> list:
    """New music21 pitches that ``element`` sounds, in written order; the input is not changed.

    A note gives one pitch, a chord each of its pitches, a rest or unpitched note none. The
    transposition in force at the element (``transposition_at``) is applied unless the enclosing
    part is already at sounding pitch (``atSoundingPitch is True``, as after
    ``toSoundingPitch()``).
    """
    pitches = getattr(element, "pitches", ())
    interval = None if _at_sounding_pitch(element) else transposition_at(element)
    if interval is None:
        return [copy.deepcopy(pitch) for pitch in pitches]
    return [interval.transposePitch(pitch) for pitch in pitches]


def _at_sounding_pitch(element) -> bool:
    part = element.getContextByClass("Part")
    return part is not None and part.atSoundingPitch is True
