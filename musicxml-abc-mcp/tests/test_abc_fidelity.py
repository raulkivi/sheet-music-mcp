"""MusicXML -> ABC -> MusicXML fidelity: one test class per remediation item (ABC-n).

Real music21, no mocks: the conversion is pure Python and the defects live in how the serializer
and music21's ABC reader agree.
"""

from __future__ import annotations

import re
from pathlib import Path

import music21
import pytest
from sheet_music_mcp_core.testing import assert_same_content

from musicxml_abc_mcp.abc_edit import apply_abc_edit
from musicxml_abc_mcp.engine import abc_to_musicxml, musicxml_to_abc, validate_abc

from .edit_fixtures import SCORE


def _score(musicxml: str):
    return music21.converter.parseData(musicxml, format="musicxml")


def _names(musicxml: str, part: int = 0) -> list[str]:
    """Spelled pitches of every note of one part, chords flattened, in order."""
    return [p.nameWithOctave for p in _score(musicxml).parts[part].flatten().pitches]


def _abc(body: str, key: str = "C", meter: str = "4/4") -> str:
    return f"X:1\nT:t\nM:{meter}\nL:1/8\nK:{key}\n{body}\n"


def _bar_xml(fifths: int, notes: list[tuple[str, int, int | None]], *, beats: int = 4) -> str:
    """One bar of quarter notes, (step, octave, alter); alter None writes no <alter>."""
    body = "".join(
        f"<note><pitch><step>{step}</step>{'' if alter is None else f'<alter>{alter}</alter>'}"
        f"<octave>{octave}</octave></pitch><duration>1</duration><type>quarter</type></note>"
        for step, octave, alter in notes
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">'
        '<part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>'
        '<part id="P1"><measure number="1"><attributes><divisions>1</divisions>'
        f"<key><fifths>{fifths}</fifths></key><time><beats>{beats}</beats><beat-type>4</beat-type></time>"
        f"<clef><sign>G</sign><line>2</line></clef></attributes>{body}</measure></part></score-partwise>"
    )


class TestAccidentalsCarryInTheBar:
    """ABC-1: music21 applies ABC 2.1 accidental propagation only under ``%abc-2.1``."""

    def test_sharp_carries_to_later_notes_of_the_letter(self):
        xml = abc_to_musicxml(_abc("^F2 F2 f2 F2 | F8 |]"))["musicxml"]
        assert _names(xml) == ["F#4", "F#4", "F#5", "F#4", "F4"]

    def test_user_declared_version_is_kept(self):
        xml = abc_to_musicxml("%abc-1.6\n" + _abc("^F2 F2 F4 |]"))["musicxml"]
        assert _names(xml) == ["F#4", "F4", "F4"]

    def test_export_declares_the_standard(self):
        abc = musicxml_to_abc(_bar_xml(0, [("C", 4, None)] * 4))["abc"]
        assert abc.splitlines()[0] == "%abc-2.1"
        assert abc.count("%abc-2.1") == 1

    def test_naturals_and_flats_in_e_flat_round_trip(self):
        xml = _bar_xml(-3, [("B", 4, 0), ("B", 4, 0), ("B", 4, -1), ("B", 4, -1)])
        back = abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]
        assert _names(back) == ["B4", "B4", "B-4", "B-4"]

    def test_natural_in_another_octave_after_a_sharp(self):
        xml = _bar_xml(0, [("F", 4, 1), ("F", 5, 0), ("F", 4, 1), ("F", 5, None)])
        back = abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]
        assert _names(back) == ["F#4", "F5", "F#4", "F5"]

    def test_validate_abc_parses_with_the_standard(self):
        # Under 2.1 the second F is F sharp, so the bar is fine either way; the check is that
        # validate_abc accepts a version line it did not add itself.
        assert validate_abc("%abc-2.1\n" + _abc("^F2 F2 F4 |]"))["valid"] is True

    def test_apply_abc_edit_carries_accidentals(self):
        result = apply_abc_edit(SCORE, "P1", [2, 2], _abc("^F2 F2 F4 |"))
        part = _score(result["musicxml"]).parts[0]
        assert [p.nameWithOctave for p in part.measure(2).pitches] == ["F#4", "F#4", "F#4"]


