"""Clefs and transpositions survive MusicXML -> ABC -> MusicXML (review: clefs and transposition).

ABC 2.1 writes a clef (``clef=treble-8``) and a playback transposition (``transpose=-2``, in
semitones) on the K: line. music21 10.5 reads only ``treble`` and ``bass`` and moves every note
of a ``clef=bass`` tune two octaves down; the engine reads both fields itself.
"""

from __future__ import annotations

from xml.etree import ElementTree as ET

import pytest

from musicxml_abc_mcp.abc_edit import apply_abc_edit
from musicxml_abc_mcp.engine import abc_to_musicxml, musicxml_to_abc

from .staff_setup import staff_setup


def _note(step: str, octave: int, alter: int = 0) -> str:
    alter_xml = f"<alter>{alter}</alter>" if alter else ""
    return (
        f"<note><pitch><step>{step}</step>{alter_xml}<octave>{octave}</octave></pitch>"
        "<duration>4</duration><type>whole</type></note>"
    )


def _clef(sign: str, line: int, octave: int = 0, number: str | None = None) -> str:
    change = f"<clef-octave-change>{octave}</clef-octave-change>" if octave else ""
    attribute = f' number="{number}"' if number else ""
    return f"<clef{attribute}><sign>{sign}</sign><line>{line}</line>{change}</clef>"


def _score(bars: list[str], clef: str, transpose: str = "", name: str = "Voice") -> str:
    first = (
        "<attributes><divisions>1</divisions><key><fifths>0</fifths></key>"
        f"<time><beats>4</beats><beat-type>4</beat-type></time>{clef}{transpose}</attributes>"
    )
    measures = "".join(
        f'<measure number="{index}">{first if index == 1 else ""}{bar}</measure>'
        for index, bar in enumerate(bars, 1)
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list>'
        f'<score-part id="P1"><part-name>{name}</part-name></score-part></part-list>'
        f'<part id="P1">{measures}</part></score-partwise>'
    )


def _pitches(musicxml: str) -> list[str]:
    root = ET.fromstring(musicxml.encode())
    return [
        n.findtext("pitch/step") + (n.findtext("pitch/alter") or "") + n.findtext("pitch/octave")
        for n in root.iter("note")
        if n.find("pitch") is not None
    ]


def _round_trip(score: str) -> tuple[str, str, list[str]]:
    exported = musicxml_to_abc(score)
    return exported["abc"], abc_to_musicxml(exported["abc"])["musicxml"], exported["warnings"]


@pytest.mark.parametrize(
    ("clef", "written"),
    [
        (_clef("G", 2), "clef=treble"),
        (_clef("F", 4), "clef=bass"),
        (_clef("C", 3), "clef=alto"),
        (_clef("C", 4), "clef=tenor"),
        (_clef("G", 2, -1), "clef=treble-8"),
        (_clef("G", 2, 1), "clef=treble+8"),
        (_clef("F", 4, -1), "clef=bass-8"),
        (_clef("C", 1), "clef=alto1"),
        (_clef("F", 3), "clef=bass3"),
    ],
)
def test_the_clef_is_written_and_read_back(clef, written):
    score = _score([_note("C", 3), _note("E", 3)], clef)
    abc, back, warnings = _round_trip(score)
    assert written in abc.split("K:")[1].splitlines()[0]
    assert staff_setup(back) == staff_setup(score)
    assert _pitches(back) == _pitches(score)
    assert warnings == []


def test_an_octave_treble_clef_keeps_the_tenor_pitches():
    score = _score([_note("C", 3), _note("G", 3)], _clef("G", 2, -1), name="Tenor")
    abc, back, _ = _round_trip(score)
    assert "K:C clef=treble-8" in abc
    assert staff_setup(back)[0]["clefs"] == [(0, "1", "G", 2, -1)]
    assert _pitches(back) == ["C3", "G3"]


