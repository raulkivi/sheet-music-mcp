"""Real comparisons, unmocked: one known edit to a repository fixture, and exactly that edit reported.

Each test edits one of the original SATB fixtures (tests/fixtures/scores at the repository root)
with ElementTree and checks that the differences name the edit at the right part and measure,
with nothing reported anywhere else, in both directions.
"""

from __future__ import annotations

import copy
from pathlib import Path
from xml.etree import ElementTree

import pytest

from comparer_mcp.engine import compare

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
ALL_FIXTURES = sorted(path.name for path in FIXTURES.glob("satb*.musicxml"))
SIMPLE = "satb01_c_major_44.musicxml"


def _root(name: str) -> ElementTree.Element:
    return ElementTree.fromstring(_text(name).encode("utf-8"))


def _text(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def _xml(root: ElementTree.Element) -> str:
    return ElementTree.tostring(root, encoding="unicode")


def _part(root, part_id: str):
    return root.find(f"part[@id='{part_id}']")


def _measure(root, part_id: str, number: str):
    return _part(root, part_id).find(f"measure[@number='{number}']")


def _first_pitched_note(measure):
    return next(note for note in measure.findall("note") if note.find("pitch") is not None)


def changes(result) -> list[tuple]:
    """(part, measure label, operation) of every difference, in report order."""
    return [
        (pd.part_name, ndiff.measure_label, ndiff.operation)
        for pd in result.part_diffs
        for md in pd.measure_diffs
        for ndiff in md.note_diffs
        if ndiff.operation != "MATCH"
    ]


def structural(result) -> dict:
    s = result.summary
    return {
        "parts_missing": s.parts_missing,
        "parts_extra": s.parts_extra,
        "measures_missing": s.measures_missing,
        "measures_extra": s.measures_extra,
        "key_signature_diffs": s.key_signature_diffs,
        "time_signature_diffs": s.time_signature_diffs,
    }


NO_STRUCTURAL_CHANGE = {
    "parts_missing": [],
    "parts_extra": [],
    "measures_missing": 0,
    "measures_extra": 0,
    "key_signature_diffs": 0,
    "time_signature_diffs": 0,
}


@pytest.mark.parametrize("name", ALL_FIXTURES)
def test_identical_fixture_reports_no_differences(name):
    text = _text(name)

    result = compare(text, text)

    assert changes(result) == []
    assert structural(result) == NO_STRUCTURAL_CHANGE
    assert result.similarity_score == pytest.approx(1.0)


class TestOnePitchChanged:
    def _edited(self):
        root = _root(SIMPLE)
        pitch = _first_pitched_note(_measure(root, "P3", "5")).find("pitch")
        pitch.find("octave").text = str(int(pitch.find("octave").text) - 1)
        return _xml(root)

    def test_reports_exactly_that_note(self):
        result = compare(_text(SIMPLE), self._edited())

        assert changes(result) == [("Alto", "5", "PITCH_CHANGE")]
        assert structural(result) == NO_STRUCTURAL_CHANGE

    def test_reverse_direction_reports_the_same_note(self):
        forward = compare(_text(SIMPLE), self._edited())
        backward = compare(self._edited(), _text(SIMPLE))

        assert changes(backward) == changes(forward)
        assert backward.similarity_score == pytest.approx(forward.similarity_score)
        (ahead,) = [ndiff for pd in forward.part_diffs for md in pd.measure_diffs for ndiff in md.note_diffs
                    if ndiff.operation != "MATCH"]
        (behind,) = [ndiff for pd in backward.part_diffs for md in pd.measure_diffs for ndiff in md.note_diffs
                     if ndiff.operation != "MATCH"]
        assert (ahead.reference.pitch, ahead.target.pitch) == (behind.target.pitch, behind.reference.pitch)


class TestOneDurationChanged:
    def _edited(self):
        """Measure 4 of the Bass: the first two notes swap durations (same total)."""
        root = _root(SIMPLE)
        measure = _measure(root, "P7", "4")
        notes = measure.findall("note")
        original = [copy.deepcopy(n) for n in notes]
        first, second = notes[0], notes[1]
        assert first.find("duration").text != second.find("duration").text
        for target, source in ((first, original[1]), (second, original[0])):
            for tag in ("duration", "type"):
                target.find(tag).text = source.find(tag).text
            for dot in target.findall("dot"):
                target.remove(dot)
            for dot in source.findall("dot"):
                target.insert(list(target).index(target.find("type")) + 1, copy.deepcopy(dot))
        return _xml(root)

    def test_reports_only_measure_4_of_the_bass(self):
        result = compare(_text(SIMPLE), self._edited())

        assert changes(result) == [("Bass", "4", "DURATION_CHANGE"), ("Bass", "4", "DURATION_CHANGE")]
        assert structural(result) == NO_STRUCTURAL_CHANGE


def _delete_measure(root, number: str):
    for part in root.findall("part"):
        part.remove(part.find(f"measure[@number='{number}']"))


def _insert_copy_after(root, number: str, source: str):
    """Insert, after measure ``number`` of every part, a copy of measure ``source`` (numbered 99)."""
    for part in root.findall("part"):
        measures = part.findall("measure")
        after = next(i for i, m in enumerate(measures) if m.get("number") == number)
        copied = copy.deepcopy(part.find(f"measure[@number='{source}']"))
        copied.set("number", "99")
        for attributes in copied.findall("attributes"):
            copied.remove(attributes)
        part.insert(list(part).index(measures[after]) + 1, copied)


class TestMeasureDeleted:
    def test_reports_one_missing_measure_per_part_and_nothing_else(self):
        root = _root(SIMPLE)
        _delete_measure(root, "6")

        result = compare(_text(SIMPLE), _xml(root))

        assert changes(result) == []
        assert [pd.measures_missing_labels for pd in result.part_diffs] == [["6"]] * 4
        assert structural(result) == {**NO_STRUCTURAL_CHANGE, "measures_missing": 4}

    def test_reverse_reports_one_added_measure_per_part(self):
        root = _root(SIMPLE)
        _delete_measure(root, "6")

        result = compare(_xml(root), _text(SIMPLE))

        assert changes(result) == []
        assert [pd.measures_extra_labels for pd in result.part_diffs] == [["6"]] * 4
        assert structural(result) == {**NO_STRUCTURAL_CHANGE, "measures_extra": 4}


class TestMeasureInserted:
    def test_reports_one_added_measure_in_the_middle_and_nothing_else(self):
        root = _root(SIMPLE)
        _insert_copy_after(root, "6", "2")

        result = compare(_text(SIMPLE), _xml(root))

        assert changes(result) == []
        assert [pd.measures_extra_labels for pd in result.part_diffs] == [["99"]] * 4
        assert structural(result) == {**NO_STRUCTURAL_CHANGE, "measures_extra": 4}

    def test_later_measures_keep_their_labels_on_both_sides(self):
        root = _root(SIMPLE)
        _insert_copy_after(root, "6", "2")

        result = compare(_text(SIMPLE), _xml(root))

        soprano = result.part_diffs[0]
        assert all(md.measure_label == md.target_measure_label for md in soprano.measure_diffs)
        assert len(soprano.measure_diffs) == 12


LYRICS = "satb04_f_major_44_lyrics_ties.musicxml"


class TestLyricChanged:
    def _edited(self):
        root = _root(LYRICS)
        third = _measure(root, "P1", "1").findall("note")[2]
        third.find("lyric/text").text = "a"
        return _xml(root)

    def test_reports_exactly_that_syllable(self):
        result = compare(_text(LYRICS), self._edited())

        assert changes(result) == [("Soprano", "1", "LYRIC_CHANGE")]
        assert structural(result) == NO_STRUCTURAL_CHANGE

    def test_reverse_direction_reports_the_same_syllable(self):
        assert changes(compare(self._edited(), _text(LYRICS))) == [("Soprano", "1", "LYRIC_CHANGE")]


class TestTieRemoved:
    def _edited(self):
        root = _root(LYRICS)
        for number in ("2", "3"):
            note = _measure(root, "P1", number).findall("note")[0]
            for tie in note.findall("tie"):
                note.remove(tie)
            for notations in note.findall("notations"):
                for tied in notations.findall("tied"):
                    notations.remove(tied)
        return _xml(root)

    def test_reports_both_ends_of_the_tie(self):
        result = compare(_text(LYRICS), self._edited())

        assert changes(result) == [("Soprano", "2", "TIE_CHANGE"), ("Soprano", "3", "TIE_CHANGE")]
        assert structural(result) == NO_STRUCTURAL_CHANGE


def _reorder_parts(root, order: list[str]):
    part_list = root.find("part-list")
    entries = {entry.get("id"): entry for entry in part_list.findall("score-part")}
    parts = {part.get("id"): part for part in root.findall("part")}
    for entry in entries.values():
        part_list.remove(entry)
    for part in parts.values():
        root.remove(part)
    for part_id in order:
        part_list.append(entries[part_id])
    for part_id in order:
        root.append(parts[part_id])


def _drop_part(root, part_id: str):
    part_list = root.find("part-list")
    part_list.remove(part_list.find(f"score-part[@id='{part_id}']"))
    root.remove(_part(root, part_id))


class TestPartsReordered:
    def test_reordered_parts_report_no_differences(self):
        root = _root(SIMPLE)
        _reorder_parts(root, ["P7", "P5", "P3", "P1"])

        result = compare(_text(SIMPLE), _xml(root))

        assert changes(result) == []
        assert structural(result) == NO_STRUCTURAL_CHANGE
        assert result.warnings == []
        assert result.similarity_score == pytest.approx(1.0)


class TestPartDropped:
    def test_reports_the_missing_part_and_nothing_else(self):
        root = _root(SIMPLE)
        _drop_part(root, "P3")

        result = compare(_text(SIMPLE), _xml(root))

        assert changes(result) == []
        assert structural(result) == {**NO_STRUCTURAL_CHANGE, "parts_missing": ["Alto"]}
        assert [pd.part_name for pd in result.part_diffs] == ["Soprano", "Tenor", "Bass"]
        assert result.similarity_score < 1.0

    def test_reverse_reports_the_extra_part(self):
        root = _root(SIMPLE)
        _drop_part(root, "P3")

        result = compare(_xml(root), _text(SIMPLE))

        assert changes(result) == []
        assert structural(result) == {**NO_STRUCTURAL_CHANGE, "parts_extra": ["Alto"]}
        assert result.similarity_score < 1.0


TRANSPOSING = "satb08_ab_major_44_transposing_tenor.musicxml"


class TestNotationTransposedSoundingKept:
    """The Tenor written at sounding pitch in bass clef instead of an octave up with <transpose>."""

    def _edited(self):
        root = _root(TRANSPOSING)
        tenor = _part(root, "P5")
        for attributes in tenor.iter("attributes"):
            for transpose in attributes.findall("transpose"):
                attributes.remove(transpose)
            for clef in attributes.findall("clef"):
                clef.find("sign").text, clef.find("line").text = "F", "4"
                for octave_change in clef.findall("clef-octave-change"):
                    clef.remove(octave_change)
        for octave in tenor.iter("octave"):
            octave.text = str(int(octave.text) - 1)
        return _xml(root)

    def test_with_normalize_pitch_reports_no_differences(self):
        result = compare(_text(TRANSPOSING), self._edited(), {"normalize_pitch": True})

        assert changes(result) == []
        assert structural(result) == NO_STRUCTURAL_CHANGE

    def test_as_written_reports_every_tenor_note_an_octave_down_and_nothing_else(self):
        result = compare(_text(TRANSPOSING), self._edited())

        assert {(part, op) for part, _, op in changes(result)} == {("Tenor", "PITCH_CHANGE")}
        tenor = next(pd for pd in result.part_diffs if pd.part_name == "Tenor")
        intervals = {ndiff.interval_error for md in tenor.measure_diffs for ndiff in md.note_diffs if ndiff.operation != "MATCH"}
        assert intervals == {-12}