def _two_voice_xml(voice2: str, *, measure2: str = "") -> str:
    """One 4/4 bar: voice 1 E5 D5 (halves), then ``voice2`` after a backup to the bar start."""
    return (
        '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">'
        '<part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>'
        '<part id="P1"><measure number="1"><attributes><divisions>1</divisions>'
        "<key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>"
        "<clef><sign>G</sign><line>2</line></clef></attributes>"
        "<note><pitch><step>E</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note>"
        "<note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note>"
        f"<backup><duration>4</duration></backup>{voice2}</measure>{measure2}</part></score-partwise>"
    )


_VOICE2_WHOLE = (
    "<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration>"
    "<voice>2</voice><type>whole</type></note>"
)


class TestVoicesOnOneStaff:
    """ABC-2: a bar with two voices exported as a full-bar rest."""

    def test_both_voices_are_exported(self):
        abc = musicxml_to_abc(_two_voice_xml(_VOICE2_WHOLE))["abc"]
        body = abc.split("K:", 1)[1].split("\n", 1)[1]
        assert "e4 d4 & C8" in body
        assert "z" not in body

    def test_two_voices_round_trip(self):
        xml = _two_voice_xml(_VOICE2_WHOLE)
        back = abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]
        assert_same_content(_score(xml), _score(back), ignore_part_names=True)

    def test_voice_starting_late_round_trips(self):
        late = (
            "<forward><duration>1</duration><voice>2</voice></forward>"
            "<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>3</duration>"
            "<voice>2</voice><type>half</type><dot/></note>"
        )
        xml = _two_voice_xml(late)
        back = abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]
        assert_same_content(_score(xml), _score(back), ignore_part_names=True)

    def test_voice_ending_early_round_trips(self):
        short = (
            "<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration>"
            "<voice>2</voice><type>half</type></note>"
        )
        xml = _two_voice_xml(short)
        back = abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]
        assert_same_content(_score(xml), _score(back), ignore_part_names=True)

    def test_overlay_bar_among_single_voice_bars(self):
        plain = (
            '<measure number="2"><note><pitch><step>C</step><octave>5</octave></pitch>'
            "<duration>4</duration><type>whole</type></note></measure>"
        )
        xml = _two_voice_xml(_VOICE2_WHOLE, measure2=plain)
        back = abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]
        assert_same_content(_score(xml), _score(back), ignore_part_names=True)

    def test_overlay_abc_imports_as_voices(self):
        xml = abc_to_musicxml(_abc("e4 d4 & C8 | c8 |]"))["musicxml"]
        first = _score(xml).parts[0].getElementsByClass("Measure")[0]
        assert [[n.nameWithOctave for n in v.notes] for v in first.voices] == [["E5", "D5"], ["C4"]]
        assert len(_score(xml).parts[0].getElementsByClass("Measure")) == 2

    def test_accidental_in_one_voice_does_not_leak_into_the_other(self):
        sharp = (
            "<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>2</duration>"
            "<voice>2</voice><type>half</type></note>"
            "<note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration>"
            "<voice>2</voice><type>half</type></note>"
        )
        xml = _two_voice_xml(sharp)
        back = abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]
        assert_same_content(_score(xml), _score(back), ignore_part_names=True)

    def test_apply_abc_edit_writes_both_voices(self):
        result = apply_abc_edit(SCORE, "P1", [2, 2], _abc("e4 d4 & C8 |"))
        bar = _score(result["musicxml"]).parts[0].measure(2)
        assert [[n.nameWithOctave for n in v.notes] for v in bar.voices] == [["E5", "D5"], ["C4"]]
        assert result["warnings"] == [w for w in result["warnings"] if w["code"] != "MEASURE_DURATION_MISMATCH"]

    def test_hidden_rest_is_written_as_an_invisible_rest(self):
        hidden = (
            '<note print-object="no"><rest/><duration>1</duration><voice>2</voice><type>quarter</type></note>'
            "<note><pitch><step>C</step><octave>4</octave></pitch><duration>3</duration>"
            "<voice>2</voice><type>half</type><dot/></note>"
        )
        abc = musicxml_to_abc(_two_voice_xml(hidden))["abc"]
        assert "& x2 C6" in abc

    def test_overlapping_notes_in_one_voice_are_named_not_hidden(self):
        overlap = (
            "<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration>"
            "<voice>1</voice><type>whole</type></note>"
        )
        result = musicxml_to_abc(_two_voice_xml(overlap))
        assert "e4 d4" in result["abc"]
        assert any("overlapping notes" in warning for warning in result["warnings"])