def test_a_b_flat_instrument_keeps_its_transposition():
    transpose = "<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>"
    score = _score([_note("D", 5), _note("E", 5)], _clef("G", 2), transpose, name="Clarinet in Bb")
    abc, back, warnings = _round_trip(score)
    assert "transpose=-2" in abc
    assert staff_setup(back) == staff_setup(score)
    assert _pitches(back) == ["D5", "E5"]  # written pitches, as in the score
    assert warnings == []


def test_an_octave_transposition_is_kept():
    transpose = "<transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose>"
    score = _score([_note("C", 4)], _clef("G", 2), transpose, name="Tenor")
    abc, back, _ = _round_trip(score)
    assert "transpose=-12" in abc
    assert staff_setup(back) == staff_setup(score)


def test_a_clef_change_at_a_bar_line_is_kept():
    score = _score([_note("C", 4), _clef_change("F", 4) + _note("C", 3)], _clef("G", 2))
    abc, back, warnings = _round_trip(score)
    assert "[K:clef=bass]" in abc
    assert staff_setup(back) == staff_setup(score)
    assert _pitches(back) == ["C4", "C3"]
    assert warnings == []


def _clef_change(sign: str, line: int) -> str:
    return f"<attributes>{_clef(sign, line)}</attributes>"


def test_a_clef_change_inside_a_bar_is_named():
    half = "<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>"
    score = _score([half + _clef_change("F", 4) + half.replace("<octave>4", "<octave>3")], _clef("G", 2))
    abc, back, warnings = _round_trip(score)
    assert any("Clef changes inside a bar" in warning and "measure 1" in warning for warning in warnings)
    assert _pitches(back) == ["C4", "C3"]


def test_a_clef_abc_cannot_write_is_named():
    score = _score([_note("C", 4)], "<clef><sign>TAB</sign><line>5</line></clef>")
    _, _, warnings = _round_trip(score)
    assert any("clef" in warning.lower() and "TAB" in warning for warning in warnings)


def test_a_transposition_abc_spells_differently_is_named():
    # An augmented second down: ABC transpose= gives only the 3 semitones (a minor third).
    transpose = "<transpose><diatonic>-1</diatonic><chromatic>-3</chromatic></transpose>"
    score = _score([_note("C", 5)], _clef("G", 2), transpose)
    _, _, warnings = _round_trip(score)
    assert any("ransposition" in warning for warning in warnings)


def test_abc_with_a_bass_clef_keeps_its_pitches():
    # music21 alone reads clef=bass two octaves lower: C would become C2.
    back = abc_to_musicxml("X:1\nM:4/4\nL:1/4\nK:C clef=bass\nC, E, G, C |]")["musicxml"]
    assert _pitches(back) == ["C3", "E3", "G3", "C4"]
    assert staff_setup(back)[0]["clefs"] == [(0, "1", "F", 4, 0)]


def test_abc_with_a_bare_clef_name_and_no_key():
    back = abc_to_musicxml("X:1\nM:4/4\nL:1/4\nK:bass\nC, E, G, C |]")["musicxml"]
    assert _pitches(back) == ["C3", "E3", "G3", "C4"]
    assert staff_setup(back)[0]["clefs"] == [(0, "1", "F", 4, 0)]


def test_a_body_clef_change_keeps_the_key():
    back = abc_to_musicxml("X:1\nM:4/4\nL:1/4\nK:D\nf4 |\nK:clef=bass\nF,4 |]")["musicxml"]
    assert _pitches(back) == ["F15", "F13"]
    assert staff_setup(back)[0]["clefs"] == [(0, "1", "G", 2, 0), (1, "1", "F", 4, 0)]


def test_an_edit_keeps_the_parts_clef_and_transposition():
    transpose = "<transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose>"
    score = _score([_note("C", 4), _note("D", 4)], _clef("G", 2, -1), transpose, name="Tenor")
    result = apply_abc_edit(score, "P1", [1, 1], "X:1\nM:4/4\nL:1/4\nK:C clef=bass transpose=-12\nE4 |]")
    assert staff_setup(result["musicxml"]) == staff_setup(score)
    assert _pitches(result["musicxml"]) == ["E4", "D4"]
