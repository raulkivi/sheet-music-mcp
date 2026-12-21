"""apply_abc_edit keeps the notations of notes the edit does not change (ABC-9).

A note whose onset, pitch and duration are unchanged keeps its ties, slurs, articulations,
fermata, lyrics and the directions (dynamics, hairpins, words) that stand before it. What an
edit removes is named; a tie or slur that crosses the edge of the range and loses its other end
is named on the untouched bar.
"""

from __future__ import annotations

import re
from xml.etree import ElementTree as ET

import pytest

from musicxml_abc_mcp.abc_edit import apply_abc_edit
from musicxml_abc_mcp.engine import musicxml_to_abc


def _note(step, octave, duration, kind, *, tie=(), notations="", lyric="", alter=None):
    ties = "".join(f'<tie type="{t}"/>' for t in tie)
    tied = "".join(f'<tied type="{t}"/>' for t in tie)
    alter_xml = "" if alter is None else f"<alter>{alter}</alter>"
    inner = tied + notations
    notations_xml = f"<notations>{inner}</notations>" if inner else ""
    lyric_xml = f'<lyric number="1"><syllabic>single</syllabic><text>{lyric}</text></lyric>' if lyric else ""
    return (
        f"<note><pitch><step>{step}</step>{alter_xml}<octave>{octave}</octave></pitch>"
        f"<duration>{duration}</duration>{ties}<voice>1</voice><type>{kind}</type>{notations_xml}{lyric_xml}</note>"
    )


SLUR_START = '<slur type="start" number="1"/>'
SLUR_STOP = '<slur type="stop" number="1"/>'
WORDS = '<direction placement="above"><direction-type><words>dolce</words></direction-type></direction>'
PIANO = '<direction placement="below"><direction-type><dynamics><p/></dynamics></direction-type></direction>'
CRESC = '<direction placement="below"><direction-type><wedge type="crescendo"/></direction-type></direction>'
CRESC_END = '<direction placement="below"><direction-type><wedge type="stop"/></direction-type></direction>'

BAR1 = (
    WORDS + PIANO
    + _note("E", 4, 2, "quarter", notations=SLUR_START, lyric="Ky")
    + _note("F", 4, 2, "quarter", lyric="ri")
    + _note("G", 4, 2, "quarter", notations=SLUR_STOP, lyric="e")
    + _note("A", 4, 2, "quarter", tie=("start",))
)
BAR2 = (
    _note("A", 4, 4, "half", tie=("stop",), notations="<fermata/>")
    + CRESC
    + _note("B", 4, 2, "quarter", notations="<articulations><staccato/></articulations>")
    + _note("C", 5, 2, "quarter")
    + CRESC_END
)
BAR3 = (
    _note("D", 5, 2, "quarter", notations=SLUR_START)
    + _note("E", 5, 2, "quarter")
    + _note("F", 5, 4, "half", notations=SLUR_STOP)
)
BAR4 = _note("C", 5, 8, "whole")

SCORE = (
    '<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0">\n'
    '  <part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>\n'
    '  <part id="P1">\n'
    '    <measure number="1"><attributes><divisions>2</divisions><key><fifths>0</fifths></key>'
    "<time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>"
    f"{BAR1}</measure>\n"
    f'    <measure number="2">{BAR2}</measure>\n'
    f'    <measure number="3">{BAR3}</measure>\n'
    f'    <measure number="4">{BAR4}</measure>\n'
    "  </part>\n</score-partwise>\n"
)

COUNTED = ("tie", "tied", "slur", "fermata", "staccato", "wedge", "words", "dynamics", "lyric")


def _counts(score: str, numbers=None) -> dict[str, int]:
    root = ET.fromstring(score.encode())
    measures = [m for m in root.iter("measure") if numbers is None or m.get("number") in numbers]
    return {tag: sum(len(list(m.iter(tag))) for m in measures) for tag in COUNTED}


def _codes(result) -> set[tuple[str, int]]:
    return {(w["code"], w["measure"]) for w in result["warnings"]}