def _tunes(*bodies: str, names: tuple[str, ...] = ("Soprano", "Alto", "Tenor", "Bass")) -> str:
    return "\n\n".join(
        f"X:{index}\nT:Hymn - {name}\nM:4/4\nL:1/8\nK:C\n{body}\n"
        for index, (name, body) in enumerate(zip(names, bodies), start=1)
    )


class TestPartsStartTogether:
    """ABC-3: the tunes of a multi-part ABC were appended end to end."""

    def test_four_one_bar_tunes_are_four_parts_of_one_measure(self):
        xml = abc_to_musicxml(_tunes("c8 |]", "G8 |]", "E8 |]", "C,8 |]"))["musicxml"]
        score = _score(xml)
        assert len(score.parts) == 4
        for part in score.parts:
            measures = part.getElementsByClass("Measure")
            assert len(measures) == 1
            assert not list(part.flatten().getElementsByClass("Rest"))

    def test_every_part_starts_at_zero(self):
        score = _score(abc_to_musicxml(_tunes("c8 | d8 |]", "G8 | A8 |]"))["musicxml"])
        assert [len(part.getElementsByClass("Measure")) for part in score.parts] == [2, 2]
        assert [part.offset for part in score.parts] == [0.0, 0.0]


def _numbers(musicxml: str, part: int = 0) -> list[int]:
    return [m.number for m in _score(musicxml).parts[part].getElementsByClass("Measure")]


class TestBarNumbers:
    """ABC-4: ABC with three or more bars was numbered from 0."""

    def test_full_first_bar_is_measure_one(self):
        assert _numbers(abc_to_musicxml(_abc("C8 | D8 | E8 |]"))["musicxml"]) == [1, 2, 3]

    def test_pickup_stays_measure_zero(self):
        assert _numbers(abc_to_musicxml(_abc("C2 | D8 | E8 |]"))["musicxml"]) == [0, 1, 2]

    def test_pickup_in_three_four(self):
        assert _numbers(abc_to_musicxml(_abc("C2 | D6 | E6 | F6 |]", meter="3/4"))["musicxml"]) == [0, 1, 2, 3]

    def test_every_part_is_numbered(self):
        xml = abc_to_musicxml(_tunes("c8 | d8 | e8 |]", "G8 | A8 | B8 |]"))["musicxml"]
        assert [_numbers(xml, 0), _numbers(xml, 1)] == [[1, 2, 3], [1, 2, 3]]

    def test_round_trip_keeps_bar_numbers(self):
        xml = _bar_xml(0, [("C", 4, None)] * 4).replace(
            "</measure></part>",
            "</measure>" + "".join(
                f'<measure number="{n}"><note><pitch><step>D</step><octave>4</octave></pitch>'
                "<duration>4</duration><type>whole</type></note></measure>"
                for n in (2, 3)
            ) + "</part>",
        )
        back = abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]
        assert _numbers(back) == [1, 2, 3]


def _bars_xml(*bars: str, fifths: int = 0, beats: int = 4, beat_type: int = 4, divisions: int = 1) -> str:
    """A one-part score; each item of ``bars`` is the inside of one measure (numbered from 1)."""
    attributes = (
        f"<attributes><divisions>{divisions}</divisions><key><fifths>{fifths}</fifths></key>"
        f"<time><beats>{beats}</beats><beat-type>{beat_type}</beat-type></time>"
        "<clef><sign>G</sign><line>2</line></clef></attributes>"
    )
    measures = "".join(
        f'<measure number="{n}">{attributes if n == 1 else ""}{body}</measure>'
        for n, body in enumerate(bars, start=1)
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">'
        '<part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>'
        f'<part id="P1">{measures}</part></score-partwise>'
    )


def _n(step: str, octave: int, duration: int, kind: str, extra: str = "", *, alter: int | None = None, pre: str = "") -> str:
    alter_xml = "" if alter is None else f"<alter>{alter}</alter>"
    return (
        f"<note>{pre}<pitch><step>{step}</step>{alter_xml}<octave>{octave}</octave></pitch>"
        f"<duration>{duration}</duration>{extra}<type>{kind}</type></note>"
    )


