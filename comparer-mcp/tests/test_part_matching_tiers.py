"""P3: parts match by voice role and pitch range before position, and a positional match is warned about."""

import pytest

from comparer_mcp.engine import compare
from comparer_mcp.report import generate_report

from .xmlbuild import bar, part, score

HIGH = ("C5", "D5", "E5", "F5")
LOW = ("C3", "D3", "E3", "F3")
MIDDLE = ("C4", "D4", "E4", "F4")


def _doc(*parts):
    return score(*(part(f"P{i}", name, bar("1", *pitches, time="4/4")) for i, (name, pitches) in enumerate(parts, 1)))


def _pairs(result):
    return [(pd.reference_part_id, pd.target_part_id) for pd in result.part_diffs]


class TestVoiceRoles:
    def test_abbreviations_match_their_voices_whatever_the_order(self):
        reference = _doc(("Soprano", HIGH), ("Alto", MIDDLE))
        target = _doc(("Alt", MIDDLE), ("S", HIGH))

        result = compare(reference, target)

        assert _pairs(result) == [("P1", "P2"), ("P2", "P1")]
        assert result.similarity_score == pytest.approx(1.0)
        assert result.warnings == []

    def test_numbered_voices_keep_their_numbers(self):
        reference = _doc(("Soprano 1", HIGH), ("Soprano 2", MIDDLE))
        target = _doc(("S2", MIDDLE), ("S1", HIGH))

        assert _pairs(compare(reference, target)) == [("P1", "P2"), ("P2", "P1")]


class TestPitchRange:
    def test_unnamed_voices_match_by_range_and_say_so(self):
        reference = _doc(("Upper", HIGH), ("Lower", LOW))
        target = _doc(("Bottom", LOW), ("Top", HIGH))

        result = compare(reference, target)

        assert _pairs(result) == [("P1", "P2"), ("P2", "P1")]
        assert len(result.warnings) == 2
        assert all("pitch range" in warning for warning in result.warnings)


class TestPosition:
    def test_a_positional_match_is_warned_about(self):
        result = compare(_doc(("Melody", HIGH)), _doc(("Tune", HIGH)))

        assert _pairs(result) == [("P1", "P1")]
        (warning,) = result.warnings
        assert "Melody" in warning and "Tune" in warning and "position" in warning
        assert warning in generate_report(result)

    def test_matching_names_give_no_warning(self):
        result = compare(_doc(("Melody", HIGH)), _doc(("melody", HIGH)))

        assert result.warnings == []

    def test_unnamed_parts_with_the_same_ids_give_no_warning(self):
        result = compare(_doc((None, HIGH)), _doc((None, MIDDLE)))

        assert _pairs(result) == [("P1", "P1")]
        assert result.warnings == []


class TestPartsFilterOnTheTarget:
    def test_a_selected_part_is_found_in_the_target_under_its_abbreviation(self):
        reference = _doc(("Soprano", HIGH), ("Alto", MIDDLE))
        target = _doc(("S", HIGH), ("A", MIDDLE))

        result = compare(reference, target, {"parts": ["Soprano"]})

        assert _pairs(result) == [("P1", "P1")]
        assert result.summary.parts_missing == []
        assert result.similarity_score == pytest.approx(1.0)

    def test_a_selected_part_absent_from_the_target_is_missing(self):
        reference = _doc(("Soprano", HIGH), ("Alto", MIDDLE))
        target = _doc(("Alto", MIDDLE))

        result = compare(reference, target, {"parts": ["Soprano"]})

        assert result.summary.parts_missing == ["Soprano"]
        assert result.part_diffs == []
