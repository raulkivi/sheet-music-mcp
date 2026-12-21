"""Pitch identity of notes, chords and unpitched (percussion) notes. No MCP imports.

Unpitched notes have no pitch, only a staff position (``displayName``, e.g. "E4"); they are
identified by it and have no MIDI number.
"""

from __future__ import annotations

from music21 import chord as chord_mod


def is_chord(note_obj) -> bool:
    return isinstance(note_obj, chord_mod.ChordBase)


def components(note_obj) -> list:
    """The single notes of a note or chord (pitched or unpitched)."""
    if is_chord(note_obj):
        return list(note_obj.notes)
    return [note_obj]


def is_pitched(component) -> bool:
    return hasattr(component, "pitch")


def pitch_key(component) -> tuple:
    """Sortable identity of one sounding note: MIDI number, or display position when unpitched.

    Unpitched (percussion) notes have no pitch, only a staff position (``displayName``, e.g. "E4").
    """
    if is_pitched(component):
        return (0, component.pitch.midi, "")
    staff_step = component.displayOctave * 7 + "CDEFGAB".index(component.displayStep)
    return (1, staff_step, component.displayName)


def pitch_name(component) -> str:
    return component.pitch.nameWithOctave if is_pitched(component) else component.displayName


def pitch_keys(note_obj) -> tuple:
    """Sorted pitch identities of a note, chord or unpitched note; () for a rest."""
    if note_obj.isRest:
        return ()
    return tuple(sorted(pitch_key(component) for component in components(note_obj)))