def _round_trip(xml: str) -> str:
    return abc_to_musicxml(musicxml_to_abc(xml)["abc"])["musicxml"]


_GRACE_D = '<note><grace slash="no"/><pitch><step>D</step><octave>4</octave></pitch><type>eighth</type></note>'


class TestGraceNotes:
    """ABC-5: grace notes were written as eighth notes and shifted every later bar."""

    def test_grace_note_is_written_in_braces(self):
        abc = musicxml_to_abc(_bars_xml(_GRACE_D + _n("C", 4, 4, "whole")))["abc"]
        assert "{D}C8" in abc

    def test_bar_with_a_grace_note_round_trips(self):
        xml = _bars_xml(_GRACE_D + _n("C", 4, 4, "whole"), _n("E", 4, 4, "whole"), _n("G", 4, 4, "whole"))
        back = _round_trip(xml)
        assert len(_score(back).parts[0].getElementsByClass("Measure")) == 3
        assert_same_content(_score(xml), _score(back), ignore_part_names=True)

    def test_slashed_grace_and_sixteenth_graces(self):
        slashed = '<note><grace slash="yes"/><pitch><step>B</step><octave>4</octave></pitch><type>16th</type></note>'
        abc = musicxml_to_abc(_bars_xml(slashed + slashed + _n("C", 5, 4, "whole")))["abc"]
        assert "{/B1/2B1/2}c8" in abc


def _modal_xml(fifths: int, mode: str, notes: str) -> str:
    return _bars_xml("".join(_n(step, 4, 1, "quarter") for step in notes)).replace(
        "<key><fifths>0</fifths></key>", f"<key><fifths>{fifths}</fifths><mode>{mode}</mode></key>"
    )


class TestModalKeys:
    """ABC-6: modal keys were written as the major key of their tonic."""

    def test_d_dorian_round_trips_without_sharps(self):
        xml = _modal_xml(0, "dorian", "DEFC")
        result = musicxml_to_abc(xml)
        assert "K:Ddor" in result["abc"]
        assert _names(_round_trip(xml)) == ["D4", "E4", "F4", "C4"]

    @pytest.mark.parametrize(
        ("fifths", "mode", "field"),
        [(3, "mixolydian", "K:Emix"), (2, "phrygian", "K:F#phr"), (-1, "lydian", "K:Bblyd"), (0, "aeolian", "K:Aaeo")],
    )
    def test_modes_are_written(self, fifths, mode, field):
        assert field in musicxml_to_abc(_modal_xml(fifths, mode, "DEFC"))["abc"]

    def test_locrian_is_written_by_its_signature(self):
        # music21 reads B locrian ("K:B" plus "loc") as five sharps, so the signature is written as its major key.
        xml = _modal_xml(0, "locrian", "BCDE")
        assert "K:C clef=treble\n" in musicxml_to_abc(xml)["abc"]
        assert _names(_round_trip(xml)) == ["B4", "C4", "D4", "E4"]


def _lyric(number: int, text: str) -> str:
    return f'<lyric number="{number}"><syllabic>single</syllabic><text>{text}</text></lyric>'


_DYNAMIC_P = '<direction placement="below"><direction-type><dynamics><p/></dynamics></direction-type></direction>'