def _replace(abc: str, old: str, new: str) -> str:
    head, body = abc.rsplit("K:", 1)
    key_line, music = body.split("\n", 1)
    assert old in music, (old, music)
    return f"{head}K:{key_line}\n{music.replace(old, new, 1)}"


class TestUnchangedExport:
    @pytest.mark.parametrize("bars", [[1, 1], [2, 2], [3, 3], [1, 2], [2, 3], [1, 4]])
    def test_element_counts_are_identical(self, bars):
        abc = musicxml_to_abc(SCORE, "P1", bars)["abc"]

        result = apply_abc_edit(SCORE, "P1", bars, abc)

        assert _counts(result["musicxml"]) == _counts(SCORE)
        assert result["warnings"] == []

    def test_directions_stay_before_their_note(self):
        abc = musicxml_to_abc(SCORE, "P1", [2, 2])["abc"]
        bar = ET.fromstring(apply_abc_edit(SCORE, "P1", [2, 2], abc)["musicxml"].encode()).find(
            "part/measure[@number='2']"
        )
        tags = [child.tag if child.tag != "note" else child.findtext("pitch/step") for child in bar]
        assert tags.index("direction") == tags.index("B") - 1


class TestEditedNote:
    def test_changing_one_note_keeps_the_others_and_names_what_it_lost(self):
        abc = _replace(musicxml_to_abc(SCORE, "P1", [2, 2])["abc"], "B2", "d2")

        result = apply_abc_edit(SCORE, "P1", [2, 2], abc)

        after = _counts(result["musicxml"], {"2"})
        assert after["fermata"] == 1 and after["tie"] == 1 and after["tied"] == 1
        assert after["staccato"] == 0
        # the crescendo started before the changed note, so it goes with it, end included
        assert after["wedge"] == 0
        assert _codes(result) == {("ARTICULATION_DROPPED", 2), ("NOTATION_DROPPED", 2)}

    def test_slur_end_changed_inside_the_range_removes_the_whole_slur(self):
        abc = _replace(musicxml_to_abc(SCORE, "P1", [3, 3])["abc"], "f4", "g4")

        result = apply_abc_edit(SCORE, "P1", [3, 3], abc)

        assert _counts(result["musicxml"], {"3"})["slur"] == 0
        assert _codes(result) == {("SLURS_DROPPED", 3)}

    def test_tie_into_the_range_losing_its_end_is_named_on_the_outside_bar(self):
        abc = _replace(musicxml_to_abc(SCORE, "P1", [2, 2])["abc"], "A4", "G4")

        result = apply_abc_edit(SCORE, "P1", [2, 2], abc)

        assert ("TIES_DROPPED", 1) in _codes(result)
        assert ("TIES_DROPPED", 2) in _codes(result)

    def test_slur_start_changed_removes_its_end_too(self):
        abc = _replace(musicxml_to_abc(SCORE, "P1", [1, 1])["abc"], "E2", "D2")

        result = apply_abc_edit(SCORE, "P1", [1, 1], abc)

        assert _counts(result["musicxml"], {"1"})["slur"] == 0
        assert ("SLURS_DROPPED", 1) in _codes(result)

    def test_lyrics_of_unchanged_notes_are_kept(self):
        abc = _replace(musicxml_to_abc(SCORE, "P1", [1, 1])["abc"], "F2", "D2")

        result = apply_abc_edit(SCORE, "P1", [1, 1], abc)

        texts = re.findall(r"<text>(\w+)</text>", result["musicxml"])
        assert texts == ["Ky", "e"]
        assert ("LYRICS_DROPPED", 1) in _codes(result)


CORPUS = sorted((__import__("pathlib").Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores").glob("*.musicxml"))


@pytest.mark.parametrize("path", CORPUS, ids=lambda path: path.stem)
@pytest.mark.parametrize("part", ["Soprano", "Alto", "Tenor", "Bass"])
def test_unchanged_export_of_corpus_bars_changes_nothing(path, part):
    score = path.read_text(encoding="utf-8")
    abc = musicxml_to_abc(score, part, [2, 3])["abc"]

    result = apply_abc_edit(score, part, [2, 3], abc)

    assert result["warnings"] == []
    assert _counts(result["musicxml"]) == _counts(score)
