"""CMP-7: lyrics, ties, articulations and spelling are compared for notes that match in pitch and duration."""

import pytest

from comparer_mcp.engine import compare

from .xmlbuild import measure, n, part, score


def _one_bar(*notes) -> str:
    return score(part("P1", "Soprano", measure("1", *notes, time="4/4")))


def _diffs(result):
    return [
        (ndiff.measure_label, ndiff.beat, ndiff.operation)
        for pd in result.part_diffs
        for md in pd.measure_diffs
        for ndiff in md.note_diffs
        if ndiff.operation != "MATCH"
    ]


class TestLyrics:
    def test_a_different_lyric_is_reported(self):
        reference = _one_bar(n("C4", lyric="Glo"), n("D4", lyric="ri"), n("E4", lyric="a"), n("F4", lyric="in"))
        target = _one_bar(n("C4", lyric="Glo"), n("D4", lyric="ry"), n("E4", lyric="a"), n("F4", lyric="in"))

        result = compare(reference, target)

        assert _diffs(result) == [("1", 2.0, "LYRIC_CHANGE")]
        (change,) = [ndiff for ndiff in result.part_diffs[0].measure_diffs[0].note_diffs if ndiff.operation != "MATCH"]
        assert (change.reference.lyrics, change.target.lyrics) == ("ri", "ry")
        assert change.attribute_changes == ["LYRIC_CHANGE"]
        assert result.summary.notes_lyric_changed == 1

    def test_a_missing_lyric_is_reported(self):
        reference = _one_bar(n("C4", 4.0, lyric="Ah"))
        target = _one_bar(n("C4", 4.0))

        assert _diffs(compare(reference, target)) == [("1", 1.0, "LYRIC_CHANGE")]


class TestTies:
    def _two_bars(self, tied: bool) -> str:
        return score(
            part(
                "P1",
                "Soprano",
                measure("1", n("C4", 2.0), n("G4", 2.0, tie="start" if tied else None), time="4/4"),
                measure("2", n("G4", 2.0, tie="stop" if tied else None), n("C4", 2.0)),
            )
        )

    def test_a_missing_tie_across_the_barline_is_reported(self):
        result = compare(self._two_bars(True), self._two_bars(False))

        assert _diffs(result) == [("1", 3.0, "TIE_CHANGE"), ("2", 1.0, "TIE_CHANGE")]
        assert result.summary.notes_tie_changed == 2

    def test_tied_halves_against_a_whole_note_match(self):
        tied = _one_bar(n("C4", 2.0, tie="start"), n("C4", 2.0, tie="stop"))
        whole = _one_bar(n("C4", 4.0))

        result = compare(tied, whole)

        assert _diffs(result) == []
        assert result.similarity_score == pytest.approx(1.0)
        (note_diff,) = result.part_diffs[0].measure_diffs[0].note_diffs
        assert note_diff.reference.duration == 4.0
        assert note_diff.reference.duration_type == "whole"

    def test_a_tie_chain_into_the_next_bar_keeps_its_outgoing_tie(self):
        chain = score(
            part(
                "P1",
                "Soprano",
                measure("1", n("C4", 2.0), n("G4", 1.0, tie="start"), n("G4", 1.0, tie="continue"), time="4/4"),
                measure("2", n("G4", 2.0, tie="stop"), n("C4", 2.0)),
            )
        )
        plain = score(
            part(
                "P1",
                "Soprano",
                measure("1", n("C4", 2.0), n("G4", 2.0, tie="start"), time="4/4"),
                measure("2", n("G4", 2.0, tie="stop"), n("C4", 2.0)),
            )
        )

        assert _diffs(compare(chain, plain)) == []


class TestArticulations:
    def _bar(self, *articulations):
        return _one_bar(n("C4"), n("D4", articulations=articulations), n("E4"), n("F4"))

    def test_a_staccato_is_reported(self):
        assert _diffs(compare(self._bar(), self._bar("staccato"))) == [("1", 2.0, "ARTICULATION_CHANGE")]

    def test_ignore_articulations_hides_the_staccato(self):
        result = compare(self._bar(), self._bar("staccato"), {"ignore_articulations": True})

        assert _diffs(result) == []
        assert result.similarity_score == pytest.approx(1.0)


class TestSpelling:
    def test_an_enharmonic_respelling_is_reported_as_spelling(self):
        result = compare(_one_bar(n("C#4", 4.0)), _one_bar(n("Db4", 4.0)))

        assert _diffs(result) == [("1", 1.0, "SPELLING")]
        (note_diff,) = result.part_diffs[0].measure_diffs[0].note_diffs
        assert (note_diff.reference.pitch, note_diff.target.pitch) == ("C#4", "D-4")
        assert note_diff.interval_error == 0


class TestSeveralAttributes:
    def test_all_attribute_changes_are_listed_and_the_first_named(self):
        reference = _one_bar(n("C#4", 4.0, lyric="la"))
        target = _one_bar(n("Db4", 4.0, lyric="lo", articulations=("accent",)))

        (note_diff,) = compare(reference, target).part_diffs[0].measure_diffs[0].note_diffs

        assert note_diff.operation == "LYRIC_CHANGE"
        assert note_diff.attribute_changes == ["LYRIC_CHANGE", "ARTICULATION_CHANGE", "SPELLING"]

    def test_attribute_changes_lower_the_similarity_less_than_a_pitch_change(self):
        reference = _one_bar(n("C4", 4.0, lyric="la"))

        lyric = compare(reference, _one_bar(n("C4", 4.0, lyric="lo"))).similarity_score
        pitch = compare(reference, _one_bar(n("D4", 4.0, lyric="la"))).similarity_score

        assert pitch < lyric < 1.0