class TestLossWarnings:
    """ABC-7: the promised lossy-conversion warnings were never produced."""

    def test_dynamic_and_two_verses(self):
        xml = _bars_xml(_DYNAMIC_P + _n("C", 5, 4, "whole", pre="").replace("</type>", "</type>" + _lyric(1, "Ky") + _lyric(2, "Glo")))
        warnings = musicxml_to_abc(xml)["warnings"]
        assert any(w.startswith("Dynamics") for w in warnings)
        assert any(w.startswith("Lyrics") for w in warnings)
        assert len(warnings) == 2

    def test_one_warning_per_class_across_parts_and_bars(self):
        bar = _DYNAMIC_P + _n("C", 5, 4, "whole")
        xml = _bars_xml(bar, bar, bar)
        warnings = musicxml_to_abc(xml)["warnings"]
        assert len(warnings) == 1 and "measure 1" in warnings[0]

    def test_plain_score_has_no_warnings(self):
        assert musicxml_to_abc(_bars_xml(_n("C", 5, 4, "whole")))["warnings"] == []

    def test_slurs_and_hairpins_are_named(self):
        slur = _n("C", 5, 2, "half", "") .replace("</type>", '</type><notations><slur type="start" number="1"/></notations>')
        slur_end = _n("D", 5, 2, "half").replace("</type>", '</type><notations><slur type="stop" number="1"/></notations>')
        wedge = '<direction><direction-type><wedge type="crescendo"/></direction-type></direction>'
        wedge_end = '<direction><direction-type><wedge type="stop"/></direction-type></direction>'
        xml = _bars_xml(wedge + slur + slur_end + wedge_end)
        warnings = musicxml_to_abc(xml)["warnings"]
        assert any(w.startswith("Slurs") for w in warnings)
        assert any(w.startswith("Hairpins") for w in warnings)

    def test_articulations_and_fermatas_are_named(self):
        accent = _n("C", 5, 4, "whole").replace("</type>", "</type><notations><articulations><accent/></articulations><fermata/></notations>")
        warnings = musicxml_to_abc(_bars_xml(accent))["warnings"]
        assert any(w.startswith("Articulations") for w in warnings)

    def test_segno_is_named(self):
        segno = '<direction><direction-type><segno/></direction-type></direction>'
        xml = _bars_xml(segno + _n("C", 5, 4, "whole"))
        assert any(w.startswith("Segno") for w in musicxml_to_abc(xml)["warnings"])

    def test_text_directions_are_named(self):
        words = '<direction><direction-type><words>dolce</words></direction-type></direction>'
        xml = _bars_xml(words + _n("C", 5, 4, "whole"))
        assert any(w.startswith("Text directions") for w in musicxml_to_abc(xml)["warnings"])


def _ties(musicxml: str) -> list:
    out = []
    for element in _score(musicxml).parts[0].flatten().notes:
        if element.isChord:
            out.append(tuple(getattr(n.tie, "type", None) for n in element.notes))
        else:
            out.append(getattr(element.tie, "type", None))
    return out


_TIE_START = '<tie type="start"/>'
_TIE_STOP = '<tie type="stop"/>'


class TestTies:
    """ABC-8: ties were not exported; C4~C4 came back as two notes."""

    def test_tied_pair_is_written_with_a_hyphen(self):
        xml = _bars_xml(_n("C", 4, 4, "whole", _TIE_START), _n("C", 4, 4, "whole", _TIE_STOP))
        assert "C8- | C8" in musicxml_to_abc(xml)["abc"]

    def test_tied_pair_round_trips(self):
        xml = _bars_xml(_n("C", 4, 2, "half") + _n("D", 4, 2, "half", _TIE_START), _n("D", 4, 4, "whole", _TIE_STOP))
        back = _round_trip(xml)
        assert _ties(back) == [None, "start", "stop"]
        assert_same_content(_score(xml), _score(back), ignore_part_names=True)

    def test_tie_chain_round_trips(self):
        xml = _bars_xml(
            _n("E", 4, 4, "whole", _TIE_START),
            _n("E", 4, 4, "whole", _TIE_STOP + _TIE_START),
            _n("E", 4, 4, "whole", _TIE_STOP),
        )
        assert _ties(_round_trip(xml)) == ["start", "continue", "stop"]

    def test_tied_chord_round_trips(self):
        chord = "<chord/>"
        first = _n("C", 4, 4, "whole", _TIE_START) + _n("E", 4, 4, "whole", _TIE_START, pre=chord)
        second = _n("C", 4, 4, "whole", _TIE_STOP) + _n("E", 4, 4, "whole", _TIE_STOP, pre=chord)
        xml = _bars_xml(first, second)
        assert "[CE]8- | [CE]8" in musicxml_to_abc(xml)["abc"]
        assert _ties(_round_trip(xml)) == [("start", "start"), ("stop", "stop")]

    def test_partly_tied_chord_round_trips(self):
        chord = "<chord/>"
        first = _n("C", 4, 4, "whole", _TIE_START) + _n("E", 4, 4, "whole", pre=chord)
        second = _n("C", 4, 4, "whole", _TIE_STOP) + _n("G", 4, 4, "whole", pre=chord)
        xml = _bars_xml(first, second)
        assert "[C-E]8 | [CG]8" in musicxml_to_abc(xml)["abc"]
        assert _ties(_round_trip(xml)) == [("start", None), ("stop", None)]

    def test_tie_across_a_bar_line_in_a_second_voice_round_trips(self):
        def bar(tie: str) -> str:
            return (
                _n("E", 5, 4, "whole", "<voice>1</voice>") + "<backup><duration>4</duration></backup>"
                + _n("C", 4, 4, "whole", tie + "<voice>2</voice>")
            )

        xml = _bars_xml(bar(_TIE_START), bar(_TIE_STOP))
        assert_same_content(_score(xml), _score(_round_trip(xml)), ignore_part_names=True)

    def test_ties_are_no_longer_reported_as_dropped(self):
        xml = _bars_xml(_n("C", 4, 4, "whole", _TIE_START), _n("C", 4, 4, "whole", _TIE_STOP))
        assert musicxml_to_abc(xml)["warnings"] == []


