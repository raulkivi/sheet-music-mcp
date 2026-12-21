"""Clefs and transposition in ABC 2.1 K: fields (section 4.6), as plain text.

A K: field may carry, after the key, a clef (``clef=treble-8``, or a bare clef name such as
``bass``) and a playback transposition in semitones (``transpose=-2``). music21 10.5 reads only
``treble`` and ``bass``, and reads every note of a ``bass`` tune two octaves lower; it ignores the
rest. So ``abc_prepare`` takes these fields out of the text with ``split_key_field`` and the
engine applies them after parsing.

Clef names: ``treble`` (G on line 2), ``bass`` (F4), ``alto`` (C3), ``tenor`` (C4), ``perc`` and
``none``; a line number after the name moves the clef (``alto1``, ``bass3``), and ``+8``,
``-8``, ``+15`` or ``-15`` adds an octave sign. The clef never changes the pitch of the notes.

No MCP imports, no music21.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

__all__ = ["ClefSpec", "clef_name", "read_clef", "split_key_field"]

_NAMED = {"treble": ("G", 2), "bass": ("F", 4), "alto": ("C", 3), "tenor": ("C", 4)}
_SIGN_NAMES = {"G": "treble", "F": "bass", "C": "alto"}
_SPECIAL = {"perc": "percussion", "none": "none"}
_OCTAVES = {"+8": 1, "-8": -1, "+15": 2, "-15": -2}
_CLEF = re.compile(r"(?P<name>treble|bass|alto|tenor|perc|none)(?P<line>[1-5])?(?P<octave>[+-](?:8|15))?")
_TRANSPOSE = re.compile(r"[+-]?\d{1,3}")


@dataclass(frozen=True)
class ClefSpec:
    """A clef as MusicXML describes it: sign (G, F, C, percussion, none), line, octave change."""

    sign: str
    line: int = 0
    octave: int = 0


def read_clef(text: str) -> ClefSpec | None:
    """The clef an ABC clef name gives, or None when ``text`` is not one."""
    match = _CLEF.fullmatch(text.strip())
    if match is None:
        return None
    octave = _OCTAVES.get(match.group("octave") or "", 0)
    name = match.group("name")
    if name in _SPECIAL:
        return ClefSpec(_SPECIAL[name], 0, octave)
    sign, line = _NAMED[name]
    if match.group("line"):
        line = int(match.group("line"))
    return ClefSpec(sign, line, octave)


def clef_name(sign: str, line: int | None, octave: int = 0) -> str | None:
    """The ABC name of a clef (``treble-8``), or None when ABC cannot write it (TAB, an octave
    change other than 1 or 2, a line outside 1 to 5)."""
    suffix = {value: text for text, value in _OCTAVES.items()}.get(octave or 0, None if octave else "")
    if suffix is None:
        return None
    if sign == "percussion":
        return "perc" + suffix
    if sign == "none":
        return "none"
    if sign not in _SIGN_NAMES or line is None or not 1 <= line <= 5:
        return None
    if (sign, line) == _NAMED["tenor"]:
        return "tenor" + suffix
    name = _SIGN_NAMES[sign]
    default_line = _NAMED[name][1]
    return name + ("" if line == default_line else str(line)) + suffix


def split_key_field(value: str) -> tuple[str, ClefSpec | None, int | None]:
    """A K: field's value as (the key and any other field music21 reads, the clef, the
    transposition in semitones). The clef is a ``clef=`` value or a bare clef name after the
    key, or the bare name alone (``K:bass`` is C major in the bass clef)."""
    kept: list[str] = []
    clef: ClefSpec | None = None
    transpose: int | None = None
    for token in value.split():
        name, equals, setting = token.partition("=")
        if equals and name == "clef" and (found := read_clef(setting)) is not None:
            clef = found
        elif equals and name == "transpose" and _TRANSPOSE.fullmatch(setting):
            transpose = int(setting)
        elif not equals and token != "none" and (found := read_clef(token)) is not None:
            clef = found  # "K:none" is a key (no signature), not the clef "none"
        else:
            kept.append(token)
    return " ".join(kept), clef, transpose
