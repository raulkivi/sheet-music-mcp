"""
Input validation and music21 conversion helpers for comparer-mcp.

No MCP SDK imports and no comparison orchestration logic here.
"""

from typing import Optional

from music21 import duration as duration_mod

from comparer_mcp.events import NoteEvent, single
from comparer_mcp.models import NoteInfo
from comparer_mcp.pitches import components, is_chord, is_pitched, pitch_key, pitch_keys, pitch_name


def validate_musicxml(musicxml: str) -> tuple[bool, str]:
    """Return (True, '') if the string looks like MusicXML, else (False, reason)."""
    if not musicxml or not musicxml.strip():
        return False, "MusicXML string is empty."
    if "<score-partwise" not in musicxml and "<score-timewise" not in musicxml:
        return False, (
            "Input does not appear to be MusicXML: "
            "no <score-partwise> or <score-timewise> root element found."
        )
    return True, ""


def as_event(note_obj) -> NoteEvent:
    """``note_obj`` as a NoteEvent (a bare music21 note, chord or rest becomes a one-element event)."""
    return note_obj if isinstance(note_obj, NoteEvent) else single(note_obj)


def _lyrics(element) -> Optional[str]:
    texts = [lyric.text for lyric in getattr(element, "lyrics", None) or [] if lyric.text]
    return " ".join(texts) if texts else None


def _articulations(elements) -> list[str]:
    """Articulation names of the event's notes, first seen first, without repeats."""
    names: list[str] = []
    for element in elements:
        for articulation in getattr(element, "articulations", None) or []:
            if articulation.name not in names:
                names.append(articulation.name)
    return names


def _duration_type(event: NoteEvent) -> str:
    if len(event.elements) == 1:
        return event.first.duration.type or "complex"
    return duration_mod.Duration(event.quarter_length).type or "complex"


def note_to_info(note_obj, ignore_articulations: bool = False) -> NoteInfo:
    """Convert a NoteEvent, or a music21 Note/Rest/Chord, into a NoteInfo snapshot.

    A tie chain reports its summed duration and its outside tie. When ignore_articulations is
    True, NoteInfo.articulations is always [] (options.ignore_articulations).
    """
    event = as_event(note_obj)
    first = event.first
    is_rest = event.is_rest

    midi: Optional[int]
    if is_rest:
        pitch_str = "rest"
        midi = None
    else:
        sounding = sorted(components(first), key=pitch_key)
        pitch_str = ",".join(pitch_name(component) for component in sounding)
        midis = [component.pitch.midi for component in sounding if is_pitched(component)]
        midi = midis[0] if midis else None

    return NoteInfo(
        pitch=pitch_str,
        midi=midi,
        duration=event.quarter_length,
        duration_type=_duration_type(event),
        is_rest=is_rest,
        is_chord=is_chord(first),
        tie=event.tie,
        lyrics=_lyrics(first),
        articulations=[] if ignore_articulations else _articulations(event.elements),
    )


def note_signature(note_obj) -> tuple:
    """Hashable signature used for edit-distance alignment.

    Two notes are considered a MATCH by the aligner when their signatures are
    equal: same pitch(es) (display position for unpitched notes), same duration,
    same rest/non-rest status.
    """
    event = as_event(note_obj)
    return (pitch_keys(event.first), round(event.quarter_length, 6), event.is_rest)