CORPUS = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"


def _attributes(*, beats: int | None = None, fifths: int | None = None) -> str:
    key = "" if fifths is None else f"<key><fifths>{fifths}</fifths></key>"
    time = "" if beats is None else f"<time><beats>{beats}</beats><beat-type>4</beat-type></time>"
    return f"<attributes>{key}{time}</attributes>"


def _metronome(bpm: int, unit: str = "quarter", dotted: bool = False) -> str:
    dot = "<beat-unit-dot/>" if dotted else ""
    return (
        f"<direction placement=\"above\"><direction-type><metronome><beat-unit>{unit}</beat-unit>{dot}"
        f"<per-minute>{bpm}</per-minute></metronome></direction-type></direction>"
    )


def _measures(musicxml: str, part: int = 0) -> list:
    return list(_score(musicxml).parts[part].getElementsByClass("Measure"))


def _repeats(musicxml: str) -> tuple[list, list]:
    part = _score(musicxml).parts[0]
    bars = [
        (m.number, getattr(m.leftBarline, "direction", None), getattr(m.rightBarline, "direction", None))
        for m in part.getElementsByClass("Measure")
        if getattr(m.leftBarline, "direction", None) or getattr(m.rightBarline, "direction", None)
    ]
    brackets = sorted(
        (str(b.number), [m.number for m in b.getSpannedElements()])
        for b in part.spannerBundle.getByClass("RepeatBracket")
    )
    return bars, brackets


class TestChangesAndRepeats:
    """ABC-10: mid-score meter, key and tempo changes, repeats and voltas were not written."""

    def test_meter_change_round_trips_with_its_bar_lengths(self):
        xml = _bars_xml(
            _n("C", 4, 4, "whole"),
            _attributes(beats=3) + _n("D", 4, 3, "half", "", pre="").replace("</type>", "</type><dot/>"),
            _n("E", 4, 3, "half").replace("</type>", "</type><dot/>"),
        )
        abc = musicxml_to_abc(xml)["abc"]
        assert "[M:3/4]" in abc
        back = abc_to_musicxml(abc)["musicxml"]
        measures = _measures(back)
        assert [m.duration.quarterLength for m in measures] == [4.0, 3.0, 3.0]
        assert [str(m.timeSignature) for m in measures if m.timeSignature] == [
            "<music21.meter.TimeSignature 4/4>", "<music21.meter.TimeSignature 3/4>"
        ]
        assert_same_content(_score(xml), _score(back), ignore_part_names=True)

    def test_key_change_round_trips(self):
        xml = _bars_xml(_n("F", 4, 4, "whole"), _attributes(fifths=2) + _n("F", 4, 4, "whole", alter=1), _n("C", 5, 4, "whole", alter=1))
        abc = musicxml_to_abc(xml)["abc"]
        assert "[K:D]" in abc
        back = abc_to_musicxml(abc)["musicxml"]
        assert _names(back) == ["F4", "F#4", "C#5"]
        assert [m.keySignature.sharps for m in _measures(back) if m.keySignature] == [0, 2]

    def test_tempo_change_round_trips(self):
        xml = _bars_xml(_metronome(80) + _n("C", 4, 4, "whole"), _metronome(60) + _n("D", 4, 4, "whole"), _n("E", 4, 4, "whole"))
        abc = musicxml_to_abc(xml)["abc"]
        assert "[Q:1/4=60]" in abc
        marks = _score(abc_to_musicxml(abc)["musicxml"]).parts[0].recurse().getElementsByClass("MetronomeMark")
        assert [(m.measureNumber, m.number) for m in marks] == [(1, 80), (2, 60)]

    def test_repeat_with_two_endings_round_trips(self):
        original = (CORPUS / "satb06_eb_major_44_repeat_endings.musicxml").read_text(encoding="utf-8")
        result = musicxml_to_abc(original, "Soprano")
        back = abc_to_musicxml(result["abc"])["musicxml"]
        assert _repeats(back) == _repeats(original) == ([(1, "start", None), (4, None, "end")], [("1", [4]), ("2", [5])])
        assert not any(w.startswith("Repeats") for w in result["warnings"])

    def test_repeat_after_a_pickup_round_trips(self):
        original = (CORPUS / "satb11_e_minor_68_pickup_repeat.musicxml").read_text(encoding="utf-8")
        back = abc_to_musicxml(musicxml_to_abc(original, "Soprano")["abc"])["musicxml"]
        assert _repeats(back) == _repeats(original)

    def test_changes_are_no_longer_reported_as_dropped(self):
        xml = _bars_xml(
            _metronome(80) + _n("C", 4, 4, "whole"),
            _attributes(beats=3, fifths=2) + _metronome(60) + _n("D", 4, 3, "half").replace("</type>", "</type><dot/>"),
        )
        assert musicxml_to_abc(xml)["warnings"] == []


