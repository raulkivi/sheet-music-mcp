"""CMP-9: chord symbols are not notes."""

import pytest

from comparer_mcp.engine import compare

from .xmlbuild import harmony, measure, n, part, score


def _melody(*extra) -> str:
    return score(part("P1", "Soprano", measure("1", *extra, n("C4"), n("E4"), n("G4"), n("C5"), time="4/4")))


class TestChordSymbols:
    def test_adding_a_chord_symbol_above_an_unchanged_melody_reports_no_note_change(self):
        result = compare(_melody(), _melody(harmony("C", "major")))

        ops = [ndiff.operation for pd in result.part_diffs for md in pd.measure_diffs for ndiff in md.note_diffs]
        assert ops == ["MATCH"] * 4
        assert result.similarity_score == pytest.approx(1.0)

    def test_a_changed_chord_symbol_is_not_a_note_change(self):
        result = compare(_melody(harmony("C", "major")), _melody(harmony("A", "minor")))

        assert result.summary.total_notes_compared == 4
        assert result.summary.notes_identical == 4