class TestTitlesAndPartNames:
    """ABC-11: titles and part names were lost for multi-part ABC."""

    def _xml(self) -> str:
        return abc_to_musicxml(_tunes("c8 |]", "G8 |]", "E8 |]", "C,8 |]"))["musicxml"]

    def test_title_and_part_names_come_from_the_tune_headers(self):
        score = _score(self._xml())
        assert score.metadata.bestTitle == "Hymn"
        assert [part.partName for part in score.parts] == ["Soprano", "Alto", "Tenor", "Bass"]

    def test_part_ids_are_stable(self):
        xml = self._xml()
        assert re.findall(r'<score-part id="([^"]+)"', xml) == ["P1", "P2", "P3", "P4"]
        assert xml == self._xml()

    def test_voice_letter_resolves_after_import(self):
        assert musicxml_to_abc(self._xml(), part_id="S")["parts_included"] == ["P1"]
        assert musicxml_to_abc(self._xml(), part_id="B")["parts_included"] == ["P4"]

    def test_tunes_without_a_shared_title_are_named_by_their_title(self):
        score = _score(abc_to_musicxml(_tunes("c8 |]", "G8 |]").replace("T:Hymn - ", "T:"))["musicxml"])
        assert [part.partName for part in score.parts] == ["Soprano", "Alto"]

    def test_single_tune_keeps_its_title(self):
        score = _score(abc_to_musicxml("X:1\nT:Hymn - Soprano\nM:4/4\nL:1/8\nK:C\nc8 |]\n")["musicxml"])
        assert score.metadata.bestTitle == "Hymn"
        assert score.parts[0].partName == "Soprano"


class TestTempoBeatUnit:
    """ABC-12: the tempo beat unit was ignored (dotted quarter = 60 became quarter = 60)."""

    def test_dotted_quarter_in_six_eight_keeps_its_quarter_tempo(self):
        from sheet_music_mcp_core.tempos import tempo_map

        original = (CORPUS / "satb05_bb_major_68_dotted_tempo.musicxml").read_text(encoding="utf-8")
        abc = musicxml_to_abc(original, "Soprano")["abc"]
        assert "Q:3/8=" in abc
        back = abc_to_musicxml(abc)["musicxml"]
        assert tempo_map(_score(back).parts[0]) == tempo_map(_score(original).parts[0])

    def test_half_note_tempo_change(self):
        xml = _bars_xml(_metronome(80) + _n("C", 4, 4, "whole"), _metronome(50, "half") + _n("D", 4, 4, "whole"))
        abc = musicxml_to_abc(xml)["abc"]
        assert "[Q:1/2=50]" in abc
        assert musicxml_to_abc(xml)["warnings"] == []

    def test_same_quarter_tempo_in_another_unit_is_no_change(self):
        xml = _bars_xml(_metronome(90) + _n("C", 4, 4, "whole"), _metronome(60, "quarter", dotted=True) + _n("D", 4, 4, "whole"))
        assert "[Q:" not in musicxml_to_abc(xml)["abc"]
